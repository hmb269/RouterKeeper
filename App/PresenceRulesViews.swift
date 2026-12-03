import SwiftUI

/// 在家页的几个子页面都要实时状态：每几秒拉一次 presence.state
@MainActor
final class PresenceLive: ObservableObject {
    @Published var st: PresenceState?
    @Published var error: String?

    func load(_ api: RouterAPI) async {
        do {
            st = try await api.get("presence.state", as: PresenceState.self, timeout: 20)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func poll(_ api: RouterAPI, every sec: Double) async {
        while !Task.isCancelled {
            await load(api)
            try? await Task.sleep(nanoseconds: UInt64(sec * 1_000_000_000))
        }
    }
}

// MARK: - 区域（分房间）

struct PresenceZonesView: View {
    @EnvironmentObject var api: RouterAPI
    @StateObject private var live = PresenceLive()
    @State private var edit: ZoneDraft?
    @State private var toast: String?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                explain
                if let st = live.st {
                    devicesCard(st)
                    zonesCard(st)
                    tuningCard(st)
                } else if let e = live.error {
                    Text(e).foregroundStyle(Theme.down).padding()
                } else {
                    ProgressView().padding(.top, 40)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 110)
        }
        .background(AppBackground())
        .navigationTitle("区域（分房间）")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { edit = ZoneDraft(index: live.st?.zones?.count ?? 0) } label: { Image(systemName: "plus") }
                    .disabled((live.st?.zones?.count ?? 0) >= 8)
            }
        }
        .toast($toast)
        .task(id: api.connectGeneration) { await live.poll(api, every: 3) }
        .sheet(item: $edit) { d in
            ZoneEditSheet(draft: d, live: live) { m in toast = m; Task { await live.load(api) } }
                .environmentObject(api)
        }
    }

    private var explain: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("怎么分区", systemImage: "info.circle.fill").font(.subheadline.weight(.semibold))
            Text("只有一块 ESP32 时，靠信号强弱判断离板子多远：信号强（例如 -40 ~ -60）= 离板子近的房间，信号弱（-75 ~ -90）= 远的房间。给每个区域设一个信号范围，每台设备都会实时判断在哪个区域；每个区域在家庭 App 里有一个「xx有人」传感器。")
                .font(.caption).foregroundStyle(.secondary)
            Text("建议：拿着手机在每个房间站一会，看下面「现在的信号」记下数值，再设范围。墙、人体、手机放兜里都会让信号差十几 dBm，范围之间留点余量。以后想更准可以每个房间放一块 ESP32。")
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(22)
        .padding(.top, 8)
    }

    private func devicesCard(_ st: PresenceState) -> some View {
        CardSection(title: "现在的信号和区域") {
            if st.devices.isEmpty {
                Text("还没有设备").foregroundStyle(.secondary).padding(.vertical, 10)
            }
            ForEach(Array(st.devices.enumerated()), id: \.element.id) { i, d in
                if i > 0 { RowDivider() }
                HStack(spacing: 10) {
                    Image(systemName: PresenceFmt.icon(d.type))
                        .foregroundStyle(d.here ? Theme.up : PresenceFmt.awayColor)
                        .frame(width: 22)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(st.fullName(d)).font(.subheadline.weight(.semibold))
                        Text(d.age < 0 ? "没收到信号" : "\(d.rssi) dBm · \(PresenceFmt.ago(d.age))")
                            .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text(st.zone(d.zone)?.name ?? "—")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(st.zone(d.zone) == nil ? Color.secondary : Color.black.opacity(0.85))
                        .padding(.horizontal, 9).padding(.vertical, 4)
                        .background(st.zone(d.zone) == nil ? AnyShapeStyle(Color.white.opacity(0.08)) : AnyShapeStyle(Theme.accent), in: Capsule())
                }
                .padding(.vertical, 8)
            }
        }
    }

    private func zonesCard(_ st: PresenceState) -> some View {
        let zones = st.zones ?? []
        return CardSection(title: "区域", footer: zones.count > 1 ? "范围有重叠时，排在前面的优先。编辑里可以调整顺序。" : nil) {
            if zones.isEmpty {
                Text("还没有区域，点右上角 + 添加，例如：卧室 -40 ~ -62、客厅 -63 ~ -75、厨房 -76 ~ -88。")
                    .font(.subheadline).foregroundStyle(.secondary).padding(.vertical, 10)
            }
            ForEach(Array(zones.enumerated()), id: \.element.id) { i, z in
                if i > 0 { RowDivider() }
                Button { edit = ZoneDraft(z, index: i) } label: {
                    HStack(spacing: 12) {
                        GradientIcon(symbol: z.occ ? "person.fill" : "square.dashed",
                                     colors: z.occ ? (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)) : (Color(white: 0.45), Color(white: 0.3)), size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(z.name).font(.headline).foregroundStyle(.primary)
                            let who = st.devices.filter { $0.zone == z.id }.map { st.fullName($0) }
                            Text("\(z.hi) ~ \(z.lo) dBm" + (who.isEmpty ? "" : " · " + who.joined(separator: "、")))
                                .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func tuningCard(_ st: PresenceState) -> some View {
        let hold = st.s?.zh ?? 10
        let stale = st.s?.zs ?? 30
        return CardSection(title: "防乱跳", footer: "切换等待：设备要在新区域连续待满这么久才算换房间，越长越稳但反应越慢。没信号多久算不在任何区域：手机锁屏时广播稀，太短会频繁变成「—」。") {
            Stepper(value: Binding(get: { hold }, set: { v in Task { await save(["zh": v]) } }), in: 0...120, step: 5) {
                HStack { Text("切换等待"); Spacer(); Text(PresenceFmt.seconds(hold)).foregroundStyle(.secondary) }
            }
            .padding(.vertical, 6)
            RowDivider()
            Stepper(value: Binding(get: { stale }, set: { v in Task { await save(["zs": v]) } }), in: 10...300, step: 10) {
                HStack { Text("没信号多久算离开区域"); Spacer(); Text(PresenceFmt.seconds(stale)).foregroundStyle(.secondary) }
            }
            .padding(.vertical, 6)
        }
    }

    private func save(_ d: [String: Any]) async {
        do {
            _ = try await api.get("presence.settings", d, as: PresenceResp.self)
        } catch { toast = error.localizedDescription }
        await live.load(api)
    }
}

struct ZoneDraft: Identifiable {
    let id = UUID()
    var zid = 0
    var name = ""
    var hi: Double = -45
    var lo: Double = -65
    var index = 0

    init(index: Int) { self.index = index }
    init(_ z: PresenceState.Zone, index: Int) {
        zid = z.id; name = z.name; hi = Double(z.hi); lo = Double(z.lo); self.index = index
    }
}

struct ZoneEditSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State var draft: ZoneDraft
    @ObservedObject var live: PresenceLive
    let done: (String) -> Void
    @State private var saving = false
    @State private var error: String?
    @State private var confirmDelete = false

    private var isNew: Bool { draft.zid == 0 }
    private var zoneCount: Int { live.st?.zones?.count ?? 0 }

    var body: some View {
        NavigationStack {
            Form {
                Section("名字") {
                    TextField("例如：卧室、厨房、厕所", text: $draft.name)
                }
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack { Text("强的一端（离板子近）"); Spacer(); Text("\(Int(draft.hi)) dBm").monospacedDigit().foregroundStyle(Theme.accent) }
                        Slider(value: $draft.hi, in: -100...(-30), step: 1)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        HStack { Text("弱的一端（离板子远）"); Spacer(); Text("\(Int(draft.lo)) dBm").monospacedDigit().foregroundStyle(Theme.accent) }
                        Slider(value: $draft.lo, in: -100...(-30), step: 1)
                    }
                } header: { Text("信号范围") } footer: {
                    Text("信号在 \(Int(max(draft.hi, draft.lo))) 到 \(Int(min(draft.hi, draft.lo))) dBm 之间就算在「\(draft.name.isEmpty ? "这个区域" : draft.name)」。")
                }
                if let st = live.st, !st.devices.isEmpty {
                    Section("现在的信号（参考，3 秒刷新）") {
                        ForEach(st.devices) { d in
                            let inRange = d.age >= 0 && d.age < 60 && Double(d.rssi) <= max(draft.hi, draft.lo) && Double(d.rssi) >= min(draft.hi, draft.lo)
                            HStack {
                                Image(systemName: PresenceFmt.icon(d.type)).frame(width: 20)
                                Text(st.fullName(d)).font(.subheadline)
                                Spacer()
                                Text(d.age < 0 ? "—" : "\(d.rssi) dBm").font(.subheadline.monospacedDigit())
                                Image(systemName: inRange ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(inRange ? Theme.up : Color.secondary)
                            }
                        }
                    }
                }
                if zoneCount > 1 || (!isNew && zoneCount > 0) {
                    Section {
                        Stepper(value: $draft.index, in: 0...max(0, isNew ? zoneCount : zoneCount - 1)) {
                            HStack { Text("排第几"); Spacer(); Text("第 \(draft.index + 1) 个").foregroundStyle(.secondary) }
                        }
                    } footer: { Text("范围有重叠时，排在前面的优先。") }
                }
                if !isNew {
                    Section {
                        Button(role: .destructive) { confirmDelete = true } label: { Label("删除这个区域", systemImage: "trash") }
                    } footer: { Text("自定义传感器里用到这个区域的条件也会一起删掉。") }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle(isNew ? "添加区域" : "编辑区域")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button("保存") { Task { await save() } }
                            .disabled(draft.name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .confirmationDialog("删除「\(draft.name)」？", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除", role: .destructive) { Task { await remove() } }
            }
        }
        .presentationDetents([.large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            let r = try await api.get("presence.zone", ["id": draft.zid, "name": draft.name.trimmingCharacters(in: .whitespaces),
                                                       "hi": Int(max(draft.hi, draft.lo)), "lo": Int(min(draft.hi, draft.lo)),
                                                       "index": draft.index], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func remove() async {
        do {
            let r = try await api.get("presence.zone_del", ["id": draft.zid], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - 自定义传感器

struct PresenceSensorsView: View {
    @EnvironmentObject var api: RouterAPI
    @StateObject private var live = PresenceLive()
    @State private var edit: SensorDraft?
    @State private var sunEdit: SunDraft?
    @State private var toast: String?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Label("自己定传感器", systemImage: "info.circle.fill").font(.subheadline.weight(.semibold))
                    Text("把几个条件组合起来，满足时传感器就「已触发」，在家庭 App 里是人体传感器。例如「手表不在家 + 手机在家 → 出门运动」，「周周的手机在厕所 → 厕所有人」。\n也可以设成「变化时触发一下」：例如「无人 → 有人」「有人 → 无人」「阿波回家」「周周的手机离家」，在家庭 App 里是运动传感器，自动化选「检测到运动时」。")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .glassCard(22)
                .padding(.top, 8)

                if let st = live.st {
                    let list = st.sensors ?? []
                    if list.isEmpty {
                        Text("还没有，点右上角 + 添加").foregroundStyle(.secondary).padding(.top, 20)
                    }
                    ForEach(list) { v in
                        Button {
                            if let d = SunDraft(v) { sunEdit = d } else { edit = SensorDraft(v) }
                        } label: { sensorCard(v, st: st) }
                            .buttonStyle(.plain)
                    }
                } else if let e = live.error {
                    Text(e).foregroundStyle(Theme.down).padding()
                } else {
                    ProgressView().padding(.top, 40)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 110)
        }
        .background(AppBackground())
        .navigationTitle("自定义传感器")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Button { edit = SensorDraft() } label: { Label("按条件组合（在家、区域、天黑…）", systemImage: "square.stack.3d.up") }
                    Button { sunEdit = SunDraft() } label: { Label("日出 / 日落时触发", systemImage: "sunset.fill") }
                } label: { Image(systemName: "plus") }
                    .disabled((live.st?.sensors?.count ?? 0) >= 16)
            }
        }
        .toast($toast)
        .task(id: api.connectGeneration) { await live.poll(api, every: 3) }
        .sheet(item: $edit) { d in
            SensorEditSheet(draft: d, live: live) { m in toast = m; Task { await live.load(api) } }
                .environmentObject(api)
        }
        .sheet(item: $sunEdit) { d in
            SunSensorSheet(draft: d, live: live) { m in toast = m; Task { await live.load(api) } }
                .environmentObject(api)
        }
    }

    private func sensorCard(_ v: PresenceState.VSensor, st: PresenceState) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                GradientIcon(symbol: v.state ? "figure.walk.motion" : "figure.stand",
                             colors: v.state ? (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)) : (Color(white: 0.45), Color(white: 0.3)), size: 38)
                VStack(alignment: .leading, spacing: 2) {
                    Text(v.name).font(.headline)
                    Text(v.isPulse ? (v.state ? "刚触发" : "等变化 · " + SensorDraft.trigName(v.trig ?? 0))
                                   : (v.state ? "已触发" : (v.raw ? "条件已满足，等待中…" : "未触发")))
                        .font(.caption).foregroundStyle(v.state ? Theme.up : .secondary)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
            }
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(v.conds.enumerated()), id: \.offset) { i, c in
                    HStack(spacing: 6) {
                        Text(i == 0 ? "当" : (v.mode == 0 ? "并且" : "或者"))
                            .font(.caption2.weight(.bold)).foregroundStyle(.secondary).frame(width: 30, alignment: .leading)
                        Text(st.describe(c)).font(.caption)
                    }
                }
                if let s = SunDraft(v) {
                    Text("每天" + st.sunText(s.sunset ? "日落" : "日出", base: s.sunset ? st.sun?.set : st.sun?.rise, off: s.offset) + " 触发一下（家庭 App：检测到运动）")
                        .font(.caption2).foregroundStyle(.secondary).padding(.top, 2)
                } else if v.isPulse {
                    Text("条件\(SensorDraft.trigName(v.trig ?? 0))，触发 \(PresenceFmt.seconds(v.pulse ?? 10))（家庭 App：检测到运动）")
                        .font(.caption2).foregroundStyle(.secondary).padding(.top, 2)
                }
                if v.onDelay > 0 || v.offDelay > 0 {
                    Text("持续 \(PresenceFmt.seconds(v.onDelay)) 才触发 · 不满足 \(PresenceFmt.seconds(v.offDelay)) 后恢复")
                        .font(.caption2).foregroundStyle(.secondary).padding(.top, 2)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(22)
        .contentShape(Rectangle())
    }
}

struct SensorDraft: Identifiable {
    let id = UUID()
    var sid = 0
    var name = ""
    var mode = 0
    var onDelay = 0
    var offDelay = 0
    var trig = 0
    var pulse = 10
    var conds: [PresenceState.Cond] = []

    init() {}
    init(_ v: PresenceState.VSensor) {
        sid = v.id; name = v.name; mode = v.mode; onDelay = v.onDelay; offDelay = v.offDelay; conds = v.conds
        trig = v.trig ?? 0; pulse = v.pulse ?? 10
    }

    static func trigName(_ t: Int) -> String {
        switch t {
        case 1: return "从不满足变成满足时"
        case 2: return "从满足变成不满足时"
        case 3: return "满足↔不满足变化时"
        default: return "满足期间"
        }
    }
}

struct SensorEditSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State var draft: SensorDraft
    @ObservedObject var live: PresenceLive
    let done: (String) -> Void
    @State private var saving = false
    @State private var error: String?
    @State private var addCond = false
    @State private var confirmDelete = false

    private var isNew: Bool { draft.sid == 0 }

    var body: some View {
        NavigationStack {
            Form {
                Section("名字（家庭 App 里显示的）") {
                    TextField("例如：阿波出门运动", text: $draft.name)
                }

                if isNew, let st = live.st, !templates(st).isEmpty, draft.conds.isEmpty {
                    Section("常用模板") {
                        ForEach(templates(st)) { t in
                            Button {
                                draft.name = t.name
                                draft.conds = t.conds
                                draft.trig = t.trig
                                draft.onDelay = t.trig == 0 ? 60 : 0
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(t.name).foregroundStyle(.primary)
                                    Text((t.trig == 0 ? "" : "触发一下：") + t.conds.map { c in st.describe(c) }.joined(separator: " 并且 ")
                                         + (t.trig == 1 ? "（变成这样时）" : t.trig == 2 ? "（不再这样时）" : "（期间一直触发）"))
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }

                Section {
                    if let st = live.st {
                        ForEach(Array(draft.conds.enumerated()), id: \.offset) { i, c in
                            HStack {
                                Text(i == 0 ? "当" : (draft.mode == 0 ? "并且" : "或者"))
                                    .font(.caption.weight(.bold)).foregroundStyle(.secondary).frame(width: 34, alignment: .leading)
                                Text(st.describe(c))
                            }
                        }
                        .onDelete { draft.conds.remove(atOffsets: $0) }
                    }
                    if draft.conds.count < 6 {
                        Button { addCond = true } label: { Label("添加条件", systemImage: "plus.circle.fill") }
                    }
                } header: { Text("条件") } footer: { Text("左滑可以删掉条件。最多 6 个。") }

                if draft.conds.count > 1 {
                    Section {
                        Picker("", selection: $draft.mode) {
                            Text("全部满足").tag(0)
                            Text("任一满足").tag(1)
                        }
                        .pickerStyle(.segmented)
                    } header: { Text("怎么组合") }
                }

                Section {
                    Picker("什么时候触发", selection: $draft.trig) {
                        Text("条件满足期间一直触发").tag(0)
                        Text("变成满足时，触发一下").tag(1)
                        Text("变成不满足时，触发一下").tag(2)
                        Text("两种变化都触发一下").tag(3)
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                    if draft.trig != 0 {
                        Stepper(value: $draft.pulse, in: 3...300, step: draft.pulse < 30 ? 1 : 10) {
                            HStack { Text("触发一下持续"); Spacer(); Text(PresenceFmt.seconds(draft.pulse)).foregroundStyle(.secondary) }
                        }
                    }
                    if draft.trig != 0 || draft.conds.contains(where: { $0.kind == 9 }), let st = live.st, BundledFirmware.newer("1.4.0", than: st.v) {
                        NavigationLink {
                            PresenceFirmwareView()
                        } label: {
                            Label("ESP32 板子上的程序是 v\(st.v)，「触发一下」和「日出日落」要 v1.4.0。App 里已经带了，点这里升级（约 1 分钟）", systemImage: "arrow.up.circle.fill")
                                .font(.caption).foregroundStyle(.orange)
                        }
                    }
                } header: { Text("触发方式") } footer: {
                    Text(draft.trig == 0
                         ? "家庭 App 里是人体传感器：满足时「检测到有人」，不满足时「未检测到」。"
                         : "家庭 App 里是运动传感器：一发生变化就「检测到运动」\(PresenceFmt.seconds(draft.pulse))，再自动恢复。自动化里选「检测到运动时」。例：条件「家里有人」+「变成满足时」= 无人 → 有人；+「变成不满足时」= 有人 → 无人。改了触发方式，家庭 App 里的类型会变，原来用到它的自动化要重新选。")
                }

                Section {
                    Stepper(value: $draft.onDelay, in: 0...600, step: 5) {
                        HStack { Text("持续多久才触发"); Spacer(); Text(PresenceFmt.seconds(draft.onDelay)).foregroundStyle(.secondary) }
                    }
                    Stepper(value: $draft.offDelay, in: 0...600, step: 5) {
                        HStack { Text("不满足多久后恢复"); Spacer(); Text(PresenceFmt.seconds(draft.offDelay)).foregroundStyle(.secondary) }
                    }
                } header: { Text("延时（防误触）") } footer: {
                    Text("例如「出门运动」设持续 60 秒才触发，手表信号偶尔断一下不会误报。")
                }

                if !isNew {
                    Section {
                        Button(role: .destructive) { confirmDelete = true } label: { Label("删除这个传感器", systemImage: "trash") }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle(isNew ? "添加传感器" : "编辑传感器")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button("保存") { Task { await save() } }
                            .disabled(draft.name.trimmingCharacters(in: .whitespaces).isEmpty || draft.conds.isEmpty)
                    }
                }
            }
            .sheet(isPresented: $addCond) {
                if let st = live.st {
                    CondEditSheet(st: st) { c in draft.conds.append(c) }
                }
            }
            .confirmationDialog("删除「\(draft.name)」？", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除", role: .destructive) { Task { await remove() } }
            } message: { Text("家庭 App 里它也会消失，用到它的自动化要重新设。") }
        }
        .presentationDetents([.large])
    }

    struct Template: Identifiable {
        var id: String { name }
        var name: String
        var conds: [PresenceState.Cond]
        var trig = 0
    }

    /// 回家 / 出门「触发一下」，加上每个同时录了手表和手机的人：「xx出门运动」= 手表不在家 + 手机在家
    private func templates(_ st: PresenceState) -> [Template] {
        var out: [Template] = [
            Template(name: "有人回家了", conds: [PresenceState.Cond(kind: 5, target: 0, zone: 0, neg: false)], trig: 1),
            Template(name: "全家都出门了", conds: [PresenceState.Cond(kind: 5, target: 0, zone: 0, neg: false)], trig: 2),
            Template(name: "天黑了", conds: [PresenceState.Cond(kind: 9, target: 0, zone: 0, neg: true, a: 0, b: 0)], trig: 0),
        ]
        for p in st.people {
            out.append(Template(name: "\(p.name)回家", conds: [PresenceState.Cond(kind: 2, target: p.id, zone: 0, neg: false)], trig: 1))
            out.append(Template(name: "\(p.name)出门", conds: [PresenceState.Cond(kind: 2, target: p.id, zone: 0, neg: false)], trig: 2))
        }
        for p in st.people {
            let devs = st.devices(of: p)
            guard let w = devs.first(where: { $0.type == "watch" }), let ph = devs.first(where: { $0.type == "phone" }) else { continue }
            out.append(Template(name: "\(p.name)出门运动",
                                conds: [PresenceState.Cond(kind: 1, target: w.id, zone: 0, neg: true),
                                        PresenceState.Cond(kind: 1, target: ph.id, zone: 0, neg: false)]))
        }
        return out
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let conds: [[String: Any]] = draft.conds.map { ["kind": $0.kind, "target": $0.target, "zone": $0.zone, "neg": $0.neg, "a": $0.a ?? 0, "b": $0.b ?? 0] }
        do {
            let r = try await api.get("presence.sensor", ["id": draft.sid, "name": draft.name.trimmingCharacters(in: .whitespaces),
                                                         "mode": draft.mode, "on_delay": draft.onDelay, "off_delay": draft.offDelay,
                                                         "trig": draft.trig, "pulse": draft.pulse, "conds": conds], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func remove() async {
        do {
            let r = try await api.get("presence.sensor_del", ["id": draft.sid], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

/// 添加一个条件
struct CondEditSheet: View {
    @Environment(\.dismiss) private var dismiss
    let st: PresenceState
    var allowSensor = false          // 路由管家的事件规则还能看自定义传感器
    let add: (PresenceState.Cond) -> Void

    init(st: PresenceState, allowSensor: Bool = false, add: @escaping (PresenceState.Cond) -> Void) {
        self.st = st
        self.allowSensor = allowSensor
        self.add = add
    }

    @State private var kind = 1
    @State private var target = 0
    @State private var zone = 0
    @State private var neg = false

    private var kinds: [(Int, String)] {
        var k: [(Int, String)] = [(1, "某台设备在不在家"), (2, "某个人在不在家"), (3, "某台设备在不在某区域"),
                                  (4, "某个人在不在某区域"), (6, "某区域有没有人"), (5, "家里有没有人")]
        if !(st.virtual ?? []).filter({ $0.type != "button" }).isEmpty { k.append((7, "某个虚拟设备开没开")) }
        if allowSensor && !(st.sensors ?? []).isEmpty { k.append((8, "某个自定义传感器触发没")) }
        if !allowSensor { k.append((9, "日出日落（天亮着 / 天黑了）")) }
        return k
    }
    private var needsDevice: Bool { kind == 1 || kind == 3 }
    private var needsPerson: Bool { kind == 2 || kind == 4 }
    private var needsZone: Bool { kind == 3 || kind == 4 || kind == 6 }
    private var needsVirtual: Bool { kind == 7 }
    private var needsSensor: Bool { kind == 8 }
    private var zones: [PresenceState.Zone] { st.zones ?? [] }
    private var virtuals: [PresenceState.VDev] { (st.virtual ?? []).filter { $0.type != "button" } }

    private var valid: Bool {
        (!needsDevice || st.device(target) != nil) && (!needsPerson || st.person(target) != nil) && (!needsZone || st.zone(zone) != nil)
            && (!needsVirtual || virtuals.contains { $0.id == target })
            && (!needsSensor || (st.sensors ?? []).contains { $0.id == target })
    }

    @State private var sunA = 0
    @State private var sunB = 0

    private var preview: PresenceState.Cond {
        kind == 9 ? PresenceState.Cond(kind: 9, target: 0, zone: 0, neg: neg, a: sunA, b: sunB)
                  : PresenceState.Cond(kind: kind, target: target, zone: zone, neg: neg)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("看什么") {
                    Picker("", selection: $kind) {
                        ForEach(kinds, id: \.0) { k in Text(k.1).tag(k.0) }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                    .onChange(of: kind) { _, _ in resetTarget() }
                }
                if needsDevice {
                    Section("哪台设备") {
                        Picker("设备", selection: $target) {
                            ForEach(st.devices) { d in Text(st.fullName(d)).tag(d.id) }
                        }
                    }
                }
                if needsVirtual {
                    Section("哪个虚拟设备") {
                        Picker("虚拟设备", selection: $target) {
                            ForEach(virtuals) { v in Text(v.name).tag(v.id) }
                        }
                    }
                }
                if needsSensor {
                    Section("哪个自定义传感器") {
                        Picker("传感器", selection: $target) {
                            ForEach(st.sensors ?? []) { v in Text(v.name).tag(v.id) }
                        }
                    }
                }
                if needsPerson {
                    Section("哪个人") {
                        Picker("成员", selection: $target) {
                            ForEach(st.people) { p in Text(p.name).tag(p.id) }
                        }
                    }
                }
                if needsZone {
                    Section {
                        if zones.isEmpty {
                            Text("还没有区域，先到「区域（分房间）」里添加").foregroundStyle(.secondary)
                        } else {
                            Picker("区域", selection: $zone) {
                                ForEach(zones) { z in Text(z.name).tag(z.id) }
                            }
                        }
                    } header: { Text("哪个区域") }
                }
                if kind == 9 {
                    Section {
                        Stepper(value: $sunA, in: -180...180, step: 5) {
                            HStack { Text("日出"); Spacer(); Text(offText(sunA)).foregroundStyle(.secondary) }
                        }
                        Stepper(value: $sunB, in: -180...180, step: 5) {
                            HStack { Text("日落"); Spacer(); Text(offText(sunB)).foregroundStyle(.secondary) }
                        }
                        if let s = st.sun, s.ok {
                            Text("今天：" + st.sunText("日出", base: s.rise, off: sunA) + "　" + st.sunText("日落", base: s.set, off: sunB))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    } header: { Text("提前 / 推后") } footer: {
                        Text("例：日落调到「提前 10 分钟」，选「天黑了」，传感器触发方式选「变成满足时触发一下」= 每天日落前 10 分钟触发一次。日出日落每天按你家的位置自动算（位置在「HomeKit 与高级设置」里改）。")
                    }
                }
                Section {
                    Picker("", selection: $neg) {
                        Text(positiveText).tag(false)
                        Text(negativeText).tag(true)
                    }
                    .pickerStyle(.segmented)
                } header: { Text("是 / 不是") } footer: {
                    if valid { Text("条件：" + st.describe(preview)) }
                }
            }
            .glassList()
            .navigationTitle("添加条件")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("添加") { add(preview); dismiss() }.disabled(!valid)
                }
            }
            .onAppear { resetTarget() }
        }
        .presentationDetents([.large])
    }

    private var positiveText: String {
        switch kind {
        case 1, 2: return "在家"
        case 3, 4: return "在这个区域"
        case 6: return "有人"
        case 7: return "开着"
        case 8: return "触发了"
        case 9: return "天亮着"
        default: return "有人在家"
        }
    }

    private var negativeText: String {
        switch kind {
        case 1, 2: return "不在家"
        case 3, 4: return "不在这个区域"
        case 6: return "没人"
        case 7: return "关着"
        case 8: return "没触发"
        case 9: return "天黑了"
        default: return "家里没人"
        }
    }

    private func offText(_ m: Int) -> String { m == 0 ? "准点" : (m < 0 ? "提前 \(-m) 分钟" : "推后 \(m) 分钟") }

    private func resetTarget() {
        if needsDevice, st.device(target) == nil { target = st.devices.first?.id ?? 0 }
        if needsPerson, st.person(target) == nil { target = st.people.first?.id ?? 0 }
        if needsVirtual, !virtuals.contains(where: { $0.id == target }) { target = virtuals.first?.id ?? 0 }
        if needsSensor, !(st.sensors ?? []).contains(where: { $0.id == target }) { target = st.sensors?.first?.id ?? 0 }
        if !needsDevice && !needsPerson && !needsVirtual && !needsSensor { target = 0 }
        if needsZone, st.zone(zone) == nil { zone = zones.first?.id ?? 0 }
        if !needsZone { zone = 0 }
    }
}

// MARK: - 备份与搬家

struct PresenceBackupItem: Decodable, Identifiable, Hashable {
    var file: String
    var at: String
    var reason: String
    var fw: String
    var node: String
    var people: Int
    var devices: Int
    var zones: Int
    var sensors: Int
    var names: [String?]
    var id: String { file }
}

struct PresenceBackupsResp: Decodable { var backups: [PresenceBackupItem] }

struct PresenceBackupView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var list: [PresenceBackupItem] = []
    @State private var loading = false
    @State private var working = false
    @State private var toast: String?
    @State private var restoreItem: PresenceBackupItem?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                guide
                CardSection(title: "ESP32 配置备份（存在路由器上）",
                            footer: "里面有成员、设备（含 IRK）、区域、自定义传感器和所有设置。配置一有改动、以及每天一次，路由器会自动备份，保留最近 15 份。") {
                    Button { Task { await backupNow() } } label: {
                        HStack {
                            if working { ProgressView() } else { Image(systemName: "arrow.down.doc.fill") }
                            Text("立即备份")
                            Spacer()
                        }
                        .foregroundStyle(Theme.accent)
                        .padding(.vertical, 10)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(working)
                    ForEach(list) { b in
                        RowDivider()
                        Button { restoreItem = b } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "doc.text.fill").foregroundStyle(.secondary)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(b.at).font(.subheadline.monospacedDigit()).foregroundStyle(.primary)
                                    Text("\(b.reason) · \(b.people) 人 \(b.devices) 台设备 \(b.zones) 个区域 \(b.sensors) 个传感器 · 固件 v\(b.fw)")
                                        .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                                }
                                Spacer()
                                Text("恢复").font(.caption.weight(.semibold)).foregroundStyle(Theme.accent)
                            }
                            .padding(.vertical, 8)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    if list.isEmpty && !loading {
                        RowDivider()
                        Text("还没有备份（ESP32 要升级到 v1.2.0）").font(.caption).foregroundStyle(.secondary).padding(.vertical, 10)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 110)
        }
        .background(AppBackground())
        .navigationTitle("备份与搬家")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .refreshable { await load() }
        .task(id: api.connectGeneration) { await load() }
        .confirmationDialog("把 \(restoreItem?.at ?? "") 的备份恢复到现在这块 ESP32？",
                            isPresented: Binding(get: { restoreItem != nil }, set: { if !$0 { restoreItem = nil } }),
                            titleVisibility: .visible) {
            Button("恢复") { if let b = restoreItem { Task { await restore(b) } } }
        } message: {
            Text("板子上现在的成员、设备、区域、传感器会被替换（恢复前会先自动备份一份）。板子自己的 MQTT 设置和网页密码保留。恢复后 ESP32 自动重启。")
        }
    }

    private var guide: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("坏了怎么办", systemImage: "lifepreserver.fill").font(.headline)
            step("ESP32 坏了",
                 "买一块同型号的板子 → 用电脑刷固件 → 连 ABO-Setup 热点配 Wi-Fi → 回到这页点一份备份「恢复」。所有人、设备、IRK、区域、传感器都回来，不用重新录。家庭 App 里要重新添加一次配件（配对码 382-91-746），原来的自动化要重新选一下传感器。")
            step("路由器坏了",
                 "ESP32 和家庭 App 不受影响，照样能用（判断在家是 ESP32 自己做的，苹果家庭走 Apple TV）。暂时用不了的：Wi-Fi 辅助检测、到家通知、App 远程查看。换新路由器后装好路由管家路由器端，在「设置 → 备份」里导入手机上的路由管家备份：通知设置和 ESP32 配置备份都在里面。")
            step("双保险",
                 "ESP32 配置备份存在路由器上；路由管家每次自动备份到手机时，也会带上最新一份。所以路由器和板子同时坏也能恢复。")
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(22)
        .padding(.top, 8)
    }

    private func step(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.subheadline.weight(.semibold))
            Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            list = try await api.get("presence.backups", as: PresenceBackupsResp.self).backups
        } catch { toast = error.localizedDescription }
    }

    private func backupNow() async {
        working = true
        defer { working = false }
        do {
            toast = try await api.get("presence.backup_now", as: PresenceResp.self, timeout: 25).msg
        } catch { toast = error.localizedDescription }
        await load()
    }

    private func restore(_ b: PresenceBackupItem) async {
        working = true
        defer { working = false }
        do {
            toast = try await api.get("presence.restore", ["file": b.file], as: PresenceResp.self, timeout: 30).msg
        } catch { toast = error.localizedDescription }
        await load()
    }
}


// MARK: - 日出 / 日落时刻传感器（内部就是「天亮着 / 天黑了」条件 +「变成满足时触发一下」）

struct SunDraft: Identifiable {
    let id = UUID()
    var sid = 0
    var name = ""
    var nameEdited = false
    var sunset = true
    var offset = 0
    var pulse = 10

    init() {}
    /// 只有一个日出日落条件、变成满足时触发一下 → 用这个简单页面编辑
    init?(_ v: PresenceState.VSensor) {
        guard v.trig == 1, v.conds.count == 1, let c = v.conds.first, c.kind == 9 else { return nil }
        sid = v.id; name = v.name; nameEdited = true; pulse = v.pulse ?? 10
        sunset = c.neg
        offset = c.neg ? (c.b ?? 0) : (c.a ?? 0)
        if c.neg && (c.a ?? 0) != 0 || !c.neg && (c.b ?? 0) != 0 { return nil }
    }

    var autoName: String {
        let n = sunset ? "日落" : "日出"
        return offset == 0 ? n : (offset < 0 ? "\(n)前\(-offset)分钟" : "\(n)后\(offset)分钟")
    }
}

struct SunSensorSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State var draft: SunDraft
    @ObservedObject var live: PresenceLive
    let done: (String) -> Void
    @State private var saving = false
    @State private var error: String?
    @State private var confirmDelete = false

    private var isNew: Bool { draft.sid == 0 }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("", selection: $draft.sunset) {
                        Text("日出").tag(false)
                        Text("日落").tag(true)
                    }
                    .pickerStyle(.segmented)
                    Stepper(value: $draft.offset, in: -180...180, step: 5) {
                        HStack {
                            Text("时间")
                            Spacer()
                            Text(draft.offset == 0 ? "准点" : (draft.offset < 0 ? "提前 \(-draft.offset) 分钟" : "推后 \(draft.offset) 分钟"))
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let st = live.st, let s = st.sun {
                        Text(s.ok ? "今天会在 " + st.sunText(draft.sunset ? "日落" : "日出", base: draft.sunset ? s.set : s.rise, off: draft.offset) + " 触发"
                                  : "板子还没对上网络时间，联网后自动对时")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(s.ok ? Theme.up : .orange)
                    }
                } header: { Text("什么时候触发") } footer: {
                    Text("每天按你家的位置自动算日出日落，时间会跟着季节变。")
                }

                Section("名字（家庭 App 里显示的）") {
                    TextField(draft.autoName, text: Binding(get: { draft.nameEdited ? draft.name : draft.autoName },
                                                            set: { draft.name = $0; draft.nameEdited = true }))
                }

                Section {
                    Stepper(value: $draft.pulse, in: 3...300, step: draft.pulse < 30 ? 1 : 10) {
                        HStack { Text("触发一下持续"); Spacer(); Text(PresenceFmt.seconds(draft.pulse)).foregroundStyle(.secondary) }
                    }
                } footer: {
                    Text("家庭 App 里是运动传感器，到时间就「检测到运动」一下。自动化选它的「检测到运动时」，比如日落前 10 分钟开灯。")
                }

                if let st = live.st, BundledFirmware.newer("1.4.0", than: st.v) {
                    Section {
                        NavigationLink { PresenceFirmwareView() } label: {
                            Label("板子上的程序是 v\(st.v)，要 v1.4.0 才支持，点这里升级", systemImage: "arrow.up.circle.fill")
                                .font(.caption).foregroundStyle(.orange)
                        }
                    }
                }
                if !isNew {
                    Section {
                        Button(role: .destructive) { confirmDelete = true } label: { Label("删除这个传感器", systemImage: "trash") }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle(isNew ? "日出 / 日落传感器" : "编辑")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("保存") { Task { await save() } } }
                }
            }
            .confirmationDialog("删除这个传感器？", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除", role: .destructive) { Task { await remove() } }
            } message: { Text("家庭 App 里它也会消失，用到它的自动化要重新设。") }
        }
        .presentationDetents([.large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        var name = (draft.nameEdited ? draft.name : draft.autoName).trimmingCharacters(in: .whitespaces)
        if name.isEmpty { name = draft.autoName }
        // 日落：条件「天黑了」，日落偏移放 b；日出：条件「天亮着」，日出偏移放 a。变成满足的那一刻就是触发时间
        let cond: [String: Any] = ["kind": 9, "target": 0, "zone": 0, "neg": draft.sunset,
                                   "a": draft.sunset ? 0 : draft.offset, "b": draft.sunset ? draft.offset : 0]
        do {
            let r = try await api.get("presence.sensor", ["id": draft.sid, "name": name, "mode": 0, "on_delay": 0, "off_delay": 0,
                                                         "trig": 1, "pulse": draft.pulse, "conds": [cond]], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func remove() async {
        do {
            let r = try await api.get("presence.sensor_del", ["id": draft.sid], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
