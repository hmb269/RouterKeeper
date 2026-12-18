import SwiftUI

/// 云端兜底设置：Worker 地址、密钥、企业微信替补、离线告警
struct CloudSettingsView: View {
    @EnvironmentObject var api: RouterAPI

    @State private var cfg: CloudConfig?
    @State private var channels: [Channel] = []
    @State private var status: CloudStatus?

    @State private var url = ""
    @State private var newKey = ""
    @State private var fallback = ""
    @State private var offlineEnabled = false
    @State private var offlineChannels: [String] = []
    @State private var offlineAfter = 70

    @State private var busy = false
    @State private var message: String?
    @State private var messageOK = true
    @State private var copied = false

    private var webhooks: [Channel] { channels.filter { $0.isWebhook } }

    var body: some View {
        Form {
            Group {
            Section {
                TextField("https://rk.你的域名.xyz", text: $url)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                HStack {
                    TextField(keyPlaceholder, text: $newKey)
                        .font(.system(.body, design: .monospaced))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button("生成") { newKey = Self.randomKey() }
                        .buttonStyle(.bordered)
                }
                if !newKey.isEmpty {
                    Button(copied ? "已复制" : "复制密钥（要粘贴到 Cloudflare 的 RK_KEY）") {
                        UIPasteboard.general.string = newKey
                        copied = true
                    }
                    .font(.callout)
                }
            } header: {
                Text("Cloudflare Worker")
            } footer: {
                Text("Worker 要绑你自己的域名，workers.dev 在国内经常连不上。密钥跟 Worker 环境变量 RK_KEY 填一样的。部署步骤见仓库里的 CLOUD.md。")
            }

            Section {
                Picker("替补 Webhook", selection: $fallback) {
                    Text("不用替补").tag("")
                    ForEach(webhooks) { w in Text(w.name).tag(w.id) }
                }
            } header: {
                Text("企业微信应用补发失败时")
            } footer: {
                Text("云端会先试着用企业微信应用发；如果被拦（比如「可信 IP」限制），就改发到这个 Webhook。")
            }

            Section {
                Toggle("路由器离线时提醒我", isOn: $offlineEnabled)
                if offlineEnabled {
                    Stepper("超过 \(offlineAfter) 分钟没心跳算离线", value: $offlineAfter, in: 70...360, step: 10)
                    ForEach(channels) { c in
                        Button {
                            if offlineChannels.contains(c.id) {
                                offlineChannels.removeAll { $0 == c.id }
                            } else {
                                offlineChannels.append(c.id)
                            }
                        } label: {
                            HStack {
                                Text(c.name).foregroundStyle(.primary)
                                Spacer()
                                if offlineChannels.contains(c.id) {
                                    Image(systemName: "checkmark").foregroundStyle(.tint)
                                }
                            }
                        }
                    }
                }
            } header: {
                Text("离线告警")
            } footer: {
                Text("路由器每小时向云端报一次平安（Cloudflare 免费版每天只能写 1000 次，报得太勤不够用），所以最快 70 分钟才算离线。恢复在线后也会通知一声。路由器没按时发的消息照样会按「补发延迟」补发，不受这个影响。")
            }

            Section {
                Button {
                    Task { await save() }
                } label: {
                    HStack {
                        Text("保存")
                        Spacer()
                        if busy { ProgressView() }
                    }
                }
                .disabled(busy)
                Button("测试连接并同步") { Task { await test() } }
                    .disabled(busy || !(cfg?.keySet ?? false) || (cfg?.url ?? "").isEmpty)
                if let message {
                    Text(message)
                        .font(.callout)
                        .foregroundStyle(messageOK ? Color.green : Color.red)
                }
            }

            if let cfg, cfg.keySet {
                Section("状态") {
                    LabeledContent("上次同步", value: cfg.lastSync.map(shortTime) ?? "还没有")
                    LabeledContent("上次心跳", value: cfg.lastBeat.map(shortTime) ?? "还没有")
                    if let a = cfg.lastAck, !a.isEmpty {
                        LabeledContent("上次打卡", value: shortTime(String(a.prefix(19))))
                    }
                    if let st = status {
                        LabeledContent("Worker 版本", value: (st.version?.isEmpty == false ? st.version! : "1.0"))
                        if st.outdated {
                            Text("云端 Worker 是旧版，最新是 \(st.latest ?? "")。路由器已经兼容旧版不会误报，但一天多个时间点的规则只有第一个时间有兜底，「指定日期」的规则没有兜底。有空按 CLOUD.md 把 cloud/worker.js 重新粘贴部署一次。")
                                .font(.caption).foregroundStyle(.orange)
                        }
                    }
                    if let n = cfg.pendingAcks, n > 0 {
                        LabeledContent("待重试的打卡", value: "\(n) 条")
                    }
                    if let e = cfg.lastError, !e.isEmpty {
                        Text(e).font(.caption).foregroundStyle(.orange)
                    }
                }
            }

            if let status, !status.log.isEmpty {
                Section("云端最近补发") {
                    ForEach(status.log) { l in
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(l.rule).font(.subheadline.weight(.medium))
                                Spacer()
                                Text(shortTime(l.at)).font(.caption).foregroundStyle(.secondary)
                            }
                            Text(l.summary).font(.caption).foregroundStyle(.secondary)
                            ForEach(l.results) { r in
                                Text(resultLine(r))
                                    .font(.caption2)
                                    .foregroundStyle(r.ok ? Color.green : Color.red)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
        }
            .listRowBackground(GlassRow())
        }
        .glassList()
        .navigationTitle("云端兜底")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private var keyPlaceholder: String {
        guard let cfg, cfg.keySet else { return "密钥" }
        return "密钥已设置（" + cfg.keyMasked + "），留空不改"
    }

    private func resultLine(_ r: CloudLogResult) -> String {
        let mark: String = r.ok ? "✓ " : "✗ "
        let tail: String = r.msg.isEmpty ? "" : "：" + r.msg
        return mark + r.name + tail
    }

    static func randomKey() -> String {
        let chars = Array("abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789")
        return String((0..<32).map { _ in chars.randomElement()! })
    }

    private func apply(_ c: CloudConfig) {
        cfg = c
        url = c.url
        fallback = c.fallback
        offlineEnabled = c.offlineEnabled
        offlineChannels = c.offlineChannels
        offlineAfter = min(max(c.offlineAfter, 70), 360)
    }

    private func load() async {
        do {
            let c = try await api.get("cloud.get", as: CloudConfig.self)
            apply(c)
            channels = (try? await api.get("channels.list", as: ChannelsResp.self).channels) ?? []
            if c.keySet && !c.url.isEmpty {
                status = try? await api.get("cloud.status", as: CloudStatus.self)
            }
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            let c = try await api.get("cloud.save", [
                "url": url,
                "key": newKey,
                "fallback": fallback,
                "offline_enabled": offlineEnabled,
                "offline_channels": offlineChannels,
                "offline_after": offlineAfter,
            ], as: CloudConfig.self)
            apply(c)
            messageOK = true
            message = newKey.isEmpty ? "已保存" : "已保存。记得把密钥复制到 Cloudflare 的 RK_KEY"
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }

    private func test() async {
        busy = true
        defer { busy = false }
        do {
            let r = try await api.get("cloud.test", as: MsgResp.self)
            messageOK = true
            message = r.msg
            await load()
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }
}
