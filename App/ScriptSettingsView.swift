import SwiftUI

/// 脚本参数：只改路由器端 SCRIPT_SETTINGS 里列出的变量（比如 Emby 账号密码），不能改代码
struct ScriptSettingsView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var groups: [SettingGroup] = []
    @State private var editing: EditTarget?
    @State private var undoGroup: SettingGroup?
    @State private var toast: String?
    @State private var error: String?

    struct EditTarget: Identifiable {
        let group: SettingGroup
        let item: SettingItem
        var id: String { group.file + item.name }
    }

    var body: some View {
        List {
            if let error {
                Text(error).foregroundStyle(.red)
            }
            ForEach(groups) { g in
                Section {
                    if !g.exists {
                        Text("路由器上没有这个脚本").foregroundStyle(.secondary)
                    } else {
                        ForEach(g.items) { it in
                            Button {
                                editing = EditTarget(group: g, item: it)
                            } label: {
                                HStack {
                                    Text(it.label).foregroundStyle(.primary)
                                    Spacer()
                                    Text(display(it))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                    Image(systemName: "chevron.right")
                                        .font(.caption2)
                                        .foregroundStyle(.tertiary)
                                }
                            }
                            .disabled(!it.found)
                        }
                    }
                } header: {
                    Text(g.group)
                } footer: {
                    if g.backups > 0 {
                        Button("恢复上一版（还有 \(g.backups) 份备份）") { undoGroup = g }
                            .font(.caption)
                    }
                }
            }
            if !groups.isEmpty {
                Section {
                } footer: {
                    Text("改完下次运行脚本时生效。每次修改前会自动备份，改错了可以恢复。想加别的参数，在路由器 app_api.py 的 SCRIPT_SETTINGS 里加一条。")
                }
            }
        }
        .navigationTitle("脚本参数")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .sheet(item: $editing) { t in
            SettingEditSheet(group: t.group, item: t.item) { updated in
                replace(updated)
                toast = "已保存"
            }
            .environmentObject(api)
        }
        .confirmationDialog("把「\(undoGroup?.group ?? "")」恢复到上一次修改之前？",
                            isPresented: Binding(get: { undoGroup != nil },
                                                 set: { if !$0 { undoGroup = nil } }),
                            titleVisibility: .visible) {
            Button("恢复", role: .destructive) {
                if let g = undoGroup { Task { await undo(g) } }
            }
        }
        .toast($toast)
    }

    private func display(_ it: SettingItem) -> String {
        if !it.found { return "脚本里没找到" }
        if it.isSecret { return (it.isSet ?? false) ? it.value : "未设置" }
        return it.value.isEmpty ? "（空）" : it.value
    }

    private func replace(_ g: SettingGroup) {
        if let i = groups.firstIndex(where: { $0.file == g.file }) { groups[i] = g }
    }

    private func load() async {
        do {
            groups = try await api.get("settings.list", as: SettingsResp.self).groups
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func undo(_ g: SettingGroup) async {
        do {
            let r = try await api.get("settings.undo", ["file": g.file], as: SettingGroup.self)
            replace(r)
            toast = "已恢复"
        } catch {
            toast = error.localizedDescription
        }
    }
}

struct SettingEditSheet: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss

    let group: SettingGroup
    let item: SettingItem
    let onSaved: (SettingGroup) -> Void

    @State private var value = ""
    @State private var reveal = false
    @State private var saving = false
    @State private var error: String?
    @State private var loaded = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack {
                        if item.isSecret && !reveal {
                            SecureField("输入新的\(item.label)", text: $value)
                        } else {
                            TextField(item.isSecret ? "输入新的\(item.label)" : item.label, text: $value, axis: .vertical)
                                .keyboardType(keyboard)
                        }
                        if item.isSecret {
                            Button {
                                reveal.toggle()
                            } label: {
                                Image(systemName: reveal ? "eye.slash" : "eye")
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                } header: {
                    Text(item.label)
                } footer: {
                    VStack(alignment: .leading, spacing: 4) {
                        if let note = item.note, !note.isEmpty { Text(note) }
                        if item.isSecret { Text("出于安全，App 不显示原来的值，直接填新的。") }
                        Text("文件：\(group.file)　变量：\(item.name)")
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle(group.group)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("保存") { Task { await save() } }
                            .disabled(item.isSecret && value.isEmpty)
                    }
                }
            }
            .onAppear {
                if !loaded {
                    loaded = true
                    if !item.isSecret { value = item.value }
                }
            }
        }
    }

    private var keyboard: UIKeyboardType {
        switch item.type {
        case "int": return .numberPad
        case "float": return .decimalPad
        case "url": return .URL
        default: return .default
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let v = value.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let g = try await api.get("settings.save",
                                      ["file": group.file, "var": item.name, "value": v],
                                      as: SettingGroup.self)
            onSaved(g)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
