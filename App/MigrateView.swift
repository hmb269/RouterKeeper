import SwiftUI
import CryptoKit
import CommonCrypto
import Security

// MARK: - 数据

struct MigItem: Decodable, Identifiable, Hashable {
    var id: String
    var path: String
    var group: String
    var label: String
    var size: Int
    var files: Int?
    var skipped: Int?
    var isDefault: Bool
    var note: String?
    var biggest: [Big]?

    struct Big: Decodable, Hashable { var name: String; var size: Int }

    enum CodingKeys: String, CodingKey {
        case id, path, group, label, size, files, skipped, note, biggest
        case isDefault = "default"
    }
}

struct MigScan: Decodable {
    var items: [MigItem]
    var changed: [String]
    var packages: [String]
    var pip: [String]
    var services: [String]
    var sysinfo: [String: String]
    var defaultTotal: Int?

    struct Group: Identifiable {
        var id: String { name }
        var name: String
        var items: [MigItem]
    }

    var groups: [Group] {
        var order: [String] = []
        var map: [String: [MigItem]] = [:]
        for i in items {
            if map[i.group] == nil { order.append(i.group) }
            map[i.group, default: []].append(i)
        }
        return order.map { Group(name: $0, items: map[$0] ?? []) }
    }
}

struct MigExport: Decodable {
    var size: Int
    var sha256: String
    var items: Int
    var skipped: [String]
    var skippedCount: Int
    var packages: Int
    var pip: Int
    var sysinfo: [String: String]
    var created: String
}

struct MigChunk: Decodable { var offset: Int; var data: String; var total: Int }
struct MigCred: Decodable { var url: String; var key: String }

struct CloudBlob: Decodable, Identifiable, Hashable {
    var name: String
    var parts: Int
    var size: Int
    var at: String
    var id: String { name }
}
struct CloudBlobs: Decodable { var ok: Bool; var blobs: [CloudBlob]? }

enum MigFmt {
    /// 中文日期：今天 00:23 / 昨天 23:54 / 12月1日 23:55 / 2025年12月1日
    static func time(_ d: Date) -> String {
        let cal = Calendar.current
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        if cal.isDateInToday(d) { f.dateFormat = "'今天' HH:mm" }
        else if cal.isDateInYesterday(d) { f.dateFormat = "'昨天' HH:mm" }
        else if cal.component(.year, from: d) == cal.component(.year, from: Date()) { f.dateFormat = "M月d日 HH:mm" }
        else { f.dateFormat = "yyyy年M月d日 HH:mm" }
        return f.string(from: d)
    }

    static func day(_ d: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = Calendar.current.isDateInToday(d) ? "'今天'" : "M月d日"
        return f.string(from: d)
    }

    static func size(_ n: Int) -> String {
        if n < 1024 { return "\(n) B" }
        if n < 1024 * 1024 { return String(format: "%.0f KB", Double(n) / 1024) }
        return String(format: "%.1f MB", Double(n) / 1048576)
    }
}

// MARK: - 加密：PBKDF2-SHA256（20 万轮）派生密钥 + AES-256-GCM
//   文件格式：「RKMIG1」+ 盐 16 字节 + nonce 12 字节 + 密文 + 校验 16 字节

enum MigrateCrypto {
    static let magic = Data("RKMIG1".utf8)

    static func key(_ password: String, salt: Data) -> SymmetricKey {
        var out = [UInt8](repeating: 0, count: 32)
        let pw = Array(password.utf8)
        _ = salt.withUnsafeBytes { s in
            CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), password, pw.count,
                                 s.bindMemory(to: UInt8.self).baseAddress, salt.count,
                                 CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), 200_000, &out, 32)
        }
        return SymmetricKey(data: out)
    }

    static func encrypt(_ plain: Data, password: String) throws -> Data {
        var salt = Data(count: 16)
        _ = salt.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 16, $0.baseAddress!) }
        let box = try AES.GCM.seal(plain, using: key(password, salt: salt))
        guard let combined = box.combined else { throw APIError.msg("加密失败") }
        var out = magic
        out.append(salt)
        out.append(combined)
        return out
    }

    static func decrypt(_ data: Data, password: String) throws -> Data {
        guard data.count > 6 + 16 + 12 + 16, data.prefix(6) == magic else { throw APIError.msg("这不是路由管家的整机备份") }
        let salt = data.subdata(in: 6..<22)
        let box = try AES.GCM.SealedBox(combined: data.subdata(in: 22..<data.count))
        do {
            return try AES.GCM.open(box, using: key(password, salt: salt))
        } catch {
            throw APIError.msg("密码不对，或者文件坏了")
        }
    }
}

// MARK: - 钥匙串（只存在这台 iPhone，不进 iCloud、不进备份）

enum MigKeychain {
    private static let service = "com.hmb269.routerkeeper.migrate"

    static func save(_ pw: String) {
        delete()
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: "password",
                                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                                kSecValueData as String: Data(pw.utf8)]
        SecItemAdd(q as CFDictionary, nil)
    }

    static func load() -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: "password",
                                kSecReturnData as String: true,
                                kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    static func delete() {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: "password"]
        SecItemDelete(q as CFDictionary)
    }
}

// MARK: - 备份流程

@MainActor
final class MigrateRunner: ObservableObject {
    static let shared = MigrateRunner()
    static let keepLocal = 6

    @Published var running = false
    @Published var step = ""
    @Published var progress: Double = 0
    @Published var lastResult: String?
    @Published var lastOK = true

    @Published var autoWeekly: Bool { didSet { ud.set(autoWeekly, forKey: "migAutoWeekly") } }
    @Published var uploadCloud: Bool { didSet { ud.set(uploadCloud, forKey: "migUploadCloud") } }
    /// 用户改过的勾选（id → 带不带），没改过的按路由器给的默认
    @Published var overrides: [String: Bool] { didSet { ud.set(overrides, forKey: "migOverrides") } }

    private let ud = UserDefaults.standard

    private init() {
        autoWeekly = ud.object(forKey: "migAutoWeekly") as? Bool ?? true
        uploadCloud = ud.object(forKey: "migUploadCloud") as? Bool ?? true
        overrides = ud.dictionary(forKey: "migOverrides") as? [String: Bool] ?? [:]
    }

    var lastDone: Date? {
        let t = ud.double(forKey: "migLastDone")
        return t > 0 ? Date(timeIntervalSince1970: t) : nil
    }

    func included(_ i: MigItem) -> Bool { overrides[i.id] ?? i.isDefault }

    func localFiles() -> [URL] { BackupStore.files(BackupStore.migPrefix) }

    /// 打包 → 分段下载 → 校验 → 加密 → 存手机 →（可选）传云端
    func run(api: RouterAPI, scan: MigScan, password: String, auto: Bool = false) async -> String {
        guard !running else { return "已经在备份了" }
        running = true
        progress = 0
        defer { running = false; step = "" }
        do {
            let include = scan.items.filter(included).map(\.id)
            step = "路由器正在打包…"
            let ex = try await api.lan("migrate.export", ["include": include], as: MigExport.self, timeout: 300)

            var buf = Data()
            buf.reserveCapacity(ex.size)
            var off = 0
            while off < ex.size {
                step = "下载 \(MigFmt.size(off)) / \(MigFmt.size(ex.size))"
                progress = Double(off) / Double(max(1, ex.size)) * 0.7
                let c = try await api.lan("migrate.chunk", ["offset": off, "size": 1_400_000], as: MigChunk.self, timeout: 60)
                guard let d = Data(base64Encoded: c.data), !d.isEmpty else { throw APIError.msg("下载出错，重新试一次") }
                buf.append(d)
                off += d.count
            }
            let sha = SHA256.hash(data: buf).map { String(format: "%02x", $0) }.joined()
            guard sha == ex.sha256 else { throw APIError.msg("下载的包校验不对，重新试一次") }

            step = "加密中…"
            progress = 0.75
            let plain = buf
            let enc = try await Task.detached(priority: .userInitiated) {
                try MigrateCrypto.encrypt(plain, password: password)
            }.value

            let f = DateFormatter()
            f.dateFormat = "yyyyMMdd-HHmmss"
            BackupStore.migrateLegacy(password: password)
            _ = try BackupStore.save(enc, prefix: BackupStore.migPrefix, keep: Self.keepLocal)
            progress = 0.8

            var cloudNote = ""
            if uploadCloud {
                do {
                    try await BackupStore.upload(enc, name: "rk-\(f.string(from: Date()))", api: api,
                                                 info: ["kind": "machine", "model": ex.sysinfo["model"] ?? "", "created": ex.created]) { i, n in
                        self.step = "上传云端 \(i + 1) / \(n)"
                        self.progress = 0.8 + 0.18 * Double(i) / Double(n)
                    }
                    cloudNote = "，云端也存了一份"
                } catch {
                    cloudNote = "；云端没传上：\(error.localizedDescription)"
                }
            }
            _ = try? await api.lan("migrate.done", as: MsgResp.self)
            progress = 1
            ud.set(Date().timeIntervalSince1970, forKey: "migLastDone")
            let msg = "\(auto ? "每周自动整机备份完成" : "整机备份完成")：\(MigFmt.size(enc.count))，\(ex.items) 项、\(ex.packages) 个软件包"
                + (ex.skippedCount > 0 ? "，跳过 \(ex.skippedCount) 个大文件" : "") + cloudNote
            lastResult = msg
            lastOK = !cloudNote.contains("没传上")
            return msg
        } catch {
            let m = (auto ? "每周自动整机备份失败：" : "") + error.localizedDescription
            lastResult = m
            lastOK = false
            return m
        }
    }

    nonisolated static func checkCloud(_ d: Data, _ r: URLResponse) throws {
        let code = (r as? HTTPURLResponse)?.statusCode ?? 0
        let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        if code == 404 || (code == 200 && obj == nil) {
            throw APIError.msg("云端 Worker 是旧版，要把仓库里的 cloud/worker.js 重新部署一次")
        }
        if (obj?["ok"] as? Bool) != true {
            throw APIError.msg(obj?["msg"] as? String ?? "云端返回 HTTP \(code)")
        }
    }

    func cloudList(api: RouterAPI) async throws -> [CloudBlob] {
        let cred = try await api.lan("migrate.cloud_cred", as: MigCred.self)
        var req = URLRequest(url: URL(string: "\(cred.url)/blobs")!, timeoutInterval: 20)
        req.setValue("Bearer \(cred.key)", forHTTPHeaderField: "Authorization")
        let (d, r) = try await URLSession.shared.data(for: req)
        try Self.checkCloud(d, r)
        return (try? JSONDecoder().decode(CloudBlobs.self, from: d))?.blobs ?? []
    }

    /// 打开 App 时调用：开了每周自动、记住了密码、在家里 Wi-Fi、离上次超过 7 天，就后台做一次
    func autoRunIfDue(api: RouterAPI) async -> String? {
        guard autoWeekly, !running, let pw = MigKeychain.load(), !pw.isEmpty else { return nil }
        if let last = lastDone, Date().timeIntervalSince(last) < 7 * 86400 { return nil }
        guard let scan = try? await api.lan("migrate.scan", as: MigScan.self, timeout: 60) else { return nil }   // 不在家就下次
        return await run(api: api, scan: scan, password: pw, auto: true)
    }
}

// MARK: - 页面：整机备份带哪些东西

struct MigrateView: View {
    @EnvironmentObject var api: RouterAPI
    @ObservedObject private var runner = MigrateRunner.shared
    @State private var scan: MigScan?
    @State private var scanning = false
    @State private var error: String?
    @State private var toast: String?

    private var totalSelected: Int { scan?.items.filter(runner.included).reduce(0) { $0 + $1.size } ?? 0 }
    private var hasPassword: Bool { MigKeychain.load() != nil }

    var body: some View {
        Form {
            Section {
                Text("把路由器上自己装的东西（脚本、服务、定时任务、配置、软件清单）打成一个包，用备份密码加密后存手机，换路由器时用来还原。要连家里 Wi-Fi。勾选会记住，每周自动备份也按这里的勾选。")
                    .font(.subheadline)
                if let last = runner.lastDone {
                    Text("上次整机备份：\(MigFmt.time(last))").font(.caption).foregroundStyle(.secondary)
                }
            }

            scanSection

            if scan != nil {
                Section {
                    Button {
                        Task { await start() }
                    } label: {
                        HStack {
                            Spacer()
                            if runner.running { ProgressView().padding(.trailing, 6) }
                            Text(runner.running ? runner.step : "现在整机备份（约 \(MigFmt.size(totalSelected))，压缩后更小）").font(.headline)
                            Spacer()
                        }
                    }
                    .disabled(runner.running || !hasPassword || totalSelected == 0)
                    if runner.running {
                        ProgressView(value: runner.progress)
                    }
                    if !hasPassword {
                        Text("先回上一页设备份密码").font(.caption).foregroundStyle(.orange)
                    }
                    if let r = runner.lastResult, !runner.running {
                        Text(r).font(.caption).foregroundStyle(runner.lastOK ? Theme.up : Theme.down)
                    }
                }
            }

            if let error {
                Section { Text(error).foregroundStyle(Theme.down) }
            }
        }
        .glassList()
        .navigationTitle("整机备份内容")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .task { if scan == nil { await doScan() } }
    }

    @ViewBuilder
    private var scanSection: some View {
        Section {
            Button {
                Task { await doScan() }
            } label: {
                HStack {
                    if scanning { ProgressView().padding(.trailing, 4) } else { Image(systemName: "magnifyingglass") }
                    Text(scan == nil ? "扫描路由器" : "重新扫描")
                }
            }
            .disabled(scanning || runner.running)
        } footer: {
            Text("录像、日志、缓存、单个超过 60 MB 的文件会自动跳过。")
        }

        if let scan {
            Section("路由器") {
                infoRow("型号", scan.sysinfo["model"] ?? "-")
                infoRow("系统", scan.sysinfo["description"] ?? scan.sysinfo["id"] ?? "-")
                infoRow("CPU 架构", scan.sysinfo["arch"] ?? scan.sysinfo["machine"] ?? "-")
                DisclosureGroup("自己装的软件包 \(scan.packages.count) 个") {
                    Text(scan.packages.joined(separator: "  ")).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                DisclosureGroup("pip 装的 Python 库 \(scan.pip.count) 个") {
                    Text(scan.pip.isEmpty ? "无" : scan.pip.joined(separator: "  ")).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                DisclosureGroup("开机自启的服务 \(scan.services.count) 个") {
                    Text(scan.services.joined(separator: "  ")).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                DisclosureGroup("改过的系统配置文件 \(scan.changed.count) 个（会一起带上）") {
                    Text(scan.changed.isEmpty ? "无" : scan.changed.joined(separator: "\n")).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }
            ForEach(scan.groups) { g in
                Section(g.name) {
                    ForEach(g.items) { item in
                        Toggle(isOn: Binding(get: { runner.included(item) },
                                             set: { runner.overrides[item.id] = $0 })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.label).font(.subheadline).lineLimit(2)
                                HStack(spacing: 6) {
                                    Text(MigFmt.size(item.size))
                                    if let s = item.skipped, s > 0 { Text("跳过 \(s) 个大文件") }
                                }
                                .font(.caption).foregroundStyle(.secondary)
                                if let b = item.biggest, !b.isEmpty {
                                    Text("大的：" + b.map { "\($0.name) \(MigFmt.size($0.size))" }.joined(separator: "、"))
                                        .font(.caption2).foregroundStyle(.secondary).lineLimit(3)
                                }
                                if let n = item.note, !n.isEmpty {
                                    Text(n).font(.caption2).foregroundStyle(.orange)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private func infoRow(_ k: String, _ v: String) -> some View {
        HStack { Text(k); Spacer(); Text(v).foregroundStyle(.secondary).multilineTextAlignment(.trailing) }
    }

    private func doScan() async {
        scanning = true
        defer { scanning = false }
        do {
            scan = try await api.lan("migrate.scan", as: MigScan.self, timeout: 90)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func start() async {
        guard let scan, let pw = MigKeychain.load() else { return }
        toast = await runner.run(api: api, scan: scan, password: pw)
    }
}
