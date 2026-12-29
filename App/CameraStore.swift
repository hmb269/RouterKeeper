import HomeKit
import SwiftUI

/// 读取苹果家庭，管理所有摄像头的播放
final class CameraStore: NSObject, ObservableObject, HMHomeManagerDelegate {
    @Published private(set) var cameras: [CameraItem] = []
    @Published private(set) var loaded = false
    @Published private(set) var timedOut = false
    @Published private(set) var authorization = "等待系统回应"
    @Published private(set) var focused: CameraItem?

    let air = AirStore()
    private var manager: HMHomeManager?
    private var homeCount = 0
    private var active = true
    /// 从快捷指令直达某一个时，先只拉这一路，返回后再拉其他的
    private var onlyFocused = false
    private var order: [String] = UserDefaults.standard.stringArray(forKey: "cameraOrder") ?? []

    func begin() {
        guard manager == nil, !loaded else { return }
        #if targetEnvironment(simulator)
        cameras = ["玉林停车", "玉林客厅", "玉林厨房"].map { CameraItem(id: $0, name: $0, room: "客厅", profile: nil) }
        loaded = true
        air.demo()
        syncStreams()
        if let name = UserDefaults.standard.string(forKey: "open") { OpenRequest.shared.target = .camera(id: nil, name: name) }
        if UserDefaults.standard.bool(forKey: "cycle") { selfTest() }
        #else
        let m = HMHomeManager()
        m.delegate = self
        manager = m
        updateAuthorization(m.authorizationStatus)
        DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in
            guard let self, !self.loaded else { return }
            self.timedOut = true
        }
        #endif
    }

    #if targetEnvironment(simulator)
    /// 编译时自动检查：每个都点进去再退出两遍，画面应该都还在
    private func selfTest() {
        var t = 1.0
        for _ in 0..<2 {
            for c in cameras {
                DispatchQueue.main.asyncAfter(deadline: .now() + t) { self.open(c) }
                DispatchQueue.main.asyncAfter(deadline: .now() + t + 0.8) { self.closeFocus() }
                t += 1.6
            }
        }
    }
    #endif

    func setActive(_ on: Bool) {
        active = on
        syncStreams()
        air.setActive(on)
    }

    // MARK: 单看一个

    func open(_ camera: CameraItem, only: Bool = false) {
        if let old = focused, old !== camera { old.setSound(false) }
        onlyFocused = only
        focused = camera
        syncStreams()
    }

    func closeFocus() {
        focused?.setSound(false)
        focused = nil
        onlyFocused = false
        syncStreams()
    }

    /// 处理快捷指令 / 小组件 / 链接。返回 false 表示摄像头还没读到，留着等会儿再处理
    func handle(_ target: OpenRequest.Target) -> Bool {
        switch target {
        case .all:
            closeFocus()
            return true
        case .camera(let id, let name):
            let hit = cameras.first { $0.id == id } ?? cameras.first { name != nil && $0.name == name }
            if let hit { open(hit, only: true); return true }
            return loaded && !cameras.isEmpty
        }
    }

    /// 要直达某一个时先别急着把其他几路都拉起来
    private func syncStreams() {
        var focus: CameraItem?
        if onlyFocused { focus = focused }
        for c in cameras {
            if active && (focus == nil || focus === c) { c.start() } else { c.stop() }
        }
    }

    // MARK: 顺序

    func move(from: IndexSet, to: Int) {
        cameras.move(fromOffsets: from, toOffset: to)
        order = cameras.map(\.id)
        UserDefaults.standard.set(order, forKey: "cameraOrder")
        remember()
    }

    private func remember() {
        KnownCameras.save(cameras.map { KnownCamera(id: $0.id, name: $0.name) })
    }

    // MARK: 苹果家庭

    func homeManagerDidUpdateHomes(_ manager: HMHomeManager) {
        updateAuthorization(manager.authorizationStatus)
        reload(manager)
    }

    func homeManager(_ manager: HMHomeManager, didUpdate status: HMHomeManagerAuthorizationStatus) {
        updateAuthorization(status)
        reload(manager)
    }

    private func reload(_ manager: HMHomeManager) {
        homeCount = manager.homes.count
        var items: [CameraItem] = []
        for home in manager.homes {
            for accessory in home.accessories {
                for (i, profile) in (accessory.cameraProfiles ?? []).enumerated() {
                    let id = accessory.uniqueIdentifier.uuidString + (i == 0 ? "" : "-\(i)")
                    if let old = cameras.first(where: { $0.id == id && $0.profile === profile }) {
                        old.name = accessory.name
                        items.append(old)
                    } else {
                        items.append(CameraItem(id: id, name: accessory.name,
                                                room: accessory.room?.name ?? home.name, profile: profile))
                    }
                }
            }
        }
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        items = items.enumerated().sorted {
            (rank[$0.element.id] ?? 1000 + $0.offset) < (rank[$1.element.id] ?? 1000 + $1.offset)
        }.map(\.element)

        for old in cameras where !items.contains(where: { $0 === old }) { old.stop() }
        if let f = focused, !items.contains(where: { $0 === f }) {
            focused = items.first { $0.id == f.id }
        }
        cameras = items
        loaded = true
        if !items.isEmpty { remember() }

        // 冷启动直达：先跳转再开播，省得其他几路抢带宽
        if let t = OpenRequest.shared.target, handle(t) { OpenRequest.shared.target = nil } else { syncStreams() }
        air.attach(manager.homes)
    }

    private func updateAuthorization(_ s: HMHomeManagerAuthorizationStatus) {
        if s.contains(.authorized) { authorization = "已允许" }
        else if s.contains(.restricted) { authorization = "系统限制" }
        else if s.contains(.determined) { authorization = "未允许" }
        else { authorization = "还没询问" }
    }

    static let profileInfo: String = {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return "没找到描述文件" }
        return data.range(of: Data("com.apple.developer.homekit".utf8)) != nil ? "包含 HomeKit" : "不包含 HomeKit"
    }()

    static var version: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "" }

    var report: String {
        (["看家 \(Self.version) / iOS \(UIDevice.current.systemVersion)",
          "签名：\(Self.profileInfo)", "家庭权限：\(authorization)",
          "家庭 \(homeCount) 个，摄像头 \(cameras.count) 个"]
         + cameras.map { "\($0.name)：\($0.detail)" }
         + ["空气：\(air.detail) " + air.readings.map(\.text).joined(separator: " · ")]).joined(separator: "\n")
    }
}

/// 一个摄像头：先取截图垫底，再拉实时画面；断了自动重连两次
final class CameraItem: NSObject, ObservableObject, Identifiable,
                        HMCameraStreamControlDelegate, HMCameraSnapshotControlDelegate {
    enum State { case idle, connecting, live, failed }

    let id: String
    let room: String
    let profile: HMCameraProfile?
    /// 每个摄像头只有一个播放视图，一直待在自己的格子里，不搬动
    let view = HMCameraView()

    @Published var name: String
    @Published private(set) var state: State = .idle
    @Published private(set) var hasPicture = false
    @Published private(set) var sound = false
    @Published private(set) var detail = "未开始"

    private var wanted = false
    private var retries = 0
    private var began = Date()
    private var attempt = 0

    var canHear: Bool { profile?.microphoneControl != nil }

    init(id: String, name: String, room: String, profile: HMCameraProfile?) {
        self.id = id
        self.name = name
        self.room = room
        self.profile = profile
        super.init()
        view.isUserInteractionEnabled = false
        view.clipsToBounds = true
        #if targetEnvironment(simulator)
        view.backgroundColor = ["玉林停车": .systemIndigo, "玉林客厅": .systemOrange][name] ?? .systemGreen
        #endif
        profile?.streamControl?.delegate = self
        profile?.snapshotControl?.delegate = self
    }

    func start() {
        guard !wanted else { return }
        wanted = true
        retries = 0
        connect()
    }

    func stop() {
        guard wanted || state != .idle else { return }
        wanted = false
        attempt += 1
        profile?.streamControl?.stopStream()
        clearPicture()
        sound = false
        state = .idle
        detail = "已暂停"
    }

    func retry() {
        stop()
        start()
    }

    private func connect() {
        guard wanted else { return }
        guard let control = profile?.streamControl else {
            #if targetEnvironment(simulator)
            state = .live
            #else
            fail("不支持实时画面")
            #endif
            return
        }
        attempt += 1
        let mine = attempt
        state = .connecting
        detail = "连接中"
        // 上一次还没停干净就等一下再开
        if control.streamState == .stopping {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in
                guard let self, self.attempt == mine else { return }
                self.connect()
            }
            return
        }
        began = Date()
        if !hasPicture { profile?.snapshotControl?.takeSnapshot() }
        control.startStream()
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
            guard let self, self.attempt == mine, self.state == .connecting else { return }
            control.stopStream()
            self.lost("20 秒没连上")
        }
    }

    private func lost(_ why: String) {
        guard wanted else { return }
        attempt += 1
        clearPicture()
        sound = false
        guard retries < 2 else { fail(why); return }
        retries += 1
        state = .connecting
        detail = "\(why)，第 \(retries) 次重连"
        let mine = attempt
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self, self.attempt == mine else { return }
            self.connect()
        }
    }

    private func fail(_ why: String) {
        state = .failed
        detail = why
    }

    private func clearPicture() {
        view.cameraSource = nil
        hasPicture = false
    }

    func setSound(_ on: Bool) {
        guard sound != on, let stream = profile?.streamControl?.cameraStream else { return }
        sound = on
        stream.updateAudioStreamSetting(on ? .incomingAudioAllowed : .muted) { [weak self] error in
            guard error != nil else { return }
            DispatchQueue.main.async { self?.sound = !on }
        }
    }

    func cameraStreamControlDidStartStream(_ control: HMCameraStreamControl) {
        guard wanted else { control.stopStream(); return }
        control.cameraStream?.updateAudioStreamSetting(.muted) { _ in }
        view.cameraSource = control.cameraStream
        hasPicture = true
        retries = 0
        state = .live
        detail = String(format: "实时，%.1f 秒连上", Date().timeIntervalSince(began))
    }

    func cameraStreamControl(_ control: HMCameraStreamControl, didStopStreamWithError error: Error?) {
        // 忽略上一次停播迟到的通知
        guard wanted, control.streamState == .notStreaming || control.streamState == .stopping,
              state == .live || error != nil else { return }
        if let e = error as NSError? { lost("\(e.localizedDescription)（\(e.code)）") } else { lost("画面断开") }
    }

    func cameraSnapshotControl(_ control: HMCameraSnapshotControl,
                               didTake snapshot: HMCameraSnapshot?, error: Error?) {
        guard let snapshot, wanted, state != .live else { return }
        view.cameraSource = snapshot
        hasPicture = true
    }
}
