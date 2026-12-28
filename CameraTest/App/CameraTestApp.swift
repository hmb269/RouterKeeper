import SwiftUI
import HomeKit

@main
struct CameraTestApp: App {
    @StateObject private var store = HomeStore()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            ContentView(store: store)
                .preferredColorScheme(.dark)
                .onAppear { store.start() }
                .onChange(of: phase) { _, new in
                    if new == .active { store.resume() }
                    if new == .background { store.pause() }
                }
        }
    }
}

/// 读取苹果家庭，找出所有摄像头
final class HomeStore: NSObject, ObservableObject, HMHomeManagerDelegate {
    @Published var cameras: [CameraItem] = []
    @Published var loaded = false
    @Published var timedOut = false
    @Published var homeCount = 0
    @Published var accessoryCount = 0
    @Published var authorization = "等待系统回应"

    private var manager: HMHomeManager?
    private var active = true

    func start() {
        guard manager == nil else { return }
        let m = HMHomeManager()
        m.delegate = self
        manager = m
        updateAuthorization(m.authorizationStatus)
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            guard let self, !self.loaded else { return }
            self.timedOut = true
        }
    }

    func resume() {
        active = true
        cameras.forEach { $0.start() }
    }

    func pause() {
        active = false
        cameras.forEach { $0.stop() }
    }

    func homeManagerDidUpdateHomes(_ manager: HMHomeManager) {
        updateAuthorization(manager.authorizationStatus)
        reload(manager)
    }

    func homeManager(_ manager: HMHomeManager, didUpdate status: HMHomeManagerAuthorizationStatus) {
        updateAuthorization(status)
        reload(manager)
    }

    private func reload(_ manager: HMHomeManager) {
        let homes = manager.homes
        homeCount = homes.count
        accessoryCount = homes.reduce(0) { $0 + $1.accessories.count }
        loaded = true

        var items: [CameraItem] = []
        for home in homes {
            for accessory in home.accessories {
                for (index, profile) in (accessory.cameraProfiles ?? []).enumerated() {
                    let id = "\(accessory.uniqueIdentifier.uuidString)-\(index)"
                    if let old = cameras.first(where: { $0.id == id && $0.profile === profile }) {
                        items.append(old)
                    } else {
                        items.append(CameraItem(
                            id: id, name: accessory.name,
                            room: accessory.room?.name ?? home.name,
                            accessory: accessory, profile: profile))
                    }
                }
            }
        }
        for old in cameras where !items.contains(where: { $0 === old }) { old.stop() }
        cameras = items
        if active { items.forEach { $0.start() } }
    }

    private func updateAuthorization(_ s: HMHomeManagerAuthorizationStatus) {
        if s.contains(.authorized) { authorization = "已允许" }
        else if s.contains(.restricted) { authorization = "系统限制" }
        else if s.contains(.determined) { authorization = "未允许" }
        else { authorization = "还没询问" }
    }

    /// 看重签后的描述文件里有没有 HomeKit 权限
    static let profileInfo: String = {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return "没找到描述文件" }
        return data.range(of: Data("com.apple.developer.homekit".utf8)) != nil ? "包含 HomeKit" : "不包含 HomeKit"
    }()

    var report: String {
        var lines = [
            "摄像头测试 0.1 / iOS \(UIDevice.current.systemVersion)",
            "签名描述文件：\(Self.profileInfo)",
            "家庭权限：\(authorization)",
            "家庭 \(homeCount) 个，配件 \(accessoryCount) 个，摄像头 \(cameras.count) 个"
        ]
        lines += cameras.map { "\($0.name)（\($0.room)）：\($0.status)" }
        return lines.joined(separator: "\n")
    }
}

/// 一个摄像头：先取截图垫底，再拉实时画面
final class CameraItem: NSObject, ObservableObject, Identifiable,
                        HMCameraStreamControlDelegate, HMCameraSnapshotControlDelegate {
    let id: String
    let name: String
    let room: String
    let profile: HMCameraProfile
    private let accessory: HMAccessory

    @Published var source: HMCameraSource?
    @Published var status = "准备中"
    @Published var failed = false
    private var began = Date()
    private var wanted = false

    init(id: String, name: String, room: String, accessory: HMAccessory, profile: HMCameraProfile) {
        self.id = id
        self.name = name
        self.room = room
        self.accessory = accessory
        self.profile = profile
        super.init()
        profile.streamControl?.delegate = self
        profile.snapshotControl?.delegate = self
    }

    func start() {
        guard !wanted else { return }
        wanted = true
        failed = false
        began = Date()
        profile.snapshotControl?.takeSnapshot()
        guard let control = profile.streamControl else {
            status = "不支持实时画面"
            failed = true
            return
        }
        status = accessory.isReachable ? "连接中…" : "连接中…（家庭显示未响应）"
        control.startStream()
    }

    func stop() {
        guard wanted else { return }
        wanted = false
        profile.streamControl?.stopStream()
        status = "已暂停"
    }

    func retry() {
        stop()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.start() }
    }

    func cameraStreamControlDidStartStream(_ control: HMCameraStreamControl) {
        guard wanted else { control.stopStream(); return }
        control.cameraStream?.updateAudioStreamSetting(.muted) { _ in }
        source = control.cameraStream
        failed = false
        status = String(format: "实时 · %.1f 秒连上", Date().timeIntervalSince(began))
    }

    func cameraStreamControl(_ control: HMCameraStreamControl, didStopStreamWithError error: Error?) {
        guard wanted else { return }
        wanted = false
        failed = true
        if let e = error as NSError? {
            status = "断开：\(e.localizedDescription)（\(e.code)）"
        } else {
            status = "已断开"
        }
    }

    func cameraSnapshotControl(_ control: HMCameraSnapshotControl,
                               didTake snapshot: HMCameraSnapshot?, error: Error?) {
        // 实时画面还没来时，先用截图垫着
        if let snapshot, !(source is HMCameraStream) { source = snapshot }
    }
}

struct CameraVideo: UIViewRepresentable {
    let source: HMCameraSource?

    func makeUIView(context: Context) -> HMCameraView {
        let v = HMCameraView()
        v.clipsToBounds = true
        return v
    }

    func updateUIView(_ v: HMCameraView, context: Context) {
        if v.cameraSource !== source { v.cameraSource = source }
    }
}

struct CameraCard: View {
    @ObservedObject var camera: CameraItem

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ZStack {
                Color(white: 0.12)
                CameraVideo(source: camera.source)
                if camera.source == nil && !camera.failed { ProgressView() }
            }
            .aspectRatio(16 / 9, contentMode: .fit)
            .clipShape(RoundedRectangle(cornerRadius: 14))

            HStack(alignment: .firstTextBaseline) {
                Text(camera.name).font(.headline)
                Text(camera.status)
                    .font(.subheadline)
                    .foregroundStyle(camera.failed ? Color.orange : Color.secondary)
                Spacer()
                if camera.failed { Button("重试") { camera.retry() } }
            }
            .padding(.horizontal, 4)
        }
    }
}

struct ContentView: View {
    @ObservedObject var store: HomeStore
    @State private var copied = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    ForEach(store.cameras) { CameraCard(camera: $0) }
                    if store.cameras.isEmpty { emptyState }
                    diagnostics
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 24)
            }
            .navigationTitle("我的摄像头")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    @ViewBuilder private var emptyState: some View {
        VStack(spacing: 12) {
            if store.loaded || store.timedOut {
                Image(systemName: "video.slash").font(.largeTitle)
                Text("没有读到摄像头").font(.headline)
                Text("把下面的检测结果复制发给 Claude")
                    .font(.subheadline).foregroundStyle(.secondary)
                Button("打开系统设置") {
                    if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
                }
            } else {
                ProgressView()
                Text("正在读取苹果家庭，弹窗请点「允许」")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 60)
    }

    private var diagnostics: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("检测结果").font(.headline)
            Text("签名描述文件：\(HomeStore.profileInfo)")
            Text("家庭权限：\(store.authorization)")
            Text("家庭 \(store.homeCount) 个，配件 \(store.accessoryCount) 个，摄像头 \(store.cameras.count) 个")
            Button(copied ? "已复制" : "复制检测结果") {
                UIPasteboard.general.string = store.report
                copied = true
            }
            .padding(.top, 4)
        }
        .font(.subheadline)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Color(white: 0.12), in: RoundedRectangle(cornerRadius: 14))
    }
}
