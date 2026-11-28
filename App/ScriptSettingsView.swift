import SwiftUI

/// 编辑一个脚本参数（在任务详情里用）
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
            Group {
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
            .listRowBackground(GlassRow())
        }
        .glassList()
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
