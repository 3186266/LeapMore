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
    /// 主 App 把官方资源包里的真实 2D 车图（本车颜色 PNG）写到这里，桌面卡片优先显示它。
    static var carImageFile: URL? { container?.appendingPathComponent("widget-car.png") }

    /// 直接解析本进程可执行文件里内嵌的签名 entitlements（slot 5 的 XML），
    /// 看签名里到底有没有 application-groups —— 不用 SecTask 这类私有 API。
    private static func embeddedEntitlements() -> String {
        guard let url = Bundle.main.executableURL, let raw = try? Data(contentsOf: url) else { return "unreadable" }
        let b = [UInt8](raw)
        func le32(_ o: Int) -> Int { Int(b[o]) | Int(b[o + 1]) << 8 | Int(b[o + 2]) << 16 | Int(b[o + 3]) << 24 }
        func be32(_ o: Int) -> Int { Int(b[o]) << 24 | Int(b[o + 1]) << 16 | Int(b[o + 2]) << 8 | Int(b[o + 3]) }
        guard b.count > 32, le32(0) == 0xfeedfacf else { return "bad-macho" }
        let ncmds = le32(16)
        var off = 32
        for _ in 0..<ncmds {
            guard off + 8 <= b.count else { break }
            let cmd = le32(off), size = le32(off + 4)
            if cmd == 0x1d, off + 16 <= b.count {
                let dataoff = le32(off + 8), datasize = le32(off + 12)
                guard dataoff + datasize <= b.count, datasize > 12, be32(dataoff) == 0xfade0cc0 else { return "no-superblob" }
                let count = be32(dataoff + 8)
                for i in 0..<count {
                    let e = dataoff + 12 + i * 8
                    guard e + 8 <= b.count else { break }
                    let typ = be32(e), so = be32(e + 4)
                    guard typ == 5 else { continue }
                    let start = dataoff + so
                    guard start + 8 <= b.count, be32(start) == 0xfade7171 else { return "bad-ent" }
                    let len = be32(start + 4)
                    guard start + len <= b.count, len > 8 else { return "ent-len" }
                    let xml = Data(b[(start + 8)..<(start + len)])
                    if let plist = try? PropertyListSerialization.propertyList(from: xml, options: [], format: nil) as? [String: Any] {
                        let groups = (plist["com.apple.security.application-groups"] as? [String]) ?? []
                        let keychain = (plist["keychain-access-groups"] as? [String]) ?? []
                        return "groups=[" + groups.joined(separator: ",") + "] keychain=[" + keychain.joined(separator: ",") + "]"
                    }
                    return "xml-unparsed"
                }
                return "no-ent-slot"
            }
            off += size
        }
        return "no-code-signature"
    }

    /// 当前进程看到的 App Group 情况（一行 JSON），用于诊断报告定位「哪一端拿不到共享容器」。
    static func diagnose() -> String {
        let ent = embeddedEntitlements()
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
