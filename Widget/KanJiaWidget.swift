import SwiftUI
import WidgetKit

struct Entry: TimelineEntry { let date: Date }

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now) }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry(date: .now)) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(date: .now)], policy: .never))
    }
}

struct KanJiaWidgetView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        content
            .widgetURL(URL(string: "kanjia://all"))
            .containerBackground(for: .widget) {
                LinearGradient(colors: [Color(red: 0.08, green: 0.30, blue: 0.36), Color(red: 0.03, green: 0.05, blue: 0.14)],
                               startPoint: .topLeading, endPoint: .bottomTrailing)
            }
    }

    @ViewBuilder private var content: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                Image(systemName: "video.fill").font(.title2)
            }
        case .accessoryInline:
            Label("看摄像头", systemImage: "video.fill")
        case .accessoryRectangular:
            HStack(spacing: 8) {
                Image(systemName: "video.fill").font(.title2)
                Text("看摄像头").font(.headline)
                Spacer(minLength: 0)
            }
        default:
            VStack(alignment: .leading) {
                Image(systemName: "video.fill")
                    .font(.system(size: 34, weight: .semibold))
                    .foregroundStyle(Color(red: 0.40, green: 0.88, blue: 0.88))
                Spacer()
                Text("看家").font(.title2.weight(.bold))
                Text("点一下看实时画面").font(.caption).foregroundStyle(.white.opacity(0.75))
            }
            .foregroundStyle(.white)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }
}

@main
struct KanJiaWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "KanJiaWidget", provider: Provider()) { _ in KanJiaWidgetView() }
            .configurationDisplayName("看摄像头")
            .description("点一下打开看家，直接看所有摄像头")
            .supportedFamilies([.systemSmall, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}
