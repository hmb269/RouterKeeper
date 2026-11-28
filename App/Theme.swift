import SwiftUI
import UIKit

// MARK: - 主题（可在「设置 → 外观」里选预设或自己调颜色）

struct RGB: Codable, Equatable {
    var r: Double
    var g: Double
    var b: Double

    init(_ r: Double, _ g: Double, _ b: Double) {
        self.r = r; self.g = g; self.b = b
    }

    init(_ c: Color) {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        UIColor(c).getRed(&r, green: &g, blue: &b, alpha: &a)
        self.r = Double(r); self.g = Double(g); self.b = Double(b)
    }

    var color: Color { Color(red: r, green: g, blue: b) }
}

struct Palette: Codable, Equatable {
    var accent: RGB      // 主色：按钮、选中、开关
    var glow1: RGB       // 左上光晕
    var glow2: RGB       // 右边光晕
    var glow3: RGB       // 左下光晕
    var baseTop: RGB     // 底色（上）
    var baseBottom: RGB  // 底色（下）
}

enum ThemePreset: String, CaseIterable, Identifiable {
    case aurora = "极光", ocean = "深海", sunset = "落日", forest = "森林", violet = "紫夜", graphite = "石墨"
    var id: String { rawValue }

    var palette: Palette {
        switch self {
        case .aurora:
            return Palette(accent: RGB(0.40, 0.88, 0.88), glow1: RGB(0.15, 0.75, 0.75), glow2: RGB(0.35, 0.35, 0.95),
                           glow3: RGB(0.95, 0.35, 0.50), baseTop: RGB(0.04, 0.06, 0.14), baseBottom: RGB(0.01, 0.01, 0.05))
        case .ocean:
            return Palette(accent: RGB(0.38, 0.72, 1.00), glow1: RGB(0.10, 0.45, 0.95), glow2: RGB(0.10, 0.75, 0.85),
                           glow3: RGB(0.20, 0.30, 0.80), baseTop: RGB(0.02, 0.05, 0.13), baseBottom: RGB(0.00, 0.01, 0.05))
        case .sunset:
            return Palette(accent: RGB(1.00, 0.62, 0.35), glow1: RGB(0.98, 0.45, 0.25), glow2: RGB(0.85, 0.25, 0.55),
                           glow3: RGB(0.55, 0.25, 0.85), baseTop: RGB(0.10, 0.04, 0.08), baseBottom: RGB(0.03, 0.01, 0.03))
        case .forest:
            return Palette(accent: RGB(0.45, 0.90, 0.55), glow1: RGB(0.15, 0.70, 0.40), glow2: RGB(0.10, 0.60, 0.60),
                           glow3: RGB(0.60, 0.80, 0.25), baseTop: RGB(0.02, 0.08, 0.06), baseBottom: RGB(0.00, 0.03, 0.02))
        case .violet:
            return Palette(accent: RGB(0.75, 0.55, 1.00), glow1: RGB(0.55, 0.30, 0.95), glow2: RGB(0.90, 0.30, 0.75),
                           glow3: RGB(0.30, 0.35, 0.95), baseTop: RGB(0.07, 0.03, 0.14), baseBottom: RGB(0.02, 0.01, 0.05))
        case .graphite:
            return Palette(accent: RGB(0.80, 0.85, 0.95), glow1: RGB(0.40, 0.45, 0.55), glow2: RGB(0.30, 0.33, 0.40),
                           glow3: RGB(0.45, 0.40, 0.45), baseTop: RGB(0.07, 0.07, 0.09), baseBottom: RGB(0.02, 0.02, 0.03))
        }
    }
}

final class ThemeStore: ObservableObject {
    static let shared = ThemeStore()
    static let customName = "自定义"

    @Published var preset: String { didSet { save() } }
    @Published var custom: Palette { didSet { save() } }

    private init() {
        let d = UserDefaults.standard
        preset = d.string(forKey: "themePreset") ?? ThemePreset.aurora.rawValue
        if let data = d.data(forKey: "themeCustom"), let p = try? JSONDecoder().decode(Palette.self, from: data) {
            custom = p
        } else {
            custom = ThemePreset.aurora.palette
        }
    }

    var palette: Palette {
        if preset == Self.customName { return custom }
        return (ThemePreset(rawValue: preset) ?? .aurora).palette
    }

    /// 改某个颜色：自动切到「自定义」，以当前配色为起点
    func edit(_ change: (inout Palette) -> Void) {
        var p = palette
        change(&p)
        custom = p
        preset = Self.customName
    }

    private func save() {
        UserDefaults.standard.set(preset, forKey: "themePreset")
        if let data = try? JSONEncoder().encode(custom) {
            UserDefaults.standard.set(data, forKey: "themeCustom")
        }
    }
}

enum Theme {
    /// 主色（跟着主题变）
    static var accent: Color { ThemeStore.shared.palette.accent.color }
    /// 终端风格输出框
    static let terminalBG = Color.black.opacity(0.55)
    static let up = Color(red: 0.25, green: 0.88, blue: 0.45)
    static let down = Color(red: 1.0, green: 0.32, blue: 0.32)
}

// MARK: - 玻璃风格公共部件

/// 深色底 + 三团柔和的彩色光晕，玻璃卡片放在上面能透出颜色
struct AppBackground: View {
    @ObservedObject private var theme = ThemeStore.shared

    var body: some View {
        let p = theme.palette
        ZStack {
            LinearGradient(colors: [p.baseTop.color, p.baseBottom.color], startPoint: .top, endPoint: .bottom)
            Circle().fill(p.glow1.color.opacity(0.45))
                .frame(width: 340).blur(radius: 90).offset(x: -140, y: -320)
            Circle().fill(p.glow2.color.opacity(0.45))
                .frame(width: 380).blur(radius: 110).offset(x: 160, y: -60)
            Circle().fill(p.glow3.color.opacity(0.28))
                .frame(width: 320).blur(radius: 110).offset(x: -110, y: 330)
        }
        .ignoresSafeArea()
    }
}

extension View {
    /// 玻璃卡片：iOS 26 起用系统的液态玻璃，旧系统用毛玻璃
    @ViewBuilder
    func glassCard(_ radius: CGFloat = 24) -> some View {
        if #available(iOS 26.0, *) {
            self.glassEffect(.regular, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
                .contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        } else {
            self
                .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(.white.opacity(0.14), lineWidth: 0.8))
                .contentShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        }
    }

    /// 胶囊形玻璃（底部标签栏、小按钮）
    @ViewBuilder
    func glassCapsule() -> some View {
        if #available(iOS 26.0, *) {
            self.glassEffect(.regular, in: Capsule())
        } else {
            self.background(.ultraThinMaterial, in: Capsule())
                .overlay(Capsule().stroke(.white.opacity(0.14), lineWidth: 0.8))
        }
    }

    /// Form / List 页面统一外观：隐藏默认底色，换成光晕背景
    func glassList() -> some View {
        self
            .scrollContentBackground(.hidden)
            // 底部留出玻璃标签栏的高度，最后一行能完整滚出来
            .contentMargins(.bottom, 96, for: .scrollContent)
            .background(AppBackground())
    }
}

/// 列表行的玻璃底
struct GlassRow: View {
    var body: some View {
        Rectangle().fill(.ultraThinMaterial).opacity(0.9)
    }
}

/// 每页顶部统一的大标题（+ 一行小字 + 右边按钮）
struct PageHeader<Trailing: View>: View {
    let title: String
    let subtitle: String
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.system(size: 34, weight: .bold))
                Text(subtitle).font(.subheadline.weight(.medium)).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            trailing()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
        .padding(.top, 10)
    }
}

/// 页面右上角的圆形玻璃按钮
struct HeaderButton: View {
    let symbol: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.primary)
                .frame(width: 42, height: 42)
                .glassCapsule()
        }
        .buttonStyle(.plain)
        .padding(.top, 6)
    }
}

/// 每页统一的容器：同样的边距、隐藏系统导航栏、底部给标签栏留位置
struct PageScroll<Trailing: View, Content: View>: View {
    let title: String
    let subtitle: String
    @ViewBuilder var trailing: () -> Trailing
    @ViewBuilder var content: () -> Content

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 14) {
                PageHeader(title: title, subtitle: subtitle, trailing: trailing)
                content()
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 110)
        }
        .background(AppBackground())
        .toolbar(.hidden, for: .navigationBar)
    }
}

/// 一组玻璃卡片：上面小标题，下面说明
struct CardSection<Content: View>: View {
    var title: String? = nil
    var footer: String? = nil
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title {
                Text(title).font(.footnote.weight(.semibold)).foregroundStyle(.secondary).padding(.leading, 6)
            }
            VStack(alignment: .leading, spacing: 0) { content() }
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .glassCard(22)
            if let footer {
                Text(footer).font(.caption).foregroundStyle(.secondary).padding(.horizontal, 6)
            }
        }
    }
}

/// 卡片里两行之间的分隔线
struct RowDivider: View {
    var body: some View { Divider().overlay(Color.white.opacity(0.06)) }
}

/// 渐变圆形图标（阿波 App 同款）
struct GradientIcon: View {
    let symbol: String
    let colors: (Color, Color)
    var size: CGFloat = 30

    var body: some View {
        ZStack {
            Circle().fill(LinearGradient(colors: [colors.0, colors.1], startPoint: .topLeading, endPoint: .bottomTrailing))
            Image(systemName: symbol).font(.system(size: size * 0.46, weight: .bold)).foregroundStyle(.white)
        }
        .frame(width: size, height: size)
    }
}

/// 兼容旧代码：圆角方块图标，现在也画成渐变圆
struct IconTile: View {
    let symbol: String
    let color: Color
    var size: CGFloat = 32

    var body: some View {
        GradientIcon(symbol: symbol, colors: (color, color.opacity(0.6)), size: size)
    }
}

/// 根据任务名选图标和配色
enum TaskIcon {
    static func of(_ name: String) -> (String, Color) {
        let p = pair(name)
        return (p.0, p.1)
    }

    static func pair(_ name: String) -> (String, Color, Color) {
        let n = name.lowercased()
        if n.hasPrefix("sc_") { return ("chevron.left.forwardslash.chevron.right", Color(red: 0.45, green: 0.45, blue: 1.0), Color(red: 0.75, green: 0.40, blue: 0.95)) }
        if n.contains("cfst") { return ("speedometer", Color(red: 1.0, green: 0.62, blue: 0.25), Color(red: 1.0, green: 0.40, blue: 0.30)) }
        if n.contains("iplib") { return ("tablecells", Color(red: 0.25, green: 0.85, blue: 0.80), Color(red: 0.20, green: 0.60, blue: 0.95)) }
        if n.contains("emby") { return ("film", Color(red: 0.35, green: 0.85, blue: 0.45), Color(red: 0.15, green: 0.65, blue: 0.55)) }
        if n.contains("tieba") { return ("checkmark.seal.fill", Color(red: 0.35, green: 0.65, blue: 1.0), Color(red: 0.40, green: 0.40, blue: 0.95)) }
        if n.contains("snap") { return ("camera.fill", Color(red: 1.0, green: 0.45, blue: 0.65), Color(red: 0.90, green: 0.30, blue: 0.45)) }
        if n.contains("camera") || n.contains("tplink") || n.contains("xiaomi") { return ("video.fill", Color(red: 1.0, green: 0.42, blue: 0.38), Color(red: 0.90, green: 0.25, blue: 0.40)) }
        if n.contains("rakuten") || n.contains("youtube") { return ("tv.fill", Color(red: 0.75, green: 0.50, blue: 1.0), Color(red: 0.50, green: 0.35, blue: 0.95)) }
        return ("bolt.fill", Color(red: 0.60, green: 0.65, blue: 0.75), Color(red: 0.40, green: 0.45, blue: 0.55))
    }
}

/// 推送渠道图标
enum ChannelIcon {
    static func of(_ c: Channel) -> (String, Color) {
        if !c.isWebhook { return ("message.fill", Color(red: 0.25, green: 0.60, blue: 1.0)) }
        switch c.kind ?? "" {
        case "wecom_bot": return ("person.3.fill", Color(red: 0.30, green: 0.70, blue: 1.0))
        case "dingtalk": return ("paperplane.fill", Color(red: 0.20, green: 0.55, blue: 1.0))
        case "feishu": return ("bird.fill", Color(red: 0.25, green: 0.80, blue: 0.80))
        case "bark": return ("bell.badge.fill", Color(red: 1.0, green: 0.40, blue: 0.40))
        case "serverchan": return ("server.rack", Color(red: 0.35, green: 0.85, blue: 0.45))
        default: return ("link", Color(red: 0.60, green: 0.65, blue: 0.75))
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
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .foregroundStyle(color)
            .background(Color.white.opacity(0.08), in: Capsule())
    }
}

/// 主色渐变的大按钮
struct PrimaryButton: View {
    let title: String
    var symbol: String = "play.fill"
    var busy = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if busy {
                    ProgressView().tint(.black)
                } else {
                    Image(systemName: symbol)
                }
                Text(title)
            }
            .font(.headline)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 13)
            .foregroundStyle(Color.black.opacity(0.85))
            .background(Theme.accent.gradient, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }
}

/// 左滑露出「删除」按钮的一行（用横向分页滚动实现，不跟上下滚动抢手势）
struct SwipeDeleteRow<Content: View>: View {
    var radius: CGFloat = 22
    let onDelete: () -> Void
    @ViewBuilder let content: () -> Content
    @State private var pos: Int? = 0

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 10) {
                content()
                    .containerRelativeFrame(.horizontal)
                    .id(0)
                Button {
                    withAnimation(.snappy) { pos = 0 }
                    onDelete()
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: "trash.fill").font(.body.weight(.semibold))
                        Text("删除").font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(width: 78)
                    .frame(maxHeight: .infinity)
                    .background(Theme.down.gradient, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
                }
                .buttonStyle(.plain)
                .id(1)
            }
            .fixedSize(horizontal: false, vertical: true)
            .scrollTargetLayout()
        }
        .scrollIndicators(.hidden)
        .scrollTargetBehavior(.viewAligned)
        .scrollPosition(id: $pos, anchor: .trailing)
    }
}
