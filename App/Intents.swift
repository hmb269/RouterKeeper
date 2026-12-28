import AppIntents

struct OpenAllCamerasIntent: AppIntent {
    static var title: LocalizedStringResource = "打开全部摄像头"
    static var description = IntentDescription("打开看家，直接显示所有摄像头的实时画面")
    static var openAppWhenRun = true

    func perform() async throws -> some IntentResult {
        await MainActor.run { OpenRequest.shared.target = .all }
        return .result()
    }
}

struct OpenCameraIntent: AppIntent {
    static var title: LocalizedStringResource = "看某个摄像头"
    static var description = IntentDescription("打开看家，直接显示选定的摄像头，竖屏，可双指放大")
    static var openAppWhenRun = true

    @Parameter(title: "摄像头") var camera: CameraEntity

    static var parameterSummary: some ParameterSummary { Summary("看\(\.$camera)") }

    func perform() async throws -> some IntentResult {
        let id = camera.id, name = camera.name
        await MainActor.run { OpenRequest.shared.target = .camera(id: id, name: name) }
        return .result()
    }
}

struct CameraEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "摄像头"
    static var defaultQuery = CameraQuery()
    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct CameraQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [CameraEntity] {
        KnownCameras.load().filter { identifiers.contains($0.id) }.map { CameraEntity(id: $0.id, name: $0.name) }
    }

    func suggestedEntities() async throws -> [CameraEntity] {
        KnownCameras.load().map { CameraEntity(id: $0.id, name: $0.name) }
    }
}

struct KanJiaShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: OpenAllCamerasIntent(),
                    phrases: ["打开\(.applicationName)摄像头", "用\(.applicationName)看摄像头"],
                    shortTitle: "全部摄像头", systemImageName: "video.fill")
        AppShortcut(intent: OpenCameraIntent(),
                    phrases: ["用\(.applicationName)看\(\.$camera)", "打开\(.applicationName)\(\.$camera)"],
                    shortTitle: "看某个摄像头", systemImageName: "web.camera.fill")
    }
}

/// 上次读到的摄像头名单，给快捷指令选择用
struct KnownCamera: Codable, Equatable {
    let id: String
    let name: String
}

enum KnownCameras {
    static func load() -> [KnownCamera] {
        guard let d = UserDefaults.standard.data(forKey: "knownCameras") else { return [] }
        return (try? JSONDecoder().decode([KnownCamera].self, from: d)) ?? []
    }

    static func save(_ list: [KnownCamera]) {
        guard list != load(), let d = try? JSONEncoder().encode(list) else { return }
        UserDefaults.standard.set(d, forKey: "knownCameras")
        KanJiaShortcuts.updateAppShortcutParameters()
    }
}
