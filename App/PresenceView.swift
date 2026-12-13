import SwiftUI

/// 「在家」管理页：成员、设备、录入、设置。所有操作都经路由器转发给 ESP32，在外面也能用。
struct PresenceView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: PresenceState?
    @State private var error: String?
    @State private var toast: String?
    @State private var busy = false
    @State private var customKind: String?       // 自己输入时间："dw" 开关门后多久 / "dm" 没开门多久
    @State private var customText = ""

    @State private var editPerson: PersonDraft?
    @State private var editDevice: DeviceDraft?
    @State private var enrollFor: PresenceState.Person?
    @State private var deletePerson: PresenceState.Person?
    @State private var showConfig = false
    @State private var confirmRestart = false
    @State private var rssiDraft: Double?
    @State private var lbDraft: Double?
    @State private var events: [PresenceEvent] = []
    @State private var showAllEvents = false
    @State private var showOrder = false
    @State private var showAwayInput = false
    @State private var awayInput = ""

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                header
                if let st {
                    ForEach(st.people) { p in personCard(p, st: st) }
                    addPersonButton
                    eventsCard
                    advancedCard(st)
                    settingsCard(st)
                    notifyCard
                    infoCard(st)
                } else if let error {
                    errorCard(error)
                } else {
                    ProgressView().controlSize(.large).padding(.top, 60)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 110)
        }
        .background(AppBackground())
        .navigationTitle("在家")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .toast($toast)
        .alert(customKind == "dw" ? "开关门后多久内没信号算出门" : "没开关门时，所有设备没信号多久算出门",
               isPresented: Binding(get: { customKind != nil }, set: { if !$0 { customKind = nil } })) {
            TextField("分钟", text: $customText).keyboardType(.numberPad)
            Button("取消", role: .cancel) { customKind = nil }
            Button("确定") {
                let k = customKind ?? ""
                let m = max(0, Int(customText.trimmingCharacters(in: .whitespaces)) ?? 0)
                customKind = nil
                if k == "dw" {
                    let v = min(60, max(1, m)) * 60
                    Task { await saveSetting(["dw": v], "开关门后 \(PresenceFmt.seconds(v)) 内没信号算出门") }
                } else if k == "dm" {
                    let v = m == 0 ? 1 : min(720, m) * 60
                    Task { await saveSetting(["dm": v], "没开关门时：所有设备都没信号" + doorMaxText(v)) }
                }
            }
        } message: {
            Text(customKind == "dw" ? "输入分钟数，1 到 60。" : "输入分钟数，0 = 不用等、直接算出门，最多 720。")
        }
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(nanoseconds: 5 * 1_000_000_000)
            }
        }
        .sheet(item: $editPerson) { d in
            PersonEditSheet(draft: d, devices: st.map { s in s.devices.filter { $0.person == d.pid } } ?? [], fw: st?.v) { msg in toast = msg; Task { await load() } }
                .environmentObject(api)
        }
        .sheet(isPresented: $showOrder) {
            if let st {
                PresenceOrderSheet(st: st) { msg in toast = msg; Task { await load() } }
                    .environmentObject(api)
            }
        }
        .sheet(item: $editDevice) { d in
            DeviceEditSheet(draft: d, people: st?.people ?? []) { msg in toast = msg; Task { await load() } }
                .environmentObject(api)
        }
        .sheet(item: $enrollFor) { p in
            EnrollSheet(person: p) { msg in if let msg { toast = msg }; Task { await load() } }
                .environmentObject(api)
        }
        .sheet(isPresented: $showConfig) {
            PresenceConfigSheet(found: st?.host ?? "") { msg in toast = msg; Task { await load() } }
                .environmentObject(api)
        }
        .confirmationDialog("删除「\(deletePerson?.name ?? "")」？",
                            isPresented: Binding(get: { deletePerson != nil }, set: { if !$0 { deletePerson = nil } }),
                            titleVisibility: .visible) {
            Button("删除", role: .destructive) {
                if let p = deletePerson { Task { await removePerson(p) } }
            }
        } message: {
            Text("他的设备也会一起删掉。ESP32 会自动重启，家庭 App 里对应的开关和传感器会消失。")
        }
        .alert("离家判定（秒）", isPresented: $showAwayInput) {
            TextField("0 ~ 3600", text: $awayInput)
                .keyboardType(.numberPad)
            Button("取消", role: .cancel) {}
            Button("保存") {
                if let v = Int(awayInput.trimmingCharacters(in: .whitespaces)), (0...3600).contains(v) {
                    Task { await saveSetting(["away": v], "离家判定改成 \(PresenceFmt.seconds(v))") }
                } else {
                    toast = "要填 0 到 3600 之间的整数"
                }
            }
        } message: {
            Text("最后一次收到蓝牙信号后，过多少秒算出门。0 = 一扫不到就算。")
        }
        .confirmationDialog("重启 ESP32？", isPresented: $confirmRestart, titleVisibility: .visible) {
            Button("重启") { Task { await restart() } }
        } message: {
            Text("大约 15 秒后恢复，期间家庭 App 里显示「未响应」。")
        }
    }

    // MARK: - 顶部

    private var header: some View {
        HStack(spacing: 14) {
            let c = st?.anyone == true ? Theme.up : PresenceFmt.awayColor
            GradientIcon(symbol: st?.anyone == false ? "house" : "house.fill", colors: (c, c.opacity(0.55)), size: 54)
            VStack(alignment: .leading, spacing: 4) {
                Text(st?.summary ?? "读取中…").font(.title2.weight(.bold)).foregroundStyle(st == nil ? Color.secondary : c)
                Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
            Spacer()
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(24)
        .padding(.top, 8)
    }

    private var subtitle: String {
        guard let st else { return error == nil ? "正在连 ESP32…" : "连不上 ESP32" }
        let away = (st.s?.away ?? 180)
        return "蓝牙 + Wi-Fi 一起判断 · 离开 \(away >= 60 ? "\(away / 60) 分钟" : "\(away) 秒")没信号算离家"
    }

    private func errorCard(_ m: String) -> some View {
        VStack(spacing: 12) {
            GradientIcon(symbol: "antenna.radiowaves.left.and.right.slash",
                         colors: (Color(red: 1.0, green: 0.55, blue: 0.35), Color(red: 0.95, green: 0.30, blue: 0.45)), size: 54)
            Text("连不上 ESP32").font(.headline)
            Text(m).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
            HStack(spacing: 10) {
                Button("重试") { Task { await load() } }
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 20).padding(.vertical, 9)
                    .foregroundStyle(Color.black.opacity(0.85))
                    .background(Theme.accent.gradient, in: Capsule())
                Button("填地址") { showConfig = true }
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 20).padding(.vertical, 9)
                    .background(Color.white.opacity(0.10), in: Capsule())
            }
            .buttonStyle(.plain)
        }
        .frame(maxWidth: .infinity)
        .padding(24)
        .glassCard(24)
    }

    // MARK: - 成员卡片

    private func personCard(_ p: PresenceState.Person, st: PresenceState) -> some View {
        let devs = st.devices(of: p)
        let enrolling = st.enroll?.on == true && st.enroll?.person == p.id
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                PersonAvatar(name: p.name, home: p.home, size: 46)
                VStack(alignment: .leading, spacing: 3) {
                    Text(p.name).font(.headline)
                    Text((p.home ? "在家" : "不在家") + " · " + st.ruleText(p))
                        .font(.caption)
                        .foregroundStyle(p.home ? Theme.up : .secondary)
                }
                Spacer()
                Menu {
                    Button { enrollFor = p } label: { Label("录入设备", systemImage: "plus.circle") }
                    Button { editDevice = DeviceDraft(person: p.id) } label: { Label("手动填 IRK", systemImage: "key") }
                    Button { editPerson = PersonDraft(p) } label: { Label("改名字 / 判断方式", systemImage: "pencil") }
                    Button(role: .destructive) { deletePerson = p } label: { Label("删除成员", systemImage: "trash") }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(.primary)
                        .frame(width: 34, height: 34)
                        .glassCapsule()
                }
            }

            if devs.isEmpty {
                Text(enrolling ? "正在录入…" : "还没有设备，点下面「录入设备」")
                    .font(.subheadline).foregroundStyle(.secondary)
                    .padding(.vertical, 4)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(devs.enumerated()), id: \.element.id) { i, d in
                        if i > 0 { RowDivider() }
                        Button { editDevice = DeviceDraft(d) } label: { deviceRow(d) }
                            .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 12)
                .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }

            Button { enrollFor = p } label: {
                HStack(spacing: 6) {
                    Image(systemName: "plus.circle.fill")
                    Text("录入设备")
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 10)
                .background(Color.white.opacity(0.08), in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(st.enroll?.on == true)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(24)
    }

    private func deviceRow(_ d: PresenceState.Device) -> some View {
        HStack(spacing: 12) {
            Image(systemName: PresenceFmt.icon(d.type))
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(d.here ? Theme.up : PresenceFmt.awayColor)
                .frame(width: 30)
            VStack(alignment: .leading, spacing: 2) {
                Text(d.name).font(.subheadline.weight(.semibold))
                Text(PresenceFmt.detail(d, zone: st?.zone(d.zone)?.name)).font(.caption).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
            }
            Spacer()
            if d.age >= 0 && d.age < 300 {
                Image(systemName: "cellularbars", variableValue: PresenceFmt.bars(d.rssi))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            Text(d.here ? "在家" : "不在")
                .font(.caption.weight(.bold))
                .foregroundStyle(d.here ? Color.black.opacity(0.85) : .secondary)
                .padding(.horizontal, 9).padding(.vertical, 4)
                .background(d.here ? AnyShapeStyle(Theme.up) : AnyShapeStyle(Color.white.opacity(0.08)), in: Capsule())
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }

    private var addPersonButton: some View {
        HStack(spacing: 12) {
            Button { editPerson = PersonDraft() } label: {
                HStack(spacing: 8) {
                    Image(systemName: "person.badge.plus")
                    Text("添加成员")
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 13)
                .glassCard(18)
            }
            Button { showOrder = true } label: {
                HStack(spacing: 8) {
                    Image(systemName: "arrow.up.arrow.down")
                    Text("调整顺序")
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 13)
                .glassCard(18)
            }
        }
        .buttonStyle(.plain)
    }

    // MARK: - 设置

    private static let awayOptions = [0, 5, 10, 15, 20, 30, 45, 60, 120, 180, 300, 600]

    private func awayText(_ s: Int) -> String {
        s % 60 == 0 ? "\(s / 60) 分钟" : (s > 60 ? "\(s / 60) 分 \(s % 60) 秒" : "\(s) 秒")
    }

    private func settingsCard(_ st: PresenceState) -> some View {
        CardSection(title: "检测设置") {
            awayRow(st)
            RowDivider()
            doorRow(st)
            RowDivider()
            holdRow(st)
            RowDivider()
            scanRow(st)
            RowDivider()
            rssiRow(st)
            RowDivider()
            lbRow(st)
            RowDivider()
            hostRow(st)
            RowDivider()
            wifiRow(st)
        }
    }

    @ViewBuilder
    private func awayRow(_ st: PresenceState) -> some View {
        let away = st.s?.away ?? 180
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("离家判定")
                    Text("最后一次收到信号后，过多久算出门").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Menu {
                    ForEach(Self.awayOptions, id: \.self) { v in
                        Button {
                            Task { await saveSetting(["away": v], "离家判定改成 \(PresenceFmt.seconds(v))") }
                        } label: {
                            if v == away { Label(PresenceFmt.seconds(v), systemImage: "checkmark") } else { Text(PresenceFmt.seconds(v)) }
                        }
                    }
                    Divider()
                    Button {
                        awayInput = String(away)
                        showAwayInput = true
                    } label: { Label("自己填秒数…", systemImage: "keyboard") }
                } label: {
                    HStack(spacing: 4) {
                        Text(PresenceFmt.seconds(away))
                        Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.bold))
                    }
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 12).padding(.vertical, 7)
                    .background(Color.white.opacity(0.08), in: Capsule())
                }
                .disabled(busy)
            }
            let gaps = st.devices.filter { $0.here && $0.age >= 0 }.compactMap { $0.gap }.filter { $0 >= 0 }
            if let worst = gaps.max(), worst > 0 {
                let suggest = max(5, Int((worst * 2).rounded(.up)))
                Label("实测：在家的设备最近最长 \(String(format: "%.1f", worst)) 秒没收到信号。离家判定设到 \(suggest) 秒以上基本不会误报。",
                      systemImage: Double(away) < worst ? "exclamationmark.triangle.fill" : "checkmark.seal.fill")
                    .font(.caption)
                    .foregroundStyle(Double(away) < worst ? Color.orange : Theme.up)
            } else if away == 0 {
                Label("0 秒按 1.5 秒算：一次没扫到就算出门。", systemImage: "info.circle")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 10)
    }

    private static let holdOptions = [0, 300, 600, 900, 1200, 1800, 3600]
    private static let doorWinOptions = [60, 120, 180, 300, 600, 900]
    private static let doorMaxOptions = [1, 300, 600, 1800, 3600, 0]     // 1 = 不用等，按离家判定直接算；0 = 一直不算

    private func doorMaxText(_ v: Int) -> String {
        v == 0 ? "一直不算出门" : (v <= 1 ? "直接算出门" : "等 \(PresenceFmt.seconds(v)) 再算出门")
    }

    /// 门磁确认出门（固件 1.5.0 起）：家庭 App 里「门打开时 → 打开某个虚拟开关」，ESP32 记下开门时间，
    /// 只有开门后一段时间内信号没了才算出门
    @ViewBuilder
    private func doorRow(_ st: PresenceState) -> some View {
        let conf = st.s
        let switches = (st.virtual ?? []).filter { ["switch", "outlet", "light"].contains($0.type) }
        let cur = switches.first { $0.id == (conf?.door ?? 0) }
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("门磁确认出门")
                    Text(conf?.door == nil ? "要先把 ESP32 固件升级到 1.5.0（在家 → 进阶 → 固件升级）"
                         : "开过门才算出门：睡觉时手表信号断了也不会误报")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if conf?.door != nil {
                    Menu {
                        Button {
                            Task { await saveSetting(["door": 0], "不用门磁确认了") }
                        } label: {
                            if cur == nil { Label("不用", systemImage: "checkmark") } else { Text("不用") }
                        }
                        ForEach(switches) { v in
                            Button {
                                Task { await saveSetting(["door": v.id], "开门信号用「\(v.name)」") }
                            } label: {
                                if v.id == cur?.id { Label(v.name, systemImage: "checkmark") } else { Text(v.name) }
                            }
                        }
                        Divider()
                        Button {
                            Task { await createDoorSwitch() }
                        } label: { Label("新建「大门开了」开关", systemImage: "plus") }
                    } label: {
                        HStack(spacing: 4) {
                            Text(cur?.name ?? "不用")
                            Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.bold))
                        }
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 12).padding(.vertical, 7)
                        .background(Color.white.opacity(0.08), in: Capsule())
                    }
                    .disabled(busy)
                }
            }
            if let conf, let cur {
                HStack {
                    Text("开关门后多久内没信号算出门").font(.caption)
                    Spacer()
                    Menu {
                        ForEach(Self.doorWinOptions, id: \.self) { v in
                            Button(PresenceFmt.seconds(v)) { Task { await saveSetting(["dw": v], "开关门后 \(PresenceFmt.seconds(v)) 内没信号算出门") } }
                        }
                        Divider()
                        Button("自己输入…") { customText = String((conf.dw ?? 600) / 60); customKind = "dw" }
                    } label: {
                        Text(PresenceFmt.seconds(conf.dw ?? 600)).font(.caption.weight(.semibold))
                    }
                }
                HStack {
                    Text("没开关门、但这个人所有设备都没信号").font(.caption)
                    Spacer()
                    Menu {
                        ForEach(Self.doorMaxOptions, id: \.self) { v in
                            Button(doorMaxText(v)) {
                                Task { await saveSetting(["dm": v], "没开关门时：所有设备都没信号" + doorMaxText(v)) }
                            }
                        }
                        Divider()
                        Button("自己输入…") { customText = String(max(1, (conf.dm ?? 3600) / 60)); customKind = "dm" }
                    } label: {
                        Text(doorMaxText(conf.dm ?? 3600)).font(.caption.weight(.semibold))
                    }
                }
                let ago = conf.dago ?? -1
                Label(ago < 0 ? "开机后还没收到过开关门信号。家庭 App 里设好自动化后，开一下门试试，这里会显示。"
                              : "最近一次开关门：\(PresenceFmt.seconds(ago)) 前",
                      systemImage: ago < 0 ? "exclamationmark.triangle.fill" : "door.left.hand.open")
                    .font(.caption)
                    .foregroundStyle(ago < 0 ? Color.orange : Theme.up)
                Text("家庭 App 里建两条自动化：「门磁」打开时 → 打开「\(cur.name)」；「门磁」关闭时 → 也打开「\(cur.name)」。开门、关门都算一次，从最后一次算起。这个开关 3 秒后自己关上。")
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 10)
    }

    private func createDoorSwitch() async {
        busy = true
        do {
            _ = try await api.get("presence.virtual", ["id": 0, "name": "大门开了", "type": "switch", "auto_off": 3, "persist": false],
                                  as: PresenceResp.self)
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            await load()
            if let v = (st?.virtual ?? []).last(where: { $0.name == "大门开了" }) {
                busy = false
                await saveSetting(["door": v.id], "已新建「大门开了」，去家庭 App 设自动化")
                return
            }
            toast = "开关建好了，在上面选它"
        } catch { toast = error.localizedDescription }
        busy = false
    }

    /// 手表没信号、手机还在家时多等多久（固件 1.4.2 起）
    @ViewBuilder
    private func holdRow(_ st: PresenceState) -> some View {
        let hold = st.s?.hold
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("手机在家时多等")
                    Text(hold == nil ? "要先把 ESP32 固件升级到 1.4.2（在家 → 进阶 → 固件升级）"
                                     : "以手表为准的人：手表断了信号但手机还在家，再等这么久手表还没回来才算出门")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if let hold {
                    Menu {
                        ForEach(Self.holdOptions, id: \.self) { v in
                            Button {
                                Task { await saveSetting(["hold": v], v == 0 ? "手机在家时不多等" : "手机在家时多等 \(PresenceFmt.seconds(v))") }
                            } label: {
                                let t = v == 0 ? "不多等" : PresenceFmt.seconds(v)
                                if v == hold { Label(t, systemImage: "checkmark") } else { Text(t) }
                            }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(hold == 0 ? "不多等" : PresenceFmt.seconds(hold))
                            Image(systemName: "chevron.up.chevron.down").font(.caption2.weight(.bold))
                        }
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 12).padding(.vertical, 7)
                        .background(Color.white.opacity(0.08), in: Capsule())
                    }
                    .disabled(busy)
                }
            }
        }
        .padding(.vertical, 10)
    }

    @ViewBuilder
    private func scanRow(_ st: PresenceState) -> some View {
        let mode = st.s?.scan ?? 1
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("蓝牙扫描强度")
                    Text(st.s?.scan == nil ? "要 ESP32 固件 v1.2.1" : "越强越不容易漏掉信号，离家判定可以设得越短")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
            }
            Picker("", selection: Binding(get: { mode }, set: { v in
                Task { await saveSetting(["scan": v], ["省电", "均衡", "全力"][v] + "扫描") }
            })) {
                Text("省电 25%").tag(0)
                Text("均衡 70%").tag(1)
                Text("全力 100%").tag(2)
            }
            .pickerStyle(.segmented)
            .disabled(busy || st.s?.scan == nil)
            Text("蓝牙和 Wi-Fi 共用一根天线。全力扫描反应最快；如果之后发现板子 Wi-Fi 掉线，就退回均衡。")
                .font(.caption2).foregroundStyle(.secondary)
        }
        .padding(.vertical, 10)
    }

    @ViewBuilder
    private func rssiRow(_ st: PresenceState) -> some View {
        let rssi = Double(st.s?.rssi ?? -100)
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("信号门槛")
                    Text("比这个弱的信号不算，调高一点出门判断更快").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Text("\(Int(rssiDraft ?? rssi)) dBm").font(.subheadline.monospacedDigit().weight(.semibold))
                    .foregroundStyle(Theme.accent)
            }
            Slider(value: Binding(get: { rssiDraft ?? rssi }, set: { rssiDraft = $0 }), in: -100...(-60), step: 1, onEditingChanged: { editing in
                if !editing, let v = rssiDraft {
                    Task { await saveSetting(["rssi": Int(v)], "信号门槛改成 \(Int(v)) dBm"); rssiDraft = nil }
                }
            })
            HStack {
                Text("更灵敏 -100").font(.caption2).foregroundStyle(.secondary)
                Spacer()
                Text("-60 只认很近的").font(.caption2).foregroundStyle(.secondary)
            }
            let seen = st.devices.filter { $0.age >= 0 && $0.age < 120 }
            if !seen.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("现在收到的信号（参考）").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                    ForEach(seen) { d in
                        HStack(spacing: 6) {
                            Image(systemName: PresenceFmt.icon(d.type)).font(.caption).frame(width: 16)
                            Text((st.people.first(where: { $0.id == d.person })?.name ?? "") + "的" + d.name).font(.caption)
                            Spacer()
                            Text("\(d.rssi) dBm").font(.caption.monospacedDigit())
                                .foregroundStyle(Double(d.rssi) < (rssiDraft ?? rssi) ? Theme.down : Theme.up)
                        }
                    }
                    Text("门槛要比你在家里最远角落的信号再低 5 左右，不然在家也会被判成出门。")
                        .font(.caption2).foregroundStyle(.secondary)
                }
                .padding(10)
                .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
        }
        .padding(.vertical, 10)
    }

    @ViewBuilder
    private func lbRow(_ st: PresenceState) -> some View {
        let lb = Double(st.s?.lb ?? 10)
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("板子指示灯亮度")
                    Text("有人在家时的绿灯；0 = 不亮（出问题的红灯、黄灯照样亮）").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Text("\(Int(lbDraft ?? lb))%").font(.subheadline.monospacedDigit().weight(.semibold))
                    .foregroundStyle(Theme.accent)
            }
            Slider(value: Binding(get: { lbDraft ?? lb }, set: { lbDraft = $0 }), in: 0...100, step: 5, onEditingChanged: { editing in
                if !editing, let v = lbDraft {
                    Task { await saveSetting(["lb": Int(v)], "指示灯亮度 \(Int(v))%"); lbDraft = nil }
                }
            })
        }
        .padding(.vertical, 10)
    }

    @ViewBuilder
    private func hostRow(_ st: PresenceState) -> some View {
        Button { showConfig = true } label: {
            HStack {
                Text("ESP32 地址").foregroundStyle(.primary)
                Spacer()
                Text((st.autoHost == false ? "" : "自动 · ") + (st.host ?? "")).foregroundStyle(.secondary)
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
            }
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func wifiRow(_ st: PresenceState) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text("Wi-Fi 辅助检测")
                Text("给设备填固定 IP 后，路由器会顺便 ping 它").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if let b = st.bridge {
                Text(b.ok ? "运行中" : "没在运行")
                    .foregroundStyle(b.ok ? Theme.up : .orange)
            } else {
                Text("未知").foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 10)
    }

    private func advancedCard(_ st: PresenceState) -> some View {
        CardSection(title: "进阶", footer: st.supportsRules ? nil : "区域、自定义传感器、备份需要 ESP32 固件 v1.2.0 以上（现在是 v\(st.v)）。到 ESP32 网页的「升级固件」里传新固件。") {
            navRow(symbol: "square.split.2x2.fill", colors: (Color(red: 0.45, green: 0.75, blue: 1.0), Color(red: 0.35, green: 0.45, blue: 0.95)),
                   title: "区域（分房间）",
                   sub: zonesSub(st)) {
                PresenceZonesView()
            }
            .disabled(!st.supportsRules)
            RowDivider()
            navRow(symbol: "door.left.hand.closed", colors: (Color(red: 1.0, green: 0.62, blue: 0.30), Color(red: 0.95, green: 0.42, blue: 0.30)),
                   title: "米家门窗传感器",
                   sub: st.mi == nil ? "要 ESP32 固件 1.6.0" : ((st.mi ?? []).isEmpty ? "蓝牙款直接接进家庭 App" : "\((st.mi ?? []).count) 个")) {
                PresenceMiView()
            }
            RowDivider()
            navRow(symbol: "slider.horizontal.3", colors: (Color(red: 0.75, green: 0.50, blue: 1.0), Color(red: 0.50, green: 0.35, blue: 0.95)),
                   title: "自定义传感器",
                   sub: sensorsSub(st)) {
                PresenceSensorsView()
            }
            .disabled(!st.supportsRules)
            RowDivider()
            navRow(symbol: "switch.2", colors: (Color(red: 1.0, green: 0.62, blue: 0.25), Color(red: 1.0, green: 0.40, blue: 0.30)),
                   title: "虚拟设备",
                   sub: st.virtual.map { $0.isEmpty ? "自己建开关、传感器、按钮，放进家庭 App 做自动化" : "\($0.count) 个：" + $0.prefix(4).map { v in v.name }.joined(separator: "、") } ?? "需要 ESP32 固件 v1.3.0") {
                PresenceVirtualView()
            }
            .disabled(st.virtual == nil)
            RowDivider()
            navRow(symbol: "cpu.fill", colors: (Color(red: 0.40, green: 0.80, blue: 0.95), Color(red: 0.25, green: 0.55, blue: 0.95)),
                   title: "固件升级",
                   sub: BundledFirmware.version.map { b in BundledFirmware.newer(b, than: st.v) ? "有新版本：v\(st.v) → v\(b)" : "已是最新 v\(st.v)" } ?? "v\(st.v)") {
                PresenceFirmwareView()
            }
            RowDivider()
            navRow(symbol: "homekit", colors: (Color(red: 1.0, green: 0.75, blue: 0.25), Color(red: 1.0, green: 0.55, blue: 0.2)),
                   title: "HomeKit 与高级设置",
                   sub: st.hk.map { $0.paired ? "已加入家庭 · MQTT \(st.mqtt?.on == true ? "已连接" : "没连上")" : "未加入家庭 · 配对码 \($0.code)" } ?? "") {
                PresenceAdvancedView()
            }
            RowDivider()
            navRow(symbol: "externaldrive.fill.badge.timemachine", colors: (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)),
                   title: "备份与搬家", sub: "板子坏了、路由器坏了怎么恢复") {
                PresenceBackupView()
            }
        }
    }

    private func zonesSub(_ st: PresenceState) -> String {
        guard let zs = st.zones else { return "需要新固件" }
        if zs.isEmpty { return "按信号强弱分：卧室、客厅、厨房…" }
        return zs.map { z in z.name + (z.occ ? "·有人" : "") }.joined(separator: "  ")
    }

    private func sensorsSub(_ st: PresenceState) -> String {
        guard let ss = st.sensors else { return "需要新固件" }
        if ss.isEmpty { return "例如：手表出门、手机在家 → 出门运动" }
        return "\(ss.count) 个，\(ss.filter { v in v.state }.count) 个触发中"
    }

    private func navRow<D: View>(symbol: String, colors: (Color, Color), title: String, sub: String, @ViewBuilder dest: @escaping () -> D) -> some View {
        NavigationLink {
            dest()
        } label: {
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
        .buttonStyle(.plain)
    }

    private var notifyCard: some View {
        CardSection(title: "通知") {
            NavigationLink {
                PresenceNotifyView()
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "bell.badge.fill", colors: (Color(red: 1.0, green: 0.55, blue: 0.35), Color(red: 0.95, green: 0.35, blue: 0.45)), size: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("到家 / 出门通知").foregroundStyle(.primary)
                        Text("推到企业微信 / Webhook，到家时让小爱念").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private var eventsCard: some View {
        CardSection(title: "最近动态") {
            if events.isEmpty {
                Text("还没有记录。有人到家或出门会记在这里。")
                    .font(.subheadline).foregroundStyle(.secondary)
                    .padding(.vertical, 10)
            } else {
                ForEach(Array(events.prefix(6).enumerated()), id: \.offset) { i, e in
                    if i > 0 { RowDivider() }
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 10) {
                            Image(systemName: e.icon)
                                .font(.system(size: 14, weight: .bold))
                                .foregroundStyle(e.color)
                                .frame(width: 22)
                            Text(e.text).font(.subheadline)
                            Spacer()
                            Text(e.shortTime).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                        }
                        if let d = e.detail, !d.isEmpty {
                            Text(d).font(.caption2).foregroundStyle(.secondary).padding(.leading, 32).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.vertical, 8)
                }
                RowDivider()
                NavigationLink {
                    PresenceEventsView()
                } label: {
                    HStack {
                        Text("按天查看（保留 30 天）").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accent)
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func infoCard(_ st: PresenceState) -> some View {
        CardSection(title: "ESP32") {
            infoRow("固件", "v\(st.v) · 节点 \(st.node)")
            RowDivider()
            infoRow("IP / Wi-Fi 信号", "\(st.ip ?? "-") · \(st.wrssi.map { "\($0) dBm" } ?? "-")")
            RowDivider()
            infoRow("已运行", st.up.map { PresenceFmt.uptime($0) } ?? "-")
            RowDivider()
            infoRow("上次启动", st.rst ?? "-")
            RowDivider()
            infoRow("Wi-Fi 断开", "\(st.drops ?? 0) 次" + ((st.drops ?? 0) > 0 ? "（原因 \(st.reason ?? 0)）" : "") + " · 看门狗 \(st.kicks ?? 0) 次")
            RowDivider()
            infoRow("MQTT", st.mqtt?.on == true ? "已连接" : "没连上", color: st.mqtt?.on == true ? Theme.up : .orange)
            RowDivider()
            infoRow("蓝牙", "广播 \(st.adv ?? 0) · 私有地址 \(st.rpa ?? 0) · 认出 \(st.hit ?? 0)")
            if let hk = st.hk {
                RowDivider()
                infoRow("苹果家庭", hk.paired ? "已添加" : "未添加 · 配对码 \(hk.code)", color: hk.paired ? Theme.up : .orange)
            }
            RowDivider()
            Button { confirmRestart = true } label: {
                HStack {
                    Image(systemName: "arrow.clockwise.circle.fill")
                    Text("重启 ESP32")
                    Spacer()
                }
                .foregroundStyle(.orange)
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private func infoRow(_ k: String, _ v: String, color: Color = .secondary) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(k)
            Spacer(minLength: 12)
            Text(v).foregroundStyle(color).multilineTextAlignment(.trailing).font(.subheadline)
        }
        .padding(.vertical, 9)
    }

    // MARK: - 请求

    private func load() async {
        do {
            st = try await api.get("presence.state", as: PresenceState.self, timeout: 20)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        if let e = try? await api.get("presence.log", ["limit": 6], as: PresenceEventsResp.self) { events = e.events }
    }

    private func saveSetting(_ d: [String: Any], _ okMsg: String) async {
        busy = true
        defer { busy = false }
        do {
            _ = try await api.get("presence.settings", d, as: PresenceResp.self)
            toast = okMsg
        } catch { toast = error.localizedDescription }
        await load()
    }

    private func removePerson(_ p: PresenceState.Person) async {
        do {
            let r = try await api.get("presence.person_del", ["id": p.id], as: PresenceResp.self)
            toast = r.msg
            try? await Task.sleep(nanoseconds: 12 * 1_000_000_000)
        } catch { toast = error.localizedDescription }
        await load()
    }

    private func restart() async {
        do {
            toast = try await api.get("presence.restart", as: PresenceResp.self).msg
            try? await Task.sleep(nanoseconds: 15 * 1_000_000_000)
        } catch { toast = error.localizedDescription }
        await load()
    }
}

// MARK: - 成员编辑

struct PersonDraft: Identifiable {
    let id = UUID()
    var pid = 0
    var name = ""
    var rule = 0
    var main = 0

    init() {}
    init(_ p: PresenceState.Person) { pid = p.id; name = p.name; rule = p.rule; main = p.main ?? 0 }
}

struct PersonEditSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State var draft: PersonDraft
    var devices: [PresenceState.Device] = []
    var fw: String?
    let done: (String) -> Void
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("名字，例如：小周", text: $draft.name)
                } header: { Text("名字") } footer: {
                    Text("家庭 App 里会显示「\(draft.name.isEmpty ? "名字" : draft.name)在家」开关和传感器。家庭 App 里已经改过名字的配件，以家庭 App 里的为准。")
                }
                Section {
                    Picker("怎么算在家", selection: $draft.rule) {
                        Text("以手表为准").tag(0)
                        Text("任一设备在家就算").tag(1)
                        if !devices.isEmpty { Text("以某一台设备为准").tag(2) }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                    .onChange(of: draft.rule) { _, r in
                        if r == 2, !devices.contains(where: { $0.id == draft.main }) { draft.main = devices.first?.id ?? 0 }
                    }
                    if draft.rule == 2 {
                        Picker("以哪台为准", selection: $draft.main) {
                            ForEach(devices) { d in Text(d.name).tag(d.id) }
                        }
                    }
                    if draft.rule == 2, let fw, BundledFirmware.newer("1.4.1", than: fw) {
                        NavigationLink { PresenceFirmwareView() } label: {
                            Label("板子上的程序是 v\(fw)，「以某一台设备为准」要 v1.4.1，点这里升级（约 1 分钟）", systemImage: "arrow.up.circle.fill")
                                .font(.caption).foregroundStyle(.orange)
                        }
                    }
                } header: { Text("怎么算在家") } footer: {
                    Text(draft.rule == 2
                         ? "只看选中的这台：它在就算在家，它不在就算不在家，其他设备都不管。"
                         : "以手表为准：有录手表时只看手表（手机落在家里不会误判在家）。没录手表时看任一设备。" + (devices.isEmpty ? "" : "\n也可以选「以某一台设备为准」，比如只看手机。"))
                }
                if draft.pid == 0 {
                    Section { } footer: { Text("添加成员后 ESP32 会自动重启一下（大约 15 秒）。") }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle(draft.pid == 0 ? "添加成员" : "编辑成员")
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
        }
        .presentationDetents([.large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            let r = try await api.get("presence.person",
                                      ["id": draft.pid, "name": draft.name.trimmingCharacters(in: .whitespaces), "rule": draft.rule, "main": draft.main],
                                      as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - 设备编辑 / 手动 IRK

struct DeviceDraft: Identifiable {
    let id = UUID()
    var did = 0
    var person = 0
    var name = ""
    var type = "watch"
    var ip = ""
    var irk = ""

    init(person: Int) { self.person = person }
    init(_ d: PresenceState.Device) { did = d.id; person = d.person; name = d.name; type = d.type; ip = d.ip ?? "" }
}

struct DeviceEditSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State var draft: DeviceDraft
    let people: [PresenceState.Person]
    let done: (String) -> Void
    @State private var saving = false
    @State private var error: String?
    @State private var confirmDelete = false

    private var isNew: Bool { draft.did == 0 }

    var body: some View {
        NavigationStack {
            Form {
                Section("名字") {
                    TextField("例如：Apple Watch", text: $draft.name)
                }
                Section {
                    Picker("属于", selection: $draft.person) {
                        ForEach(people) { p in Text(p.name).tag(p.id) }
                    }
                    Picker("类型", selection: $draft.type) {
                        Text("手表").tag("watch")
                        Text("手机").tag("phone")
                        Text("其他").tag("other")
                    }
                }
                Section {
                    TextField("例如 192.168.31.150", text: $draft.ip)
                        .keyboardType(.numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: { Text("固定 IP（可不填）") } footer: {
                    Text("填了路由器会顺便 ping 它，蓝牙暂时没信号时也能靠 Wi-Fi 判断在家。手机要在 Wi-Fi 设置里关掉「私有 Wi-Fi 地址」并在路由器里绑定 IP 才准。手表一般不用填。")
                }
                if isNew {
                    Section {
                        TextField("32 位十六进制，或 base64", text: $draft.irk, axis: .vertical)
                            .font(.system(.body, design: .monospaced))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } header: { Text("IRK") } footer: {
                        Text("从 Mac 钥匙串或别的工具拿到的 IRK。字节顺序不用管，第一次认出来时会自动纠正。一般直接用「录入设备」更省事。")
                    }
                } else {
                    Section {
                        Button(role: .destructive) { confirmDelete = true } label: {
                            Label("删除这台设备", systemImage: "trash")
                        }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle(isNew ? "手动填 IRK" : "编辑设备")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button("保存") { Task { await save() } }
                            .disabled(isNew && draft.irk.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .confirmationDialog("删除「\(draft.name)」？", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("删除", role: .destructive) { Task { await remove() } }
            } message: {
                Text("家庭 App 里它的传感器也会消失。以后想再用要重新录入。")
            }
        }
        .presentationDetents([.large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        var body: [String: Any] = ["id": draft.did, "person": draft.person, "name": draft.name.trimmingCharacters(in: .whitespaces),
                                   "type": draft.type, "ip": draft.ip.trimmingCharacters(in: .whitespaces)]
        if isNew { body["irk"] = draft.irk.trimmingCharacters(in: .whitespacesAndNewlines) }
        do {
            let r = try await api.get("presence.device", body, as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }

    private func remove() async {
        saving = true
        defer { saving = false }
        do {
            let r = try await api.get("presence.device_del", ["id": draft.did], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - 录入设备

struct EnrollSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    let person: PresenceState.Person
    let done: (String?) -> Void

    @State private var type = "watch"
    @State private var name = ""
    @State private var started = false
    @State private var enroll: PresenceState.Enroll?
    @State private var error: String?
    @State private var working = false

    var body: some View {
        NavigationStack {
            Group {
                if !started {
                    setup
                } else {
                    progress
                }
            }
            .navigationTitle("给「\(person.name)」录入设备")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(started && enroll?.on != false ? "取消录入" : "关闭") {
                        Task {
                            if started && enroll?.on != false { await cancel() }
                            done(enroll?.result.isEmpty == false ? enroll?.result : nil)
                            dismiss()
                        }
                    }
                }
            }
        }
        .presentationDetents([.large])
        .interactiveDismissDisabled(started && enroll?.on != false)
    }

    private var setup: some View {
        Form {
            Section {
                Picker("类型", selection: $type) {
                    Label("手表", systemImage: "applewatch").tag("watch")
                    Label("手机", systemImage: "iphone").tag("phone")
                    Label("其他", systemImage: "dot.radiowaves.left.and.right").tag("other")
                }
                .pickerStyle(.inline)
                .labelsHidden()
            } header: { Text("录哪种设备") }
            Section {
                TextField(type == "phone" ? "例如：iPhone 17 Pro" : "例如：Apple Watch", text: $name)
            } header: { Text("名字（可不填）") }
            Section {
                Button { Task { await start() } } label: {
                    HStack {
                        Spacer()
                        if working { ProgressView() } else { Text("开始录入").font(.headline) }
                        Spacer()
                    }
                }
                .disabled(working)
            } footer: {
                Text("开始后 ESP32 会假装成一个心率带，2 分钟内在要录的设备上配对一下就行。录入期间蓝牙检测暂停，不会误报离家。")
            }
            if let error {
                Section { Text(error).foregroundStyle(Theme.down) }
            }
        }
        .glassList()
    }

    private var progress: some View {
        ScrollView {
            VStack(spacing: 18) {
                if let e = enroll, !e.on {
                    let ok = e.result.contains("成功") || e.result.contains("已更新")
                    GradientIcon(symbol: ok ? "checkmark" : "xmark",
                                 colors: ok ? (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)) : (Theme.down, Color(red: 0.8, green: 0.2, blue: 0.4)),
                                 size: 72)
                        .padding(.top, 30)
                    Text(e.result.isEmpty ? "已结束" : e.result)
                        .font(.headline)
                        .multilineTextAlignment(.center)
                    if ok {
                        Text("最后一步：到这台设备的蓝牙列表里，把「阿波在家」点 ⓘ →「忽略此设备」，不影响检测。")
                            .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    PrimaryButton(title: "完成", symbol: "checkmark") {
                        done(e.result.isEmpty ? nil : e.result)
                        dismiss()
                    }
                    .padding(.top, 8)
                } else {
                    ZStack {
                        Circle().stroke(Color.white.opacity(0.1), lineWidth: 8)
                        Circle()
                            .trim(from: 0, to: CGFloat(enroll?.left ?? 120) / 120)
                            .stroke(Theme.accent.gradient, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                            .animation(.linear(duration: 1), value: enroll?.left)
                        VStack(spacing: 2) {
                            Text("\(enroll?.left ?? 120)").font(.system(size: 40, weight: .bold, design: .rounded))
                            Text("秒").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .frame(width: 150, height: 150)
                    .padding(.top, 24)

                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(Array(steps.enumerated()), id: \.offset) { i, s in
                            HStack(alignment: .top, spacing: 10) {
                                Text("\(i + 1)")
                                    .font(.caption.weight(.bold))
                                    .foregroundStyle(Color.black.opacity(0.85))
                                    .frame(width: 22, height: 22)
                                    .background(Theme.accent, in: Circle())
                                Text(s).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .glassCard(22)
                }
                if let error {
                    Text(error).font(.caption).foregroundStyle(Theme.down)
                }
            }
            .padding(.horizontal, 18)
            .padding(.bottom, 40)
        }
        .background(AppBackground())
        .task {
            while !Task.isCancelled {
                await poll()
                if enroll?.on == false { return }
                try? await Task.sleep(nanoseconds: 1_500_000_000)
            }
        }
    }

    private var steps: [String] {
        if type == "phone" {
            return ["在要录的 iPhone 上打开「设置 → 蓝牙」",
                    "在「其他设备」里找到「阿波在家」，点它",
                    "弹出配对请求点「配对」",
                    "列表里没有：装免费 App「nRF Connect」，扫描后连接「阿波在家」，同样会弹配对"]
        }
        return ["在手表上打开「设置 → 蓝牙」",
                "在「健康设备」里找到「阿波在家」，点它",
                "弹出配对请求点「配对」",
                "30 秒还没出现：把手表蓝牙关了再开"]
    }

    private func start() async {
        working = true
        defer { working = false }
        do {
            _ = try await api.get("presence.enroll", ["person": person.id, "type": type, "name": name.trimmingCharacters(in: .whitespaces)],
                                  as: PresenceResp.self)
            error = nil
            started = true
        } catch { self.error = error.localizedDescription }
    }

    private func poll() async {
        do {
            let st = try await api.get("presence.state", as: PresenceState.self, timeout: 10)
            enroll = st.enroll
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func cancel() async {
        _ = try? await api.get("presence.enroll_cancel", as: PresenceResp.self)
    }
}

// MARK: - ESP32 地址 / 密码

struct PresenceConfigSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    let found: String
    let done: (String) -> Void
    @State private var auto = true
    @State private var host = ""
    @State private var pass = ""
    @State private var passSet = false
    @State private var saving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("自动查找", isOn: $auto)
                    if !auto {
                        TextField("例如 192.168.31.115", text: $host)
                            .keyboardType(.numbersAndPunctuation)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                } header: { Text("ESP32 地址") } footer: {
                    Text(auto ? "路由器从 DHCP 列表里自动找 ESP32\(found.isEmpty ? "" : "，现在找到的是 \(found)")。找不到时再关掉手动填。"
                              : "建议在路由器里给 ESP32 绑定固定 IP，以后就不会变。")
                }
                Section {
                    SecureField(passSet ? "已设置，不改就留空" : "ESP32 网页没设密码就留空", text: $pass)
                } header: { Text("ESP32 网页密码") } footer: {
                    Text("只有在 ESP32 管理网页里设了密码才需要填。")
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle("连接 ESP32")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else {
                        Button("保存") { Task { await save() } }
                            .disabled(!auto && host.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .task {
                if let c = try? await api.get("presence.config", as: PresenceConfig.self) {
                    auto = c.host.isEmpty
                    host = c.host.isEmpty ? found : c.host
                    passSet = c.passSet
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        var d: [String: Any] = ["save": true, "host": auto ? "" : host.trimmingCharacters(in: .whitespaces)]
        if !pass.isEmpty { d["pass"] = pass }
        do {
            _ = try await api.get("presence.config", d, as: PresenceConfig.self)
            done("已保存")
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}


// MARK: - 调整成员、设备的显示顺序

struct PresenceOrderSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    let done: (String) -> Void
    @State private var people: [PresenceState.Person]
    @State private var devs: [Int: [PresenceState.Device]]
    @State private var saving = false
    @State private var error: String?
    @State private var showFW = false
    private let fw: String

    init(st: PresenceState, done: @escaping (String) -> Void) {
        self.done = done
        fw = st.v
        _people = State(initialValue: st.people)
        var m: [Int: [PresenceState.Device]] = [:]
        for p in st.people { m[p.id] = st.devices(of: p) }
        _devs = State(initialValue: m)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(people) { p in
                        Label(p.name, systemImage: "person.fill")
                    }
                    .onMove { people.move(fromOffsets: $0, toOffset: $1) }
                } header: { Text("成员") } footer: { Text("按住右边的三条杠上下拖。") }

                ForEach(people) { p in
                    if let list = devs[p.id], list.count > 1 {
                        Section("\(p.name)的设备") {
                            ForEach(list) { d in
                                Label(d.name, systemImage: d.type == "watch" ? "applewatch" : (d.type == "phone" ? "iphone" : "laptopcomputer"))
                            }
                            .onMove { devs[p.id]?.move(fromOffsets: $0, toOffset: $1) }
                        }
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .environment(\.editMode, .constant(.active))
            .glassList()
            .safeAreaInset(edge: .top) {
                // 放在列表外面：列表处于拖动排序状态时，里面的行点不动
                if BundledFirmware.newer("1.4.1", than: fw) {
                    Button { showFW = true } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "arrow.up.circle.fill")
                            Text("板子上的程序是 v\(fw)，调整顺序要 v1.4.1，点这里升级（约 1 分钟）").multilineTextAlignment(.leading)
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.caption.weight(.bold))
                        }
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .padding(14)
                        .glassCard(18)
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 16)
                    .padding(.top, 6)
                }
            }
            .navigationDestination(isPresented: $showFW) { PresenceFirmwareView() }
            .navigationTitle("调整顺序")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("保存") { Task { await save() } } }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let pids = people.map(\.id)
        let dids = people.flatMap { p in (devs[p.id] ?? []).map(\.id) }
        do {
            let r = try await api.get("presence.order", ["people": pids, "devices": dids], as: PresenceResp.self)
            done(r.msg)
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
