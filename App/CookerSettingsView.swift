import SwiftUI
import WidgetKit

struct CookerPeriod: Codable, Hashable {
    var name: String
    var from: String
    var to: String
}

struct CookerSettings: Decodable {
    var params: [ScriptParam]
    var periods: [CookerPeriod]
    var ip: String?
    var msg: String?
}

/// 电饭锅设置：饭点时段 + cooker.py 里的提醒开关（改完马上生效）
struct CookerSettingsView: View {
    @EnvironmentObject var api: RouterAPI

    @State private var settings: CookerSettings?
    @State private var periods: [EditablePeriod] = []
    @State private var dirty = false
    @State private var saving = false
    @State private var editing: ScriptParam?
    @State private var message: String?
    @State private var ok = true
    @State private var widgetDiag: String? = WidgetDiag.load()
    @State private var prefs = WidgetPrefs.load()
    @State private var albumOK = AlbumShare.exists
    @State private var ipText = ""
    @State private var ipSaving = false

    struct EditablePeriod: Identifiable, Hashable {
        let id = UUID()
        var name: String
        var from: Date
        var to: Date
    }

    var body: some View {
        Form {
            Group {
                Section {
                    ForEach($periods) { $p in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                TextField("名字", text: $p.name)
                                    .font(.headline)
                                    .onChange(of: p.name) { _, _ in dirty = true }
                                Spacer()
                                Button {
                                    withAnimation { periods.removeAll { $0.id == p.id }; dirty = true }
                                } label: {
                                    Image(systemName: "minus.circle.fill").foregroundStyle(Theme.down)
                                }
                                .buttonStyle(.borderless)
                                .disabled(periods.count <= 1)
                            }
                            HStack(spacing: 8) {
                                DatePicker("", selection: $p.from, displayedComponents: .hourAndMinute)
                                    .labelsHidden()
                                    .onChange(of: p.from) { _, _ in dirty = true }
                                Text("到").foregroundStyle(.secondary)
                                DatePicker("", selection: $p.to, displayedComponents: .hourAndMinute)
                                    .labelsHidden()
                                    .onChange(of: p.to) { _, _ in dirty = true }
                                Spacer()
                            }
                            .environment(\.locale, Locale(identifier: "zh_CN"))
                        }
                        .padding(.vertical, 4)
                    }
                    if periods.count < 6 {
                        Button {
                            let last = periods.last?.to ?? hm("18:00")
                            withAnimation {
                                periods.append(EditablePeriod(name: "夜宵", from: last.addingTimeInterval(3600),
                                                              to: last.addingTimeInterval(3 * 3600)))
                                dirty = true
                            }
                        } label: {
                            Label("加一顿", systemImage: "plus.circle.fill")
                        }
                    }
                    if dirty {
                        Button {
                            Task { await savePeriods() }
                        } label: {
                            HStack {
                                Text("保存饭点时段").fontWeight(.semibold)
                                Spacer()
                                if saving { ProgressView() }
                            }
                        }
                        .disabled(saving)
                    }
                } header: {
                    Text("饭点时段")
                } footer: {
                    Text("「这顿煮了没」按这些时段判断：比如午饭 10:00–13:30，这段时间里煮过就算煮了。可以跨零点，比如早餐 20:00 到 09:00：晚上预约明早的饭，就算早餐已预约。")
                }

                Section {
                    HStack {
                        TextField("不填 = 自动找，例如 192.168.31.166", text: $ipText)
                            .keyboardType(.decimalPad)
                            .font(.system(.body, design: .monospaced))
                        if ipText != (settings?.ip ?? "") {
                            Button(ipSaving ? "保存中…" : "保存") { Task { await saveIP() } }
                                .buttonStyle(.borderless)
                                .disabled(ipSaving)
                        }
                    }
                } header: {
                    Text("电饭锅 IP")
                } footer: {
                    Text("填了以后路由器先直接连这个地址，连不上再自动在家里网络里找，所以填错或地址变了也不会连不上。IP 在米家里看：电饭锅 →「…」→ 更多设置 → 网络信息；再到路由器的 DHCP 列表里把它「设为静态」。")
                }

                if let params = settings?.params, !params.isEmpty {
                    Section {
                        ForEach(params) { p in row(p) }
                    } header: {
                        Text("提醒")
                    } footer: {
                        Text("改的是路由器上 cooker.py 的设置，马上生效，每次改之前都会备份。")
                    }
                }

                Section {
                    ForEach(remindNames, id: \.self) { name in
                        HStack {
                            Toggle(isOn: Binding(
                                get: { prefs.remind[name] != nil },
                                set: { on in
                                    prefs.remind[name] = on ? (WidgetPrefs.defaultRemind[name] ?? periodStart(name)) : nil
                                    savePrefs()
                                })) {
                                Text(name == "早餐" ? "早饭" : name)
                            }
                            if let t = prefs.remind[name] {
                                DatePicker("", selection: Binding(
                                    get: { hm(t) },
                                    set: { prefs.remind[name] = fmt($0); savePrefs() }),
                                           displayedComponents: .hourAndMinute)
                                    .labelsHidden()
                                    .fixedSize()
                            }
                        }
                    }
                } header: {
                    Text("到点还没煮就提醒")
                } footer: {
                    Text("比如午饭设 11:00：过了 11 点、还在午饭时段里、电饭锅没煮过也没预约，小组件的状态就变成红色的「午饭还没煮」，煮了就自动恢复。提醒时间要在这一顿的饭点时段里。")
                }

                Section {
                    Button {
                        Task { await enableWidget() }
                    } label: {
                        HStack {
                            Label(albumOK ? "小组件已开启" : "开启小组件（需要相册权限）",
                                  systemImage: albumOK ? "checkmark.circle.fill" : "rectangle.stack.badge.plus")
                            Spacer()
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("颜色").font(.subheadline)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 70), spacing: 10)], spacing: 10) {
                            ForEach(WidgetAccent.all) { a in
                                Button {
                                    prefs.accent = a.id
                                    savePrefs()
                                } label: {
                                    VStack(spacing: 5) {
                                        ZStack {
                                            if a.id == "auto" {
                                                Circle().fill(AngularGradient(colors: [
                                                    Color(red: 1.0, green: 0.64, blue: 0.28), Color(red: 0.33, green: 0.86, blue: 0.62),
                                                    Color(red: 0.58, green: 0.62, blue: 1.0), Color(red: 1.0, green: 0.64, blue: 0.28),
                                                ], center: .center))
                                            } else {
                                                Circle().fill(a.color.gradient)
                                            }
                                            if prefs.accent == a.id {
                                                Image(systemName: "checkmark").font(.system(size: 13, weight: .heavy)).foregroundStyle(.black.opacity(0.7))
                                            }
                                        }
                                        .frame(width: 30, height: 30)
                                        .overlay(Circle().stroke(.white.opacity(prefs.accent == a.id ? 0.9 : 0.15), lineWidth: prefs.accent == a.id ? 2 : 1))
                                        Text(a.name).font(.caption2).foregroundStyle(prefs.accent == a.id ? .primary : .secondary)
                                    }
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        Text("电饭锅图案").font(.subheadline).padding(.top, 6)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 70), spacing: 10)], spacing: 12) {
                            ForEach(CookerArtStyle.all) { st in
                                Button {
                                    prefs.art = st.id
                                    savePrefs()
                                } label: {
                                    VStack(spacing: 4) {
                                        CookerArt(style: st, mood: .cook, accent: WidgetAccent.resolve(prefs.accent, code: 2, online: true).color,
                                                  since: Date().addingTimeInterval(-1395), size: 58)
                                            .padding(6)
                                            .background(RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                .fill(Color.white.opacity(prefs.art == st.id ? 0.14 : 0.05)))
                                            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                .stroke(Theme.accent.opacity(prefs.art == st.id ? 1 : 0), lineWidth: 2))
                                        Text(st.name).font(.caption2).foregroundStyle(prefs.art == st.id ? .primary : .secondary)
                                    }
                                }
                                .buttonStyle(.plain)
                            }
                            Button {
                                prefs.art = "none"
                                savePrefs()
                            } label: {
                                VStack(spacing: 4) {
                                    Image(systemName: "nosign").font(.title2).foregroundStyle(.secondary)
                                        .frame(width: 70, height: 65)
                                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .fill(Color.white.opacity(prefs.art == "none" ? 0.14 : 0.05)))
                                        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .stroke(Theme.accent.opacity(prefs.art == "none" ? 1 : 0), lineWidth: 2))
                                    Text("不显示").font(.caption2).foregroundStyle(prefs.art == "none" ? .primary : .secondary)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                        Text("背景").font(.subheadline).padding(.top, 6)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 70), spacing: 10)], spacing: 10) {
                            ForEach(WidgetBG.all) { bg in
                                Button {
                                    prefs.style = bg.id
                                    savePrefs()
                                } label: {
                                    VStack(spacing: 5) {
                                        bgSwatch(bg)
                                            .frame(width: 44, height: 30)
                                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                                                .stroke(.white.opacity(prefs.style == bg.id ? 0.9 : 0.15), lineWidth: prefs.style == bg.id ? 2 : 1))
                                        Text(bg.name).font(.caption2).foregroundStyle(prefs.style == bg.id ? .primary : .secondary)
                                    }
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    Picker("煮饭、预约时多久刷新", selection: Binding(get: { prefs.busyMin }, set: { prefs.busyMin = $0; savePrefs() })) {
                        ForEach(WidgetPrefs.options, id: \.self) { m in Text(m == 60 ? "1 小时" : "\(m) 分钟").tag(m) }
                    }
                    Picker("其它时候多久刷新", selection: Binding(get: { prefs.idleMin }, set: { prefs.idleMin = $0; savePrefs() })) {
                        ForEach(WidgetPrefs.options, id: \.self) { m in Text(m == 60 ? "1 小时" : "\(m) 分钟").tag(m) }
                    }
                    Text(widgetDiag ?? "小组件还没刷新过")
                        .font(.caption.monospaced())
                        .foregroundStyle(.secondary)
                    Button {
                        WidgetCenter.shared.reloadAllTimelines()
                        Task {
                            try? await Task.sleep(nanoseconds: 12_000_000_000)
                            widgetDiag = WidgetDiag.load()
                        }
                    } label: {
                        Label("让小组件马上刷新", systemImage: "arrow.clockwise")
                    }
                } header: {
                    Text("小组件")
                } footer: {
                    Text("桌面添加小组件时搜「路由管家」，有「电饭锅」「电饭锅 · 圆环」「今天的饭」三种，还有锁屏的。背景选「跟随系统」就跟 iOS 自带小组件一样，浅色模式白底、深色模式深灰底。小组件读不到 App 里的设置时，点「开启小组件」：会建一个名字是乱码的空相簿用来传设置（加密过，别删）。点小组件随时手动刷新。iOS 会限制每天自动刷新的次数，实际可能比设的晚一点。上面灰色那行是小组件最近一次取数据的结果，小组件不对劲时截图发给 Claude。")
                }

                if let message {
                    Section {
                        Text(message).font(.callout).foregroundStyle(ok ? Theme.up : Theme.down)
                    }
                }
            }
            .listRowBackground(GlassRow())
        }
        .glassList()
        .navigationTitle("电饭锅设置")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .sheet(item: $editing) { p in
            ParamEditSheet(param: p) { value in await saveParam(p, value) }
        }
    }

    @ViewBuilder private func row(_ p: ScriptParam) -> some View {
        if p.type == "bool" {
            Toggle(isOn: Binding(
                get: { p.on == true },
                set: { v in
                    if let i = settings?.params.firstIndex(where: { $0.name == p.name }) { settings?.params[i].on = v }
                    Task { await saveParam(p, v) }
                }
            )) {
                Text(p.label).fixedSize(horizontal: false, vertical: true)
            }
        } else {
            Button {
                editing = p
            } label: {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(p.label).foregroundStyle(.primary).fixedSize(horizontal: false, vertical: true)
                        Text(p.display).font(.subheadline).foregroundStyle(Theme.accent)
                    }
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                }
            }
        }
    }

    // MARK: - 请求

    private func saveIP() async {
        ipSaving = true
        defer { ipSaving = false }
        do {
            let s = try await api.get("cooker.ip_save", ["ip": ipText.trimmingCharacters(in: .whitespaces)], as: CookerSettings.self, timeout: 20)
            let keep = periods, wasDirty = dirty
            apply(s)
            if wasDirty { periods = keep; dirty = true }
            ok = true
            message = s.msg ?? "已保存"
        } catch {
            ok = false
            message = error.localizedDescription
        }
    }

    private func apply(_ s: CookerSettings) {
        settings = s
        ipText = s.ip ?? ""
        periods = s.periods.map { EditablePeriod(name: $0.name, from: hm($0.from), to: hm($0.to)) }
        dirty = false
    }

    private func load() async {
        do {
            apply(try await api.get("cooker.settings", as: CookerSettings.self))
        } catch {
            ok = false
            message = error.localizedDescription
        }
    }

    @discardableResult
    private func saveParam(_ p: ScriptParam, _ value: Any) async -> String? {
        do {
            let s = try await api.get("cooker.param_save", ["var": p.name, "value": value], as: CookerSettings.self)
            let keep = periods, wasDirty = dirty
            apply(s)
            if wasDirty { periods = keep; dirty = true }      // 时段改了还没保存，别冲掉
            ok = true
            message = "已保存，马上生效"
            return nil
        } catch {
            ok = false
            message = error.localizedDescription
            await load()
            return error.localizedDescription
        }
    }

    private func savePeriods() async {
        saving = true
        defer { saving = false }
        let list: [[String: Any]] = periods.map { ["name": $0.name, "from": fmt($0.from), "to": fmt($0.to)] }
        do {
            apply(try await api.get("cooker.periods_save", ["periods": list], as: CookerSettings.self))
            ok = true
            message = "饭点时段已保存，马上生效"
        } catch {
            ok = false
            message = error.localizedDescription
        }
    }

    @ViewBuilder private func bgSwatch(_ bg: WidgetBG) -> some View {
        let accent = WidgetAccent.resolve(prefs.accent, code: 5, online: true).color
        switch bg.kind {
        case .system:
            HStack(spacing: 0) { Color.white; Color(white: 0.11) }
        case .flat:
            LinearGradient(colors: [WidgetBG.hex(bg.top), WidgetBG.hex(bg.bottom)], startPoint: .topLeading, endPoint: .bottomTrailing)
        case .glow:
            ZStack {
                Color(white: 0.06)
                RadialGradient(colors: [accent.opacity(0.6), .clear], center: .topLeading, startRadius: 0, endRadius: 40)
            }
        case .vivid:
            LinearGradient(colors: [accent, accent.opacity(0.45)], startPoint: .topLeading, endPoint: .bottomTrailing)
        }
    }

    private func savePrefs() {
        prefs.save()
        let conn = api.settings, p = prefs
        Task {
            try? await AlbumShare.write(conn: conn, prefs: p, ask: false)
            WidgetCenter.shared.reloadAllTimelines()
        }
    }

    private func enableWidget() async {
        do {
            try await AlbumShare.write(conn: api.settings, prefs: prefs, ask: true)
            albumOK = AlbumShare.exists
            WidgetCenter.shared.reloadAllTimelines()
            ok = true
            message = "小组件已经能读到设置了，过几秒就会显示电饭锅状态"
        } catch {
            ok = false
            message = error.localizedDescription
        }
    }

    /// 有哪几顿可以设提醒：按路由器上的饭点时段，还没读到就用默认的三顿
    private var remindNames: [String] {
        let names = periods.map(\.name).filter { !$0.isEmpty }
        return names.isEmpty ? ["早餐", "午饭", "晚饭"] : names
    }

    private func periodStart(_ name: String) -> String {
        periods.first { $0.name == name }.map { fmt($0.from) } ?? "11:00"
    }

    private func hm(_ s: String) -> Date {
        let parts = s.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 0, minute: parts.count > 1 ? parts[1] : 0,
                                     second: 0, of: Date()) ?? Date()
    }

    private func fmt(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }
}
