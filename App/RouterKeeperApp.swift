import SwiftUI
import CryptoKit

@main
struct RouterKeeperApp: App {
    @StateObject private var api = RouterAPI()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(api)
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                if api.isConfigured { api.connect() }
            case .background:
                api.disconnect()          // 退到后台就断开，省电
            default:
                break
            }
        }
    }
}

struct RootView: View {
    @EnvironmentObject var api: RouterAPI
    @ObservedObject private var theme = ThemeStore.shared
    @State private var tab = 0
    @State private var autoMsg: String?
    @State private var autoTried: String?
    @State private var fwTried: String?
    @ObservedObject private var talk = TalkRequest.shared
    @ObservedObject private var remindLook = RemindLook.shared
    /// 提醒页打开的是浅色的提醒网页：状态栏、标签栏跟着变浅色
    private var lightNow: Bool { tab == 3 && remindLook.light }
    @Namespace private var tabSpace

    private var themeKey: String {
        let a = theme.palette.accent
        return theme.preset + String(format: "%.3f%.3f%.3f", a.r, a.g, a.b)
    }

    private let tabs: [(String, String)] = [
        ("任务", "play.circle.fill"), ("自动化", "alarm.fill"), ("脚本", "chevron.left.forwardslash.chevron.right"),
        ("提醒", "bell.fill"), ("设置", "gearshape.fill"),
    ]

    var body: some View {
        // 左右滑动翻页；底部是自己画的玻璃标签栏
        TabView(selection: $tab) {
            // 换了主题颜色时让前四页重画一遍（设置页不重画，免得调色时颜色选择器被关掉）
            TasksView().id(themeKey).tag(0)
            RulesView().id(themeKey).tag(1)
            ScriptsView().id(themeKey).tag(2)
            RemindView().id(themeKey).tag(3)
            SettingsView().tag(4)
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .background(AppBackground())
        .ignoresSafeArea(.container, edges: .bottom)
        .safeAreaInset(edge: .bottom) { tabBar }
        .tint(theme.palette.accent.color)
        .preferredColorScheme(lightNow ? .light : .dark)
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            if !api.isConfigured { tab = 4 }
            KeyboardDismisser.shared.install()
            LocalNetworkPrompt.trigger()
        }
        .task(id: api.connectGeneration) {
            await autoUpdateRouter()
            await autoUpdateFirmware()
            if let m = await AutoBackup.shared.run(api: api), autoMsg == nil { autoMsg = m }
            if let m = await MigrateRunner.shared.autoRunIfDue(api: api) { autoMsg = m }
        }
        .toast($autoMsg)
        .onOpenURL { url in
            if url.scheme == "routerkeeper", url.host == "talk" { talk.show = true }
        }
        .fullScreenCover(isPresented: $talk.show) {
            TalkView().environmentObject(api)
        }
    }

    /// 一连上就看路由器端是不是旧版，旧就自动更新（要在家里 Wi-Fi 下；不在家就下次再试）
    private func autoUpdateRouter() async {
        guard api.isConnected, let bundled = BundledRouter.version, let code = BundledRouter.code,
              autoTried != bundled,
              let info = try? await api.get("ping", as: PingInfo.self),
              BundledRouter.newer(bundled, than: info.version) else { return }
        // 路由器要先检查语法、备份旧版，文件大了要好几秒；给足时间，失败再试一次
        for attempt in 0..<2 {
            do {
                _ = try await api.lan("system.update", ["code": code], as: MsgResp.self, timeout: 45)
                autoTried = bundled
                autoMsg = "路由器端已自动更新：v\(info.version) → v\(bundled)"
                UserDefaults.standard.removeObject(forKey: "routerAutoUpdateErr")
                return
            } catch {
                // 不在家（内网连不上）就安静地跳过，下次打开 App 再试；原因记下来，设置页里能看到
                UserDefaults.standard.set("\(Date().formatted(date: .omitted, time: .shortened)) 自动更新没成功：\(error.localizedDescription)",
                                          forKey: "routerAutoUpdateErr")
                if attempt == 0 { try? await Task.sleep(nanoseconds: 4_000_000_000) }
            }
        }
    }

    /// ESP32「阿波在家」固件：App 里带的比板子上的新，就在家里 Wi-Fi 下自动刷上（不用自己去找升级页面）
    private func autoUpdateFirmware() async {
        guard api.isConnected, let bundled = BundledFirmware.version, fwTried != bundled,
              let u = BundledFirmware.url, let data = try? Data(contentsOf: u),
              let st = try? await api.get("presence.state", as: PresenceState.self, timeout: 15),
              BundledFirmware.newer(bundled, than: st.v) else { return }
        fwTried = bundled
        let old = st.v
        do {
            let part = 900 * 1024
            var off = 0
            while off < data.count {
                let chunk = data.subdata(in: off..<min(data.count, off + part))
                _ = try await api.lan("presence.ota_chunk", ["offset": off, "data": chunk.base64EncodedString()], as: EmptyResp.self, timeout: 60)
                off += chunk.count
            }
            let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            _ = try await api.lan("presence.ota_flash", ["sha256": sha], as: PresenceResp.self, timeout: 180)
            autoMsg = "ESP32 正在自动升级固件 v\(old) → v\(bundled)，大约 1 分钟"
            for _ in 0..<30 {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if let n = try? await api.get("presence.state", as: PresenceState.self, timeout: 8), n.v == bundled {
                    autoMsg = "ESP32 固件已自动升级：v\(old) → v\(bundled)"
                    return
                }
            }
        } catch {
            // 不在家（内网连不上）就跳过，下次打开 App 再试
            fwTried = nil
            UserDefaults.standard.set("\(Date().formatted(date: .omitted, time: .shortened)) ESP32 固件自动升级没成功：\(error.localizedDescription)",
                                      forKey: "firmwareAutoUpdateErr")
        }
    }

    private var tabBar: some View {
        HStack(spacing: 0) {
            ForEach(Array(tabs.enumerated()), id: \.offset) { i, t in
                Button {
                    withAnimation(.spring(response: 0.35, dampingFraction: 0.85)) { tab = i }
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: t.1).font(.system(size: 18, weight: .semibold))
                        Text(t.0).font(.system(size: 10, weight: .semibold))
                    }
                    .foregroundStyle(tab == i ? theme.palette.accent.color : (lightNow ? Color.black.opacity(0.62) : Color.white.opacity(0.85)))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                    .background {
                        if tab == i {
                            Capsule().fill(lightNow ? Color.black.opacity(0.07) : Color.white.opacity(0.12))
                                .matchedGeometryEffect(id: "tab", in: tabSpace)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(5)
        .glassCapsule()
        .padding(.horizontal, 20)
        .padding(.bottom, 2)
    }
}

// MARK: - 通用小组件

/// 没连上时显示的占位
struct ConnectionGate<Content: View>: View {
    @EnvironmentObject var api: RouterAPI
    @ViewBuilder var content: () -> Content

    var body: some View {
        switch api.status {
        case .connected:
            content()
        case .connecting:
            VStack(spacing: 14) {
                ProgressView().controlSize(.large)
                Text("正在连接路由器…").foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(AppBackground())
        case .idle, .failed:
            VStack(spacing: 16) {
                GradientIcon(symbol: "wifi.exclamationmark", colors: (Color(red: 1.0, green: 0.55, blue: 0.35), Color(red: 0.95, green: 0.30, blue: 0.45)), size: 64)
                Text("没有连上路由器").font(.title3.weight(.bold))
                Group {
                    if case .failed(let m) = api.status { Text(m) } else { Text("点下面重新连接") }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 30)
                if api.isConfigured {
                    Button { api.reconnect() } label: {
                        Text("重新连接")
                            .font(.headline)
                            .padding(.horizontal, 28)
                            .padding(.vertical, 12)
                            .foregroundStyle(Color.black.opacity(0.85))
                            .background(Theme.accent.gradient, in: Capsule())
                    }
                    .buttonStyle(.plain)
                } else {
                    Text("先到「设置」里填写服务器和令牌").font(.footnote).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(AppBackground())
        }
    }
}

/// 页面里的「没连上」卡片
struct GateCard: View {
    @EnvironmentObject var api: RouterAPI

    var body: some View {
        VStack(spacing: 14) {
            if api.status == .connecting {
                ProgressView().controlSize(.large)
                Text("正在连接路由器…").foregroundStyle(.secondary)
            } else {
                GradientIcon(symbol: "wifi.exclamationmark", colors: (Color(red: 1.0, green: 0.55, blue: 0.35), Color(red: 0.95, green: 0.30, blue: 0.45)), size: 56)
                Text("没有连上路由器").font(.headline)
                Group {
                    if case .failed(let m) = api.status { Text(m) } else { Text("App 在前台时自动连接") }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                if api.isConfigured {
                    Button { api.reconnect() } label: {
                        Text("重新连接")
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, 22)
                            .padding(.vertical, 10)
                            .foregroundStyle(Color.black.opacity(0.85))
                            .background(Theme.accent.gradient, in: Capsule())
                    }
                    .buttonStyle(.plain)
                } else {
                    Text("先到「设置」里填写服务器和令牌").font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 30)
        .padding(.horizontal, 16)
        .glassCard(24)
    }
}

/// 底部弹出的提示条
struct ToastModifier: ViewModifier {
    @Binding var message: String?

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let message {
                Text(message)
                    .font(.subheadline.weight(.medium))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .background(.thinMaterial, in: Capsule())
                    .overlay(Capsule().strokeBorder(Color.primary.opacity(0.06)))
                    .shadow(color: .black.opacity(0.12), radius: 12, y: 4)
                    .padding(.bottom, 90)
                    .padding(.horizontal, 20)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .task(id: message) {
                        try? await Task.sleep(nanoseconds: 2_500_000_000)
                        withAnimation { self.message = nil }
                    }
            }
        }
        .animation(.spring(duration: 0.3), value: message)
    }
}

extension View {
    func toast(_ message: Binding<String?>) -> some View {
        modifier(ToastModifier(message: message))
    }
}
