import SwiftUI
import Charts

/// 路由器「内存与运行状态」：路由管家自己的内存曲线、整机内存、占内存最多的程序、超限自动重启的记录
struct RouterMemView: View {
    @EnvironmentObject var api: RouterAPI

    struct Mem: Decodable {
        struct Router: Decodable {
            var total: Int
            var avail: Int
            var procs: [[Val]]
            var uptime: Int
        }
        var rss: Int
        var limit: Int
        var run: Int
        var threads: Int
        var threadNames: [String]?
        var hist: [[Int]]
        var lastDump: String?
        var router: Router?
        var top: [[Val]]?
        var big: [[Val]]?
        var tracing: Bool?
        var traceSince: Int?
        var trace: [[Val]]?
        var traceTotal: Int?
        var traceAge: Int?
        var traceSecs: Int?
        var traceBusy: Bool?
        var traceErr: String?
        var restarting: Bool?
        var prevBox: PrevBox?
    }

    /// 黑匣子：路由器整机重启前最后的内存记录
    struct PrevBox: Decodable {
        var pts: [[Int]]
        var end: Double
        var boot: Double
        var gap: Int
        var ver: String?
    }

    /// 后端发来的 [名字, 数字] 这种混合数组
    enum Val: Decodable {
        case s(String), i(Int)
        init(from d: Decoder) throws {
            let c = try d.singleValueContainer()
            if let i = try? c.decode(Int.self) { self = .i(i) } else { self = .s((try? c.decode(String.self)) ?? "") }
        }
        var str: String { if case .s(let v) = self { return v }; if case .i(let v) = self { return "\(v)" }; return "" }
        var int: Int { if case .i(let v) = self { return v }; return 0 }
    }

    struct Pt: Identifiable { let t: Date; let mb: Int; var id: Date { t } }

    @State private var m: Mem?
    @State private var err: String?
    @State private var analyzing = false
    @State private var showThreads = false
    @State private var note: String?
    @State private var m0: Mem?
    @State private var traceWaiting = false
    @State private var traceMsg: String?

    private var points: [Pt] { (m?.hist ?? []).compactMap { $0.count >= 2 ? Pt(t: Date(timeIntervalSince1970: Double($0[0])), mb: $0[1]) : nil } }

    var body: some View {
        Form {
            if let err {
                Section { Label(err, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange) }
            }
            if let m {
                Section {
                    gauge(title: "路由管家", used: m.rss, max: m.limit, unit: "MB", note: "上限 \(m.limit) MB")
                    if let r = m.router, r.total > 0 {
                        gauge(title: "整个路由器", used: r.total - r.avail, max: r.total, unit: "MB", note: "还剩 \(r.avail) MB")
                    }
                    row("路由管家已运行", dur(m.run))
                    if let r = m.router { row("路由器已开机", dur(r.uptime)) }
                    Button {
                        showThreads.toggle()
                    } label: {
                        HStack {
                            Text("线程").foregroundStyle(.primary)
                            Spacer()
                            Text("\(m.threads) 个").foregroundStyle(.secondary).monospacedDigit()
                            Image(systemName: showThreads ? "chevron.up" : "chevron.down").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    if showThreads, let names = m.threadNames {
                        Text(names.joined(separator: "\n")).font(.caption.monospaced()).foregroundStyle(.secondary)
                    }
                } header: {
                    Text("现在")
                } footer: {
                    Text("路由管家超过上限时，会先记下是什么占的内存，再只重启它自己，不会拖垮整个路由器，同时推送提醒。")
                }

                Section {
                    if points.count < 2 {
                        Text("每 5 分钟记一个点，过一会儿再来看。").foregroundStyle(.secondary).font(.callout)
                    } else {
                        chart(m).frame(height: 200).padding(.vertical, 6)
                    }
                } header: {
                    Text("路由管家内存（最近 12 小时）")
                } footer: {
                    Text("服务重启后曲线从头开始。一直往上走、不回落，就说明有东西在漏内存。")
                }

                if let procs = m.router?.procs, !procs.isEmpty {
                    Section("占内存最多的程序") {
                        ForEach(Array(procs.enumerated()), id: \.offset) { _, p in
                            row(p.first?.str ?? "", "\(p.count > 1 ? p[1].int : 0) MB")
                        }
                    }
                }

                Section {
                    Button {
                        Task { await load(detail: true) }
                    } label: {
                        HStack {
                            Label("分析路由管家里是什么占的内存", systemImage: "magnifyingglass")
                            Spacer()
                            if analyzing { ProgressView() }
                        }
                    }
                    .disabled(analyzing)
                    if let top = m.top {
                        ForEach(Array(top.enumerated()), id: \.offset) { _, t in
                            row(t.first?.str ?? "", "\(t.count > 1 ? t[1].int : 0)", mono: true)
                        }
                    }
                    if let big = m.big, !big.isEmpty {
                        Text("最大的容器").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                        ForEach(Array(big.enumerated()), id: \.offset) { _, b in
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(b.first?.int ?? 0)").font(.callout.monospacedDigit().weight(.semibold))
                                Text(b.count > 1 ? b[1].str : "").font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(3)
                            }
                        }
                    }
                } header: {
                    Text("内存明细")
                } footer: {
                    Text("要算几秒。内存涨高了以后点一下，截图发给 Claude 就能看出是哪个功能在漏。")
                }

                Section {
                    Button {
                        Task { await load(detail: false, trace: m.tracing == true ? "stop" : "start") }
                    } label: {
                        Label(m.tracing == true ? "停止追踪" : "开始追踪内存分配", systemImage: m.tracing == true ? "stop.circle" : "record.circle")
                            .foregroundStyle(m.tracing == true ? Theme.down : Theme.accent)
                    }
                    if m.tracing != true {
                        Button {
                            Task {
                                await load(detail: false, trace: "boot")
                                note = "路由管家正在重启，从启动那一刻就开始追踪。过 15 分钟再来点「看追踪结果」。"
                                m0 = nil
                                try? await Task.sleep(nanoseconds: 15_000_000_000)
                                await load(detail: false)
                            }
                        } label: {
                            Label("重启服务，从启动开始追踪", systemImage: "arrow.clockwise.circle")
                        }
                    }
                    if let note {
                        Text(note).font(.caption).foregroundStyle(.secondary)
                    }
                    if m.tracing == true {
                        row("已追踪", dur(m.traceSince ?? 0) + (m.traceTotal.map { " · 共 \($0 / 1024) MB" } ?? ""))
                        Button {
                            Task { await showTrace() }
                        } label: {
                            HStack {
                                Label(traceWaiting ? "正在算追踪结果…" : "看追踪结果", systemImage: "list.number")
                                if traceWaiting { Spacer(); ProgressView() }
                            }
                        }
                        .disabled(traceWaiting)
                    }
                    if let traceMsg {
                        Text(traceMsg).font(.caption).foregroundStyle(.secondary)
                    }
                    if let tr = m.trace, !tr.isEmpty {
                        if let age = m.traceAge {
                            Text("下面是 \(dur(age)) 前算的结果" + (m.traceSecs.map { "（算了 \($0) 秒）" } ?? ""))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                            ForEach(Array(tr.enumerated()), id: \.offset) { _, t in
                                HStack(alignment: .firstTextBaseline) {
                                    Text(t.first?.str ?? "").font(.caption.monospaced()).lineLimit(2)
                                    Spacer()
                                    Text(kb(t.count > 1 ? t[1].int : 0)).font(.callout.monospacedDigit().weight(.semibold))
                                }
                            }
                    }
                } header: {
                    Text("追踪内存分配（找漏洞用）")
                } footer: {
                    Text("上面的「分析」只看得到部分对象，文字和图片这类数据它看不见。追踪能精确到是哪一行代码占的内存。内存是刚启动那几分钟冲上去的，就用「重启服务，从启动开始追踪」，15 分钟后点「看追踪结果」截图发给 Claude。追踪时路由管家会稍微多占点内存、慢一点，找到问题后点停止。")
                }

                if let b = m.prevBox, !b.pts.isEmpty {
                    Section {
                        row("最后一条记录", hm(b.end))
                        row("路由器重新开机", hm(b.boot) + "（隔了 \(dur(b.gap))）")
                        ForEach(Array(b.pts.suffix(12).reversed().enumerated()), id: \.offset) { _, p in
                            HStack {
                                Text(hm(Double(p[0]))).font(.caption.monospacedDigit())
                                Spacer()
                                Text("路由管家 \(p.count > 1 ? p[1] : 0) MB").font(.caption.monospacedDigit())
                                Text("整机剩 \(p.count > 2 ? p[2] : -1) MB").font(.caption.monospacedDigit().weight(.semibold))
                                    .foregroundStyle(p.count > 2 && p[2] >= 0 && p[2] < 50 ? Theme.down : .primary)
                                    .frame(width: 110, alignment: .trailing)
                            }
                        }
                    } header: {
                        Text("路由器上次整机重启前（黑匣子）")
                    } footer: {
                        Text("路由器不是你手动重启的话，看这里重启前那几分钟内存是不是被顶满了。整机剩得越少越危险，剩几 MB 就会卡死被看门狗重启。截图发给 Claude。")
                    }
                }

                if let d = m.lastDump, !d.isEmpty {
                    Section("上一次超限自动重启前的记录") {
                        Text(d).font(.caption.monospaced()).textSelection(.enabled)
                    }
                }
            } else if err == nil {
                Section { HStack { Spacer(); ProgressView(); Spacer() } }
            }
        }
        .navigationTitle("内存与运行状态")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await load(detail: false)
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                await load(detail: false)
            }
        }
        .refreshable { await load(detail: false) }
    }

    // MARK: 小部件

    private func gauge(title: String, used: Int, max: Int, unit: String, note: String) -> some View {
        let frac = max > 0 ? min(1, Double(used) / Double(max)) : 0
        let color: Color = frac < 0.7 ? Theme.up : frac < 0.9 ? .orange : Theme.down
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(title)
                Spacer()
                Text("\(used)").font(.title3.weight(.bold).monospacedDigit()).foregroundStyle(color)
                Text(unit).font(.caption).foregroundStyle(.secondary)
            }
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.secondary.opacity(0.15))
                    Capsule().fill(color.gradient).frame(width: max > 0 ? g.size.width * frac : 0)
                }
            }
            .frame(height: 8)
            Text(note).font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
    }

    private func row(_ k: String, _ v: String, mono: Bool = false) -> some View {
        HStack {
            Text(k).font(mono ? .callout.monospaced() : .body).lineLimit(1)
            Spacer()
            Text(v).foregroundStyle(.secondary).monospacedDigit()
        }
    }

    private func chart(_ m: Mem) -> some View {
        let hi = Swift.max(m.limit + 20, (points.map(\.mb).max() ?? 0) + 10)
        return Chart {
            ForEach(points) { p in
                AreaMark(x: .value("时间", p.t), y: .value("MB", p.mb))
                    .foregroundStyle(LinearGradient(colors: [Theme.accent.opacity(0.35), Theme.accent.opacity(0.02)], startPoint: .top, endPoint: .bottom))
                LineMark(x: .value("时间", p.t), y: .value("MB", p.mb))
                    .foregroundStyle(Theme.accent)
                    .lineStyle(StrokeStyle(lineWidth: 2))
            }
            RuleMark(y: .value("上限", m.limit))
                .foregroundStyle(Theme.down.opacity(0.8))
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                .annotation(position: .top, alignment: .leading) {
                    Text("上限 \(m.limit)").font(.caption2).foregroundStyle(Theme.down)
                }
        }
        .chartYScale(domain: 0...hi)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { v in
                AxisGridLine()
                AxisValueLabel {
                    if let d = v.as(Date.self) { Text(Self.hm.string(from: d)) }
                }
            }
        }
    }

    private static let hm: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "HH:mm"
        return f
    }()

    private func dur(_ s: Int) -> String {
        let m = s / 60
        if m < 60 { return "\(m) 分钟" }
        if m < 1440 { return "\(m / 60) 小时 \(m % 60) 分钟" }
        return "\(m / 1440) 天 \(m % 1440 / 60) 小时"
    }

    private func kb(_ k: Int) -> String {
        k >= 1024 ? String(format: "%.1f MB", Double(k) / 1024) : "\(k) KB"
    }

    /// 让路由器在后台算追踪结果，每 3 秒问一次，最多等 3 分钟
    private func showTrace() async {
        traceWaiting = true
        traceMsg = "路由器正在算，记录多的话要几十秒，别退出这个页面。"
        defer { traceWaiting = false }
        do {
            var r = try await api.get("system.mem", ["trace": "show"], as: Mem.self, timeout: 20)
            m = r
            for _ in 0..<60 {
                if r.traceBusy != true { break }
                try await Task.sleep(nanoseconds: 3_000_000_000)
                r = try await api.get("system.mem", [:] as [String: Any], as: Mem.self, timeout: 20)
                m = r
            }
            if let e = r.traceErr {
                traceMsg = "算的时候出错了：\(e)"
            } else if r.traceBusy == true {
                traceMsg = "3 分钟还没算完，过一会儿再点一次。"
            } else if (r.trace ?? []).isEmpty {
                traceMsg = "没拿到结果，再点一次试试。"
            } else {
                traceMsg = nil
            }
        } catch {
            traceMsg = "连不上路由器：\(error.localizedDescription)"
        }
    }

    private func hm(_ t: Double) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "zh_CN"); f.dateFormat = "M月d日 HH:mm:ss"
        return f.string(from: Date(timeIntervalSince1970: t))
    }

    private func load(detail: Bool, trace: String? = nil) async {
        if detail { analyzing = true }
        defer { if detail { analyzing = false } }
        do {
            var body: [String: Any] = ["detail": detail]
            if let trace { body["trace"] = trace }
            var r = try await api.get("system.mem", body, as: Mem.self, timeout: detail || trace != nil ? 40 : 15)
            if !detail, let old = m {           // 自动刷新时保留之前算好的明细
                r.top = r.top ?? old.top
                r.big = r.big ?? old.big
                if r.tracing == true { r.trace = r.trace ?? old.trace }
            }
            m = r
            err = nil
        } catch {
            if m == nil || detail { err = error.localizedDescription }
        }
    }
}
