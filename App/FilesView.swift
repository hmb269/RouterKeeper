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
        CardSection(footer: "只读，只能在家里 Wi-Fi 下看。可以把文件分享出去（比如发给 Claude 看）。") {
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

struct FileView: View {
    @EnvironmentObject var api: RouterAPI
    let path: String
    @State private var file: FsFile?
    @State private var error: String?
    @State private var shareURL: URL?
    @State private var ref = TextViewRef()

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
                        HStack {
                            Text(info(file))
                                .font(.caption2).foregroundStyle(.secondary)
                            Spacer()
                        }
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        CodeTextView(text: file.text, ref: ref)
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
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if let file, !file.binary {
                    Button {
                        ref.view?.findInteraction?.presentFindNavigator(showingReplace: false)
                    } label: {
                        Image(systemName: "magnifyingglass")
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

/// 大文件用 UITextView 显示（SwiftUI 的 Text 显示几千行会卡），自带系统的「查找」
struct CodeTextView: UIViewRepresentable {
    let text: String
    let ref: TextViewRef

    func makeUIView(context: Context) -> UITextView {
        let v = UITextView()
        v.isEditable = false
        v.isSelectable = true
        v.backgroundColor = .clear
        v.textColor = UIColor(white: 0.92, alpha: 1)
        v.font = .monospacedSystemFont(ofSize: 12, weight: .regular)
        v.textContainerInset = UIEdgeInsets(top: 8, left: 10, bottom: 40, right: 10)
        v.isFindInteractionEnabled = true
        v.dataDetectorTypes = []
        v.alwaysBounceVertical = true
        v.textContainer.lineBreakMode = .byCharWrapping
        v.text = text
        ref.view = v
        return v
    }

    func updateUIView(_ v: UITextView, context: Context) {
        if v.text != text { v.text = text }
        ref.view = v
    }
}
