import Foundation

enum LeapWidgetStorage {
    /// 候选 App Group 列表：固定组名 + 「group.」+ 宿主 App 的 bundleIdentifier。
    /// SideStore 等重签工具会在 app ID 与 App Group 后面追加签名 Team ID，
    /// 重签方也可能单独改名扩展；所以在扩展里也要读宿主 App 的 bundle id。
    static let candidates: [String] = {
        let original = "group.com.leapmore.app"
        var list = [original]
        let bundle = Bundle.main.bundleURL
        let app = bundle.pathExtension == "appex" ? Bundle(url: bundle.deletingLastPathComponent().deletingLastPathComponent()) : Bundle.main
        if let id = app?.bundleIdentifier, "group." + id != original {
            list.append("group." + id)
        }
        return list
    }()
    /// 共享容器的磁盘目录。部分重签/巨魔安装下 containerURL(forSecurityApplicationGroupIdentifier:)
    /// 偶尔返回 nil，但容器真实存在；这里再按 Group Container 的目录布局兜底探测一次。
    static let container: URL? = {
        let fm = FileManager.default
        if let url = candidates.lazy.compactMap({ fm.containerURL(forSecurityApplicationGroupIdentifier: $0) }).first {
            return url
        }
        for name in candidates {
            let direct = URL(fileURLWithPath: "/private/var/mobile/Containers/Shared/AppGroup/\(name)")
            if fm.fileExists(atPath: direct.appendingPathComponent(".com.apple.mobile_container_manager.metadata.plist").path) {
                return direct
            }
        }
        return nil
    }()
    static let group: String? = candidates.first(where: {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) != nil
    })
    static let defaults = group.flatMap(UserDefaults.init(suiteName:))
    /// 扩展与主 App 都按这个文件路径读写共享快照：UserDefaults(suiteName:) 为 nil 时还能直接落盘兜底。
    static var summaryFile: URL? { container?.appendingPathComponent("vehicle-summary.json") }
    static var summaryAtFile: URL? { container?.appendingPathComponent("vehicle-summary-at.txt") }
}
