import Foundation
import Network

/// 主动触发「允许路由管家查找本地网络上的设备」弹窗。
/// iOS 只在 App 真去访问家里设备时才问一次；有时普通的 HTTP 请求不会弹，导致权限一直没给，
/// 「设置 → 隐私与安全性 → 本地网络」里也看不到路由管家，内网请求只会一直超时。
/// 用 Bonjour 浏览一下就一定会弹出来。
@MainActor
enum LocalNetworkPrompt {
    private static var browser: NWBrowser?

    static func trigger() {
        guard browser == nil else { return }
        let params = NWParameters()
        params.includePeerToPeer = true
        let b = NWBrowser(for: .bonjour(type: "_http._tcp", domain: nil), using: params)
        b.stateUpdateHandler = { _ in }
        b.browseResultsChangedHandler = { _, _ in }
        b.start(queue: .main)
        browser = b
        // 弹窗出来就够了，几秒后停掉
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) {
            browser?.cancel()
            browser = nil
        }
    }
}
