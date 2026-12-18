import SwiftUI
import UIKit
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

struct MigExportState: Decodable {
    var state: String
    var since: Int?
    var phase: String?
    var pct: Int?
    var msg: String?
    var size: Int?
    var sha256: String?
    var items: Int?
    var skipped: [String]?
    var skippedCount: Int?
    var packages: Int?
    var pip: Int?
    var sysinfo: [String: String]?
    var created: String?

    var export: MigExport? {
        guard state == "done", let size, let sha256 else { return nil }
        return MigExport(size: size, sha256: sha256, items: items ?? 0, skipped: skipped ?? [], skippedCount: skippedCount ?? 0,
                         packages: packages ?? 0, pip: pip ?? 0, sysinfo: sysinfo ?? [:], created: created ?? "")
    }
}

struct MigChunk: Decodable { var offset: Int; var data: String; var total: Int }
struct MigCred: Codable { var url: String; var key: String }

struct CloudBlob: Decodable, Identifiable, Hashable {
    var name: String
    var parts: Int
    var size: Int
    var at: String
    var sha256: String?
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
            // 切到别的 App 时多要一点后台时间；真被挂起也没关系，路由器照样打包，回来接着等
            let bg = UIApplication.shared.beginBackgroundTask(withName: "整机备份")
            defer { if bg != .invalid { UIApplication.shared.endBackgroundTask(bg) } }

            step = "路由器正在打包…"
            var st = try await api.lan("migrate.export", ["include": include, "bg": true], as: MigExportState.self, timeout: 30)
            var misses = 0
            while st.state == "running" {
                let pct = st.pct ?? 0
                step = st.phase == "扫描" ? "路由器在扫描要带的东西…" : (st.phase == "校验" ? "路由器在校验…" : "路由器正在压缩 \(pct)%（已用 \(st.since ?? 0) 秒）")
                progress = 0.4 * Double(pct) / 100
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                do {
                    st = try await api.lan("migrate.export_status", as: MigExportState.self, timeout: 15)
                    misses = 0
                } catch {
                    misses += 1
                    if misses > 30 { throw error }
                }
            }
            if st.state == "error" { throw APIError.msg(st.msg ?? "路由器打包失败") }
            guard let ex = st.export else { throw APIError.msg("路由器上的包不见了，再点一次") }

            var buf = Data()
            buf.reserveCapacity(ex.size)
            var off = 0
            while off < ex.size {
                step = "下载 \(MigFmt.size(off)) / \(MigFmt.size(ex.size))"
                progress = 0.4 + Double(off) / Double(max(1, ex.size)) * 0.35
                var got: MigChunk?
                for i in 0..<4 {           // 一块下坏了重试，不用整个重来
                    do { got = try await api.lan("migrate.chunk", ["offset": off, "size": 1_400_000], as: MigChunk.self, timeout: 60); break }
                    catch { if i == 3 { throw error }; try? await Task.sleep(nanoseconds: 2_000_000_000) }
                }
                guard let c = got else { throw APIError.msg("下载出错，重新试一次") }
                guard let d = Data(base64Encoded: c.data), !d.isEmpty else { throw APIError.msg("下载出错，重新试一次") }
                buf.append(d)
                off += d.count
            }
            let sha = SHA256.hash(data: buf).map { String(format: "%02x", $0) }.joined()
            guard sha == ex.sha256 else { throw APIError.msg("下载的包校验不对，重新试一次") }

            step = "加密中…"
            progress = 0.77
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
        // 1.2 以前的 Worker 没有备份功能：GET 会回 405「要用 POST」，PUT 也一样
        if code == 404 || code == 405 || (code == 200 && obj == nil) {
            throw APIError.msg("云端 Worker 是旧版，没有备份功能：要把仓库里的 cloud/worker.js 重新部署一次")
        }
        if (obj?["ok"] as? Bool) != true {
            throw APIError.msg(obj?["msg"] as? String ?? "云端返回 HTTP \(code)")
        }
    }

    func cloudList(api: RouterAPI) async throws -> [CloudBlob] {
        let cred = try await CloudCred.get(api: api)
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

// MARK: - 整机还原

struct RestorePlan: Decodable {
    struct Item: Decodable, Identifiable, Hashable {
        var id: String
        var label: String
        var group: String
        var path: String
        var size: Int
        var exists: Bool
        var isDefault: Bool
        enum CodingKeys: String, CodingKey { case id, label, group, path, size, exists; case isDefault = "default" }
    }
    struct Conf: Decodable, Hashable {
        var name: String
        var isDefault: Bool
        enum CodingKeys: String, CodingKey { case name; case isDefault = "default" }
    }
    var created: String
    var from: [String: String]
    var now: [String: String]
    var sameBoard: Bool
    var sameArch: Bool
    var items: [Item]
    var configs: [Conf]
    var packagesMissing: [String]
    var pipMissing: [String]
    var services: [String]
}

struct RestoreStatus: Decodable {
    var running: Bool
    var done: Bool
    var ok: Bool
    var step: String
    var log: [String]
    var reboot: Bool
    var pct: Int?
}

struct MigrateRestoreView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var files: [URL] = BackupStore.files(BackupStore.migPrefix)
    @State private var plain: Data?
    @State private var plainName = ""
    @State private var askPw = false
    @State private var pwInput = ""
    @State private var pending: (Data, String)?
    @State private var busy = false
    @State private var step = ""
    @State private var progress: Double = 0
    @State private var plan: RestorePlan?
    @State private var selItems: Set<String> = []
    @State private var selConfigs: Set<String> = []
    @State private var doPackages = true
    @State private var doPip = true
    @State private var doServices = true
    @State private var status: RestoreStatus?
    @State private var error: String?
    @State private var exportURL: URL?
    @State private var confirmApply = false

    var body: some View {
        Form {
            if plain == nil {
                chooseSection
            } else if let status {
                statusSection(status)
            } else if let plan {
                planSections(plan)
            } else {
                loadedSection
            }
            if busy {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(step).font(.subheadline)
                        ProgressView(value: progress)
                    }
                }
            }
            if let error {
                Section { Text(error).foregroundStyle(Theme.down) }
            }
        }
        .glassList()
        .navigationTitle("整机还原")
        .navigationBarTitleDisplayMode(.inline)
        .alert("输入备份密码", isPresented: $askPw) {
            SecureField("备份密码", text: $pwInput)
            Button("取消", role: .cancel) { pending = nil; pwInput = "" }
            Button("解开") {
                if let p = pending { Task { await open(p.0, name: p.1, password: pwInput) } }
                pwInput = ""
            }
        }
        .confirmationDialog("开始还原到这台路由器？", isPresented: $confirmApply, titleVisibility: .visible) {
            Button("开始还原", role: .destructive) { Task { await apply() } }
        } message: {
            Text("会先把要被覆盖的文件备份到路由器 /root/还原前备份-*.tar.gz。装软件包要能上网，可能要几分钟。")
        }
    }

    // MARK: 选备份

    private var chooseSection: some View {
        Group {
            Section {
                Text("换了新路由器，或者路由器重刷了系统，用整机备份把脚本、服务、定时任务、配置、软件一次装回去。")
                    .font(.subheadline)
            }
            Section("选一份整机备份") {
                if files.isEmpty { Text("手机上还没有整机备份").foregroundStyle(.secondary) }
                ForEach(files, id: \.self) { u in
                    Button {
                        Task { await pick(u) }
                    } label: {
                        HStack {
                            Image(systemName: "externaldrive.fill").foregroundStyle(Color(red: 0.75, green: 0.5, blue: 1.0))
                            VStack(alignment: .leading) {
                                Text(MigFmt.time(BackupStore.modDate(u))).foregroundStyle(.primary)
                                Text(MigFmt.size(BackupStore.size(u))).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .disabled(busy)
                }
                Button {
                    DocPicker.pickFile { url in
                        let ok = url.startAccessingSecurityScopedResource()
                        defer { if ok { url.stopAccessingSecurityScopedResource() } }
                        guard let d = try? Data(contentsOf: url) else { error = "读不到这个文件"; return }
                        Task { await decrypt(d, name: url.deletingPathExtension().lastPathComponent) }
                    }
                } label: { Label("从「文件」里选（iCloud 云盘、电脑传来的）…", systemImage: "folder") }
                .disabled(busy)
            }
            Section {
                Text("""
                1. 新路由器刷好 ImmortalWrt，设好网络，能上网，开 SSH。
                2. 在这里选备份 →「导出给新路由器」，把解密后的包用 WinSCP 传到路由器 /tmp/。
                3. SSH 里运行：
                   mkdir -p /tmp/r && tar xzf /tmp/整机包.tar.gz -C /tmp/r && sh /tmp/r/bootstrap.sh
                4. App「设置」里把内网地址改成新路由器，再回到这页点「还原到这台路由器」，其余的全部自动装回。
                """)
                .font(.caption.monospaced())
                .textSelection(.enabled)
            } header: { Text("全新的路由器怎么弄") } footer: {
                Text("同一台路由器重装、或者路由管家还能连上的，直接「还原到这台路由器」就行，不用前三步。bootstrap.sh 只在今天以后的整机备份里有。")
            }
        }
    }

    // MARK: 解开之后

    private var loadedSection: some View {
        Group {
            Section {
                LabeledContent("备份", value: plainName)
                LabeledContent("大小", value: MigFmt.size(plain?.count ?? 0))
            } footer: { Text("已经用密码解开了。") }
            Section {
                Button { Task { await upload() } } label: {
                    Label("还原到现在这台路由器", systemImage: "arrow.down.to.line.circle.fill")
                }
                .disabled(busy || !api.isConnected)
                if let exportURL {
                    ShareLink(item: exportURL) { Label("导出给新路由器（解密后的包）", systemImage: "square.and.arrow.up") }
                } else {
                    Button { makeExport() } label: { Label("导出给新路由器（解密后的包）", systemImage: "square.and.arrow.up") }
                }
                Button("换一份", role: .cancel) { plain = nil; plan = nil; exportURL = nil }
            } footer: {
                Text("先传上去、看清楚要装哪些，再确认，不会马上动手。导出的包没有加密，用完删掉。")
            }
        }
    }

    // MARK: 还原计划

    @ViewBuilder
    private func planSections(_ p: RestorePlan) -> some View {
        Section {
            LabeledContent("备份来自", value: (p.from["model"] ?? "?") + " · " + p.created)
            LabeledContent("这台路由器", value: p.now["model"] ?? "?")
            if !p.sameArch {
                Label("CPU 架构不一样（\(p.from["arch"] ?? "?") → \(p.now["arch"] ?? "?")）：mihomo、ffmpeg 这类程序本体用不了，要重新下载对应版本。脚本和配置照常。", systemImage: "exclamationmark.triangle.fill")
                    .font(.caption).foregroundStyle(.orange)
            } else if !p.sameBoard {
                Label("不是同一型号：网络、无线设置默认不还原（跟硬件绑定）。", systemImage: "info.circle.fill")
                    .font(.caption).foregroundStyle(.secondary)
            }
        } header: { Text("还原计划") }

        Section {
            Toggle("装缺的软件包（\(p.packagesMissing.count) 个）", isOn: $doPackages)
            if !p.packagesMissing.isEmpty {
                Text(p.packagesMissing.joined(separator: "  ")).font(.caption2.monospaced()).foregroundStyle(.secondary)
            }
            Toggle("装缺的 Python 库（\(p.pipMissing.count) 个）", isOn: $doPip)
            Toggle("恢复开机自启（\(p.services.count) 个服务）", isOn: $doServices)
        } header: { Text("软件") } footer: { Text("装软件要路由器能上网，可能要几分钟。") }

        let groups = Dictionary(grouping: p.items, by: \.group)
        ForEach(groups.keys.sorted(), id: \.self) { g in
            Section(g) {
                ForEach(groups[g] ?? []) { it in
                    Toggle(isOn: Binding(get: { selItems.contains(it.id) }, set: { on in
                        if on { selItems.insert(it.id) } else { selItems.remove(it.id) }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(it.label).font(.subheadline).lineLimit(2)
                            Text(MigFmt.size(it.size) + (it.exists ? " · 会覆盖现有的" : " · 新放")).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }

        if selItems.contains("etc:config") {
            Section {
                ForEach(p.configs, id: \.name) { c in
                    Toggle(isOn: Binding(get: { selConfigs.contains(c.name) }, set: { on in
                        if on { selConfigs.insert(c.name) } else { selConfigs.remove(c.name) }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(c.name)
                            if !c.isDefault {
                                Text("跟硬件绑定，换了型号别开；开了还原完要重启路由器").font(.caption).foregroundStyle(.orange)
                            }
                        }
                    }
                }
            } header: { Text("/etc/config 里还原哪些") } footer: {
                Text("dhcp = 固定 IP 绑定，firewall = 端口转发，system = 主机名和时区。")
            }
        }

        Section {
            Button { confirmApply = true } label: {
                HStack { Spacer(); Text("开始还原").font(.headline); Spacer() }
            }
            .disabled(busy)
        }
    }

    // MARK: 进度

    @ViewBuilder
    private func statusSection(_ s: RestoreStatus) -> some View {
        Section {
            HStack {
                if s.running { ProgressView().padding(.trailing, 6) }
                else { Image(systemName: s.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill").foregroundStyle(s.ok ? Theme.up : .orange) }
                Text(s.running ? s.step : (s.ok ? "还原完成" : "还原完成，有几处要看一下")).font(.headline)
            }
            if let p = s.pct {
                VStack(alignment: .leading, spacing: 4) {
                    ProgressView(value: Double(p), total: 100)
                    Text("\(p)%").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                }
            }
            ForEach(Array(s.log.enumerated()), id: \.offset) { _, line in
                Text(line).font(.caption.monospaced()).foregroundStyle(line.hasPrefix("⚠️") ? Color.orange : Color.secondary)
            }
        } header: { Text("还原进度") }
        if s.done && s.reboot {
            Section {
                Button(role: .destructive) {
                    Task { _ = try? await api.lan("migrate.reboot", as: MsgResp.self); error = "路由器正在重启，1~2 分钟后再连" }
                } label: { Label("重启路由器（网络 / 无线设置要重启才生效）", systemImage: "restart.circle") }
            }
        }
    }

    // MARK: 动作

    private func pick(_ u: URL) async {
        guard let d = try? Data(contentsOf: u) else { error = "读不到这个文件"; return }
        await decrypt(d, name: u.deletingPathExtension().lastPathComponent)
    }

    private func decrypt(_ d: Data, name: String) async {
        if let pw = MigKeychain.load() {
            await open(d, name: name, password: pw)
        } else {
            pending = (d, name)
            askPw = true
        }
    }

    private func open(_ d: Data, name: String, password: String) async {
        busy = true
        step = "解密中…"
        progress = 0.1
        defer { busy = false }
        do {
            let content = try await Task.detached(priority: .userInitiated) { try BackupStore.open(d, password: password) }.value
            guard case .machine(let tar) = content else { error = "这是「设置备份」，整机还原要选「整机备份」"; return }
            plain = tar
            plainName = name
            error = nil
        } catch {
            if MigKeychain.load() == password, d.prefix(6) == MigrateCrypto.magic {
                pending = (d, name)            // 记住的密码打不开（可能是旧密码加密的），让用户自己输
                askPw = true
            }
            self.error = error.localizedDescription
        }
    }

    private func makeExport() {
        guard let plain else { return }
        let u = FileManager.default.temporaryDirectory.appendingPathComponent("整机包-\(plainName).tar.gz")
        do {
            try plain.write(to: u, options: .atomic)
            exportURL = u
        } catch { self.error = error.localizedDescription }
    }

    private func upload() async {
        guard let plain else { return }
        busy = true
        defer { busy = false }
        do {
            let part = 1024 * 1024
            var off = 0
            while off < plain.count {
                step = "传到路由器 \(MigFmt.size(off)) / \(MigFmt.size(plain.count))"
                progress = Double(off) / Double(plain.count)
                let chunk = plain.subdata(in: off..<min(plain.count, off + part))
                _ = try await api.lan("migrate.restore_chunk", ["offset": off, "data": chunk.base64EncodedString()], as: EmptyResp.self, timeout: 60)
                off += chunk.count
            }
            step = "路由器在看包里有什么…"
            progress = 1
            let sha = SHA256.hash(data: plain).map { String(format: "%02x", $0) }.joined()
            let p = try await api.lan("migrate.restore_plan", ["sha256": sha], as: RestorePlan.self, timeout: 120)
            var sel = Set(p.items.filter(\.isDefault).map(\.id))
            if p.sameBoard, p.items.contains(where: { $0.id == "etc:config" }) { sel.insert("etc:config") }   // 同型号默认还原 DHCP 绑定、防火墙等
            selItems = sel
            selConfigs = Set(p.configs.filter(\.isDefault).map(\.name))
            doPackages = !p.packagesMissing.isEmpty
            doPip = !p.pipMissing.isEmpty
            plan = p
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func apply() async {
        do {
            _ = try await api.lan("migrate.restore_apply", ["items": Array(selItems), "configs": Array(selConfigs),
                                                             "packages": doPackages, "pip": doPip, "services": doServices],
                                  as: MsgResp.self)
        } catch {
            self.error = error.localizedDescription
            return
        }
        var misses = 0
        var sawRunning = false
        while true {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            if let s = try? await api.lan("migrate.restore_status", as: RestoreStatus.self, timeout: 10) {
                misses = 0
                if !s.running && !s.done && sawRunning { break }     // 路由管家服务重启过，状态清空了：按上次看到的为准
                sawRunning = sawRunning || s.running
                status = s
                if s.done { break }
            } else {
                misses += 1                  // 路由管家服务重启时会连不上一会
                if misses > 40 { error = "很久没连上路由器，到路由器上看 logread 确认一下"; break }
            }
        }
    }
}
