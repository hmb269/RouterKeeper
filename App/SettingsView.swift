import SwiftUI
import UniformTypeIdentifiers
import Photos

struct SettingsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var draft = ConnSettings()
    @State private var loaded = false
    @State private var info: PingInfo?

    var body: some View {
        NavigationStack {
            PageScroll(title: "设置", subtitle: "连接 · 备份 · 外观") {
                EmptyView()
            } content: {
                CardSection(title: "连接",
                            footer: "服务器、端口、用户名、密码跟路由器 task_trigger.py 里的 MQTT_HOST / MQTT_PORT / MQTT_USERNAME / MQTT_PASSWORD 一样；令牌是里面的 HTTP_TOKEN；内网地址用来在家里 Wi-Fi 下改脚本（端口 8089）。") {
                    statusRow.padding(.vertical, 10)
                    RowDivider()
                    Button {
                        if api.isConnected { api.disconnect() } else { saveAndConnect() }
                    } label: {
                        Text(api.isConnected ? "断开" : (api.status == .connecting ? "正在连接…" : "连接"))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(api.isConnected ? Theme.down : Theme.accent)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.vertical, 12)
                    }
                    .buttonStyle(.plain)
                    .disabled(api.status == .connecting)
                    RowDivider()
                    field("服务器") {
                        TextField("xxxx.emqxsl.cn", text: $draft.host)
                            .keyboardType(.URL)
                    }
                    RowDivider()
                    field("端口") {
                        TextField("8883", text: $draft.port).keyboardType(.numberPad)
                    }
                    RowDivider()
                    field("用户名") {
                        TextField("用户名", text: $draft.username)
                    }
                    RowDivider()
                    field("密码") {
                        SecureField("密码", text: $draft.password)
                    }
                    RowDivider()
                    field("令牌") {
                        SecureField("HTTP_TOKEN", text: $draft.token)
                    }
                    RowDivider()
                    field("内网地址") {
                        TextField("192.168.31.2", text: $draft.lanHost)
                            .keyboardType(.numbersAndPunctuation)
                    }
                }

                if draft != api.settings {
                    PrimaryButton(title: "保存并重新连接", symbol: "arrow.triangle.2.circlepath") { saveAndConnect() }
                }

                WebConsoleCard()

                CardSection(footer: "路由器上所有会推送的东西（在家检测、空气、摄像头、自动化、脚本、定时任务……）一个个开关；推送账号的导入导出也在里面。") {
                    NavigationLink {
                        PushCenterView()
                    } label: {
                        HStack(spacing: 12) {
                            GradientIcon(symbol: "bell.badge.fill", colors: (Color(red: 0.35, green: 0.75, blue: 1.0), Color(red: 0.45, green: 0.40, blue: 1.0)), size: 34)
                            Text("推送管理").font(.subheadline.weight(.semibold))
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                        }
                        .padding(.vertical, 10)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!api.isConnected)
                }

                SafetyCard { restored in
                    draft = restored
                    saveAndConnect()
                }

                AppearanceCard()

                CardSection(footer: "小爱念消息要登录小米账号。登录失效时会提醒你，在这里填新的 passToken 就能换上，在外面也能换。") {
                    NavigationLink {
                        MiLoginView()
                    } label: {
                        HStack(spacing: 12) {
                            GradientIcon(symbol: "person.badge.key.fill", colors: (Color(red: 1.0, green: 0.55, blue: 0.25), Color(red: 1.0, green: 0.35, blue: 0.35)), size: 34)
                            Text("小米账号").font(.subheadline.weight(.semibold))
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                        }
                        .padding(.vertical, 10)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!api.isConnected)
                }

                if let info {
                    CardSection(title: "路由器") {
                        infoRow("时间", info.time + " " + info.weekday)
                        RowDivider()
                        infoRow("时区", info.zone)
                        RowDivider()
                        infoRow("负载", info.load)
                        if let free = info.memFreeMb, let total = info.memTotalMb {
                            RowDivider()
                            infoRow("可用内存", "\(free) / \(total) MB")
                        }
                        RowDivider()
                        infoRow("路由器端版本", info.version)
                    }
                }

                CardSection(footer: "App 在前台时连接，退到后台自动断开，不耗电。定时规则由路由器执行，跟手机无关。") {
                    infoRow("本机客户端 ID", api.clientID)
                    RowDivider()
                    infoRow("App 版本", Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                }
            }
            .onAppear {
                if !loaded {
                    draft = api.settings
                    loaded = true
                }
            }
            .task(id: api.connectGeneration) {
                guard api.isConnected else { return }
                info = try? await api.get("ping", as: PingInfo.self)
            }
        }
    }

    private func field<F: View>(_ label: String, @ViewBuilder _ input: () -> F) -> some View {
        HStack(spacing: 12) {
            Text(label)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .frame(width: 70, alignment: .leading)
            input()
                .font(.subheadline)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .multilineTextAlignment(.trailing)
        }
        .padding(.vertical, 12)
    }

    private func infoRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).font(.subheadline).foregroundStyle(.secondary)
            Spacer()
            Text(value).font(.subheadline).lineLimit(1).truncationMode(.middle)
        }
        .padding(.vertical, 12)
    }

    @ViewBuilder
    private var statusRow: some View {
        HStack(spacing: 12) {
            switch api.status {
            case .connected:
                GradientIcon(symbol: "checkmark", colors: (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)), size: 38)
                VStack(alignment: .leading, spacing: 2) {
                    Text("已连接").font(.headline)
                    Text(api.settings.host).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            case .connecting:
                GradientIcon(symbol: "ellipsis", colors: (.orange, .red), size: 38)
                Text("正在连接…").font(.headline)
                Spacer()
                ProgressView()
            case .idle:
                GradientIcon(symbol: "wifi.slash", colors: (.gray, Color(white: 0.3)), size: 38)
                Text("未连接").font(.headline)
            case .failed(let m):
                GradientIcon(symbol: "exclamationmark", colors: (Theme.down, Color(red: 0.8, green: 0.2, blue: 0.5)), size: 38)
                VStack(alignment: .leading, spacing: 2) {
                    Text("连接失败").font(.headline)
                    Text(m).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func saveAndConnect() {
        draft.host = draft.host.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.port = draft.port.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.lanHost = draft.lanHost.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.save()
        api.settings = draft
        api.reconnect()
    }
}

// MARK: - 备份与安全：备份与恢复、云端兜底、被盗应急清单（合成一张卡片）

struct SafetyCard: View {
    @EnvironmentObject var api: RouterAPI
    let onRestore: (ConnSettings) -> Void
    @ObservedObject private var auto = AutoBackup.shared
    @ObservedObject private var mig = MigrateRunner.shared
    @AppStorage("theftChecked") private var theftRaw = ""

    init(onRestore: @escaping (ConnSettings) -> Void) { self.onRestore = onRestore }

    var body: some View {
        CardSection(title: "备份与安全") {
            NavigationLink {
                BackupCenterView(onRestore: onRestore)
            } label: {
                row("备份与恢复", backupSummary, "lock.shield.fill", (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)),
                    subColor: MigKeychain.load() == nil ? .orange : .secondary)
            }
            .buttonStyle(.plain)
            RowDivider()
            NavigationLink {
                CloudSettingsView()
            } label: {
                row("云端兜底", "路由器没按时推送时由 Cloudflare 补发；离线时提醒你", "icloud.fill",
                    (Color(red: 0.40, green: 0.80, blue: 1.0), Color(red: 0.35, green: 0.45, blue: 1.0)))
            }
            .buttonStyle(.plain)
            .disabled(!api.isConnected)
            RowDivider()
            NavigationLink {
                TheftChecklistView()
            } label: {
                row("被盗应急清单", theftRaw.isEmpty ? "路由器丢了，照着清单把存过的密码一项项换掉" : "已处理 \(theftRaw.split(separator: ",").count) 项",
                    "exclamationmark.shield.fill", (Color(red: 1.0, green: 0.45, blue: 0.40), Color(red: 0.85, green: 0.25, blue: 0.35)))
            }
            .buttonStyle(.plain)
        }
    }

    private var backupSummary: String {
        guard MigKeychain.load() != nil else { return "还没设备份密码，自动备份暂停中" }
        var parts = ["设置备份 \(auto.count) 份"]
        if let d = mig.lastDone { parts.append("整机备份 \(MigFmt.day(d))") } else { parts.append("还没整机备份") }
        return parts.joined(separator: " · ")
    }

    private func row(_ title: String, _ sub: String, _ symbol: String, _ colors: (Color, Color), subColor: Color = .secondary) -> some View {
        HStack(spacing: 12) {
            GradientIcon(symbol: symbol, colors: colors, size: 32)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                Text(sub).font(.caption).foregroundStyle(subColor).lineLimit(2)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

// MARK: - 外观（主题颜色）

struct AppearanceCard: View {
    @ObservedObject private var theme = ThemeStore.shared

    private let cols = [GridItem(.adaptive(minimum: 92), spacing: 10)]

    var body: some View {
        CardSection(title: "外观", footer: "选一个预设，或者在下面自己调颜色（调了就变成「自定义」）。") {
            LazyVGrid(columns: cols, spacing: 10) {
                ForEach(ThemePreset.allCases) { p in
                    swatch(name: p.rawValue, palette: p.palette)
                }
                swatch(name: ThemeStore.customName, palette: theme.custom)
            }
            .padding(.vertical, 12)
            RowDivider()
            picker("主色", \.accent)
            RowDivider()
            picker("光晕 1（左上）", \.glow1)
            RowDivider()
            picker("光晕 2（右边）", \.glow2)
            RowDivider()
            picker("光晕 3（左下）", \.glow3)
            RowDivider()
            picker("底色", \.baseTop)
        }
    }

    private func swatch(name: String, palette: Palette) -> some View {
        let selected = theme.preset == name
        return Button {
            withAnimation(.easeInOut(duration: 0.3)) { theme.preset = name }
        } label: {
            VStack(spacing: 6) {
                ZStack {
                    LinearGradient(colors: [palette.baseTop.color, palette.baseBottom.color], startPoint: .top, endPoint: .bottom)
                    Circle().fill(palette.glow1.color.opacity(0.8)).frame(width: 34).blur(radius: 10).offset(x: -16, y: -10)
                    Circle().fill(palette.glow2.color.opacity(0.8)).frame(width: 36).blur(radius: 12).offset(x: 18, y: 2)
                    Circle().fill(palette.glow3.color.opacity(0.6)).frame(width: 28).blur(radius: 10).offset(x: -10, y: 16)
                    Circle().fill(palette.accent.color).frame(width: 12, height: 12)
                }
                .frame(height: 54)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(selected ? palette.accent.color : Color.white.opacity(0.12), lineWidth: selected ? 2 : 0.8))
                Text(name)
                    .font(.caption.weight(selected ? .semibold : .regular))
                    .foregroundStyle(selected ? palette.accent.color : Color.secondary)
            }
        }
        .buttonStyle(.plain)
    }

    private func picker(_ label: String, _ kp: WritableKeyPath<Palette, RGB>) -> some View {
        ColorPicker(selection: Binding(
            get: { theme.palette[keyPath: kp].color },
            set: { c in
                theme.edit { p in
                    p[keyPath: kp] = RGB(c)
                    if kp == \Palette.baseTop {
                        // 底色下半部分跟着变暗一点
                        let t = RGB(c)
                        p.baseBottom = RGB(t.r * 0.3, t.g * 0.3, t.b * 0.3)
                    }
                }
            }
        ), supportsOpacity: false) {
            Text(label).font(.subheadline)
        }
        .padding(.vertical, 8)
    }
}

// MARK: - 路由器端更新（App 里带着对应版本的 app_api.py）

enum BundledRouter {
    static var code: String? {
        guard let url = Bundle.main.url(forResource: "app_api", withExtension: "py") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }

    static var version: String? {
        guard let code else { return nil }
        for line in code.split(separator: "\n") where line.hasPrefix("VERSION = \"") {
            return line.replacingOccurrences(of: "VERSION = ", with: "").replacingOccurrences(of: "\"", with: "")
        }
        return nil
    }

    /// "1.10" > "1.9" 这种按数字比
    static func newer(_ a: String, than b: String) -> Bool {
        let x = a.split(separator: ".").compactMap { Int($0) }
        let y = b.split(separator: ".").compactMap { Int($0) }
        for i in 0..<max(x.count, y.count) {
            let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0
            if p != q { return p > q }
        }
        return false
    }
}

/// 路由器端：版本和更新、内存与运行状态、重启服务（放在任务页 TR3000 卡片里）
struct RouterUpdateRows: View {
    @EnvironmentObject var api: RouterAPI
    let routerVersion: String?
    let onUpdated: (String) -> Void

    @State private var busy = false
    @State private var message: String?
    @State private var ok = true
    @State private var confirm = false
    @State private var confirmRestart = false

    private var bundled: String { BundledRouter.version ?? "?" }

    private func restartService() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await api.get("system.restart", as: MsgResp.self, timeout: 10)
            ok = true
            message = r.msg
        } catch {
            ok = false
            message = error.localizedDescription
        }
    }
    private var needs: Bool {
        guard let r = routerVersion, let b = BundledRouter.version else { return false }
        return BundledRouter.newer(b, than: r)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                GradientIcon(symbol: needs ? "arrow.down.circle.fill" : "checkmark.seal.fill",
                             colors: needs ? (.orange, Color(red: 1.0, green: 0.4, blue: 0.4)) : (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)),
                             size: 32)
                VStack(alignment: .leading, spacing: 3) {
                    Text(needs ? "路由器端有新版本" : "路由器端已是最新")
                        .font(.subheadline.weight(.semibold))
                    Text("路由器 v" + (routerVersion ?? "?") + " · App 内置 v" + bundled)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    if needs, let e = UserDefaults.standard.string(forKey: "routerAutoUpdateErr") {
                        Text(e).font(.caption2).foregroundStyle(.orange)
                    }
                }
                Spacer()
                if busy {
                    ProgressView()
                } else {
                    Button {
                        if needs { Task { await update() } } else { confirm = true }
                    } label: {
                        Text(needs ? "更新" : "重新安装")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 7)
                            .foregroundStyle(needs ? Color.black.opacity(0.85) : Color.primary)
                            .background(needs ? AnyShapeStyle(Theme.accent.gradient) : AnyShapeStyle(Color.white.opacity(0.10)), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(BundledRouter.code == nil || routerVersion == nil)
                }
            }
            .padding(.vertical, 10)
            if let message {
                RowDivider()
                Text(message)
                    .font(.caption)
                    .foregroundStyle(ok ? Theme.up : Theme.down)
                    .padding(.vertical, 10)
            }
            RowDivider()
            NavigationLink {
                RouterMemView()
            } label: {
                HStack {
                    Label("内存与运行状态", systemImage: "memorychip")
                        .font(.subheadline.weight(.semibold))
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Theme.accent)
            .disabled(!api.isConnected)
            RowDivider()
            Button {
                confirmRestart = true
            } label: {
                Label("重启路由管家服务", systemImage: "arrow.triangle.2.circlepath")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 10)
            }
            .buttonStyle(.plain)
            .foregroundStyle(Theme.accent)
            .disabled(busy || !api.isConnected)
        }
        .confirmationDialog("重启路由管家服务？", isPresented: $confirmRestart, titleVisibility: .visible) {
            Button("重启") { Task { await restartService() } }
        } message: {
            Text("内网连不上、更新卡住时用。路由器上的任务、播报会停十秒左右。走外网也能用。")
        }
        .confirmationDialog("路由器已经是 v\(routerVersion ?? "?")，还要重新安装吗？", isPresented: $confirm, titleVisibility: .visible) {
            Button("重新安装") { Task { await update() } }
        }
    }

    private func update() async {
        guard let code = BundledRouter.code else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.lan("system.update", ["code": code], as: MsgResp.self, timeout: 45)
            ok = true
            message = r.msg
            onUpdated(bundled)
        } catch {
            ok = false
            message = error.localizedDescription
        }
    }
}


// MARK: - 备份 / 恢复连接设置（重装 App 后一键填回）

struct SettingsBackup: Codable {
    var v = 1
    var conn: ConnSettings
    var themePreset: String?
    var themeCustom: Palette?

    static let prefix = "路由管家设置:"

    func encoded() -> String {
        let d = (try? JSONEncoder().encode(self)) ?? Data()
        return Self.prefix + d.base64EncodedString()
    }

    static func decode(_ text: String) -> SettingsBackup? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = t.range(of: prefix) { t = String(t[r.upperBound...]) }
        t = t.components(separatedBy: .whitespacesAndNewlines).joined()
        guard let d = Data(base64Encoded: t) else { return nil }
        return try? JSONDecoder().decode(SettingsBackup.self, from: d)
    }
}

struct BackupFile: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    var data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

/// 全部备份：App 的连接设置 + 主题，路由器上的规则、渠道、脚本、云端兜底、脚本参数、电饭锅设置
struct BackupCard: View {
    @EnvironmentObject var api: RouterAPI
    let current: ConnSettings
    let onRestore: (ConnSettings) -> Void

    init(current: ConnSettings, onRestore: @escaping (ConnSettings) -> Void) {
        self.current = current
        self.onRestore = onRestore
    }

    @State private var message: String?
    @State private var ok = true
    @State private var busy = false
    @State private var pendingData: Data?
    @State private var askPw = false
    @State private var pwInput = ""
    @State private var pending: [String: Any]?
    @State private var pendingInfo = ""
    @ObservedObject private var auto = AutoBackup.shared

    var body: some View {
        CardSection(title: "恢复",
                    footer: "重装 App 后先点「从相簿找回连接设置」，路由器上的东西都还在；或者从备份文件恢复（要备份密码）。恢复路由器上的内容要连家里 Wi-Fi，恢复前路由器会先把现在的内容另存一份。") {
            Button {
                DocPicker.pickFile { url in readBackup(url) }
            } label: {
                row("从备份文件恢复", sub: "选一份「设置备份」：重装 App 或换手机后用", symbol: "square.and.arrow.down",
                    color: Color(red: 0.45, green: 0.75, blue: 1.0))
            }
            .buttonStyle(.plain)
            .disabled(busy)

            RowDivider()

            albumRow

            RowDivider()

            Button {
                let theme = ThemeStore.shared
                UIPasteboard.general.string = SettingsBackup(conn: current, themePreset: theme.preset,
                                                             themeCustom: theme.custom).encoded()
                ok = true
                message = "连接设置已复制到剪贴板"
            } label: {
                row("只复制连接设置", sub: nil, symbol: "doc.on.doc", color: .secondary)
            }
            .buttonStyle(.plain)
            .disabled(current.host.isEmpty)

            if let p = pending {
                // 直接在卡片里确认（文件选择器刚关上时弹确认框会被系统吞掉，看起来像没反应）
                RowDivider()
                VStack(alignment: .leading, spacing: 10) {
                    Text("读到备份").font(.subheadline.weight(.semibold))
                    Text(pendingInfo).font(.caption).foregroundStyle(.secondary)
                    HStack(spacing: 10) {
                        Button {
                            pending = nil
                            Task { await restore(p) }
                        } label: {
                            Text("恢复（覆盖现在的）")
                                .font(.subheadline.weight(.semibold))
                                .padding(.horizontal, 14).padding(.vertical, 8)
                                .foregroundStyle(Color.black.opacity(0.85))
                                .background(Theme.accent.gradient, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        Button("取消") { pending = nil }
                            .font(.subheadline)
                            .buttonStyle(.plain)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 10)
            }

            if busy || message != nil {
                RowDivider()
                HStack(spacing: 8) {
                    if busy { ProgressView() }
                    Text(message ?? "处理中…")
                        .font(.caption)
                        .foregroundStyle(ok ? Theme.up : Theme.down)
                }
                .padding(.vertical, 10)
            }
        }
        .alert("输入备份密码", isPresented: $askPw) {
            SecureField("备份密码", text: $pwInput)
            Button("取消", role: .cancel) { pendingData = nil; pwInput = "" }
            Button("解开") {
                if let d = pendingData { openBackup(d, password: pwInput) }
                pwInput = ""
            }
        } message: {
            Text("这份备份是加密的")
        }
    }

    // MARK: - 重装后从相簿找回连接设置

    private var albumRow: some View {
        Button {
            Task { await recoverFromAlbum() }
        } label: {
            row("从相簿找回连接设置", sub: "重装 App 后用：小组件用的加密相簿里存着连接设置",
                symbol: "photo.on.rectangle", color: Color(red: 1.0, green: 0.6, blue: 0.3))
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    private func recoverFromAlbum() async {
        if !AlbumShare.authorized {
            let st = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
            guard st == .authorized || st == .limited else {
                ok = false; message = "没有相册权限，读不到"
                return
            }
        }
        guard let (c, _) = AlbumShare.read(), !c.host.isEmpty else {
            ok = false; message = "相簿里没找到（以前没开过电饭锅小组件，或者相簿被删了）"
            return
        }
        var conn = current
        conn.host = c.host; conn.port = c.port; conn.username = c.username
        conn.password = c.password; conn.token = c.token
        ok = true
        message = "已找回连接设置，正在连接…"
        onRestore(conn)
    }

    private func row(_ title: String, sub: String?, symbol: String, color: Color) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).font(.body.weight(.semibold)).foregroundStyle(color).frame(width: 26)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold))
                if let sub { Text(sub).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer()
        }
        .padding(.vertical, 11)
        .contentShape(Rectangle())
    }

    private static func stamp() -> String {
        let f = DateFormatter()
        f.dateFormat = "yyyyMMdd-HHmm"
        return f.string(from: Date())
    }

    // MARK: - 恢复

    private func readBackup(_ url: URL) {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        // iCloud 里的文件可能还没下载到手机，用文件协调器读会先下载
        var data: Data?
        var coordErr: NSError?
        NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &coordErr) { u in
            data = try? Data(contentsOf: u)
        }
        if data == nil { data = try? Data(contentsOf: url) }
        guard let data else {
            ok = false
            message = "读不了这个文件" + (coordErr.map { "：\($0.localizedDescription)" } ?? "")
            return
        }
        if data.prefix(6) == MigrateCrypto.magic, MigKeychain.load() == nil {
            pendingData = data
            askPw = true
            return
        }
        openBackup(data, password: MigKeychain.load() ?? "")
    }

    private func openBackup(_ data: Data, password: String) {
        pendingData = nil
        let content: BackupStore.Content
        do {
            content = try BackupStore.open(data, password: password)
        } catch {
            ok = false
            message = error.localizedDescription
            return
        }
        guard case .settings(let obj) = content else {
            ok = false
            message = "这是整机备份，换路由器时用「整机还原」（还在做）。这里选「设置备份」。"
            return
        }
        let r = obj["router"] as? [String: Any] ?? [:]
        let rules = ((r["rules"] as? [String: Any])?["rules"] as? [Any])?.count ?? 0
        let scripts = (r["scripts"] as? [Any])?.count ?? 0
        let hooks = ((r["channels"] as? [String: Any])?["webhooks"] as? [Any])?.count ?? 0
        message = nil
        pendingInfo = "备份时间：\(r["created"] as? String ?? "?")\n\(rules) 条规则 · \(hooks) 个 Webhook · \(scripts) 个脚本"
        pending = obj
    }

    private func restore(_ obj: [String: Any]) async {
        busy = true
        defer { busy = false }
        // 1. App 这边：连接设置和主题
        if let appObj = obj["app"],
           let d = try? JSONSerialization.data(withJSONObject: appObj),
           let b = try? JSONDecoder().decode(SettingsBackup.self, from: d) {
            if let p = b.themeCustom { ThemeStore.shared.custom = p }
            if let t = b.themePreset { ThemeStore.shared.preset = t }
            if b.conn != api.settings {
                message = "已恢复连接设置，正在连接路由器…"
                onRestore(b.conn)
                for _ in 0..<40 where !api.isConnected {
                    try? await Task.sleep(nanoseconds: 500_000_000)
                }
            }
        }
        // 2. 路由器这边：走内网
        guard let router = obj["router"] else { return }
        message = "正在恢复路由器上的内容…"
        // 刚重装时第一次连内网会弹「本地网络」权限，点允许之前那次会失败，所以多试几次
        var lastErr = ""
        for attempt in 0..<4 {
            do {
                let r = try await api.lan("backup.import", ["backup": router], as: MsgResp.self, timeout: 60)
                ok = true
                message = r.msg
                return
            } catch {
                lastErr = error.localizedDescription
                if attempt < 3 {
                    message = "连路由器内网…（如果弹出「本地网络」权限，点允许）"
                    try? await Task.sleep(nanoseconds: 4_000_000_000)
                }
            }
        }
        ok = false
        message = "连接设置已恢复，路由器上的内容没恢复：\(lastErr)。回家连上 Wi-Fi 再恢复一次。"
    }
}


/// 选备份文件（原生 UIDocumentPicker，选中后拷一份到 App 里，iCloud 文件也会先下载）
struct BackupPicker: UIViewControllerRepresentable {
    let onPick: (URL) -> Void

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let vc = UIDocumentPickerViewController(forOpeningContentTypes: [.json, .plainText, .data, .item], asCopy: true)
        vc.allowsMultipleSelection = false
        vc.delegate = context.coordinator
        return vc
    }

    func updateUIViewController(_ vc: UIDocumentPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(onPick) }

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        let onPick: (URL) -> Void
        init(_ f: @escaping (URL) -> Void) { onPick = f }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            if let u = urls.first { onPick(u) }
        }
    }
}
