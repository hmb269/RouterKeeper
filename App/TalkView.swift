import SwiftUI

/// 从小组件点「喊话」进来的全屏界面：一进来就开始录音，说完点发送
struct TalkView: View {
    @EnvironmentObject var api: RouterAPI
    @Environment(\.dismiss) private var dismiss
    @StateObject private var rec = VoiceRecorder()
    @AppStorage("speakForce") private var force = true
    @State private var phase = Phase.recording
    @State private var info = ""
    @State private var pulse = false

    enum Phase { case recording, sending, done, failed }

    var body: some View {
        ZStack {
            AppBackground()
            VStack(spacing: 26) {
                HStack {
                    Button {
                        _ = rec.stop()
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 16, weight: .bold))
                            .frame(width: 40, height: 40)
                            .glassCapsule()
                    }
                    .buttonStyle(.plain)
                    Spacer()
                    Toggle(isOn: $force) { Text("没人也念").font(.footnote) }
                        .toggleStyle(.switch)
                        .fixedSize()
                }
                .padding(.horizontal, 20)

                Spacer()

                Text(title).font(.title2.weight(.bold))
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 30)

                ZStack {
                    Circle()
                        .fill(Theme.accent.opacity(0.18))
                        .frame(width: 230, height: 230)
                        .scaleEffect(pulse && phase == .recording ? 1.12 : 0.9)
                        .animation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true), value: pulse)
                    Button {
                        Task { await finish() }
                    } label: {
                        ZStack {
                            Circle().fill(phase == .failed ? AnyShapeStyle(Theme.down.gradient) : AnyShapeStyle(Theme.accent.gradient))
                            Group {
                                switch phase {
                                case .recording: Image(systemName: "paperplane.fill")
                                case .sending: ProgressView().tint(.black).scaleEffect(1.6)
                                case .done: Image(systemName: "checkmark")
                                case .failed: Image(systemName: "arrow.clockwise")
                                }
                            }
                            .font(.system(size: 54, weight: .bold))
                            .foregroundStyle(Color.black.opacity(0.8))
                        }
                        .frame(width: 168, height: 168)
                    }
                    .buttonStyle(.plain)
                    .disabled(phase == .sending || phase == .done)
                }

                if phase == .recording {
                    Text("\(rec.seconds) 秒")
                        .font(.system(size: 22, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                    Button {
                        if let u = rec.stop() { try? FileManager.default.removeItem(at: u) }
                        dismiss()
                    } label: {
                        Text("取消，不发了")
                            .font(.subheadline.weight(.semibold))
                            .padding(.horizontal, 26).padding(.vertical, 12)
                            .glassCapsule()
                    }
                    .buttonStyle(.plain)
                }

                Spacer()
                Spacer()
            }
            .padding(.top, 12)
        }
        .preferredColorScheme(.dark)
        .task {
            pulse = true
            await rec.start()
            if !rec.recording {
                phase = .failed
                info = rec.error ?? "录不了音"
            }
        }
    }

    private var title: String {
        switch phase {
        case .recording: return "正在录音"
        case .sending: return "正在发给音箱"
        case .done: return "已经发过去了"
        case .failed: return "没发出去"
        }
    }

    private var subtitle: String {
        switch phase {
        case .recording: return "说完点圆按钮发送；不想发了点「取消」。最长 60 秒"
        case .sending: return api.isConnected ? "马上就好" : "正在连路由器…"
        case .done, .failed: return info
        }
    }

    private func finish() async {
        if phase == .failed {          // 重新录一段
            phase = .recording
            info = ""
            await rec.start()
            if !rec.recording { phase = .failed; info = rec.error ?? "录不了音" }
            return
        }
        guard let url = rec.stop() else {
            phase = .failed
            info = rec.error ?? "没录到声音"
            return
        }
        phase = .sending
        // 从小组件刚打开 App 时可能还没连上
        for _ in 0..<30 where !api.isConnected {
            if !api.isConfigured { break }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        do {
            info = try await SpeakerVoice.send(api: api, url: url, force: force)
            phase = .done
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            dismiss()
        } catch {
            info = error.localizedDescription + "\n点按钮重新录"
            phase = .failed
        }
    }
}
