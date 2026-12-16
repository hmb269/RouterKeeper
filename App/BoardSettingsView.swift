import SwiftUI
import CoreLocation
import UIKit

// MARK: - 家庭看板（旧 iPad 用的网页）设置

struct BoardTheme: Decodable, Hashable {
    var name: String?
    var bg1: String
    var bg2: String
    var accent: String
}

struct BoardCountdown: Codable, Hashable, Identifiable {
    var id: String { name + date }
    var name: String
    var date: String
    var yearly: Bool?

    init(name: String, date: String, yearly: Bool?) { self.name = name; self.date = date; self.yearly = yearly }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        date = (try? c.decode(String.self, forKey: .date)) ?? ""
        yearly = try? c.decode(Bool.self, forKey: .yearly)
    }
}

struct BoardModeSeg: Codable, Hashable {
    var from: String = "22:00"
    var to: String = "07:00"
    var mode: String = "clock"
}

/// 看板显示模式
enum BoardMode: String, CaseIterable, Identifiable {
    case full, clock, clockw
    var id: String { rawValue }
    var title: String {
        switch self {
        case .full: return "完整看板"
        case .clock: return "大时钟"
        case .clockw: return "大时钟 + 天气"
        }
    }
}

struct BoardNight: Codable, Hashable {
    var on: Bool = true
    var from: String = "23:00"
    var to: String = "06:30"
    var level: Double = 0.35

    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        on = (try? c.decode(Bool.self, forKey: .on)) ?? true
        from = (try? c.decode(String.self, forKey: .from)) ?? "23:00"
        to = (try? c.decode(String.self, forKey: .to)) ?? "06:30"
        level = (try? c.decode(Double.self, forKey: .level)) ?? 0.35
    }
}

/// 解码时某一项类型不对就用默认值，不让整个页面打不开
private extension KeyedDecodingContainer {
    func soft<T: Decodable>(_ t: T.Type, _ k: Key, _ def: T) -> T { (try? decode(T.self, forKey: k)) ?? def }
}

struct BoardCfg: Decodable {
    var key: String
    var theme: String
    var custom: BoardTheme
    var glow: Bool?
    var seconds: Bool?
    var city: String?
    var lat: Double
    var lon: Double
    var message: String?
    var countdowns: [BoardCountdown]
    var says: [String]
    var timers: [Int]
    var timerSpeak: Bool?
    var ipadTts: Bool?
    var ipadShow: Bool?
    var ipadShowVid: Int
    var ipadTtsVid: Int
    var alarmMin: Int
    var timerNames: [String]
    var timerVids: [Int]
    var timerStopVid: Int
    var switches: [Int]
    var night: BoardNight
    var mode: String
    var modeSched: [BoardModeSeg]
    var nbaTeams: [String]
    var caiyunSet: Bool
    var caiyunToken: String
    var weatherSrc: WeatherSrc
    var qweatherSet: Bool
    var qweatherKey: String
    var qweatherHost: String
    var rainSrc: WeatherSrc

    enum CodingKeys: String, CodingKey { case key, theme, custom, glow, seconds, city, lat, lon, message, countdowns, says, timers, timerNames, timerSpeak, ipadTts, ipadShow, ipadShowVid, ipadTtsVid, alarmMin, timerVids, timerStopVid, switches, night, mode, modeSched, nbaTeams, caiyunSet, caiyunToken, weatherSrc, qweatherSet, qweatherKey, qweatherHost, rainSrc }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        key = c.soft(String.self, .key, "")
        theme = c.soft(String.self, .theme, "midnight")
        custom = c.soft(BoardTheme.self, .custom, BoardTheme(name: nil, bg1: "#0b0f1a", bg2: "#1f2940", accent: "#9ab8ff"))
        glow = try? c.decode(Bool.self, forKey: .glow)
        seconds = try? c.decode(Bool.self, forKey: .seconds)
        city = try? c.decode(String.self, forKey: .city)
        lat = c.soft(Double.self, .lat, 22.63)
        lon = c.soft(Double.self, .lon, 110.15)
        message = try? c.decode(String.self, forKey: .message)
        countdowns = c.soft([BoardCountdown].self, .countdowns, [])
        says = c.soft([String].self, .says, [])
        timers = (c.soft([Double].self, .timers, [60, 120])).map { Int($0) }
        timerSpeak = try? c.decode(Bool.self, forKey: .timerSpeak)
        ipadTts = try? c.decode(Bool.self, forKey: .ipadTts)
        ipadShow = try? c.decode(Bool.self, forKey: .ipadShow)
        ipadShowVid = Int(c.soft(Double.self, .ipadShowVid, 0))
        ipadTtsVid = Int(c.soft(Double.self, .ipadTtsVid, 0))
        alarmMin = Int(c.soft(Double.self, .alarmMin, 10))
        timerNames = c.soft([String].self, .timerNames, [])
        timerVids = (c.soft([Double].self, .timerVids, [])).map { Int($0) }
        timerStopVid = Int(c.soft(Double.self, .timerStopVid, 0))
        switches = (c.soft([Double].self, .switches, [])).map { Int($0) }
        night = c.soft(BoardNight.self, .night, BoardNight())
        mode = c.soft(String.self, .mode, "full")
        modeSched = c.soft([BoardModeSeg].self, .modeSched, [])
        nbaTeams = c.soft([String].self, .nbaTeams, ["LAL", "PHI"])
        caiyunSet = c.soft(Bool.self, .caiyunSet, false)
        caiyunToken = c.soft(String.self, .caiyunToken, "")
        weatherSrc = c.soft(WeatherSrc.self, .weatherSrc, WeatherSrc())
        qweatherSet = c.soft(Bool.self, .qweatherSet, false)
        qweatherKey = c.soft(String.self, .qweatherKey, "")
        qweatherHost = c.soft(String.self, .qweatherHost, "")
        rainSrc = c.soft(WeatherSrc.self, .rainSrc, WeatherSrc())
    }
}

struct WeatherSrc: Decodable {
    var src: String?
    var ok: Bool?
    var minutely: Bool?
    var mode: String?
    var at: String?
    var err: String?
    var summary: String?
}

struct BoardInfo: Decodable {
    struct V: Decodable, Hashable {
        var id: Int; var name: String; var type: Int?
        init(from d: Decoder) throws {
            let c = try d.container(keyedBy: CodingKeys.self)
            id = Int(c.soft(Double.self, .id, 0))
            name = c.soft(String.self, .name, "")
            type = (try? c.decode(Double.self, forKey: .type)).map { Int($0) }
        }
        enum CodingKeys: String, CodingKey { case id, name, type }
    }
    var cfg: BoardCfg
    var themes: [String: BoardTheme]
    var path: String
    var port: Int
    var virtual: [V]?

    enum CodingKeys: String, CodingKey { case cfg, themes, path, port, virtual }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        cfg = try c.decode(BoardCfg.self, forKey: .cfg)
        themes = c.soft([String: BoardTheme].self, .themes, [:])
        path = c.soft(String.self, .path, "/board")
        port = Int(c.soft(Double.self, .port, 8089))
        virtual = try? c.decode([V].self, forKey: .virtual)
    }
}

struct BoardSaveResp: Decodable { var msg: String; var path: String }

extension Color {
    init(hex: String) {
        var h = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        if h.count != 6 { h = "000000" }
        let v = UInt32(h, radix: 16) ?? 0
        self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
    }

    var hexString: String {
        let c = UIColor(self).resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark))
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        c.getRed(&r, green: &g, blue: &b, alpha: &a)
        func p(_ x: CGFloat) -> Int { max(0, min(255, Int((x * 255).rounded()))) }
        return String(format: "#%02x%02x%02x", p(r), p(g), p(b))
    }
}

struct BoardEntryCard: View {
    var body: some View {
        CardSection(title: "家庭看板",
                    footer: "把旧 iPad 变成客厅看板：大时钟、天气、农历、电饭锅、留言、倒数日、让小爱说话。iPad 用 Safari 打开地址就行。") {
            NavigationLink {
                BoardSettingsView()
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "rectangle.on.rectangle.angled", colors: (Color(red: 0.55, green: 0.65, blue: 1.0), Color(red: 0.4, green: 0.35, blue: 0.95)), size: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("看板设置").foregroundStyle(.primary)
                        Text("背景颜色、留言、倒数日、按钮、夜间变暗").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

struct BoardSettingsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var info: BoardInfo?
    @State private var error: String?
    @State private var toast: String?
    @State private var caiyunInput = ""
    @State private var caiyunSaving = false
    @State private var qwKey = ""
    @State private var qwHost = ""
    @State private var qwSaving = false
    @State private var saving = false
    @State private var preview: WebSite?

    // 草稿
    @State private var theme = "midnight"
    @State private var c1 = Color(hex: "#0b0f1a")
    @State private var c2 = Color(hex: "#1f2940")
    @State private var ca = Color(hex: "#9ab8ff")
    @State private var glow = true
    @State private var seconds = true
    @State private var city = ""
    @State private var lat = 22.63
    @State private var lon = 110.15
    @State private var addr = ""
    @State private var geoMsg: String?
    @State private var message = ""
    @State private var countdowns: [BoardCountdown] = []
    @State private var says: [String] = []
    @State private var tms: [Int] = [60, 120, 121]   // 三个快捷倒计时（分钟），0 = 不用
    @State private var tnames: [String] = ["", "", ""]   // 按钮标题，可不填
    @State private var nba: [String] = ["LAL", "PHI"]
    @State private var pickNBA = false
    struct EditTarget: Identifiable { var id: String }
    @State private var switches: Set<Int> = []
    @State private var dmode = "full"
    @State private var segs: [ModeSegEdit] = []
    @State private var nightOn = true
    @State private var nightFrom = Date()
    @State private var nightTo = Date()
    @State private var nightLevel = 0.35
    @State private var addCd = false
    @State private var cdName = ""
    @State private var cdDate = Date()
    @State private var cdYearly = false
    @State private var newSay = ""
    @State private var timerSpeak = true
    @State private var ipadTts = false
    @State private var ipadShow = true
    @State private var showVid = 0
    @State private var ttsVid = 0
    @State private var loadedTts = false
    @State private var loadedShow = true
    @State private var alarmMin = 10
    @State private var tvids = [0, 0, 0]
    @State private var tstop = 0
    @State private var savedMessage = ""
    @State private var ready = false
    @State private var lastSaved = ""
    @State private var saveTask: Task<Void, Never>?

    /// 所有设置拼成一串：变了就自动保存（iPad 上一两秒内跟着变）
    private var snapshot: String {
        var a: [String] = [theme, c1.hexString, c2.hexString, ca.hexString, "\(glow)", "\(seconds)", city, "\(lat)", "\(lon)", message]
        let cds: String = countdowns.map { $0.name + $0.date + "\($0.yearly ?? false)" }.joined(separator: "|")
        a.append(cds)
        let tm: String = tms.map { String($0) }.joined(separator: ",")
        a.append(tm)
        a.append(tnames.joined(separator: "|"))
        a.append(tvids.map { String($0) }.joined(separator: ",") + "/\(tstop)")
        a.append(nba.joined(separator: ","))
        a.append("\(timerSpeak)")
        a.append("tts\(ipadTts)\(ipadShow)\(showVid)/\(ttsVid)")
        a.append("\(alarmMin)")
        let sw: String = switches.sorted().map { String($0) }.joined(separator: ",")
        a.append(sw)
        a.append(dmode + segs.map { hmStr($0.from) + "-" + hmStr($0.to) + $0.mode }.joined(separator: ","))
        a.append("\(nightOn)")
        a.append(hmStr(nightFrom))
        a.append(hmStr(nightTo))
        a.append("\(nightLevel)")
        return a.joined(separator: "§")
    }

    private static let order = ["midnight", "obsidian", "aurora", "dusk", "forest", "ember", "mist"]

    var body: some View {
        Form {
            if let error {
                Section { Text(error).foregroundStyle(Theme.down) }
            }
            if let info {
                addressSection(info)
                themeSection(info)
                messageSection
                countdownSection
                nbaSection
                buttonsSection(info)
                placeSection
                caiyunSection(info)
                qweatherSection(info)
                modeSection
                nightSection
                Section {} footer: { Text(saving ? "正在同步到看板…" : "改了就自动保存，iPad 上一两秒内跟着变，不用点保存。") }
            } else if error == nil {
                Section { HStack { ProgressView(); Text("读取中…").foregroundStyle(.secondary) } }
            }
        }
        .glassList()
        .navigationTitle("家庭看板")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .task { await load() }
        .onChange(of: snapshot) { _, v in
            guard ready, v != lastSaved else { return }
            saveTask?.cancel()
            saveTask = Task {
                try? await Task.sleep(nanoseconds: 700_000_000)   // 拖颜色、打字时等手停下再存
                if Task.isCancelled { return }
                await save(quiet: true)
            }
        }
        .refreshable { await load() }
        .fullScreenCover(item: $preview) { site in
            NavigationStack { WebConsoleView(site: site) }.preferredColorScheme(.dark)
        }
        .sheet(isPresented: $addCd) { countdownSheet }
    }

    // MARK: 地址

    private func url(_ info: BoardInfo) -> String {
        let host = api.settings.lanHost.trimmingCharacters(in: .whitespaces)
        return "http://\(host.isEmpty ? "路由器地址" : host):\(info.port)\(info.path)"
    }

    private func timerURL(_ info: BoardInfo) -> String {
        url(info).replacingOccurrences(of: "/board?", with: "/board/timer?") + "&name=%E9%97%B9%E9%92%9F&until="
    }

    private func addressSection(_ info: BoardInfo) -> some View {
        Section {
            Text(url(info)).font(.body.monospaced()).textSelection(.enabled)
            Button { UIPasteboard.general.string = url(info); toast = "地址已复制" } label: { Label("复制地址", systemImage: "doc.on.doc") }
            Button { preview = WebSite(name: "手机看板", sub: url(info), url: url(info) + "&v=phone", symbol: "iphone") } label: {
                Label("预览手机版", systemImage: "iphone")
            }
            Button { preview = WebSite(name: "家庭看板", sub: url(info), url: url(info) + "&v=pad", symbol: "ipad.landscape") } label: {
                Label("预览 iPad 版", systemImage: "ipad.landscape")
            }
            Button(role: .destructive) { Task { await save(extra: ["new_key": true]) } } label: { Label("换一个口令", systemImage: "key") }
            VStack(alignment: .leading, spacing: 4) {
                Text("给快捷指令用的倒计时地址").font(.subheadline)
                Text(timerURL(info)).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
            }
            Button { UIPasteboard.general.string = timerURL(info); toast = "已复制，粘到快捷指令「获取 URL 内容」里" } label: {
                Label("复制倒计时地址", systemImage: "timer")
            }
            Button { UIPasteboard.general.string = info.cfg.key; toast = "看板口令已复制" } label: {
                Label("复制看板口令（MQTT 用）", systemImage: "key.horizontal")
            }
        } header: { Text("iPad 和手机都打开这个地址") } footer: {
            Text("""
            iPad 设置：
            1. Safari 打开上面的地址 → 分享 →「添加到主屏幕」，以后从桌面打开就是全屏的。
            2. 设置 → 显示与亮度 → 自动锁定 →「永不」。
            3. 设置 → 通用 → 辅助功能 →「引导式访问」打开，在看板上连按三下电源键锁定在这个页面。
            换了口令要在 iPad 和手机上重新打开新地址。

            手机：同一个地址，用手机 Safari 打开就是手机版（天气、空气、NBA，一屏放完），也可以「添加到主屏幕」。在外面要先连上 Tailscale（比如打开 Loon）。
            地址里带着口令，别发给别人。

            手机闹钟同步到看板倒计时（快捷指令）：
            1.「查找闹钟」（已启用，按时间排序，获取 1 项）。
            2.「格式化日期」：日期选上一步的闹钟时间，格式选「自定」填 HH:mm。
            3.「获取 URL 内容」：粘贴「复制倒计时地址」复制的地址，在最后的 until= 后面插入上一步的「格式化的日期」。
            运行后 iPad 就开始倒计时到闹钟那个时间（过了今天的就算明天）。地址里 name= 后面是标题，可以改；把 until=… 换成 stop=1 就是取消。只在家里 Wi-Fi 下能用，换了口令要重新复制。

            在外面也要能用（走 MQTT）：第 3 步换成「获取 URL 内容」→ 地址 https://你的EMQX地址:8443/api/v5/publish，方法 POST，头部加 Authorization，值为 Basic 加空格加「App ID:App Secret」的 Base64（EMQX 控制台 → 部署概览 →「API 密钥」新建；也可以用「Base64 编码」动作现算）。请求体选 JSON，三个字段：topic 填 home/board/timer，qos 填数字 1，payload 填文本 {"k":"看板口令","until":"格式化的日期","name":"闹钟"}（看板口令用上面的按钮复制，until 的值插入变量）。返回 {"id":…} 就是发出去了。
            """)
        }
    }

    // MARK: 主题

    private func themeSection(_ info: BoardInfo) -> some View {
        Section {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 10)], spacing: 10) {
                ForEach(Self.order, id: \.self) { k in
                    if let t = info.themes[k] { swatch(k, name: t.name ?? k, bg1: Color(hex: t.bg1), bg2: Color(hex: t.bg2), acc: Color(hex: t.accent)) }
                }
                swatch("custom", name: "自定义", bg1: c1, bg2: c2, acc: ca)
            }
            .padding(.vertical, 6)
            if theme == "custom" {
                ColorPicker("背景（左上）", selection: $c1, supportsOpacity: false)
                ColorPicker("背景（右下）", selection: $c2, supportsOpacity: false)
                ColorPicker("点缀色（秒、图标、按钮）", selection: $ca, supportsOpacity: false)
            }
            Toggle("背景缓慢流动的光晕", isOn: $glow)
            Toggle("时钟显示秒", isOn: $seconds)
        } header: { Text("背景和配色") } footer: {
            Text("背景是两种颜色的渐变，点缀色用在秒数、天气图标和按下的按钮上。选浅色背景时文字会自动变成深色。iPad 上点右下角「···」也能直接换。")
        }
    }

    private func swatch(_ key: String, name: String, bg1: Color, bg2: Color, acc: Color) -> some View {
        Button { withAnimation { theme = key } } label: {
            VStack(spacing: 0) {
                ZStack(alignment: .bottomTrailing) {
                    LinearGradient(colors: [bg1, bg2], startPoint: .topLeading, endPoint: .bottomTrailing)
                    Circle().fill(acc).frame(width: 14, height: 14).padding(8)
                }
                .frame(height: 52)
                Text(name).font(.caption).foregroundStyle(.primary).padding(.vertical, 6)
                    .frame(maxWidth: .infinity).background(Color.black.opacity(0.25))
            }
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(theme == key ? Color.white : Color.white.opacity(0.1), lineWidth: theme == key ? 2 : 1))
        }
        .buttonStyle(.plain)
    }

    // MARK: 留言

    private var messageSection: some View {
        Section {
            TextField("例如：晚上不回来吃饭", text: $message, axis: .vertical).lineLimit(1...3)
            if !message.isEmpty {
                Button("清掉留言", role: .destructive) { message = ""; Task { await save(extra: ["message": ""]) } }
            }
        } header: { Text("留言板") } footer: { Text("显示在看板最下面，最多 120 个字。") }
    }

    // MARK: 倒数日

    private var countdownSection: some View {
        Section {
            ForEach(countdowns) { c in
                HStack {
                    Text(c.name)
                    Spacer()
                    Text(c.date + ((c.yearly ?? false) ? " · 每年" : "")).font(.caption).foregroundStyle(.secondary)
                }
            }
            .onDelete { countdowns.remove(atOffsets: $0) }
            Button { cdName = ""; cdDate = Date(); cdYearly = false; addCd = true } label: { Label("加一个倒数日", systemImage: "plus") }
        } header: { Text("倒数日") } footer: { Text("生日、纪念日勾「每年」。左滑删除。最近的几个会在看板底部轮流显示。") }
    }

    private var countdownSheet: some View {
        NavigationStack {
            Form {
                TextField("名字，例如：春节、周周生日", text: $cdName)
                DatePicker("日期", selection: $cdDate, displayedComponents: .date)
                    .environment(\.locale, Locale(identifier: "zh_CN"))
                Toggle("每年重复", isOn: $cdYearly)
            }
            .navigationTitle("倒数日")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { addCd = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("添加") {
                        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"
                        countdowns.append(BoardCountdown(name: cdName.trimmingCharacters(in: .whitespaces), date: f.string(from: cdDate), yearly: cdYearly))
                        addCd = false
                    }
                    .disabled(cdName.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .presentationDetents([.medium])
    }

    // MARK: 按钮

    private func buttonsSection(_ info: BoardInfo) -> some View {
        Group {
            Section {
                let vs = (info.virtual ?? []).filter { ($0.type ?? 0) <= 2 }
                ForEach(0..<3, id: \.self) { k in
                    DurationRow(index: k + 1, name: $tnames[k], minutes: $tms[k], vid: $tvids[k], virtual: vs)
                }
                Picker("取消倒计时", selection: $tstop) {
                    Text("不用").tag(0)
                    ForEach(vs, id: \.id) { Text($0.name).tag($0.id) }
                    if tstop != 0, !vs.contains(where: { $0.id == tstop }) { Text("已删除的设备").tag(tstop) }
                }
                Toggle("时间到了让小爱也说一声", isOn: $timerSpeak)
                Picker("到点后全屏闪烁", selection: $alarmMin) {
                    ForEach([1, 3, 5, 10, 15, 30, 60], id: \.self) { Text("\($0) 分钟").tag($0) }
                }
            } header: { Text("倒计时按钮") } footer: { Text("看板上的倒计时按钮按这里设的时间显示，比如设成 2 小时 1 分钟，看板上就是「2 小时 1 分钟」。填了标题（如「测血糖」），按钮上还是只显示时间，开始倒计时后卡片中间才显示标题，到点也说「测血糖时间到了」。设成 0 就不显示这个按钮。看板右上角还有「其它时间…」可以现场选。时间到了全屏闪烁，闪够设定的时间自动回到正常页面，倒计时卡片上留一个「未确认」，点「知道了」才消掉。\n虚拟设备触发：每个按钮可以选一个虚拟开关（在「在家 → 进阶 → 虚拟设备」里建，类型选开关、插座或灯）。家里任何人在「家庭」App、控制中心、Siri 或快捷指令「控制家庭」里把它打开，就等于点了 iPad 上这个按钮；2 秒后它会自动关回去，下次还能再点。「取消倒计时」也可以选一个，打开它就取消正在走的倒计时。不用装路由管家。") }

            Section {
                let vs = (info.virtual ?? []).filter { ($0.type ?? 0) <= 2 }
                if vs.isEmpty {
                    Text("还没有虚拟开关（在家 → 进阶 → 虚拟设备里建「开关」「插座」或「灯」）").font(.caption).foregroundStyle(.secondary)
                }
                ForEach(vs, id: \.self) { v in
                    Toggle(v.name, isOn: Binding(get: { switches.contains(v.id) }, set: { on in
                        if on { if switches.count < 6 { switches.insert(v.id) } } else { switches.remove(v.id) }
                    }))
                }
            } header: { Text("开关按钮") } footer: { Text("选几个虚拟开关放到看板上，点一下就开 / 关。最多 6 个。") }
            Section {
                let vs = (info.virtual ?? []).filter { ($0.type ?? 0) <= 2 }
                Toggle("在 iPad 上显示推送", isOn: $ipadShow)
                Picker("用虚拟开关控制", selection: $showVid) {
                    Text("不用").tag(0)
                    ForEach(vs, id: \.id) { Text($0.name).tag($0.id) }
                    if showVid != 0, !vs.contains(where: { $0.id == showVid }) { Text("已删除的设备").tag(showVid) }
                }.font(.subheadline)
                Toggle("iPad 自动朗读推送", isOn: $ipadTts)
                Picker("用虚拟开关控制", selection: $ttsVid) {
                    Text("不用").tag(0)
                    ForEach(vs, id: \.id) { Text($0.name).tag($0.id) }
                    if ttsVid != 0, !vs.contains(where: { $0.id == ttsVid }) { Text("已删除的设备").tag(ttsVid) }
                }.font(.subheadline)
            } header: { Text("iPad 推送") } footer: { Text("这两个开关只管 iPad，跟小爱音箱开没开无关：小爱的播报总开关关了，推送照样显示在 iPad「最近推送」卡片上（标「小爱没念」），朗读开着 iPad 照样念。\n用虚拟开关控制：先在「在家 → 进阶 → 虚拟设备」里建两个开关（比如「iPad 显示推送」「iPad 朗读」），在这里选上。之后它们的开 / 关就是 iPad 的显示 / 朗读，在苹果「家庭」App、控制中心、Siri、自动化里都能拨；这里拨开关也会同步拨那个虚拟开关。\n朗读用 iPad 自带的普通话声音。iOS 规定网页打开后要先有人在屏幕上点一下才能出声：卡片上出现「🔇 点一下屏幕，开启 iPad 朗读」时随便点一下就行，之后一直自动念，直到 iPad 重启或看板更新。卡片上的「念」可以把正在显示的那条再念一遍。iPad 的音量和侧边静音开关会影响朗读。") }
        }
    }

    // MARK: NBA

    private var nbaSection: some View {
        Section {
            Button { pickNBA = true } label: {
                HStack {
                    Text("喜欢的球队").foregroundStyle(.primary)
                    Spacer()
                    Text(nba.isEmpty ? "没选" : nba.compactMap { NBATeam.cn[$0] }.joined(separator: "、"))
                        .foregroundStyle(.secondary).lineLimit(1)
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                }
            }
        } header: { Text("NBA") } footer: { Text("看板中间那一块显示这些球队今天的比赛（没开打显示几点开打，打的时候显示比分和第几节，打完显示比分和胜负），没比赛就显示下一场。最多 6 支。") }
        .sheet(isPresented: $pickNBA) { NBATeamPicker(sel: $nba) }
    }

    // MARK: 位置（天气、日出日落）

    private var placeSection: some View {
        Section {
            TextField("城市名（显示在左上角）", text: $city)
            HStack {
                TextField("输入地址查位置，例如：玉林市玉州区", text: $addr)
                    .submitLabel(.search).onSubmit { Task { await geocode() } }
                Button("查找") { Task { await geocode() } }.disabled(addr.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            if let geoMsg { Text(geoMsg).font(.caption).foregroundStyle(.secondary) }
            LabeledContent("经纬度", value: String(format: "%.2f, %.2f", lat, lon))
        } header: { Text("天气和日出日落的位置") } footer: { Text("默认玉林。") }
    }

    // MARK: 天气来源（彩云）

    private func caiyunSection(_ info: BoardInfo) -> some View {
        let c = info.cfg
        let w = c.weatherSrc
        return Section {
            LabeledContent("现在用的", value: (w.src ?? (c.caiyunSet ? "彩云" : "Open-Meteo")) + (w.at.map { " · \($0)" } ?? ""))
            if c.caiyunSet, w.src == "彩云" {
                LabeledContent("分钟级降雨", value: w.minutely == true ? "有" : "这个令牌拿不到")
            }
            if let e = w.err, !e.isEmpty {
                Text(e).font(.caption).foregroundStyle(.orange)
            }
            if c.caiyunSet {
                LabeledContent("彩云令牌", value: c.caiyunToken)
            }
            HStack {
                SecureField(c.caiyunSet ? "换一个新令牌" : "粘贴彩云天气令牌", text: $caiyunInput)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                Button(caiyunSaving ? "保存中…" : "保存") { Task { await saveCaiyun(caiyunInput) } }
                    .buttonStyle(.borderless)
                    .disabled(caiyunSaving || caiyunInput.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            if c.caiyunSet {
                Button("不用彩云了，改回 Open-Meteo", role: .destructive) { Task { await saveCaiyun("") } }
                    .disabled(caiyunSaving)
            }
        } header: { Text("天气来源") } footer: {
            Text("不填令牌就用免费的 Open-Meteo（20 分钟更新一次）。填了彩云令牌就用彩云（半小时更新一次，省免费额度），彩云取不到时自动临时改用 Open-Meteo，天气不会断。\n拿令牌：电脑或手机打开 platform.caiyunapp.com 注册 → 在充值页面认证成个人开发者（非商业用途）→ 审核通过后在控制台创建令牌，复制粘贴到这里。免费版一共 1 万次、半年有效，大概够用半年；用完可以在那里用支付宝续。彩云的分钟级降雨不对个人开放，想要「几点几分下雨」请在下面填和风天气。")
        }
    }

    // MARK: 分钟级降雨（和风）

    private func qweatherSection(_ info: BoardInfo) -> some View {
        let c = info.cfg
        let r = c.rainSrc
        return Section {
            if c.qweatherSet {
                if r.ok == true {
                    LabeledContent("状态", value: "正常" + (r.at.map { " · \($0)" } ?? ""))
                    if let sm = r.summary, !sm.isEmpty { LabeledContent("现在", value: sm) }
                } else if r.ok == false {
                    LabeledContent("状态", value: "取不到")
                } else {
                    LabeledContent("状态", value: "正在取…")
                }
                if let e = r.err, !e.isEmpty, r.ok == false {
                    Text(e).font(.caption).foregroundStyle(.orange)
                }
                LabeledContent("API Key", value: c.qweatherKey)
                LabeledContent("API Host", value: c.qweatherHost)
            }
            SecureField(c.qweatherSet ? "换一个新 API Key" : "粘贴和风 API Key", text: $qwKey)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            TextField(c.qweatherSet ? "API Host（不换就留空）" : "API Host，如 abc123.re.qweatherapi.com", text: $qwHost)
                .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
            Button(qwSaving ? "保存中…" : "保存并测试") {
                Task { await saveQweather(key: qwKey, host: qwHost.isEmpty ? c.qweatherHost : qwHost, keepKey: qwKey.isEmpty) }
            }
            .disabled(qwSaving || (qwKey.trimmingCharacters(in: .whitespaces).isEmpty && (qwHost.isEmpty || !c.qweatherSet)))
            if c.qweatherSet {
                Button("不用和风了", role: .destructive) { Task { await saveQweather(key: "", host: "", keepKey: false) } }
                    .disabled(qwSaving)
            }
        } header: { Text("分钟级降雨（和风天气）") } footer: {
            Text("填了以后，看板天气下面会显示「几分钟后下雨」这类提示，快下雨时还会画一条未来 2 小时的雨量小图。每 10 分钟取一次，一个月约 4300 次，在和风每月 5 万次免费额度内。天气本身还是用上面的来源。\n拿 Key 和 Host：打开 console.qweather.com 登录 → 「项目管理」新建项目 → 添加凭据，选「API KEY」，复制那串 Key；再到左边「设置」页面，复制「API Host」（形如 xxxx.re.qweatherapi.com）。两样都粘到这里，点「保存并测试」，几秒后上面会显示能不能取到。")
        }
    }

    private func saveQweather(key: String, host: String, keepKey: Bool) async {
        qwSaving = true
        defer { qwSaving = false }
        var p: [String: Any] = ["qweather_host": host.trimmingCharacters(in: .whitespacesAndNewlines)]
        if !keepKey { p["qweather_key"] = key.trimmingCharacters(in: .whitespacesAndNewlines) }
        do {
            _ = try await api.get("board.save", p, as: BoardSaveResp.self)
            qwKey = ""; qwHost = ""
            toast = (host.isEmpty && !keepKey) ? "已关掉和风分钟级降雨" : "已保存，正在测试…"
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            await load()
        } catch { toast = error.localizedDescription }
    }

    private func saveCaiyun(_ token: String) async {
        caiyunSaving = true
        defer { caiyunSaving = false }
        do {
            _ = try await api.get("board.save", ["caiyun_token": token.trimmingCharacters(in: .whitespacesAndNewlines)], as: BoardSaveResp.self)
            caiyunInput = ""
            toast = token.isEmpty ? "已改回 Open-Meteo" : "已保存，正在用彩云取天气…"
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            await load()
        } catch { toast = error.localizedDescription }
    }

    private func geocode() async {
        let q = addr.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        do {
            let marks = try await CLGeocoder().geocodeAddressString(q)
            guard let m = marks.first, let loc = m.location else { geoMsg = "没找到这个地址"; return }
            lat = loc.coordinate.latitude; lon = loc.coordinate.longitude
            if let l = m.locality { city = l.replacingOccurrences(of: "市", with: "") }
            geoMsg = "找到了，点下面「保存」生效"
        } catch { geoMsg = "没找到，换个写法试试（比如加上省、市）" }
    }

    // MARK: 显示模式

    private var modeSection: some View {
        Section {
            Picker("平时显示", selection: $dmode) {
                ForEach(BoardMode.allCases) { Text($0.title).tag($0.rawValue) }
            }
            ForEach($segs) { $g in
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        DatePicker("", selection: $g.from, displayedComponents: .hourAndMinute).labelsHidden()
                        Text("到").foregroundStyle(.secondary)
                        DatePicker("", selection: $g.to, displayedComponents: .hourAndMinute).labelsHidden()
                        Spacer()
                        Button(role: .destructive) { segs.removeAll { $0.id == g.id } } label: { Image(systemName: "minus.circle.fill") }
                            .buttonStyle(.borderless)
                    }
                    Picker("这段时间显示", selection: $g.mode) {
                        ForEach(BoardMode.allCases) { Text($0.title).tag($0.rawValue) }
                    }
                    .font(.subheadline)
                }
                .padding(.vertical, 2)
            }
            if segs.count < 4 {
                Button { segs.append(ModeSegEdit(from: hm("22:00"), to: hm("07:00"), mode: "clock")) } label: {
                    Label("添加时间段", systemImage: "plus.circle")
                }
            }
        } header: { Text("显示模式") } footer: {
            Text("「大时钟」整个屏幕只显示时间，下面一行日期和农历；「大时钟 + 天气」再加一行天气。有倒计时在走也会显示剩余时间，到点照样全屏闪烁。\n时间段：在设定的时间里自动换成那种显示，比如 22:00 到 07:00 显示大时钟，其余时间按「平时显示」。可以跨过半夜，最多 4 段，几段重叠时排在上面的优先。\n大时钟时点一下屏幕，会临时显示 1 分钟完整看板，方便按倒计时、看推送，1 分钟没碰就自动回到大时钟。")
        }
    }

    // MARK: 夜间

    private var nightSection: some View {
        Section {
            Toggle("晚上自动变暗", isOn: $nightOn)
            if nightOn {
                DatePicker("从", selection: $nightFrom, displayedComponents: .hourAndMinute)
                DatePicker("到", selection: $nightTo, displayedComponents: .hourAndMinute)
                VStack(alignment: .leading) {
                    Text("变暗后亮度 \(Int(nightLevel * 100))%").font(.subheadline)
                    Slider(value: $nightLevel, in: 0.05...0.9, step: 0.05)
                }
            }
        } header: { Text("夜间") } footer: { Text("变暗时点一下屏幕会亮 30 秒。iPad 本身的亮度也建议调低一点。") }
    }

    // MARK: 读写

    private func hm(_ s: String) -> Date {
        let p = s.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: p.first ?? 0, minute: p.count > 1 ? p[1] : 0, second: 0, of: Date()) ?? Date()
    }

    private func hmStr(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    private func load() async {
        do {
            let i = try await api.get("board.get", as: BoardInfo.self)
            let c = i.cfg
            theme = c.theme
            c1 = Color(hex: c.custom.bg1); c2 = Color(hex: c.custom.bg2); ca = Color(hex: c.custom.accent)
            glow = c.glow ?? true; seconds = c.seconds ?? true
            city = c.city ?? ""; lat = c.lat; lon = c.lon
            message = c.message ?? ""
            savedMessage = message
            countdowns = c.countdowns
            says = c.says
            tms = (c.timers + [0, 0, 0]).prefix(3).map { $0 }
            tnames = (c.timerNames + ["", "", ""]).prefix(3).map { $0 }
            tvids = (c.timerVids + [0, 0, 0]).prefix(3).map { $0 }
            tstop = c.timerStopVid
            nba = c.nbaTeams
            timerSpeak = c.timerSpeak ?? true
            ipadTts = c.ipadTts ?? false
            ipadShow = c.ipadShow ?? true
            loadedTts = ipadTts; loadedShow = ipadShow
            showVid = c.ipadShowVid; ttsVid = c.ipadTtsVid
            alarmMin = c.alarmMin
            switches = Set(c.switches)
            dmode = c.mode
            segs = c.modeSched.map { ModeSegEdit(from: hm($0.from), to: hm($0.to), mode: $0.mode) }
            nightOn = c.night.on; nightFrom = hm(c.night.from); nightTo = hm(c.night.to); nightLevel = c.night.level
            info = i
            error = nil
            lastSaved = snapshot
            ready = true
        } catch {
            self.error = error.localizedDescription + "\n路由器端要 4.6 以上（连一次家里 Wi-Fi 会自动更新）。"
        }
    }

    private func save(extra: [String: Any] = [:], quiet: Bool = false) async {
        let snap = snapshot
        saving = true
        defer { saving = false }
        var d: [String: Any] = [
            "theme": theme,
            "custom": ["bg1": c1.hexString, "bg2": c2.hexString, "accent": ca.hexString],
            "glow": glow, "seconds": seconds,
            "city": city, "lat": lat, "lon": lon,
            "countdowns": countdowns.map { ["name": $0.name, "date": $0.date, "yearly": $0.yearly ?? false] },
            "timer_speak": timerSpeak,
            "ipad_show_vid": showVid,
            "ipad_tts_vid": ttsVid,
            "alarm_min": alarmMin,
            "timers": tms.filter { $0 > 0 },
            "timer_names": zip(tms, tnames).filter { $0.0 > 0 }.map { $0.1.trimmingCharacters(in: .whitespaces) },
            "timer_vids": zip(tms, tvids).filter { $0.0 > 0 }.map { $0.1 },
            "timer_stop_vid": tstop,
            "nba_teams": nba,
            "switches": Array(switches),
            "mode": dmode,
            "mode_sched": segs.map { ["from": hmStr($0.from), "to": hmStr($0.to), "mode": $0.mode] },
            "night": ["on": nightOn, "from": hmStr(nightFrom), "to": hmStr(nightTo), "level": nightLevel],
        ]
        if message != savedMessage { d["message"] = message }
        // 只有在 App 里真拨了才发；绑了虚拟开关时路由器会去拨虚拟开关，免得改别的设置时把苹果家庭里拨的状态盖掉
        if ipadTts != loadedTts { d["ipad_tts_set"] = ipadTts }
        if ipadShow != loadedShow { d["ipad_show_set"] = ipadShow }
        for (k, v) in extra { d[k] = v }
        do {
            let r = try await api.get("board.save", d, as: BoardSaveResp.self)
            lastSaved = snap
            loadedTts = ipadTts; loadedShow = ipadShow
            savedMessage = (d["message"] as? String) ?? savedMessage
            if !quiet || !extra.isEmpty {
                toast = r.msg
                await load()
            }
        } catch {
            toast = error.localizedDescription
        }
    }
}


// MARK: - 倒计时时长（小时 + 分钟）

private struct DurationRow: View {
    let index: Int
    @Binding var name: String
    @Binding var minutes: Int
    @Binding var vid: Int
    let virtual: [BoardInfo.V]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("按钮 \(index)").foregroundStyle(minutes == 0 ? .secondary : .primary)
                TextField("标题（可不填），如 测血糖", text: $name)
                    .multilineTextAlignment(.trailing)
                    .onChange(of: name) { _, v in if v.count > 8 { name = String(v.prefix(8)) } }
            }
            HStack {
                Spacer()
                Picker("", selection: Binding(get: { minutes / 60 }, set: { minutes = $0 * 60 + minutes % 60 })) {
                    ForEach(0..<13, id: \.self) { Text("\($0) 小时").tag($0) }
                }
                .labelsHidden().pickerStyle(.menu)
                Picker("", selection: Binding(get: { minutes % 60 }, set: { minutes = minutes / 60 * 60 + $0 })) {
                    ForEach(0..<60, id: \.self) { Text("\($0) 分钟").tag($0) }
                }
                .labelsHidden().pickerStyle(.menu)
            }
            if minutes > 0 {
                Picker("虚拟设备触发", selection: $vid) {
                    Text("不用").tag(0)
                    ForEach(virtual, id: \.id) { Text($0.name).tag($0.id) }
                    if vid != 0, !virtual.contains(where: { $0.id == vid }) { Text("已删除的设备").tag(vid) }
                }
                .font(.subheadline)
            }
        }
        .padding(.vertical, 2)
    }
}

// MARK: - NBA 球队

enum NBATeam {
    static let east: [(String, String)] = [
        ("BOS", "凯尔特人"), ("NYK", "尼克斯"), ("PHI", "76人"), ("BKN", "篮网"), ("TOR", "猛龙"),
        ("CLE", "骑士"), ("MIL", "雄鹿"), ("IND", "步行者"), ("CHI", "公牛"), ("DET", "活塞"),
        ("MIA", "热火"), ("ORL", "魔术"), ("ATL", "老鹰"), ("CHA", "黄蜂"), ("WAS", "奇才"),
    ]
    static let west: [(String, String)] = [
        ("LAL", "湖人"), ("GSW", "勇士"), ("LAC", "快船"), ("PHX", "太阳"), ("SAC", "国王"),
        ("DEN", "掘金"), ("OKC", "雷霆"), ("MIN", "森林狼"), ("POR", "开拓者"), ("UTA", "爵士"),
        ("DAL", "独行侠"), ("HOU", "火箭"), ("MEM", "灰熊"), ("SAS", "马刺"), ("NOP", "鹈鹕"),
    ]
    static let cn: [String: String] = Dictionary(uniqueKeysWithValues: east + west)
}

private struct NBATeamPicker: View {
    @Binding var sel: [String]
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                group("西部", NBATeam.west)
                group("东部", NBATeam.east)
            }
            .navigationTitle("喜欢的球队（\(sel.count)/6）")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("好了") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    private func group(_ t: String, _ teams: [(String, String)]) -> some View {
        Section(t) {
            ForEach(teams, id: \.0) { code, name in
                Button {
                    if let i = sel.firstIndex(of: code) { sel.remove(at: i) }
                    else if sel.count < 6 { sel.append(code) }
                } label: {
                    HStack {
                        Text(name).foregroundStyle(.primary)
                        Text(code).font(.caption).foregroundStyle(.secondary)
                        Spacer()
                        if sel.contains(code) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                    }
                }
            }
        }
    }
}


/// 显示模式时间段（编辑用）
struct ModeSegEdit: Identifiable, Hashable {
    let id = UUID()
    var from: Date
    var to: Date
    var mode: String
}
