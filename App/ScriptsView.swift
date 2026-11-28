import SwiftUI
import UIKit

/// 代码编辑框：关掉智能引号、自动纠错、自动大写，等宽字体（SwiftUI 的 TextEditor 关不掉智能引号，会把 Python 的引号改坏）
struct CodeEditor: UIViewRepresentable {
    @Binding var text: String

    func makeUIView(context: Context) -> UITextView {
        let v = UITextView()
        v.font = UIFont.monospacedSystemFont(ofSize: 13, weight: .regular)
        v.autocorrectionType = .no
        v.autocapitalizationType = .none
        v.smartQuotesType = .no
        v.smartDashesType = .no
        v.smartInsertDeleteType = .no
        v.spellCheckingType = .no
        v.keyboardType = .asciiCapable
        v.backgroundColor = .secondarySystemBackground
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

    var body: some View {
        NavigationStack {
            ConnectionGate {
                List {
                    Section {
                        if scripts.isEmpty {
                            Text("还没有脚本。让 Claude 帮你写好，点右上角 ＋ 粘贴进来。")
                                .foregroundStyle(.secondary)
                        }
                        ForEach(scripts) { s in
                            NavigationLink(value: s) {
                                ScriptRow(script: s)
                            }
                        }
                    } footer: {
                        Text("新建、修改、删除脚本要连家里 Wi-Fi；运行在哪都行。保存后脚本会出现在「任务」里，也能在「自动化」里定时。")
                    }
                }
                .refreshable { await load() }
                .navigationDestination(for: ScriptMeta.self) { s in
                    ScriptDetailView(scriptID: s.id, onChange: { Task { await load() } })
                }
            }
            .navigationTitle("脚本")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { creating = true } label: { Image(systemName: "plus") }
                        .disabled(!api.isConnected)
                }
            }
            .sheet(isPresented: $creating) {
                ScriptEditor(meta: nil, code: ScriptEditor.template) { _ in
                    toast = "已保存"
                    Task { await load() }
                }
                .environmentObject(api)
            }
            .toast($toast)
        }
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            await load()
        }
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
        let result: String = rc == 0 ? "✓ 成功" : (rc == 124 ? "⏱ 超时" : "✗ 失败（\(rc)）")
        return result + " · " + shortTime(at)
    }

    private var statusColor: Color {
        if script.running == true { return .orange }
        guard script.lastAt != nil else { return .secondary }
        return script.lastRc == 0 ? .green : .red
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(script.name)
            if let d = script.desc, !d.isEmpty {
                Text(d).font(.caption).foregroundStyle(.secondary).lineLimit(2)
            }
            Text(status).font(.caption2).foregroundStyle(statusColor)
        }
        .padding(.vertical, 2)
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

    var body: some View {
        List {
            if let error {
                Text(error).foregroundStyle(.red)
            }
            if let d = detail {
                Section {
                    if let desc = d.script.desc, !desc.isEmpty {
                        Text(desc)
                    }
                    LabeledContent("限时", value: "\(d.script.timeout ?? 600) 秒")
                    LabeledContent("任务名", value: d.script.id)
                    if let u = d.script.updated {
                        LabeledContent("修改时间", value: shortTime(u))
                    }
                }

                Section {
                    Button {
                        Task { await run() }
                    } label: {
                        HStack {
                            Label(running ? "运行中…" : "运行", systemImage: "play.fill")
                            Spacer()
                            if running { ProgressView() }
                        }
                    }
                    .disabled(running)
                    Button {
                        editing = true
                    } label: {
                        Label("编辑", systemImage: "pencil")
                    }
                    Button(role: .destructive) {
                        confirmDelete = true
                    } label: {
                        Label("删除", systemImage: "trash")
                    }
                } footer: {
                    Text("编辑和删除要连家里 Wi-Fi。")
                }

                Section {
                    if output.isEmpty {
                        Text("还没有输出").foregroundStyle(.secondary)
                    }
                    ForEach(Array(output.enumerated()), id: \.offset) { _, line in
                        Text(line)
                            .font(.system(.caption, design: .monospaced))
                            .textSelection(.enabled)
                    }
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
        .navigationTitle(detail?.script.name ?? "脚本")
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
        .confirmationDialog("删除这个脚本？", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("删除", role: .destructive) { Task { await delete() } }
        } message: {
            Text("代码会备份到路由器的 backups 文件夹。用到它的自动化规则会失效。")
        }
        .toast($toast)
    }

    private func codeTitle(_ code: String) -> String {
        let n = code.components(separatedBy: "\n").count
        return "代码（" + String(n) + " 行）"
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

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("名字，比如「公网 IP 变化提醒」", text: $name)
                    TextField("说明（可不填）", text: $desc, axis: .vertical)
                    Stepper("限时 \(timeLabel)", value: $timeout, in: 10...7200, step: timeout < 120 ? 10 : 60)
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

                Section {
                    ForEach(allChannels) { c in
                        Button {
                            if channels.contains(c.id) { channels.removeAll { $0 == c.id } } else { channels.append(c.id) }
                        } label: {
                            HStack {
                                Text(c.name).foregroundStyle(.primary)
                                Spacer()
                                if channels.contains(c.id) { Image(systemName: "checkmark").foregroundStyle(.tint) }
                            }
                        }
                    }
                } header: {
                    Text("push() 默认推送到")
                }

                if let message {
                    Section {
                        Text(message)
                            .font(.callout)
                            .foregroundStyle(messageOK ? Color.green : Color.red)
                    }
                }
            }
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
