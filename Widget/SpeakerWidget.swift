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
        _ = try? await RouterOneShot.call("speaker.cmd", ["cmd": cmd], settings: s, timeout: 10)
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
            case false?: accent = e.status?.sensor == true && e.status?.switch == false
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

private struct SpeakerHeader: View {
    let e: SpeakerEntry
    let skin: SpeakerSkin
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: speakerIcon(e.status))
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(skin.key)
            Text("小爱音箱").font(.system(size: 13, weight: .bold))
            Spacer(minLength: 2)
            if e.stale { Image(systemName: "exclamationmark.icloud.fill").font(.system(size: 10)).opacity(0.7) }
            Text(e.date, style: .time)
                .font(.system(size: 11, weight: .medium, design: .rounded))
                .monospacedDigit()
                .opacity(skin.dim)
        }
    }
}

/// 一个按钮：图标 + 文字，亮着 = 开
private struct SpeakerButton: View {
    let title: String
    let symbol: String
    let on: Bool?
    let cmd: String
    let skin: SpeakerSkin
    var body: some View {
        Button(intent: SpeakerCmdIntent(cmd: cmd)) {
            HStack(spacing: 5) {
                Image(systemName: symbol).font(.system(size: 12, weight: .bold))
                Text(title).font(.system(size: 12, weight: .bold)).lineLimit(1).minimumScaleFactor(0.8)
            }
            .foregroundStyle(on == true ? (skin.isDark ? Color.black.opacity(0.8) : .white) : skin.fg.opacity(0.85))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
            .background(Capsule().fill(on == true ? AnyShapeStyle(skin.key) : AnyShapeStyle(skin.chip)))
        }
        .buttonStyle(.plain)
    }
}

private func headline(_ e: SpeakerEntry) -> String {
    if let st = e.status { return st.summary }
    return e.note ?? "读取中"
}

struct SpeakerWidgetView: View {
    let e: SpeakerEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let skin = SpeakerSkin(e, scheme: scheme)
        let st = e.status
        switch family {
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Label("小爱音箱", systemImage: speakerIcon(st)).font(.system(size: 12, weight: .bold))
                Text(headline(e)).font(.system(size: 14, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.7)
                if let st, st.sensor != nil {
                    Text(st.sensor == true ? "传感器模式" : "全部都念").font(.system(size: 11)).opacity(0.7)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .containerBackground(for: .widget) { Color.clear }
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: speakerIcon(st)).font(.system(size: 20, weight: .semibold))
            }
            .containerBackground(for: .widget) { Color.clear }
        case .systemMedium:
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 0) {
                    SpeakerHeader(e: e, skin: skin)
                    Spacer(minLength: 4)
                    Image(systemName: speakerIcon(st))
                        .font(.system(size: 34, weight: .bold))
                        .foregroundStyle(LinearGradient(colors: [skin.key, skin.key.opacity(0.55)], startPoint: .top, endPoint: .bottom))
                    Spacer(minLength: 4)
                    Text(headline(e))
                        .font(.system(size: 20, weight: .heavy, design: .rounded))
                        .lineLimit(1).minimumScaleFactor(0.6)
                    if let p = st?.presence {
                        Text(p ? "厨房有人" : "厨房没人").font(.system(size: 11, weight: .semibold)).opacity(skin.dim)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                VStack(spacing: 8) {
                    if let st, st.loaded {
                        SpeakerButton(title: st.switch == true ? "开着" : "关着",
                                      symbol: st.switch == true ? "speaker.wave.2.fill" : "speaker.slash.fill",
                                      on: st.switch, cmd: st.switch == true ? "off" : "on", skin: skin)
                        SpeakerButton(title: st.sensor == true ? "有人才念" : "全部都念",
                                      symbol: st.sensor == true ? "sensor.fill" : "sensor",
                                      on: st.sensor, cmd: st.sensor == true ? "sensor_off" : "sensor_on", skin: skin)
                    }
                    Button(intent: RefreshSpeakerIntent()) {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.clockwise").font(.system(size: 11, weight: .bold))
                            Text("刷新").font(.system(size: 11, weight: .bold))
                        }
                        .opacity(skin.dim + 0.1)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.plain)
                }
                .frame(width: 118)
            }
            .foregroundStyle(skin.fg)
            .padding(14)
            .background(skin.background)
            .containerBackground(for: .widget) { skin.background }
        default:
            VStack(alignment: .leading, spacing: 0) {
                Button(intent: RefreshSpeakerIntent()) {
                    VStack(alignment: .leading, spacing: 4) {
                        SpeakerHeader(e: e, skin: skin)
                        Spacer(minLength: 2)
                        Text(headline(e))
                            .font(.system(size: 19, weight: .heavy, design: .rounded))
                            .lineLimit(2).minimumScaleFactor(0.6)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if let st, st.loaded {
                    HStack(spacing: 6) {
                        SpeakerButton(title: st.switch == true ? "开" : "关",
                                      symbol: st.switch == true ? "speaker.wave.2.fill" : "speaker.slash.fill",
                                      on: st.switch, cmd: st.switch == true ? "off" : "on", skin: skin)
                        SpeakerButton(title: "传感",
                                      symbol: st.sensor == true ? "sensor.fill" : "sensor",
                                      on: st.sensor, cmd: st.sensor == true ? "sensor_off" : "sensor_on", skin: skin)
                    }
                    .padding(.top, 8)
                }
            }
            .foregroundStyle(skin.fg)
            .padding(14)
            .background(skin.background)
            .containerBackground(for: .widget) { skin.background }
        }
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
