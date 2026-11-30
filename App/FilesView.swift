import SwiftUI
import UIKit

// MARK: - 浏览路由器上的文件（只读，只能在家里 Wi-Fi 下用）

struct FsItem: Decodable, Hashable {
    var name: String
    var dir: Bool
    var link: Bool
    var size: Int
    var mtime: String
}

struct FsList: Decodable {
    var path: String
    var parent: String?
    var items: [FsItem]
}

struct FsFile: Decodable {
    var path: String
    var size: Int
    var binary: Bool
    var truncated: Bool
    var text: String
    var mtime: String?
}

func fileSize(_ n: Int) -> String {
    if n < 1024 { return "\(n) B" }
    if n < 1024 * 1024 { return String(format: "%.1f KB", Double(n) / 1024) }
    return String(format: "%.1f MB", Double(n) / 1024 / 1024)
}

/// 设置页入口
struct FilesEntryCard: View {
    @EnvironmentObject var api: RouterAPI

    var body: some View {
        CardSection(footer: "只能在家里 Wi-Fi 下用。改文件要先输路由器密码，改之前自动备份原文件（留最近 10 份）。也可以把文件分享出去。") {
            NavigationLink {
                FolderView(path: "/root")
            } label: {
                HStack(spacing: 12) {
                    GradientIcon(symbol: "folder.fill",
                                 colors: (Color(red: 0.40, green: 0.70, blue: 1.0), Color(red: 0.30, green: 0.45, blue: 0.95)),
                                 size: 34)
                    Text("路由器文件").font(.subheadline.weight(.semibold))
                    Spacer()
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 10)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

struct FolderView: View {
    @EnvironmentObject var api: RouterAPI
    let path: String
    @State private var list: FsList?
    @State private var error: String?
    @State private var loading = false
    @State private var filter = ""

    private static let shortcuts: [(String, String)] = [
        ("/root", "主目录"), ("/root/speaker", "音箱 / 电饭锅"), ("/root/routerkeeper", "路由管家"),
        ("/etc/config", "系统配置"), ("/etc/mihomo", "代理"), ("/", "根目录"),
    ]

    var body: some View {
        List {
            if path == "/root" {
                Section("常用") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(Self.shortcuts, id: \.0) { sc in
                                NavigationLink {
                                    FolderView(path: sc.0)
                                } label: {
                                    Text(sc.1).font(.caption.weight(.semibold))
                                        .padding(.horizontal, 12).padding(.vertical, 7)
                                        .background(Color.white.opacity(0.08), in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }

            if let error {
                Section {
                    Text(error).foregroundStyle(Theme.down)
                    Button("重试") { Task { await load() } }
                }
            }

            if let list {
                Section {
                    if shown(list).isEmpty {
                        Text(filter.isEmpty ? "空文件夹" : "没有匹配的").foregroundStyle(.secondary)
                    }
                    ForEach(shown(list), id: \.self) { it in
                        let full = (list.path == "/" ? "" : list.path) + "/" + it.name
                        NavigationLink {
                            if it.dir { FolderView(path: full) } else { FileView(path: full) }
                        } label: {
                            row(it)
                        }
                    }
                } header: {
                    Text(list.path).textCase(nil).lineLimit(1).truncationMode(.head)
                }
            } else if loading {
                Section { HStack { ProgressView(); Text("读取中…").foregroundStyle(.secondary) } }
            }
        }
        .listRowBackground(GlassRow())
        .glassList()
        .searchable(text: $filter, placement: .navigationBarDrawer(displayMode: .automatic), prompt: "筛选文件名")
        .navigationTitle(path == "/" ? "/" : (path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { if list == nil { await load() } }
    }

    private func shown(_ l: FsList) -> [FsItem] {
        let f = filter.trimmingCharacters(in: .whitespaces).lowercased()
        return f.isEmpty ? l.items : l.items.filter { $0.name.lowercased().contains(f) }
    }

    private func row(_ it: FsItem) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon(it))
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(it.dir ? Color(red: 0.45, green: 0.72, blue: 1.0) : color(it))
                .frame(width: 26)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(it.name).font(.subheadline.weight(.medium)).lineLimit(1)
                    if it.link { Image(systemName: "arrow.turn.up.right").font(.caption2).foregroundStyle(.secondary) }
                }
                Text(it.dir ? it.mtime : "\(fileSize(it.size)) · \(it.mtime)")
                    .font(.caption2).foregroundStyle(.secondary)
            }
        }
    }

    private func ext(_ n: String) -> String { (n as NSString).pathExtension.lowercased() }

    private func icon(_ it: FsItem) -> String {
        if it.dir { return "folder.fill" }
        switch ext(it.name) {
        case "py", "sh", "js", "lua": return "chevron.left.forwardslash.chevron.right"
        case "json", "yaml", "yml", "conf", "cfg", "ini", "toml": return "gearshape"
        case "log", "txt", "md": return "doc.text"
        case "jpg", "jpeg", "png", "gif": return "photo"
        case "mp3", "m4a", "wav", "aac": return "waveform"
        case "mp4", "mkv", "ts", "m3u8": return "film"
        case "zip", "gz", "tar", "ipk": return "archivebox"
        default: return "doc"
        }
    }

    private func color(_ it: FsItem) -> Color {
        switch ext(it.name) {
        case "py": return Color(red: 1.0, green: 0.82, blue: 0.35)
        case "sh", "js", "lua": return Theme.up
        case "json", "yaml", "yml", "conf", "cfg", "ini", "toml": return .orange
        case "log": return .secondary
        default: return Color(white: 0.75)
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            list = try await api.lan("fs.list", ["path": path], as: FsList.self, timeout: 10)
            error = nil
        } catch {
            self.error = error.localizedDescription + "\n（要连家里的 Wi-Fi）"
        }
    }
}

/// 改文件用的钥匙：输一次路由器密码，15 分钟内不用再输（路由器那边每用一次续 15 分钟）
@MainActor
final class FsAuth {
    static let shared = FsAuth()
    var key: String?
    var until = Date.distantPast
    var valid: String? { (key != nil && until > Date()) ? key : nil }
    func set(_ k: String, ttl: Int) { key = k; until = Date().addingTimeInterval(Double(ttl) - 30) }
    func touch() { until = Date().addingTimeInterval(14 * 60) }
    func clear() { key = nil }
}

struct FsKey: Decodable { var key: String; var ttl: Int }
struct FsSaved: Decodable { var msg: String; var mtime: String; var size: Int }

struct FileView: View {
    @EnvironmentObject var api: RouterAPI
    let path: String
    @State private var file: FsFile?
    @State private var error: String?
    @State private var shareURL: URL?
    @State private var ref = TextViewRef()

    // 编辑
    @State private var editing = false
    @State private var draft = ""
    @State private var askPassword = false
    @State private var password = ""
    @State private var busy = false
    @State private var note: String?
    @State private var noteOK = true
    @State private var forceAsk: String?          // 语法错误 / 冲突时问「仍然保存？」
    @State private var showRestart = false
    @State private var confirmDiscard = false

    private var isPython: Bool { path.hasSuffix(".py") }

    var body: some View {
        Group {
            if let file {
                if file.binary {
                    VStack(spacing: 10) {
                        Image(systemName: "doc.questionmark").font(.system(size: 44)).foregroundStyle(.secondary)
                        Text("这不是文本文件（\(fileSize(file.size))），没法直接看").foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    VStack(spacing: 0) {
                        HStack(spacing: 6) {
                            if editing {
                                Image(systemName: "pencil").font(.caption2.weight(.bold)).foregroundStyle(Theme.accent)
                                Text(draft == file.text ? "编辑中" : "编辑中 · 有改动没保存")
                                    .font(.caption2.weight(.semibold)).foregroundStyle(Theme.accent)
                            } else {
                                Text(info(file)).font(.caption2).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if busy { ProgressView().controlSize(.mini) }
                        }
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        if let note {
                            HStack(alignment: .top, spacing: 8) {
                                Text(note).font(.caption).foregroundStyle(noteOK ? Theme.up : Theme.down)
                                Spacer(minLength: 4)
                                if showRestart {
                                    Button("重启服务") { Task { await restart() } }
                                        .font(.caption.weight(.bold))
                                        .buttonStyle(.bordered)
                                }
                            }
                            .padding(.horizontal, 14).padding(.bottom, 6)
                        }
                        CodeTextView(text: editing ? draft : file.text, ref: ref,
                                     editable: editing, onChange: { draft = $0 })
                    }
                }
            } else if let error {
                VStack(spacing: 12) {
                    Text(error).foregroundStyle(Theme.down).multilineTextAlignment(.center)
                    Button("重试") { Task { await load() } }
                }
                .padding()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .background(AppBackground())
        .navigationTitle((path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(editing)
        .toolbar {
            if editing {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") {
                        if draft != file?.text { confirmDiscard = true } else { editing = false }
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("保存") { Task { await save(force: false) } }
                        .fontWeight(.bold)
                        .disabled(busy || draft == file?.text)
                }
            } else {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if let file, !file.binary {
                        Button {
                            ref.view?.findInteraction?.presentFindNavigator(showingReplace: false)
                        } label: {
                            Image(systemName: "magnifyingglass")
                        }
                        if !file.truncated {
                            Button {
                                startEdit()
                            } label: {
                                Image(systemName: "pencil")
                            }
                        }
                        Menu {
                            Button {
                                UIPasteboard.general.string = file.text
                            } label: { Label("复制全部", systemImage: "doc.on.doc") }
                            Button {
                                UIPasteboard.general.string = file.path
                            } label: { Label("复制路径", systemImage: "link") }
                            if let shareURL {
                                ShareLink(item: shareURL) { Label("分享文件", systemImage: "square.and.arrow.up") }
                            }
                        } label: {
                            Image(systemName: "ellipsis.circle")
                        }
                    }
                }
            }
        }
        .alert("输入路由器密码", isPresented: $askPassword) {
            SecureField("路由器 root 密码", text: $password)
            Button("取消", role: .cancel) { password = "" }
            Button("确定") { Task { await unlock() } }
        } message: {
            Text("改路由器上的文件要先验证，就是登录路由器后台用的密码。15 分钟内不用再输。")
        }
        .alert("仍然保存？", isPresented: Binding(get: { forceAsk != nil }, set: { if !$0 { forceAsk = nil } })) {
            Button("取消", role: .cancel) {}
            Button("仍然保存", role: .destructive) { Task { await save(force: true) } }
        } message: {
            Text(forceAsk ?? "")
        }
        .confirmationDialog("改动还没保存", isPresented: $confirmDiscard, titleVisibility: .visible) {
            Button("不保存，退出编辑", role: .destructive) { draft = file?.text ?? ""; editing = false }
        }
        .task { if file == nil { await load() } }
    }

    private func info(_ f: FsFile) -> String {
        var parts: [String] = [fileSize(f.size)]
        let lines = f.text.split(separator: "\n", omittingEmptySubsequences: false).count
        parts.append("\(lines) 行")
        if let m = f.mtime { parts.append(m) }
        if f.truncated { parts.append("只显示前 1 MB") }
        return parts.joined(separator: " · ")
    }

    // MARK: - 编辑

    private func startEdit() {
        if FsAuth.shared.valid != nil {
            draft = file?.text ?? ""
            note = nil
            editing = true
        } else {
            password = ""
            askPassword = true
        }
    }

    private func unlock() async {
        let pw = password
        password = ""
        busy = true
        defer { busy = false }
        do {
            let k = try await api.lan("fs.unlock", ["password": pw], as: FsKey.self, timeout: 15)
            FsAuth.shared.set(k.key, ttl: k.ttl)
            draft = file?.text ?? ""
            note = nil
            editing = true
        } catch {
            noteOK = false
            note = error.localizedDescription
        }
    }

    private func save(force: Bool) async {
        guard let file else { return }
        guard let key = FsAuth.shared.valid else {
            password = ""
            askPassword = true
            return
        }
        busy = true
        defer { busy = false }
        do {
            var d: [String: Any] = ["path": file.path, "text": draft, "key": key, "force": force]
            if let m = file.mtime { d["mtime"] = m }
            let r = try await api.lan("fs.write", d, as: FsSaved.self, timeout: 20)
            FsAuth.shared.touch()
            var f = file
            f.text = draft
            f.size = r.size
            f.mtime = r.mtime
            self.file = f
            editing = false
            noteOK = true
            note = r.msg + (isPython ? "。常驻的程序（task_trigger.py、speak.py、cooker.py）要重启服务才生效" : "")
            showRestart = isPython
        } catch {
            let m = error.localizedDescription
            if m.contains("钥匙过期") {
                FsAuth.shared.clear()
                password = ""
                askPassword = true
            } else if m.contains("语法错误") || m.contains("冲突") {
                forceAsk = m
            } else {
                noteOK = false
                note = m
            }
        }
    }

    private func restart() async {
        guard let key = FsAuth.shared.valid else { password = ""; askPassword = true; return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.lan("fs.restart", ["key": key], as: MsgResp.self, timeout: 10)
            noteOK = true
            note = r.msg
            showRestart = false
        } catch {
            noteOK = false
            note = error.localizedDescription
        }
    }

    private func load() async {
        do {
            let f = try await api.lan("fs.read", ["path": path], as: FsFile.self, timeout: 15)
            file = f
            error = nil
            if !f.binary {
                let u = FileManager.default.temporaryDirectory.appendingPathComponent((path as NSString).lastPathComponent)
                try? f.text.data(using: .utf8)?.write(to: u, options: .atomic)
                shareURL = u
            }
        } catch {
            self.error = error.localizedDescription + "\n（要连家里的 Wi-Fi）"
        }
    }
}

final class TextViewRef {
    weak var view: UITextView?
}

/// 大文件用 UITextView 显示（SwiftUI 的 Text 显示几千行会卡），自带系统的「查找」；editable 时可以改
struct CodeTextView: UIViewRepresentable {
    let text: String
    let ref: TextViewRef
    var editable = false
    var onChange: (String) -> Void = { _ in }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let v = UITextView()
        v.isSelectable = true
        v.backgroundColor = .clear
        v.textColor = UIColor(white: 0.92, alpha: 1)
        v.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        v.textContainerInset = UIEdgeInsets(top: 8, left: 10, bottom: 40, right: 10)
        v.isFindInteractionEnabled = true
        v.dataDetectorTypes = []
        v.alwaysBounceVertical = true
        v.textContainer.lineBreakMode = .byCharWrapping
        // 改代码：关掉自动纠错、智能引号这些，不然 " 会被换成中文引号
        v.autocorrectionType = .no
        v.autocapitalizationType = .none
        v.spellCheckingType = .no
        v.smartQuotesType = .no
        v.smartDashesType = .no
        v.smartInsertDeleteType = .no
        v.keyboardDismissMode = .interactive
        v.delegate = context.coordinator
        v.text = text
        v.isEditable = editable
        ref.view = v
        return v
    }

    func updateUIView(_ v: UITextView, context: Context) {
        context.coordinator.parent = self
        if v.text != text { v.text = text }
        if v.isEditable != editable {
            v.isEditable = editable
            v.textColor = editable ? .white : UIColor(white: 0.92, alpha: 1)
            if !editable { v.resignFirstResponder() }
        }
        ref.view = v
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: CodeTextView
        init(_ p: CodeTextView) { parent = p }
        func textViewDidChange(_ tv: UITextView) { parent.onChange(tv.text) }
    }
}
