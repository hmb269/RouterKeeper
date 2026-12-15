import SwiftUI

/// 空气 → 企业微信推送：超标提醒、断线提醒、每日报告、快捷指令查询
/// 这些都由路由器自己发，App 只是改设置
struct AirPushView: View {
    @EnvironmentObject var api: RouterAPI

    @State private var push: AirPush?
    @State private var chans: Set<String> = []
    @State private var alert = true
    @State private var recover = true
    @State private var offline = true
    @State private var daily = true
    @State private var dailyAt = AirPushView.time("07:30")
    @State private var nightFrom = AirPushView.time("22:00")
    @State private var busy = false
    @State private var err: String?
    @State private var toast: String?
    @State private var preview: String?

    private static func time(_ s: String) -> Date {
        let p = s.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: p.first ?? 7, minute: p.count > 1 ? p[1] : 0, second: 0, of: Date()) ?? Date()
    }

    private static func hhmm(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.hour, .minute], from: d)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    var body: some View {
        Form {
            if let err {
                Section { Text(err).foregroundStyle(.red) }
            }

            Section {
                if let all = push?.allChannels, !all.isEmpty {
                    ForEach(all) { c in
                        Button {
                            if chans.contains(c.id) { chans.remove(c.id) } else { chans.insert(c.id) }
                        } label: {
                            HStack {
                                Text(c.name).foregroundStyle(.primary)
                                Spacer()
                                if chans.contains(c.id) {
                                    Image(systemName: "checkmark").foregroundStyle(Color.accentColor)
                                }
                            }
                        }
                    }
                } else if push != nil {
                    Text("还没有推送渠道。先在「设置 → 推送渠道」里加一个。").foregroundStyle(.secondary).font(.callout)
                } else {
                    ProgressView()
                }
            } header: {
                Text("发到哪里")
            } footer: {
                Text("一个都不选 = 什么都不推送（快捷指令在家里查询还能直接看到文字）。")
            }

            Section {
                Toggle("超标提醒", isOn: $alert)
                if alert {
                    Toggle("恢复正常时也告诉我", isOn: $recover)
                }
                Toggle("断线提醒", isOn: $offline)
            } header: {
                Text("提醒")
            } footer: {
                Text("超标提醒：「虚拟传感器」里的规则一触发就推送，条件和持续时间跟着规则走；同一条规则 15 分钟内只提醒一次，免得来回跳刷屏。\n断线提醒：大金连续 10 分钟取不到数据就推送，连上了再告诉你。它开机偶尔会卡住，收到提醒拔电再插就好。")
            }

            Section {
                Toggle("每天早上发昨晚的报告", isOn: $daily)
                if daily {
                    DatePicker("几点发", selection: $dailyAt, displayedComponents: .hourAndMinute)
                    DatePicker("从前一天几点开始算", selection: $nightFrom, displayedComponents: .hourAndMinute)
                }
            } header: {
                Text("每日报告")
            } footer: {
                Text("内容：CO₂、PM2.5、TVOC 的平均和最高（带时间）、超标了多久，温度范围、湿度平均，夜里触发了哪些规则，再给一句建议。")
            }

            Section {
                Button {
                    Task { await save() }
                } label: {
                    HStack {
                        Spacer()
                        if busy { ProgressView() } else { Text("保存").bold() }
                        Spacer()
                    }
                }
                .disabled(busy || push == nil)
                Button {
                    Task { await test() }
                } label: {
                    Label("现在推一条试试", systemImage: "paperplane")
                }
                .disabled(busy || chans.isEmpty)
            } footer: {
                if let preview {
                    Text("推送内容：\n" + preview)
                }
            }

            if let p = push {
                shortcutSection(p)
            }
        }
        .navigationTitle("企业微信推送")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .task { await load() }
        .refreshable { await load() }
    }

    // MARK: 快捷指令

    private func lanURL(_ p: AirPush, push: Bool) -> String {
        let host = api.settings.lanHost.trimmingCharacters(in: .whitespaces)
        return "http://\(host.isEmpty ? "路由器地址" : host):\(p.port ?? 8088)\(p.path ?? "/board/air?k=")" + (push ? "&push=1" : "")
    }

    private func payload(_ p: AirPush) -> String {
        "{\"k\":\"\(p.key ?? "")\"}"
    }

    @ViewBuilder private func shortcutSection(_ p: AirPush) -> some View {
        Section {
            Button {
                UIPasteboard.general.string = lanURL(p, push: false)
                toast = "已复制，粘到快捷指令「获取 URL 内容」里"
            } label: {
                Label("复制在家查询地址（直接显示）", systemImage: "house")
            }
            Button {
                UIPasteboard.general.string = lanURL(p, push: true)
                toast = "已复制（会同时推送企业微信）"
            } label: {
                Label("复制在家查询地址（并推送）", systemImage: "paperplane")
            }
            Button {
                UIPasteboard.general.string = payload(p)
                toast = "已复制 payload"
            } label: {
                Label("复制在外面用的 payload（MQTT）", systemImage: "antenna.radiowaves.left.and.right")
            }
        } header: {
            Text("快捷指令随时查询")
        } footer: {
            Text("""
            在家（家里 Wi-Fi）：
            新建快捷指令，加「获取 URL 内容」，地址粘贴上面复制的「在家查询地址」，后面再加「显示结果」。运行就会直接显示现在的空气；用「并推送」那个地址还会同时发到企业微信。

            在外面（走 MQTT，到企业微信看结果）：
            「获取 URL 内容」→ 地址 https://你的EMQX地址:8443/api/v5/publish，方法 POST，头部加 Authorization，值是 Basic 加空格加「App ID:App Secret」的 Base64（和看板倒计时用的是同一个）。请求体选 JSON，三个字段：topic 填 \(p.topic ?? "home/air/report")，qos 填数字 1，payload 填文本，内容用上面「复制 payload」复制的。运行后几秒内企业微信就会收到。

            快捷指令起名「空气怎么样」，就能对 Siri 说「空气怎么样」。用的是看板口令，在看板设置里换了口令，这里也要重新复制。
            """)
        }
    }

    // MARK: 读写

    private func apply(_ p: AirPush) {
        push = p
        chans = Set(p.channels)
        alert = p.alert
        recover = p.recover
        offline = p.offline
        daily = p.daily
        dailyAt = Self.time(p.dailyAt)
        nightFrom = Self.time(p.nightFrom)
    }

    private func load() async {
        do {
            let st = try await api.get("air.status", ["virtual": true], as: AirStatus.self)
            if let p = st.push { apply(p) }
            err = nil
        } catch {
            err = error.localizedDescription
        }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        let order = (push?.allChannels ?? []).map(\.id).filter { chans.contains($0) }
        let body: [String: Any] = [
            "channels": order, "alert": alert, "recover": recover, "offline": offline,
            "daily": daily, "daily_at": Self.hhmm(dailyAt), "night_from": Self.hhmm(nightFrom),
        ]
        do {
            let st = try await api.get("air.save", ["push": body], as: AirStatus.self, timeout: 20)
            if let p = st.push { apply(p) }
            err = nil
            toast = "已保存"
        } catch {
            err = error.localizedDescription
        }
    }

    private struct Report: Decodable {
        struct R: Decodable { var name: String?; var ok: Bool; var msg: String? }
        var text: String
        var results: [R]?
    }

    private func test() async {
        await save()
        guard err == nil else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.get("air.report", ["push": true], as: Report.self, timeout: 25)
            preview = r.text
            let bad = (r.results ?? []).filter { !$0.ok }
            toast = bad.isEmpty ? "已推送，看看企业微信" : "推送失败：\(bad.first?.msg ?? "")"
        } catch {
            err = error.localizedDescription
        }
    }
}
