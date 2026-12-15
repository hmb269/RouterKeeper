import AppIntents
import SwiftUI
import WidgetKit

// MARK: - 点一下刷新、刷新间隔设置

/// 点小组件就刷新：执行完系统会马上重新取一次数据
struct RefreshCookerIntent: AppIntent {
    static var title: LocalizedStringResource = "刷新电饭锅"
    static var isDiscoverable = false
    func perform() async throws -> some IntentResult { .result() }
}

// MARK: - 数据

struct CookerEntry: TimelineEntry {
    let date: Date
    let status: CookerStatus?
    let since: Date?          // 开始煮 / 开始保温的时间（用来让计时自己走）
    let stale: Bool           // 这次没连上，显示的是上次的
    let note: String?         // 没法显示状态时的提示
    var prefs = WidgetPrefs()

    static let placeholder = CookerEntry(
        date: Date(),
        status: CookerStatus(name: "电饭锅", online: true, error: nil, state: "煮饭中", code: 2, sinceSec: 1380,
                             precook: nil,
                             meals: [CookerMeal(name: "早餐", from: "05:00", to: "09:30", cooked: true, stage: "past"),
                                     CookerMeal(name: "午饭", from: "10:00", to: "13:30", cooked: true, stage: "now"),
                                     CookerMeal(name: "晚饭", from: "16:00", to: "20:30", cooked: false, stage: "later")],
                             today: ["07:10", "11:20"]),
        since: Date().addingTimeInterval(-1380), stale: false, note: nil)
}

struct CookerProvider: TimelineProvider {
    private let cacheKey = "cookerWidgetCache"

    func placeholder(in context: Context) -> CookerEntry { .placeholder }

    func getSnapshot(in context: Context, completion: @escaping (CookerEntry) -> Void) {
        if context.isPreview { completion(.placeholder); return }
        Task {
            var e = await fetchWithDeadline(12)
            e.prefs = WidgetPrefs.load()
            completion(e)
        }
    }

    /// 无论如何都在限定时间内交出结果，不让小组件一直卡在占位图
    private func fetchWithDeadline(_ secs: Double) async -> CookerEntry {
        await withCheckedContinuation { (cont: CheckedContinuation<CookerEntry, Never>) in
            let once = OnceEntry(cont)
            Task { once.resume(await fetch()) }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(secs * 1_000_000_000))
                if once.resume(CookerEntry(date: Date(), status: nil, since: nil, stale: false, note: "连路由器超时")) {
                    WidgetDiag.save(ok: false, msg: "超过 \(Int(secs)) 秒没取到（设置来自\(SharedConn.lastSource)）")
                }
            }
        }
    }

    private final class OnceEntry: @unchecked Sendable {
        private var cont: CheckedContinuation<CookerEntry, Never>?
        private let lock = NSLock()
        init(_ c: CheckedContinuation<CookerEntry, Never>) { cont = c }
        @discardableResult
        func resume(_ e: CookerEntry) -> Bool {
            lock.lock()
            let c = cont
            cont = nil
            lock.unlock()
            c?.resume(returning: e)
            return c != nil
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<CookerEntry>) -> Void) {
        Task {
            WidgetDiag.save(ok: true, msg: "开始取数据…")
            var e = await fetchWithDeadline(15)
            e.prefs = WidgetPrefs.load()
            // 煮饭中 / 预约中用「煮饭时」的间隔，其它时候用「平时」的间隔（在 App 电饭锅设置里改）
            let p = e.prefs
            let busy = e.status?.code == 2 || e.status?.code == 5
            var mins = Double(busy ? p.busyMin : p.idleMin)
            if e.stale || e.note != nil { mins = min(mins, 10) }
            var next = Date().addingTimeInterval(mins * 60)
            var entries = [e]
            // 到了「还没煮就提醒」的时间：先按手上的状态换成提醒，再马上重新取一次
            if let st = e.status, let r = st.nextRemind(remind: p.remind), r < next {
                entries.append(CookerEntry(date: r, status: st, since: e.since, stale: e.stale, note: e.note, prefs: p))
                next = r.addingTimeInterval(30)
            }
            completion(Timeline(entries: entries, policy: .after(next)))
        }
    }

    private func fetch() async -> CookerEntry {
        guard let s = SharedConn.load(), !s.host.isEmpty, !s.token.isEmpty else {
            WidgetDiag.save(ok: false, msg: "读不到连接设置（\(SharedStore.channels)）")
            return CookerEntry(date: Date(), status: nil, since: nil, stale: false,
                               note: AlbumShare.authorized ? "读不到 App 的设置，打开路由管家一次"
                                   : "打开路由管家 → 电饭锅设置 → 开启小组件")
        }
        do {
            let st = try await RouterOneShot.get("cooker.status", as: CookerStatus.self, settings: s, timeout: 9).withReservation()
            let since = st.sinceSec.map { Date().addingTimeInterval(-Double($0)) }
            if let d = try? JSONEncoder().encode(CachedStatus(status: st, since: since, at: Date())) {
                UserDefaults.standard.set(d, forKey: cacheKey)
            }
            WidgetDiag.save(ok: true, msg: "电饭锅\(st.state)（设置来自\(SharedConn.lastSource)）")
            return CookerEntry(date: Date(), status: st, since: since, stale: false, note: nil)
        } catch {
            let msg = error.localizedDescription
            WidgetDiag.save(ok: false, msg: msg + "（设置来自\(SharedConn.lastSource)）")
            if let d = UserDefaults.standard.data(forKey: cacheKey),
               let c = try? JSONDecoder().decode(CachedStatus.self, from: d) {
                return CookerEntry(date: c.at, status: c.status, since: c.since, stale: true, note: nil)
            }
            return CookerEntry(date: Date(), status: nil, since: nil, stale: false,
                               note: msg.contains("没加载") ? "路由器上没有电饭锅模块" : "连不上：" + String(msg.prefix(20)))
        }
    }

    private struct CachedStatus: Codable {
        let status: CookerStatus
        let since: Date?
        let at: Date
    }
}

// MARK: - 外观

private struct Skin {
    let accent: WidgetAccent
    let bg: WidgetBG
    let isDark: Bool
    let icon: String
    let deco: String

    init(_ e: CookerEntry, scheme: ColorScheme) {
        let online = e.status?.online ?? false
        let code = e.status?.code
        accent = WidgetAccent.resolve(e.prefs.accent, code: code, online: online)
        bg = WidgetBG.find(e.prefs.style)
        isDark = bg.kind == .system ? scheme == .dark : bg.dark
        switch (online, code) {
        case (false, _): icon = "wifi.slash"; deco = "fork.knife"
        case (_, 2): icon = "flame.fill"; deco = "flame.fill"
        case (_, 3): icon = "checkmark"; deco = "leaf.fill"
        case (_, 5): icon = "clock.fill"; deco = "clock"
        default: icon = "fork.knife"; deco = "fork.knife"
        }
    }

    var fg: Color { isDark ? .white : Color(white: 0.1) }
    /// 重点文字：深色底用主色，浅色底用深一点的主色，亮彩底用白色
    var key: Color { bg.kind == .vivid ? .white : (isDark ? accent.color : accent.onLight) }
    var dim: Double { isDark ? 0.55 : 0.5 }
    var track: Color { fg.opacity(isDark ? 0.12 : 0.09) }
    var card: Color { fg.opacity(isDark ? 0.07 : 0.05) }
}

private let systemBG = Color(UIColor { t in
    t.userInterfaceStyle == .dark ? UIColor(red: 28 / 255, green: 28 / 255, blue: 28 / 255, alpha: 1) : .white
})

struct CookerBackground: View {
    fileprivate let skin: Skin
    var body: some View {
        switch skin.bg.kind {
        case .system:
            systemBG
        case .flat:
            LinearGradient(colors: [WidgetBG.hex(skin.bg.top), WidgetBG.hex(skin.bg.bottom)],
                           startPoint: .topLeading, endPoint: .bottomTrailing)
        case .glow:
            ZStack {
                LinearGradient(colors: [WidgetBG.hex(skin.bg.top), WidgetBG.hex(skin.bg.bottom)], startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [skin.accent.color.opacity(0.42), .clear], center: .topLeading, startRadius: 0, endRadius: 190)
                RadialGradient(colors: [skin.accent.color.opacity(0.14), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 160)
                deco(opacity: 0.06, tint: skin.accent.color)
            }
        case .vivid:
            ZStack {
                LinearGradient(colors: [skin.accent.color, skin.accent.deep], startPoint: .topLeading, endPoint: .bottomTrailing)
                RadialGradient(colors: [.white.opacity(0.28), .clear], center: .topLeading, startRadius: 0, endRadius: 170)
                deco(opacity: 0.1, tint: .white)
            }
        }
    }

    private func deco(opacity: Double, tint: Color) -> some View {
        Image(systemName: skin.deco)
            .font(.system(size: 110, weight: .bold))
            .foregroundStyle(tint.opacity(opacity))
            .rotationEffect(.degrees(-14))
            .offset(x: 58, y: 44)
    }
}

extension View {
    /// 和「阿波」的小组件一样：内容自己画一层底色，再交给系统当容器底色。
    /// 只设 containerBackground 的话，iOS 会把深色底提亮成灰色，跟阿波的纯黑对不上
    fileprivate func cookerBackground(_ skin: Skin) -> some View {
        self
            .background(CookerBackground(skin: skin))
            .containerBackground(for: .widget) { CookerBackground(skin: skin) }
    }
}

/// 小组件上的大电饭锅（款式在 App 里选；选了「不显示」返回 nil）
private func art(_ e: CookerEntry, _ skin: Skin, size: CGFloat) -> CookerArt? {
    guard let style = CookerArtStyle.find(e.prefs.art) else { return nil }
    let st = e.status
    let online = st?.online ?? false
    let mood: CookerArt.Mood = !online ? .idle : (st?.code == 2 ? .cook : st?.code == 3 ? .warm : st?.code == 5 ? .pre : .idle)
    // 锅上的小屏幕显示状态（计时、时间放在右边的文字里）
    var screen = "空闲"
    if st == nil { screen = "--" }
    else if !online { screen = "离线" }
    else if st?.code == 2 { screen = "煮饭中" }
    else if st?.code == 3 { screen = "保温中" }
    else if st?.code == 5 { screen = "预约中" }
    return CookerArt(style: style, mood: mood, accent: skin.accent.color, since: nil, screen: screen,
                     size: size, steam: skin.isDark ? .white : Color(white: 0.55))
}

/// 过了提醒时间还没煮的那一顿
private func overdue(_ e: CookerEntry) -> CookerMeal? {
    e.status?.overdueMeal(remind: e.prefs.remind, now: e.date)
}

private func mealWord(_ name: String) -> String { name == "早餐" ? "早饭" : name }

/// 没煮提醒的颜色
private let overdueColor = Color(red: 1.0, green: 0.42, blue: 0.32)

private func headline(_ e: CookerEntry) -> String {
    guard let st = e.status else { return "电饭锅" }
    if !st.online { return "已离线" }
    if let m = overdue(e) { return mealWord(m.name) + "还没煮" }
    if st.code == 3 { return "饭好了" }
    return st.state
}

private func shortState(_ e: CookerEntry) -> String {
    guard let st = e.status, st.online else { return "离线" }
    if overdue(e) != nil { return "没煮" }
    switch st.code {
    case 2: return "煮饭"
    case 3: return "好了"
    case 5: return "预约"
    default: return "空闲"
    }
}

/// 预约说明括号里那段：「17:00 开始加热 · 快煮 40 分钟」
private func precookDetail(_ st: CookerStatus) -> String? {
    guard let p = st.precook, let a = p.firstIndex(where: { $0 == "(" || $0 == "（" }) else { return nil }
    return String(p[p.index(after: a)...]).trimmingCharacters(in: CharacterSet(charactersIn: ")）"))
        .replacingOccurrences(of: ",", with: " · ")
}

/// 状态下面那行重点：计时 / 预约煮好时间 / 今天煮过
@ViewBuilder private func keyLine(_ e: CookerEntry, size: CGFloat) -> some View {
    if let st = e.status, st.online {
        if let since = e.since, st.code == 2 || st.code == 3 {
            HStack(spacing: 5) {
                Text(st.code == 2 ? "已煮" : "保温").font(.system(size: size - 3, weight: .semibold))
                Text(since, style: .timer).font(.system(size: size, weight: .semibold, design: .rounded)).monospacedDigit()
            }
        } else if st.code == 5, let d = st.doneAt {
            HStack(spacing: 5) {
                Text(Date(timeIntervalSince1970: d), style: .time).font(.system(size: size, weight: .semibold, design: .rounded))
                Text("煮好").font(.system(size: size - 3, weight: .semibold))
            }
        } else if st.code == 5 {
            let head = (st.precook ?? "").split(whereSeparator: { $0 == "(" || $0 == "（" }).first.map(String.init) ?? ""
            Text(head.isEmpty ? "已预约" : head.replacingOccurrences(of: "今天 ", with: ""))
                .font(.system(size: size, weight: .semibold))
        } else {
            Text(st.today.isEmpty ? "今天还没煮" : "今天煮过 " + st.today.suffix(2).joined(separator: " · "))
                .font(.system(size: size - 2, weight: .semibold))
        }
    } else if e.status != nil {
        Text("可能断电或断网").font(.system(size: size - 2, weight: .semibold))
    } else {
        Text(e.note ?? "").font(.system(size: 12, weight: .semibold)).lineLimit(4)
    }
}

private struct IconChip: View {
    let skin: Skin
    var size: CGFloat = 26
    var body: some View {
        let vivid = skin.bg.kind == .vivid
        Image(systemName: skin.icon)
            .font(.system(size: size * 0.46, weight: .bold))
            .foregroundStyle(vivid ? .white : skin.key)
            .frame(width: size, height: size)
            .background(Circle().fill(vivid ? Color.white.opacity(0.22) : skin.key.opacity(0.16)))
    }
}

private struct HeaderRow: View {
    let e: CookerEntry
    let skin: Skin
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: skin.icon)
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(skin.bg.kind == .vivid ? .white : skin.key)
            Text(e.status?.name ?? "电饭锅")
                .font(.system(size: 13, weight: .bold))
            Spacer(minLength: 2)
            if e.stale { Image(systemName: "exclamationmark.icloud.fill").font(.system(size: 10)).opacity(0.7) }
            Text(e.date, style: .time)
                .font(.system(size: 11, weight: .medium, design: .rounded))
                .monospacedDigit()
                .opacity(skin.dim)
        }
    }
}

private func mealStatus(_ m: CookerMeal) -> String {
    if m.cooked { return "已煮" }
    if m.isReserved { return "已预约" }
    switch m.stage {
    case "now": return "还没煮"
    case "past": return "没煮"
    default: return "未到"
    }
}

/// 一顿饭的状态点：煮过=实心对勾、这顿还没煮=主色空心、其它=暗
private struct MealNode: View {
    let m: CookerMeal
    let skin: Skin
    let size: CGFloat
    var body: some View {
        ZStack {
            if m.cooked {
                Circle().fill(skin.key)
                Image(systemName: "checkmark").font(.system(size: size * 0.55, weight: .heavy))
                    .foregroundStyle(skin.isDark ? Color.black.opacity(0.7) : .white)
                    .opacity(size >= 12 ? 1 : 0)
            } else if m.isReserved {
                Circle().stroke(skin.key, style: StrokeStyle(lineWidth: max(1.5, size * 0.14), dash: [2, 2]))
                Image(systemName: "clock.fill").font(.system(size: size * 0.5, weight: .bold))
                    .foregroundStyle(skin.key)
                    .opacity(size >= 12 ? 1 : 0)
            } else if m.stage == "now" {
                Circle().stroke(skin.key, lineWidth: max(1.5, size * 0.16))
                Circle().fill(skin.key).frame(width: size * 0.35, height: size * 0.35)
            } else {
                Circle().stroke(skin.fg.opacity(0.28), lineWidth: 1.2)
            }
        }
        .frame(width: size, height: size)
    }
}

private struct MealDots: View {
    let meals: [CookerMeal]
    let skin: Skin
    var body: some View {
        HStack(spacing: 10) {
            ForEach(meals, id: \.self) { m in
                HStack(spacing: 4) {
                    MealNode(m: m, skin: skin, size: 8)
                    Text(String(m.name.prefix(1)))
                        .font(.system(size: 11, weight: .bold))
                        .opacity(m.lit ? 0.95 : skin.dim)
                }
            }
        }
    }
}

/// 竖着的饭点时间线（中号右边）
private struct MealTimeline: View {
    let meals: [CookerMeal]
    let skin: Skin
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(meals.enumerated()), id: \.offset) { i, m in
                HStack(spacing: 10) {
                    MealNode(m: m, skin: skin, size: 14)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(m.name).font(.system(size: 14, weight: .bold))
                        Text(m.from + "–" + m.to)
                            .font(.system(size: 9.5, weight: .medium, design: .rounded))
                            .monospacedDigit()
                            .opacity(skin.dim)
                    }
                    Spacer(minLength: 2)
                    Text(mealStatus(m))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(m.lit ? skin.key : skin.fg.opacity(skin.dim))
                }
                if i < meals.count - 1 {
                    Rectangle().fill(skin.fg.opacity(0.16)).frame(width: 1.2, height: 9).padding(.leading, 6.4)
                }
            }
        }
    }
}

/// 大号下面的三张饭点卡片
private struct MealCard: View {
    let m: CookerMeal
    let skin: Skin
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(m.name).font(.system(size: 15, weight: .bold))
                Spacer()
                MealNode(m: m, skin: skin, size: 16)
            }
            Text(m.from + "–" + m.to)
                .font(.system(size: 10, weight: .medium, design: .rounded))
                .monospacedDigit()
                .opacity(skin.dim)
            Text(mealStatus(m))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(m.lit ? skin.key : skin.fg.opacity(skin.dim))
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(skin.card))
    }
}

private struct MealCardBody: View {
    let m: CookerMeal
    let skin: Skin
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(m.name).font(.system(size: 15, weight: .bold))
                Spacer()
                MealNode(m: m, skin: skin, size: 16)
            }
            Text(m.from + "–" + m.to)
                .font(.system(size: 10, weight: .medium, design: .rounded))
                .monospacedDigit()
                .opacity(skin.dim)
            Text(mealStatus(m))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(m.lit ? skin.key : skin.fg.opacity(skin.dim))
        }
    }
}

/// 圆环：三段弧分别是早 / 午 / 晚
private struct MealRing: View {
    let meals: [CookerMeal]
    let skin: Skin
    let line: CGFloat
    var body: some View {
        let n = max(meals.count, 1)
        let gap = 0.035
        ZStack {
            ForEach(Array(meals.enumerated()), id: \.offset) { i, m in
                let a = Double(i) / Double(n) + gap / 2, b = Double(i + 1) / Double(n) - gap / 2
                Circle().trim(from: a, to: b)
                    .stroke(skin.track, style: StrokeStyle(lineWidth: line, lineCap: .round))
                if m.lit {
                    Circle().trim(from: a, to: b)
                        .stroke(m.cooked ? skin.key : skin.key.opacity(0.4),
                                style: StrokeStyle(lineWidth: line, lineCap: .round, dash: m.cooked ? [] : [2, 5]))
                }
            }
        }
        .rotationEffect(.degrees(-90 + 360 * 0.035 / 2))
    }
}

// MARK: 玻璃卡片（中号、大号右边那块）

private struct GlassCard<Content: View>: View {
    let skin: Skin
    @ViewBuilder let content: () -> Content
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        content()
            .padding(.horizontal, 12)
            .padding(.vertical, 11)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(shape.fill(LinearGradient(
                colors: skin.isDark ? [.white.opacity(0.13), .white.opacity(0.03)] : [.white.opacity(0.75), .white.opacity(0.35)],
                startPoint: .top, endPoint: .bottom)))
            .overlay(shape.strokeBorder(LinearGradient(
                colors: skin.isDark ? [.white.opacity(0.35), .white.opacity(0.06), .white.opacity(0.15)]
                                    : [.white.opacity(0.9), .black.opacity(0.04), .black.opacity(0.08)],
                startPoint: .topLeading, endPoint: .bottomTrailing), lineWidth: 0.9))
    }
}

/// 状态大字：上亮下暗的渐变
private func gradientTitle(_ e: CookerEntry, _ skin: Skin, size: CGFloat) -> some View {
    let warn = overdue(e) != nil
    return Text(headline(e))
        .font(.system(size: size, weight: .heavy, design: .rounded))
        .foregroundStyle(LinearGradient(colors: warn ? [overdueColor, overdueColor.opacity(0.75)] : [skin.fg, skin.fg.opacity(0.6)],
                                        startPoint: .top, endPoint: .bottom))
        .minimumScaleFactor(0.7)
        .lineLimit(1)
}

/// 早 / 午 / 晚三根细条
private struct MealBars: View {
    let meals: [CookerMeal]
    let skin: Skin
    var overdue: String? = nil
    var body: some View {
        HStack(spacing: 8) {
            ForEach(meals, id: \.self) { m in
                VStack(alignment: .leading, spacing: 5) {
                    bar(m).frame(height: 5)
                    HStack(spacing: 3) {
                        Text(m.name == "早餐" ? "早饭" : m.name).font(.system(size: 10.5, weight: .bold))
                            .lineLimit(1)
                            .opacity(m.lit ? 0.92 : skin.dim)
                        Text(m.name == overdue ? "没煮" : word(m)).font(.system(size: 10.5, weight: .bold)).lineLimit(1)
                            .foregroundStyle(m.name == overdue ? overdueColor : m.lit ? skin.key : skin.fg.opacity(skin.dim))
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    @ViewBuilder private func bar(_ m: CookerMeal) -> some View {
        if m.name == overdue {
            Capsule().fill(overdueColor.opacity(0.25)).overlay(Capsule().strokeBorder(overdueColor, lineWidth: 1))
        } else if m.cooked {
            Capsule().fill(LinearGradient(colors: [skin.key.opacity(0.6), skin.key], startPoint: .leading, endPoint: .trailing))
        } else if m.isReserved {
            Capsule().fill(LinearGradient(colors: [skin.key.opacity(0.15), skin.key.opacity(0.45)], startPoint: .leading, endPoint: .trailing))
                .overlay(Capsule().strokeBorder(skin.key.opacity(0.9), style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
        } else if m.stage == "now" {
            Capsule().fill(skin.key.opacity(0.2)).overlay(Capsule().strokeBorder(skin.key.opacity(0.8), lineWidth: 1))
        } else {
            Capsule().fill(skin.fg.opacity(0.12))
        }
    }

    private func word(_ m: CookerMeal) -> String {
        if m.cooked { return "已煮" }
        if m.isReserved { return "已预约" }
        switch m.stage {
        case "now": return "待煮"
        case "past": return "没煮"
        default: return "未到"
        }
    }
}

/// 中号、大号右边的玻璃卡片内容
private struct StatusGlass: View {
    let e: CookerEntry
    let skin: Skin
    var title: CGFloat = 30
    var glass = false
    var body: some View {
        if glass {
            GlassCard(skin: skin) { inner }
        } else {
            inner.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private var inner: some View {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Circle().fill(skin.key).frame(width: 6, height: 6)
                    Text(e.status?.name ?? "电饭锅").font(.system(size: 11.5, weight: .bold)).opacity(0.8)
                    Spacer(minLength: 2)
                    if e.stale { Image(systemName: "exclamationmark.icloud.fill").font(.system(size: 9)).opacity(0.6) }
                    Text(e.date, style: .time).font(.system(size: 10.5, weight: .medium, design: .rounded))
                        .monospacedDigit().opacity(skin.dim)
                }
                Spacer(minLength: 2)
                gradientTitle(e, skin, size: title)
                keyLine(e, size: 13)
                    .foregroundStyle(skin.key)
                    .lineLimit(e.status == nil ? 3 : 1).minimumScaleFactor(0.7)
                    .padding(.top, 1)
                if let st = e.status, st.code == 5, let d = precookDetail(st) {
                    Text(d).font(.system(size: 10, weight: .medium)).opacity(skin.dim + 0.1)
                        .lineLimit(1).minimumScaleFactor(0.8).padding(.top, 2)
                }
                Spacer(minLength: 6)
                if let meals = e.status?.meals, !meals.isEmpty {
                    MealBars(meals: meals, skin: skin, overdue: overdue(e)?.name)
                }
            }
    }
}

/// 中间那根竖线（跟「今日菜单」一样）
private func divider(_ skin: Skin) -> some View {
    Rectangle().fill(skin.fg.opacity(skin.isDark ? 0.16 : 0.12)).frame(width: 1).padding(.vertical, 6)
}

/// 电饭锅后面一团主色光
private func artGlow(_ skin: Skin) -> some View {
    RadialGradient(colors: [skin.accent.color.opacity(skin.isDark ? 0.32 : 0.22), .clear],
                   center: .center, startRadius: 0, endRadius: 95)
}

// MARK: 状态小组件

struct CookerSmallView: View {
    let e: CookerEntry
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let skin = Skin(e, scheme: scheme)
        if let pic = art(e, skin, size: 94) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(e.status?.name ?? "电饭锅").font(.system(size: 13, weight: .bold))
                        Text(e.date, style: .time).font(.system(size: 10, weight: .medium, design: .rounded))
                            .monospacedDigit().opacity(skin.dim)
                    }
                    Spacer(minLength: 0)
                }
                Spacer(minLength: 0)
                gradientTitle(e, skin, size: 25)
                keyLine(e, size: 13)
                    .foregroundStyle(skin.key)
                    .lineLimit(e.status == nil ? 3 : 1).minimumScaleFactor(0.7)
            }
            .overlay(alignment: .topTrailing) {
                pic.background(artGlow(skin).frame(width: 170, height: 170)).offset(x: 8, y: -4)
            }
            .foregroundStyle(skin.fg)
            .padding(14)
            .tapToRefresh()
            .cookerBackground(skin)
        } else {
            plain(skin)
        }
    }

    private func plain(_ skin: Skin) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HeaderRow(e: e, skin: skin)
            Spacer(minLength: 6)
            Text(headline(e))
                .font(.system(size: 30, weight: .bold, design: .rounded))
                .minimumScaleFactor(0.7).lineLimit(1)
            keyLine(e, size: 14)
                .foregroundStyle(skin.key)
                .lineLimit(e.status == nil ? 4 : 1).minimumScaleFactor(0.75)
                .padding(.top, 1)
            if let meals = e.status?.meals, !meals.isEmpty {
                Spacer(minLength: 8)
                MealDots(meals: meals, skin: skin)
            }
        }
        .foregroundStyle(skin.fg)
        .padding(14)
        .tapToRefresh()
        .cookerBackground(skin)
    }
}

private struct StateBlock: View {
    let e: CookerEntry
    let skin: Skin
    let big: CGFloat
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(headline(e))
                .font(.system(size: big, weight: .bold, design: .rounded))
                .minimumScaleFactor(0.7).lineLimit(1)
            keyLine(e, size: big * 0.5)
                .foregroundStyle(skin.key)
                .lineLimit(e.status == nil ? 4 : 1).minimumScaleFactor(0.75)
                .padding(.top, 2)
            if let st = e.status, st.code == 5, let d = precookDetail(st) {
                Text(d).font(.system(size: 10.5, weight: .medium)).opacity(skin.dim + 0.1)
                    .lineLimit(1).minimumScaleFactor(0.8).padding(.top, 3)
            } else if let st = e.status, st.online, st.code == 2 || st.code == 3, !st.today.isEmpty {
                Text("今天煮过 " + st.today.suffix(3).joined(separator: " · "))
                    .font(.system(size: 10.5, weight: .medium)).opacity(skin.dim + 0.1).padding(.top, 3)
            }
        }
    }
}

struct CookerMediumView: View {
    let e: CookerEntry
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let skin = Skin(e, scheme: scheme)
        HStack(spacing: 12) {
            if let pic = art(e, skin, size: 132) {
                pic
                    .background(artGlow(skin).frame(width: 220, height: 220))
                    .padding(.leading, -6)
                StatusGlass(e: e, skin: skin)
            } else {
            VStack(alignment: .leading, spacing: 0) {
                HeaderRow(e: e, skin: skin)
                Spacer(minLength: 6)
                StateBlock(e: e, skin: skin, big: 34)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let meals = e.status?.meals, !meals.isEmpty {
                Rectangle()
                    .fill(LinearGradient(colors: [skin.fg.opacity(0), skin.fg.opacity(0.16), skin.fg.opacity(0)],
                                         startPoint: .top, endPoint: .bottom))
                    .frame(width: 0.8).padding(.vertical, 4)
                MealTimeline(meals: meals, skin: skin).frame(width: 128)
            }
            }
        }
        .foregroundStyle(skin.fg)
        .padding(14)
        .tapToRefresh()
        .cookerBackground(skin)
    }
}

struct CookerLargeView: View {
    let e: CookerEntry
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let skin = Skin(e, scheme: scheme)
        if let pic = art(e, skin, size: 150) {
            VStack(spacing: 12) {
                HStack(spacing: 10) {
                    pic.background(artGlow(skin).frame(width: 240, height: 240)).padding(.leading, -6)
                    StatusGlass(e: e, skin: skin, title: 34)
                }
                .frame(height: 150)
                if let meals = e.status?.meals, !meals.isEmpty {
                    HStack(spacing: 8) {
                        ForEach(meals, id: \.self) { m in MealCard(m: m, skin: skin) }
                    }
                }
                HStack(spacing: 6) {
                    Image(systemName: "clock.arrow.circlepath").font(.system(size: 11, weight: .semibold))
                    Text(todayText(e)).font(.system(size: 12, weight: .medium)).lineLimit(1)
                    Spacer()
                    Text("点一下刷新").font(.system(size: 10, weight: .medium))
                }
                .opacity(skin.dim + 0.1)
            }
            .foregroundStyle(skin.fg)
            .padding(14)
            .tapToRefresh()
            .cookerBackground(skin)
        } else {
            plainLarge(skin)
        }
    }

    private func plainLarge(_ skin: Skin) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HeaderRow(e: e, skin: skin)
            Spacer(minLength: 10)
            HStack(alignment: .center, spacing: 14) {
                StateBlock(e: e, skin: skin, big: 40)
                Spacer(minLength: 4)
                if let pic = art(e, skin, size: 140) {
                    pic.padding(.trailing, -6)
                } else if let meals = e.status?.meals, !meals.isEmpty {
                    ZStack {
                        MealRing(meals: meals, skin: skin, line: 9)
                        Image(systemName: skin.icon).font(.system(size: 24, weight: .bold)).foregroundStyle(skin.key)
                    }
                    .frame(width: 84, height: 84)
                }
            }
            Spacer(minLength: 12)
            if let meals = e.status?.meals, !meals.isEmpty {
                HStack(spacing: 8) {
                    ForEach(meals, id: \.self) { m in MealCard(m: m, skin: skin) }
                }
            }
            Spacer(minLength: 10)
            HStack(spacing: 6) {
                Image(systemName: "clock.arrow.circlepath").font(.system(size: 11, weight: .semibold))
                Text(todayText(e)).font(.system(size: 12, weight: .medium)).lineLimit(1)
                Spacer()
                Text("点一下刷新").font(.system(size: 10, weight: .medium))
            }
            .opacity(skin.dim + 0.1)
        }
        .foregroundStyle(skin.fg)
        .padding(14)
        .tapToRefresh()
        .cookerBackground(skin)
    }

    private func todayText(_ e: CookerEntry) -> String {
        guard let st = e.status else { return "还没取到数据" }
        return st.today.isEmpty ? "今天还没煮过饭" : "今天煮过 " + st.today.joined(separator: " · ")
    }
}

struct CookerAccessoryView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    let e: CookerEntry
    var body: some View {
        let skin = Skin(e, scheme: scheme)
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                if let meals = e.status?.meals, !meals.isEmpty {
                    MealRing(meals: meals, skin: skin, line: 3.5).padding(3)
                }
                VStack(spacing: 0) {
                    Image(systemName: skin.icon).font(.system(size: 13, weight: .bold))
                    Text(shortState(e)).font(.system(size: 10, weight: .bold)).minimumScaleFactor(0.7)
                }
            }
            .widgetAccentable()
            .tapToRefresh()
            .containerBackground(for: .widget) { Color.clear }
        case .accessoryInline:
            Label {
                Text((e.status?.name ?? "电饭锅") + " " + headline(e))
            } icon: {
                Image(systemName: skin.icon)
            }
            .containerBackground(for: .widget) { Color.clear }
        default:
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Image(systemName: skin.icon)
                    Text((e.status?.name ?? "电饭锅") + " · " + headline(e)).fontWeight(.bold)
                }
                .font(.headline)
                keyLine(e, size: 15)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .tapToRefresh()
            .containerBackground(for: .widget) { Color.clear }
        }
    }
}

struct CookerWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let e: CookerEntry
    var body: some View {
        switch family {
        case .systemMedium: CookerMediumView(e: e)
        case .systemLarge: CookerLargeView(e: e)
        case .accessoryCircular, .accessoryRectangular, .accessoryInline: CookerAccessoryView(e: e)
        default: CookerSmallView(e: e)
        }
    }
}

// MARK: 圆环小组件

struct CookerRingView: View {
    let e: CookerEntry
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let skin = Skin(e, scheme: scheme)
        VStack(alignment: .leading, spacing: 0) {
            ZStack {
                MealRing(meals: e.status?.meals ?? [], skin: skin, line: 10)
                if let pic = art(e, skin, size: 58) {
                    pic.offset(y: 2)
                } else {
                    VStack(spacing: 2) {
                        Image(systemName: skin.icon).font(.system(size: 18, weight: .bold)).foregroundStyle(skin.key)
                        Text(shortState(e)).font(.system(size: 13, weight: .bold, design: .rounded))
                    }
                }
            }
            .frame(width: 86, height: 86)
            Spacer(minLength: 6)
            Text(headline(e)).font(.system(size: 15, weight: .bold, design: .rounded))
            keyLine(e, size: 13)
                .foregroundStyle(skin.key)
                .lineLimit(e.status == nil ? 3 : 1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(skin.fg)
        .padding(14)
        .tapToRefresh()
        .cookerBackground(skin)
    }
}

// MARK: 饭点小组件

struct CookerMealsView: View {
    let e: CookerEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let skin = Skin(e, scheme: scheme)
        let meals = e.status?.meals ?? []
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "fork.knife").font(.system(size: 12, weight: .bold)).foregroundStyle(skin.key)
                Text("今天的饭").font(.system(size: 13, weight: .bold))
                Spacer()
                Text(cookedCount(meals)).font(.system(size: 12, weight: .semibold, design: .rounded)).opacity(skin.dim + 0.1)
            }
            Spacer(minLength: 8)
            if meals.isEmpty {
                keyLine(e, size: 14).foregroundStyle(skin.key)
                Spacer()
            } else if family == .systemMedium {
                HStack(spacing: 8) { ForEach(meals, id: \.self) { m in MealCard(m: m, skin: skin) } }
                Spacer(minLength: 6)
                HStack(spacing: 5) {
                    IconChip(skin: skin, size: 18)
                    Text(headline(e)).font(.system(size: 12, weight: .bold))
                    keyLine(e, size: 12).foregroundStyle(skin.key).lineLimit(1)
                }
            } else {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(meals, id: \.self) { m in
                        HStack(spacing: 8) {
                            MealNode(m: m, skin: skin, size: 16)
                            Text(m.name).font(.system(size: 15, weight: .bold))
                            Spacer(minLength: 2)
                            Text(mealStatus(m)).font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(m.lit ? skin.key : skin.fg.opacity(skin.dim))
                        }
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .foregroundStyle(skin.fg)
        .padding(14)
        .tapToRefresh()
        .cookerBackground(skin)
    }

    private func cookedCount(_ meals: [CookerMeal]) -> String {
        guard !meals.isEmpty else { return "" }
        return "\(meals.filter(\.cooked).count)/\(meals.count)"
    }
}

// MARK: - 注册

struct CookerWidget: Widget {
    static let kind = "CookerWidget"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: CookerProvider()) { e in CookerWidgetView(e: e) }
            .configurationDisplayName("电饭锅")
            .description("煮饭、保温、预约还是空闲，今天每顿煮了没。点一下刷新。")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge,
                                .accessoryRectangular, .accessoryCircular, .accessoryInline])
            .contentMarginsDisabled()
    }
}

struct CookerRingWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CookerRing", provider: CookerProvider()) { e in CookerRingView(e: e) }
            .configurationDisplayName("电饭锅 · 圆环")
            .description("圆环三段是早餐、午饭、晚饭，中间是现在的状态。")
            .supportedFamilies([.systemSmall])
            .contentMarginsDisabled()
    }
}

struct CookerMealsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CookerMeals", provider: CookerProvider()) { e in CookerMealsView(e: e) }
            .configurationDisplayName("今天的饭")
            .description("早餐、午饭、晚饭各煮了没。")
            .supportedFamilies([.systemSmall, .systemMedium])
            .contentMarginsDisabled()
    }
}

@main
struct RouterKeeperWidgets: WidgetBundle {
    var body: some Widget {
        CookerWidget()
        CookerRingWidget()
        CookerMealsWidget()
        SpeakerWidget()
        AirWidget()
        AirListWidget()
    }
}

extension View {
    /// 整块都是按钮：点一下就刷新（不打开 App）
    func tapToRefresh() -> some View {
        Button(intent: RefreshCookerIntent()) {
            self.frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
