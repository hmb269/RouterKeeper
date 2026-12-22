import SwiftUI
import UniformTypeIdentifiers

// 推送管理：路由器上所有会推送的来源（系统功能、自动化规则、我的脚本、定时任务），每个都能单独开关；
// 推送账号（企业微信应用、Webhook）和开关可以导出成文件 / 从文件或剪贴板导入。

struct PushItem: Decodable, Identifiable {
    var key: String
    var label: String
    var group: String
    var desc: String
    var on: Bool
    var count: Int
    var lastAt: String?
    var last: String
    var to: [String]
    var defaultTo: String
    var id: String { key }
}

struct PushChan: Decodable, Identifiable, Hashable { var id: String; var name: String }
struct PushListResp: Decodable { var items: [PushItem]; var off: Int; var channels: [PushChan] }
struct PushExportResp: Decodable { var text: String; var summary: String }

struct PushExportFile: FileDocument {
    static var readableContentTypes: [UTType] { [.json] }
    var text: String
    init(text: String) { self.text = text }
    init(configuration: ReadConfiguration) throws {
        text = String(data: configuration.file.regularFileContents ?? Data(), encoding: .utf8) ?? ""
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: Data(text.utf8))
    }
}

struct PushCenterView: View {
    @EnvironmentObject var api: RouterAPI
    var asSheet = false
    @Environment(\.dismiss) private var dismiss

    @State private var items: [PushItem] = []
    @State private var chans: [PushChan] = []
    @State private var routing: PushItem?
    @State private var loading = false
    @State private var toast: String?
    @State private var showChannels = false
    @State private var exportDoc: PushExportFile?
    @State private var exporting = false
    @State private var importing = false
    @State private var pendingImport: String?
    @State private var busy = false

    private let groups = ["系统功能", "空气", "自动化", "我的脚本", "定时任务", "其它"]

    var body: some View {
        Group {
            if asSheet { NavigationStack { page } } else { page }
        }
        .task(id: api.connectGeneration) { await load() }
    }

    private var page: some View {
        PageScroll(title: "推送管理", subtitle: subtitle) {
            HeaderButton(symbol: asSheet ? "xmark" : "chevron.backward") { dismiss() }
        } content: {
            if api.isConnected {
                if items.isEmpty && loading {
                    ProgressView().padding(.vertical, 30)
                }
                ForEach(groups, id: \.self) { g in
                    let list = items.filter { $0.group == g }
                    if !list.isEmpty {
                        CardSection(title: g, footer: footer(g)) {
                            ForEach(Array(list.enumerated()), id: \.element.id) { i, it in
                                if i > 0 { RowDivider() }
                                row(it)
                            }
                        }
                    }
                }
                accountsCard
                transferCard
            } else {
                GateCard()
            }
        }
        .refreshable { await load() }
        .sheet(isPresented: $showChannels, onDismiss: { Task { await load() } }) { ChannelsView().environmentObject(api) }
        .sheet(item: $routing) { it in
            PushRouteSheet(item: it, chans: chans) { to in Task { await route(it, to) } }
                .presentationDetents([.medium, .large])
        }
        .fileExporter(isPresented: $exporting, document: exportDoc, contentType: .json,
                      defaultFilename: "路由管家推送设置") { r in
            if case .success = r { toast = "已导出。文件里有企业微信密钥，别发给别人" }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json, .plainText]) { r in
            if case .success(let url) = r {
                let ok = url.startAccessingSecurityScopedResource()
                defer { if ok { url.stopAccessingSecurityScopedResource() } }
                pendingImport = (try? String(contentsOf: url, encoding: .utf8))
                if pendingImport == nil { toast = "读不了这个文件" }
            }
        }
        .confirmationDialog("导入推送设置？", isPresented: Binding(get: { pendingImport != nil }, set: { if !$0 { pendingImport = nil } }),
                            titleVisibility: .visible) {
            Button("导入（覆盖同名的账号和开关）") {
                if let t = pendingImport { Task { await doImport(t) } }
            }
            Button("取消", role: .cancel) { pendingImport = nil }
        } message: {
            Text("企业微信应用会写进路由器的 camera_config.py（旧的自动备份成 .bak），Webhook 按 id 合并，推送开关整体换成文件里的。")
        }
        .toast($toast)
    }

    private var subtitle: String {
        guard api.isConnected else { return "未连接" }
        let off = items.filter { !$0.on }.count
        return "\(items.count) 个推送" + (off > 0 ? " · 关了 \(off) 个" : " · 全部开着")
    }

    private func footer(_ g: String) -> String? {
        switch g {
        case "系统功能": return "关掉后这个功能照常运行，只是不推送。推给谁只在这里设（各功能页里那行「推给谁」也是改这里）。"
        case "空气": return "每个虚拟传感器、断线提醒、每日报告各自选推给谁。"
        case "自动化": return "只管规则里的推送，规则本身还会执行（要停规则到「自动化」里关）。"
        case "我的脚本": return "脚本照常跑，里面 push() 发的消息不再推。"
        case "定时任务": return "路由器上定时任务直接发的企业微信（摄像头视频、电饭锅等），推过一次才会出现在这里。"
        default: return nil
        }
    }

    private func toText(_ it: PushItem) -> String {
        if it.to.isEmpty { return "推给：没选（不推送）" }
        return "推给：" + it.to.map { id in chans.first { $0.id == id }?.name ?? id }.joined(separator: "、")
    }

    private func row(_ it: PushItem) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(it.label).font(.subheadline.weight(.semibold))
                    .foregroundStyle(it.on ? .primary : .secondary)
                if !it.desc.isEmpty {
                    Text(it.desc).font(.caption).foregroundStyle(.secondary)
                }
                Button { routing = it } label: {
                    HStack(spacing: 3) {
                        Text(toText(it)).lineLimit(1)
                        Image(systemName: "chevron.right").font(.system(size: 9, weight: .bold))
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(it.to.isEmpty ? Color.orange : Color.accentColor)
                }
                .buttonStyle(.plain)
                if let at = it.lastAt {
                    Text("最近 \(String(at.prefix(16)))" + (it.last.isEmpty ? "" : " · \(it.last)") + " · 共 \(it.count) 次")
                        .font(.caption2).foregroundStyle(.tertiary).lineLimit(1)
                }
            }
            Spacer()
            Toggle("", isOn: Binding(get: { it.on }, set: { v in Task { await toggle(it, v) } }))
                .labelsHidden()
        }
        .padding(.vertical, 10)
    }

    private var accountsCard: some View {
        CardSection(title: "推送账号", footer: "企业微信自建应用在路由器的 camera_config.py 里；Webhook（群机器人、Bark、钉钉、飞书……）在这里加。") {
            Button { showChannels = true } label: {
                HStack {
                    Label("企业微信应用 / Webhook", systemImage: "paperplane.fill")
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.secondary)
                }
                .padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private var transferCard: some View {
        CardSection(title: "导入导出", footer: "导出的文件里有企业微信的 Secret 和 Webhook 地址，只自己留着用（换路由器、重装时导回去）。导入、导出要连着家里 Wi-Fi。") {
            Button { Task { await doExport(copy: false) } } label: {
                Label("导出成文件", systemImage: "square.and.arrow.up").padding(.vertical, 12)
            }
            .disabled(busy)
            RowDivider()
            Button { Task { await doExport(copy: true) } } label: {
                Label("复制到剪贴板", systemImage: "doc.on.doc").padding(.vertical, 12)
            }
            .disabled(busy)
            RowDivider()
            Button { importing = true } label: {
                Label("从文件导入", systemImage: "square.and.arrow.down").padding(.vertical, 12)
            }
            .disabled(busy)
            RowDivider()
            Button {
                if let t = UIPasteboard.general.string, t.contains("rk_push") { pendingImport = t }
                else { toast = "剪贴板里没有导出的推送设置" }
            } label: {
                Label("从剪贴板导入", systemImage: "doc.on.clipboard").padding(.vertical, 12)
            }
            .disabled(busy)
        }
    }

    // MARK: - 请求

    private func load() async {
        guard api.isConnected else { return }
        loading = true
        defer { loading = false }
        do {
            let r = try await api.get("push.list", as: PushListResp.self)
            items = r.items
            chans = r.channels
        } catch {
            toast = error.localizedDescription.contains("不认识") ? "路由器端要更新到 13.4：打开路由管家会自动更新" : error.localizedDescription
        }
    }

    private func toggle(_ it: PushItem, _ on: Bool) async {
        if let i = items.firstIndex(where: { $0.key == it.key }) { items[i].on = on }
        do {
            _ = try await api.get("push.toggle", ["key": it.key, "on": on], as: EmptyResp.self)
            toast = on ? "「\(it.label)」推送已打开" : "「\(it.label)」推送已关闭"
        } catch {
            if let i = items.firstIndex(where: { $0.key == it.key }) { items[i].on = !on }
            toast = error.localizedDescription
        }
    }

    private func route(_ it: PushItem, _ to: [String]) async {
        do {
            _ = try await api.get("push.route", ["key": it.key, "to": to], as: EmptyResp.self)
            if let i = items.firstIndex(where: { $0.key == it.key }) { items[i].to = to }
            toast = to.isEmpty ? "「\(it.label)」不推送了（一个都没选）" : "「\(it.label)」改好了"
        } catch {
            toast = error.localizedDescription.contains("不认识") ? "路由器端要更新到 13.4：打开路由管家会自动更新" : error.localizedDescription
        }
    }

    private func doExport(copy: Bool) async {
        busy = true
        defer { busy = false }
        do {
            let r = try await api.lan("push.export", as: PushExportResp.self, timeout: 15)
            if copy {
                UIPasteboard.general.string = r.text
                toast = "已复制：\(r.summary)。里面有密钥，别乱贴"
            } else {
                exportDoc = PushExportFile(text: r.text)
                exporting = true
            }
        } catch {
            toast = error.localizedDescription
        }
    }

    private func doImport(_ text: String) async {
        pendingImport = nil
        busy = true
        defer { busy = false }
        do {
            let r = try await api.lan("push.import", ["data": text], as: MsgResp.self, timeout: 20)
            toast = r.msg
            await load()
        } catch {
            toast = error.localizedDescription
        }
    }
}


/// 选这个推送推给谁（可以多选）；一个都不选 = 用它原来的设置
struct PushRouteSheet: View {
    let item: PushItem
    let chans: [PushChan]
    let onSave: ([String]) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var picked: Set<String>

    init(item: PushItem, chans: [PushChan], onSave: @escaping ([String]) -> Void) {
        self.item = item
        self.chans = chans
        self.onSave = onSave
        _picked = State(initialValue: Set(item.to))
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(chans) { c in
                        Button {
                            if picked.contains(c.id) { picked.remove(c.id) } else { picked.insert(c.id) }
                        } label: {
                            HStack {
                                Text(c.name)
                                Spacer()
                                if picked.contains(c.id) { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
                            }
                        }
                        .foregroundStyle(.primary)
                    }
                } header: {
                    Text("推给（可以选多个）")
                } footer: {
                    Text(picked.isEmpty ? "一个都不选 = 不推送。" : "功能页里的「推给谁」和这里是同一个设置。")
                }
            }
            .navigationTitle(item.label)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        onSave(chans.map(\.id).filter { picked.contains($0) })
                        dismiss()
                    }
                }
            }
        }
    }
}

/// 功能页里的「推给谁」一行：和推送管理页是同一个设置，点开就改
struct PushToRow: View {
    @EnvironmentObject var api: RouterAPI
    let key: String
    var title = "推给谁"
    @State private var item: PushItem?
    @State private var chans: [PushChan] = []
    @State private var editing = false
    @State private var note: String?

    var body: some View {
        Button {
            if item != nil { editing = true }
        } label: {
            HStack {
                Text(title).foregroundStyle(.primary)
                Spacer()
                Text(summary).foregroundStyle(item?.to.isEmpty == true ? Color.orange : .secondary)
                    .lineLimit(1).truncationMode(.tail)
                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            }
        }
        .buttonStyle(.plain)
        .sheet(isPresented: $editing) {
            if let it = item {
                PushRouteSheet(item: it, chans: chans) { to in Task { await save(to) } }
                    .presentationDetents([.medium, .large])
            }
        }
        .task(id: api.connectGeneration) { await load() }
    }

    private var summary: String {
        if let n = note { return n }
        guard let it = item else { return "读取中…" }
        if it.to.isEmpty { return "没选，不推送" }
        return it.to.map { id in chans.first { $0.id == id }?.name ?? id }.joined(separator: "、")
    }

    private func load() async {
        guard api.isConnected else { return }
        do {
            let r = try await api.get("push.list", as: PushListResp.self)
            chans = r.channels
            item = r.items.first { $0.key == key }
            note = item == nil ? "保存后再选" : nil
        } catch {
            note = error.localizedDescription.contains("不认识") ? "路由器端要更新" : "读不到"
        }
    }

    private func save(_ to: [String]) async {
        do {
            _ = try await api.get("push.route", ["key": key, "to": to], as: EmptyResp.self)
            item?.to = to
        } catch {
            note = error.localizedDescription
        }
    }
}
