import SwiftUI

@main
struct KanJiaApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @StateObject private var store = CameraStore()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView(store: store, air: store.air)
                .preferredColorScheme(.dark)
                .tint(Look.accent)
                .onAppear { store.begin() }
                .onOpenURL { OpenRequest.shared.handle($0) }
                .onChange(of: phase) { _, new in
                    if new == .active { store.setActive(true) }
                    if new == .background { store.setActive(false) }      // 退到后台就停播，省电
                }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    static var mask: UIInterfaceOrientationMask = .portrait

    func application(_ application: UIApplication,
                     supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        Self.mask
    }

    /// 全屏时转横屏，退出时转回竖屏
    static func rotate(landscape: Bool) {
        mask = landscape ? .landscape : .portrait
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            for w in scene.windows { w.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations() }
            scene.requestGeometryUpdate(.iOS(interfaceOrientations: landscape ? .landscapeRight : .portrait)) { _ in }
        }
    }
}

/// 快捷指令、小组件、链接要求打开的画面。摄像头还没读到时先记着，读到了再跳
final class OpenRequest: ObservableObject {
    enum Target: Equatable {
        case all
        case camera(id: String?, name: String?)
    }

    static let shared = OpenRequest()
    @Published var target: Target?

    func handle(_ url: URL) {
        guard url.scheme == "kanjia" else { return }
        guard url.host == "camera" else { target = .all; return }
        let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        target = .camera(id: q.first { $0.name == "id" }?.value, name: q.first { $0.name == "name" }?.value)
    }
}
