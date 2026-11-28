import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var draft = ConnSettings()
    @State private var loaded = false
    @State private var info: PingInfo?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    statusRow
                    if api.isConnected {
                        Button("断开") { api.disconnect() }
                    } else {
                        Button(api.status == .connecting ? "正在连接…" : "连接") {
                            saveAndConnect()
                        }
                        .disabled(api.status == .connecting)
                    }
                }

                Section {
                    TextField("例如 xxxx.ala.cn-hangzhou.emqxsl.cn", text: $draft.host)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    LabeledContent("端口") {
                        TextField("8883", text: $draft.port)
                            .keyboardType(.numberPad)
                            .multilineTextAlignment(.trailing)
                    }
                    TextField("用户名", text: $draft.username)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    SecureField("密码", text: $draft.password)
                } header: {
                    Text("MQTT 服务器（EMQX）")
                } footer: {
                    Text("跟路由器 task_trigger.py 里的 MQTT_HOST / MQTT_PORT / MQTT_USERNAME / MQTT_PASSWORD 填一样的。")
                }

                Section {
                    LabeledContent("路由器内网地址") {
                        TextField("192.168.31.2", text: $draft.lanHost)
                            .keyboardType(.numbersAndPunctuation)
                            .multilineTextAlignment(.trailing)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                } footer: {
                    Text("新建、修改、删除脚本时 App 直接连这个地址（端口 8089），只有在家里 Wi-Fi 下才连得上。")
                }

                Section {
                    SecureField("令牌", text: $draft.token)
                } header: {
                    Text("访问令牌")
                } footer: {
                    Text("就是 task_trigger.py 里的 HTTP_TOKEN（快捷指令用的那个）。路由器会校验它，不对就拒绝。")
                }

                if draft != api.settings {
                    Section {
                        Button("保存并重新连接") { saveAndConnect() }
                            .frame(maxWidth: .infinity)
                    }
                }

                Section {
                    NavigationLink {
                        CloudSettingsView()
                    } label: {
                        HStack(spacing: 12) {
                            IconTile(symbol: "icloud.fill", color: .cyan)
                            Text("云端兜底")
                        }
                    }
                    .disabled(!api.isConnected)
                } footer: {
                    Text("路由器没按时推送时，由 Cloudflare Worker 补发；路由器离线时提醒你。")
                }

                if let info {
                    Section("路由器") {
                        LabeledContent("时间", value: "\(info.time) \(info.weekday)")
                        LabeledContent("时区", value: info.zone)
                        LabeledContent("负载", value: info.load)
                        if let free = info.memFreeMb, let total = info.memTotalMb {
                            LabeledContent("可用内存", value: "\(free) / \(total) MB")
                        }
                        LabeledContent("路由器端版本", value: info.version)
                    }
                }

                Section {
                    LabeledContent("本机客户端 ID", value: api.clientID)
                    LabeledContent("App 版本",
                                   value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")
                } footer: {
                    Text("App 在前台时连接，退到后台自动断开，不耗电。定时规则由路由器执行，跟手机无关。")
                }
            }
            .navigationTitle("设置")
            .onAppear {
                if !loaded {
                    draft = api.settings
                    loaded = true
                }
            }
            .task(id: api.connectGeneration) {
                guard api.isConnected else { return }
                info = try? await api.get("ping", as: PingInfo.self)
            }
        }
    }

    @ViewBuilder
    private var statusRow: some View {
        HStack(spacing: 12) {
            switch api.status {
            case .connected:
                IconTile(symbol: "checkmark", color: .green)
                VStack(alignment: .leading, spacing: 2) {
                    Text("已连接").font(.headline)
                    Text(api.settings.host).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            case .connecting:
                IconTile(symbol: "ellipsis", color: .orange)
                Text("正在连接…").font(.headline)
                Spacer()
                ProgressView()
            case .idle:
                IconTile(symbol: "wifi.slash", color: .gray)
                Text("未连接").font(.headline)
            case .failed(let m):
                IconTile(symbol: "exclamationmark", color: .red)
                VStack(alignment: .leading, spacing: 2) {
                    Text("连接失败").font(.headline)
                    Text(m).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.vertical, 3)
    }

    private func saveAndConnect() {
        draft.host = draft.host.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.port = draft.port.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.lanHost = draft.lanHost.trimmingCharacters(in: .whitespacesAndNewlines)
        draft.save()
        api.settings = draft
        api.reconnect()
    }
}
