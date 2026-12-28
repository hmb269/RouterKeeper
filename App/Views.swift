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

/// 把摄像头唯一的播放视图放进来；claim 为真的那一处拿到画面
struct CameraVideo: UIViewRepresentable {
    let camera: CameraItem
    let claim: Bool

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
        guard claim, camera.view.superview !== box else { return }
        box.subviews.forEach { $0.removeFromSuperview() }
        box.addSubview(camera.view)
        box.setNeedsLayout()
    }
}

struct RootView: View {
    @ObservedObject var store: CameraStore
    @ObservedObject private var request = OpenRequest.shared
    @State private var showSettings = false

    var body: some View {
        ZStack {
            list
                .opacity(store.fullscreen == nil ? 1 : 0)
                .accessibilityHidden(store.fullscreen != nil)
            if let c = store.fullscreen {
                FullscreenView(camera: c) { store.closeFullscreen() }
                    .id(c.id)
            }
        }
        .background(AppBackground())
        .statusBarHidden(store.fullscreen != nil)
        .persistentSystemOverlays(store.fullscreen == nil ? .automatic : .hidden)
        .onChange(of: request.target) { _, t in consume(t) }
        .onChange(of: store.loaded) { _, _ in consume(request.target) }
        .onChange(of: store.fullscreen?.id, initial: true) { _, id in
            AppDelegate.rotate(landscape: id != nil)
            UIApplication.shared.isIdleTimerDisabled = id != nil      // 全屏看的时候不自动锁屏
        }
        .sheet(isPresented: $showSettings) { SettingsSheet(store: store) }
    }

    private func consume(_ t: OpenRequest.Target?) {
        guard let t else { return }
        showSettings = false
        if store.handle(t) { request.target = nil }
    }

    private var list: some View {
        ScrollView {
            VStack(spacing: 10) {
                HStack {
                    Text("看家").font(.system(size: 28, weight: .bold))
                    Spacer()
                    RoundButton(symbol: "slider.horizontal.3", label: "设置") { showSettings = true }
                }
                .padding(.leading, 6)
                ForEach(store.cameras) { c in
                    CameraCard(camera: c, claim: store.fullscreen !== c) { store.open(c) }
                }
                if store.cameras.isEmpty { emptyState }
            }
            .padding(.horizontal, 10)
            .padding(.bottom, 10)
        }
        .scrollBounceBehavior(.basedOnSize)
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

struct CameraCard: View {
    @ObservedObject var camera: CameraItem
    let claim: Bool
    let open: () -> Void

    private let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)

    var body: some View {
        ZStack {
            Color.white.opacity(0.07)
            CameraVideo(camera: camera, claim: claim)
            if camera.state == .connecting && !camera.hasPicture { ProgressView() }
        }
        .aspectRatio(16 / 9, contentMode: .fit)
        .clipShape(shape)
        .contentShape(shape)
        .onTapGesture(perform: open)
        .overlay(alignment: .bottomLeading) { NameTag(camera: camera).padding(10) }
        .overlay {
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
        .accessibilityElement(children: .contain)
        .accessibilityLabel(camera.name)
        .accessibilityAction { open() }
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

/// 横屏全屏：双指放大、拖动，双击放大 / 还原，单击隐藏按钮
struct FullscreenView: View {
    @ObservedObject var camera: CameraItem
    let close: () -> Void

    @State private var scale: CGFloat = 1
    @State private var baseScale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var baseOffset: CGSize = .zero
    @State private var showControls = true

    var body: some View {
        GeometryReader { geo in
            let fit = fitted(geo.size)
            ZStack {
                Color.black
                CameraVideo(camera: camera, claim: true)
                    .frame(width: fit.width, height: fit.height)
                    .scaleEffect(scale)
                    .offset(offset)
                if camera.state == .connecting && !camera.hasPicture { ProgressView().controlSize(.large) }
                Color.clear
                    .contentShape(Rectangle())
                    .onTapGesture(count: 2) {
                        withAnimation(.snappy) { set(scale > 1 ? 1 : 2.5, .zero, geo.size, fit) }
                        commit()
                    }
                    .onTapGesture { withAnimation(.easeOut(duration: 0.2)) { showControls.toggle() } }
                    .gesture(
                        MagnifyGesture()
                            .onChanged { set(baseScale * $0.magnification, baseOffset, geo.size, fit) }
                            .onEnded { _ in commit() }
                            .simultaneously(with: DragGesture()
                                .onChanged {
                                    guard scale > 1 else { return }
                                    set(scale, CGSize(width: baseOffset.width + $0.translation.width,
                                                      height: baseOffset.height + $0.translation.height), geo.size, fit)
                                }
                                .onEnded { _ in commit() })
                    )
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .ignoresSafeArea()
        .overlay(alignment: .top) { if showControls { controls } }
        .overlay {
            if camera.state == .failed {
                VStack(spacing: 12) {
                    Text("连不上 \(camera.name)").font(.headline)
                    Button("重新连接") { camera.retry() }
                        .buttonStyle(.borderedProminent).foregroundStyle(.black)
                }
            }
        }
    }

    private var controls: some View {
        HStack(spacing: 12) {
            RoundButton(symbol: "xmark", label: "关闭", action: close)
            NameTag(camera: camera)
            Spacer()
            if camera.canHear && camera.state == .live {
                RoundButton(symbol: camera.sound ? "speaker.wave.2.fill" : "speaker.slash.fill",
                            label: camera.sound ? "关闭声音" : "打开声音") { camera.setSound(!camera.sound) }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 14)
    }

    private func fitted(_ s: CGSize) -> CGSize {
        let r: CGFloat = 16 / 9
        guard s.height > 0 else { return s }
        return s.width / s.height > r ? CGSize(width: s.height * r, height: s.height)
                                      : CGSize(width: s.width, height: s.width / r)
    }

    /// 放大 1 到 6 倍，拖动时不让画面跑出屏幕
    private func set(_ s: CGFloat, _ o: CGSize, _ screen: CGSize, _ fit: CGSize) {
        scale = min(max(s, 1), 6)
        let mx = max(0, (fit.width * scale - screen.width) / 2)
        let my = max(0, (fit.height * scale - screen.height) / 2)
        offset = CGSize(width: min(max(o.width, -mx), mx), height: min(max(o.height, -my), my))
    }

    private func commit() {
        baseScale = scale
        baseOffset = offset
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
