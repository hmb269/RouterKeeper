import SwiftUI

/// 设置页里的「代理」入口卡片
struct ProxyEntryCard: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: ProxyStatus?

    var body: some View {
        CardSection(footer: "脚本打开「走代理」后，通过路由器上已有的 mihomo 访问国外网站。") {
            NavigationLink {
                ProxySettingsView()
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "globe.asia.australia.fill",
                                 colors: (Color(red: 0.55, green: 0.45, blue: 1.0), Color(red: 0.25, green: 0.75, blue: 0.95)),
                                 size: 34)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("代理").font(.subheadline.weight(.semibold))
                        if let line = summary {
                            Text(line).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!api.isConnected)
        }
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            st = try? await api.get("proxy.status", as: ProxyStatus.self)
        }
    }

    private var summary: String? {
        guard let st else { return nil }
        if !st.installed { return "路由器上没装 mihomo" }
        if !st.running { return "mihomo 没在运行" }
        var s = "运行中"
        if let m = st.rssMb { s += " · 占内存 \(Int(m.rounded())) MB" }
        let n = st.providers.compactMap(\.nodes).reduce(0, +)
        if n > 0 { s += " · \(n) 个节点" }
        return s
    }
}

/// 任务页 TR3000 卡片里的一行「代理」
struct ProxyRow: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: ProxyStatus?

    var body: some View {
        NavigationLink {
            ProxySettingsView()
        } label: {
            HStack(spacing: 12) {
                GradientIcon(symbol: "globe.asia.australia.fill",
                             colors: (Color(red: 0.55, green: 0.45, blue: 1.0), Color(red: 0.25, green: 0.75, blue: 0.95)),
                             size: 32)
                VStack(alignment: .leading, spacing: 2) {
                    Text("代理").font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                    Text(summary ?? "脚本「走代理」时用路由器上的 mihomo").font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
            }
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!api.isConnected)
        .task(id: api.connectGeneration) {
            guard api.isConnected else { return }
            st = try? await api.get("proxy.status", as: ProxyStatus.self)
        }
    }

    private var summary: String? {
        guard let st else { return nil }
        if !st.installed { return "路由器上没装 mihomo" }
        if !st.running { return "mihomo 没在运行" }
        var s = "运行中"
        if let m = st.rssMb { s += " · 占内存 \(Int(m.rounded())) MB" }
        let n = st.providers.compactMap(\.nodes).reduce(0, +)
        if n > 0 { s += " · \(n) 个节点" }
        return s
    }
}

/// 代理详情：状态、订阅、测速、重启
struct ProxySettingsView: View {
    @EnvironmentObject var api: RouterAPI

    @State private var st: ProxyStatus?
    @State private var loading = false
    @State private var tests: [ProxyTestItem] = []
    @State private var testing = false
    @State private var busy: String?
    @State private var message: String?
    @State private var messageOK = true
    @State private var newURL = ""
    @State private var showSub = false
    @State private var confirmRestart = false

    var body: some View {
        Form {
            Group {
                statusSection
                subSection
                testSection

                Section {
                    Button {
                        confirmRestart = true
                    } label: {
                        actionLabel("重启 mihomo", symbol: "arrow.clockwise", key: "restart")
                    }
                    .disabled(busy != nil || st?.installed != true)
                } footer: {
                    Text("mihomo 只给脚本当代理用，不影响家里上网。YouTube 同步脚本也靠它，别删。")
                }

                if let message {
                    Section {
                        Text(message)
                            .font(.callout)
                            .foregroundStyle(messageOK ? Theme.up : Theme.down)
                    }
                }
            }
            .listRowBackground(GlassRow())
        }
        .glassList()
        .navigationTitle("代理")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .confirmationDialog("重启 mihomo？正在走代理的脚本会断一下。", isPresented: $confirmRestart, titleVisibility: .visible) {
            Button("重启") { Task { await run("restart", "proxy.restart", lan: false) } }
        }
        .sheet(isPresented: $showSub) { subSheet }
    }

    // MARK: - 状态

    @ViewBuilder private var statusSection: some View {
        Section {
            if let st {
                HStack {
                    Circle()
                        .fill(st.running && st.listening ? Theme.up : Theme.down)
                        .frame(width: 9, height: 9)
                    Text(stateText(st)).font(.subheadline.weight(.semibold))
                    Spacer()
                    if loading { ProgressView() }
                }
                row("占用内存", st.rssMb.map { String(format: "%.1f MB", $0) } ?? "—")
                row("代理端口", "127.0.0.1:\(st.port)" + (st.listening ? "" : "（不通）"))
                if let node = st.node {
                    row(st.group ?? "当前节点", node)
                }
                if let a = st.autostart {
                    row("开机自启", a ? "是" : "否")
                }
            } else if loading {
                HStack { ProgressView(); Text("读取中…").foregroundStyle(.secondary) }
            } else {
                Text("读不到状态，可能需要先更新路由器端（设置 → 路由器端）").foregroundStyle(.secondary)
            }
        } header: {
            Text("mihomo")
        }
    }

    private func stateText(_ st: ProxyStatus) -> String {
        if !st.installed { return "没装 mihomo" }
        if !st.running { return "没在运行" }
        return st.listening ? "运行中" : "在运行，但端口不通"
    }

    // MARK: - 订阅

    @ViewBuilder private var subSection: some View {
        Section {
            if let st, !st.providers.isEmpty {
                ForEach(st.providers, id: \.self) { p in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(p.name).font(.subheadline.weight(.semibold))
                            Spacer()
                            Text(p.nodes.map { "\($0) 个节点" } ?? "节点数未知")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        if let u = p.url, !u.isEmpty {
                            Text(u).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Text("节点更新于 " + (p.updated ?? "—")).font(.caption).foregroundStyle(.tertiary)
                    }
                    .padding(.vertical, 2)
                }
            } else if st != nil {
                Text("配置里没找到订阅（proxy-providers）").foregroundStyle(.secondary)
            }
            Button {
                Task { await run("update", "proxy.update_sub", lan: false) }
            } label: {
                actionLabel("立即更新订阅", symbol: "arrow.down.circle", key: "update")
            }
            .disabled(busy != nil || (st?.providers.isEmpty ?? true))
            Button {
                newURL = ""
                showSub = true
            } label: {
                Label("更换订阅链接", systemImage: "link")
            }
            .disabled(busy != nil || (st?.providers.isEmpty ?? true))
        } header: {
            Text("机场订阅")
        } footer: {
            Text("更换订阅要连家里 Wi-Fi。新链接拉不到节点会自动恢复原来的。")
        }
    }

    private var subSheet: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://…", text: $newURL, axis: .vertical)
                        .font(.system(.callout, design: .monospaced))
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Button {
                        if let s = UIPasteboard.general.string { newURL = s.trimmingCharacters(in: .whitespacesAndNewlines) }
                    } label: {
                        Label("从剪贴板粘贴", systemImage: "doc.on.clipboard")
                    }
                } header: {
                    Text("新的订阅链接（Clash / mihomo 格式）")
                } footer: {
                    Text("会先备份原配置，再替换链接、重启 mihomo、等它下载节点。")
                }
                .listRowBackground(GlassRow())
            }
            .glassList()
            .navigationTitle("更换订阅")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { showSub = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        showSub = false
                        let u = newURL.trimmingCharacters(in: .whitespacesAndNewlines)
                        Task { await run("sub", "proxy.set_sub", ["url": u], lan: true) }
                    }
                    .disabled(!newURL.lowercased().hasPrefix("http"))
                }
            }
        }
        .presentationDetents([.medium])
    }

    // MARK: - 测速

    @ViewBuilder private var testSection: some View {
        Section {
            ForEach(tests, id: \.self) { t in
                HStack {
                    Text(t.name)
                    Spacer()
                    latency("直连", t.directMs)
                    latency("代理", t.proxyMs)
                }
                .font(.subheadline)
            }
            Button {
                Task { await test() }
            } label: {
                HStack {
                    Label(tests.isEmpty ? "测一下" : "再测一次", systemImage: "speedometer")
                    Spacer()
                    if testing { ProgressView() }
                }
            }
            .disabled(testing)
        } header: {
            Text("连通测试")
        } footer: {
            Text("从路由器分别直连和走代理访问，看哪些网站需要开「走代理」。")
        }
    }

    private func latency(_ label: String, _ ms: Int?) -> some View {
        HStack(spacing: 3) {
            Text(label).foregroundStyle(.secondary)
            Text(ms.map { "\($0)ms" } ?? "✕")
                .monospacedDigit()
                .foregroundStyle(ms == nil ? Theme.down : (ms! < 800 ? Theme.up : Color.orange))
        }
        .font(.caption)
        .frame(width: 92, alignment: .trailing)
    }

    // MARK: - 小部件

    private func row(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k).foregroundStyle(.secondary)
            Spacer()
            Text(v).multilineTextAlignment(.trailing).lineLimit(1)
        }
        .font(.subheadline)
    }

    private func actionLabel(_ title: String, symbol: String, key: String) -> some View {
        HStack {
            Label(title, systemImage: symbol)
            Spacer()
            if busy == key { ProgressView() }
        }
    }

    // MARK: - 请求

    private func load() async {
        loading = true
        defer { loading = false }
        st = try? await api.get("proxy.status", as: ProxyStatus.self)
    }

    private func test() async {
        testing = true
        defer { testing = false }
        do {
            tests = try await api.get("proxy.test", as: ProxyTestResp.self, timeout: 30).results
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }

    private func run(_ key: String, _ action: String, _ data: [String: Any] = [:], lan: Bool) async {
        busy = key
        message = nil
        defer { busy = nil }
        do {
            let r: MsgResp = lan
                ? try await api.lan(action, data, as: MsgResp.self, timeout: 90)
                : try await api.get(action, data, as: MsgResp.self, timeout: 90)
            messageOK = true
            message = r.msg
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
        await load()
    }
}
