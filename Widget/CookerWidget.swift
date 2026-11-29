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

enum RefreshEvery: String, AppEnum {
    case m5, m10, m15, m30, m60

    static var typeDisplayRepresentation: TypeDisplayRepresentation = "刷新间隔"
    static var caseDisplayRepresentations: [RefreshEvery: DisplayRepresentation] = [
        .m5: "5 分钟", .m10: "10 分钟", .m15: "15 分钟", .m30: "30 分钟", .m60: "1 小时",
    ]

    var minutes: Double {
        switch self {
        case .m5: return 5
        case .m10: return 10
        case .m15: return 15
        case .m30: return 30
        case .m60: return 60
        }
    }
}

/// 长按小组件 →「编辑小组件」里能改
struct CookerConfigIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "电饭锅"
    static var description = IntentDescription("设置自动刷新的间隔。点小组件随时手动刷新。")

    @Parameter(title: "煮饭、预约时多久刷新", default: .m5)
    var busyEvery: RefreshEvery

    @Parameter(title: "其它时候多久刷新", default: .m30)
    var idleEvery: RefreshEvery
}

// MARK: - 数据

struct CookerEntry: TimelineEntry {
    let date: Date
    let status: CookerStatus?
    let since: Date?          // 开始煮 / 开始保温的时间（用来让计时自己走）
    let stale: Bool           // 这次没连上，显示的是上次的
    let note: String?         // 没法显示状态时的提示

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

struct CookerProvider: AppIntentTimelineProvider {
    private let cacheKey = "cookerWidgetCache"

    func placeholder(in context: Context) -> CookerEntry { .placeholder }

    func snapshot(for configuration: CookerConfigIntent, in context: Context) async -> CookerEntry {
        if context.isPreview { return .placeholder }
        return await fetchWithDeadline(12)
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

    func timeline(for configuration: CookerConfigIntent, in context: Context) async -> Timeline<CookerEntry> {
        WidgetDiag.save(ok: true, msg: "开始取数据…")
        let e = await fetchWithDeadline(15)
        // 煮饭中 / 预约中用「煮饭时」的间隔，其它时候用「其它时候」的间隔（系统按电量可能再往后推）
        let busy = e.status?.code == 2 || e.status?.code == 5
        var mins = busy ? configuration.busyEvery.minutes : configuration.idleEvery.minutes
        if e.stale { mins = min(mins, 10) }
        return Timeline(entries: [e], policy: .after(Date().addingTimeInterval(mins * 60)))
    }

    private func fetch() async -> CookerEntry {
        guard let s = SharedConn.load(), !s.host.isEmpty, !s.token.isEmpty else {
            WidgetDiag.save(ok: false, msg: "读不到连接设置（App Group 和共享剪贴板都没拿到）")
            return CookerEntry(date: Date(), status: nil, since: nil, stale: false, note: "打开一次路由管家")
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

private struct Look {
    let colors: [Color]
    let icon: String
    let deco: String

    init(_ e: CookerEntry) {
        guard let st = e.status, st.online else {
            colors = [Color(red: 0.36, green: 0.37, blue: 0.42), Color(red: 0.17, green: 0.18, blue: 0.22)]
            icon = "wifi.slash"; deco = "fork.knife"; return
        }
        switch st.code {
        case 2:
            colors = [Color(red: 1.00, green: 0.62, blue: 0.22), Color(red: 0.93, green: 0.27, blue: 0.33)]
            icon = "flame.fill"; deco = "flame.fill"
        case 3:
            colors = [Color(red: 0.22, green: 0.80, blue: 0.58), Color(red: 0.07, green: 0.48, blue: 0.58)]
            icon = "checkmark"; deco = "thermometer.medium"
        case 5:
            colors = [Color(red: 0.42, green: 0.62, blue: 1.00), Color(red: 0.44, green: 0.32, blue: 0.92)]
            icon = "clock.fill"; deco = "clock.fill"
        default:
            colors = [Color(red: 0.28, green: 0.30, blue: 0.40), Color(red: 0.12, green: 0.13, blue: 0.20)]
            icon = "fork.knife"; deco = "fork.knife"
        }
    }
}

private func headline(_ e: CookerEntry) -> String {
    guard let st = e.status else { return "电饭锅" }
    if !st.online { return "连不上" }
    if st.code == 3 { return "饭好了" }
    return st.state
}

/// 状态下面那一行：计时 / 预约 / 今天煮过
@ViewBuilder private func detailLine(_ e: CookerEntry) -> some View {
    if let st = e.status {
        if st.online, let since = e.since, st.code == 2 || st.code == 3 {
            HStack(spacing: 3) {
                Text(st.code == 2 ? "已煮" : "保温")
                Text(since, style: .timer).monospacedDigit()
            }
        } else if st.online, st.code == 5, let p = st.precook, !p.isEmpty {
            Text(p).lineLimit(2)
        } else if !st.online {
            Text("可能断电或断网")
        } else {
            Text(st.today.isEmpty ? "今天还没煮" : "今天煮过 " + st.today.suffix(2).joined(separator: "、"))
        }
    } else {
        Text(e.note ?? "")
    }
}

/// 左边那块：图标、状态、计时（小号和中号共用）
struct CookerMainBlock: View {
    let e: CookerEntry
    var body: some View {
        let look = Look(e)
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Image(systemName: look.icon)
                    .font(.system(size: 14, weight: .bold))
                    .frame(width: 30, height: 30)
                    .background(.white.opacity(0.22), in: Circle())
                Spacer()
                if e.stale { Image(systemName: "exclamationmark.icloud").font(.caption2).opacity(0.8) }
                Text(e.date, style: .time).font(.caption2.weight(.medium)).opacity(0.75)
            }
            Spacer(minLength: 4)
            Text(e.status?.name ?? "电饭锅").font(.caption.weight(.semibold)).opacity(0.8)
            Text(headline(e))
                .font(.system(size: 26, weight: .heavy, design: .rounded))
                .minimumScaleFactor(0.7)
                .lineLimit(1)
            detailLine(e)
                .font(.caption.weight(.semibold))
                .opacity(0.9)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .padding(.top, 1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .foregroundStyle(.white)
    }
}

struct CookerSmallView: View {
    let e: CookerEntry
    var body: some View {
        CookerMainBlock(e: e)
            .padding(15)
            .tapToRefresh()
            .containerBackground(for: .widget) { CookerBackground(look: Look(e)) }
    }
}

struct CookerMediumView: View {
    let e: CookerEntry
    var body: some View {
        HStack(spacing: 14) {
            CookerMainBlock(e: e)
            VStack(alignment: .leading, spacing: 7) {
                if let meals = e.status?.meals, !meals.isEmpty {
                    ForEach(meals, id: \.self) { m in mealRow(m) }
                } else {
                    Text(e.note ?? "").font(.caption).opacity(0.85)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background(.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .foregroundStyle(.white)
        }
        .padding(15)
        .tapToRefresh()
        .containerBackground(for: .widget) { CookerBackground(look: Look(e)) }
    }

    private func mealRow(_ m: CookerMeal) -> some View {
        let (sym, text): (String, String) = {
            if m.cooked { return ("checkmark.circle.fill", "煮过了") }
            switch m.stage {
            case "now": return ("exclamationmark.circle.fill", "还没煮")
            case "past": return ("minus.circle", "没煮")
            default: return ("circle", m.from)
            }
        }()
        return HStack(spacing: 6) {
            Image(systemName: sym).font(.system(size: 13, weight: .bold))
                .opacity(m.cooked || m.stage == "now" ? 1 : 0.6)
            Text(m.name).font(.subheadline.weight(.bold))
            Spacer(minLength: 2)
            Text(text).font(.caption.weight(.semibold)).opacity(0.85)
        }
        .padding(.horizontal, 2)
    }
}

struct CookerBackground: View {
    fileprivate let look: Look
    var body: some View {
        ZStack {
            LinearGradient(colors: look.colors, startPoint: .topLeading, endPoint: .bottomTrailing)
            RadialGradient(colors: [.white.opacity(0.25), .clear], center: .topLeading, startRadius: 0, endRadius: 140)
            Image(systemName: look.deco)
                .font(.system(size: 96, weight: .bold))
                .foregroundStyle(.white.opacity(0.10))
                .rotationEffect(.degrees(-12))
                .offset(x: 52, y: 38)
        }
    }
}

struct CookerAccessoryView: View {
    @Environment(\.widgetFamily) private var family
    let e: CookerEntry
    var body: some View {
        let look = Look(e)
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 1) {
                    Image(systemName: look.icon).font(.system(size: 15, weight: .bold))
                    Text(short).font(.system(size: 11, weight: .bold)).minimumScaleFactor(0.7)
                }
            }
            .tapToRefresh()
            .containerBackground(for: .widget) { Color.clear }
        default:
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Image(systemName: look.icon)
                    Text((e.status?.name ?? "电饭锅") + " · " + headline(e)).fontWeight(.bold)
                }
                .font(.headline)
                detailLine(e).font(.subheadline)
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
        AppIntentConfiguration(kind: Self.kind, intent: CookerConfigIntent.self, provider: CookerProvider()) { e in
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
