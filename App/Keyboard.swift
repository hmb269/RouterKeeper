import UIKit

/// 点输入框以外的地方就收起键盘（全 App 生效，包括弹出的编辑页）。
/// 装在窗口上，不拦截点击：按钮、开关照常响应；点到别的输入框时不收，直接切过去。
final class KeyboardDismisser: NSObject, UIGestureRecognizerDelegate {
    static let shared = KeyboardDismisser()
    private var installed = Set<ObjectIdentifier>()

    func install() {
        attachAll()
        NotificationCenter.default.addObserver(self, selector: #selector(attachAll),
                                               name: UIWindow.didBecomeKeyNotification, object: nil)
    }

    @objc private func attachAll() {
        for scene in UIApplication.shared.connectedScenes {
            guard let ws = scene as? UIWindowScene else { continue }
            for w in ws.windows where !installed.contains(ObjectIdentifier(w)) {
                let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
                tap.cancelsTouchesInView = false
                tap.delegate = self
                w.addGestureRecognizer(tap)
                installed.insert(ObjectIdentifier(w))
            }
        }
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) {
        g.view?.endEditing(true)
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        var v = touch.view
        while let x = v {
            if x is UITextField || x is UITextView { return false }   // 点的是输入框：不收键盘
            v = x.superview
        }
        return true
    }

    func gestureRecognizer(_ g: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}
