import SwiftUI

// MARK: - 被盗应急清单：路由器被人拿走后，按顺序把里面存过的账号密码都换掉。
// 不用连路由器就能看（这时候路由器已经不在了），勾选状态存在这台手机上。

private struct TheftItem: Identifiable {
    let id: String
    let title: String
    let why: String          // 泄露了会怎样
    let how: String          // 去哪里改
    var link: String? = nil
    var linkTitle: String? = nil
}

private struct TheftGroup: Identifiable {
    let id: String
    let title: String
    let items: [TheftItem]
}

private let theftGroups: [TheftGroup] = [
    TheftGroup(id: "first", title: "第一批：马上改（能直接控制你家、花你的钱）", items: [
        TheftItem(id: "mi", title: "小米账号",
                  why: "路由器里存着小米账号的登录凭证（passToken），拿到能控制米家设备：电饭锅、音箱、灯、摄像头。",
                  how: "改小米账号密码，所有旧的登录凭证都会失效。新路由器装好后，在 设置 → 小米账号 里填新的 passToken。",
                  link: "https://account.xiaomi.com", linkTitle: "打开小米账号"),
        TheftItem(id: "pppoe", title: "宽带拨号密码",
                  why: "路由器里明文存着宽带账号和密码，别人能拿去拨号上网。",
                  how: "打 10086 说要改宽带密码，或者在「中国移动」App 里改。新路由器填新密码。"),
        TheftItem(id: "wecom", title: "企业微信应用 Secret 和 Webhook",
                  why: "能冒充「小管家」给你和家人发消息，比如假的提醒、假链接。",
                  how: "企业微信管理后台 → 应用管理 → 点「我的」「周妞」这些应用 → Secret 点「重置」。群机器人的 Webhook 删掉重新建。新的填到 App「提醒」页右上角的「推送渠道」。",
                  link: "https://work.weixin.qq.com/wework_admin/frame", linkTitle: "打开企业微信后台"),
        TheftItem(id: "emqx", title: "EMQX 的 MQTT 账号密码",
                  why: "拿到就能在外网给你家路由器发指令：跑任务、开关音箱、查电饭锅、查谁在家。",
                  how: "EMQX 控制台 → 你的部署 → 访问控制 → 认证，把路由器用的账号删掉重建（或者改密码）。新的填到 App 的连接设置和新路由器的 task_trigger.py。",
                  link: "https://cloud.emqx.com", linkTitle: "打开 EMQX 控制台"),
        TheftItem(id: "token", title: "路由器 HTTP 令牌（HTTP_TOKEN）",
                  why: "App、快捷指令都靠这个令牌调用路由器。",
                  how: "新路由器的 task_trigger.py 里换一个新令牌，App 设置 → 令牌、还有快捷指令里用到的地方一起换。"),
    ]),
    TheftGroup(id: "second", title: "第二批：当天改", items: [
        TheftItem(id: "cloud", title: "Cloudflare 云端兜底密钥",
                  why: "能往你的 Worker 里塞假规则，让它发假提醒。",
                  how: "Cloudflare 后台 → Workers → 你的 Worker → 设置 → 变量，把密钥换掉；App 设置 → 云端兜底 里填新的。",
                  link: "https://dash.cloudflare.com", linkTitle: "打开 Cloudflare"),
        TheftItem(id: "airport", title: "机场订阅链接",
                  why: "订阅链接就是账号，别人能直接用你的流量。",
                  how: "到机场网站的用户中心点「重置订阅链接」，新链接在 App 的「代理」里填上。"),
        TheftItem(id: "camera", title: "摄像头账号和家庭 App 配对",
                  why: "路由器里存着摄像头的 RTSP 账号密码，能看你家实时画面。",
                  how: "在 TP-Link、米家这些摄像头自己的 App 里改设备密码；苹果「家庭」App 里把经路由器桥接的摄像头删掉，新路由器装好后重新配对。"),
        TheftItem(id: "esp32", title: "ESP32 在家检测",
                  why: "能看到家里谁在不在家。",
                  how: "打开 ESP32 的网页后台改管理密码；换了 Wi-Fi 密码后它也要重新配网。"),
        TheftItem(id: "scripts", title: "脚本里存的账号",
                  why: "比如 Emby 账号密码、贴吧 BDUSS、乐天这些登录凭证，都在脚本参数里。",
                  how: "Emby 改密码；贴吧在网页上「退出登录」让 BDUSS 失效再重新登录；其它脚本用到的网站都改一下密码。"),
    ]),
    TheftGroup(id: "third", title: "第三批：换新路由器时", items: [
        TheftItem(id: "wifi", title: "Wi-Fi 密码",
                  why: "路由器里明文存着 Wi-Fi 密码，别人在你家门口就能连进来。",
                  how: "新路由器换一个新 Wi-Fi 密码。音箱、摄像头、ESP32、iPad 看板、电视都要重新连。"),
        TheftItem(id: "root", title: "路由器后台密码",
                  why: "旧路由器上的 root 密码虽然不容易被反推出来，但如果别的地方也用了同一个密码，要一起改。",
                  how: "新路由器设一个新密码，别跟其它账号重复。"),
        TheftItem(id: "restore", title: "从备份恢复",
                  why: "自动化、脚本、推送渠道都在备份里，不用重新配。",
                  how: "新路由器装好 task_trigger 后，App 设置 → 从备份文件恢复。恢复完记得把上面换过的新密码、新令牌再填一遍（备份里是旧的）。"),
    ]),
]

struct TheftChecklistView: View {
    @AppStorage("theftChecked") private var checkedRaw = ""
    @State private var confirmReset = false

    private var checked: Set<String> { Set(checkedRaw.split(separator: ",").map(String.init)) }
    private var total: Int { theftGroups.reduce(0) { $0 + $1.items.count } }

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("已处理 \(checked.count) / \(total)").font(.headline)
                        Spacer()
                        if checked.count == total {
                            Label("全部换完了", systemImage: "checkmark.seal.fill").foregroundStyle(Theme.up).font(.subheadline.weight(.semibold))
                        }
                    }
                    ProgressView(value: Double(checked.count), total: Double(total)).tint(Theme.up)
                    Text("路由器被拿走的话，里面存的账号密码都能被读出来。按顺序把下面这些换掉，换完一项点一下打勾。这一页不用连路由器也能看。")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .padding(.vertical, 4)
            }

            ForEach(theftGroups) { g in
                Section {
                    ForEach(g.items) { it in row(it) }
                } header: {
                    Text(g.title).textCase(nil)
                }
            }

            Section {
                Button("清空勾选", role: .destructive) { confirmReset = true }
                    .disabled(checked.isEmpty)
            } footer: {
                Text("平时可以先做的：EMQX 给路由器单独建一个只能收发自己主题的账号；各处密码不要重复用；手机里的备份文件也含这些密码，别外传。")
            }
        }
        .listRowBackground(GlassRow())
        .glassList()
        .navigationTitle("被盗应急清单")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("把所有勾选清掉？", isPresented: $confirmReset, titleVisibility: .visible) {
            Button("清空", role: .destructive) { checkedRaw = "" }
        }
    }

    private func toggle(_ id: String) {
        var s = checked
        if s.contains(id) { s.remove(id) } else { s.insert(id) }
        checkedRaw = s.sorted().joined(separator: ",")
    }

    private func row(_ it: TheftItem) -> some View {
        let done = checked.contains(it.id)
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { toggle(it.id) }
            } label: {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: done ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(done ? Theme.up : Color.secondary)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(it.title)
                            .font(.subheadline.weight(.bold))
                            .strikethrough(done, color: .secondary)
                            .foregroundStyle(done ? .secondary : .primary)
                        Text(it.why).font(.caption).foregroundStyle(Theme.down.opacity(done ? 0.5 : 0.9))
                        Text(it.how).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if let l = it.link, let u = URL(string: l) {
                Link(destination: u) {
                    Label(it.linkTitle ?? "打开", systemImage: "arrow.up.right.square")
                        .font(.caption.weight(.semibold))
                }
                .padding(.leading, 34)
            }
        }
        .padding(.vertical, 4)
    }
}

/// 设置页入口
struct TheftEntryCard: View {
    @AppStorage("theftChecked") private var checkedRaw = ""

    var body: some View {
        CardSection(footer: "路由器被偷了、丢了，照着这份清单把里面存过的密码一项项换掉。") {
            NavigationLink {
                TheftChecklistView()
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "exclamationmark.shield.fill",
                                 colors: (Color(red: 1.0, green: 0.45, blue: 0.40), Color(red: 0.85, green: 0.25, blue: 0.35)),
                                 size: 34)
                    Text("被盗应急清单").font(.subheadline.weight(.semibold))
                    Spacer()
                    if !checkedRaw.isEmpty {
                        Text("已处理 \(checkedRaw.split(separator: ",").count) 项").font(.caption).foregroundStyle(.secondary)
                    }
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}
