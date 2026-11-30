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

/// 打开 App 自动备份。存在 App 自己的文件夹里：「文件」App →「我的 iPhone」→「路由管家」→「自动备份」。
/// （选外部文件夹要系统发访问凭证，用全能签这类重签名装的 App 拿不到，所以不用）
/// 内容没变就不存新文件；最多留 20 份。
@MainActor
final class AutoBackup: ObservableObject {
    static let shared = AutoBackup()

    static let prefix = "路由管家自动备份-"
    static let keep = 20
    static let place = "文件 › 我的 iPhone › 路由管家 › 自动备份"

    @Published var enabled: Bool { didSet { ud.set(enabled, forKey: "autoBackupOn2") } }
    @Published private(set) var lastSaved: String?       // 上次真的存了新文件
    @Published private(set) var lastError: String?
    @Published private(set) var running = false

    private let ud = UserDefaults.standard

    private init() {
        enabled = ud.object(forKey: "autoBackupOn2") as? Bool ?? true      // 默认开
        lastSaved = ud.string(forKey: "autoBackupLastSaved")
    }

    var count: Int { files().count }

    private var folder: URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        return docs.appendingPathComponent("自动备份", isDirectory: true)
    }

    private func files() -> [String] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasPrefix(Self.prefix) && $0.hasSuffix(".json") }.sorted(by: >)
    }

    /// 连上路由器时调用。返回提示文字（存了新备份才有）
    @discardableResult
    func run(api: RouterAPI, force: Bool = false) async -> String? {
        guard enabled || force, api.isConnected, !running else { return nil }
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

        let fp = FullBackup.fingerprint(obj)
        if !force, fp == ud.string(forKey: "autoBackupHash"), !files().isEmpty {
            lastError = nil
            return nil
        }
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appendingPathComponent(Self.prefix + Self.stamp("yyyyMMdd-HHmmss") + ".json")
            try FullBackup.data(obj).write(to: file, options: .atomic)
            for n in files().dropFirst(Self.keep) {
                try? FileManager.default.removeItem(at: folder.appendingPathComponent(n))
            }
            let now = Self.stamp("yyyy-MM-dd HH:mm")
            ud.set(fp, forKey: "autoBackupHash")
            ud.set(now, forKey: "autoBackupLastSaved")
            lastSaved = now
            lastError = nil
            return "已自动备份"
        } catch {
            lastError = "写入失败：\(error.localizedDescription)"
            return nil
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
