import CryptoKit
import Foundation
import Photos

/// 重签名后 App Group、钥匙串、剪贴板都可能不通，最后一条路：把加密后的设置写进一个相簿的名字里。
/// App 和小组件都能读相簿（同一个相册权限），这是「阿波」App 验证过的办法。
/// 相簿名是加密过的一串乱码，别人看到也读不出密码。相簿里没有照片，别删它。
enum AlbumShare {
    static let prefix = "路由管家小组件·"

    /// 字段名缩短，相簿名短一点
    private struct Payload: Codable {
        var h: String, p: String, u: String, w: String, t: String
        var b: Int, i: Int
        var c: String?, s: String?      // 颜色、背景（新版才有）
        var a: String?                  // 电饭锅图案
        var r: [String: String]?        // 到点没煮提醒
    }

    static var authorized: Bool {
        let st = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        return st == .authorized || st == .limited
    }

    private static func album() -> PHAssetCollection? {
        guard authorized else { return nil }
        let opts = PHFetchOptions()
        opts.predicate = NSPredicate(format: "title BEGINSWITH %@", prefix)
        return PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: opts).firstObject
    }

    static var exists: Bool { album() != nil }

    private static func title(conn s: ConnSettings, prefs: WidgetPrefs) -> String? {
        let pl = Payload(h: s.host, p: s.port, u: s.username, w: s.password, t: s.token, b: prefs.busyMin, i: prefs.idleMin,
                         c: prefs.accent, s: prefs.style, a: prefs.art, r: prefs.remind)
        guard let plain = try? JSONEncoder().encode(pl),
              let sealed = try? AES.GCM.seal(plain, using: SharedStore.secret).combined else { return nil }
        return prefix + sealed.base64EncodedString()
    }

    static func read() -> (ConnSettings, WidgetPrefs)? {
        guard let t = album()?.localizedTitle, t.hasPrefix(prefix),
              let sealed = Data(base64Encoded: String(t.dropFirst(prefix.count))),
              let box = try? AES.GCM.SealedBox(combined: sealed),
              let plain = try? AES.GCM.open(box, using: SharedStore.secret),
              let pl = try? JSONDecoder().decode(Payload.self, from: plain) else { return nil }
        var s = ConnSettings()
        s.host = pl.h; s.port = pl.p; s.username = pl.u; s.password = pl.w; s.token = pl.t
        var p = WidgetPrefs()
        p.busyMin = pl.b; p.idleMin = pl.i
        p.accent = pl.c ?? "auto"; p.style = pl.s ?? "system"; p.art = pl.a ?? "pearl"
        p.remind = pl.r ?? WidgetPrefs.defaultRemind
        return (s, p)
    }

    /// App 里调用。ask = true 时没权限会弹窗要相册权限
    static func write(conn: ConnSettings, prefs: WidgetPrefs, ask: Bool) async throws {
        if !authorized {
            guard ask else { return }
            let st = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
            guard st == .authorized || st == .limited else {
                throw NSError(domain: "路由管家", code: 1, userInfo: [NSLocalizedDescriptionKey: "没有相册权限，小组件读不到设置"])
            }
        }
        // 内容没变就不动（加密每次结果都不一样，不比内容会每次都改名）
        if let (c, p) = read(), c.host == conn.host, c.port == conn.port, c.username == conn.username,
           c.password == conn.password, c.token == conn.token, p == prefs { return }
        guard let t = title(conn: conn, prefs: prefs) else { return }
        if let col = album() {
            if col.localizedTitle != t {
                try await PHPhotoLibrary.shared().performChanges { PHAssetCollectionChangeRequest(for: col)?.title = t }
            }
        } else {
            try await PHPhotoLibrary.shared().performChanges {
                _ = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: t)
            }
        }
    }
}
