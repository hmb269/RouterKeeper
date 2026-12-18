import SwiftUI

struct TasksView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var tasks: [TaskItem] = []
    @State private var info: PingInfo?
    @State private var toast: String?
    @State private var confirmTask: TaskItem?
    @State private var showOrder = false
    @AppStorage("homeCardOrder") private var orderRaw = ""

    private var builtin: [TaskItem] { tasks.filter { !$0.isScript } }
    private var subtitle: String {
        guard api.isConnected else { return "未连接" }
        guard let info else { return "TR3000" }
        return "TR3000 · " + info.weekday + " " + String(info.time.suffix(8).prefix(5))
    }

    private let cols = [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)]

    var body: some View {
        NavigationStack {
            PageScroll(title: "路由管家", subtitle: subtitle) {
                HStack(spacing: 10) {
                    Button { showOrder = true } label: {
                        Image(systemName: "arrow.up.arrow.down")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 42, height: 42)
                            .glassCapsule()
                    }
                    .buttonStyle(.plain)
                    NavigationLink {
                        LogView()
                    } label: {
                        Image(systemName: "doc.text.magnifyingglass")
                            .font(.system(size: 17, weight: .semibold))
                            .foregroundStyle(.primary)
                            .frame(width: 42, height: 42)
                            .glassCapsule()
                    }
                    .buttonStyle(.plain)
                    .disabled(!api.isConnected)
                }
                .padding(.top, 6)
            } content: {
                if api.isConnected {
                    ForEach(HomeCard.order(orderRaw)) { k in
                        card(k)
                    }
                    LazyVGrid(columns: cols, spacing: 12) {
                        ForEach(builtin) { t in
                            NavigationLink(value: t) {
                                TaskCard(task: t)
                            }
                            .buttonStyle(.plain)
                            .overlay(alignment: .topTrailing) {
                                RunButton(running: t.running) { confirmTask = t }
                                    .padding(12)
                            }
                        }
                    }
                    Text("点 ▶ 直接运行；点卡片进去改参数、看什么时候自动运行。自己写的脚本在「脚本」页。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 6)
                } else {
                    GateCard()
                }
            }
            .refreshable { await load() }
            .navigationDestination(for: TaskItem.self) { t in
                TaskDetailView(task: t)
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
            .sheet(isPresented: $showOrder) {
                HomeCardOrderSheet(orderRaw: $orderRaw)
            }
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

    @ViewBuilder
    private func card(_ k: HomeCard) -> some View {
        switch k {
        case .router:
            if let cur = info {
                RouterHeroCard(info: cur) { v in
                    Task {
                        // 等路由器重启完，再读一次版本
                        for _ in 0..<15 {
                            try? await Task.sleep(nanoseconds: 2_000_000_000)
                            if let p = try? await api.get("ping", as: PingInfo.self) {
                                info = p
                                if p.version == v { break }
                            }
                        }
                    }
                }
            }
        case .presence: PresenceCard()
        case .cooker: CookerCard()
        case .speaker: SpeakerCard()
        case .camera: CameraHealthCard()
        case .boardAir: BoardAirCard()
        }
    }

    private func load() async {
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

/// 卡片右上角的运行按钮
struct RunButton: View {
    let running: Bool
    let action: () -> Void

    var body: some View {
        if running {
            ProgressView()
                .frame(width: 34, height: 34)
                .glassCapsule()
        } else {
            Button(action: action) {
                Image(systemName: "play.fill")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Color.black.opacity(0.85))
                    .frame(width: 34, height: 34)
                    .background(Theme.accent.gradient, in: Circle())
            }
            .buttonStyle(.plain)
        }
    }
}

/// 任务页上面那几张卡片，顺序可以自己调（存在这台手机里）
enum HomeCard: String, CaseIterable, Identifiable {
    case router, presence, cooker, speaker, camera, boardAir
    var id: String { rawValue }

    var name: String {
        switch self {
        case .router: return "TR3000 路由器"
        case .presence: return "在家"
        case .cooker: return "电饭锅"
        case .speaker: return "小爱音箱"
        case .camera: return "摄像头体检"
        case .boardAir: return "看板和空气"
        }
    }

    var symbol: String {
        switch self {
        case .router: return "wifi.router.fill"
        case .presence: return "house.fill"
        case .cooker: return "fork.knife"
        case .speaker: return "speaker.wave.2.fill"
        case .camera: return "video.fill"
        case .boardAir: return "rectangle.on.rectangle.angled"
        }
    }

    static func order(_ raw: String) -> [HomeCard] {
        var list = raw.split(separator: ",").compactMap { HomeCard(rawValue: String($0)) }
        var seen = Set<HomeCard>()
        list = list.filter { seen.insert($0).inserted }
        for c in allCases where !list.contains(c) { list.append(c) }       // 以后新加的卡片排在最后
        return list
    }
}

struct HomeCardOrderSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Binding var orderRaw: String
    @State private var list: [HomeCard] = []

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(list) { c in
                        Label(c.name, systemImage: c.symbol)
                    }
                    .onMove { from, to in
                        list.move(fromOffsets: from, toOffset: to)
                        orderRaw = list.map(\.rawValue).joined(separator: ",")
                    }
                } footer: {
                    Text("按住右边的 ≡ 上下拖。顺序只存在这台手机里。")
                }
                Section {
                    Button("恢复默认顺序") {
                        orderRaw = ""
                        list = HomeCard.allCases
                    }
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("卡片顺序")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
            .onAppear { list = HomeCard.order(orderRaw) }
        }
        .presentationDetents([.medium, .large])
    }
}

/// 家庭看板和空气传感器的入口（从设置页挪过来的）
struct BoardAirCard: View {
    var body: some View {
        CardSection(title: "看板和空气") {
            NavigationLink {
                BoardSettingsView()
            } label: {
                row("家庭看板", "背景颜色、留言、倒数日、按钮、夜间变暗", "rectangle.on.rectangle.angled",
                    (Color(red: 0.55, green: 0.65, blue: 1.0), Color(red: 0.4, green: 0.35, blue: 0.95)))
            }
            .buttonStyle(.plain)
            RowDivider()
            NavigationLink {
                AirSettingsView()
            } label: {
                row("空气与虚拟传感器", "CO₂、PM2.5、温湿度、TVOC，按数值触发", "aqi.medium", AirMetric.co2.colors)
            }
            .buttonStyle(.plain)
        }
    }

    private func row(_ title: String, _ sub: String, _ symbol: String, _ colors: (Color, Color)) -> some View {
        HStack(spacing: 12) {
            GradientIcon(symbol: symbol, colors: colors, size: 32)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(.primary)
                Text(sub).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

/// 任务卡片（双列）
struct TaskCard: View {
    let task: TaskItem

    private var statusText: String {
        if task.running { return "运行中" }
        guard let end = task.finishedAt else { return "这次开机还没运行" }
        return (task.returncode == 0 ? "成功 · " : "失败 · ") + shortTime(end)
    }

    private var statusColor: Color {
        if task.running { return .orange }
        guard task.finishedAt != nil else { return Color.white.opacity(0.3) }
        return task.returncode == 0 ? Theme.up : Theme.down
    }

    var body: some View {
        let icon = TaskIcon.pair(task.name)
        VStack(alignment: .leading, spacing: 10) {
            GradientIcon(symbol: icon.0, colors: (icon.1, icon.2), size: 36)
            Text(task.displayName)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(icon.1)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: 40, alignment: .topLeading)
            HStack(spacing: 5) {
                Circle().fill(statusColor).frame(width: 6, height: 6)
                Text(statusText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .glassCard(22)
    }
}

/// 顶部的路由器状态卡片
struct RouterHeroCard: View {
    let info: PingInfo
    var onUpdated: (String) -> Void = { _ in }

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
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 14) {
                GradientIcon(symbol: "wifi.router.fill", colors: (Theme.accent, ThemeStore.shared.palette.glow2.color), size: 54)
                VStack(alignment: .leading, spacing: 4) {
                    Text("TR3000")
                        .font(.system(size: 26, weight: .bold, design: .rounded))
                    Text("ImmortalWrt · 路由管家 v" + info.version)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                HStack(spacing: 5) {
                    Circle().fill(Theme.up).frame(width: 7, height: 7)
                    Text("在线").font(.caption.weight(.semibold)).foregroundStyle(Theme.up)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Theme.up.opacity(0.14), in: Capsule())
            }
            HStack(spacing: 8) {
                chip("已运行", uptime, Color(red: 0.42, green: 0.86, blue: 1.0))
                chip("负载", load1, Color(red: 1.0, green: 0.62, blue: 0.35))
                chip("可用内存", memory, Color(red: 0.70, green: 0.55, blue: 1.0))
            }
            if !zoneOK {
                Label("路由器时区不是北京时间，定时规则会按路由器的时间执行", systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
            // 路由器端、代理、路由器文件（从设置页挪过来的）
            VStack(alignment: .leading, spacing: 0) {
                RouterUpdateRows(routerVersion: info.version, onUpdated: onUpdated)
                RowDivider()
                ProxyRow()
                RowDivider()
                NavigationLink {
                    FolderView(path: "/root")
                } label: {
                    HStack(spacing: 12) {
                        GradientIcon(symbol: "folder.fill",
                                     colors: (Color(red: 0.40, green: 0.70, blue: 1.0), Color(red: 0.30, green: 0.45, blue: 0.95)),
                                     size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text("路由器文件").font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                            Text("只在家里 Wi-Fi 下能用，改之前自动备份原文件").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 4)
            .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .padding(18)
        .glassCard(26)
    }

    private func chip(_ title: String, _ value: String, _ c: Color) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 4) {
                Circle().fill(c).frame(width: 6, height: 6)
                Text(title).font(.caption2).foregroundStyle(.secondary)
            }
            Text(value)
                .font(.system(size: 18, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(c.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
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
            Group {
            if let error {
                Text(error).foregroundStyle(.red)
            }
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .font(.system(.caption, design: .monospaced))
                    .textSelection(.enabled)
            }
        }
            .listRowBackground(GlassRow())
        }
        .glassList()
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
