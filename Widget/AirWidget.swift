import AppIntents
import SwiftUI
import WidgetKit

// MARK: - 空气小组件：小号（CO₂ 大数字 / 四项列表）、中号（圆环 + 四项）、大号（24 小时 CO₂ 曲线）
// 数据：路由器 air.status（路由器每 20 秒取一次大金空气传感器，存 24 小时历史）。颜色、底色跟电饭锅小组件同一套设置。

struct RefreshAirIntent: AppIntent {
    static var title: LocalizedStringResource = "刷新空气"
    static var isDiscoverable = false
    func perform() async throws -> some IntentResult { .result() }
}

struct AirEntry: TimelineEntry {
    let date: Date
    let status: AirStatus?
    let stale: Bool
    let note: String?
    var prefs = WidgetPrefs()

    var now: AirNow? { status?.now }
    var online: Bool { now?.online == true }

    static let placeholder: AirEntry = {
        let t = Date().timeIntervalSince1970
        var hist: [[Double?]] = []
        for i in 0..<96 {
            let h = Double(i) / 4
            let co2 = h < 8 ? 650.0 : (h < 20 ? 650 + (h - 8) * 45 : 1190 - (h - 20) * 110)
            hist.append([t - Double(95 - i) * 900, co2, 9, 16, 72, 0])
        }
        return AirEntry(date: Date(),
                        status: AirStatus(host: "", now: AirNow(online: true, co2: 758, pm25: 9, temp: 15.9, hum: 74, tvoc: 0, at: t),
                                          rules: [], hist: hist, virtual: nil),
                        stale: false, note: nil)
    }()
}

struct AirProvider: TimelineProvider {
    private let cacheKey = "airWidgetCache"

    func placeholder(in context: Context) -> AirEntry { .placeholder }

    func getSnapshot(in context: Context, completion: @escaping (AirEntry) -> Void) {
        if context.isPreview { completion(.placeholder); return }
        Task { completion(await fetchWithDeadline(12)) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<AirEntry>) -> Void) {
        Task {
            let e = await fetchWithDeadline(14)
            // 空气变化慢：正常 15 分钟刷一次（系统也会限制次数）；连不上时 10 分钟后再试
            let mins: Double = e.stale || e.note != nil ? 10 : 15
            completion(Timeline(entries: [e], policy: .after(Date().addingTimeInterval(mins * 60))))
        }
    }

    private func fetchWithDeadline(_ secs: Double) async -> AirEntry {
        await withCheckedContinuation { (cont: CheckedContinuation<AirEntry, Never>) in
            let once = Once(cont)
            Task { once.resume(await fetch()) }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(secs * 1_000_000_000))
                once.resume(cached(note: "连路由器超时"))
            }
        }
    }

    private final class Once: @unchecked Sendable {
        private var cont: CheckedContinuation<AirEntry, Never>?
        private let lock = NSLock()
        init(_ c: CheckedContinuation<AirEntry, Never>) { cont = c }
        func resume(_ e: AirEntry) {
            lock.lock(); let c = cont; cont = nil; lock.unlock()
            c?.resume(returning: e)
        }
    }

    private func cached(note: String) -> AirEntry {
        if let d = UserDefaults.standard.data(forKey: cacheKey),
           let c = try? JSONDecoder().decode(Cached.self, from: d) {
            return AirEntry(date: c.at, status: c.status, stale: true, note: nil, prefs: WidgetPrefs.load())
        }
        return AirEntry(date: Date(), status: nil, stale: false, note: note, prefs: WidgetPrefs.load())
    }

    private func fetch() async -> AirEntry {
        let prefs = WidgetPrefs.load()
        guard let s = SharedConn.load(), !s.host.isEmpty, !s.token.isEmpty else {
            return AirEntry(date: Date(), status: nil, stale: false,
                            note: "打开路由管家 → 电饭锅设置 → 开启小组件", prefs: prefs)
        }
        do {
            let st = try await RouterOneShot.get("air.status", ["hist": 96], as: AirStatus.self, settings: s, timeout: 10)
            if let d = try? JSONEncoder().encode(Cached(status: st, at: Date())) {
                UserDefaults.standard.set(d, forKey: cacheKey)
            }
            return AirEntry(date: Date(), status: st, stale: false, note: nil, prefs: prefs)
        } catch {
            let m = error.localizedDescription
            if m.contains("不认识的操作") {
                return AirEntry(date: Date(), status: nil, stale: false, note: "路由器端要更新，打开 App 一次", prefs: prefs)
            }
            return cached(note: "连不上：" + String(m.prefix(16)))
        }
    }

    private struct Cached: Codable {
        let status: AirStatus
        let at: Date
    }
}

// MARK: - 外观

private struct AirSkin {
    let accent: Color
    let bg: WidgetBG
    let isDark: Bool
    let accentBase: Color

    init(_ e: AirEntry, scheme: ColorScheme) {
        bg = WidgetBG.find(e.prefs.style)
        isDark = bg.kind == .system ? scheme == .dark : bg.dark
        let tone = AirOverall.of(e.now).1
        if e.prefs.accent != "auto", let a = WidgetAccent.all.first(where: { $0.id == e.prefs.accent }) {
            accentBase = a.color
            accent = isDark ? a.color : a.onLight
        } else {
            let c = e.online ? (tone == .normal ? AirTone.good.color : tone.color) : Color(white: 0.6)
            accentBase = c
            accent = isDark ? c : (e.online ? (tone == .normal ? AirTone.good.onLight : tone.onLight) : Color(white: 0.45))
        }
    }

    var fg: Color { isDark ? .white : Color(white: 0.1) }
    var dim: Double { isDark ? 0.55 : 0.5 }
    var chip: Color { fg.opacity(isDark ? 0.08 : 0.06) }

    func tone(_ t: AirTone) -> Color {
        if bg.kind == .vivid { return .white }
        return isDark ? t.color : t.onLight
    }

    /// 数字本身的颜色：优/良/舒适保持白色，偏高、潮湿、偏冷、差这些跟标签一个颜色
    func num(_ t: AirTone) -> Color {
        t == .good || t == .normal ? fg : tone(t)
    }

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
                RadialGradient(colors: [accentBase.opacity(0.38), .clear], center: .topLeading, startRadius: 0, endRadius: 190)
            }
        case .vivid:
            ZStack {
                LinearGradient(colors: [accentBase, accentBase.opacity(0.55)], startPoint: .topLeading, endPoint: .bottomTrailing)
                RadialGradient(colors: [.white.opacity(0.25), .clear], center: .topLeading, startRadius: 0, endRadius: 170)
            }
        }
    }
}

extension View {
    /// 和其它小组件一样：内容自己先画一层底色，再交给系统当容器底色。
    /// 只设 containerBackground 的话，iOS 会把深色底提亮成灰色，跟上面几个小组件的纯黑对不上
    @ViewBuilder fileprivate func airBackground(_ skin: AirSkin, accessory: Bool) -> some View {
        if accessory {
            self.containerBackground(for: .widget) { Color.clear }
        } else {
            self.frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(skin.background)
                .containerBackground(for: .widget) { skin.background }
        }
    }
}

private func fmt(_ m: AirMetric, _ v: Double?) -> String { v.map { m.format($0) } ?? "--" }

private func timeText(_ d: Date?) -> String {
    guard let d else { return "" }
    let f = DateFormatter()
    f.dateFormat = "HH:mm"
    return f.string(from: d)
}

/// 整块点一下就刷新
private struct TapRefresh<C: View>: View {
    @ViewBuilder let content: () -> C
    var body: some View {
        Button(intent: RefreshAirIntent()) {
            content().frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// 没数据时的提示
private struct AirNotice: View {
    let e: AirEntry
    let skin: AirSkin
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("空气", systemImage: "aqi.medium").font(.system(size: 13, weight: .bold)).foregroundStyle(skin.accent)
            Spacer(minLength: 0)
            Text(e.status == nil ? (e.note ?? "读取中") : (e.status?.host.isEmpty == true ? "还没设置空气传感器" : "连不上空气传感器"))
                .font(.system(size: 15, weight: .semibold)).lineLimit(3).minimumScaleFactor(0.8)
            Text("点一下刷新").font(.system(size: 11)).opacity(skin.dim)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 颜色条：从绿到红，白色小竖线标出现在的位置
private struct ScaleBar: View {
    let metric: AirMetric
    let value: Double?
    let skin: AirSkin
    var body: some View {
        GeometryReader { g in
            let r = metric.scale
            let p = value.map { min(1, max(0, ($0 - r.lowerBound) / (r.upperBound - r.lowerBound))) } ?? 0
            ZStack(alignment: .leading) {
                Capsule().fill(LinearGradient(colors: [Color(red: 0.29, green: 0.87, blue: 0.5), Color(red: 0.98, green: 0.8, blue: 0.08),
                                                      Color(red: 0.98, green: 0.57, blue: 0.24), Color(red: 0.94, green: 0.27, blue: 0.27)],
                                             startPoint: .leading, endPoint: .trailing))
                    .frame(height: 6)
                if value != nil {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(Color.white)
                        .frame(width: 4, height: 14)
                        .shadow(color: .black.opacity(0.35), radius: 1.5)
                        .offset(x: max(0, min(g.size.width - 4, g.size.width * p - 2)))
                }
            }
            .frame(height: 14)
            .frame(maxHeight: .infinity)
        }
        .frame(height: 14)
    }
}

// MARK: - 主小组件（小 / 中 / 大）

struct AirWidgetView: View {
    let e: AirEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let skin = AirSkin(e, scheme: scheme)
        Group {
            switch family {
            case .accessoryRectangular:
                rect
            case .accessoryInline:
                Text("CO₂ \(fmt(.co2, e.now?.co2)) · PM2.5 \(fmt(.pm25, e.now?.pm25))")
            case .systemLarge:
                TapRefresh { e.online || e.stale ? AnyView(large(skin)) : AnyView(AirNotice(e: e, skin: skin)) }
                    .padding(16)
            case .systemMedium:
                TapRefresh { e.online || e.stale ? AnyView(medium(skin)) : AnyView(AirNotice(e: e, skin: skin)) }
                    .padding(.vertical, 14).padding(.horizontal, 16)
            default:
                TapRefresh { e.online || e.stale ? AnyView(small(skin)) : AnyView(AirNotice(e: e, skin: skin)) }
                    .padding(14)
            }
        }
        .foregroundStyle(skin.fg)
        .airBackground(skin, accessory: family == .accessoryRectangular || family == .accessoryInline)
    }

    private var rect: some View {
        let n = e.now
        return VStack(alignment: .leading, spacing: 1) {
            Label("空气 · " + AirOverall.of(n).0, systemImage: "aqi.medium").font(.system(size: 12, weight: .bold))
            Text("CO₂ \(fmt(.co2, n?.co2)) ppm").font(.system(size: 15, weight: .bold)).lineLimit(1)
            Text("PM2.5 \(fmt(.pm25, n?.pm25))  湿度 \(fmt(.hum, n?.hum))%").font(.system(size: 11)).opacity(0.75).lineLimit(1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    // 小号：CO₂ 大数字 + 颜色条
    private func small(_ skin: AirSkin) -> some View {
        let v = e.now?.co2
        let lv = AirMetric.co2.level(v)
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("CO₂").font(.system(size: 13, weight: .semibold)).opacity(skin.dim + 0.1)
                Spacer()
                if e.stale { Image(systemName: "exclamationmark.icloud.fill").font(.system(size: 11)).opacity(skin.dim) }
                Text(timeText(e.now?.updated ?? e.date)).font(.system(size: 12, weight: .medium)).opacity(skin.dim)
            }
            Spacer(minLength: 2)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(fmt(.co2, v)).font(.system(size: 46, weight: .bold, design: .rounded)).minimumScaleFactor(0.6).lineLimit(1)
                    .foregroundStyle(skin.num(lv.1))
                Text("ppm").font(.system(size: 13, weight: .semibold)).opacity(skin.dim)
            }
            HStack(spacing: 5) {
                Circle().fill(skin.tone(lv.1)).frame(width: 7, height: 7)
                Text(lv.1 == .good ? "空气清新" : lv.0).font(.system(size: 13, weight: .semibold)).foregroundStyle(skin.tone(lv.1))
            }
            .padding(.top, 2)
            Spacer(minLength: 6)
            ScaleBar(metric: .co2, value: v, skin: skin)
        }
    }

    // 中号：CO₂ 圆环 + 四项
    private func medium(_ skin: AirSkin) -> some View {
        let n = e.now
        let v = n?.co2
        let lv = AirMetric.co2.level(v)
        let r = AirMetric.co2.scale
        let p = v.map { min(1, max(0.02, ($0 - r.lowerBound) / (r.upperBound - r.lowerBound))) } ?? 0
        return HStack(spacing: 14) {
            ZStack {
                Circle().stroke(skin.fg.opacity(0.08), lineWidth: 11)
                Circle().trim(from: 0, to: p)
                    .stroke(LinearGradient(colors: [skin.tone(lv.1), skin.tone(lv.1).opacity(0.7)], startPoint: .top, endPoint: .bottom),
                            style: StrokeStyle(lineWidth: 11, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                VStack(spacing: 0) {
                    Text(fmt(.co2, v)).font(.system(size: 30, weight: .bold, design: .rounded)).minimumScaleFactor(0.6).lineLimit(1)
                        .foregroundStyle(skin.num(lv.1))
                    Text("CO₂ ppm").font(.system(size: 10, weight: .semibold)).opacity(skin.dim)
                    Text(lv.0).font(.system(size: 11, weight: .bold)).foregroundStyle(skin.tone(lv.1)).padding(.top, 1)
                }
                .padding(.horizontal, 12)
            }
            .frame(width: 118, height: 118)
            VStack(spacing: 7) {
                ForEach([AirMetric.pm25, .temp, .hum, .tvoc]) { m in
                    row(m, n?.value(m), skin)
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func row(_ m: AirMetric, _ v: Double?, _ skin: AirSkin) -> some View {
        let lv = m.level(v)
        return HStack(spacing: 7) {
            ZStack {
                Circle().fill(LinearGradient(colors: [m.colors.0, m.colors.1], startPoint: .topLeading, endPoint: .bottomTrailing))
                Image(systemName: m.symbol).font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
            }
            .frame(width: 21, height: 21)
            Text(m.title).font(.system(size: 13, weight: .medium)).lineLimit(1)
            Spacer(minLength: 2)
            Text(fmt(m, v) + (m == .temp ? "°" : m == .hum ? "%" : ""))
                .font(.system(size: 16, weight: .bold, design: .rounded)).lineLimit(1)
                .foregroundStyle(skin.num(lv.1))
            Text(lv.0).font(.system(size: 10, weight: .bold))
                .foregroundStyle(skin.tone(lv.1))
                .padding(.horizontal, 5).padding(.vertical, 2)
                .background(Capsule().fill(skin.tone(lv.1).opacity(0.16)))
                .frame(width: 40)
                .lineLimit(1).minimumScaleFactor(0.7)
        }
    }

    // 大号：CO₂ + 24 小时曲线 + 四格
    private func large(_ skin: AirSkin) -> some View {
        let n = e.now
        let series = e.status?.series(.co2) ?? []
        let lv = AirMetric.co2.level(n?.co2)
        let overall = AirOverall.of(n)
        let peak = series.map(\.1).max()
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("空气").font(.system(size: 15, weight: .bold))
                HStack(spacing: 4) {
                    Circle().fill(skin.tone(overall.1)).frame(width: 7, height: 7)
                    Text(overall.0).font(.system(size: 13, weight: .semibold)).foregroundStyle(skin.tone(overall.1))
                }
                Spacer()
                if e.stale { Image(systemName: "exclamationmark.icloud.fill").font(.system(size: 11)).opacity(skin.dim) }
                Text("更新于 " + timeText(n?.updated ?? e.date)).font(.system(size: 12)).opacity(skin.dim)
            }
            HStack(alignment: .lastTextBaseline) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(fmt(.co2, n?.co2)).font(.system(size: 46, weight: .bold, design: .rounded))
                        .foregroundStyle(skin.num(lv.1))
                    Text("ppm CO₂").font(.system(size: 13, weight: .semibold)).opacity(skin.dim)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text(lv.0).font(.system(size: 13, weight: .bold)).foregroundStyle(skin.tone(lv.1))
                    if let peak {
                        Text("24 小时最高 \(Int(peak.rounded()))").font(.system(size: 11)).opacity(skin.dim)
                    }
                }
            }
            .padding(.top, 4)
            CO2Chart(series: series, skin: skin)
                .frame(height: 96)
                .padding(.top, 8)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach([AirMetric.pm25, .temp, .hum, .tvoc]) { m in
                    cell(m, n?.value(m), skin)
                }
            }
            .padding(.top, 10)
        }
    }

    private func cell(_ m: AirMetric, _ v: Double?, _ skin: AirSkin) -> some View {
        let lv = m.level(v)
        return VStack(alignment: .leading, spacing: 2) {
            Text(m.title + (m == .pm25 || m == .tvoc ? " µg/m³" : "")).font(.system(size: 11, weight: .medium)).opacity(skin.dim + 0.05)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(fmt(m, v) + (m == .temp ? "°" : m == .hum ? "%" : ""))
                    .font(.system(size: 21, weight: .bold, design: .rounded)).lineLimit(1)
                    .foregroundStyle(skin.num(lv.1))
                Text(lv.0).font(.system(size: 10, weight: .bold)).foregroundStyle(skin.tone(lv.1)).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10).padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: 13, style: .continuous).fill(skin.chip))
    }
}

/// 24 小时 CO₂ 曲线：虚线是 1000 警戒线
private struct CO2Chart: View {
    let series: [(Date, Double)]
    let skin: AirSkin

    var body: some View {
        GeometryReader { g in
            let w = g.size.width, h = g.size.height - 14
            let end = series.last?.0 ?? Date()
            let start = end.addingTimeInterval(-86400)
            let vals = series.map(\.1)
            let lo = min(400, (vals.min() ?? 400) - 50)
            let hi = max(1200, (vals.max() ?? 1000) + 100)
            let x: (Date) -> CGFloat = { d in CGFloat(d.timeIntervalSince(start) / 86400) * w }
            let y: (Double) -> CGFloat = { v in h - CGFloat((v - lo) / (hi - lo)) * h }
            let pts = series.filter { $0.0 >= start }.map { CGPoint(x: x($0.0), y: y($0.1)) }
            ZStack(alignment: .topLeading) {
                if pts.count >= 2 {
                    Path { p in
                        p.move(to: CGPoint(x: pts[0].x, y: h))
                        pts.forEach { p.addLine(to: $0) }
                        p.addLine(to: CGPoint(x: pts[pts.count - 1].x, y: h))
                        p.closeSubpath()
                    }
                    .fill(LinearGradient(colors: [skin.accent.opacity(0.32), skin.accent.opacity(0.0)], startPoint: .top, endPoint: .bottom))
                    Path { p in
                        p.move(to: pts[0])
                        pts.dropFirst().forEach { p.addLine(to: $0) }
                    }
                    .stroke(skin.accent, style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                } else {
                    Text("历史数据攒够几个小时后，这里会画出曲线")
                        .font(.system(size: 11)).opacity(skin.dim)
                        .frame(width: w, height: h)
                }
                Path { p in
                    p.move(to: CGPoint(x: 0, y: y(1000)))
                    p.addLine(to: CGPoint(x: w, y: y(1000)))
                }
                .stroke(skin.tone(.warn).opacity(0.8), style: StrokeStyle(lineWidth: 1, dash: [3, 4]))
                Text("1000").font(.system(size: 9, weight: .semibold)).foregroundStyle(skin.tone(.warn))
                    .offset(x: w - 26, y: y(1000) - 13)
                HStack {
                    Text("24 小时前")
                    Spacer()
                    Text(timeText(start.addingTimeInterval(43200)))
                    Spacer()
                    Text("现在")
                }
                .font(.system(size: 9, weight: .medium)).opacity(skin.dim)
                .frame(width: w)
                .offset(y: h + 3)
            }
        }
    }
}

// MARK: - 小号 · 四项列表

struct AirListWidgetView: View {
    let e: AirEntry
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let skin = AirSkin(e, scheme: scheme)
        TapRefresh {
            if e.online || e.stale {
                content(skin)
            } else {
                AirNotice(e: e, skin: skin)
            }
        }
        .padding(14)
        .foregroundStyle(skin.fg)
        .airBackground(skin, accessory: false)
    }

    private func content(_ skin: AirSkin) -> some View {
        let n = e.now
        let overall = AirOverall.of(n)
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("空气").font(.system(size: 13, weight: .semibold)).opacity(skin.dim + 0.1)
                Spacer()
                Text(overall.0).font(.system(size: 13, weight: .bold)).foregroundStyle(skin.tone(overall.1))
            }
            Spacer(minLength: 4)
            VStack(spacing: 5) {
                ForEach([AirMetric.co2, .pm25, .temp, .hum]) { m in
                    let v = n?.value(m)
                    let tone = m.level(v).1
                    HStack {
                        Text(m.title).font(.system(size: 14, weight: .medium)).opacity(0.85)
                        Spacer()
                        Text(fmt(m, v) + (m == .temp ? "°" : m == .hum ? "%" : ""))
                            .font(.system(size: 16, weight: .bold, design: .rounded))
                            .foregroundStyle(skin.num(tone))
                    }
                }
            }
            Spacer(minLength: 0)
        }
    }
}

// MARK: - 注册

struct AirWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AirWidget", provider: AirProvider()) { e in AirWidgetView(e: e) }
            .configurationDisplayName("空气")
            .description("小号看 CO₂，中号看全部读数，大号多一条 24 小时 CO₂ 曲线。点一下刷新。")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular, .accessoryInline])
            .contentMarginsDisabled()
    }
}

struct AirListWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "AirList", provider: AirProvider()) { e in AirListWidgetView(e: e) }
            .configurationDisplayName("空气 · 列表")
            .description("CO₂、PM2.5、温度、湿度列成一张表，超标的会变色。")
            .supportedFamilies([.systemSmall])
            .contentMarginsDisabled()
    }
}
