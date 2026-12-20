import SwiftUI

/// 自动化页：定时规则 + 原有 crontab（只读）
struct RulesView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var rules: [Rule] = []
    @State private var cron: [CronItem] = []
    @State private var channels: [Channel] = []
    @State private var tasks: [TaskItem] = []
    @State private var presence: PresenceState?
    @State private var editing: Rule?
    @State private var editingCron: CronItem?
    @State private var showCron = false
    @State private var toast: String?

    private var subtitle: String {
        guard api.isConnected else { return "未连接" }
        let on = rules.filter { $0.enabled }.count
        return "\(on) 条规则开启 · 系统定时 \(cron.filter { $0.isEnabled }.count) 个"
    }

    var body: some View {
        NavigationStack {
            PageScroll(title: "自动化", subtitle: subtitle) {
                HeaderButton(symbol: "plus") { editing = Rule() }
                    .disabled(!api.isConnected)
            } content: {
                if api.isConnected {
                    if let next = NextRun.find(rules) {
                        NextRunCard(next: next, action: actionInfo(next.rule))
                    }

                    SectionTitle(text: "规则")
                    if rules.isEmpty {
                        EmptyRulesCard { editing = Rule() }
                    }
                    ForEach(rules) { r in
                        RuleCard(rule: r, action: actionInfo(r), eventText: r.isEvent ? RuleText.event(r, presence) : nil,
                                 onToggle: { on in Task { await toggle(r, on) } })
                            .onTapGesture { editing = r }
                            .contextMenu {
                                Button { Task { await runNow(r) } } label: { Label("立即执行一次", systemImage: "play.fill") }
                                Button { editing = r } label: { Label("编辑", systemImage: "pencil") }
                                Button(role: .destructive) { Task { await delete(r) } } label: { Label("删除", systemImage: "trash") }
                            }
                    }
                    if !rules.isEmpty {
                        Text("定时规则到点、事件规则在事情发生时，都由路由器自己执行，手机关机也照常。长按卡片可以立即执行或删除。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 6)
                    }

                    if !cron.isEmpty {
                        SectionTitle(text: "系统定时（crontab）")
                            .padding(.top, 6)
                        CronCard(items: cron, expanded: $showCron) { editingCron = $0 }
                    }
                } else {
                    GateCard()
                }
            }
            .refreshable { await load() }
            .sheet(item: $editing) { rule in
                RuleEditor(rule: rule, channels: channels, tasks: tasks, presence: presence) { saved in
                    if let i = rules.firstIndex(where: { $0.id == saved.id }) {
                        rules[i] = saved
                    } else {
                        rules.append(saved)
                    }
                    toast = "已保存"
                }
                .environmentObject(api)
            }
            .sheet(item: $editingCron) { item in
                CronEditor(item: item) { list in
                    cron = list
                    toast = "已修改"
                }
                .environmentObject(api)
            }
            .toast($toast)
        }
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            await load()
        }
    }

    /// 规则到点做什么：(图标, 颜色, 文字)
    private func actionInfo(_ r: Rule) -> RuleAction {
        let base = actionInfo1(r)
        guard !r.then.isEmpty else { return base }
        return RuleAction(symbol: base.symbol, color: base.color, text: base.text + " 等 \(r.then.count + 1) 件事")
    }

    private func actionInfo1(_ r: Rule) -> RuleAction {
        if r.action == "virtual" {
            return RuleAction(symbol: "switch.2", color: Color(red: 1.0, green: 0.62, blue: 0.25),
                              text: RuleText.virtualOp(r.vid, r.vop, presence))
        }
        if r.action == "speak" {
            return RuleAction(symbol: "speaker.wave.2.fill", color: Color(red: 0.45, green: 0.75, blue: 1.0),
                              text: "音箱念「" + String(r.content.prefix(20)) + (r.content.count > 20 ? "…" : "") + "」")
        }
        if r.action == "cooker" {
            return RuleAction(symbol: "fork.knife", color: .orange,
                              text: "检查这顿煮了没" + (r.cookerTo.isEmpty ? "" : "，提醒 " + r.cookerTo))
        }
        if r.action == "task" {
            let t = tasks.first(where: { $0.name == r.task })
            let name = t?.displayName ?? r.task
            let icon = TaskIcon.of(r.task)
            return RuleAction(symbol: icon.0, color: icon.1, text: "运行「" + name + "」")
        }
        let names = r.channels.compactMap { id in channels.first(where: { $0.id == id })?.name }
        let to = names.isEmpty ? "（没选渠道）" : names.joined(separator: "、")
        return RuleAction(symbol: "text.bubble.fill", color: Theme.accent, text: "发消息到 " + to)
    }

    private func load() async {
        do {
            rules = try await api.get("rules.list", as: RulesResp.self).rules
            channels = try await api.get("channels.list", as: ChannelsResp.self).channels
            tasks = try await api.get("tasks.list", as: TasksResp.self).tasks
        } catch {
            toast = error.localizedDescription
        }
        presence = try? await api.get("presence.state", as: PresenceState.self, timeout: 15)
        cron = (try? await api.get("cron.list", as: CronResp.self).cron) ?? []
    }

    private func toggle(_ r: Rule, _ on: Bool) async {
        do {
            let new = try await api.get("rules.toggle", ["id": r.id, "enabled": on], as: RuleResp.self).rule
            if let i = rules.firstIndex(where: { $0.id == r.id }) { rules[i] = new }
        } catch {
            toast = error.localizedDescription
        }
    }

    private func delete(_ r: Rule) async {
        do {
            _ = try await api.get("rules.delete", ["id": r.id], as: EmptyResp.self)
            rules.removeAll { $0.id == r.id }
        } catch {
            toast = error.localizedDescription
        }
    }

    private func runNow(_ r: Rule) async {
        do {
            toast = try await api.get("rules.run", ["id": r.id], as: MsgResp.self).msg
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            if let list = try? await api.get("rules.list", as: RulesResp.self) { rules = list.rules }
        } catch {
            toast = error.localizedDescription
        }
    }
}


// MARK: - 卡片组件

extension View {
    func card(padding: CGFloat = 16) -> some View {
        self.padding(padding).glassCard(22)
    }
}

struct SectionTitle: View {
    let text: String
    var trailing: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(text).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
            Spacer()
            if let trailing {
                Text(trailing).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 6)
        .padding(.bottom, -6)
    }
}

/// 一到日七个小圆点，亮的是会执行的日子
struct WeekDots: View {
    let days: [Int]
    var on: Bool = true

    var body: some View {
        HStack(spacing: 5) {
            ForEach(1...7, id: \.self) { d in
                let active = days.contains(d)
                Text(Weekday.names[d - 1])
                    .font(.system(size: 11, weight: active ? .semibold : .regular))
                    .frame(width: 22, height: 22)
                    .foregroundStyle(active ? Color.black.opacity(0.85) : Color.secondary)
                    .background(active ? (on ? Theme.accent : Color.gray) : Color.white.opacity(0.08),
                                in: Circle())
            }
        }
    }
}

/// 下一个要执行的规则
struct NextRun {
    let rule: Rule
    let date: Date

    static func find(_ rules: [Rule], now: Date = Date()) -> NextRun? {
        let cal = Calendar.current
        var best: NextRun?
        for r in rules where r.enabled && !r.isEvent {
          for t in r.times {
            let hm = t.split(separator: ":").compactMap { Int($0) }
            guard hm.count == 2 else { continue }
            for offset in 0..<(r.dates.isEmpty ? 8 : 400) {
                guard let day = cal.date(byAdding: .day, value: offset, to: now),
                      let at = cal.date(bySettingHour: hm[0], minute: hm[1], second: 0, of: day) else { continue }
                if at > now && r.runs(on: at) {
                    if best == nil || at < best!.date { best = NextRun(rule: r, date: at) }
                    break
                }
            }
          }
        }
        return best
    }

    var timeText: String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f.string(from: date)
    }

    var dayText: String {
        let cal = Calendar.current
        if cal.isDateInToday(date) { return "今天" }
        if cal.isDateInTomorrow(date) { return "明天" }
        if !rule.dates.isEmpty || date.timeIntervalSinceNow > 6 * 86400 {
            let c = cal.dateComponents([.month, .day], from: date)
            return "\(c.month ?? 0)月\(c.day ?? 0)日"
        }
        let wd = cal.component(.weekday, from: date)
        return "周" + Weekday.names[(wd == 1 ? 7 : wd - 1) - 1]
    }

    var countdown: String {
        let mins = Int(date.timeIntervalSinceNow / 60) + 1
        if mins < 60 { return "\(mins) 分钟后" }
        let h = mins / 60, m = mins % 60
        if h < 24 { return m == 0 ? "\(h) 小时后" : "\(h) 小时 \(m) 分后" }
        return "\(h / 24) 天后"
    }
}

struct NextRunCard: View {
    let next: NextRun
    let action: RuleAction

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("下一个", systemImage: "alarm.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white.opacity(0.85))
                Spacer()
                Text(next.countdown)
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(.white.opacity(0.18), in: Capsule())
                    .foregroundStyle(.white)
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(next.timeText)
                    .font(.system(size: 44, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                Text(next.dayText)
                    .font(.headline)
                    .opacity(0.85)
            }
            .foregroundStyle(.white)
            HStack(spacing: 6) {
                Image(systemName: action.symbol).font(.caption.weight(.bold))
                Text(next.rule.name + " · " + action.text)
                    .font(.subheadline)
                    .lineLimit(1)
            }
            .foregroundStyle(.white.opacity(0.9))
        }
        .padding(18)
        .background(
            LinearGradient(colors: [ThemeStore.shared.palette.glow1.color.opacity(0.9), ThemeStore.shared.palette.glow2.color.opacity(0.9)],
                           startPoint: .topLeading, endPoint: .bottomTrailing),
            in: RoundedRectangle(cornerRadius: 26, style: .continuous)
        )
        .overlay(RoundedRectangle(cornerRadius: 26, style: .continuous).stroke(.white.opacity(0.18), lineWidth: 0.8))
        .shadow(color: ThemeStore.shared.palette.glow2.color.opacity(0.35), radius: 16, y: 6)
        .padding(.top, 4)
    }
}

struct EmptyRulesCard: View {
    let onAdd: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            IconTile(symbol: "alarm", color: Theme.accent, size: 48)
            Text("还没有定时规则").font(.headline)
            Text("设定几点发消息，或者几点运行某个任务")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button(action: onAdd) {
                Text("新建规则")
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 18)
                    .padding(.vertical, 8)
                    .foregroundStyle(Color.black.opacity(0.85))
                    .background(Theme.accent.gradient, in: Capsule())
            }
            .buttonStyle(.plain)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .card()
    }
}

struct RuleAction {
    let symbol: String
    let color: Color
    let text: String
}

/// 规则卡片
struct RuleCard: View {
    let rule: Rule
    let action: RuleAction
    var eventText: String? = nil
    let onToggle: (Bool) -> Void

    private var lastOK: Bool { rule.lastOk ?? false }

    private var lastText: String {
        let when: String = shortTime(rule.lastRun ?? "")
        return (lastOK ? "上次成功 · " : "上次失败 · ") + when
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 6) {
                  if let eventText {
                    HStack(spacing: 6) {
                        Image(systemName: "bolt.fill").foregroundStyle(.yellow)
                        Text("当").foregroundStyle(.secondary)
                    }
                    .font(.caption.weight(.bold))
                    Text(eventText)
                        .font(.system(size: 26, weight: .bold, design: .rounded))
                        .lineLimit(2)
                        .minimumScaleFactor(0.6)
                        .foregroundStyle(rule.enabled ? Color.primary : Color.secondary)
                    if !rule.conds.isEmpty || !rule.winFrom.isEmpty {
                        Text(RuleText.extra(rule))
                            .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                    WeekDots(days: rule.days, on: rule.enabled)
                  } else {
                    Text(rule.times.joined(separator: "  "))
                        .font(.system(size: rule.times.count == 1 ? 42 : (rule.times.count == 2 ? 34 : 26), weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .lineLimit(2)
                        .minimumScaleFactor(0.6)
                        .foregroundStyle(rule.enabled ? Color.primary : Color.secondary)
                    if rule.dates.isEmpty {
                        WeekDots(days: rule.days, on: rule.enabled)
                    } else {
                        HStack(spacing: 6) {
                            Image(systemName: "calendar")
                            Text(rule.datesText).lineLimit(2)
                            if rule.datesAllPast {
                                Text("已过期").font(.caption2.weight(.bold))
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(Color.gray.opacity(0.3), in: Capsule())
                            }
                        }
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(rule.enabled && !rule.datesAllPast ? Theme.accent : Color.secondary)
                    }
                  }
                }
                Spacer()
                Toggle("", isOn: Binding(get: { rule.enabled }, set: { onToggle($0) }))
                    .labelsHidden()
                    .tint(.green)
            }

            RowDivider()

            HStack(spacing: 12) {
                GradientIcon(symbol: action.symbol, colors: rule.enabled ? (action.color, action.color.opacity(0.6)) : (.gray, .gray.opacity(0.6)), size: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(rule.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(rule.enabled ? action.color : Color.secondary)
                    Text(action.text)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                if rule.cloud {
                    Image(systemName: "icloud.fill")
                        .font(.footnote)
                        .foregroundStyle(Theme.accent.opacity(rule.enabled ? 0.85 : 0.4))
                }
            }

            if rule.lastRun != nil {
                HStack(spacing: 5) {
                    Circle().fill(lastOK ? Theme.up : Theme.down).frame(width: 6, height: 6)
                    Text(lastText)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                    if !lastOK, let m = rule.lastMsg, !m.isEmpty {
                        Text(m).font(.caption2).foregroundStyle(.red).lineLimit(1)
                    }
                }
            }
        }
        .card()
        .opacity(rule.enabled ? 1 : 0.72)
    }
}

/// 系统定时（crontab）卡片
struct CronCard: View {
    let items: [CronItem]
    @Binding var expanded: Bool
    let onTap: (CronItem) -> Void

    var body: some View {
        VStack(spacing: 0) {
            Button {
                withAnimation(.snappy) { expanded.toggle() }
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "terminal.fill", colors: (Color(white: 0.55), Color(white: 0.30)), size: 34)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("路由器原有的定时脚本").font(.subheadline.weight(.semibold))
                        Text("\(items.filter { $0.isEnabled }.count) 个开启 · 点开可改时间或停用")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.down")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(expanded ? 0 : -90))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if expanded {
                VStack(spacing: 0) {
                    ForEach(items) { c in
                        RowDivider().padding(.leading, 46)
                        Button { onTap(c) } label: { CronLine(item: c) }
                            .buttonStyle(.plain)
                    }
                }
                .padding(.top, 8)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .card()
    }
}

struct CronLine: View {
    let item: CronItem

    private var timeText: String {
        if let t = item.time { return t }
        if item.mode == "interval" { return "每\(item.every ?? 1)时" }
        return "自定义"
    }

    private var repeatText: String {
        if !item.isEnabled { return "已停用" }
        if let d = item.days, item.mode == "daily" { return Weekday.describe(d) }
        return item.when
    }

    var body: some View {
        let icon = TaskIcon.pair(item.what)
        HStack(spacing: 12) {
            GradientIcon(symbol: icon.0, colors: item.isEnabled ? (icon.1, icon.2) : (.gray, .gray.opacity(0.6)), size: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.what.replacingOccurrences(of: ".py", with: ""))
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                Text(repeatText)
                    .font(.caption)
                    .foregroundStyle(item.isEnabled ? Color.secondary : Color.orange)
            }
            Spacer()
            Text(timeText)
                .font(.system(size: 20, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(item.isEnabled ? Color.primary : Color.secondary)
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
        .opacity(item.isEnabled ? 1 : 0.6)
    }
}

// MARK: - 编辑规则

struct RuleEditor: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss

    @State var rule: Rule
    @State var channels: [Channel]
    @State var tasks: [TaskItem]
    @State var presence: PresenceState?
    let onSaved: (Rule) -> Void
    @State private var loadingLists = false
    @State private var editingStep: RuleStep?
    @State private var editingStepIndex: Int?

    @State private var times: [Date] = []
    @State private var byDate = false
    @State private var dateSel: Set<DateComponents> = []
    @State private var saving = false
    @State private var error: String?

    private var isNew: Bool { rule.id.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
            Group {
                Section {
                    TextField(rule.isEvent ? "名字，比如「到家开灯」" : "名字，比如「早安提醒」", text: $rule.name)
                    Picker("怎么触发", selection: $rule.trigger) {
                        Text("到点").tag("time")
                        Text("当……时").tag("event")
                    }
                    .pickerStyle(.segmented)
                } footer: {
                    if rule.isEvent {
                        Text("事情一发生就做：有人到家 / 出门、家里没人了、传感器触发、虚拟开关被打开、按钮被按……")
                    }
                }

                if rule.isEvent {
                    RuleEventSections(rule: $rule, st: presence)
                } else {
                Section {
                    ForEach(times.indices, id: \.self) { i in
                        HStack {
                            DatePicker(times.count > 1 ? "时间 \(i + 1)" : "时间",
                                       selection: Binding(get: { i < times.count ? times[i] : Date() },
                                                          set: { if i < times.count { times[i] = $0 } }),
                                       displayedComponents: .hourAndMinute)
                                .environment(\.locale, Locale(identifier: "zh_CN"))
                            if times.count > 1 {
                                Button {
                                    withAnimation { if i < times.count { times.remove(at: i) } }
                                } label: {
                                    Image(systemName: "minus.circle.fill").foregroundStyle(Theme.down)
                                }
                                .buttonStyle(.borderless)
                            }
                        }
                    }
                    if times.count < 12 {
                        Button {
                            let last = times.last ?? Date()
                            withAnimation { times.append(Calendar.current.date(byAdding: .hour, value: 1, to: last) ?? last) }
                        } label: {
                            Label("再加一个时间", systemImage: "plus.circle.fill")
                        }
                    }
                    Picker("重复", selection: Binding(get: { byDate ? "dates" : preset },
                                                       set: { v in withAnimation { if v == "dates" { byDate = true } else { byDate = false; applyPreset(v) } } })) {
                        Text("每天").tag("all")
                        Text("工作日").tag("work")
                        Text("周末").tag("weekend")
                        Text("自定义").tag("custom")
                        Text("指定日期").tag("dates")
                    }
                    .pickerStyle(.segmented)
                    if byDate {
                        MultiDatePicker("选日期", selection: $dateSel, in: Calendar.current.startOfDay(for: Date())...)
                            .environment(\.locale, Locale(identifier: "zh_CN"))
                        if !dateSel.isEmpty {
                            Text("已选：" + pickedText)
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    } else {
                        WeekdayChips(days: $rule.days)
                    }
                } header: {
                    Text("什么时候")
                } footer: {
                    if byDate {
                        Text("只在选中的那几天执行，每天按上面的时间点各执行一次。比如选 25、26、27 号，时间 08:00 和 16:00，一共发 6 次。日子都过了以后这条规则就不会再执行。")
                    } else if times.count > 1 {
                        Text("每个时间点都会执行一次。")
                    }
                }
                if presence != nil || !rule.conds.isEmpty {
                    RuleCondsSection(rule: $rule, st: presence)
                }
                }

                Section {
                    Picker("动作", selection: $rule.action) {
                        Text("发消息").tag("message")
                        Text("跑任务").tag("task")
                        Text("电饭锅").tag("cooker")
                        Text("音箱").tag("speak")
                        Text("虚拟").tag("virtual")
                    }
                    .pickerStyle(.segmented)

                    if rule.action == "message" {
                        TextField("标题（可不填）", text: $rule.title)
                        VarTextEditor(text: $rule.content, placeholder: "消息内容", minHeight: 100)
                    } else if rule.action == "speak" {
                        VarTextEditor(text: $rule.content, placeholder: "音箱要念的话", minHeight: 80)
                        Picker("口音", selection: $rule.speakLang) {
                            Text("默认").tag("")
                            Text("普通话").tag("普通话")
                            Text("粤语").tag("粤语")
                        }
                        Picker("没人的时候", selection: $rule.speakSensor) {
                            Text("按音箱设置").tag("")
                            Text("照样念").tag("off")
                            Text("有人才念").tag("on")
                        }
                    } else if rule.action == "virtual" {
                        VirtualActionPickers(vid: $rule.vid, vop: $rule.vop, st: presence)
                    } else if rule.action == "cooker" {
                        Picker("提醒发给", selection: $rule.cookerTo) {
                            Text("电饭锅默认").tag("")
                            Text("全部").tag("全部")
                            ForEach(wecomNames, id: \.self) { n in Text(n).tag(n) }
                        }
                    } else {
                        Picker("任务", selection: $rule.task) {
                            Text("请选择").tag("")
                            ForEach(tasks.filter { $0.isScript }) { t in Text("📜 " + t.displayName).tag(t.name) }
                            ForEach(tasks.filter { !$0.isScript }) { t in Text(t.displayName).tag(t.name) }
                        }
                    }
                } header: {
                    Text("做什么")
                } footer: {
                    if rule.action == "speak" {
                        Text("到点让小爱音箱念这句话。「照样念」= 不管厨房有没有人都念；「有人才念」= 没人就不念。音箱在路由器上，云端兜底替不了。")
                    } else if rule.action == "cooker" {
                        Text("到点检查这一顿（早餐 / 午饭 / 晚饭）有没有煮：没煮就推送提醒，煮了或正在煮就不打扰。只读，不会控制电饭锅。时间要设在某一顿的时段里，比如午饭设 11:00。")
                    } else if rule.action == "task" {
                        Text("任务自己会推送的内容（比如脚本里的 push、Emby 保活的企业微信通知）照常发到它自己设置的渠道，这里不用管。")
                    }
                }

                thenSection

                if rule.action == "task" {
                    Section {
                        Toggle("跑完再推一条「成功 / 失败」", isOn: $rule.notifyResult)
                        if !rule.isEvent {
                            Toggle("路由器没按时运行时，云端提醒我", isOn: $rule.cloud)
                        }
                        if rule.cloud && !rule.isEvent {
                            Stepper("超过 \(rule.cloudDelay) 分钟没运行就提醒", value: $rule.cloudDelay, in: 2...60)
                        }
                    } header: {
                        Text("额外提醒（可选）")
                    } footer: {
                        Text("云端没法替路由器跑任务，只能在路由器断电、断网没运行时发一条「没执行」提醒。需要先在「设置 → 云端兜底」里配好。")
                    }
                }

                if rule.action == "message" || (rule.action == "task" && (rule.notifyResult || rule.cloud)) {
                Section {
                    if channels.isEmpty {
                        HStack {
                            Text(loadingLists ? "正在读取推送渠道…" : "没读到推送渠道，关掉重新打开试试")
                                .foregroundStyle(.secondary)
                            if loadingLists { Spacer(); ProgressView() }
                        }
                    }
                    ForEach(channels) { c in
                        Button {
                            if rule.channels.contains(c.id) {
                                rule.channels.removeAll { $0 == c.id }
                            } else {
                                rule.channels.append(c.id)
                            }
                        } label: {
                            HStack {
                                IconTile(symbol: ChannelIcon.of(c).0, color: ChannelIcon.of(c).1, size: 26)
                                Text(c.name).foregroundStyle(.primary)
                                Spacer()
                                if rule.channels.contains(c.id) {
                                    Image(systemName: "checkmark").foregroundStyle(.tint)
                                }
                            }
                        }
                    }
                } header: {
                    Text(rule.action == "task" ? "没执行 / 失败时通知谁" : "推送到")
                } footer: {
                    Text(rule.action == "task"
                         ? "这里只发运行情况（没执行、成功 / 失败），不是提醒内容；提醒内容由脚本自己推，在脚本里设发给谁。云端提醒没选渠道时，发到离线告警的渠道。"
                         : "可以多选。Webhook 在「提醒」页右上角的「推送渠道」里添加。")
                }
                }

                if rule.action == "message" && !rule.isEvent {
                    Section {
                        Toggle("云端兜底", isOn: $rule.cloud)
                        if rule.cloud {
                            Stepper("没发出去的话，\(rule.cloudDelay) 分钟后补发", value: $rule.cloudDelay, in: 2...60)
                        }
                    } footer: {
                        Text("路由器到点没发出去（断电、断网）时，由 Cloudflare 把没发成功的渠道补发一遍。需要先在「设置 → 云端兜底」里配好。")
                    }
                }

                if let last = rule.lastRun {
                    Section("上次执行") {
                        Text(last)
                        if let m = rule.lastMsg, !m.isEmpty {
                            Text(m).font(.caption).foregroundStyle((rule.lastOk ?? false) ? Color.green : Color.red)
                        }
                    }
                }

                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .listRowBackground(GlassRow())
        }
        .glassList()
            .sheet(item: $editingStep) { s in
                StepEditorSheet(step: s, channels: channels, tasks: tasks, st: presence) { saved in
                    if let i = editingStepIndex, i < rule.then.count { rule.then[i] = saved } else { rule.then.append(saved) }
                }
                .environmentObject(api)
            }
            .navigationTitle(isNew ? "新建规则" : "编辑规则")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("保存") { Task { await save() } }
                            .disabled(rule.name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .onAppear {
                if times.isEmpty { times = (rule.times.isEmpty ? ["06:30"] : rule.times).map(dateFrom) }
                if !rule.dates.isEmpty && dateSel.isEmpty {
                    byDate = true
                    dateSel = Set(rule.dates.compactMap { Rule.dayFmt.date(from: $0) }.map {
                        Calendar.current.dateComponents([.calendar, .era, .year, .month, .day], from: $0)
                    })
                }
            }
            .task {
                // 打开时渠道 / 任务还没读到（比如路由器刚重启），自己再读一次
                if presence == nil { presence = try? await api.get("presence.state", as: PresenceState.self, timeout: 15) }
                guard channels.isEmpty || tasks.isEmpty else { return }
                loadingLists = true
                defer { loadingLists = false }
                for _ in 0..<3 {
                    if channels.isEmpty, let c = try? await api.get("channels.list", as: ChannelsResp.self).channels { channels = c }
                    if tasks.isEmpty, let t = try? await api.get("tasks.list", as: TasksResp.self).tasks { tasks = t }
                    if presence == nil { presence = try? await api.get("presence.state", as: PresenceState.self, timeout: 15) }
                    if !channels.isEmpty && !tasks.isEmpty { break }
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                }
            }
        }
    }

    private var preset: String {
        WeekdayChips.preset(rule.days)
    }

    /// 「接着做」：一条规则可以连着做好几件事
    private var thenSection: some View {
        Section {
            ForEach(Array(rule.then.enumerated()), id: \.element.id) { i, s in
                let d = RuleText.step(s, st: presence, channels: channels, tasks: tasks)
                Button {
                    editingStepIndex = i
                    editingStep = s
                } label: {
                    HStack(spacing: 10) {
                        Text("\(i + 2)").font(.caption.weight(.bold)).foregroundStyle(.secondary).frame(width: 18)
                        Image(systemName: d.0).foregroundStyle(d.2).frame(width: 22)
                        Text(d.1).foregroundStyle(.primary).lineLimit(2)
                    }
                }
            }
            .onDelete { rule.then.remove(atOffsets: $0) }
            .onMove { rule.then.move(fromOffsets: $0, toOffset: $1) }
            if rule.then.count < 8 {
                Button {
                    editingStepIndex = nil
                    editingStep = RuleStep()
                } label: { Label("再加一个动作", systemImage: "plus.circle.fill") }
            }
        } header: { Text("接着做（可选）") } footer: {
            Text("上面的动作做完，按顺序接着做这些。比如：打开「回家模式」→ 音箱念「欢迎回家」→ 推送到企业微信。左滑删除。")
        }
    }

    /// 企业微信应用的名字（电饭锅只能推企业微信应用）
    private var wecomNames: [String] {
        channels.filter { $0.id.hasPrefix("wecom:") }.map { String($0.id.dropFirst(6)) }
    }

    /// 选中的日期，排好序的 yyyy-MM-dd
    private var pickedDates: [String] {
        dateSel.compactMap { Calendar.current.date(from: $0) }.map { Rule.dayFmt.string(from: $0) }.sorted()
    }

    private var pickedText: String {
        var r = Rule()
        r.dates = pickedDates
        return r.datesText
    }

    private func applyPreset(_ p: String) {
        if let d = WeekdayChips.days(for: p) { rule.days = d }
    }

    private func dateFrom(_ hm: String) -> Date {
        let parts = hm.split(separator: ":").compactMap { Int($0) }
        var c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        c.hour = parts.first ?? 6
        c.minute = parts.count > 1 ? parts[1] : 30
        return Calendar.current.date(from: c) ?? Date()
    }

    private func save() async {
        if rule.isEvent {
            rule.times = []
            rule.time = ""
            rule.cloud = false
        } else {
            let hms = times.map { t -> String in
                let c = Calendar.current.dateComponents([.hour, .minute], from: t)
                return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
            }
            rule.times = Array(Set(hms)).sorted()
            rule.time = rule.times.first ?? "06:30"
            if byDate {
                rule.dates = pickedDates
                if rule.dates.isEmpty { self.error = "选至少一个日期"; return }
                rule.days = [1, 2, 3, 4, 5, 6, 7]
            } else {
                rule.dates = []
            }
        }
        saving = true
        defer { saving = false }
        do {
            let saved = try await api.get("rules.save", ["rule": RouterAPI.object(rule)], as: RuleResp.self).rule
            onSaved(saved)
            if !rule.dates.isEmpty && saved.dates.isEmpty {
                rule = saved
                self.error = "路由器端版本太旧，不认「指定日期」，现在会按星期每天执行！先连家里 Wi-Fi 打开 App 让路由器自动更新（或「设置 → 路由器端」点更新），再回来保存一次。"
                return
            }
            if saved.times.count < rule.times.count {
                // 老版本路由器端只认一个时间
                rule = saved
                times = saved.times.map(dateFrom)
                self.error = "只保存了 \(saved.times.first ?? "") 这一个时间：路由器端版本太旧，不支持多个时间。先去「设置 → 路由器端」点更新，再回来加时间。"
                return
            }
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}


// MARK: - 能在光标处插入 {日期} 这类变量的输入框

/// 消息内容输入框 + 「插入」按钮：点按钮把变量插到光标那里（iOS 18 以上），老系统接在末尾
struct VarTextEditor: View {
    @Binding var text: String
    let placeholder: String
    var minHeight: CGFloat = 100

    static let vars: [(String, String)] = [
        ("{日期}", "2026-12-25"), ("{月日}", "12月25日"), ("{几号}", "25"), ("{时间}", "08:00"), ("{星期}", "星期五"),
    ]

    var body: some View {
        if #available(iOS 18.0, *) {
            VarTextEditor18(text: $text, placeholder: placeholder, minHeight: minHeight)
        } else {
            Group {
                ZStack(alignment: .topLeading) {
                    if text.isEmpty {
                        Text(placeholder).foregroundStyle(.tertiary).padding(.top, 8).padding(.leading, 4)
                    }
                    TextEditor(text: $text).frame(minHeight: minHeight)
                }
                VarButtons { text += $0 }
            }
        }
    }
}

@available(iOS 18.0, *)
private struct VarTextEditor18: View {
    @Binding var text: String
    let placeholder: String
    let minHeight: CGFloat
    @State private var sel: TextSelection?

    var body: some View {
        Group {
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text(placeholder).foregroundStyle(.tertiary).padding(.top, 8).padding(.leading, 4)
                }
                TextEditor(text: $text, selection: $sel).frame(minHeight: minHeight)
            }
            VarButtons { insert($0) }
        }
    }

    private func insert(_ v: String) {
        guard let s = sel, case .selection(let r) = s.indices,
              r.lowerBound >= text.startIndex, r.upperBound <= text.endIndex else {
            text += v
            return
        }
        // 换成字符偏移再插，免得旧的 String.Index 落在字符中间
        let lo = text.distance(from: text.startIndex, to: r.lowerBound)
        let hi = text.distance(from: text.startIndex, to: r.upperBound)
        let a = text.index(text.startIndex, offsetBy: lo)
        let b = text.index(text.startIndex, offsetBy: hi)
        text.replaceSubrange(a..<b, with: v)
        let pos = text.index(text.startIndex, offsetBy: lo + v.count)
        sel = TextSelection(insertionPoint: pos)
    }
}

private struct VarButtons: View {
    let onTap: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack {
                    Text("插入：").font(.caption).foregroundStyle(.secondary)
                    ForEach(VarTextEditor.vars, id: \.0) { v in
                        Button(v.0) { onTap(v.0) }
                            .font(.caption)
                            .buttonStyle(.bordered)
                    }
                }
            }
            Text("先点一下要插的位置，再点按钮。发出去时会换成真的：{日期}=2026-12-25，{月日}=12月25日，{几号}=25，{时间}=08:00，{星期}=星期五")
                .font(.caption2).foregroundStyle(.secondary)
        }
    }
}
