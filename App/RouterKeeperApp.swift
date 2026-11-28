import SwiftUI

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
    @State private var tab = 0

    var body: some View {
        TabView(selection: $tab) {
            TasksView()
                .tabItem { Label("任务", systemImage: "play.circle") }
                .tag(0)
            RulesView()
                .tabItem { Label("自动化", systemImage: "clock.arrow.circlepath") }
                .tag(1)
            ScriptsView()
                .tabItem { Label("脚本", systemImage: "chevron.left.forwardslash.chevron.right") }
                .tag(2)
            ChannelsView()
                .tabItem { Label("推送", systemImage: "paperplane") }
                .tag(3)
            SettingsView()
                .tabItem { Label("设置", systemImage: "gearshape") }
                .tag(4)
        }
        .tint(Theme.accent)
        .onAppear {
            if !api.isConfigured { tab = 4 }
        }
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
            ProgressView("正在连接路由器…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .idle, .failed:
            ContentUnavailableView {
                Label("没有连上路由器", systemImage: "wifi.exclamationmark")
            } description: {
                if case .failed(let m) = api.status { Text(m) } else { Text("点下面重新连接") }
            } actions: {
                if api.isConfigured {
                    Button("重新连接") { api.reconnect() }
                        .buttonStyle(.borderedProminent)
                } else {
                    Text("先到「设置」里填写服务器和令牌").foregroundStyle(.secondary)
                }
            }
        }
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
                    .padding(.bottom, 24)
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
