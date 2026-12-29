import SwiftUI

/// 大金指示灯：超标报警灯开关、夜间自动关灯（几点到几点），可以各接一个虚拟开关进苹果家庭。
/// 需要阿波改过的大金固件（r3-abo1，网页上有 DAIKIN Alarm LED / Night LED Off）。
struct AirLed: Decodable {
    var fw: Bool?
    var online: Bool?
    var err: String?
    var alarm: Bool?
    var night: Bool?
    var start: Int?
    var end: Int?
    var alarmVid: Int?
    var alarmVname: String?
    var nightVid: Int?
    var nightVname: String?
    var clock: String?
}

struct AirLedView: View {
    @EnvironmentObject var api: RouterAPI
    @State private var led: AirLed?
    @State private var busy = false
    @State private var toast: String?
    @State private var loadErr: String?

    var body: some View {
        Form {
            if let led {
                if led.fw == false {
                    Section {
                        Label("大金还是旧固件，没有这些开关", systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                    } footer: {
                        Text("先在 Safari 打开大金的网页（地址就是空气传感器页里填的那个 IP），最下面「OTA Update」上传 daikin-abo-night-led.ota.bin，刷好后回来下拉刷新。")
                    }
                } else if led.online == false {
                    Section {
                        Label("连不上大金，看看它有没有通电", systemImage: "wifi.exclamationmark")
                            .foregroundStyle(.orange)
                    } footer: {
                        Text(led.err ?? "")
                    }
                } else {
                    content(led)
                }
            } else if let loadErr {
                Section { Text(loadErr).foregroundStyle(.red) }
            } else {
                Section { HStack { Spacer(); ProgressView(); Spacer() } }
            }
        }
        .navigationTitle("大金指示灯")
        .navigationBarTitleDisplayMode(.inline)
        .toast($toast)
        .refreshable { await call([:]) }
        .task { await call([:]) }
        .disabled(busy)
    }

    @ViewBuilder private func content(_ l: AirLed) -> some View {
        Section {
            Toggle(isOn: Binding(get: { l.alarm ?? true }, set: { v in Task { await call(["alarm": v], ok: v ? "超标会闪灯" : "超标不闪灯了") } })) {
                Label("超标报警灯", systemImage: "light.beacon.max")
            }
        } footer: {
            Text("CO₂、PM2.5、TVOC 超过大金网页里设的报警线时，对应的灯会闪。关掉后超标也不闪（读数、推送、小组件照常）。")
        }

        Section {
            Toggle(isOn: Binding(get: { l.night ?? true }, set: { v in Task { await call(["night": v], ok: v ? "夜间关灯已打开" : "夜间关灯已关闭") } })) {
                Label("夜间自动关灯", systemImage: "moon.stars.fill")
            }
            if l.night ?? true {
                hourPicker("从", value: l.start ?? 22, key: "start")
                hourPicker("到", value: l.end ?? 7, key: "end")
            }
            if let c = l.clock, !c.isEmpty {
                HStack {
                    Text("大金现在")
                    Spacer()
                    Text(c).font(.callout).foregroundStyle(c.contains("没对上") ? .orange : .secondary)
                }
            } else {
                Text("大金固件太旧，看不到它自己的时间。刷新版固件后这里会显示。").font(.caption).foregroundStyle(.orange)
            }
        } footer: {
            Text("这段时间里大金所有灯都不亮（包括断网时的闪烁），到点自动恢复。时间靠大金自己联网对时，跟路由器无关。")
        }

        Section {
            hkRow(l, key: "alarm", title: "超标报警灯", vid: l.alarmVid ?? 0, vname: l.alarmVname ?? "")
            hkRow(l, key: "night", title: "夜间自动关灯", vid: l.nightVid ?? 0, vname: l.nightVname ?? "")
        } header: {
            Text("苹果家庭")
        } footer: {
            Text("接入后，家庭 App 里会多一个开关（由 ESP32「阿波在家」提供），拨它就是拨大金上的这个开关；在这里或大金网页上改了，家庭里也会跟着变。可以用 Siri 说「关掉大金报警灯」，也能放进家庭自动化。")
        }
    }

    private func hourPicker(_ title: String, value: Int, key: String) -> some View {
        Picker(title, selection: Binding(get: { value }, set: { v in Task { await call([key: v], ok: "已改成 \(v) 点") } })) {
            ForEach(0..<24, id: \.self) { h in Text(String(format: "%02d:00", h)).tag(h) }
        }
    }

    @ViewBuilder private func hkRow(_ l: AirLed, key: String, title: String, vid: Int, vname: String) -> some View {
        if vid > 0 {
            HStack {
                Label(title, systemImage: "homekit")
                Spacer()
                Text("已接入：\(vname.isEmpty ? "#\(vid)" : vname)").font(.callout).foregroundStyle(.green)
            }
            Button(role: .destructive) {
                Task { await call(["homekit": ["key": key, "on": false]], ok: "已退出苹果家庭") }
            } label: {
                Text("把「\(title)」从苹果家庭里删掉")
            }
        } else {
            Button {
                Task { await call(["homekit": ["key": key, "on": true]], ok: "已接入，打开家庭 App 看看") }
            } label: {
                Label("把「\(title)」接入苹果家庭", systemImage: "plus.circle.fill")
            }
        }
    }

    private func call(_ data: [String: Any], ok: String? = nil) async {
        busy = true
        defer { busy = false }
        do {
            led = try await api.get("air.led", data, as: AirLed.self, timeout: 25)
            loadErr = nil
            if let ok, led?.fw != false, led?.online != false { toast = ok }
        } catch {
            let m = error.localizedDescription
            if led == nil {
                loadErr = m.contains("不认识") || m.contains("未知") ? "路由器端要更新：设置 → 路由器端更新" : m
            } else {
                toast = m
            }
        }
    }
}
