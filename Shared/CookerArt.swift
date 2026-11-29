import SwiftUI

/// 电饭锅插画的款式（小组件上那个大电饭锅）
struct CookerArtStyle: Identifiable, Hashable {
    let id: String
    let name: String
    let lid: (UInt32, UInt32)
    let body: (UInt32, UInt32)
    let rim: UInt32
    let panel: (UInt32, UInt32)
    let handle: (UInt32, UInt32)
    let foot: UInt32
    var lightPanel = false
    var stripe = false
    var flat = false
    var face = false

    static func == (a: CookerArtStyle, b: CookerArtStyle) -> Bool { a.id == b.id }
    func hash(into h: inout Hasher) { h.combine(id) }

    static let all: [CookerArtStyle] = [
        CookerArtStyle(id: "pearl", name: "珍珠白", lid: (0xFFFFFF, 0xE4E1DA), body: (0xF7F5F0, 0xD5D1C7), rim: 0xBDB7AA,
                       panel: (0x2C2F36, 0x1C1E23), handle: (0xE9E6DF, 0xC9C4B8), foot: 0xA9A396),
        CookerArtStyle(id: "mijia", name: "米家白", lid: (0xFFFFFF, 0xECECEC), body: (0xFBFBFB, 0xDADADA), rim: 0xC8C8C8,
                       panel: (0x1E2024, 0x101114), handle: (0xF2F2F2, 0xD0D0D0), foot: 0xB0B0B0, flat: true),
        CookerArtStyle(id: "onyx", name: "曜石黑", lid: (0x4B4E56, 0x2B2D33), body: (0x3A3D44, 0x1B1C20), rim: 0x14151A,
                       panel: (0x0E0F12, 0x050506), handle: (0x55585F, 0x2E3036), foot: 0x0B0B0D),
        CookerArtStyle(id: "cherry", name: "樱桃红", lid: (0xF4786D, 0xD2443B), body: (0xEC5A50, 0xB5302A), rim: 0x8E221D,
                       panel: (0xF6EDDD, 0xE6D8C0), handle: (0xF4786D, 0xB83A33), foot: 0x6E1A16, lightPanel: true),
        CookerArtStyle(id: "gold", name: "香槟金", lid: (0xF3E2BC, 0xCFAE70), body: (0xEBD3A0, 0xBE9858), rim: 0x9C7A40,
                       panel: (0x2C2A27, 0x1A1916), handle: (0xEAD3A2, 0xB8924F), foot: 0x7A5E30),
        CookerArtStyle(id: "mint", name: "薄荷绿", lid: (0xDDF5EA, 0xA9DCC5), body: (0xC8EEDC, 0x8ECDB1), rim: 0x6FAF93,
                       panel: (0xFFFFFF, 0xEEF6F2), handle: (0xC8EEDC, 0x86C3A8), foot: 0x5E9C82, lightPanel: true),
        CookerArtStyle(id: "steel", name: "不锈钢", lid: (0xF2F4F7, 0xA9AEB6), body: (0xE3E6EB, 0x8E949D), rim: 0x6E747D,
                       panel: (0x24272C, 0x121418), handle: (0xD9DDE3, 0x8F959E), foot: 0x5A5F66, stripe: true),
        CookerArtStyle(id: "cute", name: "萌萌哒", lid: (0xFFFFFF, 0xFFE3EA), body: (0xFFF6F8, 0xFFD3DE), rim: 0xF2A9BB,
                       panel: (0xFFFFFF, 0xFFF0F4), handle: (0xFFE3EA, 0xF4B6C6), foot: 0xE596AA, lightPanel: true, face: true),
    ]

    static func find(_ id: String) -> CookerArtStyle? { all.first { $0.id == id } }
}

/// 一个 120×110 坐标系里画的电饭锅，按 size 缩放。屏幕上的字（计时、时间）是真的 Text，计时会自己走。
struct CookerArt: View {
    enum Mood { case cook, warm, pre, idle }

    let style: CookerArtStyle
    let mood: Mood
    let accent: Color
    var since: Date? = nil        // 煮饭 / 保温开始时间（屏幕上显示计时）
    var screen: String = "--:--"  // 没有计时时屏幕上显示的字
    var size: CGFloat = 120
    var steam: Color = .white

    var body: some View {
        ZStack(alignment: .topLeading) {
            Canvas { ctx, _ in draw(&ctx) }
                .frame(width: 120, height: 110)
            if !style.face {
                screenText
                    .frame(width: style.flat ? 36 : 32, height: 12)
                    .position(x: style.flat ? 60 : 54, y: style.flat ? 69 : 67)
            }
        }
        .frame(width: 120, height: 110)
        .scaleEffect(size / 120, anchor: .topLeading)
        .frame(width: size, height: size * 110 / 120, alignment: .topLeading)
    }

    @ViewBuilder private var screenText: some View {
        Group {
            if let since, mood == .cook {
                Text(since, style: .timer)
            } else {
                Text(screen)
            }
        }
        .font(.system(size: 8.5, weight: .bold, design: .rounded))
        .monospacedDigit()
        .foregroundStyle(accent)
        .lineLimit(1)
        .minimumScaleFactor(0.5)
        .multilineTextAlignment(.center)
    }

    // MARK: - 画

    private func c(_ v: UInt32) -> Color { WidgetBG.hex(v) }

    private func vgrad(_ p: (UInt32, UInt32), _ r: CGRect) -> GraphicsContext.Shading {
        .linearGradient(Gradient(colors: [c(p.0), c(p.1)]), startPoint: CGPoint(x: r.midX, y: r.minY), endPoint: CGPoint(x: r.midX, y: r.maxY))
    }

    private func rr(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ r: CGFloat) -> Path {
        Path(roundedRect: CGRect(x: x, y: y, width: w, height: h), cornerRadius: r, style: .continuous)
    }

    private func draw(_ ctx: inout GraphicsContext) {
        let s = style
        // 地面阴影
        ctx.fill(Path(ellipseIn: CGRect(x: 14, y: 99, width: 92, height: 10)),
                 with: .radialGradient(Gradient(colors: [.black.opacity(0.35), .clear]), center: CGPoint(x: 60, y: 104), startRadius: 0, endRadius: 46))
        // 脚
        ctx.fill(rr(26, 96, 14, 6, 3), with: .color(c(s.foot)))
        ctx.fill(rr(80, 96, 14, 6, 3), with: .color(c(s.foot)))
        // 侧把手
        ctx.fill(rr(6, 52, 12, 16, 5), with: vgrad(s.handle, CGRect(x: 6, y: 52, width: 12, height: 16)))
        ctx.fill(rr(102, 52, 12, 16, 5), with: vgrad(s.handle, CGRect(x: 102, y: 52, width: 12, height: 16)))
        // 锅身 + 高光
        let bodyRect = CGRect(x: 14, y: 40, width: 92, height: 60)
        let bodyPath = rr(14, 40, 92, 60, s.flat ? 18 : 22)
        ctx.fill(bodyPath, with: vgrad(s.body, bodyRect))
        if s.stripe { ctx.fill(Path(CGRect(x: 14, y: 62, width: 92, height: 3)), with: .color(.white.opacity(0.5))) }
        ctx.fill(bodyPath, with: .radialGradient(Gradient(colors: [.white.opacity(0.55), .white.opacity(0)]),
                                                 center: CGPoint(x: 14 + 92 * 0.3, y: 40 + 60 * 0.25), startRadius: 0, endRadius: 60))

        if s.flat {
            drawFlatTop(&ctx)
        } else {
            drawDomeTop(&ctx)
        }
        if s.face { drawFace(&ctx) } else if !s.flat { drawPanel(&ctx) }
        if mood == .cook || mood == .warm { drawSteam(&ctx) }
    }

    private func drawDomeTop(_ ctx: inout GraphicsContext) {
        let s = style
        var lid = Path()
        lid.move(to: CGPoint(x: 10, y: 44))
        lid.addCurve(to: CGPoint(x: 60, y: 14), control1: CGPoint(x: 12, y: 22), control2: CGPoint(x: 34, y: 14))
        lid.addCurve(to: CGPoint(x: 110, y: 44), control1: CGPoint(x: 86, y: 14), control2: CGPoint(x: 108, y: 22))
        lid.closeSubpath()
        ctx.fill(lid, with: vgrad(s.lid, CGRect(x: 10, y: 14, width: 100, height: 30)))
        var rim = Path()
        rim.move(to: CGPoint(x: 10, y: 44)); rim.addLine(to: CGPoint(x: 110, y: 44))
        ctx.stroke(rim, with: .color(c(s.rim)), style: StrokeStyle(lineWidth: 2.2, lineCap: .round))
        var hi = Path()
        hi.move(to: CGPoint(x: 22, y: 30))
        hi.addCurve(to: CGPoint(x: 56, y: 18), control1: CGPoint(x: 30, y: 21), control2: CGPoint(x: 44, y: 18))
        ctx.stroke(hi, with: .color(.white.opacity(0.7)), style: StrokeStyle(lineWidth: 3, lineCap: .round))
        ctx.fill(rr(47, 8, 26, 8, 4), with: vgrad(s.handle, CGRect(x: 47, y: 8, width: 26, height: 8)))
        ctx.fill(Path(ellipseIn: CGRect(x: 80.8, y: 23.8, width: 6.4, height: 6.4)), with: .color(c(s.rim).opacity(0.8)))
    }

    private func drawFlatTop(_ ctx: inout GraphicsContext) {
        let s = style
        ctx.fill(rr(12, 20, 96, 26, 12), with: vgrad(s.lid, CGRect(x: 12, y: 20, width: 96, height: 26)))
        var rim = Path()
        rim.move(to: CGPoint(x: 14, y: 44)); rim.addLine(to: CGPoint(x: 106, y: 44))
        ctx.stroke(rim, with: .color(c(s.rim)), style: StrokeStyle(lineWidth: 1.6, lineCap: .round))
        var hi = Path()
        hi.move(to: CGPoint(x: 24, y: 26)); hi.addLine(to: CGPoint(x: 62, y: 26))
        ctx.stroke(hi, with: .color(.white.opacity(0.9)), style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
        let knob = Path(ellipseIn: CGRect(x: 55, y: 28, width: 10, height: 10))
        ctx.fill(knob, with: vgrad(s.handle, CGRect(x: 55, y: 28, width: 10, height: 10)))
        ctx.stroke(knob, with: .color(c(s.rim)), lineWidth: 1)
        ctx.fill(rr(40, 60, 40, 18, 9), with: vgrad(s.panel, CGRect(x: 40, y: 60, width: 40, height: 18)))
    }

    private func drawPanel(_ ctx: inout GraphicsContext) {
        let s = style
        ctx.fill(rr(32, 56, 56, 30, 9), with: vgrad(s.panel, CGRect(x: 32, y: 56, width: 56, height: 30)))
        ctx.fill(rr(37, 60, 34, 14, 4), with: .color(c(s.lightPanel ? 0x0B0C0F : 0x07080A)))
        ctx.fill(Path(ellipseIn: CGRect(x: 76.8, y: 63.8, width: 6.4, height: 6.4)), with: .color(accent))
        let btn = c(s.lightPanel ? 0xCFC3AC : 0x3A3D44)
        for x in [38.0, 54.0, 70.0] { ctx.fill(rr(x, 78, 12, 4, 2), with: .color(btn)) }
    }

    private func drawFace(_ ctx: inout GraphicsContext) {
        let s = style
        ctx.fill(rr(34, 56, 52, 30, 13), with: vgrad(s.panel, CGRect(x: 34, y: 56, width: 52, height: 30)))
        let ink = Color(red: 0.36, green: 0.27, blue: 0.31)
        let line = StrokeStyle(lineWidth: 2.2, lineCap: .round)
        switch mood {
        case .idle, .warm:
            // 空闲睡觉（向下弯）、保温开心（向上弯）
            let dy: CGFloat = mood == .idle ? 3 : -4
            for x in [45.0, 67.0] {
                var e = Path()
                e.move(to: CGPoint(x: x, y: 70))
                e.addQuadCurve(to: CGPoint(x: x + 8, y: 70), control: CGPoint(x: x + 4, y: 70 + dy))
                ctx.stroke(e, with: .color(ink), style: line)
            }
        default:
            ctx.fill(Path(ellipseIn: CGRect(x: 46.2, y: 65.2, width: 5.6, height: 5.6)), with: .color(ink))
            ctx.fill(Path(ellipseIn: CGRect(x: 68.2, y: 65.2, width: 5.6, height: 5.6)), with: .color(ink))
        }
        var mouth = Path()
        mouth.move(to: CGPoint(x: 55, y: 75))
        mouth.addQuadCurve(to: CGPoint(x: 65, y: 75), control: CGPoint(x: 60, y: 80))
        ctx.stroke(mouth, with: .color(ink), style: line)
        let blush = Color(red: 1, green: 0.56, blue: 0.66).opacity(0.6)
        ctx.fill(Path(ellipseIn: CGRect(x: 39, y: 72.6, width: 8, height: 4.8)), with: .color(blush))
        ctx.fill(Path(ellipseIn: CGRect(x: 73, y: 72.6, width: 8, height: 4.8)), with: .color(blush))
    }

    private func drawSteam(_ ctx: inout GraphicsContext) {
        let op = mood == .cook ? 0.6 : 0.32
        let xs: [CGFloat] = style.flat ? [54, 62, 70] : [82, 90]
        let y0: CGFloat = style.flat ? 18 : 22
        for x in xs {
            var p = Path()
            p.move(to: CGPoint(x: x, y: y0))
            p.addCurve(to: CGPoint(x: x, y: y0 - 12), control1: CGPoint(x: x - 4, y: y0 - 4.5), control2: CGPoint(x: x + 4, y: y0 - 8))
            p.addCurve(to: CGPoint(x: x + 1, y: y0 - 22), control1: CGPoint(x: x - 3, y: y0 - 16), control2: CGPoint(x: x + 3, y: y0 - 19))
            ctx.stroke(p, with: .color(steam.opacity(op)), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
        }
    }
}
