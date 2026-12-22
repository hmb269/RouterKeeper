import SwiftUI
import UIKit
import WebKit

// MARK: - 小米账号登录凭据（passToken）
// 小爱念消息、厨房人体检测要用小米账号登录云端。passToken 失效时路由器会推送提醒，
// 在这里填新的（或在 App 里登录小米自动拿到），点「更新」就换上。走 MQTT，在外面也能更新。

struct MiKitchen: Decodable {
    var loaded: Bool?
    var did: Bool?
    var local: Bool?
    var ip: String?
}

struct MiLocal: Decodable {
    var on: Bool?
    var ready: Bool?
    var name: String?
    var ip: String?
    var okAt: String?
    var err: String?
}

struct MiStatus: Decodable {
    var state: String
    var at: String
    var err: String
    var source: String?
    var user: String
    var hasToken: Bool
    var channels: [String]
    var allChannels: [Channel]?
    var kitchen: MiKitchen?
    var local: MiLocal?
    var failopen: Bool?
    var autoSensorOff: Bool?
    var kitchenPoll: Int?
    var speakers: [String]?
    var msg: String?
    var auto: MiAuto?
}

struct MiAuto: Decodable {
    var saved: Bool
    var user: String
    var savedAt: String?
    var autoLogin: Bool?
    var busy: Bool?
    var waitingSms: Bool?
    var last: String?
    var lastAt: String?
    var topic: String?
}

struct MiSmsSetup: Decodable {
    var topic: String
    var key: String
    var payload: String
}

struct MiLoginView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: MiStatus?
    @State private var diagText: String?
    @State private var error: String?
    @State private var userId = ""
    @State private var passToken = ""
    @State private var deviceId = ""
    @State private var busy: String?
    @State private var toast: String?
    @State private var showWeb = false
    @State private var showHelp = false
    @State private var selected: [String] = []
    @State private var pwUser = ""
    @State private var pwPass = ""
    @State private var captchaImg: UIImage?
    @State private var captchaCode = ""
    @State private var verifyURL: URL?
    @State private var verifyHint = ""
    @State private var keepPw = true
    @State private var needSms = false
    @State private var smsCode = ""
    @State private var smsSetup: MiSmsSetup?

    var body: some View {
        Form {
            if let error, st == nil {
                Section { Text(error).foregroundStyle(.red) }
            }
            if let st {
                statusSection(st)
                routerLoginSection
                updateSection
                helpSection
                kitchenSection(st)
                localSection(st)
                channelSection(st)
            } else if error == nil {
                Section { HStack { ProgressView(); Text("读取中…").foregroundStyle(.secondary) } }
            }
        }
        .glassList()
        .navigationTitle("小米账号")
        .sheet(isPresented: Binding(get: { diagText != nil }, set: { if !$0 { diagText = nil } })) {
            MiDiagSheet(text: diagText ?? "")
        }
        .sheet(isPresented: Binding(get: { verifyURL != nil }, set: { if !$0 { verifyURL = nil } })) {
            NavigationStack {
                VStack(spacing: 0) {
                    Text(verifyHint.isEmpty ? "按页面提示验证身份（一般是收短信验证码）。页面显示验证成功后，点右上角「验证完成」" : verifyHint)
                        .font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity).padding(8)
                    if let u = verifyURL { MiPlainWeb(url: u) }
                }
                .navigationTitle("小米身份验证")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { verifyURL = nil } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(busy == "pw" ? "检查中…" : "验证完成") { Task { await pwFinish() } }.disabled(busy != nil)
                    }
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .task { await load() }
        .refreshable { await load() }
        .sheet(isPresented: $showWeb) {
            MiWebLoginSheet { uid, tok, did in
                userId = uid
                passToken = tok
                deviceId = did
                showWeb = false
                Task { await update() }
            }
        }
    }

    // MARK: 状态

    private func statusSection(_ s: MiStatus) -> some View {
        Section {
            HStack(spacing: 12) {
                let look = stateLook(s.state)
                Image(systemName: look.0).font(.title2).foregroundStyle(look.1).frame(width: 34)
                VStack(alignment: .leading, spacing: 3) {
                    Text(look.2).font(.headline)
                    Text(s.at.isEmpty ? "还没检查过" : "\(s.at) · \(s.source ?? "")")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if !s.user.isEmpty {
                    Text("账号 \(s.user)").font(.caption).foregroundStyle(.secondary)
                }
            }
            if s.state == "bad", !s.err.isEmpty {
                Text(s.err).font(.caption).foregroundStyle(.secondary).lineLimit(3)
            }
            Button {
                Task { await check() }
            } label: {
                Label(busy == "check" ? "正在检查…" : "现在检查一次", systemImage: "arrow.clockwise")
            }
            .disabled(busy != nil)
            Button {
                Task { await diag() }
            } label: {
                Label(busy == "diag" ? "正在诊断…（要十几秒）" : "诊断登录", systemImage: "stethoscope")
            }
            .disabled(busy != nil)
        } footer: {
            Text("路由器每 6 小时自己查一次；小爱或厨房检测一出现登录失败，也会马上推送提醒你（12 小时内只提醒一次）。\n「诊断登录」：路由器拿现在的凭据直接去小米登录一次，再附上最近的相关日志。登录老出问题时点它，把结果复制发给 Claude。结果里不含 passToken。")
        }
    }

    private func stateLook(_ s: String) -> (String, Color, String) {
        switch s {
        case "ok": return ("checkmark.seal.fill", .green, "登录正常")
        case "bad": return ("exclamationmark.triangle.fill", .red, "登录失效，需要换新的 passToken")
        default: return ("questionmark.circle", .secondary, "还不知道，点下面检查一次")
        }
    }

    // MARK: 更新

    // MARK: 让路由器自己登录

    private var routerLoginSection: some View {
        let auto = st?.auto
        let saved = auto?.saved == true
        return Group {
            Section {
                if saved, let a = auto {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("已记住：\(a.user)")
                        if let at = a.savedAt, !at.isEmpty { Text("记于 \(at)").font(.caption).foregroundStyle(.secondary) }
                        if let l = a.last, !l.isEmpty { Text("上次自动登录 \(a.lastAt ?? "")：\(l)").font(.caption).foregroundStyle(.secondary) }
                    }
                    Toggle("登录失效时自动重新登录", isOn: Binding(
                        get: { st?.auto?.autoLogin ?? true },
                        set: { v in Task { _ = try? await api.get("mi.auto_status", ["auto_login": v], as: MiAuto.self); await load() } }))
                    Button {
                        Task { await pwStart(saved: true) }
                    } label: {
                        Label(busy == "pw" ? "登录中…" : "用记住的账号重新登录", systemImage: "wifi.router")
                    }
                    .disabled(busy != nil)
                    Button(role: .destructive) {
                        Task {
                            do { _ = try await api.lan("mi.cred_clear", as: MiAuto.self); toast = "已删掉记住的账号密码"; await load() }
                            catch { toast = error.localizedDescription }
                        }
                    } label: { Label("删掉记住的账号密码", systemImage: "trash") }
                } else {
                    TextField("小米账号（手机号 / 邮箱 / 小米 ID）", text: $pwUser)
                        .textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("密码", text: $pwPass).textContentType(.password)
                    Toggle("记住账号密码（失效时自动重新登录）", isOn: $keepPw)
                }
                if let img = captchaImg {
                    HStack {
                        Image(uiImage: img).resizable().scaledToFit().frame(height: 44)
                        TextField("图里的字", text: $captchaCode).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                if !saved {
                    Button {
                        Task { await pwStart(saved: false) }
                    } label: {
                        Label(busy == "pw" ? "登录中…" : "让路由器登录", systemImage: "wifi.router")
                    }
                    .disabled(busy != nil || pwUser.isEmpty || pwPass.isEmpty || (captchaImg != nil && captchaCode.isEmpty))
                }
                if needSms || auto?.waitingSms == true {
                    TextField("短信验证码", text: $smsCode)
                        .keyboardType(.numberPad).textContentType(.oneTimeCode)
                    Button {
                        Task { await smsSubmit() }
                    } label: {
                        Label(busy == "sms" ? "提交中…" : "提交验证码", systemImage: "checkmark.shield")
                    }
                    .disabled(busy != nil || smsCode.count < 4)
                }
            } header: { Text("让路由器自己登录（推荐）") } footer: {
                Text(saved
                     ? "账号密码记在路由器上（只有 root 能读的文件里，做了混淆但不是加密）。登录失效时路由器会自己重新登录；小米要短信验证码的话，手机会收到短信，设好下面的快捷指令就能自动转给路由器，没设就在这里填。"
                     : "路由器用自己固定的设备号直接登录小米，拿到的凭据不会因为「换设备用」被作废。小米要验证身份时会给你手机发短信验证码，填到上面就行。勾上「记住账号密码」，以后登录失效路由器会自己重新登录。只能在家里 Wi-Fi 下用。")
            }
            smsShortcutSection(saved: saved)
        }
    }

    @ViewBuilder private func smsShortcutSection(saved: Bool) -> some View {
        Section {
            Button {
                Task {
                    do {
                        let r: MiSmsSetup
                        if let x = smsSetup { r = x } else { r = try await api.lan("mi.sms_setup", as: MiSmsSetup.self); smsSetup = r }
                        UIPasteboard.general.string = r.payload
                        toast = "已复制，粘到 payload 里，后面再插入「快捷指令输入」"
                    } catch { toast = error.localizedDescription }
                }
            } label: {
                Label(smsSetup.map { "复制口令：\($0.key)" } ?? "复制口令（要在家里 Wi-Fi）", systemImage: "doc.on.doc")
            }
            if saved {
                Button {
                    Task {
                        do { let r = try await api.get("mi.auto_test", as: MiPwResp.self); toast = r.msg; await load() }
                        catch { toast = error.localizedDescription }
                    }
                } label: { Label("现在试一次自动登录", systemImage: "arrow.clockwise") }
            }
        } header: { Text("快捷指令自动转发验证码") } footer: {
            Text("""
            设好后，自动重新登录要短信验证码时不用你动手：
            1. 快捷指令 → 自动化 → 新建 →「信息」，发件人留空，「信息包含」填「小米」，选「立即运行」。
            2. 动作加「获取 URL 内容」：地址 https://你的EMQX地址:8443/api/v5/publish，方法 POST，头部加 Authorization，值是 Basic 加空格加「App ID:App Secret」的 Base64（和看板倒计时用的一样）。
            3. 请求体选 JSON，三个字段：topic 填 \(smsSetup?.topic ?? "home/mi/sms")；qos 填数字 1；payload 选文本，先粘贴上面复制的口令，后面接着插入变量「快捷指令输入」（就是短信内容）。
            口令只能用来交验证码，而且路由器只在它自己发起登录、正在等验证码时才收。
            """)
        }
    }

    private func smsSubmit() async {
        busy = "sms"
        defer { busy = nil }
        do {
            let r = try await api.get("mi.sms_code", ["code": smsCode], as: MiPwResp.self, timeout: 60)
            handlePw(r)
        } catch { toast = error.localizedDescription }
    }

    private func pwStart(saved: Bool) async {
        busy = "pw"
        defer { busy = nil }
        var d: [String: Any] = saved ? ["saved": true]
            : ["user": pwUser.trimmingCharacters(in: .whitespaces), "password": pwPass, "remember": keepPw]
        if captchaImg != nil { d["captcha"] = captchaCode }
        do {
            let r = try await api.lan("mi.pw_start", d, as: MiPwResp.self, timeout: 60)
            handlePw(r)
        } catch { toast = error.localizedDescription }
    }

    private func pwFinish() async {
        busy = "pw"
        defer { busy = nil }
        do {
            let r = try await api.lan("mi.pw_finish", as: MiPwResp.self, timeout: 60)
            handlePw(r)
        } catch { verifyHint = error.localizedDescription }
    }

    private func handlePw(_ r: MiPwResp) {
        if r.done == true {
            verifyURL = nil; captchaImg = nil; captchaCode = ""; pwPass = ""; needSms = false; smsCode = ""
            toast = r.msg ?? "路由器自己登录成功"
            Task { await load() }
        } else if r.needSms == true {
            needSms = true; smsCode = ""; captchaImg = nil
            toast = r.msg
        } else if r.needVerify == true, let s = r.url, let u = URL(string: s) {
            captchaImg = nil; captchaCode = ""
            verifyHint = ""
            verifyURL = u
        } else if r.needCaptcha == true, let b = r.image, let data = Data(base64Encoded: b) {
            captchaImg = UIImage(data: data); captchaCode = ""
            toast = r.msg
        } else {
            toast = r.msg ?? "没成功，再试一次"
        }
    }

    private var updateSection: some View {
        Section {
            Button {
                showWeb = true
            } label: {
                Label("在 App 里登录小米，自动获取并更新", systemImage: "person.badge.key.fill")
            }
            .disabled(busy != nil)
            TextField("userId（一串数字）", text: $userId)
                .keyboardType(.numberPad)
                .font(.system(.body, design: .monospaced))
            TextField("passToken（V1: 开头）", text: $passToken, axis: .vertical)
                .lineLimit(2...5)
                .font(.system(.footnote, design: .monospaced))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button {
                Task { await update() }
            } label: {
                HStack {
                    if busy == "update" { ProgressView() }
                    Text(busy == "update" ? "正在试登录…" : "更新").bold()
                }
                .frame(maxWidth: .infinity)
            }
            .disabled(busy != nil || userId.isEmpty || passToken.isEmpty)
        } header: { Text("换新的登录凭据") } footer: {
            Text("路由器会先拿新的试登录，成功才换上；不成功就保持原样，不会把现在的弄坏。手机不在家里 Wi-Fi 也能更新。")
        }
    }

    // MARK: 说明

    private var helpSection: some View {
        Section {
            DisclosureGroup(isExpanded: $showHelp) {
                VStack(alignment: .leading, spacing: 12) {
                    helpBlock("方法一：用手机（最简单，推荐）", [
                        "点上面「在 App 里登录小米，自动获取并更新」。",
                        "在弹出的小米登录页里，用小爱那个小米账号登录。要验证码、短信就按提示做。",
                        "登录成功后 App 自动拿到 userId 和 passToken，并马上更新到路由器，什么都不用复制。",
                        "这个登录页用完就清空，不会在手机上留下小米的登录。",
                    ])
                    helpBlock("方法二：用电脑浏览器", [
                        "电脑用 Edge 或 Chrome 打开 account.xiaomi.com，登录小爱那个小米账号。",
                        "按 F12，点上方「应用程序」（Chrome 叫 Application），看不到就点 >> 展开。",
                        "左边点开「Cookie」→「https://account.xiaomi.com」。",
                        "右边找到 userId 和 passToken 两行，双击「值」那一格，Ctrl+C 复制。passToken 要整串复制。",
                        "把两个值发到手机（比如微信文件传输助手，用完删掉），粘贴到上面两个框里，点「更新」。",
                    ])
                    helpBlock("要注意", [
                        "passToken 相当于小米账号密码，别发给别人，也别贴到聊天里。",
                        "改小米密码、在小米账号里「退出所有设备」，passToken 都会失效，要按上面再拿一次。",
                    ])
                }
                .padding(.vertical, 6)
            } label: {
                Label("怎么拿 passToken", systemImage: "questionmark.circle")
            }
        }
    }

    private func helpBlock(_ title: String, _ lines: [String]) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.subheadline.weight(.semibold))
            ForEach(Array(lines.enumerated()), id: \.offset) { i, l in
                HStack(alignment: .top, spacing: 6) {
                    Text("\(i + 1).").font(.footnote).foregroundStyle(.secondary).frame(width: 18, alignment: .trailing)
                    Text(l).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    // MARK: 厨房传感器（「有人才念」靠它判断有没有人）

    @ViewBuilder
    private func kitchenSection(_ s: MiStatus) -> some View {
        if let k = s.kitchen, k.loaded == true, k.did == true {
            Section {
                HStack {
                    Text("厨房人体传感器")
                    Spacer()
                    if k.local == true {
                        Label("本地直连 \(k.ip ?? "")", systemImage: "checkmark.circle.fill")
                            .font(.subheadline).foregroundStyle(Theme.up)
                    } else {
                        Label("走小米云端", systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline).foregroundStyle(.orange)
                    }
                }
                if k.local != true {
                    Toggle("小米账号失效时临时改成「全部都念」", isOn: Binding(
                        get: { s.failopen ?? true },
                        set: { v in Task { await call("mi.save", ["failopen": v]) } }))
                    if s.autoSensorOff == true {
                        Label("现在是临时「全部都念」，登录恢复后自动改回「有人才念」", systemImage: "speaker.wave.3.fill")
                            .font(.caption).foregroundStyle(.orange)
                    }
                    Picker("什么时候去云端查", selection: Binding(
                        get: { s.kitchenPoll ?? 0 },
                        set: { v in Task { await call("mi.save", ["kitchen_poll": v]) } })) {
                        Text("来消息时才查（推荐）").tag(0)
                        ForEach([10, 20, 30, 60], id: \.self) { Text("每 \($0) 秒查一次").tag($0) }
                    }
                }
            } header: { Text("「有人才念」看的厨房传感器") } footer: {
                Text(k.local == true
                     ? "查厨房有没有人直接在家里问传感器，小米账号失效也不影响「有人才念」。"
                     : "这个传感器只能经过小米云端查有没有人：账号一失效就查不到，「有人才念」会一直当成没人。打开上面的开关，账号失效时自动改成「全部都念」，登录恢复后改回来，消息不会漏。\n查询方式：原来是每 2 秒查一次，一天 4 万多次，小米会当成异常把登录作废（passToken 一两天就失效）。现在默认「来消息时才查」：每来一条消息，先现查一次厨房有没有人再决定念不念，查到的就是那一刻的状态，不会漏，一天只查几十次；每条消息会晚大约半秒到一秒念。定时查是旧做法，只在「来消息时才查」用不了时再选。登录失效期间路由器会自动放慢到 5 分钟一次。")
            }
        }
    }

    // MARK: 音箱本地念

    private func localSection(_ s: MiStatus) -> some View {
        Section {
            let l = s.local
            Toggle("念文字先在家里直接发给音箱", isOn: Binding(
                get: { l?.on ?? true },
                set: { v in Task { await call("mi.local_save", ["on": v]) } }))
            if l?.ready == true {
                HStack {
                    Text(l?.name ?? "音箱")
                    Spacer()
                    Text(l?.ip ?? "").foregroundStyle(.secondary)
                }
                if let ok = l?.okAt, !ok.isEmpty {
                    Text("上次本地念成功：\(ok)").font(.caption).foregroundStyle(.secondary)
                }
                if let e = l?.err, !e.isEmpty {
                    Text("上次本地没念成：\(e)（已自动改走云端）").font(.caption).foregroundStyle(.secondary)
                }
            } else {
                Text("还没找到能本地念的音箱").foregroundStyle(.secondary)
            }
            Button {
                Task { await call("mi.local_test", ["text": "本地念测试"], busyKey: "ltest") }
            } label: { Label(busy == "ltest" ? "正在试…" : "让音箱本地念一句试试", systemImage: "speaker.wave.2.fill") }
                .disabled(busy != nil)
            Button {
                Task { await call("mi.local_detect", [:], busyKey: "ldetect") }
            } label: { Label(busy == "ldetect" ? "正在找…" : "重新查找音箱", systemImage: "magnifyingglass") }
                .disabled(busy != nil)
        } header: { Text("小爱念文字走本地") } footer: {
            Text("打开后，念文字（消息播报、在卡片里打字让它念）先在家里直接发给音箱，不经过小米云端，小米账号失效也照样念；本地不行会自动改走云端。喊话（播放录音）只能走云端。你在外面发文字也一样，路由器在家里替你发给音箱。")
        }
    }

    private func call(_ action: String, _ data: [String: Any], busyKey: String? = nil) async {
        if let busyKey { busy = busyKey }
        defer { if busyKey != nil { busy = nil } }
        do {
            let r = try await api.get(action, data, as: MiStatus.self, timeout: 40)
            apply(r)
            if let m = r.msg { toast = m }
        } catch { toast = error.localizedDescription }
    }

    // MARK: 提醒渠道

    private func channelSection(_ s: MiStatus) -> some View {
        Section {
            PushToRow(key: "milogin")
        } header: { Text("失效提醒推到哪里") } footer: { Text("和「设置 → 推送管理」里是同一个设置。") }
    }

    // MARK: 请求

    private func apply(_ r: MiStatus) {
        st = r
        selected = r.channels
        error = nil
    }

    private func load() async {
        do { apply(try await api.get("mi.status", as: MiStatus.self)) } catch { self.error = error.localizedDescription }
    }

    private func diag() async {
        busy = "diag"
        defer { busy = nil }
        do {
            let r = try await api.get("mi.diag", as: MiDiag.self, timeout: 90)
            diagText = r.text
        } catch { toast = error.localizedDescription }
    }

    private func check() async {
        busy = "check"
        defer { busy = nil }
        do {
            let r = try await api.get("mi.check", as: MiStatus.self, timeout: 45)
            apply(r)
            toast = r.msg
        } catch { toast = error.localizedDescription }
    }

    private func update() async {
        busy = "update"
        defer { busy = nil }
        var d: [String: Any] = ["user_id": userId.trimmingCharacters(in: .whitespacesAndNewlines),
                                "pass_token": passToken.trimmingCharacters(in: .whitespacesAndNewlines)]
        if !deviceId.isEmpty { d["device_id"] = deviceId }
        do {
            let r = try await api.get("mi.update", d, as: MiStatus.self, timeout: 60)
            apply(r)
            toast = r.msg
            passToken = ""
            deviceId = ""
        } catch { toast = error.localizedDescription }
    }

    private func saveChannels() async {
        do { apply(try await api.get("mi.save", ["channels": selected], as: MiStatus.self)) } catch { toast = error.localizedDescription }
    }
}

// MARK: - App 里登录小米，读出 passToken

struct MiWebLoginSheet: View {
    var onGot: (String, String, String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var hint = "用小爱那个小米账号登录。登录成功后页面会再跳几下，等它停稳几秒才自动关掉，别急着点取消"

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Text(hint).font(.footnote).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity).padding(8)
                MiWebView(onGot: { u, t, d in
                    hint = "拿到了，正在更新到路由器…"
                    onGot(u, t, d)
                })
            }
            .navigationTitle("登录小米")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
        }
    }
}

struct MiWebView: UIViewRepresentable {
    var onGot: (String, String, String) -> Void

    func makeCoordinator() -> Coord { Coord(onGot: onGot) }

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .nonPersistent()          // 用完就清空，不在手机上留小米登录
        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.navigationDelegate = context.coordinator
        context.coordinator.web = wv
        if let u = URL(string: "https://account.xiaomi.com/pass/serviceLogin?sid=micoapi&_locale=zh_CN") {
            wv.load(URLRequest(url: u))
        }
        context.coordinator.startPolling()
        return wv
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coord) { coordinator.stop() }

    final class Coord: NSObject, WKNavigationDelegate {
        let onGot: (String, String, String) -> Void
        weak var web: WKWebView?
        private var timer: Timer?
        private var done = false

        init(onGot: @escaping (String, String, String) -> Void) { self.onGot = onGot }

        func startPolling() {
            timer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in self?.look() }
        }

        func stop() { timer?.invalidate(); timer = nil }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { look() }

        private var lastTok = ""
        private var stableSince = Date()

        /// 登录成功后 account.xiaomi.com 会种下 passToken 和 userId 两个 cookie。
        /// 注意：刚登录时种下的 passToken 不是最终的——后面几步跳转小米还会换一个新的，旧的一分钟左右就作废。
        /// 所以要等页面跳转全部走完、passToken 连续 4 秒不再变化，才取最后那个。
        private func look() {
            guard !done, let wv = web, let store = web?.configuration.websiteDataStore.httpCookieStore else { return }
            let loading = wv.isLoading
            store.getAllCookies { [weak self] cookies in
                guard let self, !self.done else { return }
                let mine = cookies.filter { $0.domain.contains("xiaomi.com") }
                // 同名 cookie 可能有好几个（不同子域），取最新设的那个
                func val(_ n: String) -> String {
                    mine.filter { $0.name == n && !$0.value.isEmpty }
                        .sorted { ($0.properties?[.init("Created")] as? Double ?? 0) < ($1.properties?[.init("Created")] as? Double ?? 0) }
                        .last?.value ?? ""
                }
                let tok = val("passToken"), uid = val("userId")
                guard tok.hasPrefix("V1:"), !uid.isEmpty else { self.lastTok = ""; return }
                if tok != self.lastTok || loading {
                    self.lastTok = tok
                    self.stableSince = Date()
                    return
                }
                guard Date().timeIntervalSince(self.stableSince) >= 4 else { return }
                self.done = true
                self.stop()
                let did = val("deviceId")
                DispatchQueue.main.async { self.onGot(uid, tok, did) }
            }
        }
    }
}


struct MiDiag: Decodable { var text: String }

/// 诊断登录的结果：可以整段复制发给 Claude
struct MiDiagSheet: View {
    let text: String
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(text)
                    .font(.system(.caption, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding()
            }
            .navigationTitle("诊断结果")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(copied ? "已复制" : "复制") { UIPasteboard.general.string = text; copied = true }
                }
            }
        }
    }
}


struct MiPwResp: Decodable {
    var done: Bool?
    var needVerify: Bool?
    var url: String?
    var needCaptcha: Bool?
    var needSms: Bool?
    var image: String?
    var msg: String?
}

/// 小米身份验证页（不留登录记录）
struct MiPlainWeb: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .nonPersistent()
        let wv = WKWebView(frame: .zero, configuration: cfg)
        wv.load(URLRequest(url: url))
        return wv
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
