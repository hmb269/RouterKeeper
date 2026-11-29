import Foundation
import Network

/// 极简 MQTT 3.1.1 客户端（TLS），只实现本 App 用到的：连接、订阅、发布、收消息、心跳。
/// 不依赖第三方库。所有网络操作都在内部串行队列里，事件通过 onEvent 回调抛出（在主线程）。
final class MQTTClient: @unchecked Sendable {
    enum Event {
        case connected
        case disconnected(String?)
        case message(topic: String, payload: Data)
    }

    var onEvent: ((Event) -> Void)?

    private let host: String
    private let port: UInt16
    private let clientID: String
    private let username: String
    private let password: String
    private let useTLS: Bool

    private let queue = DispatchQueue(label: "routerkeeper.mqtt")
    private var conn: NWConnection?
    private var buffer: [UInt8] = []
    private var packetID: UInt16 = 0
    private var pingTimer: DispatchSourceTimer?
    private var connected = false
    private var closed = false

    /// 回调在哪个队列上发（App 里用主线程；小组件里不依赖主线程，用自己的队列）
    private let callbackQueue: DispatchQueue

    init(host: String, port: UInt16, clientID: String, username: String, password: String, useTLS: Bool = true,
         callbackQueue: DispatchQueue = .main) {
        self.callbackQueue = callbackQueue
        self.host = host
        self.port = port
        self.clientID = clientID
        self.username = username
        self.password = password
        self.useTLS = useTLS
    }

    // MARK: - 对外

    func connect() {
        queue.async { [self] in
            guard let p = NWEndpoint.Port(rawValue: port) else {
                fail("端口不对")
                return
            }
            let tcp = NWProtocolTCP.Options()
            tcp.connectionTimeout = 10
            tcp.enableKeepalive = true
            let params = useTLS ? NWParameters(tls: NWProtocolTLS.Options(), tcp: tcp) : NWParameters(tls: nil, tcp: tcp)
            let c = NWConnection(host: NWEndpoint.Host(host), port: p, using: params)
            conn = c
            c.stateUpdateHandler = { [weak self] state in self?.handleState(state) }
            c.start(queue: queue)
        }
    }

    func disconnect() {
        queue.async { [self] in
            guard !closed else { return }
            if connected { write(Data([0xE0, 0x00])) }
            close(nil)
        }
    }

    func subscribe(_ topic: String) {
        queue.async { [self] in
            var body = Data()
            let id = nextID()
            body.append(UInt8(id >> 8))
            body.append(UInt8(id & 0xFF))
            body.append(utf8(topic))
            body.append(1) // QoS 1
            write(packet(0x82, body))
        }
    }

    func publish(_ topic: String, _ payload: Data) {
        queue.async { [self] in
            guard connected else { return }
            var body = utf8(topic)
            let id = nextID()
            body.append(UInt8(id >> 8))
            body.append(UInt8(id & 0xFF))
            body.append(payload)
            write(packet(0x32, body)) // PUBLISH, QoS 1
        }
    }

    // MARK: - 连接状态

    private func handleState(_ state: NWConnection.State) {
        switch state {
        case .ready:
            sendConnect()
            receive()
        case .failed(let e):
            fail("网络错误：\(e.localizedDescription)")
        case .waiting(let e):
            fail("连不上服务器：\(e.localizedDescription)")
        default:
            break
        }
    }

    private func fail(_ msg: String) {
        guard !closed else { return }
        close(msg)
    }

    private func close(_ msg: String?) {
        closed = true
        connected = false
        pingTimer?.cancel()
        pingTimer = nil
        conn?.stateUpdateHandler = nil
        conn?.cancel()
        conn = nil
        emit(.disconnected(msg))
    }

    private func emit(_ e: Event) {
        let cb = onEvent
        callbackQueue.async { cb?(e) }
    }

    // MARK: - 编码

    private func nextID() -> UInt16 {
        packetID = packetID == UInt16.max ? 1 : packetID + 1
        return packetID
    }

    private func utf8(_ s: String) -> Data {
        let u = Data(s.utf8)
        var d = Data([UInt8(u.count >> 8), UInt8(u.count & 0xFF)])
        d.append(u)
        return d
    }

    private func packet(_ header: UInt8, _ body: Data) -> Data {
        var d = Data([header])
        var n = body.count
        repeat {
            var b = UInt8(n % 128)
            n /= 128
            if n > 0 { b |= 0x80 }
            d.append(b)
        } while n > 0
        d.append(body)
        return d
    }

    private func sendConnect() {
        var body = utf8("MQTT")
        body.append(4) // 3.1.1
        var flags: UInt8 = 0x02 // clean session
        if !username.isEmpty { flags |= 0x80 }
        if !password.isEmpty { flags |= 0x40 }
        body.append(flags)
        body.append(0)
        body.append(60) // keepalive 60s
        body.append(utf8(clientID))
        if !username.isEmpty { body.append(utf8(username)) }
        if !password.isEmpty { body.append(utf8(password)) }
        write(packet(0x10, body))
    }

    private func write(_ data: Data) {
        conn?.send(content: data, completion: .contentProcessed { [weak self] err in
            if let err { self?.fail("发送失败：\(err.localizedDescription)") }
        })
    }

    private func startPing() {
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 45, repeating: 45)
        t.setEventHandler { [weak self] in self?.write(Data([0xC0, 0x00])) }
        t.resume()
        pingTimer = t
    }

    // MARK: - 接收

    private func receive() {
        conn?.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
            guard let self, !self.closed else { return }
            if let data, !data.isEmpty {
                self.buffer.append(contentsOf: data)
                self.parse()
            }
            if let error {
                self.fail("连接断开：\(error.localizedDescription)")
                return
            }
            if isComplete {
                self.fail("服务器断开了连接")
                return
            }
            self.receive()
        }
    }

    private func parse() {
        while buffer.count >= 2 {
            var multiplier = 1
            var length = 0
            var i = 1
            var complete = false
            while i < buffer.count && i <= 4 {
                let b = Int(buffer[i])
                length += (b & 0x7F) * multiplier
                multiplier *= 128
                i += 1
                if b & 0x80 == 0 { complete = true; break }
            }
            if !complete {
                if i > 4 { fail("收到格式错误的数据") }
                return
            }
            let total = i + length
            guard buffer.count >= total else { return }
            let header = buffer[0]
            let body = Array(buffer[i..<total])
            buffer.removeFirst(total)
            handle(header, body)
        }
    }

    private func handle(_ header: UInt8, _ body: [UInt8]) {
        switch header >> 4 {
        case 2: // CONNACK
            let rc = body.count >= 2 ? body[1] : 255
            if rc == 0 {
                connected = true
                startPing()
                emit(.connected)
            } else {
                fail(Self.connackText(rc))
            }
        case 3: // PUBLISH
            let qos = (header >> 1) & 0x03
            guard body.count >= 2 else { return }
            let topicLen = Int(body[0]) << 8 | Int(body[1])
            var p = 2 + topicLen
            guard body.count >= p else { return }
            let topic = String(decoding: body[2..<p], as: UTF8.self)
            if qos > 0 {
                guard body.count >= p + 2 else { return }
                write(Data([0x40, 0x02, body[p], body[p + 1]])) // PUBACK
                p += 2
            }
            emit(.message(topic: topic, payload: Data(body[p...])))
        default:
            break // SUBACK / PUBACK / PINGRESP
        }
    }

    private static func connackText(_ rc: UInt8) -> String {
        switch rc {
        case 1: return "服务器不支持这个协议版本"
        case 2: return "客户端 ID 被拒绝"
        case 3: return "MQTT 服务暂时不可用"
        case 4: return "用户名或密码不对"
        case 5: return "没有权限（检查 EMQX 的认证设置）"
        default: return "连接被拒绝（代码 \(rc)）"
        }
    }
}
