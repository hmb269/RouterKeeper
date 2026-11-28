import SwiftUI

struct TasksView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var tasks: [TaskItem] = []
    @State private var info: PingInfo?
    @State private var toast: String?
    @State private var loading = false
    @State private var confirmTask: TaskItem?

    private var builtin: [TaskItem] { tasks.filter { !$0.isScript } }
    private var scripts: [TaskItem] { tasks.filter { $0.isScript } }

    var body: some View {
        NavigationStack {
            ConnectionGate {
                List {
                    if let info {
                        Section {
                            RouterHeroCard(info: info)
                        }
                    }
                    Section {
                        if tasks.isEmpty && loading {
                            ProgressView().frame(maxWidth: .infinity)
                        }
                        ForEach(builtin) { t in
                            TaskRow(task: t) { confirmTask = t }
                        }
                    } header: {
                        Text("内置任务")
                    }
                    Section {
                        if scripts.isEmpty {
                            HStack(spacing: 12) {
                                IconTile(symbol: "plus", color: .indigo.opacity(0.5))
                                Text("在「脚本」页新建的脚本会出现在这里")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.vertical, 2)
                        }
                        ForEach(scripts) { t in
                            TaskRow(task: t) { confirmTask = t }
                        }
                    } header: {
                        Text("我的脚本")
                    }
                    Section {
                        NavigationLink {
                            ScriptSettingsView()
                        } label: {
                            HStack(spacing: 12) {
                                IconTile(symbol: "slider.horizontal.3", color: .gray)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("脚本参数")
                                    Text("Emby 账号密码、贴吧 BDUSS、测速阈值")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                }
                .refreshable { await load() }
            }
            .navigationTitle("路由管家")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink {
                        LogView()
                    } label: {
                        Image(systemName: "doc.text.magnifyingglass")
                    }
                    .disabled(!api.isConnected)
                }
            }
            .confirmationDialog("运行「\(confirmTask?.displayName ?? "")」？",
                                isPresented: Binding(get: { confirmTask != nil },
                                                     set: { if !$0 { confirmTask = nil } }),
                                titleVisibility: .visible) {
                Button("运行") {
                    if let t = confirmTask { Task { await run(t) } }
                }
            }
            .toast($toast)
        }
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            await load()
            // 有任务在跑时每 3 秒刷新一次状态
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if tasks.contains(where: { $0.running }) {
                    await loadTasks()
                }
            }
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        info = try? await api.get("ping", as: PingInfo.self)
        await loadTasks()
    }

    private func loadTasks() async {
        do {
            tasks = try await api.get("tasks.list", as: TasksResp.self).tasks
        } catch {
            toast = error.localizedDescription
        }
    }

    private func run(_ t: TaskItem) async {
        do {
            let r = try await api.get("tasks.run", ["name": t.name], as: MsgResp.self)
            toast = r.msg
        } catch {
            toast = error.localizedDescription
        }
        await loadTasks()
    }
}

struct TaskRow: View {
    let task: TaskItem
    let onRun: () -> Void

    private var statusText: String {
        if task.running {
            let start = task.startedAt.map(shortTime) ?? ""
            return "运行中 · " + start + " 开始"
        }
        if let end = task.finishedAt {
            let result = task.returncode == 0 ? "成功" : "失败（退出码 \(task.returncode ?? -1)）"
            return result + " · " + shortTime(end)
        }
        return task.isScript ? "脚本" : task.name
    }

    private var statusColor: Color {
        if task.running { return .orange }
        if task.finishedAt != nil { return task.returncode == 0 ? .green : .red }
        return .secondary
    }

    var body: some View {
        let icon = TaskIcon.of(task.name)
        HStack(spacing: 12) {
            IconTile(symbol: icon.0, color: icon.1)
            VStack(alignment: .leading, spacing: 3) {
                Text(task.displayName)
                    .lineLimit(1)
                HStack(spacing: 4) {
                    if task.finishedAt != nil || task.running {
                        Circle().fill(statusColor).frame(width: 6, height: 6)
                    }
                    Text(statusText)
                        .font(.caption)
                        .foregroundStyle(statusColor)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if task.running {
                ProgressView()
                    .frame(width: 34, height: 34)
            } else {
                Button(action: onRun) {
                    Image(systemName: "play.fill")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(Theme.accent.gradient, in: Circle())
                }
                .buttonStyle(.borderless)
            }
        }
        .padding(.vertical, 3)
    }
}

/// 顶部的路由器状态卡片
struct RouterHeroCard: View {
    let info: PingInfo

    private var uptime: String {
        guard let up = info.uptimeH else { return "—" }
        return up >= 48 ? String(format: "%.0f 天", up / 24) : String(format: "%.1f 时", up)
    }

    private var memory: String {
        guard let free = info.memFreeMb else { return "—" }
        return "\(free) MB"
    }

    private var load1: String {
        info.load.split(separator: " ").first.map(String.init) ?? info.load
    }

    private var zoneOK: Bool {
        info.zone.contains("Shanghai") || info.zone.contains("CST")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                IconTile(symbol: "wifi.router", color: Theme.accent, size: 46)
                VStack(alignment: .leading, spacing: 3) {
                    Text("TR3000").font(.title3.weight(.semibold))
                    Text(info.weekday + " " + String(info.time.suffix(8).prefix(5)))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                HStack(spacing: 5) {
                    Circle().fill(Color.green).frame(width: 8, height: 8)
                    Text("在线").font(.subheadline.weight(.medium)).foregroundStyle(.green)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Color.green.opacity(0.12), in: Capsule())
            }
            HStack(spacing: 10) {
                metric("已运行", uptime, "clock")
                metric("负载", load1, "cpu")
                metric("可用内存", memory, "memorychip")
            }
            if !zoneOK {
                Label("路由器时区不是北京时间，定时规则会按路由器的时间执行", systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
        }
        .padding(.vertical, 6)
    }

    private func metric(_ title: String, _ value: String, _ symbol: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(title, systemImage: symbol)
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(value)
                .font(.system(.callout, design: .rounded).weight(.semibold))
                .monospacedDigit()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
}

/// "2026-11-28 06:30:00" → 今天 06:30 / 11-27 06:30
func shortTime(_ s: String) -> String {
    let parts = s.split(separator: " ")
    guard parts.count >= 2 else { return s }
    let date = String(parts[0]), time = String(parts[1].prefix(5))
    let f = DateFormatter()
    f.dateFormat = "yyyy-MM-dd"
    if date == f.string(from: Date()) { return "今天 \(time)" }
    return "\(date.suffix(5)) \(time)"
}

struct LogView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var lines: [String] = []
    @State private var error: String?

    var body: some View {
        List {
            if let error {
                Text(error).foregroundStyle(.red)
            }
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .font(.system(.caption, design: .monospaced))
                    .textSelection(.enabled)
            }
        }
        .listStyle(.plain)
        .navigationTitle("运行日志")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            lines = try await api.get("log.tail", ["n": 150], as: LogResp.self).lines
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
