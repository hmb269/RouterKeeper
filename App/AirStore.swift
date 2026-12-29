import HomeKit
import SwiftUI

/// 从苹果家庭读空气数据（带二氧化碳传感器的那个配件，比如「大金空气」）。
/// 跟摄像头互不等待：读到了再显示，读不到就不显示。
final class AirStore: NSObject, ObservableObject, HMAccessoryDelegate {
    enum Kind: Int, CaseIterable { case co2, pm25, temp, hum }

    struct Reading: Identifiable, Equatable {
        let kind: Kind
        let text: String
        let high: Bool
        var id: Int { kind.rawValue }
    }

    @Published private(set) var readings: [Reading] = []
    /// 家里有空气传感器就先把那一行留出来，读数到了画面不会往下跳
    @Published private(set) var present = UserDefaults.standard.bool(forKey: "hasAir")
    @Published private(set) var detail = "苹果家庭里没有空气传感器"

    private var accessory: HMAccessory?
    private var chars: [Kind: HMCharacteristic] = [:]
    private var actives: [HMCharacteristic] = []
    private var values: [Kind: Double] = [:]
    private var dead: Set<UUID> = []
    private var timer: Timer?
    private var active = true

    var summary: String { readings.map { $0.kind.name + " " + $0.text }.joined(separator: " · ") }

    func attach(_ homes: [HMHome]) {
        let found = homes.flatMap(\.accessories).first { a in
            a.services.contains { $0.serviceType == HMServiceTypeCarbonDioxideSensor }
        }
        if present != (found != nil) {
            present = found != nil
            UserDefaults.standard.set(present, forKey: "hasAir")
        }
        guard found !== accessory || chars.isEmpty else { return }
        accessory?.delegate = nil
        accessory = found
        chars = [:]; actives = []; values = [:]; dead = []
        found?.delegate = self
        let map: [String: Kind] = [
            HMCharacteristicTypeCarbonDioxideLevel: .co2, HMCharacteristicTypePM2_5Density: .pm25,
            HMCharacteristicTypeCurrentTemperature: .temp, HMCharacteristicTypeCurrentRelativeHumidity: .hum
        ]
        for s in found?.services ?? [] {
            for c in s.characteristics {
                if let k = map[c.characteristicType] { chars[k] = c }
                if c.characteristicType == HMCharacteristicTypeStatusActive { actives.append(c) }
            }
        }
        detail = found == nil ? "苹果家庭里没有空气传感器" : "正在读取"
        publish()
        if active { resume() }
    }

    func setActive(_ on: Bool) {
        active = on
        if on { resume() } else { pause() }
    }

    private func resume() {
        guard !chars.isEmpty else { return }
        timer?.invalidate()
        // 让摄像头先发请求
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.read() }
        timer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] _ in self?.read() }
        for c in Array(chars.values) + actives where !c.isNotificationEnabled { c.enableNotification(true) { _ in } }
    }

    private func pause() {
        timer?.invalidate()
        timer = nil
        for c in Array(chars.values) + actives where c.isNotificationEnabled { c.enableNotification(false) { _ in } }
    }

    private func read() {
        guard active else { return }
        for c in Array(chars.values) + actives {
            c.readValue { [weak self] error in
                DispatchQueue.main.async {
                    guard let self else { return }
                    if let e = error as NSError? {
                        if self.values.isEmpty { self.detail = "读不到（\(e.code)）" }
                    } else {
                        self.take(c)
                    }
                }
            }
        }
    }

    func accessory(_ accessory: HMAccessory, service: HMService, didUpdateValueFor characteristic: HMCharacteristic) {
        DispatchQueue.main.async { self.take(characteristic) }
    }

    private func take(_ c: HMCharacteristic) {
        guard let n = c.value as? NSNumber else { return }
        if c.characteristicType == HMCharacteristicTypeStatusActive {
            // 路由器超过 10 分钟没送来新读数，就别拿旧数字当真
            if n.boolValue { dead.remove(c.uniqueIdentifier) } else { dead.insert(c.uniqueIdentifier) }
        } else if let k = chars.first(where: { $0.value === c })?.key {
            values[k] = n.doubleValue
        }
        publish()
    }

    private func publish() {
        if !values.isEmpty { detail = dead.isEmpty ? "正常" : "读数过期，大金或路由器没在更新" }
        let new: [Reading] = dead.isEmpty ? Kind.allCases.compactMap { k in values[k].map { Self.make(k, $0) } } : []
        if new != readings { readings = new }
    }

    static func make(_ k: Kind, _ v: Double) -> Reading {
        switch k {
        case .co2: return Reading(kind: k, text: "\(Int(v.rounded()))", high: v >= 1000)
        case .pm25: return Reading(kind: k, text: "\(Int(v.rounded()))", high: v > 75)
        case .temp: return Reading(kind: k, text: String(format: "%.1f°", v), high: false)
        case .hum: return Reading(kind: k, text: "\(Int(v.rounded()))%", high: false)
        }
    }

    #if targetEnvironment(simulator)
    func demo() { present = true; readings = [Self.make(.co2, 1240), Self.make(.pm25, 12), Self.make(.temp, 23.5), Self.make(.hum, 58)] }
    #endif
}

/// 顶部一行细字：符号 + 数字，超标的变橙色
struct AirRow: View {
    @ObservedObject var air: AirStore

    var body: some View {
        HStack(spacing: 0) {
            ForEach(AirStore.Kind.allCases, id: \.self) { k in
                if k != .co2 { Spacer(minLength: 6) }
                item(k, air.readings.first { $0.kind == k })
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .dynamicTypeSize(...DynamicTypeSize.large)
    }

    private func item(_ k: AirStore.Kind, _ r: AirStore.Reading?) -> some View {
        HStack(spacing: 4) {
            Image(systemName: k.symbol)
                .font(.system(size: 14))
                .foregroundStyle(k.color)
            if let l = k.label {
                Text(l).font(.system(size: 12)).foregroundStyle(.white.opacity(0.65))
            }
            Text(r?.text ?? "--")
                .font(.system(size: 16, weight: .semibold).monospacedDigit())
                .foregroundStyle(r == nil ? Color.white.opacity(0.4) : r!.high ? Look.warn : .white)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(k.name)
        .accessibilityValue(r?.text ?? "没有读数")
    }
}

extension AirStore.Kind {
    var name: String { ["二氧化碳", "PM2.5", "温度", "湿度"][rawValue] }
    var label: String? { self == .co2 ? "CO₂" : self == .pm25 ? "PM2.5" : nil }
    var symbol: String { ["carbon.dioxide.cloud.fill", "aqi.medium", "thermometer.medium", "humidity.fill"][rawValue] }
    var color: Color {
        [Color(red: 0.36, green: 0.82, blue: 0.66), Color(red: 0.72, green: 0.68, blue: 0.96),
         Color(red: 0.96, green: 0.60, blue: 0.72), Color(red: 0.50, green: 0.74, blue: 0.96)][rawValue]
    }
}
