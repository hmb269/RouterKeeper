import SwiftUI
import WidgetKit

/// 任务页的电饭锅卡片：只读，看状态和今天每顿煮了没
struct CookerCard: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: CookerStatus?
    @State private var hidden = false          // 路由器上没有电饭锅模块就不显示
    @State private var loading = false
    @State private var message: String?
    @State private var confirmCheck = false

    var body: some View {
        if !hidden {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) {
                    GradientIcon(symbol: stateIcon, colors: (stateColor, stateColor.opacity(0.55)), size: 44)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(st?.name ?? "电饭锅")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text(st.map { $0.online ? $0.state : "连不上" } ?? "读取中…")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(st == nil ? Color.secondary : stateColor)
                    }
                    Spacer()
                    NavigationLink {
                        CookerSettingsView()
                    } label: {
                        Image(systemName: "gearshape.fill")
                            .font(.system(size: 15, weight: .bold))
                            .foregroundStyle(.primary)
                            .frame(width: 34, height: 34)
                            .glassCapsule()
                    }
                    .buttonStyle(.plain)
                    Menu {
                        Button {
                            Task { await load(refresh: true) }
                        } label: { Label("刷新", systemImage: "arrow.clockwise") }
                        Button {
                            confirmCheck = true
                        } label: { Label("检查这顿煮了没", systemImage: "checklist") }

                    } label: {
                        Group {
                            if loading { ProgressView() } else { Image(systemName: "ellipsis") }
                        }
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(.primary)
                        .frame(width: 34, height: 34)
                        .glassCapsule()
                    }
                }

                if let detail {
                    Text(detail)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let meals = st?.meals, !meals.isEmpty {
                    HStack(spacing: 8) {
                        ForEach(meals, id: \.self) { m in mealChip(m) }
                    }
                }

                if let message {
                    Text(message).font(.caption).foregroundStyle(Theme.accent)
                }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassCard(24)
            .confirmationDialog("检查这顿煮了没？", isPresented: $confirmCheck, titleVisibility: .visible) {
                Button("检查") { Task { await check() } }
            } message: {
                Text("没煮会推送提醒到企业微信；煮了就只在这里告诉你。")
            }
            .task(id: api.connectGeneration) {
                guard api.isConnected else { return }
                while !Task.isCancelled {
                    await load(refresh: false)
                    if hidden { return }
                    // 煮饭中每 15 秒刷新，其它时候每分钟
                    let busy = st?.code == 2 || st?.code == 5
                    try? await Task.sleep(nanoseconds: (busy ? 15 : 60) * 1_000_000_000)
                }
            }
        }
    }

    // MARK: - 显示

    private var stateColor: Color {
        guard let st, st.online else { return Theme.down }
        switch st.code {
        case 2: return .orange                                   // 煮饭中
        case 3: return Theme.up                                  // 保温中
        case 5: return Color(red: 0.45, green: 0.70, blue: 1.0)  // 预约中
        default: return Color(white: 0.65)                       // 空闲
        }
    }

    private var stateIcon: String {
        guard let st, st.online else { return "wifi.slash" }
        switch st.code {
        case 2: return "flame.fill"
        case 3: return "thermometer.medium"
        case 5: return "clock.fill"
        default: return "fork.knife"
        }
    }

    private var detail: String? {
        guard let st else { return nil }
        var parts: [String] = []
        if !st.online, let e = st.error, !e.isEmpty { parts.append("路由器读不到它：" + String(e.prefix(60))) }
        if let s = st.sinceSec {
            parts.append((st.code == 2 ? "已经煮了 " : "已经保温 ") + dur(s))
        }
        if let p = st.precook, !p.isEmpty { parts.append(p) }
        parts.append(st.today.isEmpty ? "今天还没煮过" : "今天煮过 " + st.today.joined(separator: "、"))
        return parts.joined(separator: " · ")
    }

    private func dur(_ s: Int) -> String {
        let m = s / 60
        return m < 60 ? "\(m) 分钟" : "\(m / 60) 小时 \(m % 60) 分"
    }

    private func mealChip(_ m: CookerMeal) -> some View {
        let (sym, color): (String, Color) = {
            if m.cooked { return ("checkmark.circle.fill", Theme.up) }
            if m.isReserved { return ("clock.fill", Theme.up) }
            switch m.stage {
            case "now": return ("exclamationmark.circle.fill", .orange)
            case "past": return ("minus.circle", Color(white: 0.55))
            default: return ("circle", Color(white: 0.55))
            }
        }()
        return VStack(spacing: 4) {
            HStack(spacing: 4) {
                Image(systemName: sym).foregroundStyle(color)
                Text(m.name).font(.subheadline.weight(.semibold))
            }
            Text(m.cooked ? "煮过了" : m.isReserved ? "已预约" : (m.stage == "now" ? "还没煮" : (m.stage == "past" ? "没煮" : m.from + " 起")))
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 9)
        .background(Color.white.opacity(m.stage == "now" ? 0.10 : 0.05),
                    in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // MARK: - 请求

    private func load(refresh: Bool) async {
        if refresh { loading = true }
        defer { loading = false }
        do {
            let d: [String: Any] = refresh ? ["refresh": true] : [:]
            let old = st?.code
            st = try await api.get("cooker.status", d, as: CookerStatus.self).withReservation()
            if old != st?.code { WidgetCenter.shared.reloadAllTimelines() }   // 状态变了让小组件也刷新
            if refresh { message = nil }
        } catch {
            let m = error.localizedDescription
            if m.contains("没加载") || m.contains("不认识的操作") { hidden = true }   // 没有电饭锅 / 路由器端太旧
            else if refresh { message = m }
        }
    }

    private func check() async {
        loading = true
        defer { loading = false }
        do {
            message = try await api.get("cooker.check", as: MsgResp.self, timeout: 25).msg
        } catch {
            message = error.localizedDescription
        }
        await load(refresh: false)
    }
}
