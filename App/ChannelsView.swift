import SwiftUI

/// 推送渠道：企业微信（读路由器 camera_config.py，只读）+ 多个 Webhook
struct ChannelsView: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @State private var channels: [Channel] = []
    @State private var editing: Channel?
    @State private var toast: String?
    @State private var testing: String?

    private var wecom: [Channel] { channels.filter { !$0.isWebhook } }
    private var hooks: [Channel] { channels.filter { $0.isWebhook } }

    var body: some View {
        NavigationStack {
            PageScroll(title: "推送", subtitle: api.isConnected ? "\(wecom.count) 个企业微信应用 · \(hooks.count) 个 Webhook" : "未连接") {
                HStack(spacing: 10) {
                    HeaderButton(symbol: "plus") { editing = Channel() }
                        .disabled(!api.isConnected)
                    HeaderButton(symbol: "xmark") { dismiss() }
                }
            } content: {
                if api.isConnected {
                    CardSection(title: "企业微信应用", footer: "读取路由器上 camera_config.py 里的配置，这里不能改（点「测试」发一条试试）。可以在「推送管理 → 导入」里换。") {
                        if wecom.isEmpty {
                            Text("没读到企业微信应用").foregroundStyle(.secondary).padding(.vertical, 12)
                        }
                        ForEach(Array(wecom.enumerated()), id: \.element.id) { i, c in
                            if i > 0 { RowDivider() }
                            row(c, subtitle: "企业微信自建应用")
                                .padding(.vertical, 10)
                        }
                    }
                    CardSection(title: "Webhook", footer: "支持企业微信群机器人、钉钉、飞书、Bark、Server酱和自定义接口，可以加任意多个。点一项编辑，长按删除。") {
                        if hooks.isEmpty {
                            Button { editing = Channel() } label: {
                                Label("添加 Webhook", systemImage: "plus.circle.fill")
                                    .padding(.vertical, 12)
                            }
                        }
                        ForEach(Array(hooks.enumerated()), id: \.element.id) { i, c in
                            if i > 0 { RowDivider() }
                            row(c, subtitle: hookSubtitle(c))
                                .padding(.vertical, 10)
                                .contentShape(Rectangle())
                                .onTapGesture { editing = c }
                                .contextMenu {
                                    Button { editing = c } label: { Label("编辑", systemImage: "pencil") }
                                    Button(role: .destructive) { Task { await delete(c) } } label: { Label("删除", systemImage: "trash") }
                                }
                        }
                    }
                } else {
                    GateCard()
                }
            }
            .refreshable { await load() }
            .sheet(item: $editing) { c in
                WebhookEditor(channel: c) { saved in
                    if let i = channels.firstIndex(where: { $0.id == saved.id }) {
                        channels[i] = saved
                    } else {
                        channels.append(saved)
                    }
                    toast = "已保存"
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

    private func hookSubtitle(_ c: Channel) -> String {
        let kind: String = c.kindName ?? c.kind ?? ""
        let off: Bool = !(c.enabled ?? true)
        return off ? kind + " · 已停用" : kind
    }

    @ViewBuilder
    private func row(_ c: Channel, subtitle: String) -> some View {
        let icon = ChannelIcon.of(c)
        HStack(spacing: 12) {
            GradientIcon(symbol: icon.0, colors: (icon.1, icon.1.opacity(0.55)), size: 36)
            VStack(alignment: .leading, spacing: 2) {
                Text(c.name).font(.subheadline.weight(.semibold))
                Text(subtitle).font(.caption).foregroundStyle(.secondary)
            }
            .opacity((c.enabled ?? true) ? 1 : 0.5)
            Spacer()
            if testing == c.id {
                ProgressView()
            } else {
                Button { Task { await test(c) } } label: {
                    Text("测试")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Color.white.opacity(0.10), in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func load() async {
        do {
            channels = try await api.get("channels.list", as: ChannelsResp.self).channels
        } catch {
            toast = error.localizedDescription
        }
    }

    private func test(_ c: Channel) async {
        testing = c.id
        defer { testing = nil }
        do {
            let r = try await api.get("channels.test", ["id": c.id], as: TestResp.self).results
            toast = r.first.map { $0.ok ? "✓ 已发送，去看看收到没" : "✗ \($0.msg)" } ?? "这个渠道已停用"
        } catch {
            toast = error.localizedDescription
        }
    }

    private func delete(_ c: Channel) async {
        do {
            _ = try await api.get("channels.delete", ["id": c.id], as: EmptyResp.self)
            channels.removeAll { $0.id == c.id }
        } catch {
            toast = error.localizedDescription
        }
    }
}

// MARK: - 编辑 Webhook

struct WebhookEditor: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss

    @State var channel: Channel
    let onSaved: (Channel) -> Void

    @State private var saving = false
    @State private var testing = false
    @State private var message: String?
    @State private var messageOK = false

    private var kind: WebhookKind { WebhookKind(rawValue: channel.kind ?? "") ?? .custom }
    private var isNew: Bool { channel.id.isEmpty }

    var body: some View {
        NavigationStack {
            Form {
            Group {
                Section {
                    TextField("名字，比如「家庭群」", text: str(\.name))
                    Picker("类型", selection: opt(\.kind, "wecom_bot")) {
                        ForEach(WebhookKind.allCases) { k in Text(k.title).tag(k.rawValue) }
                    }
                    Toggle("启用", isOn: Binding(get: { channel.enabled ?? true },
                                               set: { channel.enabled = $0 }))
                }

                Section {
                    TextField(kind.placeholder, text: opt(\.url, ""), axis: .vertical)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.callout)
                    if kind.needsSecret {
                        SecureField("加签密钥（没开加签就留空）", text: opt(\.secret, ""))
                    }
                } header: {
                    Text("地址")
                } footer: {
                    Text(kind.help)
                }

                if kind == .custom {
                    Section {
                        Picker("请求方式", selection: opt(\.method, "POST")) {
                            Text("POST").tag("POST")
                            Text("GET").tag("GET")
                        }
                        .pickerStyle(.segmented)
                        if channel.method != "GET" {
                            Picker("内容格式", selection: opt(\.contentType, "json")) {
                                Text("JSON").tag("json")
                                Text("表单").tag("form")
                                Text("纯文本").tag("text")
                            }
                            .pickerStyle(.segmented)
                            VStack(alignment: .leading, spacing: 4) {
                                Text("消息模板（留空用默认）").font(.caption).foregroundStyle(.secondary)
                                TextEditor(text: opt(\.body, ""))
                                    .font(.system(.callout, design: .monospaced))
                                    .textInputAutocapitalization(.never)
                                    .autocorrectionDisabled()
                                    .frame(minHeight: 90)
                            }
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            Text("请求头 JSON（可不填）").font(.caption).foregroundStyle(.secondary)
                            TextField("{\"Authorization\":\"Bearer xxx\"}", text: opt(\.headers, ""), axis: .vertical)
                                .font(.system(.callout, design: .monospaced))
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                    } header: {
                        Text("自定义请求")
                    } footer: {
                        Text("默认模板：JSON 为 {\"title\":\"{title}\",\"content\":\"{text}\"}，表单为 title={title}&content={text}。")
                    }
                }

                Section {
                    Button {
                        Task { await test() }
                    } label: {
                        HStack {
                            Text("发一条测试消息")
                            Spacer()
                            if testing { ProgressView() }
                        }
                    }
                    .disabled(testing || (channel.url ?? "").isEmpty)
                    if let message {
                        Text(message)
                            .font(.callout)
                            .foregroundStyle(messageOK ? Color.green : Color.red)
                    }
                } footer: {
                    Text("测试不用先保存，按当前填写的内容发送。")
                }
            }
            .listRowBackground(GlassRow())
        }
        .glassList()
            .navigationTitle(isNew ? "添加 Webhook" : "编辑 Webhook")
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
                            .disabled(channel.name.trimmingCharacters(in: .whitespaces).isEmpty
                                      || (channel.url ?? "").isEmpty)
                    }
                }
            }
        }
    }

    private func str(_ kp: WritableKeyPath<Channel, String>) -> Binding<String> {
        Binding(get: { channel[keyPath: kp] }, set: { channel[keyPath: kp] = $0 })
    }

    private func opt(_ kp: WritableKeyPath<Channel, String?>, _ def: String) -> Binding<String> {
        Binding(get: { channel[keyPath: kp] ?? def }, set: { channel[keyPath: kp] = $0 })
    }

    private var payload: Any {
        var c = channel
        c.url = c.url?.trimmingCharacters(in: .whitespacesAndNewlines)
        if c.kind == nil { c.kind = "wecom_bot" }
        return RouterAPI.object(c)
    }

    private func test() async {
        testing = true
        defer { testing = false }
        do {
            let r = try await api.get("channels.test", ["channel": payload], as: TestResp.self).results
            if let first = r.first {
                messageOK = first.ok
                message = first.ok ? "✓ 已发送，去看看收到没" : "✗ \(first.msg)"
            }
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            var saved = try await api.get("channels.save", ["channel": payload], as: ChannelResp.self).channel
            saved.type = "webhook"
            saved.kindName = WebhookKind(rawValue: saved.kind ?? "")?.title
            onSaved(saved)
            dismiss()
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }
}
