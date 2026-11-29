import SwiftUI

/// 小组件主色：跟随状态，或固定一种
struct WidgetAccent: Identifiable, Hashable {
    let id: String
    let name: String
    let r: Double, g: Double, b: Double

    var color: Color { Color(red: r, green: g, blue: b) }
    /// 浅色底上用的深一点的版本（不然字看不清）
    var onLight: Color { Color(red: r * 0.68, green: g * 0.62, blue: b * 0.66) }
    var deep: Color { Color(red: r * 0.42, green: g * 0.42, blue: b * 0.5) }

    static let auto = WidgetAccent(id: "auto", name: "跟随状态", r: 0.94, g: 0.77, b: 0.45)
    static let all: [WidgetAccent] = [
        auto,
        WidgetAccent(id: "gold", name: "香槟金", r: 0.94, g: 0.77, b: 0.45),
        WidgetAccent(id: "amber", name: "琥珀", r: 1.00, g: 0.64, b: 0.28),
        WidgetAccent(id: "coral", name: "珊瑚", r: 1.00, g: 0.50, b: 0.40),
        WidgetAccent(id: "rose", name: "玫瑰", r: 1.00, g: 0.42, b: 0.55),
        WidgetAccent(id: "sakura", name: "樱粉", r: 1.00, g: 0.62, b: 0.76),
        WidgetAccent(id: "violet", name: "紫罗兰", r: 0.70, g: 0.55, b: 1.00),
        WidgetAccent(id: "indigo", name: "靛蓝", r: 0.45, g: 0.48, b: 1.00),
        WidgetAccent(id: "blue", name: "冰川蓝", r: 0.38, g: 0.66, b: 1.00),
        WidgetAccent(id: "sky", name: "天青", r: 0.40, g: 0.82, b: 1.00),
        WidgetAccent(id: "cyan", name: "极光青", r: 0.30, g: 0.86, b: 0.84),
        WidgetAccent(id: "mint", name: "薄荷", r: 0.45, g: 0.92, b: 0.72),
        WidgetAccent(id: "green", name: "翡翠", r: 0.36, g: 0.84, b: 0.48),
        WidgetAccent(id: "lime", name: "青柠", r: 0.72, g: 0.90, b: 0.32),
        WidgetAccent(id: "lemon", name: "柠檬", r: 1.00, g: 0.86, b: 0.30),
        WidgetAccent(id: "silver", name: "钛银", r: 0.80, g: 0.82, b: 0.88),
    ]

    /// 跟随状态：煮饭琥珀、保温翡翠、预约蓝紫、空闲钛银、离线灰
    static func resolve(_ id: String, code: Int?, online: Bool) -> WidgetAccent {
        if id != "auto", let a = all.first(where: { $0.id == id }) { return a }
        guard online else { return WidgetAccent(id: "x", name: "", r: 0.62, g: 0.63, b: 0.66) }
        switch code {
        case 2: return WidgetAccent(id: "x", name: "", r: 1.00, g: 0.62, b: 0.25)
        case 3: return WidgetAccent(id: "x", name: "", r: 0.30, g: 0.84, b: 0.58)
        case 5: return WidgetAccent(id: "x", name: "", r: 0.50, g: 0.58, b: 1.00)
        default: return WidgetAccent(id: "x", name: "", r: 0.72, g: 0.75, b: 0.82)
        }
    }
}

/// 小组件底色。跟随系统 = 跟 iOS 自带小组件一样，浅色模式白底、深色模式深灰底
struct WidgetBG: Identifiable, Hashable {
    enum Kind { case system, flat, glow, vivid }
    let id: String
    let name: String
    let kind: Kind
    let dark: Bool          // 用浅色字（system 时由系统决定）
    let top: UInt32
    let bottom: UInt32

    static func hex(_ v: UInt32) -> Color {
        Color(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }

    static let all: [WidgetBG] = [
        WidgetBG(id: "system", name: "跟随系统", kind: .system, dark: true, top: 0x1C1C1C, bottom: 0x1C1C1C),
        WidgetBG(id: "dark", name: "深色", kind: .flat, dark: true, top: 0x1C1C1C, bottom: 0x1C1C1C),
        WidgetBG(id: "white", name: "白色", kind: .flat, dark: false, top: 0xFFFFFF, bottom: 0xFFFFFF),
        WidgetBG(id: "glow", name: "光晕", kind: .glow, dark: true, top: 0x1A1B21, bottom: 0x06070B),
        WidgetBG(id: "vivid", name: "亮彩", kind: .vivid, dark: true, top: 0, bottom: 0),
        // 深色系
        WidgetBG(id: "midnight", name: "午夜蓝", kind: .flat, dark: true, top: 0x13244D, bottom: 0x0B1530),
        WidgetBG(id: "ocean", name: "深海青", kind: .flat, dark: true, top: 0x0B4A55, bottom: 0x062A31),
        WidgetBG(id: "forest", name: "森林绿", kind: .flat, dark: true, top: 0x1C4A30, bottom: 0x0E2A1B),
        WidgetBG(id: "grape", name: "葡萄紫", kind: .flat, dark: true, top: 0x45225F, bottom: 0x241035),
        WidgetBG(id: "wine", name: "酒红", kind: .flat, dark: true, top: 0x5A1528, bottom: 0x300A15),
        WidgetBG(id: "mocha", name: "摩卡", kind: .flat, dark: true, top: 0x4A372C, bottom: 0x2A1E17),
        WidgetBG(id: "aurora", name: "极光", kind: .flat, dark: true, top: 0x0E4A4F, bottom: 0x2E1C5A),
        WidgetBG(id: "sunset", name: "晚霞", kind: .flat, dark: true, top: 0x5C2A4A, bottom: 0x5A3418),
        WidgetBG(id: "graphite", name: "石墨", kind: .flat, dark: true, top: 0x3A3F47, bottom: 0x1E2126),
        // 浅色系
        WidgetBG(id: "cream", name: "奶油", kind: .flat, dark: false, top: 0xFFF9EC, bottom: 0xF8EBCF),
        WidgetBG(id: "pink", name: "樱花", kind: .flat, dark: false, top: 0xFFF0F4, bottom: 0xF9D3E0),
        WidgetBG(id: "mintbg", name: "薄荷", kind: .flat, dark: false, top: 0xEEFBF5, bottom: 0xCDEFE2),
        WidgetBG(id: "skybg", name: "天空", kind: .flat, dark: false, top: 0xEEF6FF, bottom: 0xCFE3FB),
        WidgetBG(id: "lavender", name: "薰衣草", kind: .flat, dark: false, top: 0xF5F0FF, bottom: 0xDDD2F8),
        WidgetBG(id: "peach", name: "蜜桃", kind: .flat, dark: false, top: 0xFFF3EA, bottom: 0xFAD5C0),
    ]

    static func find(_ id: String) -> WidgetBG {
        all.first { $0.id == id } ?? all[0]
    }
}
