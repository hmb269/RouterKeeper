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
            completion(Timeline(entries: [e], policy: .after(Date().addingTimeInterval(mins * 60))))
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
            let st = try await RouterOneShot.get("cooker.status", as: CookerStatus.self, settings: s, timeout: 9)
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
    let style: WidgetStyle
    let icon: String
    let deco: String

    init(_ e: CookerEntry) {
        let online = e.status?.online ?? false
        let code = e.status?.code
        accent = WidgetAccent.resolve(e.prefs.accent, code: code, online: online && e.status != nil)
        style = WidgetStyle(rawValue: e.prefs.style) ?? .dark
        switch (online, code) {
        case (false, _): icon = "wifi.slash"; deco = "fork.knife"
        case (_, 2): icon = "flame.fill"; deco = "flame.fill"
        case (_, 3): icon = "checkmark"; deco = "leaf.fill"
        case (_, 5): icon = "clock.fill"; deco = "clock"
        default: icon = "fork.knife"; deco = "fork.knife"
        }
    }

    /// 重点文字的颜色：深色背景用主色，亮彩背景用白色
    var key: Color { style == .dark ? accent.color : .white }
    var dim: Double { style == .dark ? 0.55 : 0.75 }
}

private func headline(_ e: CookerEntry) -> String {
    guard let st = e.status else { return "电饭锅" }
    if !st.online { return "已离线" }
    if st.code == 3 { return "饭好了" }
    return st.state
}

/// 预约说明括号里那段：「17:00 开始加热, 快煮 40 分钟」
private func precookDetail(_ st: CookerStatus) -> String? {
    guard let p = st.precook, let a = p.firstIndex(where: { $0 == "(" || $0 == "（" }) else { return nil }
    return String(p[p.index(after: a)...]).trimmingCharacters(in: CharacterSet(charactersIn: ")）"))
        .replacingOccurrences(of: ",", with: " · ")
}

/// 状态下面那行重点：计时 / 预约倒计时 / 今天煮过
@ViewBuilder private func keyLine(_ e: CookerEntry, big: Bool) -> some View {
    let size: CGFloat = big ? 17 : 14
    if let st = e.status, st.online {
        if let since = e.since, st.code == 2 || st.code == 3 {
            HStack(spacing: 5) {
                Text(st.code == 2 ? "已煮" : "保温").font(.system(size: size - 3, weight: .semibold))
                Text(since, style: .timer).font(.system(size: size, weight: .semibold, design: .rounded)).monospacedDigit()
            }
        } else if st.code == 5, let d = st.doneAt {
            let done = Date(timeIntervalSince1970: d)
            HStack(spacing: 5) {
                Text(done, style: .time).font(.system(size: size, weight: .semibold, design: .rounded))
                Text("煮好").font(.system(size: size - 3, weight: .semibold))
            }
        } else if st.code == 5 {
            // 路由器端没给出时间戳时，用预约说明括号前那段：「今天 17:40 煮好」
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
    var body: some View {
        Image(systemName: skin.icon)
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(skin.style == .dark ? skin.accent.color : .white)
            .frame(width: 26, height: 26)
            .background(Circle().fill(skin.style == .dark ? skin.accent.color.opacity(0.18) : .white.opacity(0.22)))
            .overlay(Circle().stroke(skin.style == .dark ? skin.accent.color.opacity(0.35) : .white.opacity(0.3), lineWidth: 0.6))
    }
}

/// 顶上一行：图标 + 电饭锅 + 更新时间
private struct HeaderRow: View {
    let e: CookerEntry
    let skin: Skin
    var body: some View {
        HStack(spacing: 7) {
            IconChip(skin: skin)
            Text((e.status?.name ?? "电饭锅"))
                .font(.system(size: 12, weight: .semibold))
                .opacity(skin.dim + 0.15)
            Spacer(minLength: 2)
            if e.stale { Image(systemName: "exclamationmark.icloud.fill").font(.system(size: 10)).opacity(0.7) }
            Text(e.date, style: .time)
                .font(.system(size: 11, weight: .medium, design: .rounded))
                .monospacedDigit()
                .opacity(skin.dim)
        }
    }
}

/// 早 / 午 / 晚三个小点（小号用）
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
                        .opacity(m.cooked || m.stage == "now" ? 0.95 : skin.dim)
                }
            }
        }
    }
}

/// 一顿饭的状态点：煮过=实心、这顿还没煮=空心高亮、其它=暗
private struct MealNode: View {
    let m: CookerMeal
    let skin: Skin
    let size: CGFloat
    var body: some View {
        ZStack {
            if m.cooked {
                Circle().fill(skin.key)
                Image(systemName: "checkmark").font(.system(size: size * 0.55, weight: .heavy))
                    .foregroundStyle(skin.style == .dark ? Color.black.opacity(0.75) : skin.accent.deep)
                    .opacity(size >= 12 ? 1 : 0)
            } else if m.stage == "now" {
                Circle().stroke(skin.key, lineWidth: max(1.5, size * 0.16))
                Circle().fill(skin.key).frame(width: size * 0.35, height: size * 0.35)
            } else {
                Circle().stroke(Color.white.opacity(0.3), lineWidth: 1.2)
            }
        }
        .frame(width: size, height: size)
    }
}

/// 中号右边：竖着的时间线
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
                            .opacity(skin.dim * 0.9)
                    }
                    Spacer(minLength: 2)
                    Text(status(m))
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(m.cooked || m.stage == "now" ? skin.key : .white.opacity(skin.dim))
                }
                if i < meals.count - 1 {
                    Rectangle()
                        .fill(Color.white.opacity(0.16))
                        .frame(width: 1.2, height: 9)
                        .padding(.leading, 6.4)
                }
            }
        }
    }

    private func status(_ m: CookerMeal) -> String {
        if m.cooked { return "已煮" }
        switch m.stage {
        case "now": return "还没煮"
        case "past": return "没煮"
        default: return "未到"
        }
    }
}

struct CookerBackground: View {
    fileprivate let skin: Skin
    var body: some View {
        ZStack {
            if skin.style == .dark {
                LinearGradient(colors: [Color(red: 0.10, green: 0.105, blue: 0.13), Color(red: 0.025, green: 0.03, blue: 0.045)],
                               startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [skin.accent.color.opacity(0.42), .clear], center: .topLeading, startRadius: 0, endRadius: 190)
                RadialGradient(colors: [skin.accent.color.opacity(0.14), .clear], center: .bottomTrailing, startRadius: 0, endRadius: 160)
            } else {
                LinearGradient(colors: [skin.accent.color, skin.accent.deep], startPoint: .topLeading, endPoint: .bottomTrailing)
                RadialGradient(colors: [.white.opacity(0.28), .clear], center: .topLeading, startRadius: 0, endRadius: 170)
            }
            Image(systemName: skin.deco)
                .font(.system(size: 110, weight: .bold))
                .foregroundStyle(skin.style == .dark ? skin.accent.color.opacity(0.06) : .white.opacity(0.09))
                .rotationEffect(.degrees(-14))
                .offset(x: 58, y: 44)
        }
    }
}

struct CookerSmallView: View {
    let e: CookerEntry
    var body: some View {
        let skin = Skin(e)
        VStack(alignment: .leading, spacing: 0) {
            HeaderRow(e: e, skin: skin)
            Spacer(minLength: 6)
            Text(headline(e))
                .font(.system(size: 30, weight: .bold, design: .rounded))
                .minimumScaleFactor(0.7)
                .lineLimit(1)
            keyLine(e, big: false)
                .foregroundStyle(skin.key)
                .lineLimit(e.status == nil ? 4 : 1)
                .minimumScaleFactor(0.75)
                .padding(.top, 1)
            if let meals = e.status?.meals, !meals.isEmpty {
                Spacer(minLength: 8)
                MealDots(meals: meals, skin: skin)
            }
        }
        .foregroundStyle(.white)
        .padding(16)
        .tapToRefresh()
        .containerBackground(for: .widget) { CookerBackground(skin: skin) }
    }
}

struct CookerMediumView: View {
    let e: CookerEntry
    var body: some View {
        let skin = Skin(e)
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 0) {
                HeaderRow(e: e, skin: skin)
                Spacer(minLength: 6)
                Text(headline(e))
                    .font(.system(size: 34, weight: .bold, design: .rounded))
                    .minimumScaleFactor(0.7)
                    .lineLimit(1)
                keyLine(e, big: true)
                    .foregroundStyle(skin.key)
                    .lineLimit(e.status == nil ? 4 : 1)
                    .minimumScaleFactor(0.75)
                    .padding(.top, 2)
                if let st = e.status, st.code == 5, let d = precookDetail(st) {
                    Text(d)
                        .font(.system(size: 10.5, weight: .medium))
                        .opacity(skin.dim + 0.1)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .padding(.top, 3)
                } else if let st = e.status, st.online, st.code == 2 || st.code == 3 || st.code == 5, !st.today.isEmpty {
                    Text("今天煮过 " + st.today.suffix(3).joined(separator: " · "))
                        .font(.system(size: 10.5, weight: .medium))
                        .opacity(skin.dim + 0.1)
                        .padding(.top, 3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if let meals = e.status?.meals, !meals.isEmpty {
                Rectangle()
                    .fill(LinearGradient(colors: [.white.opacity(0), .white.opacity(0.18), .white.opacity(0)],
                                         startPoint: .top, endPoint: .bottom))
                    .frame(width: 0.8)
                    .padding(.vertical, 4)
                MealTimeline(meals: meals, skin: skin)
                    .frame(width: 128)
            }
        }
        .foregroundStyle(.white)
        .padding(16)
        .tapToRefresh()
        .containerBackground(for: .widget) { CookerBackground(skin: skin) }
    }
}

struct CookerAccessoryView: View {
    @Environment(\.widgetFamily) private var family
    let e: CookerEntry
    var body: some View {
        let skin = Skin(e)
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 1) {
                    Image(systemName: skin.icon).font(.system(size: 15, weight: .bold))
                    Text(short).font(.system(size: 11, weight: .bold)).minimumScaleFactor(0.7)
                }
            }
            .tapToRefresh()
            .containerBackground(for: .widget) { Color.clear }
        default:
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Image(systemName: skin.icon)
                    Text((e.status?.name ?? "电饭锅") + " · " + headline(e)).fontWeight(.bold)
                }
                .font(.headline)
                keyLine(e, big: false)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .tapToRefresh()
            .containerBackground(for: .widget) { Color.clear }
        }
    }

    private var short: String {
        guard let st = e.status, st.online else { return "离线" }
        switch st.code {
        case 2: return "煮饭"
        case 3: return "好了"
        case 5: return "预约"
        default: return "空闲"
        }
    }
}

struct CookerWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let e: CookerEntry
    var body: some View {
        switch family {
        case .systemMedium: CookerMediumView(e: e)
        case .accessoryCircular, .accessoryRectangular: CookerAccessoryView(e: e)
        default: CookerSmallView(e: e)
        }
    }
}

struct CookerWidget: Widget {
    static let kind = "CookerWidget"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: Self.kind, provider: CookerProvider()) { e in
            CookerWidgetView(e: e)
        }
        .configurationDisplayName("电饭锅")
        .description("看电饭锅在煮饭、保温还是空闲，今天每顿煮了没。点一下刷新。")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular])
        .contentMarginsDisabled()
    }
}

@main
struct RouterKeeperWidgets: WidgetBundle {
    var body: some Widget { CookerWidget() }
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
