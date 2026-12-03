import SwiftUI
import WebKit
import Security

// MARK: - 路由器 / 设备后台：在 App 里直接打开网页后台（只在家里 Wi-Fi 下能用）

struct WebSite: Identifiable, Hashable {
    var id: String { url }
    var name: String
    var sub: String
    var url: String
    var symbol: String
    var user: String = ""          // 默认用户名：LuCI 是 root，ESP32 是 admin
}

/// 每个网址记一个用户名 + 密码，只存在这台手机的钥匙串里
enum WebKeychain {
    private static let service = "com.hmb269.routerkeeper.web"

    static func load(_ host: String) -> (user: String, pass: String)? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: host,
                                kSecReturnData as String: true]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess,
              let d = out as? Data,
              let o = try? JSONSerialization.jsonObject(with: d) as? [String: String] else { return nil }
        return (o["u"] ?? "", o["p"] ?? "")
    }

    static func save(_ host: String, user: String, pass: String) {
        delete(host)
        guard let d = try? JSONSerialization.data(withJSONObject: ["u": user, "p": pass]) else { return }
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: host,
                                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                                kSecValueData as String: d]
        SecItemAdd(q as CFDictionary, nil)
    }

    static func delete(_ host: String) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: service,
                                kSecAttrAccount as String: host]
        SecItemDelete(q as CFDictionary)
    }
}

// MARK: - 入口卡片（设置页）

struct WebConsoleCard: View {
    @EnvironmentObject var api: RouterAPI
    @State private var espHost = ""
    @AppStorage("web.custom") private var custom = ""
    @State private var editCustom = false
    @State private var customDraft = ""
    @State private var open: WebSite?

    private var sites: [WebSite] {
        let lan = api.settings.lanHost.trimmingCharacters(in: .whitespaces)
        var s: [WebSite] = []
        if !lan.isEmpty {
            s.append(WebSite(name: "路由器后台（ImmortalWrt）", sub: "http://\(lan)", url: "http://\(lan)/", symbol: "wifi.router.fill", user: "root"))
        }
        let parts = lan.split(separator: ".")
        if parts.count == 4 {
            let gw = parts.prefix(3).joined(separator: ".") + ".1"
            if gw != lan {
                s.append(WebSite(name: "小米路由器", sub: "http://\(gw)", url: "http://\(gw)/", symbol: "wifi"))
            }
        }
        if !espHost.isEmpty {
            s.append(WebSite(name: "ESP32「阿波在家」", sub: "http://\(espHost)", url: "http://\(espHost)/", symbol: "sensor.fill", user: "admin"))
        }
        for line in custom.split(separator: "\n") {
            let u = line.trimmingCharacters(in: .whitespaces)
            guard !u.isEmpty else { continue }
            let full = u.hasPrefix("http") ? u : "http://\(u)"
            s.append(WebSite(name: URL(string: full)?.host ?? u, sub: full, url: full, symbol: "globe"))
        }
        return s
    }

    var body: some View {
        CardSection(title: "设备后台",
                    footer: "在 App 里直接登录路由器、ESP32 的网页后台，不用开浏览器。只在家里 Wi-Fi 下能打开。点钥匙可以让 App 记住密码（只存在这台手机里），下次自动填。") {
            ForEach(Array(sites.enumerated()), id: \.element.id) { i, site in
                if i > 0 { RowDivider() }
                Button {
                    open = site
                } label: {
                    HStack(spacing: 12) {
                        GradientIcon(symbol: site.symbol, colors: (Color(red: 0.35, green: 0.6, blue: 1.0), Color(red: 0.3, green: 0.4, blue: 0.95)), size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(site.name).foregroundStyle(.primary)
                            Text(site.sub).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 10)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if !sites.isEmpty { RowDivider() }
            Button {
                customDraft = custom
                editCustom = true
            } label: {
                Label("添加其他地址（摄像头、NAS…）", systemImage: "plus.circle")
                    .font(.subheadline)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 12)
            }
            .buttonStyle(.plain)
            .foregroundStyle(Theme.accent)
        }
        .task {
            struct Cfg: Decodable { var host: String; var found: String? }
            if let c = try? await api.lan("presence.config", as: Cfg.self, timeout: 4) {
                espHost = c.host.isEmpty ? (c.found ?? "") : c.host
            }
        }
        .fullScreenCover(item: $open) { site in
            // 全屏打开：不和底部标签栏、左右翻页手势抢
            NavigationStack { WebConsoleView(site: site) }
                .preferredColorScheme(.dark)
        }
        .sheet(isPresented: $editCustom) {
            NavigationStack {
                Form {
                    Section {
                        TextEditor(text: $customDraft)
                            .frame(minHeight: 140)
                            .font(.body.monospaced())
                            .autocorrectionDisabled()
                            .textInputAutocapitalization(.never)
                    } footer: {
                        Text("一行一个地址，例如：\n192.168.31.20\nhttp://192.168.31.30:5000")
                    }
                }
                .navigationTitle("其他地址")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { editCustom = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存") { custom = customDraft.trimmingCharacters(in: .whitespacesAndNewlines); editCustom = false }
                    }
                }
            }
            .presentationDetents([.medium])
        }
    }
}

// MARK: - 网页

final class WebModel: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
    let web: WKWebView
    @Published var title = ""
    @Published var progress: Double = 0
    @Published var loading = false
    @Published var canBack = false
    @Published var canForward = false
    @Published var error: String?
    let site: WebSite
    private var obs: [NSKeyValueObservation] = []
    private var triedAuto = Set<String>()

    var host: String { URL(string: site.url)?.host ?? site.url }

    init(site: WebSite) {
        self.site = site
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()          // 记住登录状态（cookie）
        web = WKWebView(frame: .zero, configuration: cfg)
        web.allowsBackForwardNavigationGestures = true
        super.init()
        web.navigationDelegate = self
        web.uiDelegate = self
        obs = [
            web.observe(\.estimatedProgress) { [weak self] w, _ in DispatchQueue.main.async { self?.progress = w.estimatedProgress } },
            web.observe(\.title) { [weak self] w, _ in DispatchQueue.main.async { self?.title = w.title ?? "" } },
            web.observe(\.isLoading) { [weak self] w, _ in DispatchQueue.main.async { self?.loading = w.isLoading } },
            web.observe(\.canGoBack) { [weak self] w, _ in DispatchQueue.main.async { self?.canBack = w.canGoBack } },
            web.observe(\.canGoForward) { [weak self] w, _ in DispatchQueue.main.async { self?.canForward = w.canGoForward } },
        ]
        if let u = URL(string: site.url) { web.load(URLRequest(url: u, timeoutInterval: 10)) }
    }

    func reload() {
        error = nil
        if web.url == nil, let u = URL(string: site.url) { web.load(URLRequest(url: u, timeoutInterval: 10)) } else { web.reload() }
    }

    func home() {
        error = nil
        if let u = URL(string: site.url) { web.load(URLRequest(url: u, timeoutInterval: 10)) }
    }

    /// 页面上有密码框就把记住的账号密码填进去；ImmortalWrt（LuCI）的登录页直接点登录
    func autofill(force: Bool = false) {
        guard let cred = WebKeychain.load(host), !cred.pass.isEmpty else { return }
        let page = web.url?.absoluteString ?? ""
        if !force && triedAuto.contains(page) { return }    // 同一页只自动登录一次，密码错了不会一直循环
        triedAuto.insert(page)
        func js(_ s: String) -> String {
            let d = (try? JSONSerialization.data(withJSONObject: [s])) ?? Data("[\"\"]".utf8)
            return String(decoding: d, as: UTF8.self) + "[0]"
        }
        let script = """
        (function(){
          var u = \(js(cred.user)), p = \(js(cred.pass));
          var pw = document.querySelector('input[type=password]');
          if (!pw || pw.value) return 'none';
          function setv(el, v){ el.focus(); el.value = v; el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); }
          var un = document.querySelector('input[name=luci_username], input[name=username], input[type=text][id*=user], input[type=text][name*=user]');
          if (un && u && !un.value) setv(un, u);
          setv(pw, p);
          if (document.querySelector('input[name=luci_password]')) {
            var b = document.querySelector('button.cbi-button-positive, input[type=submit], button[type=submit]');
            if (b) { b.click(); } else if (pw.form) { pw.form.submit(); }
            return 'luci';
          }
          return 'filled';
        })();
        """
        web.evaluateJavaScript(script, completionHandler: nil)
    }

    // ESP32 网页用的是「弹框登录」（Basic 认证）
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let m = challenge.protectionSpace.authenticationMethod
        if m == NSURLAuthenticationMethodHTTPBasic || m == NSURLAuthenticationMethodHTTPDigest,
           challenge.previousFailureCount == 0,
           let cred = WebKeychain.load(challenge.protectionSpace.host) {
            completionHandler(.useCredential, URLCredential(user: cred.user.isEmpty ? (site.user.isEmpty ? "admin" : site.user) : cred.user,
                                                            password: cred.pass, persistence: .forSession))
            return
        }
        if m == NSURLAuthenticationMethodHTTPBasic || m == NSURLAuthenticationMethodHTTPDigest {
            DispatchQueue.main.async { self.error = "这个网页要先登录：点右上角钥匙，填用户名和密码（ESP32 是 admin + 网页密码）" }
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.performDefaultHandling, nil)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        error = nil
        autofill()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError err: Error) {
        let e = err as NSError
        if e.code == NSURLErrorCancelled { return }
        error = "打不开：\(e.localizedDescription)\n要连着家里 Wi-Fi；第一次用要在系统弹窗里允许「本地网络」。"
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError err: Error) {
        let e = err as NSError
        if e.code == NSURLErrorCancelled { return }
        error = e.localizedDescription
    }

    // 网页里的 alert / confirm（例如 LuCI「确定要重启吗」）
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        present(message, cancel: false) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        present(message, cancel: true, done: completionHandler)
    }

    // target=_blank 的链接在当前页打开
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil { webView.load(navigationAction.request) }
        return nil
    }

    private func present(_ msg: String, cancel: Bool, done: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: msg, preferredStyle: .alert)
        if cancel { a.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in done(false) }) }
        a.addAction(UIAlertAction(title: "确定", style: .default) { _ in done(true) })
        guard let root = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first?.rootViewController else {
            done(!cancel); return
        }
        var top = root
        while let p = top.presentedViewController { top = p }
        top.present(a, animated: true)
    }
}

struct WebViewBox: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

struct WebConsoleView: View {
    @StateObject private var m: WebModel
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @State private var showCred = false
    @State private var credUser = ""
    @State private var credPass = ""

    init(site: WebSite) { _m = StateObject(wrappedValue: WebModel(site: site)) }

    var body: some View {
        VStack(spacing: 0) {
            if m.loading {
                ProgressView(value: m.progress).progressViewStyle(.linear).tint(Theme.accent)
            }
            ZStack {
                WebViewBox(web: m.web)
                if let e = m.error {
                    VStack(spacing: 12) {
                        Image(systemName: "wifi.exclamationmark").font(.largeTitle).foregroundStyle(.secondary)
                        Text(e).font(.subheadline).multilineTextAlignment(.center).foregroundStyle(.secondary)
                        Button("重试") { m.reload() }.buttonStyle(.borderedProminent)
                    }
                    .padding(30)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(.background)
                }
            }
            HStack(spacing: 0) {
                bar("chevron.backward", disabled: !m.canBack) { m.web.goBack() }
                bar("chevron.forward", disabled: !m.canForward) { m.web.goForward() }
                bar("house") { m.home() }
                bar(m.loading ? "xmark" : "arrow.clockwise") { if m.loading { m.web.stopLoading() } else { m.reload() } }
                bar("safari") { if let u = m.web.url ?? URL(string: m.site.url) { openURL(u) } }
            }
            .padding(.vertical, 8)
            .background(.bar)
        }
        .navigationTitle(m.title.isEmpty ? m.site.name : m.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { dismiss() } label: { Image(systemName: "xmark") }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    let c = WebKeychain.load(m.host)
                    credUser = c?.user ?? m.site.user
                    credPass = c?.pass ?? ""
                    showCred = true
                } label: {
                    Image(systemName: WebKeychain.load(m.host) == nil ? "key" : "key.fill")
                }
            }
        }
        .sheet(isPresented: $showCred) {
            NavigationStack {
                Form {
                    Section {
                        TextField("用户名", text: $credUser)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                        SecureField("密码", text: $credPass)
                    } header: { Text(m.host) } footer: {
                        Text("只存在这台手机的钥匙串里，不进备份、不上传。打开这个后台时自动填好并登录。\nImmortalWrt 用户名一般是 root；ESP32 是 admin；小米路由器只要填密码。")
                    }
                    if WebKeychain.load(m.host) != nil {
                        Section {
                            Button("忘掉这个密码", role: .destructive) { WebKeychain.delete(m.host); showCred = false }
                        }
                    }
                }
                .navigationTitle("记住登录")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("取消") { showCred = false } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("保存并登录") {
                            WebKeychain.save(m.host, user: credUser.trimmingCharacters(in: .whitespaces), pass: credPass)
                            showCred = false
                            if m.error != nil { m.reload() } else { m.autofill(force: true) }
                        }
                        .disabled(credPass.isEmpty)
                    }
                }
            }
            .presentationDetents([.medium])
        }
    }

    private func bar(_ symbol: String, disabled: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.body.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 32)
        }
        .disabled(disabled)
    }
}
