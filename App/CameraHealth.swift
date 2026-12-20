import SwiftUI
import UIKit

// MARK: - 数据

struct CamHealthResp: Decodable {
    var cfg: CamHealthCfg
    var cams: [CamHealthCam]
    var available: [CamAvail]?
    var channels: [Channel]?
    var running: Bool?
    var go2rtcOk: Bool?
    var lastRun: String?
    var msg: String?
    var done: Bool?
}

struct CamHealthCfg: Decodable {
    var on: Bool
    var interval: Int
    var autoFix: Bool
    var notifyFixed: Bool
    var remindH: Int
    var quiet: Bool
    var quietFrom: String
    var quietTo: String
    var go2rtc: String
    var channels: [String]
    var cams: [CamCfgItem]
    var hosts: [CamHostName]
}

struct CamCfgItem: Decodable, Hashable, Identifiable {
    var stream: String
    var name: String
    var on: Bool
    var id: String { stream }
}

struct CamHostName: Decodable, Hashable, Identifiable {
    var ip: String
    var name: String
    var id: String { ip }
}

struct CamHealthCam: Decodable, Identifiable {
    var stream: String
    var name: String
    var on: Bool
    var ok: Bool?
    var checked: String?
    var since: String?
    var problem: CamProblem?
    var nodes: [CamNode]
    var history: [CamEvent]
    var id: String { stream }
}

struct CamProblem: Decodable, Hashable {
    var kind: String
    var title: String
    var advice: String
    var err: String?
    var host: String?
    var base: String?
    var fix: String?
    var tried: String?
}

struct CamNode: Decodable, Hashable {
    var role: String          // mi / cam / g2r / transcode / homekit
    var host: String
    var detail: String
    var state: String         // ok / fail / down / skip
    var err: String
    var base: String?
}

struct CamEvent: Decodable, Hashable {
    var at: String
    var kind: String          // down / up / fixed
    var text: String
}

struct CamAvail: Decodable, Hashable {
    var stream: String
    var name: String
    var paired: Int
}

struct MiLoginResp: Decodable {
    var need: String?
    var image: String?
    var phone: String?
    var email: String?
    var msg: String?
    var done: Bool?
}

private extension CamHealthResp {
    var activeCams: [CamHealthCam] { cams.filter { $0.on } }
    var badCams: [CamHealthCam] { activeCams.filter { $0.ok == false } }
    var needsMiLogin: Bool { badCams.contains { $0.problem?.kind == "mi_auth" } }
}

private func camColor(_ c: CamHealthCam) -> Color {
    switch c.ok {
    case .some(true): return Theme.up
    case .some(false): return Theme.down
    default: return Color(white: 0.55)
    }
}

// MARK: - 任务页卡片

/// 任务页的摄像头体检卡片：每台摄像头好不好，坏了一眼看到原因
struct CameraHealthCard: View {
    @EnvironmentObject var api: RouterAPI
    @State private var r: CamHealthResp?
    @State private var hidden = false          // 路由器端太旧 / 没装 go2rtc 就不显示
    @State private var checking = false
    @State private var message: String?
    @State private var showLogin = false

    var body: some View {
        if !hidden {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 12) {
                    GradientIcon(symbol: headIcon, colors: (headColor, headColor.opacity(0.55)), size: 44)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("摄像头体检")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Text(headline)
                            .font(.title3.weight(.bold))
                            .foregroundStyle(r == nil ? Color.secondary : headColor)
                    }
                    Spacer()
                    Menu {
                        Button {
                            Task { await check() }
                        } label: { Label("立即体检", systemImage: "stethoscope") }
                        Button {
                            showLogin = true
                        } label: { Label("重新登录米家", systemImage: "person.badge.key.fill") }
                    } label: {
                        Group {
                            if checking { ProgressView() } else { Image(systemName: "ellipsis") }
                        }
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(.primary)
                        .frame(width: 34, height: 34)
                        .glassCapsule()
                    }
                    NavigationLink {
                        CameraHealthView()
                    } label: {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 15, weight: .bold))
                            .foregroundStyle(.primary)
                            .frame(width: 34, height: 34)
                            .glassCapsule()
                    }
                    .buttonStyle(.plain)
                }

                if let r, !r.activeCams.isEmpty {
                    VStack(spacing: 8) {
                        ForEach(r.activeCams) { c in row(c) }
                    }
                }

                if r?.needsMiLogin == true {
                    Button {
                        showLogin = true
                    } label: {
                        Label("重新登录米家", systemImage: "person.badge.key.fill")
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 10)
                            .foregroundStyle(Color.black.opacity(0.85))
                            .background(Theme.accent.gradient, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }

                if let foot {
                    Text(foot).font(.caption).foregroundStyle(.secondary)
                }
                if let message {
                    Text(message).font(.caption).foregroundStyle(Theme.accent)
                }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassCard(24)
            .sheet(isPresented: $showLogin) {
                MiLoginSheet { msg in
                    message = msg
                    Task { await load() }
                }
                .environmentObject(api)
            }
            .task(id: api.connectGeneration) {
                guard api.isConnected else { return }
                while !Task.isCancelled {
                    await load()
                    if hidden { return }
                    let busy = r?.running == true
                    try? await Task.sleep(nanoseconds: (busy ? 4 : 60) * 1_000_000_000)
                }
            }
        }
    }

    private var headColor: Color {
        guard let r else { return Color(white: 0.6) }
        if r.go2rtcOk == false { return Theme.down }
        if !r.badCams.isEmpty { return Theme.down }
        if r.activeCams.contains(where: { $0.ok == nil }) { return Color(white: 0.65) }
        return Theme.up
    }

    private var headIcon: String {
        guard let r else { return "video.fill" }
        if r.go2rtcOk == false || !r.badCams.isEmpty { return "video.slash.fill" }
        return "video.badge.checkmark"
    }

    private var headline: String {
        guard let r else { return "读取中…" }
        if checking || r.running == true { return "体检中…" }
        if r.go2rtcOk == false && r.activeCams.isEmpty { return "go2rtc 没在运行" }
        if r.activeCams.isEmpty { return "没有摄像头" }
        let bad = r.badCams.count
        if bad > 0 { return bad == r.activeCams.count && bad == 1 ? "看不了" : "\(bad) 台有问题" }
        if r.activeCams.allSatisfy({ $0.ok == nil }) { return "还没体检" }
        return "全部正常"
    }

    private var foot: String? {
        guard let r else { return nil }
        var parts: [String] = []
        if let t = r.lastRun, !t.isEmpty { parts.append("上次体检 " + shortTime(t)) }
        parts.append(r.cfg.on ? "每 \(r.cfg.interval) 分钟自动体检" : "自动体检已关")
        return parts.joined(separator: " · ")
    }

    private func row(_ c: CamHealthCam) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Circle().fill(camColor(c)).frame(width: 8, height: 8)
            Text(c.name).font(.subheadline.weight(.semibold))
            Spacer(minLength: 8)
            Text(c.ok == false ? (c.problem?.title ?? "有问题") : (c.ok == true ? "正常" : "还没体检"))
                .font(.subheadline)
                .foregroundStyle(c.ok == false ? Theme.down : .secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(Color.white.opacity(c.ok == false ? 0.10 : 0.05),
                    in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func load() async {
        do {
            r = try await api.get("camhealth.status", as: CamHealthResp.self, timeout: 20)
            if r?.go2rtcOk == false && (r?.cams.isEmpty ?? true) { hidden = true }
        } catch {
            let m = error.localizedDescription
            if m.contains("不认识的操作") { hidden = true }
        }
    }

    private func check() async {
        checking = true
        defer { checking = false }
        do {
            let res = try await api.get("camhealth.check", as: CamHealthResp.self, timeout: 180)
            r = res
            message = "体检完：" + (res.msg ?? "")
        } catch {
            message = error.localizedDescription
        }
    }
}

// MARK: - 详情页

struct CameraHealthView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var r: CamHealthResp?
    @State private var busy: String?            // 正在做的事
    @State private var message: String?
    @State private var messageOK = true
    @State private var showLogin = false
    @State private var confirmRestart: CamNode?

    var body: some View {
        Form {
            if let r {
                if r.go2rtcOk == false {
                    Section {
                        Label("路由器上的 go2rtc 连不上（\(r.cfg.go2rtc)）", systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(Theme.down)
                    } footer: {
                        Text("开着「自动修复」的话，下次体检会尝试重启 go2rtc 服务。")
                    }
                }
                ForEach(r.activeCams) { c in camSection(c) }
                if r.activeCams.isEmpty {
                    Section {
                        Text("没有要体检的摄像头。到「体检设置」里打开。").foregroundStyle(.secondary)
                    }
                }

                Section {
                    Button {
                        Task { await check() }
                    } label: {
                        HStack {
                            if busy == "check" { ProgressView() } else { Image(systemName: "stethoscope") }
                            Text(busy == "check" ? "体检中…" : "立即体检")
                        }
                    }
                    .disabled(busy != nil)
                    Button {
                        showLogin = true
                    } label: {
                        Label("重新登录米家", systemImage: "person.badge.key.fill")
                    }
                    .disabled(busy != nil)
                    NavigationLink {
                        CameraHealthSettingsView()
                    } label: {
                        Label("体检设置", systemImage: "gearshape.fill")
                    }
                } footer: {
                    Text("体检会让路由器临时当一次观众把画面打开，10~60 秒出结果；坏了会从米家那头往下一段段查，找出断在哪。")
                }

                if let message {
                    Section { Text(message).foregroundStyle(messageOK ? Theme.up : Theme.down) }
                }
            } else {
                Section {
                    if let message {
                        Text(message).foregroundStyle(Theme.down)
                    } else {
                        HStack { Spacer(); ProgressView(); Spacer() }
                    }
                }
            }
        }
        .glassList()
        .navigationTitle("摄像头体检")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .sheet(isPresented: $showLogin) {
            MiLoginSheet { msg in
                message = msg
                messageOK = !msg.contains("还有问题")
                Task { await load() }
            }
            .environmentObject(api)
        }
        .confirmationDialog("重启\(confirmRestart?.host ?? "")的 go2rtc？",
                            isPresented: Binding(get: { confirmRestart != nil },
                                                 set: { if !$0 { confirmRestart = nil } }),
                            titleVisibility: .visible) {
            Button("重启") {
                if let n = confirmRestart { Task { await restart(n) } }
            }
        } message: {
            Text("那台 go2rtc 上的摄像头会断几秒，家庭 App 里正在看的画面要重新打开。重启后会自动再体检一次。")
        }
    }

    @ViewBuilder
    private func camSection(_ c: CamHealthCam) -> some View {
        Section {
            HStack(spacing: 10) {
                Circle().fill(camColor(c)).frame(width: 10, height: 10)
                Text(c.ok == false ? "看不了" : (c.ok == true ? "正常" : "还没体检"))
                    .font(.headline)
                    .foregroundStyle(camColor(c))
                Spacer()
                if let s = c.since, !s.isEmpty, c.ok != nil {
                    Text("从 " + shortTime(s) + (c.ok == true ? " 起正常" : " 起"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            if !c.nodes.isEmpty {
                CamChainView(nodes: c.nodes)
                    .padding(.vertical, 4)
            }

            if let p = c.problem {
                VStack(alignment: .leading, spacing: 6) {
                    Text(p.title).font(.subheadline.weight(.bold)).foregroundStyle(Theme.down)
                    Text(p.advice).font(.subheadline)
                    if let t = p.tried, !t.isEmpty {
                        Text(t).font(.caption).foregroundStyle(.orange)
                    }
                    if let e = p.err, !e.isEmpty {
                        Text(e)
                            .font(.system(.caption2, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                }
                .padding(.vertical, 2)

                if p.kind == "mi_auth" {
                    Button {
                        showLogin = true
                    } label: {
                        Label("重新登录米家", systemImage: "person.badge.key.fill").font(.body.weight(.semibold))
                    }
                    .disabled(busy != nil)
                }
                ForEach(restartTargets(c), id: \.self) { n in
                    Button {
                        confirmRestart = n
                    } label: {
                        HStack {
                            if busy == n.base { ProgressView() } else { Image(systemName: "arrow.clockwise.circle") }
                            Text("重启\(n.host)的 go2rtc")
                        }
                    }
                    .disabled(busy != nil)
                }
            }

            if !c.history.isEmpty {
                DisclosureGroup("最近记录") {
                    ForEach(c.history, id: \.self) { e in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: e.kind == "down" ? "xmark.circle.fill" : (e.kind == "fixed" ? "wrench.and.screwdriver.fill" : "checkmark.circle.fill"))
                                .font(.caption)
                                .foregroundStyle(e.kind == "down" ? Theme.down : (e.kind == "fixed" ? Color.orange : Theme.up))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(e.text).font(.subheadline)
                                Text(shortTime(e.at)).font(.caption2).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        } header: {
            Text(c.name)
        } footer: {
            if let t = c.checked, !t.isEmpty {
                Text("上次体检 \(shortTime(t)) · go2rtc 里的流名 \(c.stream)")
            }
        }
    }

    /// 出问题那段所在的 go2rtc(去重),可以手动重启
    private func restartTargets(_ c: CamHealthCam) -> [CamNode] {
        guard c.ok == false else { return [] }
        var seen = Set<String>()
        var out: [CamNode] = []
        for n in c.nodes where (n.role == "g2r" || n.role == "transcode") && (n.state == "fail" || n.state == "down") {
            guard let b = n.base, !b.isEmpty, !seen.contains(b) else { continue }
            seen.insert(b)
            out.append(n)
        }
        if c.problem?.kind == "mi_auth", let b = c.problem?.base, !b.isEmpty, !seen.contains(b) {
            out.insert(CamNode(role: "g2r", host: c.problem?.host ?? "路由器", detail: "", state: "fail", err: "", base: b), at: 0)
        }
        return out
    }

    private func load() async {
        do {
            r = try await api.get("camhealth.status", as: CamHealthResp.self, timeout: 20)
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }

    private func check() async {
        busy = "check"
        defer { busy = nil }
        do {
            let res = try await api.get("camhealth.check", as: CamHealthResp.self, timeout: 180)
            r = res
            message = "体检完：" + (res.msg ?? "")
            messageOK = res.badCams.isEmpty
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }

    private func restart(_ n: CamNode) async {
        guard let b = n.base else { return }
        busy = b
        defer { busy = nil }
        do {
            let res = try await api.get("camhealth.restart", ["base": b], as: CamHealthResp.self, timeout: 200)
            r = res
            message = "已重启\(n.host)的 go2rtc。体检：" + (res.msg ?? "")
            messageOK = res.badCams.isEmpty
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }
}

/// 链路图：米家 → 路由器 → 电脑转码 → 路由器 → 家庭 App，每段一个状态
struct CamChainView: View {
    let nodes: [CamNode]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(nodes.enumerated()), id: \.offset) { i, n in
                HStack(alignment: .top, spacing: 10) {
                    VStack(spacing: 0) {
                        Image(systemName: icon(n))
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(.white)
                            .frame(width: 26, height: 26)
                            .background(color(n).gradient, in: Circle())
                        if i < nodes.count - 1 {
                            Rectangle()
                                .fill(Color.white.opacity(0.18))
                                .frame(width: 2)
                                .frame(minHeight: 14, maxHeight: .infinity)
                        }
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        HStack {
                            Text(title(n)).font(.subheadline.weight(.semibold))
                            Spacer()
                            Text(stateText(n)).font(.caption.weight(.semibold)).foregroundStyle(color(n))
                        }
                        if !sub(n).isEmpty {
                            Text(sub(n)).font(.caption).foregroundStyle(.secondary)
                        }
                        if !n.err.isEmpty {
                            Text(n.err)
                                .font(.system(.caption2, design: .monospaced))
                                .foregroundStyle(Theme.down.opacity(0.9))
                                .lineLimit(3)
                        }
                    }
                    .padding(.bottom, i < nodes.count - 1 ? 10 : 0)
                }
            }
        }
    }

    private func icon(_ n: CamNode) -> String {
        switch n.role {
        case "mi", "cam": return "video.fill"
        case "transcode": return "cpu"
        case "homekit": return "homekit"
        default: return "server.rack"
        }
    }

    private func color(_ n: CamNode) -> Color {
        switch n.state {
        case "ok": return Theme.up
        case "fail", "down": return Theme.down
        default: return Color(white: 0.45)
        }
    }

    private func stateText(_ n: CamNode) -> String {
        switch n.state {
        case "ok": return "正常"
        case "fail": return "出错"
        case "down": return "连不上"
        default: return "没查"
        }
    }

    private func title(_ n: CamNode) -> String {
        switch n.role {
        case "mi": return "小米摄像头（米家）"
        case "cam": return "摄像头"
        case "transcode": return "\(n.host) 转码"
        case "homekit": return "家庭 App"
        default: return "\(n.host) go2rtc"
        }
    }

    private func sub(_ n: CamNode) -> String {
        switch n.role {
        case "mi", "cam": return n.detail
        case "transcode": return "流 \(n.detail) · 转成 H.264"
        case "homekit": return ""
        default: return "流 \(n.detail)"
        }
    }
}

// MARK: - 重新登录米家

struct MiLoginSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    var onDone: (String) -> Void

    @State private var user = ""
    @State private var pass = ""
    @State private var code = ""
    @State private var need: String?            // captcha / verify
    @State private var image: UIImage?
    @State private var hint: String?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if need == nil {
                    Section {
                        TextField("小米 ID / 手机号 / 邮箱", text: $user)
                            .textContentType(.username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        SecureField("密码", text: $pass)
                            .textContentType(.password)
                    } footer: {
                        Text("账号建议直接填小米 ID（纯数字，米家 App「我的」页能看到）。密码只用这一次，路由器不保存；登录成功后路由器会重启 go2rtc 再体检一次。")
                    }
                } else {
                    Section {
                        if let image {
                            Image(uiImage: image)
                                .resizable()
                                .scaledToFit()
                                .frame(maxWidth: .infinity, maxHeight: 80)
                                .background(Color.white, in: RoundedRectangle(cornerRadius: 8))
                        }
                        TextField(need == "captcha" ? "图片里的字" : "收到的验证码", text: $code)
                            .textContentType(need == "verify" ? UITextContentType.oneTimeCode : nil)
                            .keyboardType(need == "verify" ? .numberPad : .asciiCapable)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } header: {
                        Text(hint ?? "")
                    }
                    Section {
                        Button("从头重新登录") {
                            need = nil
                            code = ""
                            image = nil
                            error = nil
                        }
                        .disabled(busy)
                    }
                }

                Section {
                    Button {
                        Task { await submit() }
                    } label: {
                        HStack {
                            if busy { ProgressView() }
                            Text(busy ? "登录中…（成功后要重启 go2rtc，约半分钟）" : (need == nil ? "登录" : "提交"))
                        }
                    }
                    .disabled(busy || (need == nil ? (user.trimmingCharacters(in: .whitespaces).isEmpty || pass.isEmpty) : code.isEmpty))
                }

                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle("重新登录米家")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }.disabled(busy)
                }
            }
        }
        .interactiveDismissDisabled(busy)
    }

    private func submit() async {
        busy = true
        defer { busy = false }
        error = nil
        let d: [String: Any]
        switch need {
        case "captcha": d = ["captcha": code.trimmingCharacters(in: .whitespaces)]
        case "verify": d = ["verify": code.trimmingCharacters(in: .whitespaces)]
        default: d = ["username": user.trimmingCharacters(in: .whitespaces), "password": pass]
        }
        do {
            let r = try await api.get("camhealth.mi_login", d, as: MiLoginResp.self, timeout: 200)
            if let n = r.need {
                need = n
                code = ""
                hint = r.msg
                image = r.image.flatMap { Data(base64Encoded: $0) }.flatMap { UIImage(data: $0) }
                return
            }
            pass = ""
            onDone(r.msg ?? "登录成功")
            dismiss()
        } catch {
            self.error = error.localizedDescription
            if self.error?.contains("从头") == true { need = nil }
        }
    }
}

// MARK: - 设置

struct CameraHealthSettingsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var loaded = false
    @State private var on = true
    @State private var interval = 10
    @State private var autoFix = true
    @State private var notifyFixed = true
    @State private var remindH = 24
    @State private var quiet = false
    @State private var quietFrom = "23:00"
    @State private var quietTo = "07:00"
    @State private var selected: [String] = []
    @State private var cams: [CamCfgItem] = []
    @State private var hosts: [CamHostName] = []
    @State private var channels: [Channel] = []
    @State private var saving = false
    @State private var testing = false
    @State private var message: String?
    @State private var messageOK = true

    var body: some View {
        Form {
            if loaded {
                Section {
                    Toggle("自动体检", isOn: $on)
                    Picker("多久一次", selection: $interval) {
                        ForEach([5, 10, 15, 30, 60], id: \.self) { Text("每 \($0) 分钟").tag($0) }
                    }
                    .disabled(!on)
                } footer: {
                    Text("路由器自己按时体检，手机关机也照常。第一次发现看不了会 1 分钟后再查一次，确认真坏了才推送。")
                }

                Section {
                    Toggle("自动修复", isOn: $autoFix)
                    Toggle("自动修好了也告诉我", isOn: $notifyFixed)
                        .disabled(!autoFix)
                    Picker("没修好时多久再提醒", selection: $remindH) {
                        Text("不再提醒").tag(0)
                        ForEach([6, 12, 24, 48], id: \.self) { Text("\($0) 小时").tag($0) }
                    }
                } footer: {
                    Text("米家登录过期：重启那台 go2rtc 刷新登录；电脑上转码失败：重启电脑上的 go2rtc；路由器上的 go2rtc 停了：重启服务。每次故障只自动修一次，修不好才推送叫你处理。")
                }

                Section {
                    if cams.isEmpty {
                        Text("go2rtc 里还没有导出到 HomeKit 的摄像头").foregroundStyle(.secondary)
                    }
                    ForEach($cams) { $c in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                TextField("名字", text: $c.name)
                                    .font(.body.weight(.semibold))
                                Text(c.stream).font(.caption2).foregroundStyle(.secondary)
                            }
                            Toggle("", isOn: $c.on).labelsHidden()
                        }
                    }
                } header: {
                    Text("体检哪几台")
                } footer: {
                    Text("默认是 go2rtc 导出到家庭 App 的那几路。名字只用在推送和这里，可以改成家庭 App 里的叫法。")
                }

                if !hosts.isEmpty {
                    Section {
                        ForEach($hosts) { $h in
                            HStack {
                                Text(h.ip).foregroundStyle(.secondary)
                                TextField("比如 Surface", text: $h.name)
                                    .multilineTextAlignment(.trailing)
                            }
                        }
                    } header: {
                        Text("链路上的电脑")
                    } footer: {
                        Text("不填就用路由器 DHCP 里的主机名。")
                    }
                }

                Section {
                    if channels.isEmpty {
                        Text("还没有推送渠道，先到「提醒」页右上角的「推送渠道」添加").foregroundStyle(.secondary)
                    }
                    ForEach(channels) { c in
                        Button {
                            if let i = selected.firstIndex(of: c.id) {
                                selected.remove(at: i)
                            } else {
                                selected.append(c.id)
                            }
                        } label: {
                            HStack(spacing: 10) {
                                let ic = ChannelIcon.of(c)
                                IconTile(symbol: ic.0, color: ic.1, size: 28)
                                Text(c.name).foregroundStyle(.primary)
                                Spacer()
                                Image(systemName: selected.contains(c.id) ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(selected.contains(c.id) ? Theme.accent : Color.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                } header: { Text("推到哪里") }

                Section {
                    Toggle("免打扰时段", isOn: $quiet)
                    if quiet {
                        DatePicker("从", selection: timeBinding($quietFrom), displayedComponents: .hourAndMinute)
                        DatePicker("到", selection: timeBinding($quietTo), displayedComponents: .hourAndMinute)
                    }
                } footer: {
                    Text("这段时间照样体检、自动修复，消息攒着等免打扰结束再一起发。")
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
                    .disabled(testing || selected.isEmpty)
                }

                if let message {
                    Section { Text(message).foregroundStyle(messageOK ? Theme.up : Theme.down) }
                }
            } else {
                Section {
                    if let message {
                        Text(message).foregroundStyle(Theme.down)
                    } else {
                        HStack { Spacer(); ProgressView(); Spacer() }
                    }
                }
            }
        }
        .glassList()
        .navigationTitle("体检设置")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if saving { ProgressView() } else {
                    Button("保存") { Task { await save() } }.disabled(!loaded)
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

    private func apply(_ r: CamHealthResp) {
        let c = r.cfg
        on = c.on
        interval = c.interval
        autoFix = c.autoFix
        notifyFixed = c.notifyFixed
        remindH = c.remindH
        quiet = c.quiet
        quietFrom = c.quietFrom
        quietTo = c.quietTo
        selected = c.channels
        var list = c.cams
        for a in r.available ?? [] where !list.contains(where: { $0.stream == a.stream }) {
            list.append(CamCfgItem(stream: a.stream, name: a.name, on: false))
        }
        cams = list
        hosts = c.hosts
        channels = r.channels ?? []
        loaded = true
    }

    private func load() async {
        do {
            apply(try await api.get("camhealth.status", as: CamHealthResp.self, timeout: 20))
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }

    private var payload: [String: Any] {
        [
            "on": on, "interval": interval, "auto_fix": autoFix, "notify_fixed": notifyFixed, "remind_h": remindH,
            "quiet": quiet, "quiet_from": quietFrom, "quiet_to": quietTo, "channels": selected,
            "cams": cams.map { ["stream": $0.stream, "name": $0.name, "on": $0.on] as [String: Any] },
            "hosts": hosts.map { ["ip": $0.ip, "name": $0.name] as [String: Any] },
        ]
    }

    private func save() async {
        saving = true
        defer { saving = false }
        do {
            apply(try await api.get("camhealth.save", payload, as: CamHealthResp.self, timeout: 20))
            message = "已保存"
            messageOK = true
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }

    private func test() async {
        testing = true
        defer { testing = false }
        do {
            _ = try await api.get("camhealth.save", payload, as: CamHealthResp.self, timeout: 20)   // 先保存再测
            message = try await api.get("camhealth.test", as: MsgResp.self, timeout: 25).msg
            messageOK = true
        } catch {
            message = error.localizedDescription
            messageOK = false
        }
    }
}
