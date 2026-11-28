import Foundation
import SwiftUI

struct ConnSettings: Codable, Equatable {
    var host = ""
    var port = "8883"
    var username = ""
    var password = ""
    var token = ""
    var lanHost = "192.168.31.2"     // 路由器内网地址（改脚本走内网）

    init() {}

    // 老版本存的设置没有新字段，缺的用默认值，不能整个丢掉
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        host = try c.decodeIfPresent(String.self, forKey: .host) ?? ""
        port = try c.decodeIfPresent(String.self, forKey: .port) ?? "8883"
        username = try c.decodeIfPresent(String.self, forKey: .username) ?? ""
        password = try c.decodeIfPresent(String.self, forKey: .password) ?? ""
        token = try c.decodeIfPresent(String.self, forKey: .token) ?? ""
        lanHost = try c.decodeIfPresent(String.self, forKey: .lanHost) ?? "192.168.31.2"
    }

    static let key = "connSettings"

    static func load() -> ConnSettings {
        guard let d = UserDefaults.standard.data(forKey: key),
              let s = try? JSONDecoder().decode(ConnSettings.self, from: d) else { return ConnSettings() }
        return s
    }

    func save() {
        if let d = try? JSONEncoder().encode(self) {
            UserDefaults.standard.set(d, forKey: Self.key)
        }
    }
}

enum APIError: LocalizedError {
    case msg(String)
    var errorDescription: String? {
        switch self { case .msg(let m): return m }
    }
}

/// 通过 EMQX 跟路由器上的 app_api.py 对话：发到 home/app/req，路由器把结果回到 home/app/resp/<本机ID>。
@MainActor
final class RouterAPI: ObservableObject {
    enum Status: Equatable {
        case idle, connecting, connected
        case failed(String)
    }

    @Published var status: Status = .idle
    @Published var settings: ConnSettings
    /// 每次连上 +1，页面用它来触发刷新
    @Published var connectGeneration = 0

    let clientID: String
    private var client: MQTTClient?
    private var pending: [String: CheckedContinuation<Data, Error>] = [:]

    static let requestTopic = "home/app/req"
    var replyTopic: String { "home/app/resp/\(clientID)" }

    init() {
        settings = ConnSettings.load()
        if let id = UserDefaults.standard.string(forKey: "clientID") {
            clientID = id
        } else {
            let id = "rk-iphone-" + UUID().uuidString.prefix(8).lowercased()
            UserDefaults.standard.set(id, forKey: "clientID")
            clientID = id
        }
    }

    var isConfigured: Bool {
        !settings.host.trimmingCharacters(in: .whitespaces).isEmpty && !settings.token.isEmpty
    }

    var isConnected: Bool { status == .connected }

    // MARK: - 连接

    func connect() {
        guard isConfigured else {
            status = .failed("先在「设置」里填好服务器地址和令牌")
            return
        }
        if status == .connecting || status == .connected { return }
        startClient()
    }

    func reconnect() {
        teardown(nil)
        startClient()
    }

    func disconnect() {
        teardown(nil)
        status = .idle
    }

    private func startClient() {
        status = .connecting
        let s = settings
        let c = MQTTClient(host: s.host.trimmingCharacters(in: .whitespaces),
                           port: UInt16(s.port.trimmingCharacters(in: .whitespaces)) ?? 8883,
                           clientID: clientID,
                           username: s.username,
                           password: s.password)
        c.onEvent = { [weak self, weak c] event in
            // MQTTClient 保证回调在主线程
            MainActor.assumeIsolated {
                guard let c else { return }
                self?.handle(event, from: c)
            }
        }
        client = c
        c.connect()
    }

    private func teardown(_ reason: String?) {
        client?.onEvent = nil
        client?.disconnect()
        client = nil
        failAll(reason ?? "连接已断开")
    }

    private func handle(_ event: MQTTClient.Event, from c: MQTTClient) {
        guard c === client else { return }   // 旧连接的事件不管
        switch event {
        case .connected:
            c.subscribe(replyTopic)
            status = .connected
            connectGeneration += 1
        case .disconnected(let msg):
            client = nil
            failAll(msg ?? "连接已断开")
            status = msg.map { .failed($0) } ?? .idle
        case .message(let topic, let payload):
            guard topic == replyTopic else { return }
            handleReply(payload)
        }
    }

    private func failAll(_ msg: String) {
        let all = pending
        pending.removeAll()
        for (_, cont) in all { cont.resume(throwing: APIError.msg(msg)) }
    }

    private func handleReply(_ payload: Data) {
        guard let obj = try? JSONSerialization.jsonObject(with: payload) as? [String: Any],
              let id = obj["id"] as? String,
              let cont = pending.removeValue(forKey: id) else { return }
        if (obj["ok"] as? Bool) == true {
            let data = obj["data"] ?? [String: Any]()
            let d = (try? JSONSerialization.data(withJSONObject: data)) ?? Data("{}".utf8)
            cont.resume(returning: d)
        } else {
            cont.resume(throwing: APIError.msg(obj["msg"] as? String ?? "路由器返回失败"))
        }
    }

    // MARK: - 请求

    func call(_ action: String, _ data: [String: Any] = [:], timeout: Double = 15) async throws -> Data {
        if status != .connected {
            connect()
            // 等最多 8 秒连上
            for _ in 0..<40 where status == .connecting {
                try? await Task.sleep(nanoseconds: 200_000_000)
            }
        }
        guard status == .connected, let client else {
            if case .failed(let m) = status { throw APIError.msg(m) }
            throw APIError.msg("还没连上路由器")
        }
        let id = String(UUID().uuidString.prefix(8)).lowercased()
        let req: [String: Any] = [
            "id": id,
            "token": settings.token,
            "action": action,
            "data": data,
            "reply": replyTopic,
        ]
        let payload = try JSONSerialization.data(withJSONObject: req)
        return try await withCheckedThrowingContinuation { cont in
            pending[id] = cont
            client.publish(Self.requestTopic, payload)
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                guard let self, let c = self.pending.removeValue(forKey: id) else { return }
                c.resume(throwing: APIError.msg("路由器没有回应。确认路由器端已安装并重启了 task-trigger"))
            }
        }
    }

    func get<T: Decodable>(_ action: String, _ data: [String: Any] = [:], as type: T.Type = T.self, timeout: Double = 15) async throws -> T {
        let d = try await call(action, data, timeout: timeout)
        let dec = JSONDecoder()
        dec.keyDecodingStrategy = .convertFromSnakeCase
        do {
            return try dec.decode(T.self, from: d)
        } catch {
            throw APIError.msg("路由器返回的数据看不懂，可能需要更新路由器端 app_api.py")
        }
    }

    // MARK: - 内网通道（新建/修改/删除脚本只能走这里）

    static let lanPort = 8089

    func lan<T: Decodable>(_ action: String, _ data: [String: Any] = [:], as type: T.Type = T.self, timeout: Double = 8) async throws -> T {
        let host = settings.lanHost.trimmingCharacters(in: .whitespaces)
        guard !host.isEmpty, let url = URL(string: "http://\(host):\(Self.lanPort)/") else {
            throw APIError.msg("先在设置里填路由器内网地址")
        }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = ["id": UUID().uuidString, "token": settings.token, "action": action, "data": data]
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let respData: Data
        do {
            (respData, _) = try await URLSession.shared.data(for: req)
        } catch {
            throw APIError.msg("连不上路由器内网（\(host)）。改脚本要连家里 Wi-Fi；第一次用还要在弹窗里允许「本地网络」")
        }
        guard let obj = try JSONSerialization.jsonObject(with: respData) as? [String: Any] else {
            throw APIError.msg("路由器返回的数据看不懂")
        }
        guard (obj["ok"] as? Bool) == true else {
            throw APIError.msg(obj["msg"] as? String ?? "路由器返回失败")
        }
        let d = try JSONSerialization.data(withJSONObject: obj["data"] ?? [String: Any]())
        let dec = JSONDecoder()
        dec.keyDecodingStrategy = .convertFromSnakeCase
        do {
            return try dec.decode(T.self, from: d)
        } catch {
            throw APIError.msg("路由器返回的数据看不懂，可能需要更新路由器端 app_api.py")
        }
    }

    nonisolated static func object<T: Encodable>(_ value: T) -> Any {
        let enc = JSONEncoder()
        enc.keyEncodingStrategy = .convertToSnakeCase
        guard let d = try? enc.encode(value),
              let o = try? JSONSerialization.jsonObject(with: d) else { return [String: Any]() }
        return o
    }
}
