import SwiftUI
import UIKit
import CryptoKit
import Security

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

// MARK: - 所有备份文件放在一个地方：「文件 › 我的 iPhone › 路由管家 › 备份」，全部用备份密码加密

enum BackupStore {
    static let place = "文件 › 我的 iPhone › 路由管家 › 备份"
    static let setPrefix = "设置备份-"
    static let migPrefix = "整机备份-"
    static let ext = "rkbak"

    static var docs: URL { FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0] }
    static var folder: URL { docs.appendingPathComponent("备份", isDirectory: true) }

    static func files(_ prefix: String? = nil) -> [URL] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasSuffix("." + ext) && (prefix == nil || $0.hasPrefix(prefix!)) }
            .map { folder.appendingPathComponent($0) }
            .sorted { modDate($0) > modDate($1) }
    }

    static func modDate(_ u: URL) -> Date {
        ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.modificationDate] as? Date) ?? .distantPast
    }

    static func size(_ u: URL) -> Int {
        ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? Int) ?? 0
    }

    static func save(_ data: Data, prefix: String, keep: Int) throws -> URL {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        let url = folder.appendingPathComponent(prefix + f.string(from: Date()) + "." + ext)
        try data.write(to: url, options: .atomic)
        for old in files(prefix).dropFirst(keep) { try? FileManager.default.removeItem(at: old) }
        return url
    }

    /// 以前的明文备份（自动备份/*.json）加密后搬进来，旧文件夹删掉；以前的整机备份文件夹也并进来
    static func migrateLegacy(password: String) {
        let fm = FileManager.default
        try? fm.createDirectory(at: folder, withIntermediateDirectories: true)
        let oldAuto = docs.appendingPathComponent("自动备份", isDirectory: true)
        if let names = try? fm.contentsOfDirectory(atPath: oldAuto.path) {
            for n in names where n.hasSuffix(".json") {
                let src = oldAuto.appendingPathComponent(n)
                guard let d = try? Data(contentsOf: src), let enc = try? MigrateCrypto.encrypt(d, password: password) else { continue }
                let stamp = n.replacingOccurrences(of: "路由管家自动备份-", with: "").replacingOccurrences(of: ".json", with: "")
                let dst = folder.appendingPathComponent(setPrefix + stamp + "." + ext)
                if (try? enc.write(to: dst, options: .atomic)) != nil {
                    if let date = (try? fm.attributesOfItem(atPath: src.path))?[.modificationDate] as? Date {
                        try? fm.setAttributes([.modificationDate: date], ofItemAtPath: dst.path)
                    }
                    try? fm.removeItem(at: src)
                }
            }
            if ((try? fm.contentsOfDirectory(atPath: oldAuto.path)) ?? []).isEmpty { try? fm.removeItem(at: oldAuto) }
        }
        let oldMig = docs.appendingPathComponent("整机备份", isDirectory: true)
        if let names = try? fm.contentsOfDirectory(atPath: oldMig.path) {
            for n in names where n.hasSuffix(".rkbak") {
                try? fm.moveItem(at: oldMig.appendingPathComponent(n), to: folder.appendingPathComponent(n))
            }
            if ((try? fm.contentsOfDirectory(atPath: oldMig.path)) ?? []).isEmpty { try? fm.removeItem(at: oldMig) }
        }
    }

    /// 以前留下的明文备份还有几份
    static var legacyCount: Int {
        let dir = docs.appendingPathComponent("自动备份", isDirectory: true)
        return ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []).filter { $0.hasSuffix(".json") }.count
    }

    /// 解密并认出是哪种备份
    enum Content {
        case settings([String: Any])
        case machine(Data)
    }

    static func open(_ data: Data, password: String) throws -> Content {
        let plain: Data
        if data.prefix(6) == MigrateCrypto.magic {
            plain = try MigrateCrypto.decrypt(data, password: password)
        } else {
            plain = data          // 以前的明文 json 备份
        }
        if plain.prefix(2) == Data([0x1f, 0x8b]) { return .machine(plain) }
        if let obj = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], obj["kind"] as? String == "routerkeeper-full" {
            return .settings(obj)
        }
        throw APIError.msg("这不是路由管家的备份文件")
    }

    /// 传一份到云端 Worker（在家里 Wi-Fi 下向路由器要 Worker 地址和密钥，要不到就用上次记住的）
    @MainActor
    static func upload(_ data: Data, name: String, api: RouterAPI, info: [String: String], progress: ((Int, Int) -> Void)? = nil) async throws {
        let cred = try await CloudCred.get(api: api)
        let part = 20 * 1024 * 1024
        let parts = max(1, (data.count + part - 1) / part)
        for i in 0..<parts {
            progress?(i, parts)
            let slice = data.subdata(in: (i * part)..<min(data.count, (i + 1) * part))
            var req = URLRequest(url: URL(string: "\(cred.url)/blob/\(name)/\(i)")!, timeoutInterval: 180)
            req.httpMethod = "PUT"
            req.setValue("Bearer \(cred.key)", forHTTPHeaderField: "Authorization")
            req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
            let (d, r) = try await URLSession.shared.upload(for: req, from: slice)
            try MigrateRunner.checkCloud(d, r)
        }
        var req = URLRequest(url: URL(string: "\(cred.url)/blob/\(name)/done")!, timeoutInterval: 30)
        req.httpMethod = "POST"
        req.setValue("Bearer \(cred.key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        req.httpBody = try JSONSerialization.data(withJSONObject: ["parts": parts, "size": data.count, "sha256": sha, "info": info])
        let (d, r) = try await URLSession.shared.data(for: req)
        try MigrateRunner.checkCloud(d, r)
    }

    /// 把云端的一份下载到手机的备份文件夹。返回文件和「手机上本来就有」
    @MainActor
    static func download(_ b: CloudBlob, api: RouterAPI, progress: ((Int, Int) -> Void)? = nil) async throws -> (URL, Bool) {
        let isMig = b.name.hasPrefix("rk-")
        let stamp = b.name.split(separator: "-", maxSplits: 1).dropFirst().first.map(String.init) ?? b.name
        let dst = folder.appendingPathComponent((isMig ? migPrefix : setPrefix) + stamp + "." + ext)
        if FileManager.default.fileExists(atPath: dst.path) { return (dst, true) }
        let cred = try await CloudCred.get(api: api)
        let parts = max(1, b.parts)
        var buf = Data()
        for i in 0..<parts {
            progress?(i, parts)
            var req = URLRequest(url: URL(string: "\(cred.url)/blob/\(b.name)/\(i)")!, timeoutInterval: 180)
            req.setValue("Bearer \(cred.key)", forHTTPHeaderField: "Authorization")
            let (d, r) = try await URLSession.shared.data(for: req)
            let code = (r as? HTTPURLResponse)?.statusCode ?? 0
            if code != 200 {
                if code != 405, let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let m = o["msg"] as? String {
                    throw APIError.msg("下载失败：\(m)")
                }
                try MigrateRunner.checkCloud(d, r)
                throw APIError.msg("下载失败：HTTP \(code)")
            }
            buf.append(d)
        }
        if let want = b.sha256, !want.isEmpty {
            let got = SHA256.hash(data: buf).map { String(format: "%02x", $0) }.joined()
            guard got == want else { throw APIError.msg("下载的文件校验不对，再试一次") }
        }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try buf.write(to: dst, options: .atomic)
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmmss"
        if let d = f.date(from: stamp) { try? FileManager.default.setAttributes([.modificationDate: d], ofItemAtPath: dst.path) }
        return (dst, false)
    }
}

/// 云端 Worker 的地址和密钥：平时向路由器要（只给家里内网），要到就记在这台手机的钥匙串里；
/// 不在家、路由器坏了、换了手机时用记住的，或者手动填。
enum CloudCred {
    private static let service = "com.hmb269.routerkeeper.cloudcred"

    static func save(_ c: MigCred) {
        guard let d = try? JSONEncoder().encode(c) else { return }
        let base: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                   kSecAttrService as String: service,
                                   kSecAttrAccount as String: "worker"]
        SecItemDelete(base as CFDictionary)
        var q = base
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        q[kSecValueData as String] = d
        SecItemAdd(q as CFDictionary, nil)
    }

    static func load() -> MigCred? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: "worker",
                                kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return try? JSONDecoder().decode(MigCred.self, from: d)
    }

    @MainActor
    static func get(api: RouterAPI) async throws -> MigCred {
        do {
            let c = try await api.lan("migrate.cloud_cred", as: MigCred.self)
            save(c)
            return c
        } catch {
            if let c = load() { return c }
            throw APIError.msg("拿不到云端 Worker 的地址和密钥（\(error.localizedDescription)）。在家里 Wi-Fi 下再试，或者点「手动填 Worker 地址和密钥」")
        }
    }
}

/// 设置备份：打开 App 时自动做，内容没变就不存；最多留 20 份；全部用备份密码加密。
@MainActor
final class AutoBackup: ObservableObject {
    static let shared = AutoBackup()

    static let keep = 20

    @Published var enabled: Bool { didSet { ud.set(enabled, forKey: "autoBackupOn2") } }
    @Published private(set) var lastSaved: String?       // 上次真的存了新文件
    @Published private(set) var lastError: String?
    @Published private(set) var running = false

    private let ud = UserDefaults.standard

    private init() {
        enabled = ud.object(forKey: "autoBackupOn2") as? Bool ?? true      // 默认开
        lastSaved = ud.string(forKey: "autoBackupLastSaved")
    }

    var count: Int { BackupStore.files(BackupStore.setPrefix).count }

    /// 连上路由器时调用。返回提示文字（存了新备份才有）
    @discardableResult
    func run(api: RouterAPI, force: Bool = false) async -> String? {
        guard enabled || force, api.isConnected, !running else { return nil }
        guard let pw = MigKeychain.load(), !pw.isEmpty else {
            lastError = "还没设备份密码，自动备份暂停了"
            return nil
        }
        running = true
        defer { running = false }
        BackupStore.migrateLegacy(password: pw)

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
        if !force, fp == ud.string(forKey: "autoBackupHash"), count > 0 {
            lastError = nil
            return nil
        }
        do {
            let plain = try FullBackup.data(obj)
            let enc = try await Task.detached(priority: .utility) { try MigrateCrypto.encrypt(plain, password: pw) }.value
            _ = try BackupStore.save(enc, prefix: BackupStore.setPrefix, keep: Self.keep)
            let now = Self.stamp("yyyy-MM-dd HH:mm")
            ud.set(fp, forKey: "autoBackupHash")
            ud.set(now, forKey: "autoBackupLastSaved")
            lastSaved = now
            lastError = nil
            if MigrateRunner.shared.uploadCloud {
                // 不在家拿不到 Worker 密钥就算了，下次在家再传
                try? await BackupStore.upload(enc, name: "set-" + Self.stamp("yyyyMMdd-HHmmss"), api: api,
                                              info: ["kind": "settings"])
            }
            return "已自动备份设置"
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
