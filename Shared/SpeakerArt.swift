import SwiftUI

/// 小爱触屏音箱的插画：上面一块屏幕（显示状态和声波），下面是布面音箱底座。
/// 在 120×110 的坐标里画，按 size 缩放。
struct SpeakerArt: View {
    var accent: Color
    var on: Bool?                 // 会不会念：true 声波亮、false 静音、nil 不确定
    var screen: String            // 屏幕上的字（time 有值时不用）
    var time: Date? = nil         // 屏幕上显示的时间
    var size: CGFloat = 120
    var dark = true               // 底座颜色：深灰布 / 浅灰布

    var body: some View {
        let k = size / 120
        ZStack(alignment: .topLeading) {
            // 地面阴影
            Ellipse()
                .fill(RadialGradient(colors: [.black.opacity(0.45), .clear], center: .center, startRadius: 0, endRadius: 50 * k))
                .frame(width: 104 * k, height: 14 * k)
                .offset(x: 8 * k, y: 98 * k)

            // 布面底座
            RoundedRectangle(cornerRadius: 16 * k, style: .continuous)
                .fill(LinearGradient(colors: dark ? [Color(white: 0.36), Color(white: 0.16)] : [Color(white: 0.93), Color(white: 0.74)],
                                     startPoint: .top, endPoint: .bottom))
                .overlay(
                    Canvas { ctx, sz in
                        // 布纹：一格一格的小点
                        let step = 4.2 * k
                        var y = step / 2
                        var row = 0
                        while y < sz.height {
                            var x = step / 2 + (row % 2 == 0 ? 0 : step / 2)
                            while x < sz.width {
                                ctx.fill(Path(ellipseIn: CGRect(x: x - 0.75 * k, y: y - 0.75 * k, width: 1.5 * k, height: 1.5 * k)),
                                         with: .color(dark ? .black.opacity(0.35) : .black.opacity(0.12)))
                                x += step
                            }
                            y += step
                            row += 1
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 16 * k, style: .continuous))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 16 * k, style: .continuous)
                        .strokeBorder(LinearGradient(colors: [.white.opacity(dark ? 0.25 : 0.7), .clear], startPoint: .top, endPoint: .bottom),
                                      lineWidth: 1 * k)
                )
                .frame(width: 96 * k, height: 40 * k)
                .offset(x: 12 * k, y: 62 * k)

            // 屏幕外框
            RoundedRectangle(cornerRadius: 12 * k, style: .continuous)
                .fill(LinearGradient(colors: [Color(white: 0.22), Color(white: 0.06)], startPoint: .top, endPoint: .bottom))
                .frame(width: 108 * k, height: 70 * k)
                .offset(x: 6 * k, y: 4 * k)
                .shadow(color: .black.opacity(0.35), radius: 4 * k, y: 3 * k)

            // 屏幕
            ZStack {
                RoundedRectangle(cornerRadius: 9 * k, style: .continuous)
                    .fill(LinearGradient(colors: [Color(red: 0.07, green: 0.08, blue: 0.11), Color(red: 0.02, green: 0.02, blue: 0.04)],
                                         startPoint: .top, endPoint: .bottom))
                RoundedRectangle(cornerRadius: 9 * k, style: .continuous)
                    .fill(RadialGradient(colors: [accent.opacity(on == false ? 0.12 : 0.35), .clear],
                                         center: .center, startRadius: 0, endRadius: 52 * k))
                VStack(spacing: 5 * k) {
                    bars(k)
                    Text(time.map(Self.hm) ?? screen)
                        .font(.system(size: (time == nil ? 11 : 13) * k, weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(.white.opacity(0.92))
                        .lineLimit(1)
                        .minimumScaleFactor(0.6)
                        .padding(.horizontal, 6 * k)
                }
                // 玻璃反光
                RoundedRectangle(cornerRadius: 9 * k, style: .continuous)
                    .fill(LinearGradient(colors: [.white.opacity(0.14), .clear, .clear], startPoint: .topLeading, endPoint: .bottomTrailing))
            }
            .frame(width: 100 * k, height: 62 * k)
            .offset(x: 10 * k, y: 8 * k)

            // 顶上的麦克风小孔
            Capsule().fill(Color.white.opacity(0.25))
                .frame(width: 10 * k, height: 1.6 * k)
                .offset(x: 55 * k, y: 5.4 * k)
        }
        .frame(width: size, height: size * 110 / 120, alignment: .topLeading)
    }

    private static func hm(_ d: Date) -> String {
        let f = DateFormatter()
        f.dateFormat = "HH:mm"
        return f.string(from: d)
    }

    /// 屏幕上的声波：会念 = 高低起伏的亮条；不念 = 一条平线
    private func bars(_ k: CGFloat) -> some View {
        let hs: [CGFloat] = on == false ? [3, 3, 3, 3, 3, 3, 3] : [8, 16, 24, 30, 22, 14, 9]
        return HStack(alignment: .center, spacing: 3.2 * k) {
            ForEach(Array(hs.enumerated()), id: \.offset) { _, h in
                Capsule()
                    .fill(LinearGradient(colors: [accent, accent.opacity(0.55)], startPoint: .top, endPoint: .bottom))
                    .frame(width: 4 * k, height: h * k)
                    .opacity(on == false ? 0.45 : 1)
            }
        }
        .frame(height: 30 * k)
    }
}
