import SwiftUI
import PhotosUI
import UIKit

// MARK: - 家庭看板 · 相册

/// 一张照片在看板上的显示方式。fit: cover 填满（会裁掉一点）/ contain 完整显示；z 放大倍数；x/y 对准位置 0–100
struct BoardPhoto: Codable, Hashable, Identifiable {
    var id: String
    var w: Int
    var h: Int
    var fit: String
    var z: Double
    var x: Double
    var y: Double

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        w = Int((try? c.decode(Double.self, forKey: .w)) ?? 0)
        h = Int((try? c.decode(Double.self, forKey: .h)) ?? 0)
        fit = (try? c.decode(String.self, forKey: .fit)) ?? "cover"
        z = (try? c.decode(Double.self, forKey: .z)) ?? 1
        x = (try? c.decode(Double.self, forKey: .x)) ?? 50
        y = (try? c.decode(Double.self, forKey: .y)) ?? 50
    }

    var dict: [String: Any] { ["id": id, "fit": fit, "z": z, "x": x, "y": y] }
    var key: String { "\(id)\(fit)\(z)\(x)\(y)" }
}

/// 看板上中间那张卡片的大小（宽 / 高），预览按这个比例画
let boardTileAspect: CGFloat = 270.0 / 234.0

struct BoardPhotoAddResp: Decodable { var id: String; var n: Int }
struct BoardOK: Decodable {}

enum BoardPhotoTool {
    /// 缩到长边 maxSide，转成 JPEG（顺便把方向摆正）
    static func jpeg(_ img: UIImage, maxSide: CGFloat, q: CGFloat) -> (Data, Int, Int)? {
        let s = img.size
        guard s.width > 0, s.height > 0 else { return nil }
        let k = min(1, maxSide / max(s.width, s.height))
        let size = CGSize(width: (s.width * k).rounded(), height: (s.height * k).rounded())
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let out = UIGraphicsImageRenderer(size: size, format: fmt).image { _ in
            img.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let d = out.jpegData(compressionQuality: q) else { return nil }
        return (d, Int(size.width), Int(size.height))
    }

    static func url(host: String, key: String, id: String, thumb: Bool) -> URL? {
        let h = host.trimmingCharacters(in: .whitespaces)
        guard !h.isEmpty else { return nil }
        return URL(string: "http://\(h):\(RouterAPI.lanPort)/board/photo?id=\(id)&k=\(key)" + (thumb ? "&s=t" : ""))
    }
}

/// 按看板同样的算法摆照片：先按 fit 算出基准比例，再乘放大倍数，按 x/y 百分比对齐
struct BoardPhotoFrame: View {
    let image: UIImage?
    let p: BoardPhoto

    var body: some View {
        GeometryReader { g in
            let tw = g.size.width, th = g.size.height
            let w = CGFloat(max(p.w, 1)), h = CGFloat(max(p.h, 1))
            let base = p.fit == "contain" ? min(tw / w, th / h) : max(tw / w, th / h)
            let k = base * CGFloat(p.z)
            let iw = w * k, ih = h * k
            let ox = (tw - iw) * CGFloat(p.x) / 100
            let oy = (th - ih) * CGFloat(p.y) / 100
            Color.black
                .overlay {
                    if let image, p.fit == "contain" || iw < tw || ih < th {
                        Image(uiImage: image).resizable().scaledToFill()
                            .frame(width: tw, height: th).blur(radius: 18).brightness(-0.25).clipped()
                    }
                }
                .overlay(alignment: .topLeading) {
                    if let image {
                        Image(uiImage: image).resizable()
                            .frame(width: iw, height: ih)
                            .offset(x: ox, y: oy)
                    } else {
                        ProgressView().frame(width: tw, height: th)
                    }
                }
                .frame(width: tw, height: th, alignment: .topLeading)
                .clipped()
        }
    }
}

/// 调一张照片：填满 / 完整、放大、左右上下位置。改了 iPad 上马上跟着变（会切到这张）
struct BoardPhotoEditSheet: View {
    @Binding var photo: BoardPhoto
    let host: String
    let key: String
    var aspect: CGFloat = boardTileAspect
    let index: Int
    let count: Int
    var onMove: (Int) -> Void
    var onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var image: UIImage?
    @State private var confirmDel = false
    @State private var dragStart: (Double, Double)?
    @State private var zoomStart: Double?

    /// 手指挪多少，照片就跟着挪多少（换算成 0–100 的位置）
    private func dragGesture(_ box: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 1)
            .onChanged { v in
                if dragStart == nil { dragStart = (photo.x, photo.y) }
                guard let st = dragStart else { return }
                let w = CGFloat(max(photo.w, 1)), h = CGFloat(max(photo.h, 1))
                let base = photo.fit == "contain" ? min(box.width / w, box.height / h) : max(box.width / w, box.height / h)
                let k = base * CGFloat(photo.z)
                let spanX = box.width - w * k, spanY = box.height - h * k
                if abs(spanX) > 1 { photo.x = clamp(st.0 + Double(v.translation.width / spanX * 100)) }
                if abs(spanY) > 1 { photo.y = clamp(st.1 + Double(v.translation.height / spanY * 100)) }
            }
            .onEnded { _ in dragStart = nil }
    }

    private var zoomGesture: some Gesture {
        MagnifyGesture()
            .onChanged { v in
                if zoomStart == nil { zoomStart = photo.z }
                let z = (zoomStart ?? 1) * Double(v.magnification)
                photo.z = (min(3, max(1, z)) * 100).rounded() / 100
            }
            .onEnded { _ in zoomStart = nil }
    }

    private func clamp(_ v: Double) -> Double { (min(100, max(0, v)) * 10).rounded() / 10 }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    GeometryReader { g in
                        BoardPhotoFrame(image: image, p: photo)
                            .contentShape(Rectangle())
                            .highPriorityGesture(dragGesture(g.size).simultaneously(with: zoomGesture))
                    }
                        .aspectRatio(aspect, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
                        .listRowInsets(EdgeInsets(top: 12, leading: 40, bottom: 12, trailing: 40))
                        .listRowBackground(Color.clear)
                } footer: { Text("这就是看板上的样子：一根手指拖动挪位置，两根手指捏合放大缩小。边调边看 iPad，它会切到这张照片跟着变。") }

                Section {
                    Picker("显示方式", selection: $photo.fit) {
                        Text("填满卡片").tag("cover")
                        Text("完整显示").tag("contain")
                    }
                    .pickerStyle(.segmented)
                    VStack(alignment: .leading) {
                        HStack { Text("放大"); Spacer(); Text(String(format: "%.2f 倍", photo.z)).foregroundStyle(.secondary) }
                        Slider(value: $photo.z, in: 1...3, step: 0.05)
                    }
                    VStack(alignment: .leading) {
                        HStack { Text("左右位置"); Spacer(); Text(posText(photo.x, "靠左", "靠右")).foregroundStyle(.secondary) }
                        Slider(value: $photo.x, in: 0...100, step: 1)
                    }
                    VStack(alignment: .leading) {
                        HStack { Text("上下位置"); Spacer(); Text(posText(photo.y, "靠上", "靠下")).foregroundStyle(.secondary) }
                        Slider(value: $photo.y, in: 0...100, step: 1)
                    }
                    Button("恢复默认") {
                        photo.fit = photo.h > photo.w ? "contain" : "cover"
                        photo.z = 1; photo.x = 50; photo.y = 50
                    }
                } footer: {
                    Text("竖拍的照片一般选「完整显示」，空出来的两边用同一张照片的模糊版垫着；想让它铺满就选「填满卡片」，再用上下位置把要看的地方对准。")
                }

                Section {
                    HStack {
                        Button { onMove(-1) } label: { Label("往前放", systemImage: "arrow.left") }
                            .disabled(index == 0)
                        Spacer()
                        Text("第 \(index + 1) / \(count) 张").foregroundStyle(.secondary)
                        Spacer()
                        Button { onMove(1) } label: { Label("往后放", systemImage: "arrow.right") }
                            .disabled(index >= count - 1)
                    }
                    .buttonStyle(.borderless)
                    Button(role: .destructive) { confirmDel = true } label: { Label("从看板删掉这张", systemImage: "trash") }
                }
            }
            .navigationTitle("调整照片")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("好了") { dismiss() } } }
            .confirmationDialog("从看板删掉这张照片？手机相册里的不受影响。", isPresented: $confirmDel, titleVisibility: .visible) {
                Button("删掉", role: .destructive) { onDelete(); dismiss() }
            }
            .task(id: photo.id) { image = nil; await loadImage() }
        }
    }

    private func posText(_ v: Double, _ a: String, _ b: String) -> String {
        if abs(v - 50) < 1 { return "居中" }
        return v < 50 ? a : b
    }

    private func loadImage() async {
        guard image == nil, let u = BoardPhotoTool.url(host: host, key: key, id: photo.id, thumb: false) else { return }
        if let r = try? await URLSession.shared.data(from: u), let img = UIImage(data: r.0) {
            image = img
        }
    }
}

/// 缩略图（从路由器取，只在家里 Wi-Fi 下能看到）
struct BoardPhotoThumb: View {
    let url: URL?
    let p: BoardPhoto

    var body: some View {
        Color.black.opacity(0.3)
            .frame(height: 84)
            .frame(maxWidth: .infinity)
            .overlay {
                AsyncImage(url: url) { phase in
                    if let img = phase.image {
                        img.resizable().scaledToFill()
                    } else if phase.error != nil {
                        Image(systemName: "photo").foregroundStyle(.secondary)
                    } else {
                        ProgressView()
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(alignment: .bottomTrailing) {
                Text(p.fit == "contain" ? "完整" : "填满")
                    .font(.caption2).padding(.horizontal, 6).padding(.vertical, 2)
                    .background(.ultraThinMaterial, in: Capsule())
                    .padding(5)
            }
    }
}
