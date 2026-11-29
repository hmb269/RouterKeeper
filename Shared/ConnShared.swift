import Foundation
import CryptoKit
import UIKit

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
        SharedConn.publish(self)
    }
}


/// 把连接设置共享给小组件。
/// 重签名后 App Group 不一定能用，所以再写一份到「命名剪贴板」（同一签名下的 App 和小组件共用），
/// 剪贴板里的内容加密过，别的 App 读到也看不懂。小组件哪个能读到用哪个。
enum SharedConn {
    static let groupID = "group.com.hmb269.routerkeeper"
    private static let key = "sharedConn"
    private static let boardName = UIPasteboard.Name("com.hmb269.routerkeeper.conn")
    private static let type = "com.hmb269.routerkeeper.conn"
    private static let secret = SymmetricKey(data: SHA256.hash(data: Data("路由管家·小组件·共享连接设置·v1".utf8)))

    private static var groupDefaults: UserDefaults? {
        guard FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID) != nil else { return nil }
        return UserDefaults(suiteName: groupID)
    }

    static func publish(_ s: ConnSettings) {
        guard let plain = try? JSONEncoder().encode(s) else { return }
        groupDefaults?.set(plain, forKey: key)
        if let sealed = try? AES.GCM.seal(plain, using: secret).combined {
            UIPasteboard(name: boardName, create: true)?.setData(sealed, forPasteboardType: type)
        }
    }

    /// 上次 load() 是从哪读到的（给小组件诊断用）
    static var lastSource = "无"

    static func load() -> ConnSettings? {
        if let d = groupDefaults?.data(forKey: key), let s = try? JSONDecoder().decode(ConnSettings.self, from: d) {
            lastSource = "App Group"
            return s
        }
        if let sealed = UIPasteboard(name: boardName, create: false)?.data(forPasteboardType: type),
           let box = try? AES.GCM.SealedBox(combined: sealed),
           let plain = try? AES.GCM.open(box, using: secret),
           let s = try? JSONDecoder().decode(ConnSettings.self, from: plain) {
            lastSource = "共享剪贴板"
            return s
        }
        lastSource = "无"
        return nil
    }
}

/// 小组件每次刷新的结果，App 里能看到（排查小组件不显示用）
enum WidgetDiag {
    private static let boardName = UIPasteboard.Name("com.hmb269.routerkeeper.widgetdiag")
    private static let key = "widgetDiag"

    static func save(ok: Bool, msg: String) {
        let f = DateFormatter()
        f.dateFormat = "MM-dd HH:mm:ss"
        let line = "\(f.string(from: Date())) \(ok ? "✅" : "❌") \(msg)"
        UIPasteboard(name: boardName, create: true)?.string = line
        if FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedConn.groupID) != nil {
            UserDefaults(suiteName: SharedConn.groupID)?.set(line, forKey: key)
        }
    }

    static func load() -> String? {
        if FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: SharedConn.groupID) != nil,
           let s = UserDefaults(suiteName: SharedConn.groupID)?.string(forKey: key) {
            return s
        }
        return UIPasteboard(name: boardName, create: false)?.string
    }
}
