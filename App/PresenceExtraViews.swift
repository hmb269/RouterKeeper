import SwiftUI

// MARK: - 虚拟设备

enum VType: String, CaseIterable, Identifiable {
    case toggle = "switch", outlet, light, occupancy, contact, motion, button
    var id: String { rawValue }

    var name: String {
        switch self {
        case .toggle: return "开关"
        case .outlet: return "插座"
        case .light: return "灯"
        case .occupancy: return "人体传感器"
        case .contact: return "门窗传感器"
        case .motion: return "动作传感器"
        case .button: return "按钮"
        }
    }

    var icon: String {
        switch self {
        case .toggle: return "switch.2"
        case .outlet: return "poweroutlet.type.a.fill"
        case .light: return "lightbulb.fill"
        case .occupancy: return "figure.stand"
        case .contact: return "door.left.hand.open"
        case .motion: return "figure.walk.motion"
        case .button: return "button.programmable"
        }
    }

    var hint: String {
        switch self {
        case .toggle: return "能在控制中心点、有开 / 关状态。适合做「总开关」「模式开关」，自动化里当条件或触发。"
        case .outlet: return "跟开关一样，家庭 App 里显示成插座。"
        case .light: return "跟开关一样，显示成灯；能放进「离家 / 回家」场景里一起开关。"
        case .occupancy: return "家庭 App 里只能看、不能点。由路由管家、MQTT 或脚本改状态，拿来触发自动化。"
        case .contact: return "门窗传感器（打开 / 关闭），同样由路由管家、MQTT 或脚本改状态。"
        case .motion: return "动作传感器（检测到 / 没检测到），同样由路由管家、MQTT 或脚本改状态。"
        case .button: return "没有状态的按钮：单击、双击、长按可以分别设不同的自动化。由路由管家、MQTT 或脚本「按」。"
        }
    }

    var hasState: Bool { self != .button }
    var homeKitControllable: Bool { self == .toggle || self == .outlet || self == .light }
    var onText: String {
        switch self {
        case .occupancy, .motion: return "有人"
        case .contact: return "打开"
        default: return "开"
        }
    }
    var offText: String {
        switch self {
        case .occupancy, .motion: return "没人"
        case .contact: return "关闭"
        default: return "关"
        }
    }
}

struct PresenceVirtualView: View {
    @EnvironmentObject var api: RouterAPI
    @StateObject private var live = PresenceLive()
    @State private var edit: VDraft?
    @State private var toast: String?
    @State private var busyID: Int?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Label("虚拟设备", systemImage: "info.circle.fill").font(.subheadline.weight(.semibold))
                    Text("只存在于家庭 App 里的开关、传感器、按钮，由 ESP32「阿波在家」提供。可以放进控制中心当带状态的快捷开关，也可以在家庭 App 自动化里当条件或触发。在这里、家庭 App、MQTT（abo/virtual/编号/set）都能改它的状态。")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .glassCard(22)
                .padding(.top, 8)

                if let list = live.st?.virtual {
                    if list.isEmpty {
                        Text("还没有，点右上角 + 添加").foregroundStyle(.secondary).padding(.top, 20)
                    }
                    ForEach(list) { v in card(v) }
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
        .navigationTitle("虚拟设备")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button { edit = VDraft() } label: { Image(systemName: "plus") }
                    .disabled((live.st?.virtual?.count ?? 0) >= 24)
            }
        }
        .toast($toast)
        .task(id: api.connectGeneration) { await live.poll(api, every: 4) }
        .sheet(item: $edit) { d in
            VirtualEditSheet(draft: d) { m in toast = m; Task { await live.load(api) } }
                .environmentObject(api)
        }
    }

    private func card(_ v: PresenceState.VDev) -> some View {
        let t = VType(rawValue: v.type) ?? .toggle
        let c = v.on ? Color(red: 1.0, green: 0.75, blue: 0.25) : Color(white: 0.45)
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                GradientIcon(symbol: t.icon, colors: (c, c.opacity(0.6)), size: 40)
                VStack(alignment: .leading, spacing: 2) {
                    Text(v.name).font(.headline)
                    Text("\(t.name) · 编号 \(v.id)" + (v.autoOff > 0 ? " · \(PresenceFmt.seconds(v.autoOff))后自动关" : ""))
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if t.hasState {
                    if busyID == v.id { ProgressView() } else {
                        Toggle("", isOn: Binding(get: { v.on }, set: { on in Task { await set(v, ["on": on]) } }))
                            .labelsHidden()
                    }
                }
                Button { edit = VDraft(v) } label: {
                    Image(systemName: "ellipsis").font(.system(size: 15, weight: .bold)).foregroundStyle(.primary)
                        .frame(width: 32, height: 32).glassCapsule()
                }
                .buttonStyle(.plain)
            }
            if t == .button {
                HStack(spacing: 8) {
                    ForEach(0..<3, id: \.self) { k in
                        Button {
                            Task { await set(v, ["press": k]) }
                        } label: {
                            Text(["单击", "双击", "长按"][k]).font(.subheadline.weight(.semibold))
                                .frame(maxWidth: .infinity).padding(.vertical, 9)
                                .background(Color.white.opacity(0.08), in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
            } else {
                Text("现在：" + (v.on ? t.onText : t.offText))
                    .font(.caption).foregroundStyle(v.on ? c : .secondary)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(22)
    }

    private func set(_ v: PresenceState.VDev, _ d: [String: Any]) async {
        busyID = v.id
        defer { busyID = nil }
        var body = d
        body["id"] = v.id
        do {
            toast = try await api.get("presence.virtual_set", body, as: PresenceResp.self).msg
        } catch { toast = error.localizedDescription }
        await live.load(api)
    }
}

struct VDraft: Identifiable {
    let id = UUID()
    var vid = 0
    var name = ""
    var type: VType = .toggle
    var autoOff = 0
    var persist = true

    init() {}
    init(_ v: PresenceState.VDev) {
        vid = v.id; name = v.name; type = VType(rawValue: v.type) ?? .toggle; autoOff = v.autoOff; persist = v.persist
    }
}

struct VirtualEditSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State var draft: VDraft
    let done: (String) -> Void
    @State private var saving = false
    @State private var error: String?
    @State private var confirmDelete = false
    @State private var autoOn = false

    private var isNew: Bool { draft.vid == 0 }

    var body: some View {
        NavigationStack {
            Form {
                Section("名字（家庭 App 里显示的）") {
                    TextField("例如：睡觉模式、客人在家", text: $draft.name)
                }
                Section {
                    Picker("类型", selection: $draft.type) {
                        ForEach(VType.allCases) { t in
                            Label(t.name, systemImage: t.icon).tag(t)
                        }
                    }
                    .pickerStyle(.navigationLink)
                } footer: {
                    Text(draft.type.hint + (!isNew ? "\n改类型后家庭 App 里会变成新配件，用到它的自动化要重新设。" : ""))
                }
                if draft.type.hasState {
                    Section {
                        Toggle("打开后自动关", isOn: $autoOn)
                        if autoOn {
                            Stepper(value: $draft.autoOff, in: 1...86400, step: draft.autoOff < 60 ? 1 : (draft.autoOff < 600 ? 10 : 60)) {
                                HStack { Text("过多久关"); Spacer(); Text(PresenceFmt.seconds(draft.autoOff)).foregroundStyle(.secondary) }
                            }
                        }
                        Toggle("重启后保持原来的状态", isOn: $draft.persist)
                    } footer: {
                        Text("「自动关」适合做一次性的触发：打开 → 触发自动化 → 几秒后自己弹回关。")
                    }
                }
                if !isNew {
                    Section {
                        LabeledContent("编号", value: "\(draft.vid)")
                        LabeledContent("MQTT 控制", value: "abo/virtual/\(draft.vid)/set")
                        LabeledContent("MQTT 状态", value: draft.type == .button ? "abo/virtual/\(draft.vid)/press" : "abo/virtual/\(draft.vid)")
                    } header: { Text("给脚本用") } footer: {
                        Text(draft.type == .button ? "发 single / double / long 就是单击 / 双击 / 长按。"
                                                   : "发 1 / 0 / on / off / toggle 改状态。MQTT 是路由器上的本地 mosquitto（192.168.31.2:1883）。")
                    }
                    Section {
                        Button(role: .destructive) { confirmDelete = true } label: { Label("删除", systemImage: "trash") }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle(isNew ? "添加虚拟设备" : "编辑虚拟设备")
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
            } message: { Text("家庭 App 里它会消失，用到它的自动化要重新设。") }
            .onAppear {
                autoOn = draft.autoOff > 0
                if draft.autoOff == 0 { draft.autoOff = 5 }
            }
        }
        .presentationDetents([.large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            let r = try await api.get("presence.virtual", ["id": draft.vid, "name": draft.name.trimmingCharacters(in: .whitespaces),
                                                          "type": draft.type.rawValue,
                                                          "auto_off": (draft.type.hasState && autoOn) ? draft.autoOff : 0,
                                                          "persist": draft.persist], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func remove() async {
        do {
            let r = try await api.get("presence.virtual_del", ["id": draft.vid], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - HomeKit 与高级设置（跟 ESP32 网页上的一样）

struct PresenceAdvancedView: View {
    @EnvironmentObject var api: RouterAPI
    @StateObject private var live = PresenceLive()
    @State private var loaded = false
    @State private var mh = ""
    @State private var mp = "1883"
    @State private var mu = ""
    @State private var mw = ""
    @State private var pre = "abo"
    @State private var lp = "48"
    @State private var wp = ""
    @State private var clearWp = false
    @State private var saving = false
    @State private var message: String?
    @State private var ok = true
    @State private var confirmUnpair = false
    @State private var confirmWifi = false

    var body: some View {
        Form {
            if let st = live.st {
                Section {
                    if let hk = st.hk {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text("配对码").font(.subheadline).foregroundStyle(.secondary)
                                Spacer()
                                Text(hk.paired ? "已加入家庭" : "还没加入")
                                    .font(.caption.weight(.semibold))
                                    .padding(.horizontal, 8).padding(.vertical, 3)
                                    .foregroundStyle(hk.paired ? Theme.up : .orange)
                                    .background((hk.paired ? Theme.up : Color.orange).opacity(0.15), in: Capsule())
                            }
                            Text(hk.code).font(.system(size: 34, weight: .bold, design: .rounded)).monospacedDigit()
                                .textSelection(.enabled)
                        }
                        .padding(.vertical, 4)
                        Button {
                            UIPasteboard.general.string = hk.code.replacingOccurrences(of: "-", with: "")
                            ok = true; message = "配对码已复制"
                        } label: { Label("复制配对码", systemImage: "doc.on.doc") }
                        Button(role: .destructive) { confirmUnpair = true } label: { Label("解除家庭配对", systemImage: "link.badge.plus") }
                    }
                } header: { Text("HomeKit") } footer: {
                    Text("加入方法：家庭 App → ＋ → 添加配件 → 更多选项 → 选「阿波在家」→ 输入配对码，提示「未认证配件」点「仍然添加」。解除配对后家庭 App 里的配件和自动化都会失效，要重新添加。")
                }

                Section {
                    LabeledContent("地址") { TextField("192.168.31.2", text: $mh).multilineTextAlignment(.trailing).keyboardType(.numbersAndPunctuation).autocorrectionDisabled().textInputAutocapitalization(.never) }
                    LabeledContent("端口") { TextField("1883", text: $mp).multilineTextAlignment(.trailing).keyboardType(.numberPad) }
                    LabeledContent("用户名") { TextField("abo", text: $mu).multilineTextAlignment(.trailing).autocorrectionDisabled().textInputAutocapitalization(.never) }
                    LabeledContent("密码") { SecureField(st.s?.mwset == true ? "已设置，不改留空" : "没设置", text: $mw).multilineTextAlignment(.trailing) }
                    LabeledContent("主题前缀") { TextField("abo", text: $pre).multilineTextAlignment(.trailing).autocorrectionDisabled().textInputAutocapitalization(.never) }
                } header: { Text("MQTT（路由器上的本地 mosquitto）") } footer: {
                    Text("现在：" + (st.mqtt?.on == true ? "已连接" : "没连上") + "。密码在路由器 /root/abo_presence/config.json 里。主题前缀改了，路由器端桥接服务也要跟着改。")
                }

                Section {
                    LabeledContent("指示灯引脚") { TextField("48", text: $lp).multilineTextAlignment(.trailing).keyboardType(.numberPad) }
                    LabeledContent("网页密码") { SecureField(st.s?.wpset == true ? "已设置，不改留空" : "没设置", text: $wp).multilineTextAlignment(.trailing) }
                    if st.s?.wpset == true {
                        Toggle("取消网页密码", isOn: $clearWp)
                    }
                } header: { Text("板子") } footer: {
                    Text("指示灯引脚：这块板子是 48，换别的板子才要改，改了会重启。网页密码：打开 ESP32 管理网页要输（用户名 admin）；路由器这边会自动跟着换。")
                }

                Section {
                    Button { Task { await save(st) } } label: {
                        HStack { Spacer(); if saving { ProgressView() } else { Text("保存").font(.headline) }; Spacer() }
                    }
                    .disabled(saving)
                    if let message {
                        Text(message).font(.caption).foregroundStyle(ok ? Theme.up : Theme.down)
                    }
                }

                Section {
                    Button(role: .destructive) { confirmWifi = true } label: { Label("清除 Wi-Fi，重新配网", systemImage: "wifi.slash") }
                } header: { Text("危险操作") } footer: {
                    Text("清除后板子连不上网，要到板子旁边用手机连热点 ABO-Setup（密码 abosetup）重新配网。只能在家里 Wi-Fi 下用。")
                }
            } else if let e = live.error {
                Section { Text(e).foregroundStyle(Theme.down) }
            } else {
                Section { HStack { Spacer(); ProgressView(); Spacer() } }
            }
        }
        .glassList()
        .navigationTitle("HomeKit 与高级设置")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: api.connectGeneration) {
            await live.load(api)
            fill()
        }
        .confirmationDialog("解除家庭配对？", isPresented: $confirmUnpair, titleVisibility: .visible) {
            Button("解除", role: .destructive) { Task { await call("presence.unpair") } }
        } message: { Text("家庭 App 里「阿波在家」的所有开关、传感器、自动化都会失效，要用配对码重新添加。") }
        .confirmationDialog("清除 ESP32 的 Wi-Fi？", isPresented: $confirmWifi, titleVisibility: .visible) {
            Button("清除", role: .destructive) { Task { await call("presence.wifireset", lan: true) } }
        } message: { Text("板子会断网，要到板子旁边重新配网。") }
    }

    private func fill() {
        guard !loaded, let s = live.st?.s else { return }
        loaded = true
        mh = s.mh ?? ""
        mp = String(s.mp ?? 1883)
        mu = s.mu ?? ""
        pre = s.pre ?? "abo"
        lp = String(s.lp ?? 48)
    }

    private func save(_ st: PresenceState) async {
        saving = true
        defer { saving = false }
        var d: [String: Any] = ["mh": mh.trimmingCharacters(in: .whitespaces), "mp": Int(mp) ?? 1883,
                                "mu": mu.trimmingCharacters(in: .whitespaces), "pre": pre.trimmingCharacters(in: .whitespaces),
                                "lp": Int(lp) ?? 48]
        if !mw.isEmpty { d["mw"] = mw }
        if clearWp { d["wp"] = " " } else if !wp.isEmpty { d["wp"] = wp }
        do {
            let r = try await api.get("presence.settings", d, as: PresenceResp.self)
            ok = true
            message = r.msg
            mw = ""; wp = ""; clearWp = false
        } catch {
            ok = false
            message = error.localizedDescription
        }
        await live.load(api)
    }

    private func call(_ action: String, lan: Bool = false) async {
        do {
            let r: PresenceResp = lan ? try await api.lan(action, as: PresenceResp.self)
                                      : try await api.get(action, as: PresenceResp.self)
            ok = true
            message = r.msg
        } catch {
            ok = false
            message = error.localizedDescription
        }
        await live.load(api)
    }
}
