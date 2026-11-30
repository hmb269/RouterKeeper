import AVFoundation
import SwiftUI
import WidgetKit

/// 任务页的小爱音箱卡片：看状态、开关、打字让它念、按住说话喊话
struct SpeakerCard: View {
    @EnvironmentObject var api: RouterAPI
    @State private var st: SpeakerStatus?
    @State private var hidden = false          // 路由器上没有播报模块 / 路由器端太旧就不显示
    @State private var loading = false
    @State private var message: String?
    @State private var messageOK = true
    @State private var text = ""
    @AppStorage("speakLang") private var lang = ""
    @AppStorage("speakForce") private var force = true      // 不管有没有人都念
    @State private var sending = false
    @StateObject private var rec = VoiceRecorder()
    @FocusState private var focused: Bool

    private let blue = Color(red: 0.45, green: 0.75, blue: 1.0)

    var body: some View {
        if !hidden {
            VStack(alignment: .leading, spacing: 14) {
                header

                if let st, st.loaded {
                    HStack(spacing: 10) {
                        toggleChip(title: "有人才念", symbol: "sensor.fill", on: st.sensor == true) {
                            if st.sensor != true { await send("sensor_on") }
                        }
                        toggleChip(title: "全部都念", symbol: "speaker.wave.3.fill", on: st.sensor == false) {
                            if st.sensor != false { await send("sensor_off") }
                        }
                    }
                    .opacity(st.master == false ? 0.45 : 1)
                    Text(st.master == false
                         ? "总开关关着：短信、微信、自动化都不念。下面自己打字、喊话的照样念。"
                         : (st.sensor == true ? "厨房有人自动打开、没人自动关上。" : "不管有没有人，来消息都念。"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                sayBox

                talkButton

                if let message {
                    Text(message).font(.caption).foregroundStyle(messageOK ? Theme.accent : Theme.down)
                }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassCard(24)
            .task(id: api.connectGeneration) {
                guard api.isConnected else { return }
                while !Task.isCancelled {
                    await load()
                    if hidden { return }
                    try? await Task.sleep(nanoseconds: 60 * 1_000_000_000)
                }
            }
        }
    }

    // MARK: - 头部

    private var header: some View {
        HStack(spacing: 12) {
            GradientIcon(symbol: icon, colors: (color, color.opacity(0.55)), size: 44)
            VStack(alignment: .leading, spacing: 3) {
                Text("小爱音箱").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                Text(st?.summary ?? "读取中…")
                    .font(.title3.weight(.bold))
                    .foregroundStyle(st == nil ? Color.secondary : color)
                    .lineLimit(1).minimumScaleFactor(0.7)
            }
            Spacer()
            if let st, st.loaded, st.master != nil {
                Toggle("", isOn: Binding(get: { st.master != false },
                                         set: { on in Task { await setMaster(on) } }))
                    .labelsHidden()
                    .disabled(loading)
            }
            Button {
                Task { await load(manual: true) }
            } label: {
                Group {
                    if loading { ProgressView() } else { Image(systemName: "arrow.clockwise") }
                }
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(.primary)
                .frame(width: 34, height: 34)
                .glassCapsule()
            }
            .buttonStyle(.plain)
        }
    }

    private var color: Color {
        switch st?.willSpeak {
        case true?: return Theme.up
        case false?: return st?.master != false && st?.sensor == true && st?.loaded == true ? .orange : Color(white: 0.6)
        default: return blue
        }
    }

    private var icon: String {
        switch st?.willSpeak {
        case true?: return "speaker.wave.2.fill"
        case false?: return "speaker.slash.fill"
        default: return "speaker.fill"
        }
    }

    private func toggleChip(title: String, symbol: String, on: Bool, action: @escaping () async -> Void) -> some View {
        Button {
            Task { await action() }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: symbol).font(.subheadline.weight(.bold))
                Text(title).font(.subheadline.weight(.semibold))
            }
            .foregroundStyle(on ? Color.black.opacity(0.85) : .primary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
            .background(on ? AnyShapeStyle(Theme.accent.gradient) : AnyShapeStyle(Color.white.opacity(0.08)),
                        in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(loading)
    }

    // MARK: - 打字让音箱念

    private var sayBox: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                TextField("让音箱念一句话…", text: $text, axis: .vertical)
                    .lineLimit(1...4)
                    .focused($focused)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                Button {
                    Task { await say() }
                } label: {
                    Group {
                        if sending { ProgressView() } else { Image(systemName: "paperplane.fill") }
                    }
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(Color.black.opacity(0.85))
                    .frame(width: 42, height: 42)
                    .background(Theme.accent.gradient, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            HStack(spacing: 8) {
                ForEach(["", "普通话", "粤语"], id: \.self) { v in
                    Button(v.isEmpty ? "默认" : v) { lang = v }
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .foregroundStyle(lang == v ? Color.black.opacity(0.85) : .secondary)
                        .background(lang == v ? AnyShapeStyle(Theme.accent) : AnyShapeStyle(Color.white.opacity(0.07)), in: Capsule())
                        .buttonStyle(.plain)
                }
                Spacer()
                Toggle(isOn: $force) { Text("没人也念").font(.caption) }
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .fixedSize()
            }
        }
    }

    // MARK: - 按住说话

    private var talkButton: some View {
        let active = rec.recording
        return HStack(spacing: 8) {
            Image(systemName: active ? "waveform" : "mic.fill")
                .font(.system(size: 16, weight: .bold))
                .symbolEffect(.variableColor.iterative, isActive: active)
            Text(active ? (rec.cancelHint ? "松开取消" : "松开发送 · \(rec.seconds) 秒") : (sending ? "正在发给音箱…" : "按住说话，喊话到音箱"))
                .font(.subheadline.weight(.semibold))
        }
        .foregroundStyle(active ? (rec.cancelHint ? Color.white : Color.black.opacity(0.85)) : .primary)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 14)
        .background(active ? AnyShapeStyle(rec.cancelHint ? Theme.down.gradient : Theme.accent.gradient)
                           : AnyShapeStyle(Color.white.opacity(0.08)),
                    in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 0)
                .onChanged { g in
                    if !rec.recording && !rec.starting && !sending {
                        focused = false
                        Task { await rec.start() }
                    }
                    rec.cancelHint = g.translation.height < -60       // 往上滑取消
                }
                .onEnded { _ in
                    let cancel = rec.cancelHint
                    rec.cancelHint = false
                    guard let url = rec.stop() else {
                        if let e = rec.error { messageOK = false; message = e }
                        return
                    }
                    if cancel { try? FileManager.default.removeItem(at: url); return }
                    Task { await sendVoice(url) }
                }
        )
        .disabled(sending)
    }

    // MARK: - 请求

    private func load(manual: Bool = false) async {
        if manual { loading = true }
        defer { loading = false }
        do {
            st = try await api.get("speaker.status", as: SpeakerStatus.self)
            if st?.loaded == false { hidden = true }
            if manual { message = nil }
        } catch {
            let m = error.localizedDescription
            if m.contains("不认识的操作") || m.contains("没有 handle_speak") { hidden = true }
            else if manual { messageOK = false; message = m }
        }
    }

    private func send(_ cmd: String) async {
        loading = true
        defer { loading = false }
        do {
            let r = try await api.get("speaker.cmd", ["cmd": cmd], as: SpeakerStatus.self)
            st = r
            messageOK = true
            message = r.result
            WidgetCenter.shared.reloadTimelines(ofKind: "SpeakerWidget")
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }

    private func setMaster(_ on: Bool) async {
        loading = true
        defer { loading = false }
        do {
            let r = try await api.get("speaker.master", ["on": on], as: SpeakerStatus.self)
            st = r
            messageOK = true
            message = r.result
            WidgetCenter.shared.reloadTimelines(ofKind: "SpeakerWidget")
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }

    private func say() async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        sending = true
        defer { sending = false }
        do {
            var d: [String: Any] = ["text": t, "lang": lang]
            if force { d["sensor"] = "off" }
            let r = try await api.get("speaker.say", d, as: MsgResp.self, timeout: 20)
            messageOK = true
            message = r.msg
            text = ""
            focused = false
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }

    private func sendVoice(_ url: URL) async {
        sending = true
        defer { sending = false }
        do {
            messageOK = true
            message = try await SpeakerVoice.send(api: api, url: url, force: force)
        } catch {
            messageOK = false
            message = error.localizedDescription
        }
    }
}

enum SpeakerVoice {
    struct Failure: LocalizedError {
        let errorDescription: String?
        init(_ m: String) { errorDescription = m }
    }

    /// 录音按 4 万字符一段发（单条 MQTT 消息有大小上限），路由器收齐了拼起来播
    @MainActor
    static func send(api: RouterAPI, url: URL, force: Bool) async throws -> String {
        defer { try? FileManager.default.removeItem(at: url) }
        guard let data = try? Data(contentsOf: url), data.count > 1500 else { throw Failure("录得太短了") }
        let b64 = data.base64EncodedString()
        let size = 40_000
        let chunks = stride(from: 0, to: b64.count, by: size).map { i -> String in
            let a = b64.index(b64.startIndex, offsetBy: i)
            let b = b64.index(a, offsetBy: min(size, b64.count - i))
            return String(b64[a..<b])
        }
        guard chunks.count <= 50 else { throw Failure("录音太长了") }
        let id = String(UUID().uuidString.prefix(8)).lowercased()
        var last = ""
        do {
            for (i, c) in chunks.enumerated() {
                var d: [String: Any] = ["id": id, "seq": i + 1, "total": chunks.count, "data": c, "from": "路由管家"]
                if force { d["sensor"] = "off" }
                let r = try await api.get("speaker.voice_part", d, as: MsgResp.self,
                                          timeout: i == chunks.count - 1 ? 45 : 15)
                last = r.msg
            }
        } catch {
            throw Failure("喊话没发出去：" + error.localizedDescription)
        }
        return last.isEmpty ? "已发给音箱" : last
    }
}

/// 按住录音：AAC 单声道 16kHz，一分钟大约 250KB
@MainActor
final class VoiceRecorder: ObservableObject {
    @Published var recording = false
    @Published var starting = false
    @Published var seconds = 0
    @Published var cancelHint = false
    var error: String?

    private var recorder: AVAudioRecorder?
    private var timer: Timer?
    private var url: URL?
    private var stopRequested = false

    func start() async {
        starting = true
        stopRequested = false
        error = nil
        defer { starting = false }
        let granted = await AVAudioApplication.requestRecordPermission()
        guard granted else { error = "没有麦克风权限，到 设置 → 路由管家 里打开"; return }
        guard !stopRequested else { return }          // 弹权限框的时候已经松手了
        do {
            let s = AVAudioSession.sharedInstance()
            try s.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker])
            try s.setActive(true)
            let u = FileManager.default.temporaryDirectory.appendingPathComponent("talk-\(UUID().uuidString.prefix(6)).m4a")
            let r = try AVAudioRecorder(url: u, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 16000,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 32000,
                AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
            ])
            guard r.record(forDuration: 60) else { error = "录不了音"; return }
            recorder = r
            url = u
            seconds = 0
            recording = true
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.recording else { return }
                    self.seconds += 1
                }
            }
        } catch {
            self.error = "录音出错：\(error.localizedDescription)"
        }
    }

    /// 松手：停止并返回录音文件（没在录就返回 nil）
    func stop() -> URL? {
        stopRequested = true
        timer?.invalidate()
        timer = nil
        guard recording, let r = recorder else { return nil }
        r.stop()
        recorder = nil
        recording = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        if seconds < 1 { error = "按住久一点再说"; return nil }
        return url
    }
}
