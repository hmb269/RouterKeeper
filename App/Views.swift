import HomeKit
import SwiftUI

enum Look {
    static let accent = Color(red: 0.40, green: 0.88, blue: 0.88)
    static let live = Color(red: 0.25, green: 0.88, blue: 0.45)
    static let warn = Color(red: 1.0, green: 0.66, blue: 0.30)
}

struct AppBackground: View {
    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(red: 0.04, green: 0.06, blue: 0.14), Color(red: 0.01, green: 0.01, blue: 0.05)],
                           startPoint: .top, endPoint: .bottom)
            Circle().fill(Color(red: 0.15, green: 0.75, blue: 0.75).opacity(0.35))
                .frame(width: 340).blur(radius: 90).offset(x: -140, y: -320)
            Circle().fill(Color(red: 0.35, green: 0.35, blue: 0.95).opacity(0.35))
                .frame(width: 380).blur(radius: 110).offset(x: 160, y: 200)
        }
        .ignoresSafeArea()
    }
}

extension View {
    @ViewBuilder func glassCapsule() -> some View {
        if #available(iOS 26.0, *) {
            self.glassEffect(.regular, in: Capsule())
        } else {
            self.background(.ultraThinMaterial, in: Capsule())
        }
    }
}

struct RoundButton: View {
    let symbol: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .contentShape(Circle())
                .glassCapsule()
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

/// 放播放视图的格子。每个摄像头全程只有这一个格子，视图不会被搬走
struct CameraVideo: UIViewRepresentable {
    let camera: CameraItem

    final class Box: UIView {
        override func layoutSubviews() {
            super.layoutSubviews()
            subviews.forEach { $0.frame = bounds }
        }
    }

    func makeUIView(context: Context) -> Box {
        let b = Box()
        b.isUserInteractionEnabled = false
        b.clipsToBounds = true
        return b
    }

    func updateUIView(_ box: Box, context: Context) {
        guard camera.view.superview !== box else { return }
        box.subviews.forEach { $0.removeFromSuperview() }
        box.addSubview(camera.view)
        box.setNeedsLayout()
    }
}

struct RootView: View {
    @ObservedObject var store: CameraStore
    @ObservedObject var air: AirStore
    @ObservedObject private var request = OpenRequest.shared
    @State private var showSettings = false
    @State private var landscape = false
    @State private var showControls = true

    /// 列表顶上只有一行空气数据（没有传感器就不占地方）；单看时是返回等按钮
    private var headerHeight: CGFloat { store.focused != nil ? 56 : air.present ? 32 : 4 }

    var body: some View {
        GeometryReader { geo in
            let top = landscape ? 0 : headerHeight
            let area = CGSize(width: geo.size.width, height: max(1, geo.size.height - top))
            ZStack(alignment: .top) {
                Color.black.opacity(landscape ? 1 : 0)
                // 列表和单看用的是同一组格子，只改大小，不重建
                ScrollView {
                    VStack(spacing: store.focused == nil ? 10 : 0) {
                        ForEach(store.cameras) { c in
                            CameraTile(camera: c, mode: mode(c), area: area,
                                       open: { store.open(c) },
                                       back: back,
                                       tap: { if landscape { withAnimation(.easeOut(duration: 0.2)) { showControls.toggle() } } })
                        }
                        if store.cameras.isEmpty { emptyState }
                        if store.focused == nil { settingsButton }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollDisabled(store.focused != nil)
                .frame(height: area.height)
                .padding(.top, top)

                header
                    .frame(height: headerHeight)
                    .padding(.horizontal, landscape ? 64 : store.focused != nil ? 12 : 18)
                    .padding(.top, landscape ? 8 : 0)
                    .opacity(landscape && !showControls ? 0 : 1)
                    .allowsHitTesting(!landscape || showControls)
            }
        }
        .ignoresSafeArea(.container, edges: landscape ? .all : [])
        .background(AppBackground())
        .statusBarHidden(landscape)
        .persistentSystemOverlays(landscape ? .hidden : .automatic)
        .onChange(of: request.target) { _, t in consume(t) }
        .onChange(of: store.loaded) { _, _ in consume(request.target) }
        .onChange(of: store.focused?.id) { _, id in
            if id == nil { setLandscape(false) }
            UIApplication.shared.isIdleTimerDisabled = id != nil      // 单看时不自动锁屏
        }
        .sheet(isPresented: $showSettings) { SettingsSheet(store: store) }
    }

    private func mode(_ c: CameraItem) -> CameraTile.Mode {
        guard let f = store.focused else { return .list }
        return f === c ? .focus : .hidden
    }

    @ViewBuilder private var header: some View {
        if let c = store.focused {
            FocusHeader(camera: c, landscape: landscape, back: back) { setLandscape(!landscape) }
        } else {
            if air.present { AirRow(air: air) }
        }
    }

    private var settingsButton: some View {
        Button { showSettings = true } label: {
            Label("设置", systemImage: "slider.horizontal.3")
                .font(.footnote)
                .foregroundStyle(.white.opacity(0.6))
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// 横屏时先回竖屏，竖屏时回列表
    private func back() {
        if landscape { setLandscape(false) } else { store.closeFocus() }
    }

    private func setLandscape(_ on: Bool) {
        guard landscape != on else { return }
        landscape = on
        showControls = true
        AppDelegate.rotate(landscape: on)
    }

    private func consume(_ t: OpenRequest.Target?) {
        guard let t else { return }
        showSettings = false
        if store.handle(t) {
            request.target = nil
            setLandscape(false)
        }
    }

    @ViewBuilder private var emptyState: some View {
        VStack(spacing: 14) {
            if store.loaded || store.timedOut {
                Image(systemName: "video.slash").font(.system(size: 40)).foregroundStyle(.secondary)
                Text("没有读到摄像头").font(.headline)
                Text(store.authorization == "未允许"
                     ? "到系统设置里打开看家的「家庭」开关"
                     : "确认签名时带上了 HomeKit 权限，并且苹果家庭里有摄像头")
                    .font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center)
                Button("打开系统设置") {
                    if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(.black)
            } else {
                ProgressView().controlSize(.large)
                Text("正在读取苹果家庭").foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 30)
        .padding(.vertical, 120)
    }
}

struct FocusHeader: View {
    @ObservedObject var camera: CameraItem
    let landscape: Bool
    let back: () -> Void
    let rotate: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            RoundButton(symbol: "chevron.left", label: "返回", action: back)
            NameTag(camera: camera)
            Spacer()
            if camera.canHear && camera.state == .live {
                RoundButton(symbol: camera.sound ? "speaker.wave.2.fill" : "speaker.slash.fill",
                            label: camera.sound ? "关闭声音" : "打开声音") { camera.setSound(!camera.sound) }
            }
            RoundButton(symbol: landscape ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                        label: landscape ? "回到竖屏" : "横屏", action: rotate)
        }
    }
}

/// 一个摄像头的格子。单看时：双指放大、拖动，双击放大 / 还原，放大后画面可以铺满整个屏幕
struct CameraTile: View {
    enum Mode { case list, focus, hidden }

    @ObservedObject var camera: CameraItem
    let mode: Mode
    let area: CGSize
    let open: () -> Void
    let back: () -> Void
    let tap: () -> Void

    @State private var scale: CGFloat = 1
    @State private var offset: CGSize = .zero
    // 手势开始时的状态
    @State private var baseScale: CGFloat = 1
    @State private var baseOffset: CGSize = .zero
    @State private var anchor: CGPoint = .zero
    @State private var pinching = false
    @State private var drag: CGSize = .zero

    private let ratio: CGFloat = 16 / 9
    private var cardWidth: CGFloat { max(1, area.width - 20) }

    /// 画面本身的大小（隐藏时保持列表大小，不缩成 0）
    private var video: CGSize {
        guard mode == .focus else { return CGSize(width: cardWidth, height: cardWidth / ratio) }
        return area.width / area.height > ratio ? CGSize(width: area.height * ratio, height: area.height)
                                                : CGSize(width: area.width, height: area.width / ratio)
    }

    /// 格子占的位置
    private var tile: CGSize {
        switch mode {
        case .list: return video
        case .focus: return area
        case .hidden: return CGSize(width: cardWidth, height: 0)
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: mode == .list ? 18 : 0, style: .continuous)
        ZStack {
            Color.white.opacity(mode == .list ? 0.07 : 0)
            CameraVideo(camera: camera)
                .frame(width: video.width, height: video.height)
                .scaleEffect(scale)
                .offset(offset)
            if camera.state == .connecting && !camera.hasPicture { ProgressView() }
            Color.clear
                .contentShape(Rectangle())
                .onTapGesture(count: 2) { p in
                    guard mode == .focus else { return }
                    withAnimation(.snappy) { doubleTap(p) }
                }
                .onTapGesture { if mode == .list { open() } else { tap() } }
                .gesture(zoom, including: mode == .focus ? .all : .subviews)
            if camera.state == .failed {
                Button { camera.retry() } label: {
                    Label("重新连接", systemImage: "arrow.clockwise")
                        .font(.subheadline.weight(.semibold))
                        .padding(.horizontal, 18).padding(.vertical, 12)
                        .glassCapsule()
                }
                .buttonStyle(.plain)
            }
        }
        .frame(width: tile.width, height: tile.height)
        .overlay(alignment: .bottomLeading) { if mode == .list { NameTag(camera: camera).padding(10) } }
        .clipShape(shape)
        .opacity(mode == .hidden ? 0 : 1)
        .allowsHitTesting(mode != .hidden)
        .accessibilityHidden(mode == .hidden)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(camera.name)
        .accessibilityAction { if mode == .list { open() } }
        .onChange(of: mode) { _, _ in reset() }
        .onChange(of: area) { _, _ in reset() }
    }

    private var zoom: some Gesture {
        MagnifyGesture()
            .onChanged { g in
                if !pinching {
                    pinching = true
                    anchor = CGPoint(x: (g.startAnchor.x - 0.5) * area.width, y: (g.startAnchor.y - 0.5) * area.height)
                }
                update(baseScale * g.magnification)
            }
            .onEnded { _ in
                pinching = false
                baseScale = scale
                baseOffset = CGSize(width: offset.width - drag.width, height: offset.height - drag.height)
            }
            .simultaneously(with: DragGesture(minimumDistance: 8)
                .onChanged { g in
                    guard scale > 1 || pinching else { return }
                    drag = g.translation
                    update(scale)
                }
                .onEnded { g in
                    // 没放大时，从屏幕左边往右划就是返回
                    if scale == 1, !pinching, g.startLocation.x < 40, g.translation.width > 80 { back(); return }
                    let k = scale / baseScale
                    baseOffset = CGSize(width: anchor.x - (anchor.x - offset.width) / k,
                                        height: anchor.y - (anchor.y - offset.height) / k)
                    drag = .zero
                })
    }

    /// 以手指捏的位置为中心缩放，再加上拖动的距离
    private func update(_ s: CGFloat) {
        scale = min(max(s, 1), 8)
        let k = scale / baseScale
        place(CGSize(width: anchor.x - (anchor.x - baseOffset.width) * k + drag.width,
                     height: anchor.y - (anchor.y - baseOffset.height) * k + drag.height))
    }

    /// 不让画面跑出屏幕
    private func place(_ o: CGSize) {
        let mx = max(0, (video.width * scale - area.width) / 2)
        let my = max(0, (video.height * scale - area.height) / 2)
        offset = CGSize(width: min(max(o.width, -mx), mx), height: min(max(o.height, -my), my))
    }

    private func doubleTap(_ p: CGPoint) {
        if scale > 1 { reset(); return }
        anchor = CGPoint(x: p.x - area.width / 2, y: p.y - area.height / 2)
        update(3)
        baseScale = scale
        baseOffset = offset
    }

    private func reset() {
        scale = 1; baseScale = 1
        offset = .zero; baseOffset = .zero; drag = .zero
        anchor = .zero; pinching = false
    }
}

struct NameTag: View {
    @ObservedObject var camera: CameraItem

    var body: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(camera.state == .live ? Look.live : camera.state == .failed ? Look.warn : Color.gray)
                .frame(width: 7, height: 7)
            Text(camera.name).fontWeight(.semibold)
            if camera.state == .connecting { Text("连接中").foregroundStyle(.white.opacity(0.75)) }
            if camera.state == .failed { Text("连不上").foregroundStyle(Look.warn) }
        }
        .font(.footnote)
        .foregroundStyle(.white)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Color.black.opacity(0.55), in: Capsule())
    }
}

struct SettingsSheet: View {
    @ObservedObject var store: CameraStore
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            List {
                Section("摄像头顺序") {
                    ForEach(store.cameras) { Text($0.name) }
                        .onMove { store.move(from: $0, to: $1) }
                }
                Section {
                    LabeledContent("签名", value: CameraStore.profileInfo)
                    LabeledContent("家庭权限", value: store.authorization)
                    Button(copied ? "已复制" : "复制检测结果") {
                        UIPasteboard.general.string = store.report
                        copied = true
                    }
                } header: { Text("检测") } footer: { Text("看家 \(CameraStore.version)") }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
        }
        .preferredColorScheme(.dark)
        .presentationDetents([.medium, .large])
    }
}
