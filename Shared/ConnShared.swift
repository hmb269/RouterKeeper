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


/// App 和小组件之间传数据。重签名后哪条通道能用说不准，所以三条一起写，读的时候哪条通到用哪条：
/// App Group → 共享钥匙串 → 命名剪贴板（加密，同一签名下的 App 和小组件共用）
enum SharedStore {
    static let groupID = "group.com.hmb269.routerkeeper"
    static let secret = SymmetricKey(data: SHA256.hash(data: Data("路由管家·小组件·共享连接设置·v1".utf8)))

    private static var groupDefaults: UserDefaults? {
        guard FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID) != nil else { return nil }
        return UserDefaults(suiteName: groupID)
    }

    private static func board(_ key: String) -> UIPasteboard.Name { UIPasteboard.Name("com.hmb269.routerkeeper.\(key)") }
    private static func type(_ key: String) -> String { "com.hmb269.routerkeeper.\(key)" }

    static func put(_ plain: Data, key: String) {
        groupDefaults?.set(plain, forKey: key)
        SharedKeychain.save(plain, key: key)
        if let sealed = try? AES.GCM.seal(plain, using: secret).combined {
            UIPasteboard(name: board(key), create: true)?.setData(sealed, forPasteboardType: type(key))
        }
    }

    /// 返回 (数据, 从哪条通道读到的)
    static func get(_ key: String) -> (Data, String)? {
        if let d = groupDefaults?.data(forKey: key) { return (d, "App Group") }
        if let d = SharedKeychain.load(key: key) { return (d, "钥匙串") }
        if let sealed = UIPasteboard(name: board(key), create: false)?.data(forPasteboardType: type(key)),
           let box = try? AES.GCM.SealedBox(combined: sealed),
           let plain = try? AES.GCM.open(box, using: secret) {
            return (plain, "共享剪贴板")
        }
        return nil
    }

    /// 三条通道各自通不通（小组件上显示，排查用）
    static var channels: String {
        "App Group \(groupDefaults != nil ? "✓" : "✗") · 钥匙串 \(SharedKeychain.group != nil ? "✓" : "✗")"
    }
}

enum SharedKeychain {
    /// 形如 TEAMID.com.hmb269.routerkeeper.shared，签名不允许时为 nil
    static let group: String? = {
        guard let prefix = teamPrefix() else { return nil }
        let g = prefix + ".com.hmb269.routerkeeper.shared"
        var probe: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.hmb269.routerkeeper.probe",
            kSecAttrAccount as String: "probe",
            kSecAttrAccessGroup as String: g,
        ]
        SecItemDelete(probe as CFDictionary)
        probe[kSecValueData as String] = Data([1])
        probe[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let st = SecItemAdd(probe as CFDictionary, nil)
        return (st == errSecSuccess || st == errSecDuplicateItem) ? g : nil
    }()

    static func load(key: String) -> Data? {
        guard let g = group else { return nil }
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.hmb269.routerkeeper.shared",
            kSecAttrAccount as String: key,
            kSecAttrAccessGroup as String: g,
            kSecReturnData as String: true,
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    static func save(_ data: Data, key: String) {
        guard let g = group else { return }
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.hmb269.routerkeeper.shared",
            kSecAttrAccount as String: key,
            kSecAttrAccessGroup as String: g,
        ]
        SecItemDelete(base as CFDictionary)
        var add = base
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }

    private static func teamPrefix() -> String? {
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.hmb269.routerkeeper.prefix",
            kSecAttrAccount as String: "prefix",
        ]
        var q = base
        q[kSecReturnAttributes as String] = true
        var result: CFTypeRef?
        var st = SecItemCopyMatching(q as CFDictionary, &result)
        if st == errSecItemNotFound {
            var add = base
            add[kSecValueData as String] = Data()
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
            add[kSecReturnAttributes as String] = true
            st = SecItemAdd(add as CFDictionary, &result)
        }
        guard st == errSecSuccess,
              let attrs = result as? [String: Any],
              let ag = attrs[kSecAttrAccessGroup as String] as? String,
              let prefix = ag.split(separator: ".").first else { return nil }
        return String(prefix)
    }
}

/// 连接设置共享给小组件
enum SharedConn {
    static var lastSource = "无"

    static func publish(_ s: ConnSettings) {
        publish(s, prefs: WidgetPrefs.load())
    }

    static func publish(_ s: ConnSettings, prefs: WidgetPrefs) {
        if let d = try? JSONEncoder().encode(s) { SharedStore.put(d, key: "conn") }
        Task { try? await AlbumShare.write(conn: s, prefs: prefs, ask: false) }
    }

    static func load() -> ConnSettings? {
        if let (d, src) = SharedStore.get("conn"), let s = try? JSONDecoder().decode(ConnSettings.self, from: d) {
            lastSource = src
            return s
        }
        if let (s, _) = AlbumShare.read() {
            lastSource = "相簿"
            return s
        }
        lastSource = "无"
        return nil
    }
}

/// 小组件刷新间隔（分钟），在 App 的电饭锅设置里改
struct WidgetPrefs: Codable, Equatable {
    var busyMin = 5
    var idleMin = 30
    var accent = "auto"     // WidgetAccent.id
    var style = "system"    // WidgetBG.id
    var art = "pearl"       // CookerArtStyle.id，"none" = 不画电饭锅
    /// 到点还没煮就在小组件上提醒：饭点名字 → "HH:mm"（没有 = 不提醒）
    var remind: [String: String] = WidgetPrefs.defaultRemind
    static let defaultRemind = ["午饭": "11:00", "晚饭": "17:30"]
    static let options = [5, 10, 15, 30, 60]

    init() {}

    // 老版本存的没有颜色字段，缺的用默认值
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        busyMin = try c.decodeIfPresent(Int.self, forKey: .busyMin) ?? 5
        idleMin = try c.decodeIfPresent(Int.self, forKey: .idleMin) ?? 30
        accent = try c.decodeIfPresent(String.self, forKey: .accent) ?? "auto"
        style = try c.decodeIfPresent(String.self, forKey: .style) ?? "system"
        art = try c.decodeIfPresent(String.self, forKey: .art) ?? "pearl"
        remind = try c.decodeIfPresent([String: String].self, forKey: .remind) ?? WidgetPrefs.defaultRemind
    }

    static func load() -> WidgetPrefs {
        if let (d, _) = SharedStore.get("widgetPrefs"), let p = try? JSONDecoder().decode(WidgetPrefs.self, from: d) { return p }
        if let d = UserDefaults.standard.data(forKey: "widgetPrefs"), let p = try? JSONDecoder().decode(WidgetPrefs.self, from: d) { return p }
        if let (_, p) = AlbumShare.read() { return p }
        return WidgetPrefs()
    }

    func save() {
        if let d = try? JSONEncoder().encode(self) {
            SharedStore.put(d, key: "widgetPrefs")
            UserDefaults.standard.set(d, forKey: "widgetPrefs")
        }
    }
}

/// 小组件每次刷新的结果，App 里能看到
enum WidgetDiag {
    static func save(ok: Bool, msg: String) {
        let f = DateFormatter()
        f.dateFormat = "MM-dd HH:mm:ss"
        SharedStore.put(Data("\(f.string(from: Date())) \(ok ? "✅" : "❌") \(msg)".utf8), key: "widgetDiag")
    }

    static func load() -> String? {
        SharedStore.get("widgetDiag").flatMap { String(data: $0.0, encoding: .utf8) }
    }
}
