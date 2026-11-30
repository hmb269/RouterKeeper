import AppIntents
import SwiftUI
import WidgetKit

// MARK: - 音箱小组件：看状态，点按钮开关 / 切传感器模式（颜色、底色跟电饭锅小组件用同一套设置）

struct RefreshSpeakerIntent: AppIntent {
    static var title: LocalizedStringResource = "刷新音箱"
    static var isDiscoverable = false
    func perform() async throws -> some IntentResult { .result() }
}

/// 小组件上的按钮：直接发指令给路由器，发完系统会马上刷新小组件
struct SpeakerCmdIntent: AppIntent {
    static var title: LocalizedStringResource = "音箱开关"
    static var isDiscoverable = false

    @Parameter(title: "指令") var cmd: String

    init() {}
    init(cmd: String) { self.cmd = cmd }

    func perform() async throws -> some IntentResult {
        guard let s = SharedConn.load(), !s.host.isEmpty, !s.token.isEmpty else { return .result() }
        if cmd.hasPrefix("master_") {
            _ = try? await RouterOneShot.call("speaker.master", ["on": cmd == "master_on"], settings: s, timeout: 10)
        } else {
            _ = try? await RouterOneShot.call("speaker.cmd", ["cmd": cmd], settings: s, timeout: 10)
        }
        return .result()
    }
}

struct SpeakerEntry: TimelineEntry {
    let date: Date
    let status: SpeakerStatus?
    let stale: Bool
    let note: String?
    var prefs = WidgetPrefs()

    static let placeholder = SpeakerEntry(
        date: Date(),
        status: SpeakerStatus(loaded: true, ok: true, msg: "", switch: true, sensor: true, presence: true),
        stale: false, note: nil)
}

struct SpeakerProvider: TimelineProvider {
    private let cacheKey = "speakerWidgetCache"

    func placeholder(in context: Context) -> SpeakerEntry { .placeholder }

    func getSnapshot(in context: Context, completion: @escaping (SpeakerEntry) -> Void) {
        if context.isPreview { completion(.placeholder); return }
        Task { completion(await fetchWithDeadline(12)) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SpeakerEntry>) -> Void) {
        Task {
            let e = await fetchWithDeadline(14)
            let mins = Double(e.stale || e.note != nil ? min(e.prefs.idleMin, 10) : e.prefs.idleMin)
            completion(Timeline(entries: [e], policy: .after(Date().addingTimeInterval(mins * 60))))
        }
    }

    private func fetchWithDeadline(_ secs: Double) async -> SpeakerEntry {
        await withCheckedContinuation { (cont: CheckedContinuation<SpeakerEntry, Never>) in
            let once = Once(cont)
            Task { once.resume(await fetch()) }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(secs * 1_000_000_000))
                once.resume(cached(note: "连路由器超时"))
            }
        }
    }

    private final class Once: @unchecked Sendable {
        private var cont: CheckedContinuation<SpeakerEntry, Never>?
        private let lock = NSLock()
        init(_ c: CheckedContinuation<SpeakerEntry, Never>) { cont = c }
        func resume(_ e: SpeakerEntry) {
            lock.lock(); let c = cont; cont = nil; lock.unlock()
            c?.resume(returning: e)
        }
    }

    private func cached(note: String) -> SpeakerEntry {
        if let d = UserDefaults.standard.data(forKey: cacheKey),
           let c = try? JSONDecoder().decode(Cached.self, from: d) {
            return SpeakerEntry(date: c.at, status: c.status, stale: true, note: nil, prefs: WidgetPrefs.load())
        }
        return SpeakerEntry(date: Date(), status: nil, stale: false, note: note, prefs: WidgetPrefs.load())
    }

    private func fetch() async -> SpeakerEntry {
        let prefs = WidgetPrefs.load()
        guard let s = SharedConn.load(), !s.host.isEmpty, !s.token.isEmpty else {
            return SpeakerEntry(date: Date(), status: nil, stale: false,
                                note: "打开路由管家 → 电饭锅设置 → 开启小组件", prefs: prefs)
        }
        do {
            let st = try await RouterOneShot.get("speaker.status", as: SpeakerStatus.self, settings: s, timeout: 9)
            if let d = try? JSONEncoder().encode(Cached(status: st, at: Date())) {
                UserDefaults.standard.set(d, forKey: cacheKey)
            }
            return SpeakerEntry(date: Date(), status: st, stale: false, note: nil, prefs: prefs)
        } catch {
            let m = error.localizedDescription
            if m.contains("不认识的操作") {
                return SpeakerEntry(date: Date(), status: nil, stale: false, note: "路由器端要更新，打开 App 一次", prefs: prefs)
            }
            return cached(note: "连不上：" + String(m.prefix(16)))
        }
    }

    private struct Cached: Codable {
        let status: SpeakerStatus
        let at: Date
    }
}

// MARK: - 外观

private struct SpeakerSkin {
    let accent: WidgetAccent
    let bg: WidgetBG
    let isDark: Bool

    init(_ e: SpeakerEntry, scheme: ColorScheme) {
        bg = WidgetBG.find(e.prefs.style)
        isDark = bg.kind == .system ? scheme == .dark : bg.dark
        if e.prefs.accent != "auto", let a = WidgetAccent.all.first(where: { $0.id == e.prefs.accent }) {
            accent = a
        } else {
            // 跟随状态：会念 = 绿，暂时不念 = 琥珀，关了 / 连不上 = 灰
            switch e.status?.willSpeak {
            case true?: accent = WidgetAccent(id: "x", name: "", r: 0.30, g: 0.84, b: 0.58)
            case false?: accent = e.status?.master != false && e.status?.sensor == true && e.status?.switch == false
                ? WidgetAccent(id: "x", name: "", r: 1.00, g: 0.66, b: 0.30)
                : WidgetAccent(id: "x", name: "", r: 0.62, g: 0.63, b: 0.66)
            default: accent = WidgetAccent(id: "x", name: "", r: 0.50, g: 0.70, b: 1.00)
            }
        }
    }

    var fg: Color { isDark ? .white : Color(white: 0.1) }
    var key: Color { bg.kind == .vivid ? .white : (isDark ? accent.color : accent.onLight) }
    var dim: Double { isDark ? 0.55 : 0.5 }
    var chip: Color { fg.opacity(isDark ? 0.10 : 0.07) }

    @ViewBuilder var background: some View {
        switch bg.kind {
        case .system:
            Color(UIColor { t in
                t.userInterfaceStyle == .dark ? UIColor(red: 28 / 255, green: 28 / 255, blue: 28 / 255, alpha: 1) : .white
            })
        case .flat:
            LinearGradient(colors: [WidgetBG.hex(bg.top), WidgetBG.hex(bg.bottom)], startPoint: .topLeading, endPoint: .bottomTrailing)
        case .glow:
            ZStack {
                LinearGradient(colors: [WidgetBG.hex(bg.top), WidgetBG.hex(bg.bottom)], startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [accent.color.opacity(0.42), .clear], center: .topLeading, startRadius: 0, endRadius: 190)
            }
        case .vivid:
            ZStack {
                LinearGradient(colors: [accent.color, accent.deep], startPoint: .topLeading, endPoint: .bottomTrailing)
                RadialGradient(colors: [.white.opacity(0.28), .clear], center: .topLeading, startRadius: 0, endRadius: 170)
            }
        }
    }
}

private func speakerIcon(_ st: SpeakerStatus?) -> String {
    guard let st, st.loaded else { return "speaker.slash.fill" }
    switch st.willSpeak {
    case true?: return "speaker.wave.2.fill"
    case false?: return "speaker.slash.fill"
    default: return "speaker.fill"
    }
}

private func headline(_ e: SpeakerEntry) -> String {
    guard let st = e.status else { return e.note == nil ? "读取中" : "连不上" }
    if !st.loaded { return "没加载" }
    if st.master == false { return "已关闭" }
    switch st.willSpeak {
    case true?: return "会念"
    case false?: return st.sensor == true ? "暂时不念" : "不念"
    default: return st.sensor == true ? "有人才念" : "开着"
    }
}

/// 第二行小字：模式和有没有人
private func subline(_ e: SpeakerEntry) -> String {
    guard let st = e.status else { return e.note ?? "" }
    if !st.loaded { return st.msg }
    if st.master == false { return "总开关关着，有人也不念" }
    var p: [String] = []
    p.append(st.sensor == true ? "传感器模式" : st.sensor == false ? "全部都念" : "")
    if st.sensor == true, let x = st.presence { p.append(x ? "厨房有人" : "厨房没人") }
    if st.sensor == true, st.presence == nil, let w = st.switch { p.append(w ? "有人，开着" : "没人，关着") }
    return p.filter { !$0.isEmpty }.joined(separator: " · ")
}

/// 小号用：拆成两行（模式 / 现在的情况），窄的地方排得整齐
private func sublines(_ e: SpeakerEntry) -> (String, String) {
    guard let st = e.status else { return (e.note ?? "", "") }
    if !st.loaded { return ("播报模块", "没加载") }
    if st.master == false { return ("总开关关着", "有人也不念") }
    if st.sensor == false { return ("全部都念", "不管有没有人") }
    if st.sensor == true {
        if let x = st.presence { return ("传感器模式", x ? "厨房有人" : "厨房没人") }
        if let w = st.switch { return ("传感器模式", w ? "有人，开着" : "没人，关着") }
        return ("传感器模式", "有人才念")
    }
    return (st.msg, "")
}

private func screenWord(_ e: SpeakerEntry) -> String {
    guard let st = e.status, st.loaded else { return e.status == nil ? "--" : "离线" }
    if st.master == false { return "已关闭" }
    switch st.willSpeak {
    case true?: return "播报中"
    case false?: return "静音"
    default: return "待命"
    }
}

private func art(_ e: SpeakerEntry, _ skin: SpeakerSkin, size: CGFloat) -> SpeakerArt {
    SpeakerArt(accent: skin.accent.color, on: e.status?.willSpeak, screen: screenWord(e),
               time: e.status == nil ? nil : e.date, size: size, dark: skin.isDark)
}

/// 圆形按钮：亮 = 开
private struct RoundButton<I: AppIntent>: View {
    let intent: I
    let symbol: String
    let on: Bool
    let skin: SpeakerSkin
    var size: CGFloat = 38
    var body: some View {
        Button(intent: intent) {
            Image(systemName: symbol)
                .font(.system(size: size * 0.4, weight: .bold))
                .foregroundStyle(on ? (skin.isDark || skin.bg.kind == .vivid ? Color.black.opacity(0.78) : .white) : skin.fg.opacity(0.85))
                .frame(width: size, height: size)
                .background(
                    Circle().fill(on ? AnyShapeStyle(LinearGradient(colors: [skin.key, skin.key.opacity(0.75)], startPoint: .top, endPoint: .bottom))
                                     : AnyShapeStyle(skin.chip))
                )
                .overlay(Circle().strokeBorder(skin.fg.opacity(on ? 0 : 0.12), lineWidth: 0.8))
        }
        .buttonStyle(.plain)
    }
}

/// 胶囊按钮（中号右下）
private struct PillButton<I: AppIntent>: View {
    let intent: I
    let symbol: String
    let title: String
    let on: Bool
    let skin: SpeakerSkin
    var body: some View {
        Button(intent: intent) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 11, weight: .bold))
                Text(title).font(.system(size: 11.5, weight: .bold)).lineLimit(1).minimumScaleFactor(0.75)
            }
            .foregroundStyle(on ? (skin.isDark || skin.bg.kind == .vivid ? Color.black.opacity(0.78) : .white) : skin.fg.opacity(0.88))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .background(Capsule().fill(on ? AnyShapeStyle(LinearGradient(colors: [skin.key, skin.key.opacity(0.78)], startPoint: .top, endPoint: .bottom))
                                          : AnyShapeStyle(skin.chip)))
            .overlay(Capsule().strokeBorder(skin.fg.opacity(on ? 0 : 0.12), lineWidth: 0.8))
        }
        .buttonStyle(.plain)
    }
}

private func gradientTitle(_ t: String, _ skin: SpeakerSkin, size: CGFloat) -> some View {
    Text(t)
        .font(.system(size: size, weight: .heavy, design: .rounded))
        .foregroundStyle(LinearGradient(colors: [skin.fg, skin.fg.opacity(0.6)], startPoint: .top, endPoint: .bottom))
        .lineLimit(1)
        .minimumScaleFactor(0.6)
}

struct SpeakerWidgetView: View {
    let e: SpeakerEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let skin = SpeakerSkin(e, scheme: scheme)
        switch family {
        case .accessoryRectangular:
            Button(intent: RefreshSpeakerIntent()) {
                VStack(alignment: .leading, spacing: 1) {
                    Label("小爱音箱", systemImage: speakerIcon(e.status)).font(.system(size: 12, weight: .bold))
                    Text(headline(e)).font(.system(size: 15, weight: .bold)).lineLimit(1)
                    Text(subline(e)).font(.system(size: 11)).opacity(0.7).lineLimit(1)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .containerBackground(for: .widget) { Color.clear }
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: speakerIcon(e.status)).font(.system(size: 20, weight: .semibold))
            }
            .containerBackground(for: .widget) { Color.clear }
        case .systemMedium:
            medium(skin)
        default:
            small(skin)
        }
    }

    /// 点空白处刷新：最底下铺一层刷新按钮，上面的字和图不接点击，只有几个按钮自己接
    private func tapLayer() -> some View {
        Button(intent: RefreshSpeakerIntent()) {
            Color.clear.contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// power = 总开关（老路由器没有总开关时当它开着）
    private func controls(_ skin: SpeakerSkin) -> (power: Bool, sensor: Bool, ready: Bool) {
        let st = e.status
        return (st?.master != false, st?.sensor == true, st?.loaded == true)
    }

    private func small(_ skin: SpeakerSkin) -> some View {
        let c = controls(skin)
        return ZStack {
            tapLayer()
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 8) {
                    VStack(spacing: 3) {
                        art(e, skin, size: 78)
                        Text("小爱音箱").font(.system(size: 9.5, weight: .bold)).opacity(skin.dim + 0.1)
                    }
                    .frame(width: 78)
                    VStack(alignment: .leading, spacing: 4) {
                        gradientTitle(headline(e), skin, size: 19)
                        let sl = sublines(e)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(sl.0).font(.system(size: 10.5, weight: .bold)).foregroundStyle(skin.key)
                            if !sl.1.isEmpty {
                                Text(sl.1).font(.system(size: 10.5, weight: .semibold)).foregroundStyle(skin.key.opacity(0.8))
                            }
                        }
                        .lineLimit(1).minimumScaleFactor(0.75)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: .infinity)
                .allowsHitTesting(false)
                HStack(spacing: 0) {
                    RoundButton(intent: SpeakerCmdIntent(cmd: c.power ? "master_off" : "master_on"),
                                symbol: "power", on: c.power, skin: skin, size: 34)
                    Spacer(minLength: 0)
                    RoundButton(intent: SpeakerCmdIntent(cmd: c.sensor ? "sensor_off" : "sensor_on"),
                                symbol: c.sensor ? "sensor.fill" : "sensor", on: c.sensor, skin: skin, size: 34)
                    Spacer(minLength: 0)
                    RoundButton(intent: OpenTalkIntent(), symbol: "mic.fill", on: false, skin: skin, size: 34)
                }
                .padding(.top, 6)
                .opacity(c.ready ? 1 : 0.4)
                .disabled(!c.ready)
            }
            .padding(13)
        }
        .foregroundStyle(skin.fg)
        .background(skin.background)
        .containerBackground(for: .widget) { skin.background }
    }

    private func medium(_ skin: SpeakerSkin) -> some View {
        let c = controls(skin)
        return ZStack {
            tapLayer()
            HStack(spacing: 12) {
                VStack(spacing: 4) {
                    ZStack {
                        RadialGradient(colors: [skin.accent.color.opacity(skin.isDark ? 0.28 : 0.18), .clear],
                                       center: .center, startRadius: 0, endRadius: 70)
                        art(e, skin, size: 112)
                    }
                    .frame(height: 104)
                    Text("小爱音箱").font(.system(size: 12, weight: .bold)).opacity(skin.dim + 0.15)
                }
                .frame(width: 124)
                .allowsHitTesting(false)
                VStack(alignment: .leading, spacing: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        if e.stale {
                            Label("上次的状态", systemImage: "exclamationmark.icloud.fill")
                                .font(.system(size: 10, weight: .semibold)).opacity(skin.dim)
                        }
                        Spacer(minLength: 2)
                        gradientTitle(headline(e), skin, size: 32)
                        Text(subline(e)).font(.system(size: 11.5, weight: .semibold))
                            .foregroundStyle(skin.key)
                            .lineLimit(1).minimumScaleFactor(0.8)
                            .padding(.top, 1)
                        Spacer(minLength: 6)
                    }
                    .allowsHitTesting(false)
                    HStack(spacing: 6) {
                        PillButton(intent: SpeakerCmdIntent(cmd: c.power ? "master_off" : "master_on"), symbol: "power",
                                   title: c.power ? "已开启" : "已关闭", on: c.power, skin: skin)
                        PillButton(intent: SpeakerCmdIntent(cmd: c.sensor ? "sensor_off" : "sensor_on"),
                                   symbol: c.sensor ? "sensor.fill" : "sensor",
                                   title: c.sensor ? "有人念" : "都念", on: c.sensor, skin: skin)
                        // 中号用链接直接打开 App 的喊话界面（最稳）
                        Link(destination: URL(string: "routerkeeper://talk")!) {
                            HStack(spacing: 4) {
                                Image(systemName: "mic.fill").font(.system(size: 11, weight: .bold))
                                Text("喊话").font(.system(size: 11.5, weight: .bold)).lineLimit(1)
                            }
                            .foregroundStyle(skin.fg.opacity(0.88))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(Capsule().fill(skin.chip))
                            .overlay(Capsule().strokeBorder(skin.key.opacity(0.6), lineWidth: 1))
                        }
                    }
                    .opacity(c.ready ? 1 : 0.4)
                    .disabled(!c.ready)
                }
            }
            .padding(.vertical, 14)
            .padding(.leading, 8)
            .padding(.trailing, 14)
        }
        .foregroundStyle(skin.fg)
        .background(skin.background)
        .containerBackground(for: .widget) { skin.background }
    }
}

struct SpeakerWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SpeakerWidget", provider: SpeakerProvider()) { e in SpeakerWidgetView(e: e) }
            .configurationDisplayName("小爱音箱")
            .description("会不会念、传感器模式，点按钮直接开关。")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular])
            .contentMarginsDisabled()
    }
}
