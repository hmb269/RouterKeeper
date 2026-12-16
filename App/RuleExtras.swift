import SwiftUI

// MARK: - 文字说明

enum RuleText {
    static let eventNames: [(String, String)] = [
        ("arrive", "有人到家"), ("leave", "有人出门"), ("first_home", "有人回家（家里原来没人）"), ("nobody", "家里没人了"),
        ("sensor_on", "自定义传感器触发"), ("sensor_off", "自定义传感器恢复"),
        ("zone_on", "某个区域有人了"), ("zone_off", "某个区域没人了"), ("device_zone", "某台设备进入某个区域"),
        ("virtual_on", "虚拟设备被打开"), ("virtual_off", "虚拟设备被关闭"), ("button", "虚拟按钮被按"),
    ]

    static let pressNames: [(String, String)] = [("", "任意"), ("single", "单击"), ("double", "双击"), ("long", "长按")]

    static func event(_ r: Rule, _ st: PresenceState?) -> String {
        let e = r.event
        let person = st?.person(e.target)?.name
        let zone = st?.zone(e.zone)?.name ?? "某区域"
        let vname = st?.virtual?.first { $0.id == e.target }?.name ?? "虚拟设备"
        let sname = st?.sensors?.first { $0.id == e.target }?.name ?? "传感器"
        switch e.type {
        case "arrive": return e.target == 0 ? "有人到家" : "\(person ?? "某人")到家"
        case "leave": return e.target == 0 ? "有人出门" : "\(person ?? "某人")出门"
        case "first_home": return "有人回家（家里原来没人）"
        case "nobody": return "家里没人了"
        case "sensor_on": return "「\(sname)」触发"
        case "sensor_off": return "「\(sname)」恢复"
        case "zone_on": return "\(zone)有人了"
        case "zone_off": return "\(zone)没人了"
        case "device_zone":
            let d = st?.device(e.target).map { st!.fullName($0) }
            return (e.target == 0 ? "有设备" : (d ?? "某设备")) + "进入\(zone)"
        case "virtual_on": return "「\(vname)」被打开"
        case "virtual_off": return "「\(vname)」被关闭"
        case "button":
            let p = pressNames.first { $0.0 == e.press }?.1 ?? "任意"
            return "「\(vname)」被" + (e.press.isEmpty ? "按" : p)
        default: return "某件事发生"
        }
    }

    static func extra(_ r: Rule) -> String {
        var parts: [String] = []
        if !r.winFrom.isEmpty { parts.append("\(r.winFrom)–\(r.winTo)") }
        if !r.conds.isEmpty { parts.append("\(r.conds.count) 个条件") }
        if r.delay > 0 { parts.append("等 \(PresenceFmt.seconds(r.delay)) 再做") }
        return parts.joined(separator: " · ")
    }

    static func virtualOp(_ vid: Int, _ op: String, _ st: PresenceState?) -> String {
        let name = st?.virtual?.first { $0.id == vid }?.name ?? "虚拟设备 \(vid)"
        let o: String
        switch op {
        case "off": o = "关掉"
        case "toggle": o = "切换"
        case "single": o = "单击"
        case "double": o = "双击"
        case "long": o = "长按"
        default: o = "打开"
        }
        return "\(o)「\(name)」"
    }

    static func step(_ s: RuleStep, st: PresenceState?, channels: [Channel], tasks: [TaskItem]) -> (String, String, Color) {
        switch s.action {
        case "message":
            let names = s.channels.compactMap { id in channels.first { $0.id == id }?.name }
            return ("text.bubble.fill", "推送到 " + (names.isEmpty ? "（没选渠道）" : names.joined(separator: "、")) + "：" + s.content, Theme.accent)
        case "task":
            let n = tasks.first { $0.name == s.task }?.displayName ?? s.task
            return ("play.circle.fill", "运行「\(n)」", .purple)
        case "speak":
            return ("speaker.wave.2.fill", "音箱念「\(s.content)」", Color(red: 0.45, green: 0.75, blue: 1.0))
        case "virtual":
            return ("switch.2", virtualOp(s.vid, s.vop, st), Color(red: 1.0, green: 0.62, blue: 0.25))
        default:
            return ("questionmark.circle", s.action, .gray)
        }
    }
}

// MARK: - 事件规则的「当……时」「条件」「时机」几段

struct RuleEventSections: View {
    @Binding var rule: Rule
    let st: PresenceState?
    @State private var useWindow = false

    init(rule: Binding<Rule>, st: PresenceState?) {
        _rule = rule
        self.st = st
    }

    private var virtuals: [PresenceState.VDev] { (st?.virtual ?? []).filter { $0.type != "button" } }
    private var buttons: [PresenceState.VDev] { (st?.virtual ?? []).filter { $0.type == "button" } }

    var body: some View {
        Group {
            Section {
                Picker("事件", selection: $rule.event.type) {
                    ForEach(RuleText.eventNames, id: \.0) { e in Text(e.1).tag(e.0) }
                }
                .onChange(of: rule.event.type) { _, _ in fixTargets() }
                targetPickers
            } header: { Text("当……时") } footer: {
                if st == nil {
                    Text("读不到在家检测（ESP32）。事件规则靠它发现「谁到家了」「开关被按了」这些事。")
                } else {
                    Text("现在是：当" + RuleText.event(rule, st))
                }
            }

            Section {
                WeekdayChips(days: $rule.days)
                Toggle("只在某段时间", isOn: $useWindow.animation())
                if useWindow {
                    DatePicker("从", selection: timeBinding(\.winFrom, default: "18:00"), displayedComponents: .hourAndMinute)
                        .environment(\.locale, Locale(identifier: "zh_CN"))
                    DatePicker("到", selection: timeBinding(\.winTo, default: "23:00"), displayedComponents: .hourAndMinute)
                        .environment(\.locale, Locale(identifier: "zh_CN"))
                }
            } header: { Text("哪几天、什么时间段") } footer: {
                Text(useWindow ? "可以跨零点，比如 22:00 到 07:00。" : "不限时间段：任何时候发生都算。")
            }

            RuleCondsSection(rule: $rule, st: st)

            Section {
                Stepper(value: $rule.delay, in: 0...3600, step: rule.delay < 60 ? 5 : 30) {
                    HStack { Text("等多久再做"); Spacer(); Text(rule.delay == 0 ? "马上" : PresenceFmt.seconds(rule.delay)).foregroundStyle(.secondary) }
                }
                Stepper(value: $rule.cooldown, in: 0...86400, step: rule.cooldown < 300 ? 30 : 300) {
                    HStack { Text("多久内不重复"); Spacer(); Text(rule.cooldown == 0 ? "不限" : PresenceFmt.seconds(rule.cooldown)).foregroundStyle(.secondary) }
                }
            } header: { Text("时机") } footer: {
                Text("「等多久再做」：比如到家 2 分钟后再念，等的这段时间结束后会重新检查条件。「多久内不重复」：防止进进出出时一直触发。")
            }
        }
        .onAppear { useWindow = !rule.winFrom.isEmpty }
        .onChange(of: useWindow) { _, on in
            if on {
                if rule.winFrom.isEmpty { rule.winFrom = "18:00" }
                if rule.winTo.isEmpty { rule.winTo = "23:00" }
            } else {
                rule.winFrom = ""; rule.winTo = ""
            }
        }
    }

    @ViewBuilder
    private var targetPickers: some View {
        switch rule.event.type {
        case "arrive", "leave":
            Picker("谁", selection: $rule.event.target) {
                Text("任何人").tag(0)
                ForEach(st?.people ?? []) { p in Text(p.name).tag(p.id) }
            }
        case "sensor_on", "sensor_off":
            Picker("传感器", selection: $rule.event.target) {
                Text("请选择").tag(0)
                ForEach(st?.sensors ?? []) { v in Text(v.name).tag(v.id) }
            }
        case "zone_on", "zone_off":
            Picker("区域", selection: $rule.event.zone) {
                Text("请选择").tag(0)
                ForEach(st?.zones ?? []) { z in Text(z.name).tag(z.id) }
            }
        case "device_zone":
            Picker("设备", selection: $rule.event.target) {
                Text("任意设备").tag(0)
                ForEach(st?.devices ?? []) { d in Text(st?.fullName(d) ?? d.name).tag(d.id) }
            }
            Picker("区域", selection: $rule.event.zone) {
                Text("请选择").tag(0)
                ForEach(st?.zones ?? []) { z in Text(z.name).tag(z.id) }
            }
        case "virtual_on", "virtual_off":
            Picker("虚拟设备", selection: $rule.event.target) {
                Text("请选择").tag(0)
                ForEach(virtuals) { v in Text(v.name).tag(v.id) }
            }
        case "button":
            Picker("按钮", selection: $rule.event.target) {
                Text("请选择").tag(0)
                ForEach(buttons) { v in Text(v.name).tag(v.id) }
            }
            Picker("怎么按", selection: $rule.event.press) {
                ForEach(RuleText.pressNames, id: \.0) { p in Text(p.1).tag(p.0) }
            }
            .pickerStyle(.segmented)
        default:
            EmptyView()
        }
    }

    private func fixTargets() {
        switch rule.event.type {
        case "arrive", "leave", "device_zone":
            if rule.event.target != 0, st?.person(rule.event.target) == nil, st?.device(rule.event.target) == nil { rule.event.target = 0 }
        case "sensor_on", "sensor_off":
            rule.event.target = st?.sensors?.first?.id ?? 0
        case "virtual_on", "virtual_off":
            rule.event.target = virtuals.first?.id ?? 0
        case "button":
            rule.event.target = buttons.first?.id ?? 0
        default:
            rule.event.target = 0
        }
        if ["zone_on", "zone_off", "device_zone"].contains(rule.event.type) {
            if st?.zone(rule.event.zone) == nil { rule.event.zone = st?.zones?.first?.id ?? 0 }
        } else {
            rule.event.zone = 0
        }
        if rule.event.type == "arrive" || rule.event.type == "leave" { rule.event.target = 0 }
    }

    private static let hm: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()

    private func timeBinding(_ kp: WritableKeyPath<Rule, String>, default d: String) -> Binding<Date> {
        Binding(
            get: { Self.hm.date(from: rule[keyPath: kp].isEmpty ? d : rule[keyPath: kp]) ?? Date() },
            set: { rule[keyPath: kp] = Self.hm.string(from: $0) }
        )
    }
}

// MARK: - 条件（到点规则、事件规则都能用）

struct RuleCondsSection: View {
    @Binding var rule: Rule
    let st: PresenceState?
    @State private var addCond = false

    init(rule: Binding<Rule>, st: PresenceState?) {
        _rule = rule
        self.st = st
    }

    var body: some View {
        Section {
            ForEach(Array(rule.conds.enumerated()), id: \.offset) { i, c in
                HStack {
                    Text(i == 0 ? "要" : "并且").font(.caption.weight(.bold)).foregroundStyle(.secondary).frame(width: 34, alignment: .leading)
                    Text(st?.describe(c) ?? "条件 \(i + 1)")
                }
            }
            .onDelete { rule.conds.remove(atOffsets: $0) }
            if rule.conds.count < 8 {
                Button { addCond = true } label: { Label("添加条件", systemImage: "plus.circle.fill") }
                    .disabled(st == nil)
            }
        } header: { Text("条件（可选，都满足才做）") } footer: {
            Text(rule.isEvent ? "事情发生时再看一眼这些条件，比如「家里没人了」时还要「周周不在家」才关灯。左滑删除。"
                              : "到点时看一眼这些条件，不满足这次就不做，比如「有人在家才播报」。左滑删除。")
        }
        .sheet(isPresented: $addCond) {
            if let st { CondEditSheet(st: st, allowSensor: true) { c in rule.conds.append(c) } }
        }
    }
}

// MARK: - 「虚拟设备」动作的选择

struct VirtualActionPickers: View {
    @Binding var vid: Int
    @Binding var vop: String
    let st: PresenceState?

    private var list: [PresenceState.VDev] { st?.virtual ?? [] }
    private var isButton: Bool { list.first { $0.id == vid }?.type == "button" }

    var body: some View {
        Group {
            if list.isEmpty {
                Text(st == nil ? "读不到在家检测（ESP32）" : "还没有虚拟设备，先到「在家 → 进阶 → 虚拟设备」里建")
                    .foregroundStyle(.secondary)
            } else {
                Picker("虚拟设备", selection: $vid) {
                    Text("请选择").tag(0)
                    ForEach(list) { v in Text(v.name).tag(v.id) }
                }
                .onChange(of: vid) { _, _ in
                    if isButton, !["single", "double", "long"].contains(vop) { vop = "single" }
                    if !isButton, !["on", "off", "toggle"].contains(vop) { vop = "on" }
                }
                Picker("怎么做", selection: $vop) {
                    if isButton {
                        Text("单击").tag("single")
                        Text("双击").tag("double")
                        Text("长按").tag("long")
                    } else {
                        Text("打开").tag("on")
                        Text("关掉").tag("off")
                        Text("切换").tag("toggle")
                    }
                }
                .pickerStyle(.segmented)
            }
        }
    }
}

// MARK: - 「接着做」的一个动作

struct StepEditorSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var step: RuleStep
    let channels: [Channel]
    let tasks: [TaskItem]
    let st: PresenceState?
    let save: (RuleStep) -> Void

    init(step: RuleStep, channels: [Channel], tasks: [TaskItem], st: PresenceState?, save: @escaping (RuleStep) -> Void) {
        _step = State(initialValue: step)
        self.channels = channels
        self.tasks = tasks
        self.st = st
        self.save = save
    }

    private var valid: Bool {
        switch step.action {
        case "message": return !step.content.trimmingCharacters(in: .whitespaces).isEmpty && !step.channels.isEmpty
        case "speak": return !step.content.trimmingCharacters(in: .whitespaces).isEmpty
        case "task": return !step.task.isEmpty
        case "virtual": return step.vid != 0
        default: return false
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("动作", selection: $step.action) {
                        Text("音箱").tag("speak")
                        Text("发消息").tag("message")
                        Text("跑任务").tag("task")
                        Text("虚拟").tag("virtual")
                    }
                    .pickerStyle(.segmented)
                    switch step.action {
                    case "message":
                        TextField("标题（可不填）", text: $step.title)
                        TextField("消息内容，可以用 {日期} {月日} {几号} {时间} {星期}", text: $step.content, axis: .vertical)
                    case "speak":
                        TextField("音箱要念的话", text: $step.content, axis: .vertical)
                        Picker("没人的时候", selection: $step.speakSensor) {
                            Text("照样念").tag("off")
                            Text("有人才念").tag("on")
                            Text("按音箱设置").tag("")
                        }
                    case "task":
                        Picker("任务", selection: $step.task) {
                            Text("请选择").tag("")
                            ForEach(tasks.filter { $0.isScript }) { t in Text("📜 " + t.displayName).tag(t.name) }
                            ForEach(tasks.filter { !$0.isScript }) { t in Text(t.displayName).tag(t.name) }
                        }
                    default:
                        VirtualActionPickers(vid: $step.vid, vop: $step.vop, st: st)
                    }
                } header: { Text("再做什么") }

                if step.action == "message" {
                    Section("推送到") {
                        ForEach(channels) { c in
                            Button {
                                if step.channels.contains(c.id) { step.channels.removeAll { $0 == c.id } } else { step.channels.append(c.id) }
                            } label: {
                                HStack {
                                    IconTile(symbol: ChannelIcon.of(c).0, color: ChannelIcon.of(c).1, size: 26)
                                    Text(c.name).foregroundStyle(.primary)
                                    Spacer()
                                    if step.channels.contains(c.id) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                                }
                            }
                        }
                    }
                }
            }
            .glassList()
            .navigationTitle("接着做")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("好") { save(step); dismiss() }.disabled(!valid)
                }
            }
        }
        .presentationDetents([.large])
    }
}
