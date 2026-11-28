import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var draft = ConnSettings()
    @State private var loaded = false
    @State private var info: PingInfo?

    var body: some View {
        NavigationStack {
            PageScroll(title: "设置", subtitle: "连接 · 外观 · 云端兜底") {
                EmptyView()
            } content: {
                CardSection {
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
                }

                CardSection(title: "MQTT 服务器（EMQX）",
                            footer: "跟路由器 task_trigger.py 里的 MQTT_HOST / MQTT_PORT / MQTT_USERNAME / MQTT_PASSWORD 填一样的。") {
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
                }

                CardSection(title: "令牌和内网",
                            footer: "令牌就是 task_trigger.py 里的 HTTP_TOKEN。内网地址用来在家里 Wi-Fi 下改脚本（端口 8089）。") {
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

                AppearanceCard()

                CardSection(footer: "路由器没按时推送时由 Cloudflare 补发；路由器离线时提醒你。") {
                    NavigationLink {
                        CloudSettingsView()
                    } label: {
                        HStack(spacing: 12) {
                            GradientIcon(symbol: "icloud.fill", colors: (Color(red: 0.40, green: 0.80, blue: 1.0), Color(red: 0.35, green: 0.45, blue: 1.0)), size: 34)
                            Text("云端兜底").font(.subheadline.weight(.semibold))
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
