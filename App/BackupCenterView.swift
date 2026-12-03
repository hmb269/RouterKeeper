import SwiftUI

/// 设置页里的入口：一行，点进去是备份中心
struct BackupEntryCard: View {
    @EnvironmentObject var api: RouterAPI
    let onRestore: (ConnSettings) -> Void
    @ObservedObject private var auto = AutoBackup.shared
    @ObservedObject private var mig = MigrateRunner.shared

    init(onRestore: @escaping (ConnSettings) -> Void) { self.onRestore = onRestore }

    var body: some View {
        CardSection(title: "备份") {
            NavigationLink {
                BackupCenterView(onRestore: onRestore)
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "lock.shield.fill", colors: (Theme.up, Color(red: 0.15, green: 0.65, blue: 0.55)), size: 34)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("备份与恢复").font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                        Text(summary).font(.caption).foregroundStyle(MigKeychain.load() == nil ? Color.orange : Color.secondary).lineLimit(2)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private var summary: String {
        guard MigKeychain.load() != nil else { return "还没设备份密码，自动备份暂停中" }
        var parts = ["设置备份 \(auto.count) 份"]
        if let d = mig.lastDone { parts.append("整机备份 \(MigFmt.day(d))") } else { parts.append("还没整机备份") }
        return parts.joined(separator: " · ")
    }
}

/// 备份中心：一个密码、一个文件夹，所有备份都在这
struct BackupCenterView: View {
    @EnvironmentObject var api: RouterAPI
    let onRestore: (ConnSettings) -> Void
    @ObservedObject private var auto = AutoBackup.shared
    @ObservedObject private var mig = MigrateRunner.shared

    @State private var hasPw = MigKeychain.load() != nil
    @State private var showPw = false
    @State private var files: [URL] = []
    @State private var cloud: [CloudBlob]?
    @State private var cloudErr: String?
    @State private var toast: String?
    @State private var deleting: URL?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                overview
                passwordCard
                autoCard
                filesCard
                BackupCard(current: api.settings, onRestore: onRestore)
                restoreCard
                cloudCard
                espNote
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 110)
        }
        .background(AppBackground())
        .navigationTitle("备份与恢复")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .onAppear { reload() }
        .onChange(of: auto.running) { _, r in if !r { reload() } }
        .onChange(of: mig.running) { _, r in if !r { reload() } }
        .sheet(isPresented: $showPw) {
            BackupPasswordSheet(hasOld: hasPw) { msg in
                hasPw = MigKeychain.load() != nil
                toast = msg
                reload()
            }
        }
        .confirmationDialog("删除这份备份？", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                            titleVisibility: .visible) {
            Button("删除", role: .destructive) {
                if let u = deleting { try? FileManager.default.removeItem(at: u) }
                reload()
            }
        }
    }

    private func reload() { files = BackupStore.files() }

    // MARK: 总览

    private var overview: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("所有备份都用一个「备份密码」加密，放在一个地方：").font(.subheadline)
            Text(BackupStore.place).font(.subheadline.weight(.semibold))
            VStack(alignment: .leading, spacing: 6) {
                bullet("设置备份", "路由管家的连接设置、自动化、推送、脚本、电饭锅、在家检测（含 ESP32 配置）。打开 App 时自动存，有变化才存，留 20 份。重装 App、换手机用。")
                bullet("整机备份", "路由器上所有自己装的东西。每周自动一次，留 6 份。换路由器用。")
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(22)
        .padding(.top, 8)
    }

    private func bullet(_ t: String, _ d: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text(t).font(.caption.weight(.bold)).foregroundStyle(Theme.accent).frame(width: 58, alignment: .leading)
            Text(d).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: 密码

    private var passwordCard: some View {
        CardSection(title: "备份密码",
                    footer: "密码存在这台 iPhone 的钥匙串里（不进 iCloud、不进路由器、不进备份文件），自动备份要用。**忘了密码备份就打不开**，没有任何办法找回；换手机要自己记得。建议 10 位以上、字母加数字。") {
            Button { showPw = true } label: {
                HStack(spacing: 12) {
                    Image(systemName: hasPw ? "key.fill" : "key")
                        .foregroundStyle(hasPw ? Theme.up : .orange).frame(width: 26)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(hasPw ? "已设置" : "还没设置").font(.subheadline.weight(.semibold)).foregroundStyle(.primary)
                        Text(hasPw ? "点这里修改" : "设好之后自动备份才会开始")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if BackupStore.legacyCount > 0 {
                RowDivider()
                Text("还有 \(BackupStore.legacyCount) 份以前的明文备份，设好密码后会自动加密搬进来。")
                    .font(.caption).foregroundStyle(.orange).padding(.vertical, 8)
            }
        }
    }

    // MARK: 自动备份

    private var autoCard: some View {
        CardSection(title: "自动备份") {
            Toggle(isOn: $auto.enabled) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("设置备份")
                    Text(auto.lastError ?? (auto.lastSaved.map { "打开 App 时 · 上次 \($0)" } ?? "打开 App 时，有变化才存"))
                        .font(.caption).foregroundStyle(auto.lastError == nil ? Color.secondary : Color.orange)
                }
            }
            .padding(.vertical, 8)
            RowDivider()
            Toggle(isOn: $mig.autoWeekly) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("整机备份")
                    Text(mig.lastDone.map { "每周一次，在家里 Wi-Fi 时 · 上次 \(MigFmt.time($0))" } ?? "每周一次，在家里 Wi-Fi 时")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 8)
            RowDivider()
            Toggle(isOn: $mig.uploadCloud) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("同时存一份到云端")
                    Text("用「云端兜底」的 Cloudflare Worker，只存加密后的文件").font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 8)
            RowDivider()
            HStack(spacing: 10) {
                Button {
                    Task {
                        if let m = await auto.run(api: api, force: true) { toast = m }
                        else if let e = auto.lastError { toast = e }
                        reload()
                    }
                } label: {
                    Label(auto.running ? "备份中…" : "现在备份设置", systemImage: "arrow.down.doc")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(Color.white.opacity(0.08), in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(!hasPw || auto.running || !api.isConnected)
                NavigationLink {
                    MigrateView()
                } label: {
                    Label(mig.running ? mig.step : "整机备份…", systemImage: "externaldrive.badge.icloud")
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(Color.white.opacity(0.08), in: Capsule())
                }
                .buttonStyle(.plain)
            }
            .padding(.vertical, 10)
        }
    }

    // MARK: 文件

    private var filesCard: some View {
        CardSection(title: "手机上的备份（\(files.count) 份）",
                    footer: "删 App 会一起删掉。隔段时间点 ⋯ →「分享」存一份到 iCloud 云盘或电脑。") {
            if files.isEmpty {
                Text(hasPw ? "还没有" : "设好备份密码后开始").font(.subheadline).foregroundStyle(.secondary).padding(.vertical, 10)
            }
            ForEach(Array(files.prefix(30).enumerated()), id: \.element) { i, u in
                if i > 0 { RowDivider() }
                let isMig = u.lastPathComponent.hasPrefix(BackupStore.migPrefix)
                HStack(spacing: 10) {
                    Image(systemName: isMig ? "externaldrive.fill" : "gearshape.fill")
                        .foregroundStyle(isMig ? Color(red: 0.75, green: 0.5, blue: 1.0) : Theme.accent).frame(width: 22)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isMig ? "整机备份" : "设置备份").font(.subheadline.weight(.semibold))
                        Text(MigFmt.time(BackupStore.modDate(u)) + " · " + MigFmt.size(BackupStore.size(u)))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Menu {
                        ShareLink(item: u) { Label("分享 / 存到别处", systemImage: "square.and.arrow.up") }
                        Button(role: .destructive) { deleting = u } label: { Label("删除", systemImage: "trash") }
                    } label: {
                        Image(systemName: "ellipsis").font(.system(size: 15, weight: .bold)).foregroundStyle(.primary)
                            .frame(width: 32, height: 32).glassCapsule()
                    }
                }
                .padding(.vertical, 8)
            }
        }
    }

    // MARK: 整机还原

    private var restoreCard: some View {
        CardSection(title: "整机还原") {
            NavigationLink {
                MigrateRestoreView()
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "arrow.down.to.line.circle.fill", colors: (Color(red: 0.75, green: 0.5, blue: 1.0), Color(red: 0.5, green: 0.35, blue: 0.95)), size: 32)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("用整机备份装回路由器").foregroundStyle(.primary)
                        Text("换路由器、重刷系统后用：脚本、服务、定时任务、配置、软件一次装回").font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                    Spacer()
                    Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    // MARK: 云端

    private var cloudCard: some View {
        CardSection(title: "云端的备份", footer: "云端留最近 10 份设置备份、4 份整机备份。要在家里 Wi-Fi 下才能看。") {
            Button {
                Task {
                    do {
                        cloud = try await mig.cloudList(api: api)
                        cloudErr = nil
                    } catch { cloudErr = error.localizedDescription }
                }
            } label: {
                Label("看看云端有哪些", systemImage: "icloud").padding(.vertical, 10)
            }
            .buttonStyle(.plain)
            .foregroundStyle(Theme.accent)
            if let cloud {
                if cloud.isEmpty {
                    RowDivider()
                    Text("云端还没有").font(.caption).foregroundStyle(.secondary).padding(.vertical, 8)
                }
                ForEach(cloud) { b in
                    RowDivider()
                    HStack {
                        Text(b.name.hasPrefix("rk-") ? "整机备份" : "设置备份").font(.subheadline)
                        Spacer()
                        Text(b.at + " · " + MigFmt.size(b.size)).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 8)
                }
            }
            if let cloudErr {
                RowDivider()
                Text(cloudErr).font(.caption).foregroundStyle(Theme.down).padding(.vertical, 8)
            }
        }
    }

    private var espNote: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("ESP32「阿波在家」的配置", systemImage: "sensor.fill").font(.subheadline.weight(.semibold))
            Text("路由器另外会自动备份 ESP32 的配置（成员、设备、IRK、区域、传感器），用来恢复到新板子：在「在家 → 进阶 → 备份与搬家」里操作。上面的设置备份和整机备份里也都带着最新一份，不用另外管。")
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassCard(22)
    }
}

/// 设 / 改备份密码。改密码时，手机上已有的备份全部换成新密码重新加密。
struct BackupPasswordSheet: View {
    @Environment(\.dismiss) private var dismiss
    let hasOld: Bool
    let done: (String) -> Void
    @State private var old = ""
    @State private var p1 = ""
    @State private var p2 = ""
    @State private var working = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if hasOld {
                    Section("现在的密码") {
                        SecureField("现在的密码", text: $old)
                    }
                }
                Section {
                    SecureField("新密码，至少 8 位", text: $p1)
                    SecureField("再输一次", text: $p2)
                } header: { Text(hasOld ? "新密码" : "备份密码") } footer: {
                    Text(hasOld ? "手机上已有的备份会换成新密码重新加密。云端已有的几份还是旧密码，之后新传的用新密码。"
                                : "以前的明文备份会自动加密。忘了密码备份就打不开，记在可靠的地方。")
                }
                if let error {
                    Section { Text(error).foregroundStyle(Theme.down) }
                }
            }
            .glassList()
            .navigationTitle(hasOld ? "修改备份密码" : "设置备份密码")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if working { ProgressView() } else {
                        Button("保存") { Task { await save() } }.disabled(p1.count < 8 || p1 != p2)
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(working)
    }

    private func save() async {
        if hasOld, old != MigKeychain.load() {
            error = "现在的密码不对"
            return
        }
        working = true
        defer { working = false }
        let newPw = p1
        var failed = 0
        if hasOld {
            let oldPw = old
            let urls = BackupStore.files()
            failed = await Task.detached(priority: .userInitiated) { () -> Int in
                var bad = 0
                for u in urls {
                    guard let d = try? Data(contentsOf: u),
                          let plain = try? MigrateCrypto.decrypt(d, password: oldPw),
                          let enc = try? MigrateCrypto.encrypt(plain, password: newPw) else { bad += 1; continue }
                    let date = BackupStore.modDate(u)
                    if (try? enc.write(to: u, options: .atomic)) == nil { bad += 1; continue }
                    try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: u.path)
                }
                return bad
            }.value
        }
        MigKeychain.save(newPw)
        BackupStore.migrateLegacy(password: newPw)
        done(failed > 0 ? "密码已改，有 \(failed) 份备份没能换成新密码（还是旧密码）" : (hasOld ? "密码已改，手机上的备份都换成了新密码" : "备份密码已设好，自动备份开始工作"))
        dismiss()
    }
}
