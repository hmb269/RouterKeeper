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
    var by: String      // 这条是谁认的：ai / quick（程序）/ hand（手填）/ 空（老提醒没记录）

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
        by = d["by"] as? String ?? ""
    }

    var tint: Color { TxLook.color(color) }
}

struct TxChannel: Identifiable, Equatable {
    let id: String
    let name: String
    var hint: String = ""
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
            return TxChannel(id: id, name: c["name"] as? String ?? id, hint: c["hint"] as? String ?? "")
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

    /// 批量删除：一次发给路由器
    func deleteMany(_ api: RouterAPI, _ ids: [String]) async throws {
        let set = Set(ids)
        withAnimation { items.removeAll { set.contains($0.id) } }
        try await act(api, "delmany", ["ids": ids])
    }

    /// 批量打开 / 关闭：只改状态不一样的那些，改完再取一遍；回改了几条
    @discardableResult
    func setMany(_ api: RouterAPI, _ ids: [String], on: Bool) async throws -> Int {
        let todo = items.filter { ids.contains($0.id) && $0.off == on }.map(\.id)
        if todo.isEmpty { return 0 }
        for id in todo { if let i = items.firstIndex(where: { $0.id == id }) { items[i].off = !on } }
        var fail: Error?
        do {
            // 7.7 起一次改完；老版本没有这个接口就一条一条改
            _ = try await TxNet.call(api, base + "/onmany", ["ids": todo, "on": on])
        } catch {
            for id in todo {
                do { _ = try await TxNet.call(api, base + "/toggle", ["id": id, "on": on]) } catch { fail = error; break }
            }
        }
        await load(api)
        if let fail { throw fail }
        return todo.count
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
    @State private var selecting = false
    @State private var picked: Set<String> = []
    @State private var askBatchDelete = false
    @State private var batchBusy = false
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
        .confirmationDialog("删除选中的 \(pickedShown.count) 条？", isPresented: $askBatchDelete, titleVisibility: .visible) {
            Button("删除 \(pickedShown.count) 条", role: .destructive) {
                let ids = pickedShown
                Task {
                    batchBusy = true
                    do { try await store.deleteMany(api, ids); toast = "已删除 \(ids.count) 条"; picked = []; selecting = false }
                    catch { toast = error.localizedDescription; await store.load(api) }
                    batchBusy = false
                }
            }
        } message: { Text("删了找不回来") }
        .animation(.snappy, value: selecting)
        .toast($toast)
    }

    // MARK: 多选

    /// 选中的、而且在当前这一栏里的
    private var pickedShown: [String] { shown.map(\.id).filter { picked.contains($0) } }

    private var selectHeader: some View {
        HStack {
            if selecting {
                Text("已选 \(pickedShown.count) 条").font(.subheadline.weight(.semibold))
                Spacer()
                Button(pickedShown.count == shown.count ? "全不选" : "全选") {
                    if pickedShown.count == shown.count { picked.subtract(shown.map(\.id)) } else { picked.formUnion(shown.map(\.id)) }
                }
                Button("完成") { selecting = false; picked = [] }.fontWeight(.semibold).padding(.leading, 12)
            } else {
                Spacer()
                Button { selecting = true; picked = [] } label: {
                    Label("多选", systemImage: "checkmark.circle")
                }
            }
        }
        .font(.subheadline)
        .padding(.horizontal, 6)
    }

    private var batchBar: some View {
        let n = pickedShown.count
        return HStack(spacing: 10) {
            batchButton("打开", "bell.fill", Theme.up, n) { await runSet(on: true) }
            batchButton("关闭", "bell.slash.fill", .secondary, n) { await runSet(on: false) }
            batchButton("删除", "trash.fill", Theme.down, n) { askBatchDelete = true }
        }
        .transition(.move(edge: .top).combined(with: .opacity))
    }

    private func batchButton(_ title: String, _ icon: String, _ color: Color, _ n: Int, _ run: @escaping () async -> Void) -> some View {
        Button { Task { await run() } } label: {
            VStack(spacing: 3) {
                if batchBusy { ProgressView().frame(height: 20) } else { Image(systemName: icon).font(.body.weight(.semibold)).frame(height: 20) }
                Text(n > 0 ? "\(title) \(n)" : title).font(.caption.weight(.semibold))
            }
            .foregroundStyle(n == 0 ? Color.secondary : color)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .glassCard(18)
        }
        .buttonStyle(.plain)
        .disabled(n == 0 || batchBusy)
    }

    private func runSet(on: Bool) async {
        let ids = pickedShown
        batchBusy = true
        do {
            let n = try await store.setMany(api, ids, on: on)
            toast = n == 0 ? (on ? "选中的本来就都开着" : "选中的本来就都关着") : (on ? "已打开 \(n) 条" : "已关闭 \(n) 条")
            picked = []; selecting = false
        } catch { toast = error.localizedDescription }
        batchBusy = false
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
            .onChange(of: tab) { _, _ in picked = [] }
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
                selectHeader
                if selecting { batchBar }
                ForEach(shown) { it in
                    Group {
                        if selecting {
                            row(it)
                        } else {
                            SwipeDeleteRow(onDelete: { deleting = it }) {
                                row(it)
                            }
                        }
                    }
                    .id(it.id)
                }
                if !selecting {
                    Text("向左滑可以删除，点开可以修改，下拉刷新")
                        .font(.caption).foregroundStyle(.secondary)
                }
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
                HStack(spacing: 6) {
                    Text(it.title).font(.body.weight(.semibold)).lineLimit(1)
                    TxByBadge(by: it.by)
                }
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
            if selecting {
                Image(systemName: picked.contains(it.id) ? "checkmark.circle.fill" : "circle")
                    .font(.title2)
                    .foregroundStyle(picked.contains(it.id) ? Theme.accent : Color.secondary)
            } else {
                Toggle("", isOn: Binding(get: { on }, set: { v in
                    Task { do { try await store.toggle(api, it.id, v) } catch { toast = error.localizedDescription; await store.load(api) } }
                }))
                .labelsHidden()
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .opacity(it.off || it.past ? 0.55 : 1)
        .glassCard(22)
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
            .stroke(Theme.accent, lineWidth: store.highlight == it.id || (selecting && picked.contains(it.id)) ? 2.5 : 0))
        .contentShape(Rectangle())
        .onTapGesture {
            if selecting {
                if picked.contains(it.id) { picked.remove(it.id) } else { picked.insert(it.id) }
                return
            }
            guard let raw = store.rems[it.id] else { return }
            editing = TxEditTarget(raw: raw, bday: it.bday)
        }
        .contextMenu {
            Button { if let raw = store.rems[it.id] { editing = TxEditTarget(raw: raw, bday: it.bday) } } label: { Label("修改", systemImage: "pencil") }
            Button { selecting = true; picked = [it.id] } label: { Label("多选", systemImage: "checkmark.circle") }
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
    @State private var textSel = 0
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
    @State private var plan = TxPlan()
    @State private var planSay = ""
    @State private var planBusy = false
    @State private var saving = false
    @State private var testing = false
    @State private var error: String?
    @State private var toast: String?
    @State private var inited = false
    @State private var pv: TxPreview?

    private var isNew: Bool { (target.raw?["id"] as? String).map { store.rems[$0] == nil } ?? true }
    private var isBday: Bool { target.bday }

    private static let modes: [(String, String)] = [("daily", "每天"), ("workday", "工作日"), ("weekly", "每周几"), ("every", "每隔几天"),
                                                   ("monthly", "每月"), ("yearly", "每年"), ("dates", "指定日期")]
    private static let tokens: [(String, String)] = [("几号", "{几号}"), ("几月几日", "{月日}"), ("星期几", "{星期}"), ("几点", "{时间}"),
                                                    ("农历日期", "{农历}"), ("还有几天", "{倒数}"), ("几岁", "{几岁}")]
    private static let bdayTokens: [(String, String)] = [("还有几天", "{倒数}"), ("谁", "{谁}"), ("几岁", "{几岁}"), ("农历日期", "{农历}"), ("几月几日", "{月日}")]
    private static let planTokens: [(String, String)] = [("当天的量", "{量}"), ("明天的量", "{明天量}"), ("第几天", "{第几天}"),
                                                        ("几号", "{几号}"), ("几月几日", "{月日}"), ("星期几", "{星期}"), ("几点", "{时间}")]
    private static let preOpts = [0, 1, 2, 3, 4, 5, 6, 7, 10, 15, 30]

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    if isBday { bdaySections } else { remSections }
                    textSection
                    Section {
                        if store.channels.isEmpty {
                            Text("还没有推送对象，到管理页里加").foregroundStyle(.secondary)
                        }
                        ForEach(store.channels) { c in
                            Button {
                                if to.contains(c.id) { to.remove(c.id) } else { to.insert(c.id) }
                            } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: to.contains(c.id) ? "checkmark.circle.fill" : "circle")
                                        .font(.title2)
                                        .foregroundStyle(to.contains(c.id) ? Theme.accent : Color.secondary)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(c.name).foregroundStyle(.primary)
                                        if !c.hint.isEmpty { Text(c.hint).font(.caption).foregroundStyle(.secondary) }
                                    }
                                    Spacer()
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    } header: { Text("推给谁") }
                    Section {
                        Toggle("开着", isOn: $on)
                    } footer: {
                        Text("关掉就先不提醒，数据留着。")
                    }
                    Section {
                        Button {
                            Task { await test() }
                        } label: {
                            HStack {
                                Spacer()
                                if testing { ProgressView() } else { Text("先发一条试试").fontWeight(.semibold) }
                                Spacer()
                            }
                        }
                        .disabled(testing)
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
            .task(id: previewKey) {
                guard inited else { return }
                try? await Task.sleep(nanoseconds: 350_000_000)
                if Task.isCancelled { return }
                await loadPreview()
            }
            .toast($toast)
        }
        .preferredColorScheme(.dark)
    }

    // MARK: 生日

    @ViewBuilder private var bdaySections: some View {
        Section {
            TextField("比如：妈妈", text: $who)
        } header: { Text("谁的生日") }
        Section { timeRows } header: { Text("几点发") }
        Section {
            Picker("日历", selection: $ycal) {
                Text("农历").tag("lunar")
                Text("公历").tag("solar")
            }
            .pickerStyle(.segmented)
            monthDayPickers
            prePicker
            TextField("出生年份（算「几岁」用，可不填）", text: $byear).keyboardType(.numberPad)
        } header: { Text("生日是哪天") } footer: {
            Text((ycal == "lunar" ? "农历生日填农历的出生年。" : "") + "内容里插入「几岁」「还有几天」，会自动变成「60岁」「3天后 / 后天 / 明天 / 今天」")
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

    private var tokenList: [(String, String)] { isBday ? Self.bdayTokens : (mode == "plan" ? Self.planTokens : Self.tokens) }

    private var preBinding: Binding<Int> {
        Binding(get: { pre }, set: { (v: Int) in
            pre = v
            // 选了提前几天：内容里写死的「明天」等换成 {倒数}，不然每天发的都一样
            if v > 0, !text.isEmpty, !text.contains("{倒数}"), !text.contains("{还有几天}") {
                text = Self.leadText(text)
                toast = "内容里加了「还有几天」，每天发的会自动变成 3天后/后天/明天/今天"
            }
        })
    }

    private static func preName(_ n: Int) -> String { n == 0 ? "不提前，当天发" : "提前 \(n) 天开始，每天都发" }

    private var prePicker: some View {
        Picker("提前提醒", selection: preBinding) {
            ForEach(Self.preOpts, id: \.self) { n in Text(Self.preName(n)).tag(n) }
        }
    }

    // MARK: 普通提醒

    @ViewBuilder private var remSections: some View {
        Section {
            TextField("比如：早上吃药", text: $name)
        } header: { Text("名字") }
        Section {
            timeRows
        } header: { Text("几点发") } footer: {
            if times.count > 1 { Text("每个时间点都会推一次。") }
        }
        Section {
            modeGrid
            modeDetail
            if ["monthly", "yearly", "dates"].contains(mode) {
                prePicker
                if mode == "yearly" {
                    TextField("出生年份（算「几岁」用，可不填）", text: $byear).keyboardType(.numberPad)
                }
            }
        } header: { Text("哪几天") } footer: {
            if let f = modeFooter { Text(f) }
        }
        if mode == "plan" { planSections }
    }

    private static func everyChoices(_ cur: Int) -> [Int] {
        let o = [2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 20, 21, 28, 30, 45, 60, 90]
        return o.contains(cur) ? o : (o + [cur]).sorted()
    }

    private var modeFooter: String? {
        switch mode {
        case "workday": return "周一到周五发，节假日调休不会自动跳过"
        case "monthly": return "选 29、30、31 号时，没有这一天的月份会在月底最后一天发" + (pre > 0 ? "。内容里插入「还有几天」，会自动变成「3天后 / 后天 / 明天 / 今天」" : "")
        case "yearly": return ycal == "lunar" ? "比如生日、忌日、节日。闰月不会重复发；碰上小月没有三十，就在廿九发" : "公历 2 月 29 日这种，平年会在 2 月 28 日发"
        default: return nil
        }
    }

    private var modeList: [(String, String)] {
        store.plan || mode == "plan" ? Self.modes + [("plan", "✨ AI 规律")] : Self.modes
    }

    private var modeGrid: some View {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), spacing: 6) {
            ForEach(modeList, id: \.0) { m in
                let sel = mode == m.0
                Button {
                    pickMode(m.0)
                } label: {
                    Text(m.1)
                        .font(.subheadline.weight(sel ? .bold : .regular))
                        .lineLimit(1).minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity, minHeight: 38)
                        .background(sel ? Theme.accent.opacity(0.9) : Color.secondary.opacity(0.15), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .foregroundStyle(sel ? Color.black.opacity(0.85) : Color.primary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.vertical, 4)
    }

    private func pickMode(_ m: String) {
        withAnimation(.snappy) { mode = m }
        if m == "plan" {
            if plan.steps.isEmpty && plan.wk == nil && plan.mon == nil { plan = TxPlan() }
            if !text.contains("{量}") { text = (text.isEmpty ? "今天 " : text + "：") + "{量}" }
        }
        if m == "weekly" && days.isEmpty { days = [Calendar.current.component(.weekday, from: Date())].map { $0 == 1 ? 7 : $0 - 1 } }
    }

    @ViewBuilder private var modeDetail: some View {
        switch mode {
        case "weekly":
            WeekdayChips(days: $days)
        case "every":
            Picker("多久一次", selection: $every) {
                ForEach(Self.everyChoices(every), id: \.self) { n in
                    Text("每 \(n) 天一次（中间隔\(n - 1)天）").tag(n)
                }
            }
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

    // MARK: AI 规律

    @ViewBuilder private var planSections: some View {
        Section {
            HStack(spacing: 8) {
                TextField("比如：今天 1.5 颗明天 1 颗，一直轮着来", text: $planSay, axis: .vertical)
                    .lineLimit(1...3)
                    .submitLabel(.done)
                Button {
                    Task { await writePlan() }
                } label: {
                    if planBusy { ProgressView() } else { Text("✨ 写").fontWeight(.semibold) }
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.accent)
                .disabled(planBusy)
            }
            if let d = pv?.planDesc, !d.isEmpty {
                Text("现在是：" + d).font(.footnote).foregroundStyle(.secondary)
            }
        } header: { Text("说一句，让 AI 写规律") }
        Section {
            Picker("", selection: Binding(get: { plan.kind }, set: { setPlanKind($0) })) {
                Text("按天数").tag(TxPlan.Kind.seq)
                Text("按星期几").tag(TxPlan.Kind.wk)
                Text("按每月").tag(TxPlan.Kind.mon)
            }
            .pickerStyle(.segmented)
            switch plan.kind {
            case .seq: planSeqRows
            case .wk: planWkRows
            case .mon: planMonRows
            }
            DatePicker("第一天", selection: $plan.from, displayedComponents: .date)
                .environment(\.locale, Locale(identifier: "zh_CN"))
            Toggle("到某天为止", isOn: untilOn)
            if plan.until != nil {
                DatePicker("到哪天", selection: untilDate, in: plan.from..., displayedComponents: .date)
                    .environment(\.locale, Locale(identifier: "zh_CN"))
            }
        } header: { Text("规律") } footer: {
            if plan.kind == .mon { Text("几号可以填几个，用逗号隔开；「最后」= 每月最后一天，「倒2」= 倒数第二天") }
        }
        if let ds = pv?.planDays {
            Section {
                if pv?.planEmpty == true {
                    Text("⚠️ 按现在的规律，一次都不会提醒，检查一下上面的设置").font(.footnote).foregroundStyle(Theme.down)
                }
                ForEach(Array(ds.enumerated()), id: \.offset) { _, d in
                    planDayRow(d.0, d.1)
                }
            } header: { Text("接下来会这样提醒") } footer: {
                Text("内容里的「当天的量」会换成这一天的内容。路由器每天照着规律算，不会每次都问 AI。")
            }
        }
    }

    private static let stepOpts: [Int] = [1, 2, 3, 4, 5, 6, 7, 10, 14, 15, 21, 28, 30, 60, 90]
    private static func stepChoices(_ cur: Int) -> [Int] { stepOpts.contains(cur) ? stepOpts : (stepOpts + [cur]).sorted() }

    private func stepN(_ i: Int) -> Binding<Int> {
        Binding(get: { i < plan.steps.count ? plan.steps[i].n : 1 },
                set: { (v: Int) in if i < plan.steps.count { plan.steps[i].n = v } })
    }
    private func stepV(_ i: Int) -> Binding<String> {
        Binding(get: { i < plan.steps.count ? plan.steps[i].v : "" },
                set: { (v: String) in if i < plan.steps.count { plan.steps[i].v = v } })
    }
    private func wkV(_ i: Int) -> Binding<String> {
        Binding(get: { (plan.wk ?? [])[safe: i] ?? "" },
                set: { (v: String) in
                    var w: [String] = plan.wk ?? Array(repeating: "", count: 7)
                    while w.count < 7 { w.append("") }
                    w[i] = v
                    plan.wk = w
                })
    }

    @ViewBuilder private func stepRow(_ i: Int) -> some View {
        let cur: Int = i < plan.steps.count ? plan.steps[i].n : 1
        HStack(spacing: 8) {
            Picker("", selection: stepN(i)) {
                ForEach(Self.stepChoices(cur), id: \.self) { n in Text("\(n) 天").tag(n) }
            }
            .labelsHidden()
            .fixedSize()
            TextField("这几天提醒什么，空着=不提醒", text: stepV(i))
            if plan.steps.count > 1 {
                Button { withAnimation { if i < plan.steps.count { plan.steps.remove(at: i) } } } label: {
                    Image(systemName: "minus.circle.fill").foregroundStyle(Theme.down)
                }
                .buttonStyle(.borderless)
            }
        }
    }

    private func planDayRow(_ label: String, _ v: String) -> some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(v.isEmpty ? "不提醒" : v)
                .fontWeight(v.isEmpty ? .regular : .semibold)
                .foregroundStyle(v.isEmpty ? Color.secondary : Color.primary)
        }
        .font(.subheadline)
    }

    private var planSeqRows: some View {
        Group {
            ForEach(plan.steps.indices, id: \.self) { i in stepRow(i) }
            if plan.steps.count < 20 {
                Button { withAnimation { plan.steps.append(TxPlan.Step(n: 1, v: "")) } } label: { Label("加一段", systemImage: "plus.circle.fill") }
            }
            Picker("这几段都过完以后", selection: $plan.after) {
                Text("再从第一段开始，一直轮着").tag("loop")
                Text("一直按最后一段").tag("last")
                Text("就不提醒了").tag("stop")
            }
        }
    }

    private var planWkRows: some View {
        ForEach(0..<7, id: \.self) { i in
            HStack {
                Text(Self.dowName(i + 1)).foregroundStyle(.secondary).frame(width: 36, alignment: .leading)
                TextField("不提醒就空着", text: wkV(i))
            }
        }
    }

    private var planMonRows: some View {
        Group {
            ForEach((plan.mon ?? []).indices, id: \.self) { i in
                monRow(i)
            }
            if (plan.mon ?? []).count < 20 {
                Button { withAnimation { plan.mon = (plan.mon ?? []) + [TxPlan.Mon()] } } label: { Label("再加一条", systemImage: "plus.circle.fill") }
            }
        }
    }

    private static let nthOpts: [Int] = [1, 2, 3, 4, -1]
    private static func nthName(_ n: Int) -> String { n == -1 ? "最后" : "第\(n)个" }
    private static func dowName(_ n: Int) -> String { "周" + String(Array("一二三四五六日")[max(0, min(6, n - 1))]) }

    private func monBinding<T>(_ i: Int, _ kp: WritableKeyPath<TxPlan.Mon, T>, _ def: T) -> Binding<T> {
        Binding(
            get: {
                guard let m = plan.mon, i < m.count else { return def }
                return m[i][keyPath: kp]
            },
            set: { (v: T) in
                guard var m = plan.mon, i < m.count else { return }
                m[i][keyPath: kp] = v
                plan.mon = m
            })
    }

    @ViewBuilder private func monRow(_ i: Int) -> some View {
        let byDay: Bool = (plan.mon ?? [])[safe: i]?.byDay ?? true
        let canDel: Bool = (plan.mon ?? []).count > 1
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Picker("", selection: monBinding(i, \.byDay, true)) {
                    Text("几号").tag(true)
                    Text("第几个周几").tag(false)
                }
                .pickerStyle(.segmented)
                if canDel {
                    Button { withAnimation { if var m = plan.mon, i < m.count { m.remove(at: i); plan.mon = m } } } label: {
                        Image(systemName: "minus.circle.fill").foregroundStyle(Theme.down)
                    }
                    .buttonStyle(.borderless)
                }
            }
            if byDay {
                TextField("几号，比如：1,15,最后", text: monBinding(i, \.daysText, ""))
            } else {
                HStack {
                    Picker("第几个", selection: monBinding(i, \.nth, 1)) {
                        ForEach(Self.nthOpts, id: \.self) { n in Text(Self.nthName(n)).tag(n) }
                    }
                    .labelsHidden()
                    Picker("周几", selection: monBinding(i, \.dow, 1)) {
                        ForEach(1...7, id: \.self) { n in Text(Self.dowName(n)).tag(n) }
                    }
                    .labelsHidden()
                }
            }
            TextField("提醒什么", text: monBinding(i, \.v, ""))
        }
        .padding(.vertical, 4)
    }

    private var untilOn: Binding<Bool> {
        Binding(get: { plan.until != nil },
                set: { (v: Bool) in
                    if v { plan.until = plan.until ?? Calendar.current.date(byAdding: .month, value: 1, to: plan.from) } else { plan.until = nil }
                })
    }
    private var untilDate: Binding<Date> {
        Binding(get: { plan.until ?? Date() }, set: { (v: Date) in plan.until = v })
    }

    private func setPlanKind(_ k: TxPlan.Kind) {
        let first = plan.steps.first { !$0.v.isEmpty }?.v ?? ""
        switch k {
        case .wk: if plan.wk == nil { plan.wk = Array(repeating: first, count: 7) }; plan.mon = nil
        case .mon: plan.wk = nil; if (plan.mon ?? []).isEmpty { plan.mon = [TxPlan.Mon(daysText: "最后", v: first)] }
        case .seq: plan.wk = nil; plan.mon = nil
        }
        if plan.steps.isEmpty { plan.steps = [.init(n: 1, v: "")] }
    }

    private func writePlan() async {
        let v = planSay.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !v.isEmpty else { toast = "先说一下规律，比如：今天 1.5 颗明天 1 颗，一直轮着来"; return }
        planBusy = true
        defer { planBusy = false }
        do {
            let j = try await TxNet.call(api, store.base + "/ai", ["say": v, "plan": 1])
            guard let d = j["draft"] as? [String: Any] else { return }
            if let p = d["plan"] as? [String: Any] { plan = TxPlan(p) }
            if let ts = d["times"] as? [String], !ts.isEmpty { times = ts.map(Self.hm) }
            if name.isEmpty, let n = d["name"] as? String { name = n }
            if !text.contains("{量}"), let t = d["text"] as? String { text = t }
            toast = "✨ 写好了，看下面的预览"
        } catch {
            toast = error.localizedDescription
        }
    }

    // MARK: 发什么 + 预览

    private var textSection: some View {
        Section {
            ZStack(alignment: .topLeading) {
                TxTextView(text: $text, cursor: $textSel)
                    .frame(minHeight: 90)
                if text.isEmpty {
                    Text(isBday ? "比如：{倒数}是{谁}{几岁}生日啵 🎂" : "比如：记得吃降压药，饭后吃")
                        .foregroundStyle(.tertiary)
                        .padding(.top, 8).padding(.leading, 5)
                        .allowsHitTesting(false)
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text("插入：").font(.caption).foregroundStyle(.secondary)
                TxFlow(spacing: 8) {
                    ForEach(tokenList, id: \.1) { t in
                        Button { insert(t.1) } label: {
                            Text(t.0).font(.subheadline)
                                .padding(.horizontal, 12).padding(.vertical, 6)
                                .foregroundStyle(Theme.accent)
                                .background(Theme.accent.opacity(0.15), in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .padding(.vertical, 4)
            previewBox
        } header: { Text("发什么") } footer: {
            if !isBday && text.isEmpty { Text("不填就推名字。") }
        }
    }

    @ViewBuilder private var previewBox: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let pv {
                Text(pv.title).font(.caption).foregroundStyle(.secondary)
                if pv.same {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("⚠️ 这几天发的内容一模一样。").font(.caption)
                        Button("帮我改成自动变「3天后/后天/明天/今天」") { if !pv.lead.isEmpty { text = pv.lead } }
                            .font(.caption.weight(.semibold))
                            .buttonStyle(.borderless)
                    }
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.orange.opacity(0.15), in: RoundedRectangle(cornerRadius: 10))
                }
                ForEach(Array(pv.lines.enumerated()), id: \.offset) { _, l in
                    previewLine(l.0, l.1, many: pv.lines.count > 1)
                }
            } else {
                Text("收到的是").font(.caption).foregroundStyle(.secondary)
                Text(text.isEmpty ? (name.isEmpty ? "（还没写内容）" : name) : text).font(.body).foregroundStyle(.secondary)
            }
        }
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.vertical, 4)
    }

    @ViewBuilder private func previewLine(_ head: String, _ body: String, many: Bool) -> some View {
        if many {
            VStack(alignment: .leading, spacing: 2) {
                Text(head).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Text(body).font(.subheadline)
            }
        } else if head.isEmpty {
            Text(body).font(.body)
        } else {
            Text(head + "\n" + body).font(.body)
        }
    }

    private func insert(_ t: String) {
        let at = min(max(0, textSel), (text as NSString).length)
        let ns = text as NSString
        text = ns.replacingCharacters(in: NSRange(location: at, length: 0), with: t)
        textSel = at + (t as NSString).length
    }

    static func leadText(_ t: String) -> String {
        if t.contains("{倒数}") || t.contains("{还有几天}") { return t }
        if let r = t.range(of: "大后天|后天|明天|今天|[0-9一二两三四五六七八九十]+天(?:以)?后", options: .regularExpression) {
            return t.replacingCharacters(in: r, with: "{倒数}")
        }
        return t.isEmpty ? "{倒数}" : "{倒数}：" + t
    }

    private var previewKey: String {
        guard let d = build(strict: false), let b = try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys]) else { return "" }
        return String(data: b, encoding: .utf8) ?? ""
    }

    private func loadPreview() async {
        guard let r = build(strict: false) else { return }
        do {
            let j = try await TxNet.call(api, store.base + "/preview", ["r": r])
            pv = TxPreview(j)
        } catch {
            // 路由器上的提醒程序还是旧版（没有预览），就只显示原文
            pv = nil
        }
    }

    private func test() async {
        error = nil
        guard let r = build(strict: true) else { return }
        if (r["to"] as? [String] ?? []).isEmpty { error = "先勾选推给谁"; return }
        testing = true
        defer { testing = false }
        do {
            let j = try await TxNet.call(api, store.base + "/test", ["name": r["name"] ?? "", "text": r["text"] ?? "", "to": r["to"] ?? [], "at": pv?.at ?? 0, "r": r])
            let bad = (j["results"] as? [[String: Any]] ?? []).filter { ($0["ok"] as? Bool) != true }
            toast = bad.isEmpty ? "发出去了，看看手机收到没有" : bad.map { "\($0["ch"] ?? "")：\($0["err"] ?? "")" }.joined(separator: "\n")
        } catch {
            toast = error.localizedDescription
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

    static func hm(_ s: String) -> Date {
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

    static func ymd(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year ?? 2026, c.month ?? 1, c.day ?? 1)
    }

    static func date(_ s: String?) -> Date? {
        guard let s else { return nil }
        let p = s.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return Calendar.current.date(from: DateComponents(year: p[0], month: p[1], day: p[2]))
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
            guard let d = Self.date(s) else { return nil }
            return cal.dateComponents([.calendar, .era, .year, .month, .day], from: d)
        })
        every = max(2, (r["every"] as? NSNumber)?.intValue ?? 2)
        if let d = Self.date(r["from"] as? String) { from = d }
        ycal = (r["ycal"] as? String) ?? (isBday ? "lunar" : "solar")
        let today = cal.dateComponents([.month, .day], from: Date())
        ym = (r["ym"] as? NSNumber)?.intValue ?? today.month ?? 1
        yd = (r["yd"] as? NSNumber)?.intValue ?? today.day ?? 1
        pre = (r["pre"] as? NSNumber)?.intValue ?? (target.raw == nil && isBday ? 3 : 0)
        byear = (r["byear"] as? NSNumber).map { "\($0.intValue)" } ?? ""
        let t0 = (r["to"] as? [String]) ?? []
        to = Set(t0.isEmpty ? store.defaultTo() : t0)
        on = (r["on"] as? Bool) ?? true
        if let p = r["plan"] as? [String: Any] { plan = TxPlan(p) }
        if isBday && text.isEmpty { text = "{倒数}是{谁}{几岁}生日啵 🎂" }
        textSel = (text as NSString).length
    }

    /// 拼出要保存的提醒；strict 时检查必填项（预览时不检查）
    private func build(strict: Bool) -> [String: Any]? {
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
            if strict && w.isEmpty { error = "写一下是谁的生日"; return nil }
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
            if strict && n.isEmpty && t.isEmpty { error = "写一下名字或者内容"; return nil }
            r["name"] = n
            r["text"] = t.isEmpty ? n : text
            r["mode"] = mode
            switch mode {
            case "weekly": r["days"] = days.sorted()
            case "monthly": r["mdays"] = mdays.sorted()
            case "every": r["every"] = every; r["from"] = Self.ymd(from)
            case "yearly": r["ycal"] = ycal; r["ym"] = ym; r["yd"] = min(yd, ycal == "lunar" ? 30 : 31)
            case "plan": r["plan"] = plan.dict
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
        return r
    }

    private func save() async {
        error = nil
        guard let r = build(strict: true) else { return }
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

/// 编辑页「收到的是」的预览（路由器算好的）
struct TxPreview {
    var title: String
    var lines: [(String, String)]
    var same: Bool
    var lead: String
    var at: Double
    var planDesc: String?
    var planDays: [(String, String)]?
    var planEmpty: Bool

    init(_ j: [String: Any]) {
        title = j["title"] as? String ?? "收到的是"
        lines = (j["lines"] as? [[String: Any]] ?? []).map { ($0["head"] as? String ?? "", $0["body"] as? String ?? "") }
        same = j["same"] as? Bool ?? false
        lead = j["lead"] as? String ?? ""
        at = (j["at"] as? NSNumber)?.doubleValue ?? 0
        planDesc = j["planDesc"] as? String
        planDays = (j["planDays"] as? [[String: Any]])?.map { ($0["label"] as? String ?? "", $0["v"] as? String ?? "") }
        planEmpty = j["planEmpty"] as? Bool ?? false
    }
}

/// AI 规律提醒的规律（和网页版同样的三种：按天数轮着、按星期几、按每月）
struct TxPlan {
    enum Kind: Hashable { case seq, wk, mon }
    struct Step { var n: Int; var v: String }
    struct Mon {
        var byDay = true
        var daysText = "1"
        var nth = 1
        var dow = 1
        var v = ""
    }
    var from = Calendar.current.startOfDay(for: Date())
    var until: Date?
    var steps: [Step] = [Step(n: 1, v: ""), Step(n: 1, v: "")]
    var after = "loop"
    var wk: [String]?
    var mon: [Mon]?

    var kind: Kind { wk != nil ? .wk : (mon?.isEmpty == false ? .mon : .seq) }

    init() {}

    init(_ p: [String: Any]) {
        from = TxEditor.date(p["from"] as? String) ?? Calendar.current.startOfDay(for: Date())
        until = TxEditor.date(p["until"] as? String)
        steps = (p["steps"] as? [[String: Any]] ?? []).map { Step(n: max(1, ($0["n"] as? NSNumber)?.intValue ?? 1), v: "\($0["v"] ?? "")") }
        if steps.isEmpty { steps = [Step(n: 1, v: "")] }
        after = p["after"] as? String ?? "loop"
        if let w = p["wk"] as? [Any], w.count == 7 { wk = w.map { "\($0)" } }
        if let m = p["mon"] as? [[String: Any]], !m.isEmpty, wk == nil {
            mon = m.map { x in
                var r = Mon(v: "\(x["v"] ?? "")")
                if let ds = x["days"] as? [Any] {
                    r.byDay = true
                    r.daysText = ds.compactMap { ($0 as? NSNumber)?.intValue }.map { $0 == -1 ? "最后" : $0 < -1 ? "倒\(-$0)" : "\($0)" }.joined(separator: ",")
                } else {
                    r.byDay = false
                    r.nth = (x["nth"] as? NSNumber)?.intValue ?? 1
                    r.dow = (x["dow"] as? NSNumber)?.intValue ?? 1
                }
                return r
            }
        }
    }

    static func parseDays(_ t: String) -> [Int] {
        var out: [Int] = []
        for x in t.split(whereSeparator: { ",，、 ".contains($0) }).map(String.init) {
            var n: Int?
            if x.contains("最后") || x.contains("月底") { n = -1 }
            else if x.contains("倒") { n = -max(1, min(3, Int(x.filter(\.isNumber)) ?? 1)) }
            else { n = Int(x) }
            if let n, (1...31).contains(n) || (-3 ... -1).contains(n), !out.contains(n) { out.append(n) }
        }
        return out
    }

    var dict: [String: Any] {
        var d: [String: Any] = ["from": TxEditor.ymd(from), "steps": steps.map { ["n": $0.n, "v": $0.v.trimmingCharacters(in: .whitespaces)] }, "after": after]
        if let until { d["until"] = TxEditor.ymd(until) }
        if let wk, wk.count == 7 { d["wk"] = wk.map { $0.trimmingCharacters(in: .whitespaces) } }
        else if let mon, !mon.isEmpty {
            d["mon"] = mon.map { m -> [String: Any] in
                let v = m.v.trimmingCharacters(in: .whitespaces)
                if m.byDay { let ds = Self.parseDays(m.daysText); return ["days": ds.isEmpty ? [1] : ds, "v": v] }
                return ["nth": m.nth, "dow": m.dow, "v": v]
            }
        }
        return d
    }
}

extension Array {
    subscript(safe i: Int) -> Element? { indices.contains(i) ? self[i] : nil }
}

/// 能知道光标在哪的多行输入框（插入「几号」这些按钮要插在光标处）
struct TxTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var cursor: Int

    func makeUIView(context: Context) -> UITextView {
        let v = UITextView()
        v.backgroundColor = .clear
        v.font = .preferredFont(forTextStyle: .body)
        v.adjustsFontForContentSizeCategory = true
        v.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 8, right: 0)
        v.isScrollEnabled = false
        v.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        v.delegate = context.coordinator
        v.text = text
        return v
    }

    func updateUIView(_ v: UITextView, context: Context) {
        context.coordinator.p = self
        guard v.markedTextRange == nil, v.text != text else { return }
        v.text = text
        let n = (text as NSString).length
        let c = min(max(0, cursor), n)
        if let p = v.position(from: v.beginningOfDocument, offset: c) { v.selectedTextRange = v.textRange(from: p, to: p) }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let w = proposal.width ?? 300
        let s = uiView.sizeThatFits(CGSize(width: w, height: .greatestFiniteMagnitude))
        return CGSize(width: w, height: max(90, s.height))
    }

    func makeCoordinator() -> Coord { Coord(self) }

    final class Coord: NSObject, UITextViewDelegate {
        var p: TxTextView
        init(_ p: TxTextView) { self.p = p }
        func textViewDidChange(_ v: UITextView) {
            guard v.markedTextRange == nil else { return }
            p.text = v.text
            p.cursor = v.selectedRange.location
        }
        func textViewDidChangeSelection(_ v: UITextView) {
            guard v.markedTextRange == nil else { return }
            let c = v.selectedRange.location
            DispatchQueue.main.async { if self.p.cursor != c { self.p.cursor = c } }
        }
        func textViewDidEndEditing(_ v: UITextView) {
            p.text = v.text
        }
    }
}

/// 自动换行排列（插入按钮）
struct TxFlow: Layout {
    var spacing: CGFloat = 8

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let w = proposal.width ?? 320
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0
        for s in subviews {
            let z = s.sizeThatFits(.unspecified)
            if x > 0 && x + z.width > w { x = 0; y += row + spacing; row = 0 }
            x += z.width + spacing
            row = max(row, z.height)
        }
        return CGSize(width: w, height: y + row)
    }

    func placeSubviews(in b: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = b.minX, y = b.minY, row: CGFloat = 0
        for s in subviews {
            let z = s.sizeThatFits(.unspecified)
            if x > b.minX && x + z.width > b.maxX { x = b.minX; y += row + spacing; row = 0 }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(z))
            x += z.width + spacing
            row = max(row, z.height)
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


/// 提醒后面的小标志：AI 认的 / 程序认的 / 手动填的（方便排查）
struct TxByBadge: View {
    var by: String
    var body: some View {
        switch by {
        case "ai":
            Text("AI").font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
                .padding(.horizontal, 5).padding(.vertical, 2)
                .background(LinearGradient(colors: [Color(red: 0.48, green: 0.36, blue: 0.98), Color(red: 0.75, green: 0.34, blue: 0.88)], startPoint: .leading, endPoint: .trailing), in: RoundedRectangle(cornerRadius: 5))
                .fixedSize()
        case "quick":
            Text("程序").font(.system(size: 10, weight: .bold)).foregroundStyle(.secondary)
                .padding(.horizontal, 5).padding(.vertical, 2)
                .background(Color.gray.opacity(0.22), in: RoundedRectangle(cornerRadius: 5))
                .fixedSize()
        case "hand":
            Text("手填").font(.system(size: 10, weight: .bold)).foregroundStyle(Color(red: 0.85, green: 0.55, blue: 0.1))
                .padding(.horizontal, 5).padding(.vertical, 2)
                .background(Color.orange.opacity(0.18), in: RoundedRectangle(cornerRadius: 5))
                .fixedSize()
        default:
            EmptyView()
        }
    }
}
