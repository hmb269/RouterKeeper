import SwiftUI
import UIKit
import CryptoKit

/// 全部备份的内容：App 的连接设置 + 主题，加上路由器 backup.export 的结果
enum FullBackup {
    @MainActor static func build(api: RouterAPI) async throws -> [String: Any] {
        let raw = try await api.call("backup.export", [:], timeout: 40)
        let router = try JSONSerialization.jsonObject(with: raw)
        let theme = ThemeStore.shared
        let appPart = SettingsBackup(conn: api.settings, themePreset: theme.preset, themeCustom: theme.custom)
        let appObj = try JSONSerialization.jsonObject(with: JSONEncoder().encode(appPart))
        return ["kind": "routerkeeper-full", "version": 1, "app": appObj, "router": router]
    }

    static func data(_ obj: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted, .sortedKeys])
    }

    /// 内容指纹：去掉备份时间、规则的「上次运行」这些每次都会变的东西，内容没变就不重复存
    static func fingerprint(_ obj: [String: Any]) -> String {
        var o = obj
        if var r = o["router"] as? [String: Any] {
            r.removeValue(forKey: "created")
            if var rd = r["rules"] as? [String: Any], let list = rd["rules"] as? [[String: Any]] {
                rd["rules"] = list.map { x -> [String: Any] in
                    var y = x
                    for k in ["last_run", "last_ok", "last_msg"] { y.removeValue(forKey: k) }
                    return y
                }
                r["rules"] = rd
            }
            o["router"] = r
        }
        let d = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data()
        return SHA256.hash(data: d).map { String(format: "%02x", $0) }.joined()
    }
}

/// 打开 App 自动备份到用户选的文件夹（建议选 iCloud 云盘里的，删了 App 也还在）。
/// 内容没变就不存新文件；最多留 20 份自动备份。
@MainActor
final class AutoBackup: ObservableObject {
    static let shared = AutoBackup()

    static let prefix = "路由管家自动备份-"
    static let keep = 20

    @Published var enabled: Bool { didSet { ud.set(enabled, forKey: "autoBackupOn") } }
    @Published private(set) var folderName: String?
    @Published private(set) var lastSaved: String?       // 上次真的存了新文件
    @Published private(set) var lastChecked: String?     // 上次检查（内容没变就只更新这个）
    @Published private(set) var lastError: String?
    @Published private(set) var running = false

    private let ud = UserDefaults.standard

    private init() {
        enabled = ud.bool(forKey: "autoBackupOn")
        folderName = ud.string(forKey: "autoBackupFolderName")
        lastSaved = ud.string(forKey: "autoBackupLastSaved")
        lastChecked = ud.string(forKey: "autoBackupLastChecked")
    }

    var hasFolder: Bool { ud.data(forKey: "autoBackupBookmark") != nil }

    /// 用户选了文件夹：存成书签，以后不用再选
    func setFolder(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        do {
            let bm = try url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
            ud.set(bm, forKey: "autoBackupBookmark")
            ud.set(url.lastPathComponent, forKey: "autoBackupFolderName")
            ud.removeObject(forKey: "autoBackupHash")          // 换了地方，下次一定存一份
            folderName = url.lastPathComponent
            lastError = nil
            enabled = true
        } catch {
            lastError = "记不住这个文件夹：\(error.localizedDescription)"
        }
    }

    private func folderURL() -> URL? {
        guard let bm = ud.data(forKey: "autoBackupBookmark") else { return nil }
        var stale = false
        guard let url = try? URL(resolvingBookmarkData: bm, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) else {
            return nil
        }
        if stale, let fresh = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
            ud.set(fresh, forKey: "autoBackupBookmark")
        }
        return url
    }

    /// 连上路由器时调用。返回提示文字（存了新备份才有）
    @discardableResult
    func run(api: RouterAPI, force: Bool = false) async -> String? {
        guard enabled, api.isConnected, !running else { return nil }
        guard let folder = folderURL() else {
            if hasFolder { lastError = "找不到备份文件夹了，重新选一个" }
            return nil
        }
        running = true
        defer { running = false }

        // 路由器刚自动更新完会重启服务，读失败就等一下再试
        var obj: [String: Any]?
        var err = ""
        for i in 0..<3 {
            do { obj = try await FullBackup.build(api: api); break } catch {
                err = error.localizedDescription
                if i < 2 { try? await Task.sleep(nanoseconds: 5_000_000_000) }
            }
        }
        guard let obj else { lastError = "读路由器失败：\(err)"; return nil }

        let now = Self.stamp("yyyy-MM-dd HH:mm")
        let fp = FullBackup.fingerprint(obj)
        if !force, fp == ud.string(forKey: "autoBackupHash") {
            lastChecked = now
            ud.set(now, forKey: "autoBackupLastChecked")
            lastError = nil
            return nil
        }

        let scoped = folder.startAccessingSecurityScopedResource()
        defer { if scoped { folder.stopAccessingSecurityScopedResource() } }
        do {
            let data = try FullBackup.data(obj)
            let file = folder.appendingPathComponent(Self.prefix + Self.stamp("yyyyMMdd-HHmmss") + ".json")
            var coordErr: NSError?
            var writeErr: Error?
            NSFileCoordinator().coordinate(writingItemAt: file, options: .forReplacing, error: &coordErr) { u in
                do { try data.write(to: u, options: .atomic) } catch { writeErr = error }
            }
            if let e = writeErr ?? coordErr { throw e }
            prune(folder)
            ud.set(fp, forKey: "autoBackupHash")
            ud.set(now, forKey: "autoBackupLastSaved")
            ud.set(now, forKey: "autoBackupLastChecked")
            lastSaved = now
            lastChecked = now
            lastError = nil
            return "已自动备份到「\(folderName ?? folder.lastPathComponent)」"
        } catch {
            lastError = "写入失败：\(error.localizedDescription)"
            return nil
        }
    }

    /// 只删自动备份（手动导出的不动），留最新的 keep 份
    private func prune(_ folder: URL) {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: folder.path) else { return }
        let autos = names.filter { $0.hasPrefix(Self.prefix) && $0.hasSuffix(".json") }.sorted(by: >)
        for n in autos.dropFirst(Self.keep) {
            let u = folder.appendingPathComponent(n)
            NSFileCoordinator().coordinate(writingItemAt: u, options: .forDeleting, error: nil) { x in
                try? fm.removeItem(at: x)
            }
        }
    }

    private static func stamp(_ f: String) -> String {
        let d = DateFormatter()
        d.dateFormat = f
        return d.string(from: Date())
    }
}

/// 直接用 UIKit 弹出系统文件选择器（不套 SwiftUI 的 sheet：套在 sheet 里时，
/// 选文件夹的「打开」有时点了没反应）
@MainActor
enum DocPicker {
    private static var holder: Delegate?

    static func pickFolder(_ done: @escaping (URL) -> Void) {
        let vc = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        present(vc, done)
    }

    static func pickFile(_ done: @escaping (URL) -> Void) {
        let vc = UIDocumentPickerViewController(forOpeningContentTypes: [.json, .plainText, .data, .item], asCopy: true)
        present(vc, done)
    }

    private static func present(_ vc: UIDocumentPickerViewController, _ done: @escaping (URL) -> Void) {
        let d = Delegate(done)
        holder = d
        vc.delegate = d
        vc.allowsMultipleSelection = false
        vc.modalPresentationStyle = .formSheet
        guard let top = topController() else { return }
        top.present(vc, animated: true)
    }

    private static func topController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let win = scenes.flatMap(\.windows).first { $0.isKeyWindow } ?? scenes.first?.windows.first
        var c = win?.rootViewController
        while let p = c?.presentedViewController, !p.isBeingDismissed { c = p }
        return c
    }

    final class Delegate: NSObject, UIDocumentPickerDelegate {
        let done: (URL) -> Void
        init(_ f: @escaping (URL) -> Void) { done = f }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            let u = urls.first
            Task { @MainActor in
                DocPicker.holder = nil
                // 等选择器关完再处理，免得后面弹的东西被吞掉
                try? await Task.sleep(nanoseconds: 400_000_000)
                if let u { self.done(u) }
            }
        }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            Task { @MainActor in DocPicker.holder = nil }
        }
    }
}
