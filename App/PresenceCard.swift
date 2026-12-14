import SwiftUI

// MARK: - 数据（ESP32「阿波在家」的 /api/state，经路由器转发）

struct PresenceState: Decodable {
    struct Person: Decodable, Identifiable, Hashable {
        var id: Int
        var name: String
        var rule: Int
        var main: Int?           // rule == 2 时以哪台设备为准（固件 1.4.1 起）
        var home: Bool
    }

    struct Device: Decodable, Identifiable, Hashable {
        var id: Int
        var person: Int
        var name: String
        var type: String
        var ip: String?
        var age: Int
        var rssi: Int
        var wifi: Bool?
        var here: Bool
        var zone: Int?
        var gap: Double?      // 最近 5~10 分钟最长多久没收到信号（秒）
        var rate: Double?     // 每分钟收到几次
    }

    struct Zone: Decodable, Identifiable, Hashable {
        var id: Int
        var name: String
        var hi: Int
        var lo: Int
        var occ: Bool
    }

    struct Cond: Codable, Hashable {
        var kind: Int
        var target: Int
        var zone: Int
        var neg: Bool
        var a: Int? = nil        // 日出日落：日出提前（负）/ 推后几分钟
        var b: Int? = nil        // 日落提前（负）/ 推后几分钟
    }

    struct Sun: Decodable, Hashable {
        var ok: Bool
        var rise: Int
        var set: Int
        var now: Int?
        var lat: Double?
        var lon: Double?
    }

    struct VSensor: Decodable, Identifiable, Hashable {
        var id: Int
        var name: String
        var mode: Int
        var onDelay: Int
        var offDelay: Int
        var state: Bool
        var raw: Bool
        var conds: [Cond]
        var trig: Int?           // 0 状态，1 变成满足时触发一下，2 变成不满足时，3 两种都；旧固件没有
        var pulse: Int?
        var isPulse: Bool { (trig ?? 0) != 0 }
    }

    struct Enroll: Decodable {
        var on: Bool
        var left: Int
        var person: Int
        var type: String
        var result: String
    }

    struct Mqtt: Decodable { var on: Bool }
    struct HK: Decodable { var paired: Bool; var code: String }
    struct Conf: Decodable {
        var away: Int; var hold: Int?; var door: Int?; var dw: Int?; var dm: Int?; var dago: Int?; var rssi: Int?; var lb: Int?; var zh: Int?; var zs: Int?; var scan: Int?
        var mh: String?; var mp: Int?; var mu: String?; var mwset: Bool?; var pre: String?; var lp: Int?; var wpset: Bool?
    }

    struct VDev: Decodable, Identifiable, Hashable {
        var id: Int
        var name: String
        var type: String
        var autoOff: Int
        var persist: Bool
        var on: Bool
    }
    struct Bridge: Decodable { var ok: Bool; var age: Int }
    /// 米家蓝牙门窗传感器（固件 1.6.0 起）
    struct MiSensor: Decodable, Identifiable, Hashable {
        var id: Int
        var name: String
        var mac: String
        var door: Bool
        var st: Int        // -1 不知道 0 关 1 开
        var bat: Int
        var seen: Int      // 多少秒前收到广播，-1 没收到过
        var chg: Int       // 多少秒前开 / 关过，-1 开机后没变过
    }
    var sun: Sun?

    var v: String
    var node: String
    var up: Int?
    var ip: String?
    var wrssi: Int?
    var adv: Int?
    var rpa: Int?
    var hit: Int?
    var maxdev: Int?
    var rst: String?
    var drops: Int?
    var reason: Int?
    var kicks: Int?
    var anyone: Bool?
    var mqtt: Mqtt?
    var hk: HK?
    var enroll: Enroll?
    var people: [Person]
    var devices: [Device]
    var zones: [Zone]?
    var sensors: [VSensor]?
    var virtual: [VDev]?
    var mi: [MiSensor]?
    var mife: Int?      // ESP32 收到的小米蓝牙广播条数
    var mitry: Int?     // 拿 bindkey 试着认地址的次数
    var miseen: [MiSeen]?
    struct MiSeen: Decodable, Hashable {
        var a: String
        var pid: Int
        var fc: Int
        var rssi: Int
        var n: Int
        var enc: Int
        var fail: Int
        var ago: Int
    }
    var s: Conf?
    var host: String?
    var autoHost: Bool?
    var bridge: Bridge?

    func devices(of p: Person) -> [Device] { devices.filter { $0.person == p.id } }

    func ruleText(_ p: Person) -> String {
        if p.rule == 2, let d = devices.first(where: { $0.id == p.main && $0.person == p.id }) { return "以「\(d.name)」为准" }
        return PresenceFmt.rule(p.rule == 2 ? 1 : p.rule)
    }

    /// 固件 1.2.0 起才有区域和自定义传感器
    var supportsRules: Bool { sensors != nil }

    func person(_ id: Int) -> Person? { people.first { $0.id == id } }
    func device(_ id: Int) -> Device? { devices.first { $0.id == id } }
    func zone(_ id: Int?) -> Zone? { guard let id, id != 0 else { return nil }; return zones?.first { $0.id == id } }

    /// 「阿波的17air」
    func fullName(_ d: Device) -> String { (person(d.person)?.name ?? "") + "的" + d.name }

    /// 条件的中文说明
    func describe(_ c: Cond) -> String {
        let zn = zone(c.zone)?.name ?? "?"
        switch c.kind {
        case 1: return (device(c.target).map(fullName) ?? "?") + (c.neg ? " 不在家" : " 在家")
        case 2: return (person(c.target)?.name ?? "?") + (c.neg ? " 不在家" : " 在家")
        case 3: return (device(c.target).map(fullName) ?? "?") + (c.neg ? " 不在" : " 在") + zn
        case 4: return (person(c.target)?.name ?? "?") + (c.neg ? " 不在" : " 在") + zn
        case 5: return c.neg ? "家里没人" : "有人在家"
        case 6: return zn + (c.neg ? "没人" : "有人")
        case 7: return "「" + (virtual?.first { $0.id == c.target }?.name ?? "?") + "」" + (c.neg ? "关着" : "开着")
        case 8: return "「" + (sensors?.first { $0.id == c.target }?.name ?? "?") + "」" + (c.neg ? "没触发" : "触发了")
        case 9:
            let r = sunText("日出", base: sun?.rise, off: c.a ?? 0), s = sunText("日落", base: sun?.set, off: c.b ?? 0)
            return c.neg ? "天黑了（\(s) → \(r)）" : "天亮着（\(r) → \(s)）"
        default: return "?"
        }
    }

    /// 「日落前 10 分钟 17:44」
    func sunText(_ name: String, base: Int?, off: Int) -> String {
        var t = off == 0 ? name : (off < 0 ? "\(name)前 \(-off) 分钟" : "\(name)后 \(off) 分钟")
        if let base, base >= 0, sun?.ok == true {
            let m = ((base + off) % 1440 + 1440) % 1440
            t += String(format: " %02d:%02d", m / 60, m % 60)
        }
        return t
    }

    var summary: String {
        let home = people.filter(\.home).map(\.name)
        if people.isEmpty { return "还没有成员" }
        if home.isEmpty { return "家里没人" }
        if home.count == people.count && people.count > 1 { return "都在家" }
        return home.joined(separator: "、") + " 在家"
    }
}

struct PresenceResp: Decodable {
    var msg: String
    var reboot: Bool?
}

struct PresenceEvent: Decodable, Hashable {
    var kind: String
    var name: String
    var text: String
    var at: String
    var detail: String?      // 当时每台设备的情况，例如「Apple watch不在（12 秒没收到）；17air在（信号 -79 dBm）。以手表为准」
    var dev: String?         // kind == "dev" 时是哪种设备

    var icon: String {
        switch kind {
        case "dev": return dev == "watch" ? "applewatch" : (dev == "phone" ? "iphone" : "dot.radiowaves.left.and.right")
        case "arrive": return "house.fill"
        case "leave": return "figure.walk"
        case "nobody": return "house"
        default: return "exclamationmark.triangle.fill"
        }
    }

    var color: Color {
        switch kind {
        case "dev": return Color(white: 0.55)
        case "arrive": return Theme.up
        case "leave": return Color(red: 0.45, green: 0.75, blue: 1.0)
        case "nobody": return Color(white: 0.6)
        default: return .orange
        }
    }

    /// 今天的只显示时间，其它显示「12-01 08:30」
    var shortTime: String {
        let today = { () -> String in
            let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; return f.string(from: Date())
        }()
        guard at.count >= 16 else { return at }
        if at.hasPrefix(today) { return String(at.dropFirst(11).prefix(5)) }
        return String(at.dropFirst(5).prefix(11))
    }
}

struct PresenceEventsResp: Decodable { var events: [PresenceEvent] }

struct PresenceNotify: Codable {
    var on: Bool
    var channels: [String]
    var arrive: Bool
    var leave: Bool
    var nobody: Bool
    var speakArrive: Bool
    var quiet: Bool
    var quietFrom: String
    var quietTo: String
}

struct PresenceNotifyResp: Decodable {
    var notify: PresenceNotify
    var channels: [Channel]
}

struct PresenceConfig: Decodable {
    var host: String
    var passSet: Bool
    var found: String
}

enum PresenceFmt {
    static func ago(_ s: Int) -> String {
        if s < 0 { return "未检测到" }
        if s < 5 { return "刚刚" }
        if s < 60 { return "\(s) 秒前" }
        if s < 3600 { return "\(s / 60) 分钟前" }
        return "\(s / 3600) 小时前"
    }

    static func icon(_ type: String) -> String {
        switch type {
        case "watch": return "applewatch"
        case "phone": return "iphone"
        default: return "dot.radiowaves.left.and.right"
        }
    }

    static func typeName(_ type: String) -> String {
        switch type {
        case "watch": return "手表"
        case "phone": return "手机"
        default: return "其他"
        }
    }

    static func rule(_ r: Int) -> String { r == 0 ? "以手表为准" : "任一设备在家就算" }

    static func seconds(_ s: Int) -> String {
        if s == 0 { return "0 秒" }
        if s < 60 { return "\(s) 秒" }
        if s % 60 == 0 { return "\(s / 60) 分钟" }
        return "\(s / 60) 分 \(s % 60) 秒"
    }

    static func detail(_ d: PresenceState.Device, zone: String? = nil) -> String {
        var parts: [String] = []
        if let zone { parts.append("在\(zone)") }
        parts.append(d.age < 0 ? "蓝牙未检测到" : "蓝牙 \(d.rssi) dBm · \(ago(d.age))")
        if let g = d.gap, g >= 0, d.age >= 0 { parts.append("最长断 \(g < 10 ? String(format: "%.1f", g) : String(Int(g))) 秒") }
        if let w = d.wifi { parts.append(w ? "Wi-Fi 在线" : "Wi-Fi 离线") }
        return parts.joined(separator: " · ")
    }

    static func uptime(_ s: Int) -> String {
        if s < 3600 { return "\(s / 60) 分钟" }
        if s < 86400 { return "\(s / 3600) 小时 \(s % 3600 / 60) 分" }
        return "\(s / 86400) 天 \(s % 86400 / 3600) 小时"
    }

    /// 信号格数 0~1：-95 以下算 0，-55 以上算满格
    static func bars(_ rssi: Int) -> Double {
        min(1, max(0, Double(rssi + 95) / 40))
    }

    static let homeColor = Theme.up
    static let awayColor = Color(white: 0.55)
}

/// 成员头像：名字第一个字 + 在家绿点
struct PersonAvatar: View {
    let name: String
    let home: Bool
    var size: CGFloat = 44

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Circle()
                .fill(home ? AnyShapeStyle(LinearGradient(colors: [Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)],
                                                          startPoint: .topLeading, endPoint: .bottomTrailing))
                           : AnyShapeStyle(Color.white.opacity(0.12)))
                .overlay(
                    Text(String(name.prefix(1)))
                        .font(.system(size: size * 0.42, weight: .bold))
                        .foregroundStyle(home ? Color.black.opacity(0.8) : .secondary)
                )
                .frame(width: size, height: size)
            if home {
                Circle().fill(Theme.up)
                    .frame(width: size * 0.28, height: size * 0.28)
                    .overlay(Circle().stroke(Color.black.opacity(0.6), lineWidth: 2))
            }
        }
    }
}

// MARK: - 首页卡片

/// 任务页的「在家」卡片：谁在家、每台设备在不在；点进去管理成员和设备
struct PresenceCard: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: PresenceState?
    @State private var error: String?
    @State private var hidden = false

    var body: some View {
        if !hidden {
            NavigationLink {
                PresenceView()
            } label: {
                content
            }
            .buttonStyle(.plain)
            .task(id: api.connectGeneration) {
                guard api.isConnected else { return }
                while !Task.isCancelled {
                    await load()
                    if hidden { return }
                    try? await Task.sleep(nanoseconds: 30 * 1_000_000_000)
                }
            }
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                let c = st?.anyone == true ? Theme.up : (st == nil ? Color(red: 0.45, green: 0.75, blue: 1.0) : PresenceFmt.awayColor)
                GradientIcon(symbol: st?.anyone == false ? "house" : "house.fill", colors: (c, c.opacity(0.55)), size: 44)
                VStack(alignment: .leading, spacing: 3) {
                    Text("在家").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    Text(st?.summary ?? (error == nil ? "读取中…" : "连不上 ESP32"))
                        .font(.title3.weight(.bold))
                        .foregroundStyle(st == nil ? (error == nil ? Color.secondary : Theme.down) : c)
                        .lineLimit(1).minimumScaleFactor(0.7)
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(.secondary)
            }

            if let st, !st.people.isEmpty {
                HStack(spacing: 10) {
                    ForEach(st.people) { p in
                        personChip(p, devices: st.devices(of: p))
                    }
                }
            } else if let error {
                Text(error).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(24)
        .contentShape(Rectangle())
    }

    private func personChip(_ p: PresenceState.Person, devices: [PresenceState.Device]) -> some View {
        HStack(spacing: 8) {
            PersonAvatar(name: p.name, home: p.home, size: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text(p.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                HStack(spacing: 4) {
                    ForEach(devices) { d in
                        Image(systemName: PresenceFmt.icon(d.type))
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(d.here ? Theme.up : PresenceFmt.awayColor)
                    }
                    if devices.isEmpty {
                        Text("没设备").font(.caption2).foregroundStyle(.secondary)
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(p.home ? 0.10 : 0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func load() async {
        do {
            st = try await api.get("presence.state", as: PresenceState.self, timeout: 20)
            error = nil
        } catch {
            let m = error.localizedDescription
            if m.contains("不认识的操作") { hidden = true; return }   // 路由器端太旧，更新后才显示
            self.error = m
        }
    }
}
