import SwiftUI
import WebKit
import Speech
import AVFoundation

// MARK: - 「提醒」页：路由器上跑的定时提醒（和线上 tixing 同一套网页），App 里直接管理
// 网页请求都经路由管家（在家走内网，在外走 MQTT）转给路由器上的提醒程序，所以在外面也能用。
// 推送渠道（企业微信应用 / Webhook）移到右上角菜单里。

struct TixingStatus: Decodable {
    struct Job: Decodable { var running: Bool; var pct: Int; var log: [String]; var err: String }
    var node: Bool
    var nodeVersion: String
    var installed: Bool
    var version: String
    var running: Bool
    var port: Int
    var adminPassword: String
    var pub: String
    var job: Job
}

/// App 里带的路由器版提醒程序（tixing/local/ 下由 build.py 生成）
enum BundledTixing {
    static func text(_ name: String) -> String? {
        guard let u = Bundle.main.url(forResource: name, withExtension: "mjs") else { return nil }
        return try? String(contentsOf: u, encoding: .utf8)
    }
    static var host: String? { text("host") }
    static var app: String? { text("tixing") }
    static var version: String? {
        guard let a = app?.prefix(400), let r = a.range(of: #"从线上 worker\.js ([\d.]+) 生成"#, options: .regularExpression) else { return nil }
        return String(a[r]).replacingOccurrences(of: "从线上 worker.js ", with: "").replacingOccurrences(of: " 生成", with: "")
    }
}

/// 提醒页现在是不是浅色（打开的是自己的提醒页 /u/…，和线上网页一模一样）：
/// 整个 App 的状态栏、底部标签栏跟着变成浅色样式
final class RemindLook: ObservableObject {
    static let shared = RemindLook()
    @Published var light = false
}

final class RemindWebState: ObservableObject {
    @Published var canGoBack = false
    @Published var loading = false
    /// 现在打开的是哪一页（/admin、/u/码）
    @Published var path = ""
    /// 自己的提醒页（管理页里勾了「这是我自己的页面」的那个用户）；nil = 还没标记
    @Published var homePath: String?
    weak var web: WKWebView?
    func back() { web?.goBack() }
    func reload() { web?.reload() }
    func open(_ p: String) { web?.load(URLRequest(url: URL(string: "rkt://app" + p)!)) }
    var onAdmin: Bool { path.hasPrefix("/admin") }
    /// 自己的提醒页（或别人的）：网页原样铺满，不要 App 的标题栏
    var onUserPage: Bool { path.hasPrefix("/u/") }
}

struct RemindView: View {
    @EnvironmentObject var api: RouterAPI
    @StateObject private var web = RemindWebState()
    @State private var st: TixingStatus?
    @State private var err: String?
    @State private var toast: String?
    @State private var showChannels = false
    @State private var showPass = false
    @State private var busy = false

    private var bundledNewer: Bool {
        guard let b = BundledTixing.version, let st, st.installed else { return false }
        return BundledRouter.newer(b, than: st.version)
    }
    private var ready: Bool { (st?.installed ?? false) && (st?.running ?? false) }

    private var subtitle: String {
        guard api.isConnected else { return "未连接" }
        guard let st else { return err == nil ? "正在看路由器…" : "读不到路由器上的提醒" }
        if st.job.running { return "正在安装 \(st.job.pct)%" }
        if !st.installed { return "路由器上还没装" }
        return st.running ? "路由器上运行中 · \(st.version)" : "路由器上没在运行"
    }

    /// 打开的是自己的提醒页：网页铺满整屏，和线上一模一样；网页右上角 ⚙︎ 进管理页。
    /// （从管理页点进别人的页面时还留着标题栏，好返回）
    private var immersive: Bool { ready && (web.path.isEmpty || (web.homePath != nil && web.path == web.homePath)) }

    var body: some View {
        VStack(spacing: 0) {
            if !immersive {
            PageHeader(title: "提醒", subtitle: subtitle) {
                HStack(spacing: 10) {
                    if ready && web.canGoBack {
                        HeaderButton(symbol: "chevron.backward") { web.back() }
                    }
                    if ready {
                        // 自己的提醒 ⇄ 管理页
                        if web.onAdmin {
                            if let h = web.homePath { HeaderButton(symbol: "bell") { web.open(h) } }
                        } else if !web.path.isEmpty {
                            HeaderButton(symbol: "gearshape") { web.open("/admin") }
                        }
                    }
                    menu
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 6)
            }

            if ready {
                if bundledNewer { updateBanner.padding(.horizontal, 16).padding(.bottom, 6) }
                TixingWebView(api: api, state: web)
                    .id(st?.version ?? "")
                    .ignoresSafeArea(.container, edges: immersive && !bundledNewer ? .top : [])
            } else {
                ScrollView { setup.padding(.horizontal, 16).padding(.bottom, 110) }
            }
        }
        .background(AppBackground())
        .task(id: api.connectGeneration) { await refresh() }
        .sheet(isPresented: $showChannels) { ChannelsView().environmentObject(api) }
        .alert("浏览器管理密码", isPresented: $showPass) {
            Button("复制") { UIPasteboard.general.string = st?.adminPassword }
            Button("好", role: .cancel) {}
        } message: {
            Text("在 App 里不用密码。用浏览器打开 \(browserURL) 时要输这个：\(st?.adminPassword ?? "")")
        }
        .toast($toast)
        .onAppear { RemindLook.shared.light = immersive && web.onUserPage }
        .onChange(of: web.path) { _, _ in RemindLook.shared.light = immersive && web.onUserPage }
        .onChange(of: ready) { _, _ in RemindLook.shared.light = immersive && web.onUserPage }
        .onChange(of: web.homePath) { _, _ in RemindLook.shared.light = immersive && web.onUserPage }
    }

    private var browserURL: String {
        let h = api.settings.lanHost.trimmingCharacters(in: .whitespaces)
        return "http://\(h.isEmpty ? "路由器地址" : h):\(st?.port ?? 8095)/admin"
    }

    private var menu: some View {
        Menu {
            Button { showChannels = true } label: { Label("推送渠道（企业微信 / Webhook）", systemImage: "paperplane") }
            if ready {
                Button { web.reload() } label: { Label("刷新页面", systemImage: "arrow.clockwise") }
                Button { showPass = true } label: { Label("用浏览器打开的密码", systemImage: "key") }
                Button {
                    if let u = URL(string: browserURL) { UIApplication.shared.open(u) }
                } label: { Label("在 Safari 里打开（家里 Wi-Fi）", systemImage: "safari") }
            }
            if st?.installed == true {
                Button { Task { await install() } } label: { Label("重新安装提醒程序", systemImage: "square.and.arrow.down") }
                Button { Task { await restart() } } label: { Label("重启提醒程序", systemImage: "power") }
            }
            Button { Task { await refresh() } } label: { Label("重新读取状态", systemImage: "arrow.triangle.2.circlepath") }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.primary)
                .frame(width: 42, height: 42)
                .glassCapsule()
                .padding(.top, 6)
        }
    }

    private var updateBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "arrow.up.circle.fill").foregroundStyle(.tint)
            Text("App 里带了新版提醒程序 \(BundledTixing.version ?? "")（路由器上是 \(st?.version ?? "")）").font(.footnote)
            Spacer()
            Button(busy ? "更新中…" : "更新") { Task { await install() } }
                .font(.footnote.weight(.semibold)).disabled(busy)
        }
        .padding(12)
        .glassCard(18)
    }

    @ViewBuilder private var setup: some View {
        if !api.isConnected {
            CardSection(title: nil, footer: nil) {
                Text("还没连上路由器").foregroundStyle(.secondary).padding(.vertical, 14)
            }
        } else if let err, st == nil {
            CardSection(title: "读不到", footer: "路由器端要 12.9 以上才有提醒。在家里 Wi-Fi 下打开一次 App，路由器端会自动更新。") {
                Text(err).font(.footnote).foregroundStyle(.secondary).padding(.vertical, 10)
                Button("再试一次") { Task { await refresh() } }.padding(.bottom, 8)
            }
        } else if let st {
            CardSection(title: st.installed ? "提醒程序没在运行" : "把定时提醒装到路由器上",
                        footer: "和线上的定时提醒是同一套网页和功能：多个企业微信应用、生日、AI 一句话加提醒、AI 规律提醒、家里空气都在。数据存在路由器上，和线上那份分开。安装要在家里 Wi-Fi 下；路由器上没有 node 会自动装（要下载二三十兆）。") {
                VStack(alignment: .leading, spacing: 10) {
                    if st.job.running || !st.job.log.isEmpty {
                        if st.job.running { ProgressView(value: Double(st.job.pct), total: 100) }
                        ForEach(st.job.log.suffix(8), id: \.self) { Text($0).font(.caption.monospaced()).foregroundStyle(.secondary) }
                        if !st.job.err.isEmpty { Text(st.job.err).font(.footnote).foregroundStyle(.red) }
                    }
                    HStack {
                        Button {
                            Task { await install() }
                        } label: {
                            Label(st.job.running ? "正在安装…" : st.installed ? "重新安装" : "安装到路由器", systemImage: "square.and.arrow.down.fill")
                                .font(.body.weight(.semibold))
                        }
                        .disabled(busy || st.job.running)
                        if st.installed && !st.job.running {
                            Spacer()
                            Button("重启") { Task { await restart() } }.disabled(busy)
                        }
                    }
                    .padding(.vertical, 6)
                }
                .padding(.vertical, 8)
            }
        } else {
            ProgressView().padding(.top, 40)
        }
    }

    // MARK: - 动作

    private func refresh() async {
        guard api.isConnected || api.isConfigured else { return }
        do {
            st = try await api.get("tixing.status", as: TixingStatus.self, timeout: 15)
            err = nil
        } catch {
            err = error.localizedDescription
        }
    }

    private func install() async {
        guard let host = BundledTixing.host, let app = BundledTixing.app else { toast = "App 里没带提醒程序"; return }
        busy = true
        defer { busy = false }
        do {
            _ = try await api.lan("tixing.install", ["host": host, "app": app], as: MsgResp.self, timeout: 30)
        } catch {
            toast = "安装要在家里 Wi-Fi 下：\(error.localizedDescription)"
            return
        }
        // 装 node 可能要几分钟，盯着进度
        for _ in 0..<300 {
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            if let s = try? await api.get("tixing.status", as: TixingStatus.self, timeout: 10) {
                st = s
                if !s.job.running { break }
            }
        }
        if let s = st { toast = s.job.err.isEmpty ? "提醒程序已装好（\(s.version)）" : "没装好：\(s.job.err)" }
    }

    private func restart() async {
        busy = true
        defer { busy = false }
        do {
            _ = try await api.get("tixing.restart", as: MsgResp.self, timeout: 60)
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            await refresh()
            toast = "已重启"
        } catch { toast = error.localizedDescription }
    }
}

// MARK: - 网页：rkt://app/... 全部经路由管家转给路由器上的提醒程序

struct TixingWebView: UIViewRepresentable {
    let api: RouterAPI
    let state: RemindWebState

    func makeCoordinator() -> Coordinator { Coordinator(api: api, state: state) }

    func makeUIView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(context.coordinator, forURLScheme: "rkt")
        cfg.websiteDataStore = .nonPersistent()
        let ucc = WKUserContentController()
        ucc.addScriptMessageHandler(WeakReplyHandler(context.coordinator), contentWorld: .page, name: "rk")
        ucc.addUserScript(WKUserScript(source: Self.bridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.addUserScript(WKUserScript(source: Self.skinJS(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController = ucc
        let w = WKWebView(frame: .zero, configuration: cfg)
        w.overrideUserInterfaceStyle = .dark
        w.isOpaque = false
        w.backgroundColor = .clear
        w.scrollView.backgroundColor = .clear
        // 网页自己按刘海、底部横条留空（viewport-fit=cover + env(safe-area-inset-*)），系统不要再额外加
        w.scrollView.contentInsetAdjustmentBehavior = .never
        w.navigationDelegate = context.coordinator
        w.uiDelegate = context.coordinator
        state.web = w
        context.coordinator.observe(w)
        context.coordinator.loadHome(w)
        return w
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    /// App 里的网页换成和 App 一样的深色玻璃风格：背景透明（透出 App 的光晕底色），卡片半透明，
    /// 底部给 App 的标签栏让位（弹窗、按钮不被挡住）。只在 App 里生效，浏览器打开还是原来的样子。
    static func skinJS() -> String {
        let a = ThemeStore.shared.palette.accent
        let hex = String(format: "#%02X%02X%02X", Int(a.r * 255), Int(a.g * 255), Int(a.b * 255))
        let lum = 0.2126 * a.r + 0.7152 * a.g + 0.0722 * a.b
        let ink = lum > 0.55 ? "#141222" : "#FFFFFF"
        let win = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        let bottom = Int((win?.safeAreaInsets.bottom ?? 34) + 72)
        let css = skinCSS.replacingOccurrences(of: "__ACC__", with: hex)
            .replacingOccurrences(of: "__ACCINK__", with: ink)
            .replacingOccurrences(of: "__RKB__", with: "\(bottom)px")
        let lit = (try? JSONSerialization.data(withJSONObject: [css], options: []))
            .flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
        return """
        (function () {
          const de = document.documentElement;
          // rk：给 App 的标签栏让位；rkd：管理页换成 App 的深色风格；rku：提醒页保持网页原样（和线上一模一样）
          de.classList.add("rk", location.pathname.startsWith("/u/") ? "rku" : "rkd");
          const st = document.createElement("style");
          st.id = "rk-skin";
          st.textContent = \(lit)[0];
          de.appendChild(st);
          // 网页自己的样式加载完后，把这份挪到最后，保证盖得住
          document.addEventListener("DOMContentLoaded", () => { (document.head || de).appendChild(st); });
        })();
        """
    }

    static let skinCSS = #"""
    html.rk{--rkb:__RKB__}
    html.rku #app{padding-bottom:calc(var(--rkb) + 110px)!important}
    html.rku .fab,html.rku .selbar,html.rku .dock{bottom:calc(var(--rkb) + 10px)!important}
    html.rku body::after{height:calc(var(--rkb) + 96px)!important}
    html.rku .mask{padding-bottom:calc(var(--rkb) - 6px)}
    html.rku .sheet{width:calc(100% - 16px)!important;border-radius:24px!important;padding-bottom:18px!important;max-height:calc(100vh - var(--rkb) - 30px)!important}
    html.rkd{color-scheme:dark;--rkb:__RKB__;--bg:#1B1730;--card:rgba(255,255,255,.07);--ink:#F2F2F7;--sub:rgba(235,235,245,.62);--faint:rgba(235,235,245,.38);--line:rgba(255,255,255,.10);--acc:__ACC__;--acc2:color-mix(in srgb,__ACC__ 20%,transparent);--chip:rgba(255,255,255,.09);--ok:#4CD98A;--bad:#FF6B6B;--ai:__ACCINK__}
    html.rkd,html.rkd body{background:transparent!important;color:var(--ink)}
    html.rkd body::before,html.rkd body::after{display:none!important}
    html.rkd #app{padding-top:4px!important;padding-bottom:calc(var(--rkb) + 110px)!important}
    html.rkd.admin #app{padding-bottom:calc(var(--rkb) + 24px)!important}
    html.rkd.admin #app>h1{display:none}
    html.rkd.admin #app>.kicker{margin:2px 4px 12px}
    html.rkd .card,html.rkd .stat,html.rkd .rem,html.rkd .adm,html.rkd .ucard,html.rkd .aircard,html.rkd .nextcard,html.rkd .aibox,html.rkd .nextpill,html.rkd .stat:nth-child(n){background:rgba(255,255,255,.07)!important;border:1px solid rgba(255,255,255,.10)!important;box-shadow:none!important}
    html.rkd .stat:nth-child(1) .v{color:#8FB0FF}html.rkd .stat:nth-child(2) .v{color:#FFB07A}html.rkd .stat .v.g{color:var(--ok)}
    html.rkd .uhd span{color:var(--sub)!important}
    html.rkd .lk,html.rkd .ucard .lk{background:rgba(0,0,0,.22)!important}
    html.rkd .lk button,html.rkd .ucard .lk button{background:rgba(255,255,255,.12)!important;color:var(--ink)}
    html.rkd .acts button,html.rkd .ucard .acts button{background:rgba(255,255,255,.09)!important;border:1px solid rgba(255,255,255,.10)!important;color:var(--ink)}
    html.rkd .chl,html.rkd .ucard .chl{border-top:1px solid var(--line)!important}
    html.rkd .field{background:rgba(255,255,255,.08)!important;border-color:rgba(255,255,255,.12)!important;color:var(--ink)}
    html.rkd .field:focus{border-color:var(--acc)!important}
    html.rkd .seg,html.rkd .tabs{background:rgba(255,255,255,.07)!important;border-color:rgba(255,255,255,.10)!important}
    html.rkd .seg button.on,html.rkd .tabs button.on{background:rgba(255,255,255,.16)!important;color:var(--ink)!important;box-shadow:none!important}
    html.rkd .chips button.on,html.rkd .mdays button.on,html.rkd .cal .d button.on,html.rkd .pill,html.rkd .hero,html.rkd .ck.on{color:var(--ai)!important}
    html.rkd .cal .d button.on small{color:var(--ai)!important}
    html.rkd .fab,html.rkd .btn.pri,html.rkd .dock #aigo.plus{background:var(--acc)!important;color:var(--ai)!important;box-shadow:none!important}
    html.rkd .btn.out{background:transparent!important}
    html.rkd .fab,html.rkd .selbar,html.rkd .dock{bottom:calc(var(--rkb) + 10px)!important}
    html.rkd .dock{background:rgba(38,32,62,.82)!important;border:1px solid rgba(255,255,255,.12)!important;box-shadow:0 10px 28px rgba(0,0,0,.35)!important}
    html.rkd .dock textarea{color:var(--ink)}
    html.rkd .selbar button{background:rgba(60,52,90,.92);color:var(--ink)}
    html.rkd .mask{padding-bottom:calc(var(--rkb) - 6px);background:rgba(0,0,0,.5)!important}
    html.rkd .sheet{background:rgba(30,26,50,.97)!important;width:calc(100% - 16px)!important;border-radius:24px!important;border:1px solid rgba(255,255,255,.10);padding-bottom:18px!important;max-height:calc(100vh - var(--rkb) - 30px)!important}
    html.rkd .tip{background:rgba(255,196,60,.14)!important;color:#FFD27A!important}
    html.rkd .tip button{color:#FFD27A!important}
    html.rkd [style*="#FFF3E0"]{background:rgba(255,160,60,.14)!important;color:#FFC27A!important}
    html.rkd .prev,html.rkd .simtog,html.rkd .ckbox,html.rkd .accrow,html.rkd .scsteps,html.rkd .pldays>div{background:rgba(255,255,255,.07)!important}
    html.rkd .ckbox.ok{background:rgba(76,217,138,.14)!important}html.rkd .ckbox.bad{background:rgba(255,107,107,.14)!important}
    html.rkd .prev .v.pl,html.rkd .syrow,html.rkd .acci,html.rkd .usetb tr+tr{border-color:var(--line)!important}
    html.rkd .pldays>div span,html.rkd .usetb td span,html.rkd .ckl.ckg,html.rkd .accw,html.rkd .plrow .pln{color:var(--sub)!important}
    html.rkd .accd{color:var(--ink)}
    html.rkd .ck{border-color:rgba(255,255,255,.3)}
    html.rkd .rem.nx{box-shadow:0 0 0 2px var(--acc)!important}
    html.rkd .plrow .x{background:rgba(255,255,255,.1);color:var(--ink)}
    html.rkd #toast{background:rgba(44,38,70,.96)!important;color:#fff!important}
    html.rkd #toast.bad{background:#D9443C!important}
    html.rkd #ptr{background:rgba(44,38,70,.92);color:var(--ink)}
    html.rkd .sytag{color:var(--acc);background:var(--acc2)}
    html.rkd .admlink{display:none!important}
    html.rkd .acclink,html.rkd .note,html.rkd .link,html.rkd a{color:var(--acc)}
    """#

    // 网页里的 fetch 和剪贴板改走 App：请求体完整、在外面也能用、复制链接能用
    static let bridgeJS = #"""
    (function () {
      const ask = m => window.webkit.messageHandlers.rk.postMessage(m);
      const raw = window.fetch;
      window.fetch = async function (input, opt) {
        opt = opt || {};
        const u = new URL(typeof input === "string" ? input : input.url, location.href);
        if (u.protocol !== "rkt:") return raw.apply(this, arguments);
        const headers = {};
        new Headers(opt.headers || (typeof input === "string" ? {} : input.headers)).forEach((v, k) => headers[k] = v);
        let body = opt.body;
        if (body != null && typeof body !== "string") body = await new Response(body).text();
        const r = await ask({ t: "fetch", method: opt.method || "GET", path: u.pathname + u.search, headers, body: body == null ? null : body });
        return new Response(r.body, { status: r.status, headers: { "content-type": r.ct || "application/json;charset=utf-8" } });
      };
      const cb = { writeText: s => ask({ t: "copy", text: String(s) }).then(() => {}), readText: () => ask({ t: "paste" }) };
      try { Object.defineProperty(navigator, "clipboard", { value: cb, configurable: true }); } catch (e) {}

      // 语音识别：换成 App 的（iPhone 自带语音识别），网页原来的「说一句」按钮直接能用
      let cur = null;
      class RKSR {
        constructor() { this.lang = "zh-CN"; this.interimResults = true; this.continuous = true; this._ended = false; }
        _fire(n, e) { const f = this["on" + n]; if (f) { try { f.call(this, e); } catch (x) {} } }
        _end() { if (this._ended) return; this._ended = true; if (cur === this) cur = null; this._fire("end", {}); }
        start() {
          if (cur && cur !== this) cur._end();
          cur = this;
          this._ended = false;
          // 先告诉网页「开始了」：第一次要等你点「允许」，网页 3 秒没动静会改走录音
          setTimeout(() => { if (cur === this) { this._fire("start", {}); this._fire("audiostart", {}); } }, 0);
          ask({ t: "sr", op: "start", lang: this.lang || "zh-CN" }).then(r => {
            if (r && r.error) { this._fire("error", { error: r.error }); this._end(); }
          }).catch(() => { this._fire("error", { error: "not-allowed" }); this._end(); });
        }
        stop() { ask({ t: "sr", op: "stop" }).catch(() => {}); }
        abort() { ask({ t: "sr", op: "abort" }).catch(() => {}); this._end(); }
      }
      window.__rkSR = ev => {
        const r = cur; if (!r) return;
        if (ev.t === "start") { r._fire("start", {}); r._fire("audiostart", {}); }
        else if (ev.t === "result") { const res = [{ 0: { transcript: ev.text }, isFinal: !!ev.final, length: 1 }]; r._fire("result", { resultIndex: 0, results: res }); }
        else if (ev.t === "error") r._fire("error", { error: ev.error });
        else if (ev.t === "end") r._end();
      };
      try { window.SpeechRecognition = RKSR; window.webkitSpeechRecognition = RKSR; } catch (e) {}
      // 页面设了「智谱听写」时会改走网页录音，App 里录不了：一律用 App 的语音识别
      document.addEventListener("DOMContentLoaded", () => {
        try {
          if (typeof startSR === "function") {
            window.startRec = function () { try { NOSR = false; } catch (e) {} return startSR(RKSR); };
          }
        } catch (e) {}
      });
    })();
    """#

    final class Coordinator: NSObject, WKURLSchemeHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
        let api: RouterAPI
        let state: RemindWebState
        private var stopped = Set<ObjectIdentifier>()
        private var obs: [NSKeyValueObservation] = []

        init(api: RouterAPI, state: RemindWebState) { self.api = api; self.state = state }

        func observe(_ w: WKWebView) {
            obs = [
                w.observe(\.canGoBack, options: [.initial, .new]) { [weak self] w, _ in
                    DispatchQueue.main.async { self?.state.canGoBack = w.canGoBack }
                },
                w.observe(\.isLoading, options: [.new]) { [weak self] w, _ in
                    DispatchQueue.main.async { self?.state.loading = w.isLoading }
                },
                w.observe(\.url, options: [.initial, .new]) { [weak self] w, _ in
                    let p = w.url?.path ?? ""
                    DispatchQueue.main.async {
                        guard let self else { return }
                        let was = self.state.path
                        self.state.path = p
                        w.overrideUserInterfaceStyle = p.hasPrefix("/u/") ? .light : .dark
                        if p.hasPrefix("/admin") && !was.isEmpty && !was.hasPrefix("/admin") { self.refreshHome() }
                    }
                },
            ]
        }

        /// 打开「提醒」页先进自己的提醒（管理页里勾了「这是我自己的页面」的用户）；没标记就进管理页
        @MainActor
        func loadHome(_ w: WKWebView) {
            Task { @MainActor in
                let home = await findHome()
                state.homePath = home
                w.load(URLRequest(url: URL(string: "rkt://app" + (home ?? "/admin"))!))
            }
        }

        /// 回到管理页时再看一眼（刚在管理页里标了「这是我自己的页面」，右上角马上出现切换按钮）
        @MainActor
        func refreshHome() {
            Task { @MainActor in
                if let h = await findHome() { state.homePath = h }
            }
        }

        @MainActor
        private func findHome() async -> String? {
            let (s, _, data) = await forward(method: "POST", path: "/api/admin/state",
                                             headers: ["content-type": "application/json"], body: "{}")
            guard s == 200, let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let users = o["users"] as? [[String: Any]],
                  let me = users.first(where: { ($0["sync"] as? Bool) == true }),
                  let code = me["code"] as? String, !code.isEmpty else { return nil }
            return "/u/" + code
        }

        // MARK: 语音：网页里的「说一句」用 iPhone 自带的语音识别（App 里的网页不能直接录音）
        private let speech = NativeSpeech()

        func speechCommand(_ op: String, lang: String, reply: @escaping (Any?, String?) -> Void) {
            let send: ([String: Any]) -> Void = { [weak self] ev in
                guard let d = try? JSONSerialization.data(withJSONObject: ev), let j = String(data: d, encoding: .utf8) else { return }
                DispatchQueue.main.async { self?.state.web?.evaluateJavaScript("window.__rkSR && window.__rkSR(\(j))") }
            }
            switch op {
            case "start":
                speech.start(lang: lang, send: send) { err in
                    if let err { reply(["error": err] as [String: Any], nil) } else { reply(["ok": true] as [String: Any], nil) }
                }
            case "stop":
                speech.stop(); reply(true, nil)
            default:
                speech.abort(); reply(true, nil)
            }
        }

        /// 问路由器：回 (状态码, content-type, 内容)
        @MainActor
        func forward(method: String, path: String, headers: [String: String], body: String?) async -> (Int, String, Data) {
            var d: [String: Any] = ["method": method, "path": path, "headers": headers,
                                    "host": api.settings.lanHost.trimmingCharacters(in: .whitespaces)]
            if let body { d["body"] = body }
            do {
                let raw = try await api.call("tixing.http", d, timeout: 60)
                guard let o = try JSONSerialization.jsonObject(with: raw) as? [String: Any],
                      let b64 = o["d"] as? String, let z = Data(base64Encoded: b64) else {
                    return Self.fail("路由器回的内容看不懂")
                }
                let data = z.isEmpty ? Data() : ((try? (z as NSData).decompressed(using: .zlib)) as Data?) ?? Data()
                return ((o["s"] as? Int) ?? 200, (o["ct"] as? String) ?? "", data)
            } catch {
                return Self.fail(error.localizedDescription)
            }
        }

        static func fail(_ msg: String) -> (Int, String, Data) {
            let j = (try? JSONSerialization.data(withJSONObject: ["error": msg])) ?? Data()
            return (502, "application/json;charset=utf-8", j)
        }

        // 整页（管理页、某人的页面、图标）
        func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
            let id = ObjectIdentifier(task)
            guard let url = task.request.url else { return }
            let path = url.path.isEmpty ? "/" : url.path + (url.query.map { "?" + $0 } ?? "")
            var h: [String: String] = [:]
            if let ua = task.request.value(forHTTPHeaderField: "User-Agent") { h["user-agent"] = ua }
            Task { @MainActor in
                var (s, ct, data) = await forward(method: "GET", path: path, headers: h, body: nil)
                if s == 502 && ct.hasPrefix("application/json") && !path.hasPrefix("/api/") {
                    let msg = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String ?? ""
                    data = Data(Self.errPage(msg).utf8)
                    ct = "text/html;charset=utf-8"
                    s = 200
                }
                guard !stopped.contains(id) else { stopped.remove(id); return }
                let resp = HTTPURLResponse(url: url, statusCode: s, httpVersion: "HTTP/1.1",
                                           headerFields: ["Content-Type": ct.isEmpty ? "text/html;charset=utf-8" : ct])!
                task.didReceive(resp)
                task.didReceive(data)
                task.didFinish()
            }
        }

        func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { stopped.insert(ObjectIdentifier(task)) }

        static func errPage(_ msg: String) -> String {
            let m = msg.replacingOccurrences(of: "<", with: "&lt;")
            return "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><body style='font-family:-apple-system;color:#ccd;padding:30px 20px;background:transparent'><h3>打不开提醒页面</h3><p>\(m)</p><p style='color:#889'>可以点右上角菜单里的「刷新页面」或「重启提醒程序」。</p></body>"
        }

        // 网页里的 fetch / 复制 / 粘贴
        func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            guard let m = message.body as? [String: Any], let t = m["t"] as? String else { replyHandler(nil, "不认识"); return }
            switch t {
            case "copy":
                UIPasteboard.general.string = m["text"] as? String ?? ""
                replyHandler(true, nil)
            case "paste":
                replyHandler(UIPasteboard.general.string ?? "", nil)
            case "sr":
                speechCommand(m["op"] as? String ?? "", lang: m["lang"] as? String ?? "zh-CN", reply: replyHandler)
            case "fetch":
                let method = (m["method"] as? String ?? "GET").uppercased()
                let path = m["path"] as? String ?? "/"
                let headers = (m["headers"] as? [String: Any] ?? [:]).compactMapValues { $0 as? String }
                let body = m["body"] as? String
                Task { @MainActor in
                    let (s, ct, data) = await forward(method: method, path: path, headers: headers, body: body)
                    replyHandler(["status": s, "ct": ct, "body": String(decoding: data, as: UTF8.self)], nil)
                }
            default:
                replyHandler(nil, "不认识")
            }
        }

        // 外面的链接（http/https、webapp:// 等）交给系统打开
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let u = action.request.url else { decisionHandler(.cancel); return }
            if u.scheme == "rkt" || u.scheme == "about" || u.scheme == "blob" || u.scheme == "data" {
                decisionHandler(.allow)
            } else {
                UIApplication.shared.open(u)
                decisionHandler(.cancel)
            }
        }

        // target=_blank
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let u = action.request.url {
                if u.scheme == "rkt" { webView.load(action.request) } else { UIApplication.shared.open(u) }
            }
            return nil
        }

        // alert / confirm / prompt
        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            present(UIAlertController(title: nil, message: message, preferredStyle: .alert), [("好", .cancel, { completionHandler() })], or: completionHandler)
        }

        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            present(UIAlertController(title: nil, message: message, preferredStyle: .alert),
                    [("取消", .cancel, { completionHandler(false) }), ("确定", .default, { completionHandler(true) })],
                    or: { completionHandler(false) })
        }

        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
            let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            a.addTextField { $0.text = defaultText }
            present(a, [("取消", .cancel, { completionHandler(nil) }), ("确定", .default, { completionHandler(a.textFields?.first?.text) })],
                    or: { completionHandler(nil) })
        }

        private func present(_ a: UIAlertController, _ actions: [(String, UIAlertAction.Style, () -> Void)], or fallback: @escaping () -> Void) {
            for (t, s, f) in actions { a.addAction(UIAlertAction(title: t, style: s) { _ in f() }) }
            guard let root = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first?.rootViewController else {
                fallback(); return
            }
            var top = root
            while let p = top.presentedViewController { top = p }
            top.present(a, animated: true)
        }
    }
}

/// 防止 WKUserContentController 强引用 Coordinator 造成循环
final class WeakReplyHandler: NSObject, WKScriptMessageHandlerWithReply {
    weak var target: WKScriptMessageHandlerWithReply?
    init(_ t: WKScriptMessageHandlerWithReply) { target = t }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard let target else { replyHandler(nil, "页面已关闭"); return }
        target.userContentController(ucc, didReceive: message, replyHandler: replyHandler)
    }
}


// MARK: - App 自带的语音识别（给提醒页的「说一句」用）

final class NativeSpeech {
    private let engine = AVAudioEngine()
    private var req: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var send: (([String: Any]) -> Void)?
    private var running = false

    func start(lang: String, send: @escaping ([String: Any]) -> Void, done: @escaping (String?) -> Void) {
        abort()
        SFSpeechRecognizer.requestAuthorization { st in
            guard st == .authorized else { DispatchQueue.main.async { done("not-allowed") }; return }
            AVAudioSession.sharedInstance().requestRecordPermission { ok in
                DispatchQueue.main.async {
                    guard ok else { done("not-allowed"); return }
                    do { try self.begin(lang: lang, send: send); done(nil) }
                    catch { done("aborted") }
                }
            }
        }
    }

    private func begin(lang: String, send: @escaping ([String: Any]) -> Void) throws {
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: lang.isEmpty ? "zh-CN" : lang)), rec.isAvailable else {
            throw NSError(domain: "sr", code: 1)
        }
        let s = AVAudioSession.sharedInstance()
        try s.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker])
        try s.setActive(true, options: .notifyOthersOnDeactivation)
        let r = SFSpeechAudioBufferRecognitionRequest()
        r.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { r.requiresOnDeviceRecognition = false }
        let input = engine.inputNode
        let fmt = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { [weak r] buf, _ in r?.append(buf) }
        engine.prepare()
        try engine.start()
        req = r
        self.send = send
        running = true
        send(["t": "start"])
        task = rec.recognitionTask(with: r) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let fin = result?.isFinal ?? false
            let failed = result == nil && error != nil
            DispatchQueue.main.async {
                guard let self, self.running else { return }
                if let text {
                    self.send?(["t": "result", "text": text, "final": fin])
                    if fin { self.finish() }
                } else if failed {
                    self.send?(["t": "error", "error": "no-speech"])
                    self.finish()
                }
            }
        }
    }

    /// 说完了：停止收音，等最后的结果
    func stop() {
        guard running else { return }
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        req?.endAudio()
        // 有时不回最后结果：2 秒后自己收尾
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in self?.finish() }
    }

    func abort() {
        task?.cancel()
        finish()
    }

    private func finish() {
        guard running else { return }
        running = false
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        req?.endAudio()
        req = nil
        task = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        let s = send
        send = nil
        DispatchQueue.main.async { s?(["t": "end"]) }
    }
}
