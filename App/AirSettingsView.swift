import SwiftUI
import WidgetKit

// MARK: - 空气传感器：实时读数、地址、虚拟传感器规则（给苹果家庭做自动化）

struct AirEntryCard: View {
    var body: some View {
        CardSection(title: "空气传感器",
                    footer: "大金空气传感器（刷了 ESPHome）的读数：看板、小组件都用它。还能按数值自动开关虚拟传感器，拿去家庭 App 里做自动化。") {
            NavigationLink {
                AirSettingsView()
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "aqi.medium", colors: AirMetric.co2.colors, size: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("空气与虚拟传感器").foregroundStyle(.primary)
                        Text("CO₂、PM2.5、温湿度、TVOC，按数值触发").font(.caption).foregroundStyle(.secondary)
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

@ViewBuilder func airSwatch(_ bg: WidgetBG) -> some View {
    switch bg.kind {
    case .system:
        HStack(spacing: 0) { Color.white; Color(white: 0.11) }
    case .flat:
        LinearGradient(colors: [WidgetBG.hex(bg.top), WidgetBG.hex(bg.bottom)], startPoint: .topLeading, endPoint: .bottomTrailing)
    case .glow:
        ZStack {
            Color(white: 0.06)
            RadialGradient(colors: [Color.green.opacity(0.6), .clear], center: .topLeading, startRadius: 0, endRadius: 40)
        }
    case .vivid:
        LinearGradient(colors: [Color.green, Color.green.opacity(0.45)], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

struct AirSettingsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: AirStatus?
    @State private var host = ""
    @State private var hostLoaded = false
    @State private var toast: String?
    @State private var busy = false
    @State private var edit: AirRuleDraft?
    @State private var prefs = WidgetPrefs.load()

    var body: some View {
        Form {
            Section {
                if let n = st?.now, n.online == true {
                    ForEach(AirMetric.allCases) { m in
                        let v = n.value(m)
                        let lv = m.level(v)
                        NavigationLink {
                            AirHistoryView(metric: m)
                        } label: {
                            HStack(spacing: 12) {
                                GradientIcon(symbol: m.symbol, colors: m.colors, size: 28)
                                Text(m.title)
                                Spacer()
                                Text(v.map { m.format($0) + m.unitShort } ?? "--").font(.body.monospacedDigit().weight(.semibold))
                                Text(lv.0).font(.caption.weight(.semibold)).foregroundStyle(lv.1.color)
                                    .frame(width: 58, alignment: .trailing)
                            }
                        }
                    }
                } else if st?.now?.loading == true || (st != nil && st?.now == nil && !(st?.host.isEmpty ?? true)) {
                    Label("正在读取…（路由器订阅了大金的实时推送）", systemImage: "hourglass").foregroundStyle(.secondary)
                } else if st != nil {
                    Label(st?.host.isEmpty == true ? "还没填传感器地址" : "连不上空气传感器，看看大金有没有通电",
                          systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                } else {
                    ProgressView()
                }
                NavigationLink {
                    AirHistoryView(metric: .pm25)
                } label: {
                    Label("历史数据（最近 3 天）", systemImage: "chart.xyaxis.line")
                }
            } header: {
                Text("现在")
            } footer: {
                let t = st?.now?.updated.map { "更新于 \($0.formatted(date: .omitted, time: .standard))" + (st?.now?.stale == true ? "（这次没取到，显示的是上一次）" : "") + "。" } ?? ""
                Text(t + linkText + "点某一项可以看它的历史曲线。颜色：绿 = 好，黄 = 还行，橙 = 要注意，红 = 差，蓝 = 偏冷。")
            }

            Section {
                NavigationLink {
                    AirPushView()
                } label: {
                    HStack {
                        Label("企业微信推送", systemImage: "bell.badge")
                        Spacer()
                        Text(pushSummary).font(.caption).foregroundStyle(.secondary)
                    }
                }
            } footer: {
                Text("超标提醒、断线提醒、每天早上的报告，还有快捷指令随时查询。都在路由器上跑，App 签名过期也照样能收到。")
            }

            Section {
                Button {
                    if let c = familyCode {
                        UIPasteboard.general.string = c
                        toast = "已复制，发给家人，在「阿波精简版 → 设置 → 空气」里粘贴"
                    } else {
                        toast = "还没读到看板密钥，或者 App 还没设置外网连接"
                    }
                } label: {
                    Label("复制给家人的空气连接码", systemImage: "person.2.badge.key")
                }
            } footer: {
                Text("给「阿波精简版」的空气小组件用，在外面也能看。这个码只能看空气读数，不能控制路由器的任何东西。")
            }

            Section {
                HStack {
                    TextField("192.168.31.217", text: $host)
                        .keyboardType(.numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if hostLoaded && host != (st?.host ?? "") {
                        Button("保存") { Task { await save(["host": host.trimmingCharacters(in: .whitespaces)], ok: "地址已保存") } }
                            .buttonStyle(.borderedProminent)
                            .disabled(busy)
                    }
                }
            } header: {
                Text("传感器地址")
            } footer: {
                Text("大金的 IP。记得在路由器里给它绑定静态 IP，不然哪天变了就取不到。清空 = 不用空气功能。")
            }

            Section {
                if let rules = st?.rules, !rules.isEmpty {
                    ForEach(rules) { r in ruleRow(r) }
                } else if st != nil {
                    Text("还没有。用下面的快捷方式加一个，或者自己新建。").foregroundStyle(.secondary).font(.callout)
                }
                Button {
                    edit = AirRuleDraft(metric: .co2)
                } label: {
                    Label("新建虚拟传感器", systemImage: "plus.circle.fill")
                }
            } header: {
                Text("虚拟传感器")
            } footer: {
                Text("满足条件持续够久就自动打开对应的虚拟设备，不满足了再自动关掉。它会出现在家庭 App 里（由 ESP32「阿波在家」提供），可以在家庭 App 里拿它做自动化，路由管家的规则也能用它触发。")
            }

            Section {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 10)], spacing: 10) {
                    ForEach(WidgetBG.all) { bg in
                        Button {
                            prefs.style = bg.id
                            prefs.save()
                            let conn = api.settings, p = prefs
                            Task {
                                try? await AlbumShare.write(conn: conn, prefs: p, ask: false)
                                WidgetCenter.shared.reloadAllTimelines()
                            }
                        } label: {
                            VStack(spacing: 5) {
                                airSwatch(bg)
                                    .frame(width: 44, height: 30)
                                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                                        .stroke(.white.opacity(prefs.style == bg.id ? 0.9 : 0.15), lineWidth: prefs.style == bg.id ? 2 : 1))
                                Text(bg.name).font(.caption2).foregroundStyle(prefs.style == bg.id ? .primary : .secondary)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.vertical, 4)
            } header: {
                Text("小组件底色")
            } footer: {
                Text("「跟随系统」在浅色模式下是白底；想一直黑底就选「深色」。电饭锅、小爱小组件也用这个底色。")
            }

            Section {
                presetButton("CO₂ 偏高（该开窗了）", .co2, .above, 1000, hold: 120, clear: 300)
                presetButton("油烟来了（PM2.5 偏高）", .pm25, .above, 75, hold: 60, clear: 600)
                presetButton("异味（TVOC 偏高）", .tvoc, .above, 600, hold: 120, clear: 600)
                presetButton("太潮湿", .hum, .above, 75, hold: 600, clear: 600)
                presetButton("太干燥", .hum, .below, 35, hold: 600, clear: 600)
            } header: {
                Text("快捷新建")
            } footer: {
                Text("点一下会带好条件，确认名字和设备类型后保存。数值随时能改。")
            }
        }
        .navigationTitle("空气传感器")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .refreshable { await load() }
        .task {
            await load()
            // 页面开着时每 20 秒刷新一次读数
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                if Task.isCancelled { break }
                await load(quiet: true)
            }
        }
        .sheet(item: $edit) { d in
            AirRuleEditor(draft: d, virtual: st?.virtual ?? [], push: st?.push) { newStatus in
                apply(newStatus)
            }
            .environmentObject(api)
        }
    }

    private func ruleRow(_ r: AirRule) -> some View {
        HStack(spacing: 12) {
            Button { edit = AirRuleDraft(r) } label: { ruleInfo(r) }
                .buttonStyle(.plain)
            Toggle("", isOn: Binding(get: { r.on }, set: { v in
                Task { await save(["toggle": ["id": r.id, "on": v] as [String: Any]], ok: v ? "已启用" : "已停用") }
            }))
            .labelsHidden()
        }
        .padding(.vertical, 2)
    }

    private func ruleInfo(_ r: AirRule) -> some View {
        HStack(spacing: 12) {
            GradientIcon(symbol: r.metricKind.symbol, colors: r.on ? r.metricKind.colors : (Color.gray, Color.gray.opacity(0.6)), size: 30)
            VStack(alignment: .leading, spacing: 3) {
                Text(r.name).font(.body.weight(.semibold))
                Text(r.summary).font(.caption).foregroundStyle(.secondary)
                if r.devOk == false {
                    Text("虚拟设备找不到了（ESP32 上被删了？）").font(.caption2).foregroundStyle(.orange)
                } else if let dn = r.devName, !dn.isEmpty, dn != r.name {
                    Text("家庭 App 里叫「\(dn)」").font(.caption2).foregroundStyle(.tertiary)
                }
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 4) {
                if !r.on {
                    Pill(text: "已停用")
                } else if r.active == true {
                    Pill(text: "触发中", color: AirTone.warn.color)
                } else {
                    Pill(text: "未触发", color: AirTone.good.color)
                }
                if r.on, let p = r.pending, p > 0 {
                    Text(r.active == true ? "恢复中 \(p) 秒" : "条件成立 \(p) 秒").font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
        .contentShape(Rectangle())
    }

    private func presetButton(_ title: String, _ m: AirMetric, _ mode: AirMode, _ lo: Double, hold: Int, clear: Int) -> some View {
        Button {
            var d = AirRuleDraft(metric: m)
            d.name = title.components(separatedBy: "（").first ?? title
            d.mode = mode
            d.lo = m.format(lo)
            d.holdMin = hold / 60
            d.clearMin = clear / 60
            edit = d
        } label: {
            HStack(spacing: 10) {
                Image(systemName: m.symbol).foregroundStyle(m.colors.0).frame(width: 22)
                Text(title).foregroundStyle(.primary)
                Spacer()
                Image(systemName: "plus").foregroundStyle(.secondary)
            }
        }
    }

    private var pushSummary: String {
        guard let p = st?.push else { return "" }
        if p.channels.isEmpty { return "没开" }
        var on: [String] = []
        if p.alert { on.append("超标") }
        if p.offline { on.append("断线") }
        if p.daily { on.append("日报 \(p.dailyAt)") }
        return on.isEmpty ? "只查询" : on.joined(separator: " · ")
    }

    private var linkText: String {
        guard let l = st?.link else { return "" }
        var t = l.mode == "live" ? "实时推送中" : "实时推送没连上，30 秒取一次"
        if let up = l.uptime {
            t += up >= 3600 ? "，大金已运行 \(up / 3600) 小时" : "，大金已运行 \(up / 60) 分钟"
        }
        if let r = l.reboots, r > 0 { t += "，期间重启过 \(r) 次" }
        return t + "。"
    }

    /// 「只看空气」连接码：外网 MQTT 地址/账号 + 看板密钥（路由器只允许它读 air.status）
    private var familyCode: String? {
        let c = ConnSettings.load()
        guard let key = st?.push?.key, !key.isEmpty, !c.host.isEmpty else { return nil }
        let obj: [String: String] = ["h": c.host, "p": c.port, "u": c.username, "w": c.password, "k": key]
        guard let d = try? JSONSerialization.data(withJSONObject: obj) else { return nil }
        return "RKAIR:" + d.base64EncodedString()
    }

    private func apply(_ s: AirStatus) {
        st = s
        if !hostLoaded {
            host = s.host
            hostLoaded = true
        }
    }

    private func load(quiet: Bool = false) async {
        do {
            apply(try await api.get("air.status", ["virtual": true], as: AirStatus.self))
        } catch {
            if !quiet { toast = error.localizedDescription }
        }
    }

    private func save(_ data: [String: Any], ok: String) async {
        busy = true
        defer { busy = false }
        do {
            let s = try await api.get("air.save", data, as: AirStatus.self)
            if data["host"] != nil { hostLoaded = false }
            apply(s)
            toast = ok
        } catch {
            toast = error.localizedDescription
        }
    }
}

// MARK: - 规则编辑

struct AirRuleDraft: Identifiable {
    var id = UUID().uuidString
    var ruleID = ""
    var name = ""
    var on = true
    var metric: AirMetric = .co2
    var mode: AirMode = .above
    var lo = ""
    var hi = ""
    var holdMin = 2
    var clearMin = 5
    var vid = 0              // 0 = 新建
    var newType: AirDevType = .occupancy
    var ownTo = false        // false = 跟推送设置走
    var to: Set<String> = []
    var msgOn = ""
    var msgOff = ""

    init(metric: AirMetric) {
        self.metric = metric
        lo = metric.format(metric.defaultLo)
    }

    init(_ r: AirRule) {
        ruleID = r.id
        name = r.name
        on = r.on
        metric = r.metricKind
        mode = r.modeKind
        lo = r.metricKind.format(r.lo)
        hi = r.hi.map { r.metricKind.format($0) } ?? ""
        holdMin = r.hold / 60
        clearMin = r.clear / 60
        vid = r.vid
        if let t = r.to { ownTo = true; to = Set(t) }
        msgOn = r.msgOn ?? ""
        msgOff = r.msgOff ?? ""
    }

    var isNew: Bool { ruleID.isEmpty }
}

struct AirRuleEditor: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State var draft: AirRuleDraft
    let virtual: [AirVDev]
    var push: AirPush? = nil
    let onSaved: (AirStatus) -> Void
    @State private var busy = false
    @State private var err: String?
    @State private var askDelete = false
    @State private var testing = false
    @State private var testMsg: String?
    @FocusState private var focus: MsgField?

    enum MsgField { case on, off }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("名字，比如：卧室CO2偏高", text: $draft.name)
                    Toggle("启用", isOn: $draft.on)
                } footer: {
                    Text("新建的虚拟设备在家庭 App 里也叫这个名字（最多 16 个字）。")
                }

                Section {
                    Picker("看哪项", selection: $draft.metric) {
                        ForEach(AirMetric.allCases) { m in Text(m.title).tag(m) }
                    }
                    Picker("条件", selection: $draft.mode) {
                        ForEach(AirMode.allCases) { m in Text(m.title).tag(m) }
                    }
                    HStack {
                        Text(draft.mode.ranged ? "下限" : "数值")
                        Spacer()
                        TextField("数值", text: $draft.lo).keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 110)
                        Text(draft.metric.unit).foregroundStyle(.secondary).frame(width: 52, alignment: .leading)
                    }
                    if draft.mode.ranged {
                        HStack {
                            Text("上限")
                            Spacer()
                            TextField("数值", text: $draft.hi).keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 110)
                            Text(draft.metric.unit).foregroundStyle(.secondary).frame(width: 52, alignment: .leading)
                        }
                    }
                } header: {
                    Text("条件")
                } footer: {
                    Text(conditionHint)
                }

                Section {
                    Stepper(value: $draft.holdMin, in: 0...60) {
                        HStack { Text("持续多久才触发"); Spacer(); Text(minText(draft.holdMin)).foregroundStyle(.secondary) }
                    }
                    Stepper(value: $draft.clearMin, in: 0...120) {
                        HStack { Text("恢复后多久才关"); Spacer(); Text(minText(draft.clearMin)).foregroundStyle(.secondary) }
                    }
                } header: {
                    Text("防抖")
                } footer: {
                    Text("读数在阈值附近上下跳时，不会让虚拟设备一会开一会关。读数每 20 秒取一次。")
                }

                pushSections

                Section {
                    Picker("虚拟设备", selection: $draft.vid) {
                        Text("新建一个").tag(0)
                        ForEach(virtual) { v in Text("\(v.name)（\(typeName(v.type))）").tag(v.id) }
                    }
                    if draft.vid == 0 {
                        Picker("类型", selection: $draft.newType) {
                            ForEach(AirDevType.allCases) { t in Text(t.title).tag(t) }
                        }
                    }
                } header: {
                    Text("对应的虚拟设备")
                } footer: {
                    Text(draft.vid == 0 ? draft.newType.note + "。建好后要在家庭 App 里把它分到房间。" : "这条规则会接管它的开关状态。")
                }

                if let err {
                    Section { Text(err).foregroundStyle(.red) }
                }

                if !draft.isNew {
                    Section {
                        Button("删除这条", role: .destructive) { askDelete = true }
                    }
                }
            }
            .navigationTitle(draft.isNew ? "新建虚拟传感器" : "编辑")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("保存") { Task { await save() } }.bold() }
                }
            }
            .confirmationDialog("删除「\(draft.name)」", isPresented: $askDelete, titleVisibility: .visible) {
                Button("只删规则，保留虚拟设备", role: .destructive) { Task { await delete(dev: false) } }
                Button("规则和虚拟设备一起删", role: .destructive) { Task { await delete(dev: true) } }
                Button("取消", role: .cancel) {}
            } message: {
                Text("虚拟设备删了以后，家庭 App 里用到它的自动化也会失效。")
            }
            .onChange(of: draft.metric) { _, m in
                if draft.isNew { draft.lo = m.format(m.defaultLo); draft.hi = "" }
            }
        }
    }

    private var conditionHint: String {
        let m = draft.metric
        switch m {
        case .co2: return "参考：800 以下清新，1000 以上该通风，1500 以上很闷。"
        case .pm25: return "参考：35 以下优，75 以下良；楼下油烟飘上来时会突然升高。"
        case .tvoc: return "参考：300 以下优，600 以上偏高。这个传感器看相对变化更准。"
        case .hum: return "参考：40%～70% 比较舒适。"
        case .temp: return "温度已经按固件里的偏移校正过。"
        }
    }

    private func minText(_ m: Int) -> String { m == 0 ? "立即" : "\(m) 分钟" }

    private func typeName(_ t: String) -> String {
        switch t {
        case "occupancy": return "人体存在"
        case "motion": return "运动"
        case "contact": return "门窗"
        case "outlet": return "插座"
        case "light": return "灯"
        default: return "开关"
        }
    }

    private func num(_ s: String) -> Double? {
        Double(s.replacingOccurrences(of: ",", with: ".").trimmingCharacters(in: .whitespaces))
    }

    private func save() async {
        err = nil
        let name = draft.name.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { err = "起个名字"; return }
        guard let lo = num(draft.lo) else { err = "数值要填数字"; return }
        var rule: [String: Any] = [
            "id": draft.ruleID, "name": name, "on": draft.on, "metric": draft.metric.rawValue,
            "mode": draft.mode.rawValue, "lo": lo, "hold": draft.holdMin * 60, "clear": draft.clearMin * 60,
            "vid": draft.vid,
        ]
        if draft.mode.ranged {
            guard let hi = num(draft.hi) else { err = "上限要填数字"; return }
            guard hi > lo else { err = "上限要比下限大"; return }
            rule["hi"] = hi
        }
        if draft.vid == 0 {
            rule["new_type"] = draft.newType.rawValue
            rule["dev_name"] = name
        }
        rule.merge(pushFields) { _, b in b }
        busy = true
        defer { busy = false }
        do {
            let s = try await api.get("air.save", ["rule": rule], as: AirStatus.self, timeout: 25)
            onSaved(s)
            dismiss()
        } catch {
            err = error.localizedDescription
        }
    }

    private func delete(dev: Bool) async {
        busy = true
        defer { busy = false }
        do {
            let s = try await api.get("air.rule_del", ["id": draft.ruleID, "del_dev": dev], as: AirStatus.self, timeout: 20)
            onSaved(s)
            dismiss()
        } catch {
            err = error.localizedDescription
        }
    }
}

// MARK: - 规则的推送：通知谁 + 自定义内容

extension AirRuleEditor {
    /// 推送内容里能用的变量
    static let vars: [(String, String)] = [
        ("{数值}", "读数"), ("{等级}", "等级"), ("{项目}", "项目"), ("{名称}", "规则名"),
        ("{条件}", "条件"), ("{持续}", "持续多久"), ("{最高}", "最高"), ("{最低}", "最低"),
    ]

    var pushFields: [String: Any] {
        var f: [String: Any] = [
            "msg_on": draft.msgOn.trimmingCharacters(in: .whitespacesAndNewlines),
            "msg_off": draft.msgOff.trimmingCharacters(in: .whitespacesAndNewlines),
        ]
        f["to"] = draft.ownTo ? Array(draft.to).sorted() : NSNull()
        return f
    }

    private var allChans: [AirPush.Chan] { push?.allChannels ?? [] }

    private func chanName(_ id: String) -> String {
        allChans.first { $0.id == id }?.name ?? id.replacingOccurrences(of: "wecom:", with: "")
    }

    private var globalText: String {
        let g = push?.channels ?? []
        if g.isEmpty { return "推送设置里一个都没选，所以不会推送。" }
        return "现在发给：" + g.map(chanName).joined(separator: "、")
    }

    @ViewBuilder var pushSections: some View {
        Section {
            Picker("通知谁", selection: $draft.ownTo) {
                Text("跟推送设置").tag(false)
                Text("自己选").tag(true)
            }
            .pickerStyle(.segmented)
            if draft.ownTo {
                if allChans.isEmpty {
                    Text("还没有推送渠道。先在「设置 → 推送渠道」里加一个。").font(.callout).foregroundStyle(.secondary)
                }
                ForEach(allChans) { c in
                    Button {
                        if draft.to.contains(c.id) { draft.to.remove(c.id) } else { draft.to.insert(c.id) }
                    } label: {
                        HStack {
                            Text(c.name).foregroundStyle(.primary)
                            Spacer()
                            if draft.to.contains(c.id) {
                                Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                            }
                        }
                    }
                }
            }
        } header: {
            Text("通知谁")
        } footer: {
            if draft.ownTo {
                Text(draft.to.isEmpty ? "一个都不勾 = 这条规则不推送，只开关虚拟设备。" : "超标和恢复都只发给勾上的。断线提醒和每日报告还是按推送设置发。")
            } else {
                Text(globalText)
            }
        }

        msgSection(.on)
        msgSection(.off)

        Section {
            Button {
                Task { await test() }
            } label: {
                HStack {
                    Label("按这条规则推一条试试", systemImage: "paperplane")
                    Spacer()
                    if testing { ProgressView() }
                }
            }
            .disabled(testing || (draft.ownTo && draft.to.isEmpty))
        } footer: {
            Text(testMsg ?? "用现在的读数，超标和恢复各推一条，开头带「[测试]」。不用先保存。")
        }
    }

    @ViewBuilder private func msgSection(_ which: MsgField) -> some View {
        let on = which == .on
        let text = on ? $draft.msgOn : $draft.msgOff
        Section {
            TextField(on ? "留空用默认内容" : "留空用默认内容", text: text, axis: .vertical)
                .lineLimit(2...6)
                .focused($focus, equals: which)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(Self.vars, id: \.0) { v in
                        if on && v.0 == "{持续}" { EmptyView() } else {
                            Button {
                                let t = text.wrappedValue
                                text.wrappedValue = t + v.0
                                focus = which
                            } label: {
                                Text(v.1)
                                    .font(.footnote.weight(.medium))
                                    .padding(.horizontal, 10).padding(.vertical, 5)
                                    .background(Color.accentColor.opacity(0.15), in: Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .padding(.vertical, 2)
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("推送出来是这样：").font(.caption).foregroundStyle(.secondary)
                Text(preview(on: on)).font(.callout)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
                    .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
            }
        } header: {
            Text(on ? "超标时推送的内容" : "恢复时推送的内容")
        } footer: {
            Text(on ? "点下面的标签把读数这些插进去。第一行会加粗当标题，再上面一行是日期、时间和星期。"
                    : "要在推送设置里打开「恢复正常时也告诉我」才会发。")
        }
    }

    /// 用示例读数预览（数值取阈值附近）
    private func preview(on: Bool) -> String {
        let m = draft.metric
        let lo = Double(draft.lo.replacingOccurrences(of: ",", with: ".")) ?? m.defaultLo
        let up = draft.mode != .below
        let v = on ? (up ? lo * 1.2 : lo * 0.8) : (up ? lo * 0.85 : lo * 1.15)
        let peak = up ? lo * 1.5 : lo * 0.6
        // 单位和路由器推送里的一样
        let u: String = { switch m { case .co2: return " ppm"; case .temp: return "°"; case .hum: return "%"; default: return "" } }()
        let fmt: (Double) -> String = { m.format($0) + u }
        let tpl = (on ? draft.msgOn : draft.msgOff).trimmingCharacters(in: .whitespacesAndNewlines)
        let name = draft.name.isEmpty ? "这条规则" : draft.name
        if tpl.isEmpty {
            return on ? "⚠️ \(name)\n\(m.title) \(fmt(v))\n\(condText(lo))\n👉 默认会附一句建议"
                      : "✅ \(name) · 恢复了\n\(m.title) \(fmt(v))\n超标持续了约 25 分钟"
        }
        let vals: [String: String] = [
            "{名称}": name, "{项目}": m.title, "{数值}": fmt(v), "{等级}": level(v),
            "{条件}": condText(lo), "{持续}": "25 分钟", "{最高}": fmt(up ? peak : v), "{最低}": fmt(up ? v : peak),
        ]
        var out = tpl
        for (k, s) in vals { out = out.replacingOccurrences(of: k, with: s) }
        return out
    }

    /// 和路由器推送里的等级说法一致
    private func level(_ v: Double) -> String {
        switch draft.metric {
        case .co2: return v <= 800 ? "清新" : v <= 1000 ? "正常" : v <= 1500 ? "该通风了" : "很闷"
        case .pm25: return v <= 35 ? "优" : v <= 75 ? "良" : v <= 115 ? "轻度污染" : "污染"
        case .tvoc: return v <= 300 ? "优" : v <= 600 ? "良" : v <= 1000 ? "偏高" : "超标"
        case .hum: return v < 35 ? "偏干" : v <= 70 ? "舒适" : "潮湿"
        case .temp: return v < 16 ? "偏冷" : v <= 28 ? "舒适" : "偏热"
        }
    }

    private func condText(_ lo: Double) -> String {
        let m = draft.metric
        let hi = Double(draft.hi.replacingOccurrences(of: ",", with: ".")) ?? lo
        let a = m.format(lo), b = m.format(hi), u = m.unitShort
        switch draft.mode {
        case .above: return "高于 \(a)\(u)"
        case .below: return "低于 \(a)\(u)"
        case .between: return "在 \(a)~\(b)\(u) 之间"
        case .outside: return "超出 \(a)~\(b)\(u)"
        }
    }

    private struct TestResult: Decodable {
        struct R: Decodable { var name: String?; var ok: Bool; var msg: String? }
        var results: [R]?
    }

    func test() async {
        testing = true
        defer { testing = false }
        var rule: [String: Any] = [
            "name": draft.name, "metric": draft.metric.rawValue, "mode": draft.mode.rawValue,
            "lo": Double(draft.lo.replacingOccurrences(of: ",", with: ".")) ?? draft.metric.defaultLo,
            "hold": draft.holdMin * 60,
        ]
        if draft.mode.ranged, let hi = Double(draft.hi.replacingOccurrences(of: ",", with: ".")) { rule["hi"] = hi }
        rule.merge(pushFields) { _, b in b }
        do {
            let r = try await api.get("air.rule_test", ["rule": rule, "which": "both"], as: TestResult.self, timeout: 25)
            let bad = (r.results ?? []).filter { !$0.ok }
            testMsg = bad.isEmpty ? "已推送，看看微信。" : "推送失败：\(bad.first?.msg ?? "")"
        } catch {
            testMsg = error.localizedDescription
        }
    }
}
