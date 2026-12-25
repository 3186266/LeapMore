import AppIntents
import SwiftUI
import UIKit
import WidgetKit

private struct Snapshot: Decodable {
    var vehicle: String? = nil
    var soc: String? = nil
    var range: String? = nil
    var rangeLabel: String? = nil
    var fuel: String? = nil
    var state: String? = nil
    var charging: String? = nil
    var chargeStatus: String? = nil
    var power: String? = nil
    var inside: String? = nil
    var locked: String? = nil
    var odometer: String? = nil
    var updatedAt: String? = nil
    var colorScheme: String? = nil
    var lockAction: String? = nil
    var climateOn: Bool? = nil
    var trunkOpen: Bool? = nil
    var simulated: Bool? = nil
    var canLock: Bool? = nil
    var canControl: Bool? = nil
    var canTrunk: Bool? = nil
    var canFind: Bool? = nil
    var doorState: String? = nil
    var doorOpen: Bool? = nil
    var windowState: String? = nil
    var windowOpen: Bool? = nil
    var controlNote: String? = nil
    var controlAt: Double? = nil
    var opacity: Double? = nil
    /// 直控目标：quick-targets 里的 id（[profileScope, carId, vin]）。
    /// 空串表示拿不到绑定信息，按钮回退到「跳 App 控车」。
    var quickTarget: String? = nil
}
private struct VehicleEntry: TimelineEntry {
    let date: Date
    let value: Snapshot
    let updated: Date?
    var stale: Bool { updated.map { date.timeIntervalSince($0) > 900 } ?? true }
}
private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> VehicleEntry {
        let value = Snapshot(soc: "42%", range: "195 km", state: "已驻车", charging: "未插枪", inside: "24.0℃", locked: "已锁", odometer: "4200 km")
        return VehicleEntry(date: .now, value: value, updated: .now)
    }

    func getSnapshot(in context: Context, completion: @escaping (VehicleEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : read(date: .now))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<VehicleEntry>) -> Void) {
        let now = Date.now
        let entry = read(date: now)
        var entries = [entry]
        // 控车成功徽标只保留三分钟，到点补一个时间线条目把它撤掉，避免长期挂在卡片上。
        if let at = entry.value.controlAt, entry.value.controlNote != nil, at + 181 > now.timeIntervalSince1970 {
            var cleared = entry.value
            cleared.controlNote = nil
            cleared.controlAt = nil
            entries.append(VehicleEntry(date: Date(timeIntervalSince1970: at + 181), value: cleared, updated: entry.updated))
        }
        if let updated = entry.updated, !entry.stale {
            entries.append(VehicleEntry(date: updated.addingTimeInterval(901), value: entry.value, updated: updated))
        }
        completion(Timeline(entries: entries, policy: .never))
    }

    private func read(date: Date) -> VehicleEntry {
        // 三条读取路径：App Group 的 UserDefaults → 共享容器里的 suite plist 文件 → 共享容器里的 json/txt 文件。
        // 主 App 现在是双写（suite + 文件），任何一条通都能拿到快照，不再依赖「两边的 suite 都可用」。
        let prefs = LeapWidgetStorage.defaults
        var value = Snapshot()
        var updated: Date? = nil
        if let data = prefs?.data(forKey: "vehicle-summary"), let decoded = try? JSONDecoder().decode(Snapshot.self, from: data) {
            value = decoded
        }
        updated = prefs?.object(forKey: "vehicle-summary-at") as? Date
        if updated == nil, let dict = LeapWidgetStorage.directSuite() {
            if let data = dict["vehicle-summary"] as? Data, let decoded = try? JSONDecoder().decode(Snapshot.self, from: data) {
                value = decoded
            }
            updated = dict["vehicle-summary-at"] as? Date
        }
        if updated == nil, let file = LeapWidgetStorage.summaryFile, let data = try? Data(contentsOf: file),
           let decoded = try? JSONDecoder().decode(Snapshot.self, from: data) {
            value = decoded
            if let atFile = LeapWidgetStorage.summaryAtFile, let raw = try? String(contentsOf: atFile, encoding: .utf8),
               let seconds = TimeInterval(raw.trimmingCharacters(in: .whitespacesAndNewlines)) {
                updated = Date(timeIntervalSince1970: seconds)
            } else {
                updated = (try? FileManager.default.attributesOfItem(atPath: file.path))?[.modificationDate] as? Date
            }
        }
        // 把扩展这一端的读取视角写回共享容器，主 App 导出诊断报告时能直接看到。
        if let diag = LeapWidgetStorage.readDiagFile {
            let line = "updated=\(updated != nil);state=\(value.state ?? "-");via=\(LeapWidgetStorage.resolution.via);"
                + "url=\(LeapWidgetStorage.resolution.containerURLs.joined(separator: ","));"
                + "scan=\(LeapWidgetStorage.resolution.scanned.count);scanError=\(LeapWidgetStorage.resolution.scanError);"
                + "summaryExists=\(LeapWidgetStorage.summaryFile.map { FileManager.default.fileExists(atPath: $0.path) } ?? false);"
                + "at=\(Int(date.timeIntervalSince1970))"
            try? line.write(to: diag, atomically: true, encoding: .utf8)
        }
        return VehicleEntry(date: date, value: value, updated: updated)
    }
}

private struct Card: View {
    let entry: VehicleEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var scheme
    private var item: Snapshot { entry.value }
    private var small: Bool { family == .systemSmall }
    private var dark: Bool { item.colorScheme.map { $0 == "dark" } ?? (scheme == .dark) }
    private var background: Color { color("surface") }
    private var tile: Color { color("tile") }
    private var ink: Color { color("ink") }
    private var muted: Color { color("muted") }
    private var accent: Color { color("accent") }
    private var selected: Color { color("selected") }
    private var state: String { entry.updated == nil ? "待同步" : entry.stale ? "缓存车况" : item.state ?? "状态未知" }

    private func color(_ role: String) -> Color {
        Color("widget_" + role + (dark ? "_dark" : "_light"))
    }

    private func metric(_ title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.caption2).foregroundStyle(muted)
            Text(value).font(.caption.weight(.semibold)).monospacedDigit()
        }
        .lineLimit(1).minimumScaleFactor(0.65).frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 7).padding(.vertical, 6)
        .background(tile, in: RoundedRectangle(cornerRadius: 10))
    }

    private func icon(_ name: String, size: CGFloat) -> some View {
        Image("widget_icon_" + name).renderingMode(.template).resizable().scaledToFit()
            .frame(width: size, height: size).accessibilityHidden(true)
    }

    private var logo: some View {
        let side: CGFloat = family == .systemLarge ? 44 : 32
        return Image("widget_logo").renderingMode(.original).resizable().scaledToFit()
            .frame(width: side, height: side)
            .clipShape(RoundedRectangle(cornerRadius: side * 0.23)).accessibilityHidden(true)
    }

    /// 卡片的显示 key → 直控动作。能映射到的走 intent 不打开 App，
    /// 映射不到的（例如「刷新车况」）继续用 Link 跳 App。
    @available(iOSApplicationExtension 16.0, *)
    private func directAction(_ key: String) -> QuickVehicleAction? {
        switch key {
        case "lock": return .lockToggle
        case "climate": return .climateToggle
        case "trunk": return .trunkToggle
        case "find": return .find
        default: return nil
        }
    }

    /// 直控可用的前提：主 App 确认过「扩展进程能读到登录态」、有绑定目标、车况不过期。
    /// 任一不满足就退回跳 App 控车，避免点了之后停在「请先登录」。
    private var quickTarget: String? {
        guard let prefs = LeapWidgetStorage.defaults, prefs.bool(forKey: "quick-direct") else { return nil }
        guard let target = item.quickTarget, !target.isEmpty else { return nil }
        return target
    }

    @ViewBuilder
    private func action(_ title: String, iconName: String, key: String, permitted: Bool?, active: Bool = false) -> some View {
        let label = VStack(spacing: 3) {
            icon(iconName, size: 17)
            Text(title).font(.system(size: 11)).lineLimit(1).minimumScaleFactor(0.75)
        }
        .foregroundStyle(active ? accent : ink)
        .frame(maxWidth: .infinity, minHeight: small ? 34 : 38)
        .background(active ? selected : tile, in: RoundedRectangle(cornerRadius: 11))
        // 不再用「快照超过 15 分钟」拦住按钮：直控 intent 会在扩展进程里自己拉一帧新车况再下发，
        // 车停了多久跟按钮能不能点无关。之前这个 !entry.stale 会让放置了一晚的卡片整个变成死按钮。
        if #available(iOSApplicationExtension 17.0, *), (permitted ?? true),
           let target = quickTarget, let direct = directAction(key) {
            // 不打开 App：intent 在扩展进程里跑 quick.js 直连零跑。
            Button(intent: WidgetVehicleIntent(direct, target)) { label }.buttonStyle(.plain)
        } else if (permitted ?? true),
                  let url = URL(string: "com.leapmore.app://widget/action?action=" + key) {
            Link(destination: url) { label }
        } else { label.opacity(0.52) }
    }

    @ViewBuilder
    private func roundAction(_ title: String, iconName: String, key: String, permitted: Bool?, active: Bool = false) -> some View {
        let label = VStack(spacing: 4) {
            ZStack {
                Circle().fill(active ? accent : tile)
                icon(iconName, size: 17).foregroundStyle(active ? Color.white : ink)
            }
            .frame(width: 30, height: 30)
            Text(title).font(.system(size: 10, weight: .medium)).lineLimit(1).minimumScaleFactor(0.7)
                .foregroundStyle(ink)
        }
        .frame(maxWidth: .infinity)
        if #available(iOSApplicationExtension 17.0, *), (permitted ?? true),
           let target = quickTarget, let direct = directAction(key) {
            Button(intent: WidgetVehicleIntent(direct, target)) { label }.buttonStyle(.plain)
        } else if (permitted ?? true),
                  let url = URL(string: "com.leapmore.app://widget/action?action=" + key) {
            Link(destination: url) { label }.buttonStyle(.plain)
        } else { label.opacity(0.5) }
    }

    private var rangeNumber: String {
        let raw = item.range ?? "— km"
        return raw.hasSuffix(" km") ? String(raw.dropLast(3)).trimmingCharacters(in: .whitespaces) : raw
    }

    private var socFraction: CGFloat {
        let text = item.soc ?? ""
        let percent = Double(text.dropLast(text.hasSuffix("%") ? 1 : 0)) ?? 0
        return CGFloat(min(100, max(0, percent)) / 100)
    }

    /// 门窗未关、控车成功统一用红色，深色模式提亮一档保证对比度。
    private var danger: Color {
        dark ? Color(red: 1, green: 0.44, blue: 0.44) : Color(red: 0.79, green: 0.10, blue: 0.14)
    }

    /// 控车成功后三分钟内才显示徽标。
    private var controlNote: String? {
        guard let text = item.controlNote, !text.isEmpty else { return nil }
        guard let at = item.controlAt else { return text }
        let elapsed = entry.date.timeIntervalSince1970 - at
        return elapsed >= 0 && elapsed < 180 ? text : nil
    }

    private func controlBadge(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 9, weight: .bold))
            .lineLimit(1)
            .foregroundStyle(danger)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(Capsule().fill(danger.opacity(0.12)))
            .overlay(Capsule().strokeBorder(danger.opacity(0.6), lineWidth: 1))
            .accessibilityHidden(true)
    }

    /// 更新时间右侧并排的状态胶囊：关门关窗为墨色，任一未关直接红字点名位置。
    private func sealChip(_ text: String?, open: Bool) -> some View {
        let label = text.flatMap { $0.isEmpty ? nil : $0 } ?? "门窗 —"
        return Text(label)
            .font(.system(size: 9, weight: .semibold))
            .lineLimit(1).minimumScaleFactor(0.66)
            .foregroundStyle(open ? danger : ink)
            .padding(.horizontal, 4).padding(.vertical, 1)
            .background(open ? danger.opacity(0.14) : tile, in: Capsule())
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var mediumTop: some View {
        // 占位快照（会话失效 / 未绑车）：中号卡片不显示 state 文本，
        // 不特殊处理的话整块只剩「—」，用户看到的就是「小组件不显示信息」。
        if (item.vehicle ?? "").isEmpty {
            VStack(spacing: 4) {
                Text(item.state ?? "待同步")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(muted)
                    .lineLimit(3)
                    .multilineTextAlignment(.center)
                Spacer()
            }
            .frame(height: 84)
            .frame(maxWidth: .infinity)
        } else {
        HStack(alignment: .center, spacing: 6) {
            // 左列不设固定尺寸，靠 layoutPriority 抢宽度：车图放大后也不会把续航挤成空块。
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(rangeNumber)
                        .font(.system(size: 28, weight: .bold, design: .rounded))
                        .monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
                    Text("km").font(.system(size: 11, weight: .semibold)).foregroundStyle(muted)
                }
                HStack(spacing: 5) {
                    Text("预估续航").font(.system(size: 10)).foregroundStyle(muted).lineLimit(1)
                    if let note = controlNote { controlBadge(note) }
                }
                HStack(spacing: 5) {
                    ZStack(alignment: .leading) {
                        Capsule().fill(tile)
                        Capsule().fill(accent).frame(width: 100 * socFraction)
                    }
                    .frame(width: 100, height: 6).accessibilityHidden(true)
                    Text(item.soc ?? "—").font(.system(size: 15, weight: .bold)).monospacedDigit().lineLimit(1)
                }
                HStack(spacing: 5) {
                    Text("更新 " + (item.updatedAt ?? "—"))
                        .font(.system(size: 9)).foregroundStyle(muted).lineLimit(1)
                    sealChip(item.windowState, open: item.windowOpen == true)
                    sealChip(item.doorState, open: item.doorOpen == true)
                }
            }
            .layoutPriority(1)
            // 车图容器占满「左列右边界 → 卡片右边距」的全部剩余宽度并在其中居中，
            // 不再用单个 Spacer（那会把车图顶死在最右边，看起来右偏）。
            if let car = carImage {
                // 车图框由 104x58 放大到 128x78：真实 2D 车图（已裁掉透明留白）在 84 高的中等卡片里更饱满。
                Image(uiImage: car).resizable().aspectRatio(contentMode: .fit)
                    .frame(width: 128, height: 78)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
                    .accessibilityHidden(true)
            } else {
                Spacer(minLength: 0)
            }
        }
            .frame(height: 84)
        }
    }

    /// 车辆图优先用主 App 写进共享容器的真实 2D 车图（官方资源包、与本车颜色一致），
    /// 读不到再回退资源目录、最后回退同目录 PNG 文件，避免整块变问号。
    private var carImage: UIImage? {
        if let file = LeapWidgetStorage.carImageFile, let data = try? Data(contentsOf: file),
           let image = UIImage(data: data), image.size.width > 16 { return image }
        if let image = UIImage(named: "widget_car") { return image }
        if let url = Bundle.main.url(forResource: "widget_car", withExtension: "png"),
           let data = try? Data(contentsOf: url), let image = UIImage(data: data) { return image }
        return nil
    }

    private var mediumActions: some View {
        let lockLabel = item.locked == "未锁" ? "已解锁" : item.locked == "已锁" ? "已上锁" : item.lockAction ?? "车锁"
        let climateLabel = item.climateOn == true ? "空调开" : "空调关"
        let trunkLabel = item.trunkOpen == true ? "后备厢开" : "后备厢关"
        return HStack(spacing: 8) {
            roundAction(lockLabel, iconName: item.locked == "未锁" ? "unlock" : "lock",
                        key: "lock", permitted: item.canLock, active: item.locked == "未锁")
            roundAction(climateLabel, iconName: "fan", key: "climate", permitted: item.canControl, active: item.climateOn == true)
            roundAction(trunkLabel, iconName: item.trunkOpen == true ? "tailgate_open" : "tailgate",
                        key: "trunk", permitted: item.canTrunk ?? item.canControl, active: item.trunkOpen == true)
            roundAction("刷新车况", iconName: "refresh", key: "refresh", permitted: true)
        }
    }

    private var actions: some View {
        let lockTitle = item.lockAction ?? "解锁"
        return HStack(spacing: 5) {
            action(lockTitle, iconName: lockTitle == "解锁" ? "unlock" : "lock",
                   key: "lock", permitted: item.canLock, active: lockTitle == "上锁")
            action("空调", iconName: "fan", key: "climate", permitted: item.canControl, active: item.climateOn == true)
            if !small {
                action("后备箱", iconName: item.trunkOpen == true ? "tailgate_open" : "tailgate", key: "trunk", permitted: item.canTrunk ?? item.canControl, active: item.trunkOpen == true)
                action("寻车", iconName: "find", key: "find", permitted: item.canFind ?? item.canControl)
            }
        }
    }

    private func headline(_ title: String, value: String, unit: String) -> some View {
        let hasUnit = value.hasSuffix(unit)
        return VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: unit == "%" ? 0 : 3) {
                Text(hasUnit ? String(value.dropLast(unit.count)).trimmingCharacters(in: .whitespaces) : value)
                    .font(.system(size: small ? 22 : family == .systemLarge ? 32 : 26, weight: .bold)).monospacedDigit()
                if hasUnit { Text(unit).font(.system(size: small ? 10 : 12, weight: .semibold)) }
            }
            .lineLimit(1).minimumScaleFactor(0.65)
            Text(title).font(.system(size: 11)).foregroundStyle(muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var range: some View {
        headline(item.rangeLabel ?? "续航", value: item.range ?? "— km", unit: "km")
    }

    private var chargeBadge: some View {
        let charging = item.chargeStatus == "charging"
        let highlighted = charging || item.chargeStatus == "done"
        return HStack(spacing: 3) {
            icon(charging ? "bolt" : "plug", size: 12)
            Text(item.charging ?? "状态未知")
        }
            .font(.system(size: 10, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.75)
            .foregroundStyle(highlighted ? accent : item.chargeStatus == "plugged" ? ink : muted)
            .padding(.horizontal, 4).padding(.vertical, 3)
            .background(highlighted ? selected : tile, in: RoundedRectangle(cornerRadius: 5))
    }

    @ViewBuilder
    private var power: some View {
        if let value = item.power, !value.isEmpty {
            Text(value).font(.system(size: 10, weight: .semibold)).lineLimit(1)
        }
    }

    private var header: some View {
        HStack(alignment: .top, spacing: small ? 4 : 8) {
            VStack(alignment: .leading, spacing: 2) {
                range
                if !small || entry.stale { Text(state).font(.system(size: 11)).foregroundStyle(muted).lineLimit(1) }
            }
            if family != .systemLarge { headline("电量", value: item.soc ?? "—", unit: "%") }
            if !small {
                VStack(alignment: .trailing, spacing: 3) {
                    logo
                    if family == .systemMedium {
                        HStack(spacing: 4) {
                            chargeBadge
                            power
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    private func level(_ title: String, iconName: String, value: String?, tint: Color) -> some View {
        let percent = value.flatMap { Double($0.dropLast($0.hasSuffix("%") ? 1 : 0)) }
        let fraction = min(100, max(0, percent ?? 0)) / 100
        return HStack(spacing: 6) {
            icon(iconName, size: 15).foregroundStyle(muted)
            Text(title).foregroundStyle(muted)
            GeometryReader { proxy in
                Capsule().fill(tile).overlay(alignment: .leading) {
                    Capsule().fill(tint).frame(width: proxy.size.width * CGFloat(fraction))
                }
            }
            .frame(height: 5).accessibilityHidden(true)
            Text(percent == nil ? "—" : value ?? "—").monospacedDigit().frame(minWidth: 30, alignment: .trailing)
        }
        .font(.system(size: 11)).lineLimit(1)
    }

    /// 卡片透明度：0 完全不透明，100 完全透到壁纸。
    /// 默认 0：快照里没带 opacity（旧版本主 App 或 HA 写入）时不能当成 100，
    /// 否则卡片背景透明度直接归零，整块看起来像「不显示信息」。
    private var surfaceAlpha: Double {
        let percent = min(100, max(0, item.opacity ?? 0))
        return 1 - percent / 100
    }

    var body: some View {
        let content = VStack(alignment: .leading, spacing: family == .systemMedium ? 0 : family == .systemLarge ? 7 : 3) {
            if family == .systemMedium {
                mediumTop
                Spacer(minLength: 2)
                Rectangle().fill(tile).frame(height: 1)
                Spacer(minLength: 2)
                mediumActions
            } else {
                header
                if family == .systemLarge {
                    VStack(spacing: 5) {
                        level("电量", iconName: "battery", value: item.soc, tint: accent)
                        if let fuel = item.fuel, !fuel.isEmpty {
                            level("油量", iconName: "fuel", value: fuel, tint: color("fuel"))
                        }
                    }
                }
                HStack {
                    chargeBadge
                    if family == .systemLarge { power }
                }
                Spacer(minLength: 2)
                if family == .systemLarge {
                    HStack(spacing: 6) {
                        metric("车门", value: item.locked == "锁状态未知" ? "—" : item.locked ?? "—")
                        metric("车内温度", value: item.inside ?? "—")
                        if let distance = item.odometer, !distance.isEmpty { metric("总里程", value: distance) }
                    }
                }
                actions
            }
        }
        .foregroundStyle(ink)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .padding(.horizontal, family == .systemMedium ? 12 : 0)
        .padding(.vertical, family == .systemMedium ? 10 : 0)
        .widgetURL(URL(string: "com.leapmore.app://widget/action?action=open"))
        .accessibilityLabel("LM16W")
        if #available(iOSApplicationExtension 17.0, *) {
            content.containerBackground(background.opacity(surfaceAlpha), for: .widget)
        } else { content.background(background.opacity(surfaceAlpha)) }
    }
}

/// 桌面卡片的直控入口：不打开 App，在扩展进程里跑 quick.js 直连零跑。
/// 复用与「控制中心控件」完全相同的执行链路（DirectQuickRuntime + QuickTransport）。
@available(iOSApplicationExtension 16.0, *)
struct WidgetVehicleIntent: AppIntent {
    static let title: LocalizedStringResource = "桌面控件车"
    static let openAppWhenRun = false
    static let isDiscoverable = false
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication
    @Parameter(title: "操作") var action: QuickVehicleAction
    @Parameter(title: "绑定目标") var targetID: String

    init() {}
    init(_ action: QuickVehicleAction, _ targetID: String) {
        self.action = action
        self.targetID = targetID
    }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await runVehicleControl(action, targetID: targetID)
    }
}

struct LeapMoreWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "LeapMoreVehicle", provider: Provider()) { entry in Card(entry: entry) }
            .configurationDisplayName("LeapMore 车辆")
            .description("在桌面查看续航、充电与车况。")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

@main
struct LeapMoreWidgets: WidgetBundle {
    var body: some Widget {
        LeapMoreWidget()
        if #available(iOSApplicationExtension 18.0, *) {
            PrepareVehicleControl()
            StartClimateControl()
            StopClimateControl()
            LockVehicleControl()
            FindVehicleControl()
            AdditionalVehicleControls().body
        }
    }
}

@available(iOSApplicationExtension 18.0, *)
private struct AdditionalVehicleControls: WidgetBundle {
    var body: some Widget {
        CoolVehicleControl()
        HeatVehicleControl()
        VentVehicleControl()
        DefrostVehicleControl()
        WindowCloseVehicleControl()
        WindowVentVehicleControl()
    }
}
