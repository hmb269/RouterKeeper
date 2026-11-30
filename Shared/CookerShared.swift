import Foundation

// MARK: - 电饭锅（只读）

struct CookerMeal: Codable, Hashable {
    var name: String
    var from: String
    var to: String
    var cooked: Bool
    var stage: String      // past / now / later
    var reserved: Bool? = nil   // 预约煮好的时间落在这一顿（App 端根据 doneAt 算）

    /// 这一顿要不要高亮：煮过、正到饭点、或者已经预约
    var lit: Bool { cooked || stage == "now" || reserved == true }
    var isReserved: Bool { reserved == true && !cooked }
}

struct CookerStatus: Codable {
    var name: String
    var online: Bool
    var error: String?
    var state: String
    var code: Int?
    var sinceSec: Int?
    var precook: String?
    var doneAt: Double?     // 预约煮好的时间（时间戳）
    var meals: [CookerMeal]
    var today: [String]

    /// 预约中时，把「预约煮好的时间」落在哪一顿标成已预约。
    /// 新版路由器自己会算好 reserved（认跨零点时段，比如早餐 20:00–09:00）；
    /// 旧路由器没给这个字段时，App 这边按同样的规则补算。
    func withReservation(now: Date = Date()) -> CookerStatus {
        if meals.contains(where: { $0.reserved != nil }) { return self }
        var s = self
        guard code == 5, let done = doneAt else { return s }
        let cal = Calendar.current
        let day0 = cal.startOfDay(for: now).timeIntervalSince1970
        let nm = cal.component(.hour, from: now) * 60 + cal.component(.minute, from: now)
        func mins(_ t: String) -> Int? {
            let p = t.split(separator: ":").compactMap { Int($0) }
            return p.count == 2 ? p[0] * 60 + p[1] : nil
        }
        for i in s.meals.indices {
            guard let a = mins(s.meals[i].from), let b = mins(s.meals[i].to), a != b else { continue }
            let wa: Double, wb: Double
            if a < b {
                wa = day0 + Double(a * 60); wb = day0 + Double(b * 60)
            } else if nm >= a {              // 跨零点：今晚开始、明天结束
                wa = day0 + Double(a * 60); wb = day0 + 86400 + Double(b * 60)
            } else {                         // 跨零点：昨晚开始、今天结束
                wa = day0 - 86400 + Double(a * 60); wb = day0 + Double(b * 60)
            }
            if wa <= done, done < wb, !s.meals[i].cooked {
                s.meals[i].reserved = true
                if s.meals[i].stage == "later", now.timeIntervalSince1970 >= wa { s.meals[i].stage = "now" }
                break
            }
        }
        return s
    }
}

// MARK: - 到点还没煮

extension CookerStatus {
    private static func mins(_ t: String) -> Int? {
        let p = t.split(separator: ":").compactMap { Int($0) }
        return p.count == 2 ? p[0] * 60 + p[1] : nil
    }

    /// 已经过了提醒时间、还在这一顿的时段里、没煮也没预约、电饭锅也没在煮 → 返回这一顿
    func overdueMeal(remind: [String: String], now: Date = Date()) -> CookerMeal? {
        guard online, ![2, 3, 5].contains(code ?? -1) else { return nil }
        let cal = Calendar.current
        let nm = cal.component(.hour, from: now) * 60 + cal.component(.minute, from: now)
        for m in meals where !m.cooked && !m.isReserved {
            guard let t = remind[m.name], let r = Self.mins(t),
                  let a = Self.mins(m.from), let b = Self.mins(m.to), a != b else { continue }
            let inWindow = a < b ? (nm >= a && nm < b) : (nm >= a || nm < b)   // 认跨零点
            guard inWindow else { continue }
            // 都从时段开始算起比先后，跨零点也对
            func rel(_ x: Int) -> Int { (x - a + 1440) % 1440 }
            if rel(nm) >= rel(r) { return m }
        }
        return nil
    }

    /// 下一个提醒时间（小组件到点刷新一次）
    func nextRemind(remind: [String: String], after now: Date = Date()) -> Date? {
        let cal = Calendar.current
        let day0 = cal.startOfDay(for: now)
        var best: Date?
        for m in meals where !m.cooked && !m.isReserved {
            guard let t = remind[m.name], let r = Self.mins(t) else { continue }
            for d in 0...1 {
                let at = day0.addingTimeInterval(Double(d * 86400 + r * 60 + 5))
                if at > now { best = min(best ?? at, at); break }
            }
        }
        return best
    }
}

/// 小组件用：不常驻连接，发一个请求、等回复、断开。
enum RouterOneShot {
    static let requestTopic = "home/app/req"

    static func get<T: Decodable>(_ action: String, _ data: [String: Any] = [:], as type: T.Type,
                                  settings s: ConnSettings, timeout: Double = 12) async throws -> T {
        let raw = try await call(action, data, settings: s, timeout: timeout)
        let dec = JSONDecoder()
        dec.keyDecodingStrategy = .convertFromSnakeCase
        return try dec.decode(T.self, from: raw)
    }

    static func call(_ action: String, _ data: [String: Any], settings s: ConnSettings, timeout: Double) async throws -> Data {
        let clientID = "rk-widget-" + UUID().uuidString.prefix(8).lowercased()
        let cbQueue = DispatchQueue(label: "routerkeeper.oneshot")
        let reply = "home/app/resp/\(clientID)"
        let reqID = String(UUID().uuidString.prefix(8)).lowercased()
        let c = MQTTClient(host: s.host.trimmingCharacters(in: .whitespaces),
                           port: UInt16(s.port.trimmingCharacters(in: .whitespaces)) ?? 8883,
                           clientID: clientID, username: s.username, password: s.password,
                           callbackQueue: cbQueue)
        let payload = try JSONSerialization.data(withJSONObject: [
            "id": reqID, "token": s.token, "action": action, "data": data, "reply": reply,
        ] as [String: Any])

        return try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, Error>) in
            let box = OnceBox(cont)
            c.onEvent = { ev in
                switch ev {
                case .connected:
                    c.subscribe(reply)
                    // 订阅生效稍等一下再发请求
                    cbQueue.asyncAfter(deadline: .now() + 0.4) { c.publish(requestTopic, payload) }
                case .disconnected(let m):
                    box.fail(m ?? "连接断开")
                case .message(let topic, let body):
                    guard topic == reply,
                          let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                          (obj["id"] as? String) == reqID else { return }
                    if (obj["ok"] as? Bool) == true {
                        let d = (try? JSONSerialization.data(withJSONObject: obj["data"] ?? [String: Any]())) ?? Data("{}".utf8)
                        box.succeed(d)
                    } else {
                        box.fail(obj["msg"] as? String ?? "路由器返回失败")
                    }
                    c.onEvent = nil
                    c.disconnect()
                }
            }
            c.connect()
            cbQueue.asyncAfter(deadline: .now() + timeout) {
                box.fail("路由器没有回应")
                c.onEvent = nil
                c.disconnect()
            }
        }
    }

    struct Failure: LocalizedError {
        let msg: String
        var errorDescription: String? { msg }
    }

    /// 回调可能来好几次（成功后又断开、又超时），只认第一次
    private final class OnceBox: @unchecked Sendable {
        private var cont: CheckedContinuation<Data, Error>?
        private let lock = NSLock()
        init(_ c: CheckedContinuation<Data, Error>) { cont = c }
        func succeed(_ d: Data) { take()?.resume(returning: d) }
        func fail(_ m: String) { take()?.resume(throwing: Failure(msg: m)) }
        private func take() -> CheckedContinuation<Data, Error>? {
            lock.lock(); defer { lock.unlock() }
            let c = cont; cont = nil; return c
        }
    }
}
