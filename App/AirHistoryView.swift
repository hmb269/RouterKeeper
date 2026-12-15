import SwiftUI
import Charts

/// 空气历史：路由器每分钟记一个平均值，留 3 天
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
                chart
                    .frame(height: 230)
                    .padding(.vertical, 6)
            } header: {
                Text(rangeTitle)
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
                    Text("最早的记录：\(Date(timeIntervalSince1970: f).formatted(date: .abbreviated, time: .shortened))")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            let dom = yDomain
            let lo = dom.0, hi = dom.1
            let c = metric.colors
            Chart {
                ForEach(points) { p in
                    AreaMark(x: .value("时间", p.t), yStart: .value("底", lo), yEnd: .value(metric.title, p.v))
                        .foregroundStyle(LinearGradient(colors: [c.0.opacity(0.35), c.1.opacity(0.02)], startPoint: .top, endPoint: .bottom))
                        .interpolationMethod(.monotone)
                    LineMark(x: .value("时间", p.t), y: .value(metric.title, p.v))
                        .foregroundStyle(c.0)
                        .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                        .interpolationMethod(.monotone)
                }
                if let w = metric.warnLine, w <= hi {
                    RuleMark(y: .value("注意", w))
                        .foregroundStyle(AirTone.warn.color.opacity(0.8))
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                        .annotation(position: .top, alignment: .trailing) {
                            Text(metric.format(w)).font(.caption2.weight(.semibold)).foregroundStyle(AirTone.warn.color)
                        }
                }
                if let p = picked {
                    RuleMark(x: .value("选中", p.t))
                        .foregroundStyle(Color.secondary.opacity(0.6))
                        .annotation(position: .top, spacing: 2, overflowResolution: .init(x: .fit(to: .chart), y: .disabled)) {
                            bubble(p)
                        }
                    PointMark(x: .value("选中", p.t), y: .value(metric.title, p.v))
                        .foregroundStyle(metric.level(p.v).1.color)
                        .symbolSize(60)
                }
            }
            .chartYScale(domain: lo...hi)
            .chartXSelection(value: $sel)
            .chartXAxis {
                AxisMarks(values: .automatic(desiredCount: 5)) { _ in
                    AxisGridLine()
                    AxisValueLabel(format: longSpan ? Date.FormatStyle.dateTime.day().hour() : Date.FormatStyle.dateTime.hour().minute())
                }
            }
            .opacity(loading ? 0.5 : 1)
        }
    }

    private func bubble(_ p: AirPoint) -> some View {
        let lv = metric.level(p.v)
        return VStack(spacing: 1) {
            Text(p.t.formatted(date: longSpan ? .abbreviated : .omitted, time: .shortened))
                .font(.caption2).foregroundStyle(.secondary)
            HStack(spacing: 4) {
                Text(metric.format(p.v) + metric.unitShort).font(.callout.weight(.bold).monospacedDigit())
                Text(lv.0).font(.caption2.weight(.semibold)).foregroundStyle(lv.1.color)
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(.regularMaterial))
    }

    /// 手指按住的位置最近的点
    private var picked: AirPoint? {
        guard let sel, !points.isEmpty else { return nil }
        return points.min { abs($0.t.timeIntervalSince(sel)) < abs($1.t.timeIntervalSince(sel)) }
    }

    private var longSpan: Bool {
        guard let d = data else { return false }
        return d.to - d.from > 86400
    }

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
        guard let d = data else { return " " }
        let a = Date(timeIntervalSince1970: d.from), b = Date(timeIntervalSince1970: d.to)
        let f = Date.FormatStyle().month().day().hour().minute()
        let sameDay = Calendar.current.isDate(a, inSameDayAs: b)
        return sameDay
            ? "\(a.formatted(f)) – \(b.formatted(date: .omitted, time: .shortened))"
            : "\(a.formatted(f)) – \(b.formatted(f))"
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
        return Section("统计") {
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
                Text(t.formatted(date: longSpan ? .abbreviated : .omitted, time: .shortened))
                    .font(.caption).foregroundStyle(.secondary)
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
                    Text(p.t.formatted(date: longSpan ? .abbreviated : .omitted, time: .shortened))
                        .font(.callout.monospacedDigit()).foregroundStyle(.secondary)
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
                Text("这段时间比较长，每个点是几分钟的平均值。想看逐分钟的，把时间范围缩短到 8 小时以内。")
            }
        }
    }

    private func dur(_ s: Double) -> String {
        let m = Int((s / 60).rounded())
        return m >= 60 ? "\(m / 60) 小时 \(m % 60) 分钟" : "\(max(1, m)) 分钟"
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
            data = try await api.get("air.hist", ["from": Int(a.timeIntervalSince1970), "to": Int(b.timeIntervalSince1970), "max": 500],
                                     as: AirHist.self, timeout: 20)
            err = nil
        } catch {
            err = error.localizedDescription
        }
    }
}
