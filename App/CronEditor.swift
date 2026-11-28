import SwiftUI

/// 星期选择（一 二 … 日），1=周一 … 7=周日
struct WeekdayChips: View {
    @Binding var days: [Int]

    var body: some View {
        HStack(spacing: 6) {
            ForEach(1...7, id: \.self) { d in
                chip(d)
            }
        }
    }

    private func chip(_ d: Int) -> some View {
        let on = days.contains(d)
        return Button {
            if on { days.removeAll { $0 == d } } else { days.append(d) }
            days.sort()
        } label: {
            Text(Weekday.names[d - 1])
                .font(.subheadline.weight(.medium))
                .frame(maxWidth: .infinity, minHeight: 34)
                .background(on ? Color.accentColor : Color.secondary.opacity(0.15),
                            in: RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(on ? Color.white : Color.primary)
        }
        .buttonStyle(.plain)
    }

    static func preset(_ days: [Int]) -> String {
        let s = Set(days)
        if s.count == 7 { return "all" }
        if s == [1, 2, 3, 4, 5] { return "work" }
        if s == [6, 7] { return "weekend" }
        return "custom"
    }

    static func days(for preset: String) -> [Int]? {
        switch preset {
        case "all": return [1, 2, 3, 4, 5, 6, 7]
        case "work": return [1, 2, 3, 4, 5]
        case "weekend": return [6, 7]
        default: return nil
        }
    }
}

/// "06:30" → 今天 06:30 的 Date
func dateFromHM(_ hm: String) -> Date {
    let parts = hm.split(separator: ":").compactMap { Int($0) }
    var c = Calendar.current.dateComponents([.year, .month, .day], from: Date())
    c.hour = parts.first ?? 6
    c.minute = parts.count > 1 ? parts[1] : 30
    return Calendar.current.date(from: c) ?? Date()
}

// MARK: - 修改 crontab 里的一行（只改时间 / 启用，命令不动）

struct CronEditor: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss

    let item: CronItem
    let onSaved: ([CronItem]) -> Void

    @State private var enabled = true
    @State private var mode = "daily"
    @State private var time = Date()
    @State private var days: [Int] = [1, 2, 3, 4, 5, 6, 7]
    @State private var every = 2
    @State private var minute = 0
    @State private var expr = ""
    @State private var saving = false
    @State private var error: String?
    @State private var loaded = false

    var body: some View {
        NavigationStack {
            Form {
            Group {
                Section {
                    Text(item.what).font(.headline)
                    Text(item.command ?? item.raw)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                } header: {
                    Text("执行的命令")
                } footer: {
                    Text("命令不能在 App 里改，只能改什么时候执行。")
                }

                Section {
                    Toggle("启用", isOn: $enabled)
                } footer: {
                    Text("停用后这一行会被注释掉，随时可以再打开。")
                }

                if enabled {
                    Section("什么时候") {
                        Picker("方式", selection: $mode) {
                            Text("固定时间").tag("daily")
                            Text("每隔几小时").tag("interval")
                            Text("高级").tag("custom")
                        }
                        .pickerStyle(.segmented)

                        if mode == "daily" {
                            DatePicker("时间", selection: $time, displayedComponents: .hourAndMinute)
                                .environment(\.locale, Locale(identifier: "zh_CN"))
                            Picker("重复", selection: Binding(get: { WeekdayChips.preset(days) },
                                                             set: { if let d = WeekdayChips.days(for: $0) { days = d } })) {
                                Text("每天").tag("all")
                                Text("工作日").tag("work")
                                Text("周末").tag("weekend")
                                Text("自定义").tag("custom")
                            }
                            .pickerStyle(.segmented)
                            WeekdayChips(days: $days)
                        } else if mode == "interval" {
                            Stepper("每 \(every) 小时", value: $every, in: 1...12)
                            Stepper("在第 \(minute) 分执行", value: $minute, in: 0...59)
                        } else {
                            TextField("分 时 日 月 星期", text: $expr)
                                .font(.system(.body, design: .monospaced))
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                            Text("标准 cron 写法，5 段用空格隔开。例：30 6 * * 1-5 = 工作日 6:30；0 */3 * * * = 每 3 小时整点。")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }

                if item.what.contains("cfst") || item.what.contains("emby") {
                    Section {
                        Text("这个脚本定时运行时会先随机等待几分钟（cfst 最多 2 分钟，Emby 最多 5 分钟）再开始，所以实际时间会比设定的晚一点。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .listRowBackground(GlassRow())
        }
        .glassList()
            .navigationTitle("修改定时")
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
                            .disabled(enabled && mode == "daily" && days.isEmpty)
                    }
                }
            }
            .onAppear(perform: setup)
        }
    }

    private func setup() {
        guard !loaded else { return }
        loaded = true
        enabled = item.isEnabled
        mode = item.mode ?? "custom"
        expr = item.expr ?? ""
        if let t = item.time { time = dateFromHM(t) }
        if let d = item.days, !d.isEmpty { days = d }
        if let e = item.every { every = e }
        if let m = item.minute { minute = m }
    }

    private func buildExpr() -> String {
        switch mode {
        case "daily":
            let c = Calendar.current.dateComponents([.hour, .minute], from: time)
            let dow: String
            if days.count == 7 {
                dow = "*"
            } else {
                dow = days.map { $0 == 7 ? "0" : String($0) }.joined(separator: ",")
            }
            return "\(c.minute ?? 0) \(c.hour ?? 0) * * \(dow)"
        case "interval":
            return every == 1 ? "\(minute) * * * *" : "\(minute) */\(every) * * *"
        default:
            return expr.trimmingCharacters(in: .whitespaces)
        }
    }

    private func save() async {
        saving = true
        defer { saving = false }
        let e = enabled ? buildExpr() : (item.expr ?? buildExpr())
        do {
            let list = try await api.get("cron.save",
                                         ["raw": item.raw, "expr": e, "enabled": enabled],
                                         as: CronResp.self).cron
            onSaved(list)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
