import SwiftUI

/// 大金读数接入苹果家庭：路由器把读数发给 ESP32「阿波在家」，家庭 App 里多一个「大金空气」。
/// 需要 ESP32 固件 1.8.0、路由器端 13.9。
struct AirHomeKit: Decodable {
    var on: Bool?
    var online: Bool?
    var fw: Bool?
    var ver: String?
    var age: Int?
    var err: String?
}

struct AirHomeKitSection: View {
    @EnvironmentObject var api: RouterAPI
    @State private var hk: AirHomeKit?
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        Section {
            if let hk {
                Toggle(isOn: Binding(get: { hk.on ?? false }, set: { v in Task { await call(["on": v]) } })) {
                    Label("大金读数接入苹果家庭", systemImage: "homekit")
                }
                .disabled(busy || hk.online == false || (hk.fw == false && hk.on != true))
                if hk.online == false {
                    Label(hk.err ?? "连不上 ESP32", systemImage: "wifi.exclamationmark").font(.callout).foregroundStyle(.orange)
                } else if hk.fw == false {
                    NavigationLink {
                        PresenceFirmwareView()
                    } label: {
                        Label("先把 ESP32 固件升级到 1.8.0（现在 \(hk.ver ?? "?")）", systemImage: "arrow.up.circle.fill")
                            .foregroundStyle(.orange)
                    }
                } else if hk.on == true, let e = hk.err, !e.isEmpty {
                    Label(e, systemImage: "exclamationmark.triangle.fill").font(.callout).foregroundStyle(.orange)
                } else if hk.on == true, let a = hk.age, a >= 0 {
                    Text("\(a) 秒前更新过").font(.caption).foregroundStyle(.secondary)
                }
            } else if problem == nil {
                HStack { Text("大金读数接入苹果家庭"); Spacer(); ProgressView() }
            }
            if let problem {
                Text(problem).font(.callout).foregroundStyle(.orange)
            }
        } header: {
            Text("苹果家庭")
        } footer: {
            Text("打开后，家庭 App 里会多一个「大金空气」：温度、湿度、二氧化碳、空气质量（PM2.5），「看家」也从这里读。由 ESP32「阿波在家」提供。二氧化碳超过 2000 时，家庭 App 会算作「检测到二氧化碳」。")
        }
        .task { await call([:]) }
    }

    private func call(_ data: [String: Any]) async {
        busy = true
        defer { busy = false }
        do {
            hk = try await api.get("air.homekit", data, as: AirHomeKit.self, timeout: 25)
            problem = nil
        } catch {
            let m = error.localizedDescription
            problem = m.contains("不认识") || m.contains("未知") ? "路由器端要更新：设置 → 路由器端更新" : m
        }
    }
}
