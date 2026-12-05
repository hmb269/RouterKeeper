import AppIntents
import Foundation

// MARK: - 快捷指令：看板倒计时（相当于在 iPad 看板上点倒计时按钮）
// 走 MQTT，不管在家还是在外面都能用；不打开 App，后台发完就结束。

enum BoardTimerButton: String, AppEnum {
    case b1, b2, b3, stop

    static var typeDisplayRepresentation: TypeDisplayRepresentation = "倒计时按钮"
    static var caseDisplayRepresentations: [BoardTimerButton: DisplayRepresentation] = [
        .b1: "按钮 1",
        .b2: "按钮 2",
        .b3: "按钮 3",
        .stop: "取消倒计时",
    ]
}

struct BoardTimerIntent: AppIntent {
    static var title: LocalizedStringResource = "看板倒计时"
    static var description = IntentDescription("相当于在 iPad 看板上点一下倒计时按钮（按钮 1～3 的时长和标题在 App 的「家庭看板」里设），也可以取消正在走的倒计时。在家在外面都能用。")
    static var openAppWhenRun = false

    @Parameter(title: "按钮", default: .b1) var button: BoardTimerButton

    static var parameterSummary: some ParameterSummary {
        Summary("看板倒计时：\(\.$button)")
    }

    init() {}
    init(button: BoardTimerButton) { self.button = button }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let data: [String: Any]
        switch button {
        case .b1: data = ["button": 1]
        case .b2: data = ["button": 2]
        case .b3: data = ["button": 3]
        case .stop: data = ["stop": true]
        }
        let msg = try await BoardTimerCall.run(data)
        return .result(dialog: IntentDialog(stringLiteral: msg))
    }
}

struct BoardTimerCustomIntent: AppIntent {
    static var title: LocalizedStringResource = "看板倒计时（自定义时长）"
    static var description = IntentDescription("在 iPad 看板上开始一个任意时长的倒计时，可以带标题（比如「泡面」），到点看板闪烁、小爱也会说「泡面时间到了」。")
    static var openAppWhenRun = false

    @Parameter(title: "分钟", default: 10, inclusiveRange: (1, 1440)) var minutes: Int
    @Parameter(title: "标题", description: "可以不填，最多 8 个字") var name: String?

    static var parameterSummary: some ParameterSummary {
        Summary("看板倒计时 \(\.$minutes) 分钟") { \.$name }
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        var data: [String: Any] = ["min": minutes]
        if let n = name?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty { data["name"] = String(n.prefix(8)) }
        let msg = try await BoardTimerCall.run(data)
        return .result(dialog: IntentDialog(stringLiteral: msg))
    }
}

enum BoardTimerCall {
    static func run(_ data: [String: Any]) async throws -> String {
        var s = ConnSettings.load()
        if s.host.isEmpty || s.token.isEmpty, let shared = SharedConn.load() { s = shared }
        guard !s.host.isEmpty, !s.token.isEmpty else {
            throw RouterOneShot.Failure(msg: "路由管家还没连上路由器，先打开 App 设置好连接")
        }
        let raw = try await RouterOneShot.call("board.timer", data, settings: s, timeout: 12)
        let obj = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any]
        return (obj?["msg"] as? String) ?? "好了"
    }
}

struct RouterKeeperShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: BoardTimerIntent(),
                    phrases: ["用\(.applicationName)开始看板倒计时",
                              "\(.applicationName)看板倒计时 \(\.$button)"],
                    shortTitle: "看板倒计时",
                    systemImageName: "timer")
        AppShortcut(intent: BoardTimerCustomIntent(),
                    phrases: ["用\(.applicationName)自定义看板倒计时"],
                    shortTitle: "自定义倒计时",
                    systemImageName: "timer.circle")
    }
}
