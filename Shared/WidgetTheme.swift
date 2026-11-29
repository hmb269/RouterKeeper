import SwiftUI

/// 小组件配色：主色（跟随状态或固定一种）+ 背景风格（深色 / 亮彩）
struct WidgetAccent: Identifiable, Hashable {
    let id: String
    let name: String
    let r: Double, g: Double, b: Double

    var color: Color { Color(red: r, green: g, blue: b) }
    var deep: Color { Color(red: r * 0.42, green: g * 0.42, blue: b * 0.5) }

    static let auto = WidgetAccent(id: "auto", name: "跟随状态", r: 0.94, g: 0.77, b: 0.45)
    static let all: [WidgetAccent] = [
        auto,
        WidgetAccent(id: "gold", name: "香槟金", r: 0.94, g: 0.77, b: 0.45),
        WidgetAccent(id: "cyan", name: "极光青", r: 0.36, g: 0.86, b: 0.86),
        WidgetAccent(id: "rose", name: "玫瑰", r: 1.00, g: 0.47, b: 0.58),
        WidgetAccent(id: "violet", name: "紫罗兰", r: 0.70, g: 0.55, b: 1.00),
        WidgetAccent(id: "blue", name: "冰川蓝", r: 0.42, g: 0.66, b: 1.00),
        WidgetAccent(id: "green", name: "翡翠绿", r: 0.42, g: 0.86, b: 0.56),
        WidgetAccent(id: "silver", name: "钛银", r: 0.80, g: 0.82, b: 0.88),
    ]

    /// 跟随状态时：煮饭琥珀、保温翡翠、预约长春花蓝、空闲钛银、离线灰
    static func resolve(_ id: String, code: Int?, online: Bool) -> WidgetAccent {
        if id != "auto", let a = all.first(where: { $0.id == id }) { return a }
        guard online else { return WidgetAccent(id: "x", name: "", r: 0.62, g: 0.63, b: 0.66) }
        switch code {
        case 2: return WidgetAccent(id: "x", name: "", r: 1.00, g: 0.64, b: 0.28)
        case 3: return WidgetAccent(id: "x", name: "", r: 0.33, g: 0.86, b: 0.62)
        case 5: return WidgetAccent(id: "x", name: "", r: 0.58, g: 0.62, b: 1.00)
        default: return WidgetAccent(id: "x", name: "", r: 0.80, g: 0.82, b: 0.88)
        }
    }
}

enum WidgetStyle: String, CaseIterable, Identifiable {
    case dark, vivid
    var id: String { rawValue }
    var name: String { self == .dark ? "深色" : "亮彩" }
}
