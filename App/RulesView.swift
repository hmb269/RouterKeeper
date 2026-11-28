import SwiftUI

/// 自动化页：定时规则 + 原有 crontab（只读）
struct RulesView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var rules: [Rule] = []
    @State private var cron: [CronItem] = []
    @State private var channels: [Channel] = []
    @State private var tasks: [TaskItem] = []
    @State private var editing: Rule?
    @State private var toast: String?

    var body: some View {
        NavigationStack {
            ConnectionGate {
                List {
                    Section {
                        if rules.isEmpty {
                            Text("还没有规则，点右上角 ＋ 新建").foregroundStyle(.secondary)
                        }
                        ForEach(rules) { r in
                            RuleRow(rule: r,
                                    summary: summary(r),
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
                        Text("我的规则")
                    } footer: {
                        Text("到点由路由器自己执行，手机关机也照常。左滑删除，右滑立即执行一次。")
                    }

                    if !cron.isEmpty {
                        Section {
                            ForEach(cron) { c in
                                HStack {
                                    Text(c.what).font(.subheadline)
                                    Spacer()
                                    Text(c.when).font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        } header: {
                            Text("路由器原有定时任务（只读）")
                        } footer: {
                            Text("这些写在 crontab 里，App 不会改动它们。")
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
            .toast($toast)
        }
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            await load()
        }
    }

    private func summary(_ r: Rule) -> String {
        let when = "\(Weekday.describe(r.days)) \(r.time)"
        if r.action == "task" {
            let desc = tasks.first(where: { $0.name == r.task })?.desc ?? r.task
            return "\(when) · 运行「\(desc)」"
        }
        let names = r.channels.compactMap { id in channels.first(where: { $0.id == id })?.name }
        return "\(when) · 推送到 \(names.isEmpty ? "（无渠道）" : names.joined(separator: "、"))"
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

struct RuleRow: View {
    let rule: Rule
    let summary: String
    let onToggle: (Bool) -> Void

    private var lastOK: Bool { rule.lastOk ?? false }

    private var lastText: String {
        let mark: String = lastOK ? "✓ " : "✗ "
        let when: String = shortTime(rule.lastRun ?? "")
        let msg: String = rule.lastMsg ?? ""
        return mark + "上次 " + when + "  " + msg
    }

    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: rule.action == "task" ? "play.rectangle" : "text.bubble")
                        .foregroundStyle(.tint)
                    Text(rule.name).font(.body.weight(.medium))
                }
                Text(summary)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if rule.lastRun != nil {
                    Text(lastText)
                        .font(.caption2)
                        .foregroundStyle(lastOK ? Color.green : Color.red)
                        .lineLimit(2)
                }
            }
            Spacer()
            Toggle("", isOn: Binding(get: { rule.enabled }, set: { onToggle($0) }))
                .labelsHidden()
        }
        .padding(.vertical, 2)
        .opacity(rule.enabled ? 1 : 0.55)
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
                    HStack(spacing: 6) {
                        ForEach(1...7, id: \.self) { d in
                            let on = rule.days.contains(d)
                            Button {
                                if on { rule.days.removeAll { $0 == d } } else { rule.days.append(d) }
                                rule.days.sort()
                            } label: {
                                Text(Weekday.names[d - 1])
                                    .font(.subheadline.weight(.medium))
                                    .frame(maxWidth: .infinity, minHeight: 34)
                                    .background(on ? Color.accentColor : Color.secondary.opacity(0.15),
                                                in: RoundedRectangle(cornerRadius: 8))
                                    .foregroundStyle(on ? Color.white : Color.primary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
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
                            ForEach(tasks) { t in Text(t.desc).tag(t.name) }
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
                                Image(systemName: c.isWebhook ? "link" : "message")
                                    .foregroundStyle(.secondary)
                                    .frame(width: 22)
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
        let s = Set(rule.days)
        if s.count == 7 { return "all" }
        if s == [1, 2, 3, 4, 5] { return "work" }
        if s == [6, 7] { return "weekend" }
        return "custom"
    }

    private func applyPreset(_ p: String) {
        switch p {
        case "all": rule.days = [1, 2, 3, 4, 5, 6, 7]
        case "work": rule.days = [1, 2, 3, 4, 5]
        case "weekend": rule.days = [6, 7]
        default: break
        }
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
