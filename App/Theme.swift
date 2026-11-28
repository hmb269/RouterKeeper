import SwiftUI

enum Theme {
    /// 主色：跟 App 图标一致的蓝
    static let accent = Color(red: 0.16, green: 0.42, blue: 0.95)
    /// 终端风格输出框
    static let terminalBG = Color(red: 0.09, green: 0.10, blue: 0.12)
}

/// 设置 App 那种圆角彩色小图标
struct IconTile: View {
    let symbol: String
    let color: Color
    var size: CGFloat = 32

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: size * 0.48, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(color.gradient, in: RoundedRectangle(cornerRadius: size * 0.27, style: .continuous))
    }
}

/// 根据任务名猜一个图标
enum TaskIcon {
    static func of(_ name: String) -> (String, Color) {
        let n = name.lowercased()
        if n.hasPrefix("sc_") { return ("chevron.left.forwardslash.chevron.right", .indigo) }
        if n.contains("cfst") { return ("speedometer", .orange) }
        if n.contains("iplib") { return ("tablecells", .teal) }
        if n.contains("emby") { return ("film", .green) }
        if n.contains("tieba") { return ("checkmark.seal", .blue) }
        if n.contains("snap") { return ("camera", .pink) }
        if n.contains("camera") || n.contains("tplink") || n.contains("xiaomi") { return ("video", .red) }
        if n.contains("rakuten") || n.contains("youtube") { return ("tv", .purple) }
        return ("bolt", .gray)
    }
}

/// 推送渠道图标
enum ChannelIcon {
    static func of(_ c: Channel) -> (String, Color) {
        if !c.isWebhook { return ("message.fill", Color(red: 0.16, green: 0.52, blue: 0.96)) }
        switch c.kind ?? "" {
        case "wecom_bot": return ("person.3.fill", Color(red: 0.20, green: 0.60, blue: 0.95))
        case "dingtalk": return ("paperplane.fill", Color(red: 0.0, green: 0.50, blue: 1.0))
        case "feishu": return ("bird.fill", .teal)
        case "bark": return ("bell.badge.fill", .red)
        case "serverchan": return ("server.rack", .green)
        default: return ("link", .gray)
        }
    }
}

extension TaskItem {
    var isScript: Bool { name.hasPrefix("sc_") }
    /// 显示用的名字（脚本去掉路由器加的 📜 前缀）
    var displayName: String {
        desc.hasPrefix("📜 ") ? String(desc.dropFirst(2)) : desc
    }
}

/// 小标签
struct Pill: View {
    let text: String
    var color: Color = .secondary

    var body: some View {
        Text(text)
            .font(.caption2.weight(.medium))
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .foregroundStyle(color)
            .background(color.opacity(0.12), in: Capsule())
    }
}
