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

    enum CodingKeys: String, CodingKey {
        case id, path, group, label, size, files, skipped, note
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
    static let folderName = "整机备份"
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

    var folder: URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        return docs.appendingPathComponent(Self.folderName, isDirectory: true)
    }

    func localFiles() -> [URL] {
        let fm = FileManager.default
        let names = (try? fm.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasSuffix(".rkbak") }.sorted(by: >).map { folder.appendingPathComponent($0) }
    }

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
            f.dateFormat = "yyyyMMdd-HHmm"
            let name = "整机备份-\(f.string(from: Date())).rkbak"
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try enc.write(to: folder.appendingPathComponent(name), options: .atomic)
            for old in localFiles().dropFirst(Self.keepLocal) { try? FileManager.default.removeItem(at: old) }
            progress = 0.8

            var cloudNote = ""
            if uploadCloud {
                do {
                    let cred = try await api.lan("migrate.cloud_cred", as: MigCred.self)
                    try await uploadToCloud(enc, name: "rk-\(f.string(from: Date()))", cred: cred,
                                            info: ["model": ex.sysinfo["model"] ?? "", "created": ex.created])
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

    private func uploadToCloud(_ data: Data, name: String, cred: MigCred, info: [String: String]) async throws {
        let part = 20 * 1024 * 1024
        let parts = max(1, (data.count + part - 1) / part)
        for i in 0..<parts {
            step = "上传云端 \(i + 1) / \(parts)"
            progress = 0.8 + 0.18 * Double(i) / Double(parts)
            let slice = data.subdata(in: (i * part)..<min(data.count, (i + 1) * part))
            var req = URLRequest(url: URL(string: "\(cred.url)/blob/\(name)/\(i)")!, timeoutInterval: 180)
            req.httpMethod = "PUT"
            req.setValue("Bearer \(cred.key)", forHTTPHeaderField: "Authorization")
            req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
            let (d, r) = try await URLSession.shared.upload(for: req, from: slice)
            try Self.checkCloud(d, r)
        }
        var req = URLRequest(url: URL(string: "\(cred.url)/blob/\(name)/done")!, timeoutInterval: 30)
        req.httpMethod = "POST"
        req.setValue("Bearer \(cred.key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        req.httpBody = try JSONSerialization.data(withJSONObject: ["parts": parts, "size": data.count, "sha256": sha, "info": info])
        let (d, r) = try await URLSession.shared.data(for: req)
        try Self.checkCloud(d, r)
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

// MARK: - 页面

struct MigrateView: View {
    @EnvironmentObject var api: RouterAPI
    @ObservedObject private var runner = MigrateRunner.shared
    @State private var scan: MigScan?
    @State private var scanning = false
    @State private var error: String?
    @State private var pw1 = ""
    @State private var pw2 = ""
    @State private var remember = MigKeychain.load() != nil
    @State private var savedPw = MigKeychain.load() != nil
    @State private var files: [URL] = []
    @State private var cloud: [CloudBlob]?
    @State private var cloudErr: String?
    @State private var toast: String?

    private var totalSelected: Int { scan?.items.filter(runner.included).reduce(0) { $0 + $1.size } ?? 0 }
    private var passwordOK: Bool { savedPw && pw1.isEmpty ? true : (pw1.count >= 6 && pw1 == pw2) }

    var body: some View {
        Form {
            Section {
                Text("把路由器上自己装的东西（脚本、服务、定时任务、配置、软件清单）打成一个包，在手机上用你的密码加密后保存，换路由器时用来还原。要连家里 Wi-Fi。")
                    .font(.subheadline)
                if let last = runner.lastDone {
                    Text("上次整机备份：\(last.formatted(date: .abbreviated, time: .shortened))").font(.caption).foregroundStyle(.secondary)
                }
            }

            scanSection

            if scan != nil {
                passwordSection
                Section {
                    Toggle("同时传到云端（Cloudflare）", isOn: $runner.uploadCloud)
                    Toggle("每周自动备份一次", isOn: $runner.autoWeekly)
                } footer: {
                    Text("云端用的是「云端兜底」那个 Worker，只存加密后的文件，保留最近 4 份。每周自动备份要「记住密码」，在家里 Wi-Fi 下打开 App 时进行。")
                }
                Section {
                    Button {
                        Task { await start() }
                    } label: {
                        HStack {
                            Spacer()
                            if runner.running { ProgressView().padding(.trailing, 6) }
                            Text(runner.running ? runner.step : "开始整机备份（约 \(MigFmt.size(totalSelected))，压缩后更小）").font(.headline)
                            Spacer()
                        }
                    }
                    .disabled(runner.running || !passwordOK || totalSelected == 0)
                    if runner.running {
                        ProgressView(value: runner.progress)
                    }
                    if let r = runner.lastResult, !runner.running {
                        Text(r).font(.caption).foregroundStyle(runner.lastOK ? Theme.up : Theme.down)
                    }
                }
            }

            localSection
            cloudSection

            if let error {
                Section { Text(error).foregroundStyle(Theme.down) }
            }
        }
        .glassList()
        .navigationTitle("整机备份")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .onAppear { files = runner.localFiles() }
        .onChange(of: runner.running) { _, r in if !r { files = runner.localFiles() } }
    }

    // MARK: 扫描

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

    // MARK: 密码

    private var passwordSection: some View {
        Section {
            if savedPw {
                HStack {
                    Label("已记住密码", systemImage: "key.fill").foregroundStyle(Theme.up)
                    Spacer()
                    Button("忘掉", role: .destructive) {
                        MigKeychain.delete()
                        savedPw = false
                        remember = false
                    }
                }
                Text("想换密码就在下面输新的；留空就用记住的。").font(.caption).foregroundStyle(.secondary)
            }
            SecureField(savedPw ? "新密码（可留空）" : "密码，至少 6 位", text: $pw1)
            SecureField("再输一次", text: $pw2)
            Toggle("记住密码（存在这台 iPhone 的钥匙串）", isOn: $remember)
        } header: {
            Text("加密密码")
        } footer: {
            Text("还原时要用这个密码。**忘了密码，备份就打不开**，没有任何办法找回。记住的密码只在这台 iPhone 的钥匙串里，不在路由器、云端或备份文件里；换手机要自己记得。")
        }
    }

    // MARK: 手机上的备份

    private var localSection: some View {
        Section {
            if files.isEmpty {
                Text("还没有").foregroundStyle(.secondary)
            }
            ForEach(files, id: \.self) { u in
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(u.deletingPathExtension().lastPathComponent).font(.subheadline)
                        Text(MigFmt.size((try? FileManager.default.attributesOfItem(atPath: u.path)[.size] as? Int) ?? 0))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    ShareLink(item: u) { Image(systemName: "square.and.arrow.up") }
                }
            }
            .onDelete { idx in
                for i in idx { try? FileManager.default.removeItem(at: files[i]) }
                files = runner.localFiles()
            }
        } header: {
            Text("手机上的整机备份")
        } footer: {
            Text("在「文件 › 我的 iPhone › 路由管家 › 整机备份」，留最近 \(MigrateRunner.keepLocal) 份。删 App 会一起删掉，点分享按钮可以存到 iCloud 云盘或发到电脑。")
        }
    }

    // MARK: 云端

    private var cloudSection: some View {
        Section {
            Button {
                Task {
                    do {
                        cloud = try await runner.cloudList(api: api)
                        cloudErr = nil
                    } catch { cloudErr = error.localizedDescription }
                }
            } label: { Label("看看云端有哪些", systemImage: "icloud") }
            if let cloud {
                if cloud.isEmpty { Text("云端还没有").foregroundStyle(.secondary) }
                ForEach(cloud) { b in
                    HStack {
                        Text(b.at).font(.subheadline.monospacedDigit())
                        Spacer()
                        Text(MigFmt.size(b.size)).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            if let cloudErr { Text(cloudErr).font(.caption).foregroundStyle(Theme.down) }
        } header: { Text("云端的整机备份") }
    }

    // MARK: 动作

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
        guard let scan else { return }
        let pw: String
        if !pw1.isEmpty {
            guard pw1 == pw2, pw1.count >= 6 else { toast = "两次密码不一样，或者少于 6 位"; return }
            pw = pw1
        } else if let saved = MigKeychain.load() {
            pw = saved
        } else {
            toast = "先设一个密码"
            return
        }
        if remember { MigKeychain.save(pw); savedPw = true } else { MigKeychain.delete(); savedPw = false }
        let m = await runner.run(api: api, scan: scan, password: pw)
        pw1 = ""
        pw2 = ""
        toast = m
        files = runner.localFiles()
    }
}
