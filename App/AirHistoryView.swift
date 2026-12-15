import SwiftUI
import Charts

/// 空气历史：路由器每分钟记一个平均值，留 3 天
/// 图：左右拖动看前后、双指缩放（最细 10 分钟一屏）、长按看某个时间点
struct AirHistoryView: View {
    @EnvironmentObject var api: RouterAPI
    @State var metric: AirMetric

    enum Span: String, CaseIterable, Identifiable {
        case h1 = "1 小时", h6 = "6 小时", h24 = "24 小时", d2 = "2 天", custom = "自定义"
        var id: String { rawValue }
        var seconds: TimeInterval {
            switch self {
            case .h1: return 3600
            case .h6: return 6 * 3600
            case .h24: return 86400
            case .d2: return 2 * 86400
            case .custom: return 0
            }
        }
        /// 刚打开时一屏显示多长（剩下的左右拖）
        var window: TimeInterval {
            switch self {
            case .h1, .custom: return 0          // 0 = 整段
            case .h6: return 2 * 3600
            case .h24: return 3 * 3600
            case .d2: return 6 * 3600
            }
        }
    }

    @State private var span: Span = .h6
    @State private var day = Calendar.current.startOfDay(for: Date())
    @State private var fromTime = AirHistoryView.clock(6, 30)
    @State private var toTime = AirHistoryView.clock(7, 0)
    @State private var data: AirHist?
    @State private var loading = false
    @State private var err: String?
    @State private var sel: Date?
    @State private var showAll = false

    // 缩放和拖动
    @State private var visible: TimeInterval = 3600        // 一屏显示多少秒
    @State private var pinchBase: TimeInterval?
    @State private var scrollX = Date()                    // 一屏最左边的时间

    private static let minWindow: TimeInterval = 600       // 最多放大到一屏 10 分钟

    private static func clock(_ h: Int, _ m: Int) -> Date {
        Calendar.current.date(bySettingHour: h, minute: m, second: 0, of: Date()) ?? Date()
    }

    private var oldestDay: Date {
        Calendar.current.date(byAdding: .day, value: -2, to: Calendar.current.startOfDay(for: Date())) ?? Date()
    }

    /// 自定义：日期 + 几点到几点（结束早于开始 = 跨到第二天）
    private var customRange: (Date, Date) {
        let cal = Calendar.current
        func on(_ t: Date) -> Date {
            let c = cal.dateComponents([.hour, .minute], from: t)
            return cal.date(bySettingHour: c.hour ?? 0, minute: c.minute ?? 0, second: 0, of: day) ?? day
        }
        let a = on(fromTime)
        var b = on(toTime)
        if b <= a { b = cal.date(byAdding: .day, value: 1, to: b) ?? b }
        return (a, b)
    }

    private var points: [AirPoint] { data?.series(metric) ?? [] }

    private var rangeStart: Date { Date(timeIntervalSince1970: data?.from ?? Date().timeIntervalSince1970 - 3600) }
    private var rangeEnd: Date { Date(timeIntervalSince1970: data?.to ?? Date().timeIntervalSince1970) }
    private var fullLength: TimeInterval { max(Self.minWindow, rangeEnd.timeIntervalSince(rangeStart)) }

    var body: some View {
        Form {
            Section {
                Picker("指标", selection: $metric) {
                    ForEach(AirMetric.allCases) { m in Text(m.title).tag(m) }
                }
                .pickerStyle(.segmented)
                Picker("时间", selection: $span) {
                    ForEach(Span.allCases) { s in Text(s.rawValue).tag(s) }
                }
                .pickerStyle(.segmented)
                if span == .custom {
                    DatePicker("日期", selection: $day, in: oldestDay...Date(), displayedComponents: .date)
                    DatePicker("从", selection: $fromTime, displayedComponents: .hourAndMinute)
                    DatePicker("到", selection: $toTime, displayedComponents: .hourAndMinute)
                    Button {
                        Task { await load() }
                    } label: {
                        Label("查询", systemImage: "magnifyingglass")
                    }
                    .disabled(loading)
                }
            } footer: {
                Text("路由器每分钟记一个平均值，保留最近 3 天（今天、昨天、前天）。")
            }

            Section {
                readout
                chart
                    .frame(height: 230)
                    .padding(.vertical, 4)
                zoomBar
            } header: {
                Text(rangeTitle)
            } footer: {
                Text("左右拖动看前后，双指捏合放大缩小，长按图上某一处看那一分钟的数值。")
            }

            if !points.isEmpty {
                statsSection
                listSection
            }
        }
        .navigationTitle("\(metric.title) 历史")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .onChange(of: span) { _, s in
            if s != .custom { Task { await load() } }
        }
        .onChange(of: metric) { _, _ in sel = nil }
    }

    // MARK: 图上方的读数条（固定在图外面，不会挡住曲线）

    private var readout: some View {
        let p = picked ?? (sel == nil ? visibleLast : nil)
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let p {
                let lv = metric.level(p.v)
                Text(metric.format(p.v) + metric.unitShort)
                    .font(.title2.weight(.bold).monospacedDigit())
                Text(lv.0).font(.subheadline.weight(.semibold)).foregroundStyle(lv.1.color)
                Spacer()
                Text((picked == nil ? "最新 " : "") + tf(p.t, day: longSpan))
                    .font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
            } else {
                Text("--").font(.title2.weight(.bold))
                Spacer()
            }
        }
        .frame(height: 30)
    }

    /// 当前这一屏最右边的点（没在长按时显示它）
    private var visibleLast: AirPoint? {
        let end = scrollX.addingTimeInterval(visible)
        return points.last(where: { $0.t <= end }) ?? points.last
    }

    // MARK: 图

    @ViewBuilder private var chart: some View {
        if let err {
            Label(err, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if data == nil || (loading && points.isEmpty) {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if points.isEmpty {
            VStack(spacing: 6) {
                Image(systemName: "chart.xyaxis.line").font(.title2).foregroundStyle(.secondary)
                Text("这段时间没有数据").foregroundStyle(.secondary)
                if let f = data?.first {
                    Text("最早的记录：\(tf(Date(timeIntervalSince1970: f), day: true))")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            let dom = yDomain
            let lo = dom.0, hi = dom.1
            let c = metric.colors
            let smooth = points.count <= 600
            Chart {
                ForEach(points) { p in
                    AreaMark(x: .value("时间", p.t), yStart: .value("底", lo), yEnd: .value(metric.title, p.v))
                        .foregroundStyle(LinearGradient(colors: [c.0.opacity(0.35), c.1.opacity(0.02)], startPoint: .top, endPoint: .bottom))
                        .interpolationMethod(smooth ? .monotone : .linear)
                    LineMark(x: .value("时间", p.t), y: .value(metric.title, p.v))
                        .foregroundStyle(c.0)
                        .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                        .interpolationMethod(smooth ? .monotone : .linear)
                }
                if let w = metric.warnLine, w <= hi {
                    RuleMark(y: .value("注意", w))
                        .foregroundStyle(AirTone.warn.color.opacity(0.8))
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                }
                if let p = picked {
                    RuleMark(x: .value("选中", p.t))
                        .foregroundStyle(Color.secondary.opacity(0.6))
                    PointMark(x: .value("选中", p.t), y: .value(metric.title, p.v))
                        .foregroundStyle(metric.level(p.v).1.color)
                        .symbolSize(70)
                }
            }
            .chartXScale(domain: rangeStart...rangeEnd)
            .chartYScale(domain: lo...hi)
            .chartScrollableAxes(.horizontal)
            .chartXVisibleDomain(length: visible)
            .chartScrollPosition(x: $scrollX)
            .chartXSelection(value: $sel)
            .chartXAxis {
                AxisMarks(values: .automatic(desiredCount: 4)) { v in
                    AxisGridLine()
                    AxisValueLabel {
                        if let d = v.as(Date.self) {
                            Text(axisText(d))
                        }
                    }
                }
            }
            .simultaneousGesture(
                MagnifyGesture()
                    .onChanged { g in
                        if pinchBase == nil { pinchBase = visible }
                        zoom(to: (pinchBase ?? visible) / max(0.2, g.magnification))
                    }
                    .onEnded { _ in pinchBase = nil }
            )
            .opacity(loading ? 0.5 : 1)
        }
    }

    // MARK: 缩放按钮

    private var zoomBar: some View {
        HStack(spacing: 14) {
            Button { zoom(to: visible * 2) } label: { Image(systemName: "minus.magnifyingglass") }
                .disabled(visible >= fullLength)
            Button { zoom(to: visible / 2) } label: { Image(systemName: "plus.magnifyingglass") }
                .disabled(visible <= Self.minWindow)
            Text("一屏 " + durShort(visible)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            Spacer()
            if visible < fullLength {
                Button("看全部") { zoom(to: fullLength) }.font(.caption.weight(.semibold))
            }
            Button("最新") { scrollX = rangeEnd.addingTimeInterval(-visible) }.font(.caption.weight(.semibold))
                .disabled(visible >= fullLength)
        }
        .buttonStyle(.borderless)
        .font(.title3)
    }

    /// 以当前一屏的中间为中心缩放
    private func zoom(to newLength: TimeInterval) {
        let len = min(fullLength, max(Self.minWindow, newLength))
        let center = scrollX.addingTimeInterval(visible / 2)
        visible = len
        var x = center.addingTimeInterval(-len / 2)
        if x < rangeStart { x = rangeStart }
        if x.addingTimeInterval(len) > rangeEnd { x = rangeEnd.addingTimeInterval(-len) }
        scrollX = x
    }

    /// 手指按住的位置最近的点
    private var picked: AirPoint? {
        guard let sel, !points.isEmpty else { return nil }
        return points.min { abs($0.t.timeIntervalSince(sel)) < abs($1.t.timeIntervalSince(sel)) }
    }

    private var longSpan: Bool { fullLength > 86400 || !Calendar.current.isDate(rangeStart, inSameDayAs: rangeEnd) }

    private var yDomain: (Double, Double) {
        let vs = points.map(\.v)
        let mn = vs.min() ?? 0, mx = vs.max() ?? 1
        switch metric {
        case .temp, .hum:
            let pad = max(1, (mx - mn) * 0.2)
            return ((mn - pad).rounded(.down), (mx + pad).rounded(.up))
        default:
            return (0, max(mx * 1.15, metric == .co2 ? 1000 : metric == .tvoc ? 100 : 20))
        }
    }

    private var rangeTitle: String {
        guard data != nil else { return " " }
        let sameDay = Calendar.current.isDate(rangeStart, inSameDayAs: rangeEnd)
        return "\(tf(rangeStart, day: true)) – \(tf(rangeEnd, day: !sameDay))"
    }

    // MARK: 时间格式（固定中文，不跟系统语言走）

    private static let fmtDay: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日 HH:mm"
        return f
    }()
    private static let fmtTime: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "HH:mm"
        return f
    }()
    private static let fmtAxisDay: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "d日 HH:mm"
        return f
    }()

    private func tf(_ d: Date, day: Bool) -> String {
        (day ? Self.fmtDay : Self.fmtTime).string(from: d)
    }

    /// 坐标轴：跨天且一屏超过 12 小时才带日期
    private func axisText(_ d: Date) -> String {
        (longSpan && visible > 12 * 3600 ? Self.fmtAxisDay : Self.fmtTime).string(from: d)
    }

    // MARK: 统计和明细

    private var statsSection: some View {
        let vs = points.map(\.v)
        let avg = vs.reduce(0, +) / Double(vs.count)
        let mx = points.max { $0.v < $1.v }!
        let mn = points.min { $0.v < $1.v }!
        let step = Double(data?.step ?? 60)
        let bucket = points.count > 1 ? max(step, points[1].t.timeIntervalSince(points[0].t)) : step
        let over = metric.warnLine.map { w in points.filter { $0.v >= w }.count } ?? 0
        return Section("统计（整段时间）") {
            statRow("平均", avg, nil)
            statRow("最高", mx.v, mx.t)
            statRow("最低", mn.v, mn.t)
            if let w = metric.warnLine {
                HStack {
                    Text("超过 \(metric.format(w))\(metric.unitShort)")
                    Spacer()
                    Text(over == 0 ? "没有" : "约 \(dur(Double(over) * bucket))")
                        .font(.body.monospacedDigit().weight(.semibold))
                        .foregroundStyle(over == 0 ? AirTone.good.color : AirTone.warn.color)
                }
            }
        }
    }

    private func statRow(_ title: String, _ v: Double, _ t: Date?) -> some View {
        let lv = metric.level(v)
        return HStack {
            Text(title)
            if let t {
                Text(tf(t, day: longSpan)).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Text(metric.format(v) + metric.unitShort).font(.body.monospacedDigit().weight(.semibold))
            Text(lv.0).font(.caption.weight(.semibold)).foregroundStyle(lv.1.color)
                .frame(width: 58, alignment: .trailing)
        }
    }

    @ViewBuilder private var listSection: some View {
        let rows = Array(points.reversed())
        let limit = showAll ? rows.count : min(rows.count, 60)
        Section {
            ForEach(rows.prefix(limit)) { p in
                let lv = metric.level(p.v)
                HStack {
                    Text(tf(p.t, day: longSpan)).font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                    Spacer()
                    Text(metric.format(p.v) + metric.unitShort).font(.callout.monospacedDigit().weight(.semibold))
                    Text(lv.0).font(.caption.weight(.semibold)).foregroundStyle(lv.1.color)
                        .frame(width: 58, alignment: .trailing)
                }
            }
            if rows.count > limit {
                Button("显示全部 \(rows.count) 条") { showAll = true }
            }
        } header: {
            Text("明细（新的在上）")
        } footer: {
            if let d = data, let raw = d.raw, raw > points.count {
                Text("这段时间比较长，每个点是 \(max(2, raw / max(1, points.count))) 分钟左右的平均值。想看逐分钟的，选 24 小时以内的范围。")
            }
        }
    }

    private func dur(_ s: Double) -> String {
        let m = Int((s / 60).rounded())
        return m >= 60 ? "\(m / 60) 小时 \(m % 60) 分钟" : "\(max(1, m)) 分钟"
    }

    private func durShort(_ s: TimeInterval) -> String {
        let m = Int((s / 60).rounded())
        if m < 60 { return "\(m) 分钟" }
        if m % 60 == 0 { return "\(m / 60) 小时" }
        return String(format: "%.1f 小时", Double(m) / 60)
    }

    // MARK: 取数据

    private func load() async {
        let r: (Date, Date) = span == .custom ? customRange : (Date().addingTimeInterval(-span.seconds), Date())
        let a = r.0, b = r.1
        loading = true
        defer { loading = false }
        showAll = false
        sel = nil
        do {
            // 最多 2000 个点：24 小时以内都是逐分钟的原始数据
            let d = try await api.get("air.hist", ["from": Int(a.timeIntervalSince1970), "to": Int(b.timeIntervalSince1970), "max": 2000],
                                      as: AirHist.self, timeout: 25)
            data = d
            err = nil
            let full = max(Self.minWindow, d.to - d.from)
            visible = span.window > 0 ? min(full, span.window) : full
            scrollX = Date(timeIntervalSince1970: d.to - visible)
        } catch {
            err = error.localizedDescription
        }
    }
}
