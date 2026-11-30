import Foundation

// MARK: - 音箱（小爱播报）

/// 路由器 speaker.status 返回的状态。speak.py 的字段名不固定，路由器那边尽量认出开关、传感器模式、有没有人。
struct SpeakerStatus: Codable {
    var loaded: Bool
    var ok: Bool
    var msg: String
    var `switch`: Bool?      // 手动开关：开着才念
    var sensor: Bool?        // 传感器模式：有人才念
    var presence: Bool?      // 现在有没有人
    var result: String?      // 刚执行的指令的结果
    var master: Bool?        // 总开关：关了什么都不念（App 里自己打字 / 喊话除外）

    /// 一句话说明现在会不会念。
    /// 传感器模式关 = 全部都念；传感器模式开 = 看开关（有人自动开、没人自动关，也能手动开关）。
    var summary: String {
        if !loaded { return "播报模块没加载" }
        if master == false { return "总开关关了，都不念" }
        if sensor == false { return "全部都念" }
        if sensor == true {
            switch `switch` {
            case true?: return presence == true ? "有人，会念" : "开着，会念"
            case false?: return presence == false ? "没人，暂时不念" : "关着，暂时不念"
            default: return "有人才念"
            }
        }
        if let s = `switch` { return s ? "开着" : "关着" }
        return msg.isEmpty ? "—" : msg
    }

    var willSpeak: Bool? {
        if !loaded { return false }
        if master == false { return false }
        if sensor == false { return true }
        return `switch`
    }
}
