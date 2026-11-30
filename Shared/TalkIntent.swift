import AppIntents
import SwiftUI

/// 小组件上的「喊话」：打开 App 直接进喊话界面（小组件自己用不了麦克风）。
/// 这个 intent 同时编进 App 和小组件，openAppWhenRun 时系统在 App 里执行它。
struct OpenTalkIntent: AppIntent {
    static var title: LocalizedStringResource = "对音箱喊话"
    static var description = IntentDescription("打开路由管家，直接开始录音喊话到小爱音箱")
    static var openAppWhenRun = true

    func perform() async throws -> some IntentResult {
        await MainActor.run { TalkRequest.shared.show = true }
        return .result()
    }
}

@MainActor
final class TalkRequest: ObservableObject {
    static let shared = TalkRequest()
    @Published var show = false
}
