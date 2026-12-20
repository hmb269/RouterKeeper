import SwiftUI
import WebKit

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

final class RemindWebState: ObservableObject {
    @Published var canGoBack = false
    @Published var loading = false
    weak var web: WKWebView?
    func back() { web?.goBack() }
    func reload() { web?.reload() }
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

    var body: some View {
        VStack(spacing: 0) {
            PageHeader(title: "提醒", subtitle: subtitle) {
                HStack(spacing: 10) {
                    if ready && web.canGoBack {
                        HeaderButton(symbol: "chevron.backward") { web.back() }
                    }
                    menu
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 6)

            if ready {
                if bundledNewer { updateBanner.padding(.horizontal, 16).padding(.bottom, 6) }
                TixingWebView(api: api, state: web)
                    .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                    .padding(.horizontal, 8)
                    .id(st?.version ?? "")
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
        cfg.userContentController = ucc
        let w = WKWebView(frame: .zero, configuration: cfg)
        w.isOpaque = false
        w.backgroundColor = .clear
        w.scrollView.backgroundColor = .clear
        w.navigationDelegate = context.coordinator
        w.uiDelegate = context.coordinator
        state.web = w
        context.coordinator.observe(w)
        w.load(URLRequest(url: URL(string: "rkt://app/admin")!))
        return w
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeAllScriptMessageHandlers()
    }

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
            ]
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
