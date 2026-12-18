import SwiftUI
import UIKit

/// 代码编辑框：关掉智能引号、自动纠错、自动大写，等宽字体（SwiftUI 的 TextEditor 关不掉智能引号，会把 Python 的引号改坏）
struct CodeEditor: UIViewRepresentable {
    @Binding var text: String

    func makeUIView(context: Context) -> UITextView {
        let v = UITextView()
        v.font = UIFont.monospacedSystemFont(ofSize: 13, weight: .regular)
        v.textColor = .white
        v.keyboardAppearance = .dark
        v.autocorrectionType = .no
        v.autocapitalizationType = .none
        v.smartQuotesType = .no
        v.smartDashesType = .no
        v.smartInsertDeleteType = .no
        v.spellCheckingType = .no
        v.keyboardType = .asciiCapable
        v.backgroundColor = UIColor.black.withAlphaComponent(0.35)
        v.layer.cornerRadius = 8
        v.textContainerInset = UIEdgeInsets(top: 10, left: 6, bottom: 10, right: 6)
        v.delegate = context.coordinator
        v.text = text
        return v
    }

    func updateUIView(_ v: UITextView, context: Context) {
        if v.text != text { v.text = text }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UITextViewDelegate {
        let parent: CodeEditor
        init(_ p: CodeEditor) { parent = p }
        func textViewDidChange(_ textView: UITextView) {
            parent.text = textView.text
        }
    }
}

// MARK: - 脚本列表

struct ScriptsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var scripts: [ScriptMeta] = []
    @State private var creating = false
    @State private var toast: String?
    @State private var deleting: ScriptMeta?

    var body: some View {
        NavigationStack {
            PageScroll(title: "脚本", subtitle: api.isConnected ? "\(scripts.count) 个脚本 · 改代码要连家里 Wi-Fi" : "未连接") {
                HeaderButton(symbol: "plus") { creating = true }
                    .disabled(!api.isConnected)
            } content: {
                if api.isConnected {
                    if scripts.isEmpty {
                        VStack(spacing: 12) {
                            GradientIcon(symbol: "chevron.left.forwardslash.chevron.right",
                                         colors: (TaskIcon.pair("sc_").1, TaskIcon.pair("sc_").2), size: 56)
                            Text("还没有脚本").font(.headline)
                            Text("让 Claude 帮你写好程序，点右上角 ＋ 粘贴进来")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 30)
                        .glassCard(24)
                    }
                    ForEach(scripts) { s in
                        SwipeDeleteRow(onDelete: { deleting = s }) {
                            NavigationLink(value: s) {
                                ScriptRow(script: s)
                            }
                            .buttonStyle(.plain)
                            .contextMenu {
                                Button(role: .destructive) { deleting = s } label: {
                                    Label("删除脚本", systemImage: "trash")
                                }
                            }
                        }
                    }
                    Text("新建、修改、删除脚本要连家里 Wi-Fi；运行在哪都行。可以在脚本里点「设置定时运行」。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 6)
                } else {
                    GateCard()
                }
            }
            .refreshable { await load() }
            .navigationDestination(for: ScriptMeta.self) { s in
                ScriptDetailView(scriptID: s.id, onChange: { Task { await load() } })
            }
            .sheet(isPresented: $creating) {
                ScriptEditor(meta: nil, code: ScriptEditor.template) { _ in
                    toast = "已保存"
                    Task { await load() }
                }
                .environmentObject(api)
            }
            .toast($toast)
            .confirmationDialog("删除「\(deleting?.name ?? "")」？", isPresented: Binding(
                get: { deleting != nil }, set: { if !$0 { deleting = nil } }
            ), titleVisibility: .visible) {
                Button("删除", role: .destructive) {
                    if let s = deleting { Task { await delete(s) } }
                }
            } message: {
                Text("要连家里 Wi-Fi。代码会备份在路由器 backups 里。")
            }
        }
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            await load()
        }
    }

    private func delete(_ s: ScriptMeta) async {
        do {
            _ = try await api.lan("scripts.delete", ["id": s.id], as: EmptyResp.self)
            withAnimation { scripts.removeAll { $0.id == s.id } }
            toast = "已删除「\(s.name)」"
        } catch {
            toast = error.localizedDescription
        }
        deleting = nil
    }

    private func load() async {
        do {
            scripts = try await api.get("scripts.list", as: ScriptsResp.self).scripts
        } catch {
            toast = error.localizedDescription
        }
    }
}

struct ScriptRow: View {
    let script: ScriptMeta

    private var status: String {
        if script.running == true { return "运行中…" }
        guard let at = script.lastAt else { return "还没运行过" }
        let rc = script.lastRc ?? -1
        let result: String = rc == 0 ? "成功" : (rc == 124 ? "超时" : (rc == 130 ? "已停止" : "失败（\(rc)）"))
        return result + " · " + shortTime(at)
    }

    private var statusColor: Color {
        if script.running == true { return .orange }
        guard script.lastAt != nil else { return Color.white.opacity(0.3) }
        return script.lastRc == 0 ? Theme.up : Theme.down
    }

    var body: some View {
        let icon = TaskIcon.pair("sc_")
        HStack(spacing: 14) {
            GradientIcon(symbol: icon.0, colors: (icon.1, icon.2), size: 42)
            VStack(alignment: .leading, spacing: 4) {
                Text(script.name)
                    .font(.headline)
                    .foregroundStyle(icon.1)
                if let d = script.desc, !d.isEmpty {
                    Text(d).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
                HStack(spacing: 5) {
                    Circle().fill(statusColor).frame(width: 6, height: 6)
                    Text(status).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .padding(16)
        .glassCard(22)
    }
}

// MARK: - 脚本详情：运行、看输出、看代码

struct ScriptDetailView: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss

    let scriptID: String
    let onChange: () -> Void

    @State private var detail: ScriptDetail?
    @State private var output: [String] = []
    @State private var running = false
    @State private var editing = false
    @State private var confirmDelete = false
    @State private var showCode = false
    @State private var toast: String?
    @State private var error: String?
    @State private var scheduling: Rule?
    @State private var stopping = false
    @State private var schedChannels: [Channel] = []
    @State private var schedTasks: [TaskItem] = []
    @State private var editingParam: ScriptParam?
    @State private var savingParam: String?

    var body: some View {
        List {
            Group {
            if let error {
                Text(error).foregroundStyle(.red)
            }
            if let d = detail {
                Section {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(alignment: .center, spacing: 14) {
                            GradientIcon(symbol: "chevron.left.forwardslash.chevron.right",
                                         colors: (TaskIcon.pair("sc_").1, TaskIcon.pair("sc_").2), size: 50)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(d.script.name)
                                    .font(.title3.weight(.bold))
                                    .lineLimit(2)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text((d.script.desc ?? "").isEmpty ? "自定义 Python 脚本" : d.script.desc!)
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            Spacer(minLength: 0)
                        }
                        HStack(spacing: 8) {
                            MiniStat(symbol: "timer", title: "限时", value: timeoutText(d.script.timeout ?? 600))
                            MiniStat(symbol: "globe", title: "网络",
                                     value: d.script.proxy == true ? "走代理" : "直连",
                                     tint: d.script.proxy == true ? Theme.accent : .primary)
                            MiniStat(symbol: "clock.arrow.circlepath", title: "上次",
                                     value: lastRunText(d.script), tint: lastRunColor(d.script))
                        }
                        if running {
                            HStack(spacing: 10) {
                                HStack(spacing: 8) {
                                    ProgressView()
                                    Text("运行中…")
                                }
                                .font(.headline)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 13)
                                .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                                Button {
                                    Task { await stop() }
                                } label: {
                                    HStack(spacing: 6) {
                                        if stopping { ProgressView().tint(.white) } else { Image(systemName: "stop.fill") }
                                        Text("停止")
                                    }
                                    .font(.headline)
                                    .padding(.horizontal, 22)
                                    .padding(.vertical, 13)
                                    .foregroundStyle(.white)
                                    .background(Theme.down.gradient, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                                }
                                .buttonStyle(.plain)
                                .disabled(stopping)
                            }
                        } else {
                            PrimaryButton(title: "运行") { Task { await run() } }
                        }
                    }
                    .padding(.vertical, 6)
                }

                if let params = d.params, !params.isEmpty {
                    Section {
                        ForEach(params) { p in
                            paramRow(p)
                        }
                    } header: {
                        Text("参数")
                    } footer: {
                        Text("改完直接生效，下次运行就用新值。在外面也能改。")
                    }
                }

                Section {
                    Button {
                        Task { await openSchedule(d.script) }
                    } label: {
                        Label("设置定时运行", systemImage: "alarm")
                    }
                    Button {
                        editing = true
                    } label: {
                        Label("编辑代码", systemImage: "pencil")
                    }
                    Button(role: .destructive) {
                        confirmDelete = true
                    } label: {
                        Label("删除脚本", systemImage: "trash")
                    }
                } footer: {
                    Text("编辑和删除要连家里 Wi-Fi。")
                }

                Section {
                    VStack(alignment: .leading, spacing: 3) {
                        if output.isEmpty {
                            Text("$ 还没有输出，点「运行」试试")
                                .foregroundStyle(Color.white.opacity(0.45))
                        }
                        ForEach(Array(output.enumerated()), id: \.offset) { _, line in
                            Text(line)
                                .foregroundStyle(lineColor(line))
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .font(.system(size: 12, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(.vertical, 6)
                    .listRowBackground(Theme.terminalBG)
                } header: {
                    HStack {
                        Text("上次运行输出")
                        Spacer()
                        if !output.isEmpty {
                            Button("复制") {
                                UIPasteboard.general.string = output.joined(separator: "\n")
                                toast = "已复制，可以发给 Claude 看"
                            }
                            .font(.caption)
                        }
                    }
                }

                Section {
                    DisclosureGroup(codeTitle(d.code), isExpanded: $showCode) {
                        Text(d.code)
                            .font(.system(.caption, design: .monospaced))
                            .textSelection(.enabled)
                    }
                }
            } else if error == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
            .listRowBackground(GlassRow())
        }
        .glassList()
        .navigationTitle("脚本详情")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .sheet(isPresented: $editing) {
            if let d = detail {
                ScriptEditor(meta: d.script, code: d.code) { _ in
                    toast = "已保存"
                    onChange()
                    Task { await load() }
                }
                .environmentObject(api)
            }
        }
        .sheet(item: $editingParam) { p in
            ParamEditSheet(param: p) { value in
                await saveParam(p, value)
            }
        }
        .sheet(item: $scheduling) { r in
            RuleEditor(rule: r, channels: schedChannels, tasks: schedTasks) { _ in
                toast = "已添加定时，在「自动化」里能看到"
            }
            .environmentObject(api)
        }
        .confirmationDialog("删除这个脚本？", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("删除", role: .destructive) { Task { await delete() } }
        } message: {
            Text("代码会备份到路由器的 backups 文件夹。用到它的自动化规则会失效。")
        }
        .toast($toast)
    }

    private func timeoutText(_ t: Int) -> String {
        t >= 60 && t % 60 == 0 ? "\(t / 60) 分钟" : "\(t) 秒"
    }

    private func lineColor(_ line: String) -> Color {
        if line.hasPrefix("▶") || line.hasPrefix("■") { return Color.white.opacity(0.5) }
        if line.hasPrefix("⏱") || line.hasPrefix("⏹") || line.contains("Traceback") || line.contains("Error") || line.contains("失败") { return Color(red: 1.0, green: 0.45, blue: 0.42) }
        if line.hasPrefix("[rk]") { return Color(red: 0.45, green: 0.82, blue: 1.0) }
        return Color(red: 0.86, green: 0.92, blue: 0.86)
    }

    private func openSchedule(_ s: ScriptMeta) async {
        schedChannels = (try? await api.get("channels.list", as: ChannelsResp.self).channels) ?? []
        schedTasks = (try? await api.get("tasks.list", as: TasksResp.self).tasks) ?? []
        var r = Rule()
        r.name = s.name
        r.action = "task"
        r.task = s.id
        r.notifyResult = false
        scheduling = r
    }

    private func codeTitle(_ code: String) -> String {
        let n = code.components(separatedBy: "\n").count
        return "代码（" + String(n) + " 行 · " + scriptID + "）"
    }

    private func lastRunText(_ m: ScriptMeta) -> String {
        if running { return "运行中" }
        guard m.lastAt != nil else { return "未运行" }
        switch m.lastRc ?? -1 {
        case 0: return "成功"
        case 124: return "超时"
        case 130: return "已停止"
        default: return "失败"
        }
    }

    private func lastRunColor(_ m: ScriptMeta) -> Color {
        if running { return .orange }
        guard m.lastAt != nil else { return .secondary }
        return m.lastRc == 0 ? Theme.up : Theme.down
    }

    @ViewBuilder private func paramRow(_ p: ScriptParam) -> some View {
        if p.type == "bool" {
            Toggle(isOn: Binding(
                get: { p.on == true },
                set: { v in
                    if let i = detail?.params?.firstIndex(where: { $0.name == p.name }) {
                        detail?.params?[i].on = v
                    }
                    Task { await saveParam(p, v) }
                }
            )) {
                Label {
                    Text(p.label).fixedSize(horizontal: false, vertical: true)
                } icon: { paramIcon(p) }
            }
            .disabled(savingParam == p.name)
        } else {
            Button {
                editingParam = p
            } label: {
                HStack(spacing: 10) {
                    // 名字在上、当前值在下，长了就换行，不截断
                    Label {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(p.label)
                                .foregroundStyle(.primary)
                                .fixedSize(horizontal: false, vertical: true)
                            Text(p.display)
                                .font(.subheadline)
                                .foregroundStyle(Theme.accent)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } icon: { paramIcon(p) }
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            }
        }
    }

    private func paramIcon(_ p: ScriptParam) -> some View {
        let sym: String
        switch p.type {
        case "bool": sym = "switch.2"
        case "list": sym = "list.bullet"
        case "int", "float": sym = "number"
        case "secret": sym = "key.fill"
        default: sym = "textformat"
        }
        return Image(systemName: sym).foregroundStyle(Theme.accent)
    }

    /// 返回错误信息；成功返回 nil
    @discardableResult
    private func saveParam(_ p: ScriptParam, _ value: Any) async -> String? {
        savingParam = p.name
        defer { savingParam = nil }
        do {
            let r = try await api.get("scripts.param_save", ["id": scriptID, "var": p.name, "value": value], as: ParamsResp.self)
            detail?.params = r.params
            if let i = detail?.params?.firstIndex(where: { $0.name == p.name }) {
                toast = "\(r.params[i].label) 已改为 \(r.params[i].display)"
            }
            if let d = try? await api.get("scripts.get", ["id": scriptID], as: ScriptDetail.self) {
                detail = d
            }
            return nil
        } catch {
            toast = error.localizedDescription
            if let d = try? await api.get("scripts.get", ["id": scriptID], as: ScriptDetail.self) {
                detail = d
            }
            return error.localizedDescription
        }
    }

    private func load() async {
        do {
            detail = try await api.get("scripts.get", ["id": scriptID], as: ScriptDetail.self)
            let lg = try await api.get("scripts.log", ["id": scriptID], as: ScriptLogResp.self)
            output = lg.lines
            running = lg.running
            error = nil
            if running { await follow() }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func run() async {
        do {
            _ = try await api.get("scripts.run", ["id": scriptID], as: MsgResp.self)
            running = true
            output = []
            try? await Task.sleep(nanoseconds: 800_000_000)
            await follow()
            onChange()
        } catch {
            toast = error.localizedDescription
        }
    }

    /// 运行中每 1.5 秒拉一次输出，直到结束
    private func follow() async {
        while !Task.isCancelled {
            if let lg = try? await api.get("scripts.log", ["id": scriptID], as: ScriptLogResp.self) {
                output = lg.lines
                running = lg.running
                if !lg.running { break }
            }
            try? await Task.sleep(nanoseconds: 1_500_000_000)
        }
    }

    private func stop() async {
        stopping = true
        defer { stopping = false }
        do {
            toast = try await api.get("scripts.stop", ["id": scriptID], as: MsgResp.self).msg
            try? await Task.sleep(nanoseconds: 600_000_000)
            if let lg = try? await api.get("scripts.log", ["id": scriptID], as: ScriptLogResp.self) {
                output = lg.lines
                running = lg.running
            }
            onChange()
        } catch {
            toast = error.localizedDescription
        }
    }

    private func delete() async {
        do {
            _ = try await api.lan("scripts.delete", ["id": scriptID], as: EmptyResp.self)
            onChange()
            dismiss()
        } catch {
            toast = error.localizedDescription
        }
    }
}

// MARK: - 新建 / 编辑

struct ScriptEditor: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss

    let meta: ScriptMeta?
    @State var code: String
    let onSaved: (ScriptMeta) -> Void

    @State private var name = ""
    @State private var desc = ""
    @State private var timeout = 600
    @State private var channels: [String] = []
    @State private var proxy = false
    @State private var allChannels: [Channel] = []
    @State private var loaded = false
    @State private var saving = false
    @State private var message: String?
    @State private var messageOK = true

    static let template = """
    from rk import push, load_state, save_state

    # 在这里写你的程序
    push("测试", "脚本运行成功")
    """

    // 代码里 push(..., to=...) 自己指定了收件人：默认渠道用不上，就不让人选
    private var selfRouted: Bool {
        code.range(of: #"\bpush\s*\((?:[^()]|\([^()]*\))*?\bto\s*="#, options: .regularExpression) != nil
    }

    var body: some View {
        NavigationStack {
            Form {
            Group {
                Section {
                    TextField("名字，比如「公网 IP 变化提醒」", text: $name)
                    TextField("说明（可不填）", text: $desc, axis: .vertical)
                    Stepper("限时 \(timeLabel)", value: $timeout, in: 10...7200, step: timeout < 120 ? 10 : 60)
                    Toggle(isOn: $proxy) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("走代理")
                            Text("访问国外网站（NBA、YouTube 等）时打开，用路由器上的 mihomo。推送不受影响，始终直连。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                Section {
                    HStack {
                        Button {
                            if let s = UIPasteboard.general.string, !s.isEmpty {
                                code = s
                                message = "已粘贴 \(s.count) 个字符"
                                messageOK = true
                            }
                        } label: {
                            Label("用剪贴板替换全部", systemImage: "doc.on.clipboard")
                        }
                        .buttonStyle(.bordered)
                        Spacer()
                        Button("检查语法") { Task { await check() } }
                            .buttonStyle(.bordered)
                    }
                    CodeEditor(text: $code)
                        .frame(minHeight: 320)
                        .listRowInsets(EdgeInsets(top: 8, leading: 8, bottom: 8, trailing: 8))
                } header: {
                    Text("代码（Python）")
                } footer: {
                    Text("推送用 push(\"标题\", \"内容\")，会发到下面选的渠道；也可以 push(..., to=[\"Bark\"]) 指定渠道名。跨次运行保存数据用 load_state() / save_state(dict)。")
                }

                if selfRouted {
                    Section {
                        Label("这个脚本在代码里自己指定了发给谁", systemImage: "arrow.triangle.branch")
                    } header: {
                        Text("脚本的推送发到")
                    } footer: {
                        Text("要改发给谁，到「脚本详情」里改它的参数（比如「…发到哪里」），这里不用选。")
                    }
                } else {
                Section {
                    ForEach(allChannels) { c in
                        Button {
                            if channels.contains(c.id) { channels.removeAll { $0 == c.id } } else { channels.append(c.id) }
                        } label: {
                            HStack {
                                IconTile(symbol: ChannelIcon.of(c).0, color: ChannelIcon.of(c).1, size: 26)
                                Text(c.name).foregroundStyle(.primary)
                                Spacer()
                                if channels.contains(c.id) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            }
                        }
                    }
                } header: {
                    Text("脚本的推送发到")
                } footer: {
                    Text("脚本里 push() 发的内容都到这里选的渠道。以后在「自动化」里给它设定时，不用再选推送。")
                }
                }

                if let message {
                    Section {
                        Text(message)
                            .font(.callout)
                            .foregroundStyle(messageOK ? Color.green : Color.red)
                    }
                }
            }
            .listRowBackground(GlassRow())
        }
        .glassList()
            .navigationTitle(meta == nil ? "新建脚本" : "编辑脚本")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("保存") { Task { await save() } }
                            .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
            }
            .task {
                guard !loaded else { return }
                loaded = true
                if let m = meta {
                    name = m.name
                    desc = m.desc ?? ""
                    timeout = m.timeout ?? 600
                    channels = m.channels ?? []
                    proxy = m.proxy ?? false
                }
                allChannels = (try? await api.get("channels.list", as: ChannelsResp.self).channels) ?? []
            }
        }
    }

    private var timeLabel: String {
        timeout >= 60 && timeout % 60 == 0 ? "\(timeout / 60) 分钟" : "\(timeout) 秒"
    }

    private func check() async {
        do {
            message = try await api.get("scripts.check", ["code": code], as: MsgResp.self).msg
            messageOK = true
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        var s: [String: Any] = [
            "name": name.trimmingCharacters(in: .whitespaces),
            "desc": desc,
            "code": code,
            "timeout": timeout,
            "channels": channels,
            "proxy": proxy,
        ]
        if let m = meta { s["id"] = m.id }
        do {
            let saved = try await api.lan("scripts.save", ["script": s], as: ScriptResp.self).script
            onSaved(saved)
            dismiss()
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }
}


// MARK: - 改一个脚本参数

struct ParamEditSheet: View {
    @Environment(\.dismiss) private var dismiss
    let param: ScriptParam
    let onSave: (Any) async -> String?

    @State private var text = ""
    @State private var items: [String] = []
    @State private var newItem = ""
    @State private var reveal = false
    @State private var saving = false
    @State private var error: String?
    @State private var loaded = false

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    if param.type == "list" {
                        if let opts = param.options, !opts.isEmpty {
                            Section {
                                LazyVGrid(columns: [GridItem(.adaptive(minimum: 76), spacing: 8)], spacing: 8) {
                                    ForEach(opts, id: \.self) { o in
                                        let on = items.contains(o)
                                        Button {
                                            withAnimation(.snappy) {
                                                if on { items.removeAll { $0 == o } } else { items.append(o) }
                                            }
                                        } label: {
                                            Text(o)
                                                .font(.subheadline.weight(on ? .semibold : .regular))
                                                .lineLimit(1)
                                                .minimumScaleFactor(0.8)
                                                .frame(maxWidth: .infinity)
                                                .padding(.vertical, 9)
                                                .foregroundStyle(on ? Color.black.opacity(0.85) : Color.primary)
                                                .background(on ? AnyShapeStyle(Theme.accent.gradient) : AnyShapeStyle(Color.white.opacity(0.08)),
                                                            in: Capsule())
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                                .padding(.vertical, 6)
                            } header: {
                                Text(param.label)
                            } footer: {
                                Text(items.isEmpty ? "点一下选中，再点一下取消。" : "已选：" + items.joined(separator: "、"))
                            }
                        }
                        Section {
                            // 每一项点进去就能直接改
                            ForEach(customIndices, id: \.self) { i in
                                HStack {
                                    TextField("", text: itemBinding(i), axis: .vertical)
                                        .textInputAutocapitalization(.never)
                                        .autocorrectionDisabled()
                                    Button {
                                        withAnimation { if i < items.count { items.remove(at: i) } }
                                    } label: {
                                        Image(systemName: "minus.circle.fill").foregroundStyle(Theme.down)
                                    }
                                    .buttonStyle(.borderless)
                                }
                            }
                            HStack(spacing: 10) {
                                TextField("输入后点「添加」", text: $newItem)
                                    .submitLabel(.done)
                                    .onSubmit(add)
                                Button("添加", action: add)
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)
                                    .disabled(newItem.trimmingCharacters(in: .whitespaces).isEmpty)
                            }
                        } header: {
                            Text((param.options ?? []).isEmpty ? param.label : "自己填")
                        } footer: {
                            Text("点某一项可以直接改。一次也可以添加多个，用逗号或顿号隔开。")
                        }
                    } else {
                        Section {
                            HStack {
                                if param.type == "secret" && !reveal {
                                    SecureField("输入新的值", text: $text)
                                } else {
                                    TextField(param.type == "secret" ? "输入新的值" : param.label, text: $text, axis: .vertical)
                                        .keyboardType(param.type == "int" ? .numberPad : param.type == "float" ? .decimalPad : .default)
                                }
                                if param.type == "secret" {
                                    Button { reveal.toggle() } label: {
                                        Image(systemName: reveal ? "eye.slash" : "eye")
                                    }
                                    .buttonStyle(.borderless)
                                }
                            }
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        } header: {
                            Text(param.label)
                        } footer: {
                            if param.type == "secret" { Text("出于安全，App 不显示原来的值，直接填新的。") }
                        }
                    }
                    if let error {
                        Section { Text(error).foregroundStyle(Theme.down) }
                    }
                }
                .listRowBackground(GlassRow())
            }
            .glassList()
            .navigationTitle(param.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("保存") { Task { await save() } }
                            .disabled(param.type == "secret" && text.isEmpty)
                    }
                }
            }
            .onAppear {
                guard !loaded else { return }
                loaded = true
                items = param.items ?? []
                if param.type != "secret" { text = param.value ?? "" }
            }
        }
        .presentationDetents((param.options ?? []).isEmpty ? [.medium, .large] : [.large])
    }

    /// 不在点选按钮里的那些项（自己填的），按在 items 里的位置
    private var customIndices: [Int] {
        let opts = param.options ?? []
        return items.indices.filter { !opts.contains(items[$0]) }
    }

    private func itemBinding(_ i: Int) -> Binding<String> {
        Binding(
            get: { i < items.count ? items[i] : "" },
            set: { if i < items.count { items[i] = $0.replacingOccurrences(of: "\n", with: " ") } }
        )
    }

    private func add() {
        let parts = newItem
            .components(separatedBy: CharacterSet(charactersIn: ",，、"))
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && !items.contains($0) }
        withAnimation { items.append(contentsOf: parts) }
        newItem = ""
    }

    private func save() async {
        if !newItem.trimmingCharacters(in: .whitespaces).isEmpty { add() }
        saving = true
        defer { saving = false }
        let value: Any = param.type == "list" ? items : text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let err = await onSave(value) {
            error = err
        } else {
            dismiss()
        }
    }
}


/// 详情页头部的小信息块：图标 + 小标题 + 值，三个等宽
struct MiniStat: View {
    let symbol: String
    let title: String
    let value: String
    var tint: Color = .primary

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 10, weight: .semibold))
                Text(title).font(.caption2.weight(.medium))
            }
            .foregroundStyle(.secondary)
            Text(value)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(tint)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}
