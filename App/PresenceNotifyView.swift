import SwiftUI

/// 到家 / 出门通知设置：路由器每 15 秒看一次 ESP32，有人进出就推送、记到「最近动态」
struct PresenceNotifyView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var n: PresenceNotify?
    @State private var channels: [Channel] = []
    @State private var saving = false
    @State private var testing = false
    @State private var message: String?
    @State private var messageOK = true

    var body: some View {
        Form {
            if let n = Binding($n) {
                Section {
                    Toggle("打开通知", isOn: n.on)
                } footer: {
                    Text("路由器每 15 秒问一次 ESP32，谁到家、谁出门了就按下面的设置推送。不管开不开，都会记到「最近动态」里。")
                }

                Group {
                    Section("什么时候推") {
                        Toggle("有人到家", isOn: n.arrive)
                        Toggle("有人出门", isOn: n.leave)
                        Toggle("家里没人了", isOn: n.nobody)
                    }

                    Section {
                        if channels.isEmpty {
                            Text("还没有推送渠道，先到「提醒」页右上角的「推送渠道」添加").foregroundStyle(.secondary)
                        }
                        ForEach(channels) { c in
                            Button {
                                if let i = n.wrappedValue.channels.firstIndex(of: c.id) {
                                    n.wrappedValue.channels.remove(at: i)
                                } else {
                                    n.wrappedValue.channels.append(c.id)
                                }
                            } label: {
                                HStack(spacing: 10) {
                                    let ic = ChannelIcon.of(c)
                                    IconTile(symbol: ic.0, color: ic.1, size: 28)
                                    Text(c.name).foregroundStyle(.primary)
                                    Spacer()
                                    if n.wrappedValue.channels.contains(c.id) {
                                        Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.accent)
                                    } else {
                                        Image(systemName: "circle").foregroundStyle(.tertiary)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    } header: { Text("推到哪里") }

                    Section {
                        Toggle("到家时让小爱念「xx 回来了」", isOn: n.speakArrive)
                    } footer: {
                        Text("跟着小爱音箱总开关走：总开关关着就不念。")
                    }

                    Section {
                        Toggle("免打扰时段", isOn: n.quiet)
                        if n.wrappedValue.quiet {
                            DatePicker("从", selection: timeBinding(n.quietFrom), displayedComponents: .hourAndMinute)
                            DatePicker("到", selection: timeBinding(n.quietTo), displayedComponents: .hourAndMinute)
                        }
                    } footer: {
                        Text("这段时间里不推送也不念，只记到「最近动态」。可以跨零点，比如 23:00 到 07:00。")
                    }

                    Section {
                        Button {
                            Task { await test() }
                        } label: {
                            HStack {
                                if testing { ProgressView() } else { Image(systemName: "paperplane.fill") }
                                Text("发一条测试")
                            }
                        }
                        .disabled(testing || n.wrappedValue.channels.isEmpty)
                    }
                }
                .disabled(!n.wrappedValue.on)

                if let message {
                    Section { Text(message).foregroundStyle(messageOK ? Theme.up : Theme.down) }
                }
            } else {
                Section {
                    HStack { Spacer(); ProgressView(); Spacer() }
                }
            }
        }
        .glassList()
        .navigationTitle("到家 / 出门通知")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if saving { ProgressView() } else {
                    Button("保存") { Task { await save() } }.disabled(n == nil)
                }
            }
        }
        .task { await load() }
    }

    private static let fmt: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f
    }()

    private func timeBinding(_ s: Binding<String>) -> Binding<Date> {
        Binding(
            get: { Self.fmt.date(from: s.wrappedValue) ?? Self.fmt.date(from: "23:00")! },
            set: { s.wrappedValue = Self.fmt.string(from: $0) }
        )
    }

    private func load() async {
        do {
            let r = try await api.get("presence.notify", as: PresenceNotifyResp.self)
            n = r.notify
            channels = r.channels
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }

    private func payload(_ n: PresenceNotify) -> [String: Any] {
        ["save": true, "on": n.on, "arrive": n.arrive, "leave": n.leave, "nobody": n.nobody,
         "speak_arrive": n.speakArrive, "quiet": n.quiet, "quiet_from": n.quietFrom, "quiet_to": n.quietTo,
         "channels": n.channels]
    }

    private func save() async {
        guard let n else { return }
        saving = true
        defer { saving = false }
        do {
            let r = try await api.get("presence.notify", payload(n), as: PresenceNotifyResp.self)
            self.n = r.notify
            message = "已保存"
            messageOK = true
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }

    private func test() async {
        guard let n else { return }
        testing = true
        defer { testing = false }
        do {
            _ = try await api.get("presence.notify", payload(n), as: PresenceNotifyResp.self)   // 先保存再测
            message = try await api.get("presence.notify_test", as: MsgResp.self, timeout: 25).msg
            messageOK = true
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }
}
