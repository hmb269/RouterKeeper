import SwiftUI

// MARK: - 空气（大金空气传感器，ESPHome 固件；路由器每 20 秒取一次，存 24 小时历史）

/// 现在的读数。路由器 air.status 里的 now
struct AirNow: Codable, Hashable {
    var online: Bool?
    var co2: Double?
    var pm25: Double?
    var temp: Double?
    var hum: Double?
    var tvoc: Double?
    var at: Double?
    var stale: Bool?
    var loading: Bool?
    var error: String?

    func value(_ k: AirMetric) -> Double? {
        switch k {
        case .co2: return co2
        case .pm25: return pm25
        case .temp: return temp
        case .hum: return hum
        case .tvoc: return tvoc
        }
    }

    var updated: Date? { at.map { Date(timeIntervalSince1970: $0) } }
}

/// 虚拟传感器规则：某个读数满足条件持续够久 → 打开虚拟设备（家庭 App 里能看到、能做自动化）
struct AirRule: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var on: Bool
    var metric: String
    var mode: String
    var lo: Double
    var hi: Double?
    var hold: Int
    var clear: Int
    var vid: Int
    var active: Bool?
    var cond: Bool?
    var pending: Int?
    var devName: String?
    var devType: String?
    var devOk: Bool?
    /// 通知谁：nil = 跟「企业微信推送」的设置走
    var to: [String]?
    /// 自定义推送内容，空 = 用默认
    var msgOn: String?
    var msgOff: String?

    var metricKind: AirMetric { AirMetric(rawValue: metric) ?? .co2 }
    var modeKind: AirMode { AirMode(rawValue: mode) ?? .above }

    /// 「CO₂ 高于 1000 ppm」
    var summary: String {
        let m = metricKind
        let a = m.format(lo), b = m.format(hi ?? lo)
        switch modeKind {
        case .above: return "\(m.title) ≥ \(a)\(m.unitShort)"
        case .below: return "\(m.title) ≤ \(a)\(m.unitShort)"
        case .between: return "\(m.title) 在 \(a)～\(b)\(m.unitShort)"
        case .outside: return "\(m.title) 低于 \(a) 或高于 \(b)\(m.unitShort)"
        }
    }
}

struct AirVDev: Codable, Identifiable, Hashable {
    var id: Int
    var name: String
    var type: String
    var on: Bool
}

struct AirStatus: Codable {
    var host: String
    var now: AirNow?
    var rules: [AirRule]
    /// [时间戳, co2, pm25, temp, hum, tvoc]，每分钟一个（取 24 小时时按时间分桶平均）
    var hist: [[Double?]]?
    var virtual: [AirVDev]?
    var link: AirLink?
    var push: AirPush?

    /// 某一项的历史曲线（时间, 值）
    func series(_ k: AirMetric) -> [(Date, Double)] {
        guard let hist else { return [] }
        return hist.compactMap { row in
            guard row.count > k.index + 1, let t = row[0], let v = row[k.index + 1] else { return nil }
            return (Date(timeIntervalSince1970: t), v)
        }
    }
}

enum AirMode: String, CaseIterable, Identifiable {
    case above, below, between, outside
    var id: String { rawValue }
    var title: String {
        switch self {
        case .above: return "高于"
        case .below: return "低于"
        case .between: return "在区间内"
        case .outside: return "在区间外"
        }
    }
    var ranged: Bool { self == .between || self == .outside }
}

/// 颜色：绿 = 好（优 / 清新 / 舒适），黄 = 还行（良 / 正常），橙 = 要注意（该通风了 / 轻度污染 / 偏高 / 偏干 / 潮湿 / 偏热），
/// 红 = 差（很闷 / 污染 / 超标），蓝 = 偏冷
enum AirTone { case good, normal, cold, warn, bad }

enum AirMetric: String, CaseIterable, Identifiable {
    case co2, pm25, temp, hum, tvoc
    var id: String { rawValue }

    var index: Int { AirMetric.allCases.firstIndex(of: self) ?? 0 }

    var title: String {
        switch self {
        case .co2: return "CO₂"
        case .pm25: return "PM2.5"
        case .temp: return "温度"
        case .hum: return "湿度"
        case .tvoc: return "TVOC"
        }
    }

    /// 写在标题旁边的单位
    var unit: String {
        switch self {
        case .co2: return "ppm"
        case .pm25, .tvoc: return "µg/m³"
        case .temp: return "°C"
        case .hum: return "%"
        }
    }

    /// 紧跟数字后面的单位
    var unitShort: String {
        switch self {
        case .co2: return " ppm"
        case .pm25, .tvoc: return " µg"
        case .temp: return "°"
        case .hum: return "%"
        }
    }

    var symbol: String {
        switch self {
        case .co2: return "carbon.dioxide.cloud.fill"
        case .pm25: return "aqi.medium"
        case .temp: return "thermometer.medium"
        case .hum: return "humidity.fill"
        case .tvoc: return "wind"
        }
    }

    /// 图标渐变色
    var colors: (Color, Color) {
        switch self {
        case .co2: return (Color(red: 0.36, green: 0.92, blue: 0.80), Color(red: 0.20, green: 0.70, blue: 0.55))
        case .pm25: return (Color(red: 0.40, green: 0.62, blue: 1.0), Color(red: 0.30, green: 0.40, blue: 0.95))
        case .temp: return (Color(red: 1.0, green: 0.62, blue: 0.30), Color(red: 1.0, green: 0.42, blue: 0.30))
        case .hum: return (Color(red: 0.30, green: 0.80, blue: 0.95), Color(red: 0.20, green: 0.55, blue: 0.90))
        case .tvoc: return (Color(red: 0.75, green: 0.50, blue: 1.0), Color(red: 0.55, green: 0.35, blue: 0.95))
        }
    }

    func format(_ v: Double) -> String {
        self == .temp ? String(format: "%.1f", v) : String(Int(v.rounded()))
    }

    /// 等级文字和色调（和 iPad 看板一样的分档）
    func level(_ v: Double?) -> (String, AirTone) {
        guard let v else { return ("--", .normal) }
        switch self {
        case .co2:
            return v <= 800 ? ("清新", .good) : v <= 1000 ? ("正常", .normal) : v <= 1500 ? ("该通风了", .warn) : ("很闷", .bad)
        case .pm25:
            return v <= 35 ? ("优", .good) : v <= 75 ? ("良", .normal) : v <= 115 ? ("轻度污染", .warn) : ("污染", .bad)
        case .tvoc:
            return v <= 300 ? ("优", .good) : v <= 600 ? ("良", .normal) : v <= 1000 ? ("偏高", .warn) : ("超标", .bad)
        case .hum:
            return v < 35 ? ("偏干", .warn) : v <= 70 ? ("舒适", .good) : ("潮湿", .warn)
        case .temp:
            return v < 16 ? ("偏冷", .cold) : v <= 28 ? ("舒适", .good) : ("偏热", .warn)
        }
    }

    /// 颜色条的范围（小组件进度条 / 圆环用）
    var scale: ClosedRange<Double> {
        switch self {
        case .co2: return 400...2000
        case .pm25: return 0...150
        case .tvoc: return 0...1500
        case .hum: return 0...100
        case .temp: return 0...40
        }
    }

    /// 新建规则时的默认值
    var defaultLo: Double {
        switch self {
        case .co2: return 1000
        case .pm25: return 75
        case .tvoc: return 600
        case .hum: return 75
        case .temp: return 28
        }
    }
}

extension AirTone {
    var color: Color {
        switch self {
        case .good: return Color(red: 0.43, green: 0.90, blue: 0.63)
        case .normal: return Color(red: 0.96, green: 0.82, blue: 0.40)
        case .cold: return Color(red: 0.58, green: 0.77, blue: 1.0)
        case .warn: return Color(red: 1.0, green: 0.58, blue: 0.28)
        case .bad: return Color(red: 1.0, green: 0.48, blue: 0.45)
        }
    }

    /// 浅色底上用的深一点的版本
    var onLight: Color {
        switch self {
        case .good: return Color(red: 0.10, green: 0.58, blue: 0.32)
        case .normal: return Color(red: 0.70, green: 0.53, blue: 0.0)
        case .cold: return Color(red: 0.18, green: 0.42, blue: 0.85)
        case .warn: return Color(red: 0.86, green: 0.36, blue: 0.0)
        case .bad: return Color(red: 0.82, green: 0.20, blue: 0.20)
        }
    }
}

/// 整体空气好不好：几项里最差的那一档
enum AirOverall {
    static func of(_ n: AirNow?) -> (String, AirTone) {
        guard let n, n.online != false, n.co2 != nil || n.pm25 != nil else { return ("--", .normal) }
        let tones = [AirMetric.co2, .pm25, .tvoc].map { $0.level(n.value($0)).1 }
        if tones.contains(.bad) { return ("差", .bad) }
        if tones.contains(.warn) { return ("一般", .warn) }
        if tones.allSatisfy({ $0 == .good }) { return ("优", .good) }
        return ("良", .normal)
    }
}

/// 虚拟设备类型（给空气规则新建用）
enum AirDevType: String, CaseIterable, Identifiable {
    case occupancy, motion, contact, `switch`
    var id: String { rawValue }
    var title: String {
        switch self {
        case .occupancy: return "人体存在传感器"
        case .motion: return "运动传感器"
        case .contact: return "门窗传感器"
        case .switch: return "开关"
        }
    }
    var note: String {
        switch self {
        case .occupancy: return "家庭 App 里显示「检测到 / 未检测到」，最适合做自动化触发"
        case .motion: return "显示「检测到运动」，会弹通知（可在家庭 App 里关）"
        case .contact: return "显示「打开 / 关闭」"
        case .switch: return "显示成开关，自己也能手动拨"
        }
    }
}

/// 一段时间的历史（air.hist）
struct AirHist: Codable {
    var from: Double
    var to: Double
    var step: Int?
    var first: Double?
    var raw: Int?
    var rows: [[Double?]]

    func series(_ k: AirMetric) -> [AirPoint] {
        rows.compactMap { row in
            guard row.count > k.index + 1, let t = row[0], let v = row[k.index + 1] else { return nil }
            return AirPoint(t: Date(timeIntervalSince1970: t), v: v)
        }
    }
}

struct AirPoint: Identifiable, Hashable {
    let t: Date
    let v: Double
    var id: Date { t }
}

extension AirMetric {
    /// 开始「要注意」的那条线（历史图上画虚线）
    var warnLine: Double? {
        switch self {
        case .co2: return 1000
        case .pm25: return 75
        case .tvoc: return 600
        case .hum: return 70
        case .temp: return nil
        }
    }
}

/// 路由器和大金之间的连接情况
struct AirLink: Codable {
    var mode: String?       // live = 订阅实时推送，poll = 退回轮询
    var uptime: Int?        // 大金开机多少秒
    var reboots: Int?       // 路由器发现它重启过几次
    var err: String?
}

/// 企业微信推送设置（air.status 带 virtual 时返回）
struct AirPush: Codable {
    struct Chan: Codable, Hashable, Identifiable { var id: String; var name: String }
    var channels: [String]
    var alert: Bool
    var recover: Bool
    var offline: Bool
    var daily: Bool
    var dailyAt: String
    var nightFrom: String
    var allChannels: [Chan]?
    var key: String?
    var port: Int?
    var path: String?
    var topic: String?
}
