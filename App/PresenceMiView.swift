import SwiftUI

// MARK: - 米家门窗传感器（米家门窗传感器 2，蓝牙款）：ESP32 直接收它的广播，家庭 App 里显示成门窗传感器

struct MiCloudDev: Decodable, Identifiable, Hashable {
    var did: String
    var name: String
    var model: String
    var mac: String
    var id: String { did }
}
struct MiCloudList: Decodable { var devices: [MiCloudDev] }

struct PresenceMiView: View {
    @EnvironmentObject var api: RouterAPI
    @StateObject private var live = PresenceLive()
    @State private var toast: String?
    @State private var adding = false
    @State private var busy = false
    @State private var rename: PresenceState.MiSensor?
    @State private var newName = ""

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                if let st = live.st {
                    if st.mi == nil {
                        CardSection(footer: nil) {
                            Text("要先把 ESP32 固件升级到 1.6.0（在家 → 进阶 → 固件升级）")
                                .foregroundStyle(.orange).padding(.vertical, 10)
                        }
                    } else {
                        listCard(st)
                        if let fe = st.mife {
                            Text("ESP32 开机以来收到小米蓝牙广播 \(fe) 条，试着认地址 \(st.mitry ?? 0) 次")
                                .font(.caption).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 6)
                        }
                        if let seen = st.miseen, !seen.isEmpty {
                            seenCard(seen)
                        }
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
        .navigationTitle("米家门窗传感器")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { adding = true } label: { Image(systemName: "plus") }
                    .disabled(live.st?.mi == nil || busy)
            }
        }
        .toast($toast)
        .task(id: api.connectGeneration) { await live.poll(api, every: 3) }
        .sheet(isPresented: $adding) {
            MiAddSheet(existing: live.st?.mi ?? []) { m in toast = m; Task { await live.load(api) } }
                .environmentObject(api)
        }
        .alert("改名字", isPresented: Binding(get: { rename != nil }, set: { if !$0 { rename = nil } })) {
            TextField("名字", text: $newName)
            Button("取消", role: .cancel) { rename = nil }
            Button("保存") {
                if let m = rename { Task { await edit(m, name: newName, door: m.door) } }
                rename = nil
            }
        } message: { Text("家庭 App 里也会用这个名字") }
    }

    private func listCard(_ st: PresenceState) -> some View {
        let list = st.mi ?? []
        return CardSection(title: "已添加", footer: "ESP32 直接收传感器的蓝牙广播，用小米云端给的密钥解开，不经过米家网关。家庭 App 里会多出一个同名的门窗传感器。勾了「当大门门磁用」的，开门、关门都算一次开关门信号，给「门磁确认出门」用（不用再在家庭 App 里建自动化）。") {
            if list.isEmpty {
                Text("还没有。点右上角 + 从小米账号里添加。").foregroundStyle(.secondary).padding(.vertical, 12)
            }
            ForEach(Array(list.enumerated()), id: \.element.id) { i, m in
                if i > 0 { RowDivider() }
                row(m)
            }
        }
    }

    private func seenCard(_ seen: [PresenceState.MiSeen]) -> some View {
        let list = seen.sorted { ($0.pid == 0x098B ? 0 : 1, -$0.rssi) < ($1.pid == 0x098B ? 0 : 1, -$1.rssi) }
        return CardSection(title: "附近的小米蓝牙设备（排查用）", footer: "型号码 0x098B 是米家门窗传感器 2。截图发给 Claude 就能看出是收不到还是解不开。") {
            ForEach(Array(list.enumerated()), id: \.element.a) { i, x in
                if i > 0 { RowDivider() }
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Text(x.a).font(.caption.monospaced().weight(.semibold))
                        Spacer()
                        Text("\(x.rssi) dBm").font(.caption.monospaced()).foregroundStyle(.secondary)
                    }
                    Text(String(format: "型号码 0x%04X%@ · fc 0x%04X · 收到 %d 条，加密 %d，解不开 %d · %@前",
                                x.pid, x.pid == 0x098B ? "（门窗传感器2）" : "", x.fc, x.n, x.enc, x.fail,
                                PresenceFmt.seconds(x.ago)))
                        .font(.caption2).foregroundStyle(.secondary)
                }
                .padding(.vertical, 6)
            }
        }
    }

    private func row(_ m: PresenceState.MiSensor) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Image(systemName: m.st == 1 ? "door.left.hand.open" : "door.left.hand.closed")
                    .font(.title2)
                    .foregroundStyle(m.st == 1 ? Color.orange : (m.st == 0 ? Theme.up : Color.secondary))
                    .frame(width: 30)
                VStack(alignment: .leading, spacing: 2) {
                    Text(m.name).font(.subheadline.weight(.semibold))
                    Text(sub(m)).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Text(m.st == 1 ? "开着" : (m.st == 0 ? "关着" : "等信号"))
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(m.st == 1 ? Color.orange : (m.st == 0 ? Theme.up : Color.secondary))
            }
            Toggle(isOn: Binding(get: { m.door }, set: { v in Task { await edit(m, name: m.name, door: v) } })) {
                Text("当大门门磁用").font(.caption)
            }
            .disabled(busy)
            HStack(spacing: 18) {
                Button("改名字") { newName = m.name; rename = m }
                Button("删除", role: .destructive) { Task { await del(m) } }
            }
            .font(.caption.weight(.semibold))
            .buttonStyle(.plain)
            .foregroundStyle(Theme.accent)
        }
        .padding(.vertical, 10)
    }

    private func sub(_ m: PresenceState.MiSensor) -> String {
        var p: [String] = []
        if m.mac == "00:00:00:00:00:00" {
            p.append("还没认出它：开关一下这扇门窗，ESP32 会自动认出来")
        } else if m.seen < 0 {
            p.append("还没收到它的信号（开关一下门试试）")
        } else {
            p.append("\(PresenceFmt.seconds(m.seen)) 前收到")
        }
        if m.chg >= 0 { p.append("\(PresenceFmt.seconds(m.chg)) 前\(m.st == 1 ? "打开" : "关上")") }
        if m.bat >= 0 { p.append("电量 \(m.bat)%") }
        return p.joined(separator: " · ")
    }

    private func edit(_ m: PresenceState.MiSensor, name: String, door: Bool) async {
        busy = true
        defer { busy = false }
        do {
            let n = name.trimmingCharacters(in: .whitespaces)
            _ = try await api.get("presence.mi_edit", ["id": m.id, "name": n.isEmpty ? m.name : n, "door": door],
                                  as: PresenceResp.self, timeout: 15)
            await live.load(api)
        } catch { toast = error.localizedDescription }
    }

    private func del(_ m: PresenceState.MiSensor) async {
        busy = true
        defer { busy = false }
        do {
            _ = try await api.get("presence.mi_del", ["id": m.id], as: PresenceResp.self, timeout: 15)
            toast = "已删除「\(m.name)」"
            await live.load(api)
        } catch { toast = error.localizedDescription }
    }
}

/// 从小米账号里挑一个门窗传感器添加
struct MiAddSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    let existing: [PresenceState.MiSensor]
    let done: (String) -> Void
    @State private var list: [MiCloudDev]?
    @State private var error: String?
    @State private var busy: String?
    @State private var asDoor = false
    @State private var addErr: String?

    var body: some View {
        NavigationStack {
            List {
                if let addErr {
                    Section {
                        Label(addErr, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(Theme.down)
                            .font(.subheadline)
                    } header: { Text("没添加成功") }
                }
                Section {
                    Toggle("当大门门磁用", isOn: $asDoor)
                } footer: {
                    Text("打开后，这个传感器开门、关门都算一次开关门信号，给「门磁确认出门」用。")
                }
                Section {
                    if let list {
                        if list.isEmpty {
                            Text("小米账号里没找到门窗传感器").foregroundStyle(.secondary)
                        }
                        ForEach(list) { d in
                            let added = existing.contains { $0.mac.uppercased() == d.mac.uppercased() }
                            let zigbee = d.model.hasPrefix("lumi.")
                            Button {
                                Task { await add(d) }
                            } label: {
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(d.name).foregroundStyle(.primary)
                                        Text(zigbee ? "\(d.model) · 绿米 Zigbee 款，不发蓝牙，接不了（走绿米网关）" : d.model)
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if busy == d.did { ProgressView() } else if added { Text("已添加").font(.caption).foregroundStyle(.secondary) }
                                }
                            }
                            .disabled(busy != nil || added || zigbee)
                        }
                    } else if let error {
                        Text(error).foregroundStyle(Theme.down)
                        Button("重试") { Task { await load() } }
                    } else {
                        HStack { ProgressView(); Text("正在从小米账号里找…").foregroundStyle(.secondary) }
                    }
                } header: { Text("小米账号里的门窗传感器") } footer: {
                    Text("只支持蓝牙款（米家门窗传感器 2）。路由器会从小米云端拿它的解密钥交给 ESP32，以后不经过云端。")
                }
            }
            .listRowBackground(GlassRow())
            .glassList()
            .navigationTitle("添加门窗传感器")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
            .task { await load() }
        }
    }

    private func load() async {
        error = nil
        do {
            list = try await api.get("presence.mi_cloud", as: MiCloudList.self, timeout: 25).devices
        } catch { self.error = error.localizedDescription }
    }

    private func add(_ d: MiCloudDev) async {
        busy = d.did
        addErr = nil
        defer { busy = nil }
        do {
            _ = try await api.get("presence.mi_add", ["did": d.did, "name": d.name, "door": asDoor], as: PresenceResp.self, timeout: 30)
            done("已添加「\(d.name)」，去开关一下门试试")
            dismiss()
        } catch {
            addErr = "「\(d.name)」：" + error.localizedDescription
        }
    }
}
