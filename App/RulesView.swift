import SwiftUI

/// 自动化页：定时规则 + 原有 crontab（只读）
struct RulesView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var rules: [Rule] = []
    @State private var cron: [CronItem] = []
    @State private var channels: [Channel] = []
    @State private var tasks: [TaskItem] = []
    @State private var editing: Rule?
    @State private var editingCron: CronItem?
    @State private var showCron = false
    @State private var toast: String?

    var body: some View {
        NavigationStack {
            ConnectionGate {
                List {
                    Section {
                        if rules.isEmpty {
                            VStack(spacing: 8) {
                                Image(systemName: "alarm")
                                    .font(.system(size: 34, weight: .light))
                                    .foregroundStyle(.secondary)
                                Text("还没有定时规则").font(.headline)
                                Text("点右上角 ＋，设定几点发消息或运行任务")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 18)
                        }
                        ForEach(rules) { r in
                            RuleRow(rule: r,
                                    action: actionInfo(r),
                                    onToggle: { on in Task { await toggle(r, on) } })
                                .contentShape(Rectangle())
                                .onTapGesture { editing = r }
                                .swipeActions(edge: .trailing) {
                                    Button(role: .destructive) {
                                        Task { await delete(r) }
                                    } label: { Label("删除", systemImage: "trash") }
                                }
                                .swipeActions(edge: .leading) {
                                    Button {
                                        Task { await runNow(r) }
                                    } label: { Label("立即执行", systemImage: "play.fill") }
                                    .tint(.green)
                                }
                        }
                    } header: {
                        Text("定时规则")
                    } footer: {
                        Text("到点由路由器自己执行，手机关机也照常。左滑删除，右滑立即执行一次。")
                    }

                    if !cron.isEmpty {
                        Section {
                            DisclosureGroup(isExpanded: $showCron) {
                                ForEach(cron) { c in
                                    CronRow(item: c)
                                        .contentShape(Rectangle())
                                        .onTapGesture { editingCron = c }
                                }
                            } label: {
                                HStack(spacing: 12) {
                                    IconTile(symbol: "terminal", color: .gray)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("系统定时（crontab）")
                                        Text("\(cron.count) 个脚本，原来写在路由器里的")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                .padding(.vertical, 2)
                            }
                        } footer: {
                            Text("点一项可以改时间或停用，执行的命令本身不能在 App 里改。")
                        }
                    }
                }
                .refreshable { await load() }
            }
            .navigationTitle("自动化")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        editing = Rule()
                    } label: { Image(systemName: "plus") }
                    .disabled(!api.isConnected)
                }
            }
            .sheet(item: $editing) { rule in
                RuleEditor(rule: rule, channels: channels, tasks: tasks) { saved in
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

struct RuleAction {
    let symbol: String
    let color: Color
    let text: String
}

/// 闹钟样式的规则行：大号时间 + 重复 + 做什么
struct RuleRow: View {
    let rule: Rule
    let action: RuleAction
    let onToggle: (Bool) -> Void

    private var lastOK: Bool { rule.lastOk ?? false }

    private var lastText: String {
        let mark: String = lastOK ? "上次成功 · " : "上次失败 · "
        let when: String = shortTime(rule.lastRun ?? "")
        let msg: String = lastOK ? "" : "  " + (rule.lastMsg ?? "")
        return mark + when + msg
    }

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(rule.time)
                        .font(.system(size: 36, weight: .light, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(rule.enabled ? Color.primary : Color.secondary)
                    Text(Weekday.describe(rule.days))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    if rule.cloud {
                        Image(systemName: "icloud.fill")
                            .font(.caption)
                            .foregroundStyle(Theme.accent.opacity(0.8))
                    }
                }
                Text(rule.name)
                    .font(.subheadline.weight(.semibold))
                HStack(spacing: 6) {
                    Image(systemName: action.symbol)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.white)
                        .frame(width: 18, height: 18)
                        .background(action.color.gradient, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                    Text(action.text)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                if rule.lastRun != nil {
                    Text(lastText)
                        .font(.caption2)
                        .foregroundStyle(lastOK ? Color.green : Color.red)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 4)
            Toggle("", isOn: Binding(get: { rule.enabled }, set: { onToggle($0) }))
                .labelsHidden()
                .tint(.green)
        }
        .padding(.vertical, 4)
        .opacity(rule.enabled ? 1 : 0.6)
    }
}

/// crontab 里的一行
struct CronRow: View {
    let item: CronItem

    var body: some View {
        let icon = TaskIcon.of(item.what)
        HStack(spacing: 12) {
            IconTile(symbol: icon.0, color: icon.1, size: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.what).font(.subheadline)
                Text(item.isEnabled ? item.when : "已停用")
                    .font(.caption)
                    .foregroundStyle(item.isEnabled ? Color.secondary : Color.orange)
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .opacity(item.isEnabled ? 1 : 0.55)
        .padding(.vertical, 2)
    }
}

// MARK: - 编辑规则

struct RuleEditor: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss

    @State var rule: Rule
    let channels: [Channel]
    let tasks: [TaskItem]
    let onSaved: (Rule) -> Void

    @State private var time = Date()
    @State private var saving = false
    @State private var error: String?

    private var isNew: Bool { rule.id.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("名字，比如「早安提醒」", text: $rule.name)
                }

                Section("什么时候") {
                    DatePicker("时间", selection: $time, displayedComponents: .hourAndMinute)
                        .environment(\.locale, Locale(identifier: "zh_CN"))
                    Picker("重复", selection: Binding(get: { preset }, set: { applyPreset($0) })) {
                        Text("每天").tag("all")
                        Text("工作日").tag("work")
                        Text("周末").tag("weekend")
                        Text("自定义").tag("custom")
                    }
                    .pickerStyle(.segmented)
                    WeekdayChips(days: $rule.days)
                }

                Section("做什么") {
                    Picker("动作", selection: $rule.action) {
                        Text("发送消息").tag("message")
                        Text("运行任务").tag("task")
                    }
                    .pickerStyle(.segmented)

                    if rule.action == "message" {
                        TextField("标题（可不填）", text: $rule.title)
                        ZStack(alignment: .topLeading) {
                            if rule.content.isEmpty {
                                Text("消息内容").foregroundStyle(.tertiary).padding(.top, 8).padding(.leading, 4)
                            }
                            TextEditor(text: $rule.content).frame(minHeight: 100)
                        }
                        HStack {
                            Text("插入：").font(.caption).foregroundStyle(.secondary)
                            ForEach(["{日期}", "{时间}", "{星期}"], id: \.self) { v in
                                Button(v) { rule.content += v }
                                    .font(.caption)
                                    .buttonStyle(.bordered)
                            }
                        }
                    } else {
                        Picker("任务", selection: $rule.task) {
                            Text("请选择").tag("")
                            ForEach(tasks.filter { $0.isScript }) { t in Text("📜 " + t.displayName).tag(t.name) }
                            ForEach(tasks.filter { !$0.isScript }) { t in Text(t.displayName).tag(t.name) }
                        }
                        Toggle("完成后把结果推送到下面的渠道", isOn: $rule.notifyResult)
                    }
                }

                Section {
                    if channels.isEmpty {
                        Text("还没有推送渠道").foregroundStyle(.secondary)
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
                    Text("推送到")
                } footer: {
                    Text(rule.action == "task"
                         ? "任务脚本本身发的企业微信推送照常，这里是额外再推一条「完成 / 失败」。"
                         : "可以多选。Webhook 在「推送」页添加。")
                }

                Section {
                    Toggle("云端兜底", isOn: $rule.cloud)
                    if rule.cloud {
                        Stepper("没发出去的话，\(rule.cloudDelay) 分钟后补发", value: $rule.cloudDelay, in: 2...60)
                    }
                } footer: {
                    Text(rule.action == "task"
                         ? "路由器到点没执行这个任务时，由 Cloudflare 推一条告警。需要先在「设置 → 云端兜底」里配好。"
                         : "路由器到点没发出去（断电、断网）时，由 Cloudflare 把没发成功的渠道补发一遍。需要先在「设置 → 云端兜底」里配好。")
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
            .onAppear { time = dateFrom(rule.time) }
        }
    }

    private var preset: String {
        WeekdayChips.preset(rule.days)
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
        let c = Calendar.current.dateComponents([.hour, .minute], from: time)
        rule.time = String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
        saving = true
        defer { saving = false }
        do {
            let saved = try await api.get("rules.save", ["rule": RouterAPI.object(rule)], as: RuleResp.self).rule
            onSaved(saved)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
