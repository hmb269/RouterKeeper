import Foundation

// 路由器 app_api.py 返回的数据。JSON 用下划线命名，解码时自动转成驼峰。

struct PingInfo: Decodable {
    var version: String
    var time: String
    var weekday: String
    var zone: String
    var uptimeH: Double?
    var load: String
    var memTotalMb: Int?
    var memFreeMb: Int?
}

struct TaskItem: Decodable, Identifiable, Hashable {
    var name: String
    var desc: String
    var script: String?
    var running: Bool
    var startedAt: String?
    var finishedAt: String?
    var returncode: Int?
    var source: String?
    var id: String { name }
}

struct Channel: Codable, Identifiable, Hashable {
    var id: String = ""
    var type: String = "webhook"      // wecom / webhook
    var name: String = ""
    var kind: String? = "wecom_bot"
    var kindName: String?
    var url: String? = ""
    var method: String? = "POST"
    var contentType: String? = "json"
    var headers: String? = ""
    var body: String? = ""
    var secret: String? = ""
    var enabled: Bool? = true

    var isWebhook: Bool { type == "webhook" }

    enum CodingKeys: String, CodingKey {
        case id, type, name, kind, kindName, url, method, contentType, headers, body, secret, enabled
    }
}

extension Channel {
    // 路由器返回的字段可能不全，缺的用默认值
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        type = try c.decodeIfPresent(String.self, forKey: .type) ?? "webhook"
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        kind = try c.decodeIfPresent(String.self, forKey: .kind)
        kindName = try c.decodeIfPresent(String.self, forKey: .kindName)
        url = try c.decodeIfPresent(String.self, forKey: .url)
        method = try c.decodeIfPresent(String.self, forKey: .method)
        contentType = try c.decodeIfPresent(String.self, forKey: .contentType)
        headers = try c.decodeIfPresent(String.self, forKey: .headers)
        body = try c.decodeIfPresent(String.self, forKey: .body)
        secret = try c.decodeIfPresent(String.self, forKey: .secret)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled)
    }
}

struct Rule: Codable, Identifiable, Hashable {
    var id: String = ""
    var name: String = ""
    var enabled: Bool = true
    var time: String = "06:30"
    var times: [String] = ["06:30"]   // 一天可以有好几个时间点
    var days: [Int] = [1, 2, 3, 4, 5, 6, 7]
    var dates: [String] = []         // 指定日期（yyyy-MM-dd），有就只在这几天执行，不看星期
    var action: String = "message"   // message / task
    var title: String = ""
    var content: String = ""
    var task: String = ""
    var channels: [String] = []
    var notifyResult: Bool = true
    var cloud: Bool = false
    var cloudDelay: Int = 5
    var cookerTo: String = ""        // 电饭锅检查：提醒推给谁（空 = 电饭锅自己的默认）
    var speakLang: String = ""       // 音箱播报：""=默认 / 普通话 / 粤语
    var speakSensor: String = ""     // 音箱播报：""=按音箱设置 / on=有人才念 / off=直接念
    var vid: Int = 0                 // 虚拟设备
    var vop: String = "on"           // on / off / toggle / single / double / long
    var trigger: String = "time"     // time = 到点；event = 当……时
    var event: RuleEvent = RuleEvent()
    var conds: [PresenceState.Cond] = []
    var winFrom: String = ""         // 只在这段时间触发（事件规则）
    var winTo: String = ""
    var delay: Int = 0               // 触发后等多久再做（秒）
    var cooldown: Int = 60           // 触发后多久内不重复（秒）
    var then: [RuleStep] = []        // 接着做的动作
    var lastRun: String?
    var lastOk: Bool?
    var lastMsg: String?

    var isEvent: Bool { trigger == "event" }

    enum CodingKeys: String, CodingKey {
        case id, name, enabled, time, times, days, dates, action, title, content, task, channels, notifyResult, cloud, cloudDelay, cookerTo, speakLang, speakSensor
        case vid, vop, trigger, event, conds, winFrom, winTo, delay, cooldown, then
        case lastRun, lastOk, lastMsg
    }
}

/// 事件规则的触发条件
struct RuleEvent: Codable, Hashable {
    var type: String = "arrive"
    var target: Int = 0
    var zone: Int = 0
    var press: String = ""

    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        type = try c.decodeIfPresent(String.self, forKey: .type) ?? "arrive"
        target = try c.decodeIfPresent(Int.self, forKey: .target) ?? 0
        zone = try c.decodeIfPresent(Int.self, forKey: .zone) ?? 0
        press = try c.decodeIfPresent(String.self, forKey: .press) ?? ""
    }
    enum CodingKeys: String, CodingKey { case type, target, zone, press }
}

/// 规则里「接着做」的一个动作
struct RuleStep: Codable, Hashable, Identifiable {
    var id = UUID()
    var action: String = "speak"
    var title: String = ""
    var content: String = ""
    var task: String = ""
    var channels: [String] = []
    var notifyResult: Bool = false
    var cookerTo: String = ""
    var speakLang: String = ""
    var speakSensor: String = "off"
    var vid: Int = 0
    var vop: String = "on"

    enum CodingKeys: String, CodingKey {
        case action, title, content, task, channels, notifyResult, cookerTo, speakLang, speakSensor, vid, vop
    }

    init() {}
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        action = try c.decodeIfPresent(String.self, forKey: .action) ?? "speak"
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        content = try c.decodeIfPresent(String.self, forKey: .content) ?? ""
        task = try c.decodeIfPresent(String.self, forKey: .task) ?? ""
        channels = try c.decodeIfPresent([String].self, forKey: .channels) ?? []
        notifyResult = try c.decodeIfPresent(Bool.self, forKey: .notifyResult) ?? false
        cookerTo = try c.decodeIfPresent(String.self, forKey: .cookerTo) ?? ""
        speakLang = try c.decodeIfPresent(String.self, forKey: .speakLang) ?? ""
        speakSensor = try c.decodeIfPresent(String.self, forKey: .speakSensor) ?? ""
        vid = try c.decodeIfPresent(Int.self, forKey: .vid) ?? 0
        vop = try c.decodeIfPresent(String.self, forKey: .vop) ?? "on"
    }
}

extension Rule {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? true
        time = try c.decodeIfPresent(String.self, forKey: .time) ?? "06:30"
        let ts = try c.decodeIfPresent([String].self, forKey: .times) ?? []
        times = ts.isEmpty ? (time.isEmpty ? [] : [time]) : ts
        days = try c.decodeIfPresent([Int].self, forKey: .days) ?? []
        dates = try c.decodeIfPresent([String].self, forKey: .dates) ?? []
        action = try c.decodeIfPresent(String.self, forKey: .action) ?? "message"
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        content = try c.decodeIfPresent(String.self, forKey: .content) ?? ""
        task = try c.decodeIfPresent(String.self, forKey: .task) ?? ""
        channels = try c.decodeIfPresent([String].self, forKey: .channels) ?? []
        notifyResult = try c.decodeIfPresent(Bool.self, forKey: .notifyResult) ?? true
        cookerTo = try c.decodeIfPresent(String.self, forKey: .cookerTo) ?? ""
        speakLang = try c.decodeIfPresent(String.self, forKey: .speakLang) ?? ""
        speakSensor = try c.decodeIfPresent(String.self, forKey: .speakSensor) ?? ""
        cloud = try c.decodeIfPresent(Bool.self, forKey: .cloud) ?? false
        cloudDelay = try c.decodeIfPresent(Int.self, forKey: .cloudDelay) ?? 5
        vid = try c.decodeIfPresent(Int.self, forKey: .vid) ?? 0
        vop = try c.decodeIfPresent(String.self, forKey: .vop) ?? "on"
        trigger = try c.decodeIfPresent(String.self, forKey: .trigger) ?? "time"
        event = try c.decodeIfPresent(RuleEvent.self, forKey: .event) ?? RuleEvent()
        conds = try c.decodeIfPresent([PresenceState.Cond].self, forKey: .conds) ?? []
        winFrom = try c.decodeIfPresent(String.self, forKey: .winFrom) ?? ""
        winTo = try c.decodeIfPresent(String.self, forKey: .winTo) ?? ""
        delay = try c.decodeIfPresent(Int.self, forKey: .delay) ?? 0
        cooldown = try c.decodeIfPresent(Int.self, forKey: .cooldown) ?? 60
        then = try c.decodeIfPresent([RuleStep].self, forKey: .then) ?? []
        lastRun = try c.decodeIfPresent(String.self, forKey: .lastRun)
        lastOk = try c.decodeIfPresent(Bool.self, forKey: .lastOk)
        lastMsg = try c.decodeIfPresent(String.self, forKey: .lastMsg)
    }
}

extension Rule {
    static let dayFmt: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    /// 这一天会不会执行（指定日期优先，没有就看星期）
    func runs(on day: Date) -> Bool {
        if !dates.isEmpty { return dates.contains(Rule.dayFmt.string(from: day)) }
        let wd = Calendar.current.component(.weekday, from: day)      // 1=周日
        return days.contains(wd == 1 ? 7 : wd - 1)
    }

    /// 指定日期是不是全都过去了
    var datesAllPast: Bool {
        guard let last = dates.max() else { return false }
        return last < Rule.dayFmt.string(from: Date())
    }

    /// 「12月25日、26日、27日」这种
    var datesText: String {
        var out: [String] = []
        var lastYM = ""
        let thisYear = Calendar.current.component(.year, from: Date())
        for d in dates.sorted() {
            let p = d.split(separator: "-").compactMap { Int($0) }
            guard p.count == 3 else { continue }
            let ym = "\(p[0])-\(p[1])"
            if ym == lastYM {
                out.append("\(p[2])日")
            } else {
                out.append((p[0] != thisYear ? "\(p[0])年" : "") + "\(p[1])月\(p[2])日")
                lastYM = ym
            }
        }
        return out.joined(separator: "、")
    }
}

struct CronItem: Decodable, Identifiable {
    var when: String
    var what: String
    var raw: String
    var command: String?
    var enabled: Bool?
    var mode: String?       // daily / interval / custom
    var expr: String?       // 5 段时间字段
    var time: String?       // daily: "18:10"
    var days: [Int]?        // daily: 1=周一 … 7=周日
    var every: Int?         // interval: 每几小时
    var minute: Int?        // interval: 第几分
    var id: String { raw }
    var isEnabled: Bool { enabled ?? true }
}

struct SendResult: Decodable, Identifiable {
    var name: String
    var ok: Bool
    var msg: String
    var id: String { name + msg }
}

// 应答外壳
struct TasksResp: Decodable { var tasks: [TaskItem] }
struct ChannelsResp: Decodable { var channels: [Channel]; var kinds: [String: String] }
struct ChannelResp: Decodable { var channel: Channel }
struct RulesResp: Decodable { var rules: [Rule] }

struct RuleResp: Decodable { var rule: Rule }
struct MsgResp: Decodable { var msg: String }
struct TestResp: Decodable { var results: [SendResult] }
struct CronResp: Decodable { var cron: [CronItem] }
struct LogResp: Decodable { var lines: [String] }
struct EmptyResp: Decodable {}

// Webhook 类型（顺序就是选择器里的顺序）
enum WebhookKind: String, CaseIterable, Identifiable {
    case wecomBot = "wecom_bot", dingtalk, feishu, bark, serverchan, custom
    var id: String { rawValue }
    var title: String {
        switch self {
        case .wecomBot: return "企业微信群机器人"
        case .dingtalk: return "钉钉机器人"
        case .feishu: return "飞书机器人"
        case .bark: return "Bark"
        case .serverchan: return "Server酱"
        case .custom: return "自定义"
        }
    }
    var placeholder: String {
        switch self {
        case .wecomBot: return "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…"
        case .dingtalk: return "https://oapi.dingtalk.com/robot/send?access_token=…"
        case .feishu: return "https://open.feishu.cn/open-apis/bot/v2/hook/…"
        case .bark: return "https://api.day.app/你的Key"
        case .serverchan: return "https://sctapi.ftqq.com/你的SendKey.send"
        case .custom: return "https://example.com/hook"
        }
    }
    var help: String {
        switch self {
        case .wecomBot: return "在企业微信群里「添加群机器人」，复制 Webhook 地址。"
        case .dingtalk: return "群设置 → 机器人 → 自定义。安全设置选「加签」就把密钥填到下面；选「关键词」的话，消息内容里要带上那个关键词。"
        case .feishu: return "群设置 → 群机器人 → 自定义机器人。开了「签名校验」就把密钥填到下面。"
        case .bark: return "打开 Bark App，复制首页的地址（https://api.day.app/ 后面那段就是 Key）。"
        case .serverchan: return "在 sct.ftqq.com 登录后复制 SendKey，地址格式 https://sctapi.ftqq.com/SendKey.send。"
        case .custom: return "任意接口。模板里可以用 {title} 标题、{content} 内容、{text} 带时间的完整消息、{time} 时间，URL 里也能用。"
        }
    }
    var needsSecret: Bool { self == .dingtalk || self == .feishu }
}

enum Weekday {
    static let names = ["一", "二", "三", "四", "五", "六", "日"]

    static func describe(_ days: [Int]) -> String {
        let s = Set(days)
        if s.count == 7 { return "每天" }
        if s == [1, 2, 3, 4, 5] { return "工作日" }
        if s == [6, 7] { return "周末" }
        return "每周" + days.sorted().map { names[$0 - 1] }.joined(separator: "、")
    }
}

// 脚本参数（Emby 账号密码等）
struct SettingItem: Decodable, Identifiable {
    var name: String        // 变量名
    var label: String
    var type: String        // str / secret / int / float
    var note: String?
    var found: Bool
    var value: String
    var isSet: Bool?
    var id: String { name }
    var isSecret: Bool { type == "secret" }

    enum CodingKeys: String, CodingKey {
        case name = "var", label, type, note, found, value, isSet
    }
}

struct SettingGroup: Decodable, Identifiable {
    var group: String
    var file: String
    var exists: Bool
    var backups: Int
    var items: [SettingItem]
    var id: String { file }
}

struct SettingsResp: Decodable { var groups: [SettingGroup] }

// 云端兜底
struct CloudConfig: Decodable {
    var url: String
    var keySet: Bool
    var keyMasked: String
    var fallback: String
    var offlineEnabled: Bool
    var offlineChannels: [String]
    var offlineAfter: Int
    var lastSync: String?
    var lastSyncOk: Bool?
    var lastBeat: String?
    var lastError: String?
    var pendingAcks: Int?
    var lastAck: String?
}

struct CloudLogResult: Decodable, Identifiable {
    var name: String
    var ok: Bool
    var msg: String
    var id: String { name + msg }
}

struct CloudLog: Decodable, Identifiable {
    var at: String
    var rule: String
    var summary: String
    var results: [CloudLogResult]
    var id: String { at + rule }
}

struct CloudStatus: Decodable {
    var beat: String?
    var syncedAt: String?
    var rules: Int
    var log: [CloudLog]
    var version: String?
    var latest: String?

    /// Worker 版本比 App 自带的旧（版本号按数字逐段比较）
    var outdated: Bool {
        guard let l = latest, !l.isEmpty else { return false }
        let a = (version ?? "0").split(separator: ".").map { Int($0) ?? 0 }
        let b = l.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(a.count, b.count) {
            let x = i < a.count ? a[i] : 0, y = i < b.count ? b[i] : 0
            if x != y { return x < y }
        }
        return false
    }
}

// 自定义脚本
struct ScriptMeta: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var desc: String?
    var timeout: Int?
    var channels: [String]?
    var proxy: Bool?
    var updated: String?
    var size: Int?
    var lastAt: String?
    var lastRc: Int?
    var lastSecs: Double?
    var running: Bool?
}

struct ScriptsResp: Decodable { var scripts: [ScriptMeta] }

// MARK: - 代理（路由器上的 mihomo）

struct ProxyProvider: Decodable, Hashable {
    var name: String
    var url: String?
    var updated: String?
    var nodes: Int?
}

struct ProxyStatus: Decodable {
    var installed: Bool
    var running: Bool
    var rssMb: Double?
    var port: Int
    var listening: Bool
    var autostart: Bool?
    var providers: [ProxyProvider]
    var controller: Bool?
    var group: String?
    var node: String?
}

struct ProxyTestItem: Decodable, Hashable {
    var name: String
    var directMs: Int?
    var proxyMs: Int?
}

struct ProxyTestResp: Decodable {
    var results: [ProxyTestItem]
    var proxyUp: Bool?
}
struct ScriptResp: Decodable { var script: ScriptMeta }
struct ScriptDetail: Decodable { var script: ScriptMeta; var code: String; var params: [ScriptParam]? }

/// 脚本开头的大写常量（路由器自动识别），App 里用控件改
struct ScriptParam: Decodable, Identifiable, Hashable {
    var name: String
    var label: String
    var type: String        // bool / int / float / str / secret / list
    var value: String?
    var on: Bool?
    var items: [String]?
    var isSet: Bool?
    var options: [String]?
    var id: String { name }

    enum CodingKeys: String, CodingKey {
        case name = "var", label, type, value, on, items, isSet, options
    }

    var display: String {
        switch type {
        case "bool": return on == true ? "开" : "关"
        case "list": return (items ?? []).isEmpty ? "（空）" : (items ?? []).joined(separator: "、")
        case "secret": return isSet == true ? (value ?? "") : "未设置"
        default: return (value ?? "").isEmpty ? "（空）" : (value ?? "")
        }
    }
}

struct ParamsResp: Decodable { var params: [ScriptParam] }
struct ScriptLogResp: Decodable { var lines: [String]; var running: Bool }
