import SwiftUI

struct TasksView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var tasks: [TaskItem] = []
    @State private var info: PingInfo?
    @State private var toast: String?
    @State private var loading = false
    @State private var confirmTask: TaskItem?

    var body: some View {
        NavigationStack {
            ConnectionGate {
                List {
                    if let info {
                        Section {
                            RouterInfoRow(info: info)
                        }
                    }
                    Section("任务") {
                        if tasks.isEmpty && loading {
                            ProgressView().frame(maxWidth: .infinity)
                        }
                        ForEach(tasks) { t in
                            TaskRow(task: t) { confirmTask = t }
                        }
                    }
                    Section {
                        NavigationLink {
                            ScriptSettingsView()
                        } label: {
                            Label("脚本参数", systemImage: "slider.horizontal.3")
                        }
                    } footer: {
                        Text("改 Emby 账号密码、贴吧 BDUSS、测速阈值等，不用打开电脑。")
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
            .confirmationDialog("运行「\(confirmTask?.desc ?? "")」？",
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
            let result = task.returncode == 0 ? "✓ 成功" : "✗ 失败（退出码 \(task.returncode ?? -1)）"
            return result + " · " + shortTime(end)
        }
        return task.name
    }

    private var statusColor: Color {
        if task.running { return .orange }
        if task.finishedAt != nil { return task.returncode == 0 ? .green : .red }
        return .secondary
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(task.desc).font(.body)
                Text(statusText)
                    .font(.caption)
                    .foregroundStyle(statusColor)
            }
            Spacer()
            if task.running {
                ProgressView()
            } else {
                Button(action: onRun) {
                    Image(systemName: "play.fill")
                        .font(.body)
                        .frame(width: 36, height: 36)
                        .background(Color.accentColor.opacity(0.12), in: Circle())
                }
                .buttonStyle(.borderless)
            }
        }
        .padding(.vertical, 2)
    }
}

struct RouterInfoRow: View {
    let info: PingInfo

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Image(systemName: "wifi.router").foregroundStyle(.tint)
                Text("路由器在线").font(.headline)
                Spacer()
                Text("v\(info.version)").font(.caption).foregroundStyle(.secondary)
            }
            Text("\(info.time) \(info.weekday) · \(info.zone)")
                .font(.subheadline)
            HStack(spacing: 14) {
                if let up = info.uptimeH {
                    Label(up >= 48 ? String(format: "%.1f 天", up / 24) : String(format: "%.1f 小时", up),
                          systemImage: "clock")
                }
                Label(info.load, systemImage: "cpu")
                if let free = info.memFreeMb, let total = info.memTotalMb {
                    Label("\(free)/\(total)MB", systemImage: "memorychip")
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            if !info.zone.contains("Shanghai") && !info.zone.contains("CST") {
                Text("⚠️ 路由器时区不是北京时间，定时规则会按路由器的时间执行")
                    .font(.caption).foregroundStyle(.orange)
            }
        }
        .padding(.vertical, 4)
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
