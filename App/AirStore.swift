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
    @Published private(set) var detail = "苹果家庭里没有空气传感器"

    private var accessory: HMAccessory?
    private var chars: [Kind: HMCharacteristic] = [:]
    private var actives: [HMCharacteristic] = []
    private var values: [Kind: Double] = [:]
    private var dead: Set<UUID> = []
    private var timer: Timer?
    private var active = true

    func attach(_ homes: [HMHome]) {
        let found = homes.flatMap(\.accessories).first { a in
            a.services.contains { $0.serviceType == HMServiceTypeCarbonDioxideSensor }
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
        case .co2: return Reading(kind: k, text: "CO₂ \(Int(v.rounded()))", high: v >= 1000)
        case .pm25: return Reading(kind: k, text: "PM2.5 \(Int(v.rounded()))", high: v > 75)
        case .temp: return Reading(kind: k, text: String(format: "%.1f°", v), high: false)
        case .hum: return Reading(kind: k, text: "\(Int(v.rounded()))%", high: false)
        }
    }

    #if targetEnvironment(simulator)
    func demo() { readings = [Self.make(.co2, 1240), Self.make(.pm25, 12), Self.make(.temp, 23.5), Self.make(.hum, 58)] }
    #endif
}

/// 标题旁边的一小块：两行两列，超标的变橙色
struct AirBadge: View {
    @ObservedObject var air: AirStore

    var body: some View {
        if !air.readings.isEmpty {
            HStack(spacing: 12) {
                column([.co2, .pm25])
                column([.temp, .hum])
            }
            .font(.system(size: 13, weight: .semibold).monospacedDigit())
            .accessibilityElement(children: .combine)
        }
    }

    private func column(_ kinds: [AirStore.Kind]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(air.readings.filter { kinds.contains($0.kind) }) { r in
                Text(r.text).foregroundStyle(r.high ? Look.warn : Color.white.opacity(0.8))
            }
        }
        .fixedSize()
    }
}
