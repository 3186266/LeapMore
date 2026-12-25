import Foundation
import Security

enum LeapWidgetStorage {
    /// 固定组名；其余候选（「group.」+ 宿主 App 的 bundleIdentifier）由 candidates 动态补齐。
    static let primaryGroup = "group.com.leapmore.app"

    /// 候选 App Group 列表：固定组名 + 「group.」+ 宿主 App 的 bundleIdentifier。
    /// SideStore 等重签工具会在 app ID 与 App Group 后面追加签名 Team ID，
    /// 重签方也可能单独改名扩展；所以在扩展里也要读宿主 App 的 bundle id。
    static let candidates: [String] = {
        var list = [primaryGroup]
        let bundle = Bundle.main.bundleURL
        let app = bundle.pathExtension == "appex" ? Bundle(url: bundle.deletingLastPathComponent().deletingLastPathComponent()) : Bundle.main
        if let id = app?.bundleIdentifier, "group." + id != primaryGroup {
            list.append("group." + id)
        }
        return list
    }()

    /// 读 AppGroup 目录里的容器元数据，取出它真正登记的组标识。
    /// 真机上目录名是 UUID 而不是组名，所以不能直接拿组名当目录名去找。
    private static func metadataIdentifier(_ dir: URL) -> String? {
        let meta = dir.appendingPathComponent(".com.apple.mobile_container_manager.metadata.plist")
        guard let data = try? Data(contentsOf: meta),
              let plist = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any] else { return nil }
        return plist["MCMMetadataIdentifier"] as? String
    }

    struct Resolution {
        var url: URL? = nil
        var group: String? = nil
        /// url = containerURL() 直接可用；scan = 扫描 AppGroup 目录按元数据反查；direct = 组名同名目录；none = 没找到。
        var via = "none"
        var containerURLs: [String] = []
        var scanned: [String] = []
        var scanError = ""
    }

    /// 共享容器的解析结果（每个进程各算一次）。
    /// 主 App 和扩展的 containerURL 并不总是一致：重签/巨魔安装下常见「一边能拿到、另一边是 nil」，
    /// 所以除了 containerURL() 之外，再扫描 /private/var/mobile/Containers/Shared/AppGroup 的元数据做兜底。
    static let resolution: Resolution = {
        var r = Resolution()
        let fm = FileManager.default
        for name in candidates {
            if let url = fm.containerURL(forSecurityApplicationGroupIdentifier: name) {
                r.containerURLs.append("\(name)=\(url.path)")
                if r.url == nil { r.url = url; r.group = name; r.via = "url" }
            } else {
                r.containerURLs.append("\(name)=nil")
            }
        }
        let root = URL(fileURLWithPath: "/private/var/mobile/Containers/Shared/AppGroup")
        do {
            let dirs = try fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil, options: [])
            for dir in dirs {
                if let id = metadataIdentifier(dir) {
                    r.scanned.append("\(dir.lastPathComponent)=\(id)")
                    if r.url == nil, candidates.contains(id) {
                        r.url = dir; r.group = id; r.via = "scan"
                    }
                }
            }
        } catch {
            r.scanError = error.localizedDescription
        }
        if r.url == nil {
            for name in candidates {
                let direct = URL(fileURLWithPath: "/private/var/mobile/Containers/Shared/AppGroup/\(name)")
                if fm.fileExists(atPath: direct.appendingPathComponent(".com.apple.mobile_container_manager.metadata.plist").path) {
                    r.url = direct; r.group = name; r.via = "direct"
                    break
                }
            }
        }
        return r
    }()

    static var container: URL? { resolution.url }
    static var group: String? { resolution.group }

    /// 只有 containerURL() 直接被系统认可时才用 UserDefaults(suiteName:)。
    /// 否则 suite 会悄悄指向各自沙盒里的同名 plist，表现为「主 App 写成功、扩展读不到」。
    static var defaults: UserDefaults? {
        guard let g = resolution.group, resolution.via == "url" else { return nil }
        return UserDefaults(suiteName: g)
    }

    /// 扩展与主 App 都按这个文件路径读写共享快照：UserDefaults(suiteName:) 为 nil 时还能直接落盘兜底。
    static var summaryFile: URL? { container?.appendingPathComponent("vehicle-summary.json") }
    static var summaryAtFile: URL? { container?.appendingPathComponent("vehicle-summary-at.txt") }
    /// 共享容器里 suite 的 plist 文件：跳过 CFPreferences 权限校验直接按文件读，作为扩展读取的第二兜底。
    static var suitePlist: URL? {
        guard let g = resolution.group, let dir = container else { return nil }
        return dir.appendingPathComponent("Library/Preferences/\(g).plist")
    }
    static func directSuite() -> [String: Any]? {
        guard let url = suitePlist, let data = try? Data(contentsOf: url),
              let dict = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any] else { return nil }
        return dict
    }

    /// 扩展每次读快照后把自身视角的诊断写到这里；主 App 导出诊断报告时一并带出。
    static var readDiagFile: URL? { container?.appendingPathComponent("widget-read-diag.json") }

    /// 当前进程看到的 App Group 情况（一行 JSON），用于诊断报告定位「哪一端拿不到共享容器」。
    static func diagnose() -> String {
        var ent = "none"
        if let task = SecTaskCreateFromSelf(nil),
           let list = SecTaskCopyValueForEntitlement(task, "com.apple.security.application-groups" as CFString, nil) as? [String] {
            ent = list.joined(separator: ",")
        }
        let r = resolution
        let fm = FileManager.default
        var info: [String: Any] = [
            "bundle": Bundle.main.bundleIdentifier ?? "",
            "appex": Bundle.main.bundleURL.pathExtension == "appex",
            "entitlements": ent,
            "candidates": candidates.joined(separator: ","),
            "containerURLs": r.containerURLs.joined(separator: ";"),
            "via": r.via,
            "group": r.group ?? "",
            "container": r.url?.path ?? "",
            "scanCount": r.scanned.count,
            "scan": Array(r.scanned.prefix(12)).joined(separator: ";"),
            "scanError": r.scanError,
            "summaryFile": summaryFile?.path ?? "",
            "summaryExists": summaryFile.map { fm.fileExists(atPath: $0.path) } ?? false,
            "defaultsAvailable": defaults != nil,
        ]
        if let ext = readDiagFile, let text = try? String(contentsOf: ext, encoding: .utf8) {
            info["extensionRead"] = text.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            info["extensionRead"] = "missing"
        }
        let data = (try? JSONSerialization.data(withJSONObject: info, options: [.sortedKeys])) ?? Data()
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    /// 供主 App 的 reject 文案使用：把关键事实压成短句。
    static func hint() -> String {
        let r = resolution
        return "via=\(r.via); url=\(r.containerURLs.joined(separator: ",")); scan=\(r.scanned.count)"
    }
}
