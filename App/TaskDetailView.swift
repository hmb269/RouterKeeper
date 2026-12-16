import SwiftUI

/// 任务详情：运行、参数（原「脚本参数」）、什么时候自动运行
struct TaskDetailView: View {
    @EnvironmentObject var api: RouterAPI

    let task: TaskItem

    @State private var current: TaskItem?
    @State private var group: SettingGroup?
    @State private var cron: [CronItem] = []
    @State private var rules: [Rule] = []
    @State private var channels: [Channel] = []
    @State private var allTasks: [TaskItem] = []

    @State private var editingSetting: SettingItem?
    @State private var editingCron: CronItem?
    @State private var editingRule: Rule?
    @State private var confirmUndo = false
    @State private var toast: String?
    @State private var loaded = false

    private var t: TaskItem { current ?? task }
    private var scriptFile: String { (t.script ?? "").split(separator: "/").last.map(String.init) ?? "" }

    var body: some View {
        List {
            Group {
            Section {
                header
            }

            if let g = group {
                Section {
                    ForEach(g.items) { it in
                        Button {
                            editingSetting = it
                        } label: {
                            HStack {
                                Text(it.label).foregroundStyle(.primary)
                                Spacer()
                                Text(display(it))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Image(systemName: "chevron.right")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .disabled(!it.found)
                    }
                } header: {
                    Text("参数")
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("改完下次运行时生效，修改前自动备份。")
                        if g.backups > 0 {
                            Button("恢复上一版（还有 \(g.backups) 份备份）") { confirmUndo = true }
                                .font(.footnote)
                        }
                    }
                }
            }

            Section {
                if cron.isEmpty && rules.isEmpty && loaded {
                    Text("没有设置自动运行").foregroundStyle(.secondary)
                }
                ForEach(cron) { c in
                    Button {
                        editingCron = c
                    } label: {
                        scheduleRow(time: cronTime(c), title: c.isEnabled ? c.when : "已停用",
                                    tag: "系统定时", on: c.isEnabled)
                    }
                }
                ForEach(rules) { r in
                    Button {
                        editingRule = r
                    } label: {
                        scheduleRow(time: r.times.joined(separator: "\n"), title: (r.dates.isEmpty ? Weekday.describe(r.days) : r.datesText) + " · " + r.name,
                                    tag: r.cloud ? "规则 ☁️" : "规则", on: r.enabled)
                    }
                }
                Button {
                    var r = Rule()
                    r.name = t.displayName
                    r.action = "task"
                    r.task = t.name
                    r.notifyResult = false
                    editingRule = r
                } label: {
                    Label("添加定时规则", systemImage: "plus.circle.fill")
                }
            } header: {
                Text("自动运行")
            }
        }
            .listRowBackground(GlassRow())
        }
        .glassList()
        .navigationTitle(t.displayName)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            await load()
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if t.running { await refreshTask() }
            }
        }
        .sheet(item: $editingSetting) { it in
            if let g = group {
                SettingEditSheet(group: g, item: it) { updated in
                    group = updated
                    toast = "已保存"
                }
                .environmentObject(api)
            }
        }
        .sheet(item: $editingCron) { c in
            CronEditor(item: c) { list in
                cron = match(list)
                toast = "已修改"
            }
            .environmentObject(api)
        }
        .sheet(item: $editingRule) { r in
            RuleEditor(rule: r, channels: channels, tasks: allTasks) { _ in
                toast = "已保存"
                Task { await load() }
            }
            .environmentObject(api)
        }
        .confirmationDialog("把参数恢复到上一次修改之前？", isPresented: $confirmUndo, titleVisibility: .visible) {
            Button("恢复", role: .destructive) { Task { await undo() } }
        }
        .toast($toast)
    }

    // MARK: - 顶部卡片

    private var statusText: String {
        if t.running { return "运行中 · " + (t.startedAt.map(shortTime) ?? "") + " 开始" }
        guard let end = t.finishedAt else { return "这次开机后还没运行过" }
        return (t.returncode == 0 ? "上次成功 · " : "上次失败 · ") + shortTime(end)
    }

    private var statusColor: Color {
        if t.running { return .orange }
        guard t.finishedAt != nil else { return .secondary }
        return t.returncode == 0 ? .green : .red
    }

    private var header: some View {
        let icon = TaskIcon.of(t.name)
        return VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 14) {
                IconTile(symbol: icon.0, color: icon.1, size: 52)
                VStack(alignment: .leading, spacing: 4) {
                    Text(t.displayName).font(.title3.weight(.semibold))
                    HStack(spacing: 5) {
                        Circle().fill(statusColor).frame(width: 7, height: 7)
                        Text(statusText).font(.subheadline).foregroundStyle(statusColor)
                    }
                }
            }
            HStack(spacing: 6) {
                Pill(text: t.name)
                if !scriptFile.isEmpty { Pill(text: scriptFile) }
            }
            Button {
                Task { await run() }
            } label: {
                HStack {
                    if t.running {
                        ProgressView().tint(.white)
                    } else {
                        Image(systemName: "play.fill")
                    }
                    Text(t.running ? "运行中…" : "立即运行")
                }
                .font(.headline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .foregroundStyle(.white)
                .background(Theme.accent.gradient, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(t.running)
        }
        .padding(.vertical, 8)
    }

    private func scheduleRow(time: String, title: String, tag: String, on: Bool) -> some View {
        HStack(spacing: 12) {
            Text(time)
                .font(.system(size: 22, weight: .regular, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(on ? Color.primary : Color.secondary)
                .frame(minWidth: 64, alignment: .leading)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline).foregroundStyle(.primary).lineLimit(1)
                Text(tag).font(.caption2).foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .opacity(on ? 1 : 0.55)
    }

    private func cronTime(_ c: CronItem) -> String {
        if let tm = c.time { return tm }
        if c.mode == "interval" { return "每\(c.every ?? 1)h" }
        return "⋯"
    }

    private func display(_ it: SettingItem) -> String {
        if !it.found { return "脚本里没找到" }
        if it.isSecret { return (it.isSet ?? false) ? it.value : "未设置" }
        return it.value.isEmpty ? "（空）" : it.value
    }

    // MARK: - 数据

    private func match(_ list: [CronItem]) -> [CronItem] {
        guard !scriptFile.isEmpty else { return [] }
        return list.filter { ($0.command ?? $0.raw).contains(scriptFile) }
    }

    private func refreshTask() async {
        if let list = try? await api.get("tasks.list", as: TasksResp.self).tasks {
            allTasks = list
            current = list.first(where: { $0.name == task.name })
        }
    }

    private func load() async {
        await refreshTask()
        if let groups = try? await api.get("settings.list", as: SettingsResp.self).groups {
            group = groups.first(where: { !scriptFile.isEmpty && $0.file == t.script && $0.exists })
        }
        if let list = try? await api.get("cron.list", as: CronResp.self).cron {
            cron = match(list)
        }
        if let list = try? await api.get("rules.list", as: RulesResp.self).rules {
            rules = list.filter { $0.action == "task" && $0.task == task.name }
        }
        channels = (try? await api.get("channels.list", as: ChannelsResp.self).channels) ?? []
        loaded = true
    }

    private func run() async {
        do {
            toast = try await api.get("tasks.run", ["name": t.name], as: MsgResp.self).msg
            try? await Task.sleep(nanoseconds: 800_000_000)
            await refreshTask()
        } catch {
            toast = error.localizedDescription
        }
    }

    private func undo() async {
        guard let g = group else { return }
        do {
            group = try await api.get("settings.undo", ["file": g.file], as: SettingGroup.self)
            toast = "已恢复"
        } catch {
            toast = error.localizedDescription
        }
    }
}
