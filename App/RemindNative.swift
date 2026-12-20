import SwiftUI

// MARK: - 「提醒」页的 App 原生界面
// 数据还是路由器上的定时提醒程序（worker 7.5 的 view 接口算好每条的下次时间和说明文字），
// 界面用 App 自己的深色玻璃卡片画，不再是网页。管理页（用户、推送对象、设置）还在右上角 ⚙︎ 里。

// MARK: 和路由器上的提醒程序说话（在家走内网，在外走 MQTT）

enum TxNet {
    struct Fail: LocalizedError {
        let msg: String
        var errorDescription: String? { msg }
    }

    @MainActor
    static func call(_ api: RouterAPI, _ path: String, _ body: [String: Any]? = [:]) async throws -> [String: Any] {
        var d: [String: Any] = ["method": body == nil ? "GET" : "POST", "path": path,
                                "headers": ["content-type": "application/json"],
                                "host": api.settings.lanHost.trimmingCharacters(in: .whitespaces)]
        if let body, let b = try? JSONSerialization.data(withJSONObject: body), let s = String(data: b, encoding: .utf8) {
            d["body"] = s
        }
        let raw = try await api.call("tixing.http", d, timeout: 60)
        guard let o = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
              let b64 = o["d"] as? String, let z = Data(base64Encoded: b64) else {
            throw Fail(msg: "路由器回的内容看不懂")
        }
        let data = z.isEmpty ? Data() : ((try? (z as NSData).decompressed(using: .zlib)) as Data?) ?? Data()
        let status = (o["s"] as? Int) ?? 200
        let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        if let e = j["error"] as? String, !e.isEmpty { throw Fail(msg: e) }
        if status != 200 { throw Fail(msg: "路由器上的提醒程序出错了（\(status)）") }
        return j
    }
}

// MARK: 数据

struct TxItem: Identifiable, Equatable {
    var id: String
    var bday: Bool
    var off: Bool
    var past: Bool
    var emoji: String
    var color: String
    var title: String
    var when: String
    var big: String
    var small: String
    var soon: Bool
    var order: Double

    init(_ d: [String: Any]) {
        id = d["id"] as? String ?? ""
        bday = d["bday"] as? Bool ?? false
        off = d["off"] as? Bool ?? false
        past = d["past"] as? Bool ?? false
        emoji = d["emoji"] as? String ?? "🔔"
        color = d["color"] as? String ?? "blue"
        title = d["title"] as? String ?? ""
        when = d["when"] as? String ?? ""
        big = d["big"] as? String ?? ""
        small = d["small"] as? String ?? ""
        soon = d["soon"] as? Bool ?? false
        order = (d["order"] as? NSNumber)?.doubleValue ?? 9e15
    }

    var tint: Color { TxLook.color(color) }
}

struct TxChannel: Identifiable, Equatable {
    let id: String
    let name: String
}

enum TxLook {
    static func color(_ k: String) -> Color {
        switch k {
        case "blue": return Color(red: 0.45, green: 0.62, blue: 1.0)
        case "orange": return Color(red: 1.0, green: 0.62, blue: 0.35)
        case "yellow": return Color(red: 1.0, green: 0.82, blue: 0.35)
        case "pink": return Color(red: 1.0, green: 0.50, blue: 0.72)
        case "green": return Color(red: 0.35, green: 0.85, blue: 0.55)
        case "purple": return Color(red: 0.70, green: 0.56, blue: 1.0)
        default: return Theme.accent
        }
    }
    static let lunarMonths = ["正", "二", "三", "四", "五", "六", "七", "八", "九", "十", "冬", "腊"]
    static let lunarDays = ["初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
                            "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
                            "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十"]
}

@MainActor
final class TxStore: ObservableObject {
    @Published var code: String?
    @Published var noHome = false
    @Published var loaded = false
    @Published var loading = false
    @Published var error: String?
    @Published var name = ""
    @Published var today = ""
    @Published var next = ""
    @Published var nextId = ""
    @Published var items: [TxItem] = []
    @Published var rems: [String: [String: Any]] = [:]
    @Published var channels: [TxChannel] = []
    @Published var air = false
    @Published var plan = false
    @Published var lastTo: [String] = []
    @Published var airNow: [String: Any]?
    @Published var airErr: String?
    @Published var airBusy = false
    @Published var airAt: Date?
    /// 刚加的那条：列表滚到它、框起来
    @Published var highlight: String?

    var base: String { "/api/u/" + (code ?? "") }

    func findHome(_ api: RouterAPI) async {
        do {
            let o = try await TxNet.call(api, "/api/admin/state", [:])
            let users = o["users"] as? [[String: Any]] ?? []
            if let me = users.first(where: { ($0["sync"] as? Bool) == true }), let c = me["code"] as? String, !c.isEmpty {
                code = c
                noHome = false
            } else {
                code = nil
                noHome = true
            }
        } catch {
            self.error = error.localizedDescription
        }
    }

    func load(_ api: RouterAPI) async {
        loading = true
        defer { loading = false }
        if code == nil { await findHome(api) }
        guard code != nil else { loaded = true; return }
        do {
            let o = try await TxNet.call(api, base + "/view", [:])
            apply(o)
            error = nil
            loaded = true
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func apply(_ o: [String: Any]) {
        name = o["name"] as? String ?? ""
        today = o["today"] as? String ?? ""
        next = o["next"] as? String ?? ""
        nextId = o["nextId"] as? String ?? ""
        air = o["air"] as? Bool ?? false
        plan = o["plan"] as? Bool ?? false
        lastTo = o["lastTo"] as? [String] ?? []
        channels = (o["channels"] as? [[String: Any]] ?? []).compactMap { c in
            guard let id = c["id"] as? String else { return nil }
            return TxChannel(id: id, name: c["name"] as? String ?? id)
        }
        var m: [String: [String: Any]] = [:]
        for r in o["reminders"] as? [[String: Any]] ?? [] { if let id = r["id"] as? String { m[id] = r } }
        rems = m
        items = (o["items"] as? [[String: Any]] ?? []).map(TxItem.init)
    }

    /// 改了以后重新取一遍（下次时间、说明文字都由路由器算）
    func act(_ api: RouterAPI, _ name: String, _ body: [String: Any]) async throws {
        _ = try await TxNet.call(api, base + "/" + name, body)
        await load(api)
    }

    func toggle(_ api: RouterAPI, _ id: String, _ on: Bool) async throws {
        if let i = items.firstIndex(where: { $0.id == id }) { items[i].off = !on }
        try await act(api, "toggle", ["id": id, "on": on])
    }

    func delete(_ api: RouterAPI, _ id: String) async throws {
        withAnimation { items.removeAll { $0.id == id } }
        try await act(api, "del", ["id": id])
    }

    /// 保存一条（新加或修改），回新加那条的 id
    @discardableResult
    func save(_ api: RouterAPI, _ r: [String: Any]) async throws -> String? {
        let before = Set(rems.keys)
        _ = try await TxNet.call(api, base + "/save", ["r": r])
        if let to = r["to"] as? [String] { lastTo = to }
        await load(api)
        let added = rems.keys.first { !before.contains($0) }
        return added ?? (r["id"] as? String)
    }

    func defaultTo() -> [String] {
        let ok = lastTo.filter { id in channels.contains { $0.id == id } }
        if !ok.isEmpty { return ok }
        return channels.first.map { [$0.id] } ?? []
    }

    func loadAir(_ api: RouterAPI, force: Bool) async {
        guard air, !airBusy else { return }
        airBusy = true
        defer { airBusy = false }
        do {
            let o = try await TxNet.call(api, base + "/air", ["force": force])
            airNow = o["now"] as? [String: Any]
            airErr = nil
            airAt = Date()
        } catch {
            airErr = error.localizedDescription
        }
    }
}

// MARK: - 主界面

struct RemindNativeView: View {
    @EnvironmentObject var api: RouterAPI
    @ObservedObject var store: TxStore
    let openAdmin: () -> Void

    @State private var tab = 0
    @State private var say = ""
    @State private var busy = false
    @State private var editing: TxEditTarget?
    @State private var deleting: TxItem?
    @State private var toast: String?
    @StateObject private var rec = TxSpeech()
    @FocusState private var sayFocus: Bool

    private var shown: [TxItem] {
        store.items.filter { $0.bday == (tab == 1) }
            .sorted { a, b in a.off != b.off ? !a.off : a.order < b.order }
    }
    private var nRem: Int { store.items.filter { !$0.bday }.count }
    private var nBday: Int { store.items.filter { $0.bday }.count }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 14) {
                    content
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 120)
            }
            .refreshable {
                await store.load(api)
                await store.loadAir(api, force: true)
            }
            .onChange(of: store.highlight) { _, id in
                guard let id else { return }
                withAnimation { proxy.scrollTo(id, anchor: .center) }
                Task {
                    try? await Task.sleep(nanoseconds: 3_500_000_000)
                    withAnimation { if store.highlight == id { store.highlight = nil } }
                }
            }
        }
        .task(id: api.connectGeneration) {
            if !store.loaded { await store.load(api) }
            await store.loadAir(api, force: false)
        }
        .sheet(item: $editing) { t in
            TxEditor(store: store, target: t) { id in
                if let id {
                    tab = (store.rems[id]?["kind"] as? String) == "bday" ? 1 : 0
                    store.highlight = id
                }
            }
            .environmentObject(api)
        }
        .confirmationDialog("删除「\(deleting?.title ?? "")」？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            Button("删除", role: .destructive) {
                if let d = deleting { Task { do { try await store.delete(api, d.id) } catch { toast = error.localizedDescription; await store.load(api) } } }
                deleting = nil
            }
        } message: { Text("删了找不回来") }
        .toast($toast)
    }

    @ViewBuilder private var content: some View {
        if store.noHome {
            CardSection(title: nil, footer: "在管理页里，给你自己那位用户勾上「这是我自己的页面」，这里就会显示你的提醒。") {
                VStack(alignment: .leading, spacing: 10) {
                    Text("还没标记哪个是你自己的提醒").font(.headline)
                    Button("打开管理页") { openAdmin() }.font(.body.weight(.semibold))
                }
                .padding(.vertical, 12)
            }
        } else if !store.loaded {
            if let e = store.error {
                CardSection(title: "读不到提醒", footer: nil) {
                    Text(e).font(.footnote).foregroundStyle(.secondary).padding(.vertical, 10)
                    Button("再试一次") { Task { await store.load(api) } }.padding(.bottom, 10)
                }
            } else {
                ProgressView().padding(.top, 60)
            }
        } else {
            if !store.today.isEmpty {
                Text(store.today)
                    .font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 6)
            }
            if let e = store.error {
                Text(e).font(.footnote).foregroundStyle(Theme.down)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6)
            }
            if store.air { airCard }
            addCard
            if !store.next.isEmpty { nextCard }
            Picker("", selection: $tab) {
                Text("⏰ 提醒 \(nRem)").tag(0)
                Text("🎂 生日 \(nBday)").tag(1)
            }
            .pickerStyle(.segmented)
            if shown.isEmpty {
                VStack(spacing: 8) {
                    Text(tab == 1 ? "🎂" : "🔔").font(.system(size: 40))
                    Text(tab == 1 ? "还没有生日。加上后，到日子前几天会每天提醒" : "还没有提醒。上面说一句或者点「＋」加一条")
                        .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 30)
                .glassCard(22)
            } else {
                ForEach(shown) { it in
                    SwipeDeleteRow(onDelete: { deleting = it }) {
                        row(it)
                    }
                    .id(it.id)
                }
                Text("向左滑可以删除，点开可以修改，下拉刷新")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    // MARK: 家里空气

    private static let airKeys: [(String, String, String)] = [("co2", "CO₂", ""), ("pm25", "PM2.5", ""), ("temp", "温度", "°"), ("hum", "湿度", "%"), ("tvoc", "TVOC", "")]

    private func airLevel(_ k: String, _ v: Double?) -> (String, Color) {
        guard let v else { return ("--", .secondary) }
        let g = Theme.up, y = Color(red: 1.0, green: 0.8, blue: 0.3), o = Color(red: 1.0, green: 0.55, blue: 0.3), r = Theme.down, b = Color(red: 0.45, green: 0.65, blue: 1.0)
        switch k {
        case "co2": return v <= 800 ? ("清新", g) : v <= 1000 ? ("正常", g) : v <= 1500 ? ("该通风了", o) : ("很闷", r)
        case "pm25": return v <= 35 ? ("优", g) : v <= 75 ? ("良", y) : v <= 115 ? ("轻度污染", o) : ("污染", r)
        case "tvoc": return v <= 300 ? ("优", g) : v <= 600 ? ("良", y) : v <= 1000 ? ("偏高", o) : ("超标", r)
        case "hum": return v < 35 ? ("偏干", o) : v <= 70 ? ("舒适", g) : ("潮湿", b)
        case "temp": return v < 16 ? ("偏冷", b) : v <= 28 ? ("舒适", g) : ("偏热", o)
        default: return ("", .secondary)
        }
    }

    private var airCard: some View {
        Button { Task { await store.loadAir(api, force: true) } } label: {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Label("家里空气", systemImage: "house.fill").font(.subheadline.weight(.semibold))
                    Spacer()
                    Text(airStatus).font(.caption).foregroundStyle(.secondary)
                }
                if let e = store.airErr, store.airNow == nil {
                    Text(e).font(.footnote).foregroundStyle(.secondary)
                } else if let n = store.airNow, (n["online"] as? Bool) == false {
                    Text("传感器连不上，看看大金有没有通电").font(.footnote).foregroundStyle(.secondary)
                } else {
                    HStack(spacing: 4) {
                        ForEach(Self.airKeys, id: \.0) { k in
                            let v = (store.airNow?[k.0] as? NSNumber)?.doubleValue
                            let lv = airLevel(k.0, v)
                            VStack(spacing: 3) {
                                Text(airText(k.0, v, k.2))
                                    .font(.system(size: 19, weight: .bold, design: .rounded))
                                    .foregroundStyle(lv.1)
                                    .lineLimit(1).minimumScaleFactor(0.6)
                                Text(k.1).font(.caption2).foregroundStyle(.secondary)
                                Text(lv.0).font(.caption2.weight(.semibold)).foregroundStyle(lv.1).lineLimit(1).minimumScaleFactor(0.7)
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassCard(22)
        }
        .buttonStyle(.plain)
    }

    private func airText(_ k: String, _ v: Double?, _ unit: String) -> String {
        guard let v else { return "--" }
        let n: String
        if k == "temp" || k == "hum" { n = String(format: "%g", (v * 10).rounded() / 10) } else { n = String(Int(v.rounded())) }
        return n + unit
    }

    private var airStatus: String {
        if store.airBusy { return "正在取…" }
        if store.airErr != nil { return "取不到 · 点一下重试" }
        guard let at = store.airAt else { return "点一下取数据" }
        let s = Int(Date().timeIntervalSince(at))
        return (s < 60 ? "\(s) 秒前" : "\(s / 60) 分钟前") + " · 点一下刷新"
    }

    // MARK: 说一句加提醒

    private var addCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 10) {
                Button {
                    if rec.on { rec.stop() } else {
                        sayFocus = false
                        rec.start { text, final in
                            say = text
                            if final, !text.trimmingCharacters(in: .whitespaces).isEmpty { Task { await addBySay() } }
                        } failed: { msg in toast = msg }
                    }
                } label: {
                    Image(systemName: rec.on ? "stop.fill" : "mic.fill")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(rec.on ? Color.white : Color.primary)
                        .frame(width: 42, height: 42)
                        .background(rec.on ? Theme.down : Color.white.opacity(0.10), in: Circle())
                }
                .buttonStyle(.plain)
                TextField(rec.on ? "正在听…说完点 ■" : (tab == 1 ? "说一句，加个生日" : "说一句，或打字加提醒"), text: $say, axis: .vertical)
                    .lineLimit(1...4)
                    .focused($sayFocus)
                    .submitLabel(.done)
                    .padding(.vertical, 10).padding(.horizontal, 12)
                    .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            HStack(spacing: 10) {
                Button {
                    sayFocus = false
                    if rec.on { rec.stop(); return }
                    if say.trimmingCharacters(in: .whitespaces).isEmpty {
                        editing = TxEditTarget(raw: nil, bday: tab == 1)
                    } else {
                        Task { await addBySay() }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if busy { ProgressView().tint(.black) }
                        Text(busy ? "理解中…" : say.trimmingCharacters(in: .whitespaces).isEmpty ? (tab == 1 ? "＋ 生日" : "＋ 提醒") : "✨ 加好")
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 11)
                    .foregroundStyle(Color.black.opacity(0.85))
                    .background(Theme.accent.gradient, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(busy)
                if !say.isEmpty && !busy {
                    Button("清空") { say = "" }.font(.subheadline)
                }
            }
        }
        .padding(14)
        .glassCard(22)
    }

    private func addBySay() async {
        let v = say.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !v.isEmpty, !busy else { return }
        busy = true
        defer { busy = false }
        var draft: [String: Any]?
        do {
            let j = try await TxNet.call(api, store.base + "/ai", ["say": v])
            guard var d = j["draft"] as? [String: Any] else { throw TxNet.Fail(msg: "AI 没听懂，换个说法试试") }
            if ((d["to"] as? [String]) ?? []).isEmpty { d["to"] = store.defaultTo() }
            if (d["kind"] as? String) == "bday" {
                d["mode"] = "yearly"
                d["name"] = ((d["who"] as? String) ?? "") + "生日"
                if ((d["text"] as? String) ?? "").isEmpty { d["text"] = "{倒数}是{谁}{几岁}生日啵 🎂" }
            }
            draft = d
            if (d["mode"] as? String) == "plan" {
                say = ""
                editing = TxEditTarget(raw: d, bday: false, isDraft: true)
                toast = "✨ 规律写好了，看一下没问题就点保存"
                return
            }
            let id = try await store.save(api, d)
            say = ""
            let isB = (d["kind"] as? String) == "bday"
            tab = isB ? 1 : 0
            if let id { store.highlight = id }
            let by = ((j["model"] as? String) ?? "").contains("快速") ? "程序直接认的" : "AI 认的"
            let t = id.flatMap { i in store.items.first { $0.id == i } }
            toast = "✅ 加好了：\(t?.title ?? "")\(t.map { " · " + $0.when } ?? "")（\(by)，不对点它修改）"
        } catch {
            if let d = draft {
                editing = TxEditTarget(raw: d, bday: (d["kind"] as? String) == "bday", isDraft: true)
                toast = "AI 填的不完整：\(error.localizedDescription)，补一下再保存"
            } else {
                toast = error.localizedDescription
            }
        }
    }

    // MARK: 下一条

    private var nextCard: some View {
        HStack(spacing: 12) {
            Image(systemName: "bell.badge.fill").font(.title3).foregroundStyle(Theme.accent)
            VStack(alignment: .leading, spacing: 3) {
                Text("下一条").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Text(store.next).font(.subheadline.weight(.semibold)).lineLimit(2)
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(22)
        .onTapGesture {
            guard !store.nextId.isEmpty else { return }
            tab = (store.rems[store.nextId]?["kind"] as? String) == "bday" ? 1 : 0
            store.highlight = store.nextId
        }
    }

    // MARK: 一条提醒

    private func row(_ it: TxItem) -> some View {
        let on = !it.off
        return HStack(spacing: 12) {
            Text(it.emoji)
                .font(.system(size: 22))
                .frame(width: 44, height: 44)
                .background(LinearGradient(colors: [it.tint.opacity(0.55), it.tint.opacity(0.22)], startPoint: .topLeading, endPoint: .bottomTrailing), in: Circle())
            VStack(alignment: .leading, spacing: 3) {
                Text(it.title).font(.body.weight(.semibold)).lineLimit(1)
                Text(it.when).font(.caption).foregroundStyle(it.off || it.past ? Color.secondary : it.tint).lineLimit(2)
            }
            Spacer(minLength: 4)
            VStack(alignment: .trailing, spacing: 2) {
                Text(it.big)
                    .font(it.bday ? .subheadline.weight(.bold) : .system(size: 22, weight: .bold, design: .rounded))
                    .foregroundStyle(it.bday && it.soon ? Theme.accent : Color.primary)
                    .lineLimit(1)
                if !it.small.isEmpty { Text(it.small).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
            }
            Toggle("", isOn: Binding(get: { on }, set: { v in
                Task { do { try await store.toggle(api, it.id, v) } catch { toast = error.localizedDescription; await store.load(api) } }
            }))
            .labelsHidden()
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .opacity(it.off || it.past ? 0.55 : 1)
        .glassCard(22)
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
            .stroke(Theme.accent, lineWidth: store.highlight == it.id ? 2.5 : 0))
        .contentShape(Rectangle())
        .onTapGesture {
            guard let raw = store.rems[it.id] else { return }
            editing = TxEditTarget(raw: raw, bday: it.bday)
        }
        .contextMenu {
            Button { if let raw = store.rems[it.id] { editing = TxEditTarget(raw: raw, bday: it.bday) } } label: { Label("修改", systemImage: "pencil") }
            Button(role: .destructive) { deleting = it } label: { Label("删除", systemImage: "trash") }
        }
    }
}

// MARK: - 编辑一条提醒 / 生日（原生表单）

struct TxEditTarget: Identifiable {
    let id = UUID()
    var raw: [String: Any]?
    var bday: Bool
    var isDraft = false
}

struct TxEditor: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var store: TxStore
    let target: TxEditTarget
    let onSaved: (String?) -> Void

    @State private var name = ""
    @State private var text = ""
    @State private var who = ""
    @State private var times: [Date] = []
    @State private var mode = "daily"
    @State private var days: [Int] = []
    @State private var mdays: Set<Int> = []
    @State private var dateSel: Set<DateComponents> = []
    @State private var lunarDates = false
    @State private var every = 2
    @State private var from = Date()
    @State private var ycal = "solar"
    @State private var ym = 1
    @State private var yd = 1
    @State private var pre = 0
    @State private var byear = ""
    @State private var to: Set<String> = []
    @State private var on = true
    @State private var saving = false
    @State private var error: String?
    @State private var inited = false

    private var isNew: Bool { (target.raw?["id"] as? String).map { store.rems[$0] == nil } ?? true }
    private var isBday: Bool { target.bday }

    private static let modes: [(String, String)] = [("daily", "每天"), ("workday", "工作日"), ("weekly", "每周几"), ("every", "每隔几天"),
                                                   ("monthly", "每月几号"), ("yearly", "每年"), ("dates", "指定日期")]

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    if isBday { bdaySections } else { remSections }
                    Section {
                        if store.channels.isEmpty {
                            Text("还没有推送对象，到管理页里加").foregroundStyle(.secondary)
                        }
                        ForEach(store.channels) { c in
                            Toggle(c.name, isOn: Binding(get: { to.contains(c.id) }, set: { v in if v { to.insert(c.id) } else { to.remove(c.id) } }))
                        }
                    } header: { Text("推给谁") }
                    Section {
                        Toggle("开着", isOn: $on)
                    } footer: {
                        Text("关掉就先不提醒，数据留着。")
                    }
                    if let error {
                        Section { Text(error).foregroundStyle(Theme.down) }
                    }
                }
                .listRowBackground(GlassRow())
            }
            .glassList()
            .navigationTitle(isBday ? (isNew ? "加生日" : "改生日") : (isNew ? "加提醒" : "改提醒"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("保存") { Task { await save() } } }
                }
            }
            .onAppear { if !inited { fill(); inited = true } }
        }
        .preferredColorScheme(.dark)
    }

    // MARK: 生日

    @ViewBuilder private var bdaySections: some View {
        Section {
            TextField("谁的生日，比如：妈妈", text: $who)
            Picker("日历", selection: $ycal) {
                Text("农历").tag("lunar")
                Text("公历").tag("solar")
            }
            .pickerStyle(.segmented)
            monthDayPickers
            TextField("哪年出生（可不填，填了会说几岁）", text: $byear).keyboardType(.numberPad)
        } header: { Text("生日") }
        Section {
            Stepper(pre == 0 ? "当天才提醒" : "提前 \(pre) 天开始，每天提醒", value: $pre, in: 0...30)
            timeRows
        } header: { Text("什么时候提醒") } footer: {
            Text("提前几天开始，每天到点推一条，一直到生日当天。")
        }
        Section {
            TextField("推送的内容", text: $text, axis: .vertical).lineLimit(2...6)
        } header: { Text("内容") } footer: {
            Text("{倒数} 会换成「还有 3 天」「今天」，{谁} 换成名字，{几岁} 换成岁数。")
        }
    }

    @ViewBuilder private var monthDayPickers: some View {
        Picker("月", selection: $ym) {
            ForEach(1...12, id: \.self) { m in Text(ycal == "lunar" ? "\(TxLook.lunarMonths[m - 1])月" : "\(m)月").tag(m) }
        }
        Picker("日", selection: $yd) {
            ForEach(1...(ycal == "lunar" ? 30 : 31), id: \.self) { d in Text(ycal == "lunar" ? TxLook.lunarDays[d - 1] : "\(d)日").tag(d) }
        }
    }

    // MARK: 普通提醒

    @ViewBuilder private var remSections: some View {
        Section {
            TextField("名字，比如：吃药", text: $name)
            TextField("推送的内容（可不填，不填就推名字）", text: $text, axis: .vertical).lineLimit(2...6)
        } header: { Text("提醒什么") }
        Section {
            timeRows
            if mode == "plan" {
                Text("✨ AI 规律提醒：按写好的规律每天提醒不同的内容，规律在管理页里能改。").font(.footnote).foregroundStyle(.secondary)
            } else {
                Picker("重复", selection: $mode) {
                    ForEach(Self.modes, id: \.0) { m in Text(m.1).tag(m.0) }
                }
                modeDetail
                if ["monthly", "yearly", "dates"].contains(mode) {
                    Stepper(pre == 0 ? "当天提醒" : "提前 \(pre) 天开始，每天提醒", value: $pre, in: 0...30)
                }
            }
        } header: { Text("什么时候") } footer: {
            if times.count > 1 { Text("每个时间点都会推一次。") }
        }
    }

    @ViewBuilder private var modeDetail: some View {
        switch mode {
        case "weekly":
            WeekdayChips(days: $days)
        case "every":
            Stepper(every == 2 ? "隔一天一次" : "每 \(every) 天一次", value: $every, in: 2...365)
            DatePicker("从哪天开始", selection: $from, displayedComponents: .date)
                .environment(\.locale, Locale(identifier: "zh_CN"))
        case "monthly":
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 7), spacing: 6) {
                ForEach(1...31, id: \.self) { d in
                    let sel = mdays.contains(d)
                    Button {
                        if sel { mdays.remove(d) } else { mdays.insert(d) }
                    } label: {
                        Text("\(d)").font(.subheadline.weight(.medium))
                            .frame(maxWidth: .infinity, minHeight: 34)
                            .background(sel ? Theme.accent : Color.secondary.opacity(0.15), in: RoundedRectangle(cornerRadius: 8))
                            .foregroundStyle(sel ? Color.black.opacity(0.85) : Color.primary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 4)
        case "yearly":
            Picker("日历", selection: $ycal) {
                Text("公历").tag("solar")
                Text("农历").tag("lunar")
            }
            .pickerStyle(.segmented)
            monthDayPickers
        case "dates":
            if lunarDates {
                Text("这条是按农历日期提醒的（\(store.items.first { $0.id == (target.raw?["id"] as? String) }?.when ?? "")），日期要在管理页里改。")
                    .font(.footnote).foregroundStyle(.secondary)
            } else {
                MultiDatePicker("选日期", selection: $dateSel, in: Calendar.current.startOfDay(for: Date())...)
                    .environment(\.locale, Locale(identifier: "zh_CN"))
                if !dateSel.isEmpty {
                    Text("已选 \(dateSel.count) 天").font(.caption).foregroundStyle(.secondary)
                }
            }
        default:
            EmptyView()
        }
    }

    @ViewBuilder private var timeRows: some View {
        ForEach(times.indices, id: \.self) { i in
            HStack {
                DatePicker(times.count > 1 ? "时间 \(i + 1)" : "时间",
                           selection: Binding(get: { i < times.count ? times[i] : Date() }, set: { if i < times.count { times[i] = $0 } }),
                           displayedComponents: .hourAndMinute)
                    .environment(\.locale, Locale(identifier: "zh_CN"))
                if times.count > 1 {
                    Button { withAnimation { if i < times.count { times.remove(at: i) } } } label: {
                        Image(systemName: "minus.circle.fill").foregroundStyle(Theme.down)
                    }
                    .buttonStyle(.borderless)
                }
            }
        }
        if times.count < 8 {
            Button {
                let last = times.last ?? Date()
                withAnimation { times.append(Calendar.current.date(byAdding: .hour, value: 1, to: last) ?? last) }
            } label: { Label("再加一个时间", systemImage: "plus.circle.fill") }
        }
    }

    // MARK: 读写

    private static func hm(_ s: String) -> Date {
        let p = s.split(separator: ":").compactMap { Int($0) }
        var c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        c.hour = p.first ?? 8
        c.minute = p.count > 1 ? p[1] : 0
        return Calendar.current.date(from: c) ?? Date()
    }

    private static func hmText(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    private static func ymd(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 2026, c.month ?? 1, c.day ?? 1)
    }

    private static func ints(_ v: Any?) -> [Int] {
        (v as? [Any] ?? []).compactMap { ($0 as? NSNumber)?.intValue ?? Int("\($0)") }
    }

    private func fill() {
        let r = target.raw ?? [:]
        name = r["name"] as? String ?? ""
        text = r["text"] as? String ?? ""
        who = r["who"] as? String ?? ""
        let ts = (r["times"] as? [String]) ?? []
        times = (ts.isEmpty ? [isBday ? "09:00" : "08:00"] : ts).map(Self.hm)
        mode = r["mode"] as? String ?? "daily"
        days = Self.ints(r["days"])
        mdays = Set(Self.ints(r["mdays"]))
        lunarDates = (r["dcal"] as? String) == "lunar"
        let cal = Calendar.current
        dateSel = Set(((r["dates"] as? [String]) ?? []).compactMap { s -> DateComponents? in
            let p = s.split(separator: "-").compactMap { Int($0) }
            guard p.count == 3, let d = cal.date(from: DateComponents(year: p[0], month: p[1], day: p[2])) else { return nil }
            return cal.dateComponents([.calendar, .era, .year, .month, .day], from: d)
        })
        every = max(2, (r["every"] as? NSNumber)?.intValue ?? 2)
        if let f = r["from"] as? String {
            let p = f.split(separator: "-").compactMap { Int($0) }
            if p.count == 3, let d = cal.date(from: DateComponents(year: p[0], month: p[1], day: p[2])) { from = d }
        }
        ycal = (r["ycal"] as? String) ?? (isBday ? "lunar" : "solar")
        let today = cal.dateComponents([.month, .day], from: Date())
        ym = (r["ym"] as? NSNumber)?.intValue ?? today.month ?? 1
        yd = (r["yd"] as? NSNumber)?.intValue ?? today.day ?? 1
        pre = (r["pre"] as? NSNumber)?.intValue ?? (target.raw == nil && isBday ? 3 : 0)
        byear = (r["byear"] as? NSNumber).map { "\($0.intValue)" } ?? ""
        let t0 = (r["to"] as? [String]) ?? []
        to = Set(t0.isEmpty ? store.defaultTo() : t0)
        on = (r["on"] as? Bool) ?? true
        if isBday && text.isEmpty { text = "{倒数}是{谁}{几岁}生日啵 🎂" }
    }

    private func save() async {
        error = nil
        var r = target.raw ?? [:]
        let ts = Array(Set(times.map(Self.hmText))).sorted()
        r["times"] = ts
        r["to"] = store.channels.map(\.id).filter { to.contains($0) }
        r["on"] = on
        r["pre"] = pre
        let by = Int(byear.trimmingCharacters(in: .whitespaces))
        if let by, by >= 1900, by <= 2100 { r["byear"] = by } else { r.removeValue(forKey: "byear") }
        if isBday {
            let w = who.trimmingCharacters(in: .whitespaces)
            if w.isEmpty { error = "写一下是谁的生日"; return }
            r["kind"] = "bday"
            r["who"] = w
            r["name"] = w + "生日"
            r["text"] = text
            r["mode"] = "yearly"
            r["ycal"] = ycal
            r["ym"] = ym
            r["yd"] = min(yd, ycal == "lunar" ? 30 : 31)
        } else {
            let n = name.trimmingCharacters(in: .whitespaces)
            let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if n.isEmpty && t.isEmpty { error = "写一下名字或者内容"; return }
            r["name"] = n
            r["text"] = t.isEmpty ? n : text
            r["mode"] = mode
            switch mode {
            case "weekly": r["days"] = days.sorted()
            case "monthly": r["mdays"] = mdays.sorted()
            case "every": r["every"] = every; r["from"] = Self.ymd(from)
            case "yearly": r["ycal"] = ycal; r["ym"] = ym; r["yd"] = min(yd, ycal == "lunar" ? 30 : 31)
            case "dates":
                if !lunarDates {
                    r["dates"] = dateSel.compactMap { c -> String? in
                        guard let y = c.year, let m = c.month, let d = c.day else { return nil }
                        return String(format: "%04d-%02d-%02d", y, m, d)
                    }.sorted()
                    r.removeValue(forKey: "dcal")
                }
            default: break
            }
        }
        saving = true
        defer { saving = false }
        do {
            let id = try await store.save(api, r)
            onSaved(id)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: - 一键导出 / 导入（原生）

struct TxTransferSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var store: TxStore

    @State private var code = ""
    @State private var summary = ""
    @State private var exporting = false
    @State private var input = ""
    @State private var importing = false
    @State private var report: String?
    @State private var error: String?
    @State private var copied = false

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    Section {
                        if code.isEmpty {
                            Button { Task { await doExport() } } label: {
                                HStack {
                                    Label("生成导出码", systemImage: "square.and.arrow.up")
                                    if exporting { Spacer(); ProgressView() }
                                }
                            }
                            .disabled(exporting)
                        } else {
                            if !summary.isEmpty { Text(summary).font(.subheadline) }
                            Text(code).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(3)
                            Button {
                                UIPasteboard.general.string = code
                                copied = true
                            } label: { Label(copied ? "已复制" : "复制导出码", systemImage: copied ? "checkmark" : "doc.on.doc") }
                            ShareLink(item: code) { Label("发给别人 / 存起来", systemImage: "square.and.arrow.up") }
                        }
                    } header: { Text("导出这里的提醒和生日") } footer: {
                        Text("复制后，到线上定时提醒网页（右上角「⇅ 导出导入」）里粘贴导入；反过来也一样。")
                    }

                    Section {
                        TextField("把 ABOTX1: 开头的导出码粘贴到这里", text: $input, axis: .vertical)
                            .lineLimit(3...6)
                            .font(.caption.monospaced())
                        Button {
                            if let s = UIPasteboard.general.string { input = s }
                        } label: { Label("从剪贴板粘贴", systemImage: "doc.on.clipboard") }
                        Button { Task { await doImport() } } label: {
                            HStack {
                                Label("导入", systemImage: "square.and.arrow.down")
                                if importing { Spacer(); ProgressView() }
                            }
                        }
                        .disabled(importing || input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        if let report { Text(report).font(.footnote).foregroundStyle(Theme.up) }
                    } header: { Text("导入别处的提醒和生日") } footer: {
                        Text("已经有的会跳过，不会重复；推给谁按名字对上，对不上就推给第一个。")
                    }

                    if let error {
                        Section { Text(error).foregroundStyle(Theme.down) }
                    }
                }
                .listRowBackground(GlassRow())
            }
            .glassList()
            .navigationTitle("导出导入")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
        }
        .preferredColorScheme(.dark)
        .presentationDetents([.large])
    }

    private func doExport() async {
        exporting = true
        defer { exporting = false }
        error = nil
        do {
            let o = try await TxNet.call(api, store.base + "/export", [:])
            code = o["code"] as? String ?? ""
            let rem = (o["rem"] as? NSNumber)?.intValue ?? 0, bd = (o["bday"] as? NSNumber)?.intValue ?? 0
            summary = "\(rem) 条提醒、\(bd) 个生日"
        } catch { self.error = error.localizedDescription }
    }

    private func doImport() async {
        importing = true
        defer { importing = false }
        error = nil
        report = nil
        do {
            let o = try await TxNet.call(api, store.base + "/import", ["code": input])
            let rep = o["report"]
            if let a = rep as? [String] { report = a.joined(separator: "\n") } else { report = rep as? String ?? "导入好了" }
            input = ""
            await store.load(api)
        } catch { self.error = error.localizedDescription }
    }
}

// MARK: - 说一句：iPhone 自带的语音识别

@MainActor
final class TxSpeech: ObservableObject {
    @Published var on = false
    private let sr = NativeSpeech()
    private var last = ""
    private var delivered = false

    func start(_ result: @escaping (String, Bool) -> Void, failed: @escaping (String) -> Void) {
        last = ""
        delivered = false
        sr.start(lang: "zh-CN", send: { [weak self] ev in
            DispatchQueue.main.async {
                guard let self else { return }
                switch ev["t"] as? String ?? "" {
                case "result":
                    guard let text = ev["text"] as? String, !self.delivered else { return }
                    self.last = text
                    let fin = ev["final"] as? Bool ?? false
                    if fin { self.delivered = true; self.on = false }
                    result(text, fin)
                case "error":
                    if self.last.isEmpty && !self.delivered { self.delivered = true; self.on = false; failed("没听清，再说一遍") }
                case "end":
                    self.on = false
                    // 停了但没回「最终结果」：用已经听到的那句
                    if !self.delivered && !self.last.isEmpty { self.delivered = true; result(self.last, true) }
                default: break
                }
            }
        }, done: { [weak self] err in
            DispatchQueue.main.async {
                if let err {
                    self?.on = false
                    failed(err == "not-allowed" ? "要在 iPhone 设置 → 路由管家里打开麦克风和语音识别" : "麦克风打不开，等一下再试")
                } else {
                    self?.on = true
                }
            }
        })
    }

    func stop() { sr.stop() }
}
