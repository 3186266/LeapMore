import Capacitor
import CryptoKit
import Foundation
import LocalAuthentication
import Network
import Security
import UIKit
import WidgetKit

final class LeapBridgeViewController: CAPBridgeViewController {
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }
    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation { .portrait }
    @available(iOS 26.0, *)
    override var prefersInterfaceOrientationLocked: Bool { true }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(LeapVaultPlugin())
        bridge?.registerPluginInstance(LeapAuthPlugin())
        bridge?.registerPluginInstance(LeapWidgetPlugin())
        bridge?.registerPluginInstance(LeapSettingsPlugin())
        bridge?.registerPluginInstance(LeapCheckInPlugin())
        bridge?.registerPluginInstance(LeapRecorderPlugin())
        bridge?.registerPluginInstance(LeapBlePlugin())
        if #available(iOS 26.0, *) { bridge?.registerPluginInstance(LeapTripPlugin()) }
    }
}

@objc(LeapVaultPlugin)
final class LeapVaultPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapVaultPlugin"
    let jsName = "LeapVault"
    let pluginMethods: [CAPPluginMethod] = ["get", "set", "remove", "biometricsAvailable", "getWithBiometrics"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let biometricPrefix = "remote-control-biometric:"

    private func query(_ key: String) -> [String: Any] {
        DirectQuickVault.appQuery(key)
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), !key.hasPrefix(biometricPrefix) else { call.reject("无法读取安全存储"); return }
        read(call, key: key)
    }

    private func read(_ call: CAPPluginCall, key: String) {
        var attributes = query(key)
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var entry: CFTypeRef?
        let result = SecItemCopyMatching(attributes as CFDictionary, &entry)
        if result == errSecItemNotFound { call.resolve(); return }
        guard result == errSecSuccess, let data = entry as? Data, let string = String(data: data, encoding: .utf8) else {
            call.reject("安全存储读取失败")
            return
        }
        call.resolve(["value": string])
    }

    @objc func biometricsAvailable(_ call: CAPPluginCall) {
        let available = LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        call.resolve(["available": available])
    }

    @objc func getWithBiometrics(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), key.hasPrefix(biometricPrefix) else { call.reject("无法读取操作密码"); return }
        let context = LAContext()
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else {
            call.reject("本机生物识别不可用")
            return
        }
        context.localizedFallbackTitle = "改用操作密码"
        context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: "验证身份以控车") { [weak self] approved, _ in
            guard approved, let self else {
                call.reject("生物识别未通过")
                return
            }
            self.read(call, key: key)
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            call.reject("参数不完整")
            return
        }
        let base = query(key)
        var update: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]
        if key == "leapmotor-session" { update[kSecAttrGeneric as String] = DirectQuickVault.tag(value) }
        var result = SecItemUpdate(base as CFDictionary, update as CFDictionary)
        if result == errSecItemNotFound {
            result = SecItemAdd(base.merging(update) { current, _ in current } as CFDictionary, nil)
        }
        if result == errSecSuccess { call.resolve() }
        else { call.reject("安全存储写入失败") }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { call.reject("参数不完整"); return }
        let result = SecItemDelete(query(key) as CFDictionary)
        if result == errSecSuccess || result == errSecItemNotFound {
            if key == "leapmotor-session", #available(iOS 26.0, *) {
                DispatchQueue.main.async { try? TripRecorder.shared.configure(account: "", cars: [:]); call.resolve() }
            } else { call.resolve() }
        }
        else { call.reject("安全存储删除失败") }
    }
}

@objc(LeapAuthPlugin)
final class LeapAuthPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapAuthPlugin"
    let jsName = "LeapAuth"
    let pluginMethods: [CAPPluginMethod] = ["begin", "take"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private static let callbackPath = "/leapmore-ha"
    private var listener: NWListener?
    private var callback: String?
    private var timeout: DispatchWorkItem?

    @objc func begin(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in self?.openLoopback(call) }
    }

    private func openLoopback(_ call: CAPPluginCall) {
        guard let state = call.getString("state"),
              state.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else {
            call.reject("无效授权参数")
            return
        }
        listener?.cancel()
        timeout?.cancel()
        callback = nil
        let options = NWParameters.tcp
        options.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        do {
            let server = try NWListener(using: options)
            listener = server
            var answered = false
            server.stateUpdateHandler = { state in
                guard !answered else { return }
                switch state {
                case .ready:
                    answered = true
                    guard let port = server.port else { call.reject("无法启动授权回调"); return }
                    call.resolve(["redirect": "http://127.0.0.1:\(port.rawValue)" + Self.callbackPath])
                case .failed, .cancelled:
                    answered = true
                    call.reject("无法启动授权回调")
                default:
                    break
                }
            }
            server.newConnectionHandler = { [weak self, weak server] connection in
                guard let self, let server, let port = server.port else { connection.cancel(); return }
                connection.start(queue: .main)
                self.receive(connection, server: server, expectedState: state, port: port.rawValue, data: Data())
                DispatchQueue.main.asyncAfter(deadline: .now() + 3) { connection.cancel() }
            }
            let abort = DispatchWorkItem { [weak server] in server?.cancel() }
            timeout = abort
            DispatchQueue.main.asyncAfter(deadline: .now() + 600, execute: abort)
            server.start(queue: .main)
        } catch { call.reject("无法启动授权回调") }
    }

    private func receive(_ connection: NWConnection, server: NWListener, expectedState: String, port: UInt16, data: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] chunk, _, finished, error in
            guard let self, self.listener === server else { connection.cancel(); return }
            var content = data
            if let chunk { content.append(chunk) }
            guard content.count <= 8192 else { connection.cancel(); return }
            guard let end = content.firstIndex(of: 10) else {
                if !finished && error == nil { self.receive(connection, server: server, expectedState: expectedState, port: port, data: content) }
                else { connection.cancel() }
                return
            }
            let request = String(decoding: content[..<end], as: UTF8.self).split(separator: " ")
            let redirect = "http://127.0.0.1:\(port)"
            var valid = false
            if request.count == 3, request[0] == "GET",
               request[1].hasPrefix(Self.callbackPath + "?"),
               let url = URLComponents(string: redirect + request[1]) {
                let params = url.queryItems ?? []
                valid = params.first { $0.name == "state" }?.value == expectedState
                    && params.contains { $0.name == "code" || $0.name == "error" }
                if valid { self.callback = url.string; server.cancel() }
            }
            let html = valid ? """
            <meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
            <title>返回 LeapMore</title><p><a href="com.leapmore.app://ha-auth">返回 LeapMore</a></p>
            """ : "Not found"
            let response = "HTTP/1.1 \(valid ? "200 OK" : "404 Not Found")\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Length: \(html.utf8.count)\r\nConnection: close\r\n\r\n" + html
            connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    @objc func take(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { call.resolve(); return }
            if let url = self.callback { call.resolve(["url": url]) }
            else { call.resolve() }
            self.callback = nil
        }
    }
}

@objc(LeapWidgetPlugin)
final class LeapWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapWidgetPlugin"
    let jsName = "LeapWidget"
    let pluginMethods: [CAPPluginMethod] = ["update", "clear", "take", "publishQuick", "takeDemo", "openShortcuts", "diagnose", "setCarImage"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private let storage = LeapWidgetStorage.defaults

    @objc func openShortcuts(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            UIApplication.shared.open(URL(string: "shortcuts://")!, options: [:]) { opened in
                if opened { call.resolve() } else { call.reject("请先安装 Apple 的「快捷指令」App") }
            }
        }
    }

    @objc func update(_ call: CAPPluginCall) {
        guard let summary = call.getObject("summary"),
              let data = try? JSONSerialization.data(withJSONObject: summary) else {
            call.reject("桌面卡片快照无效")
            return
        }
        // 双写：App Group 的 UserDefaults 能用就写，同时一定把快照落到共享容器目录里的文件。
        // 重签/巨魔安装下常见「主 App 能拿到 suite、扩展的 suite 是 nil」（或反过来），
        // 只写其中一路就会出现「主 App 写成功、卡片一直待同步」，所以两路都写、扩展两路都读。
        var channels: [String] = []
        if let storage {
            storage.set(data, forKey: "vehicle-summary")
            storage.set(Date.now, forKey: "vehicle-summary-at")
            channels.append("ud")
        }
        if let file = LeapWidgetStorage.summaryFile, let atFile = LeapWidgetStorage.summaryAtFile {
            do {
                try data.write(to: file, options: .atomic)
                try String(Date.now.timeIntervalSince1970).write(to: atFile, atomically: true, encoding: .utf8)
                channels.append("file")
            } catch {
                channels.append("file-fail:" + error.localizedDescription)
            }
        }
        guard !channels.isEmpty, channels.contains(where: { $0 == "ud" || $0 == "file" }) else {
            call.reject("桌面卡片共享存储不可用（" + LeapWidgetStorage.hint() + "）")
            return
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "LeapMoreVehicle")
        call.resolve(["channels": channels.joined(separator: "+")])
    }

    @objc func diagnose(_ call: CAPPluginCall) {
        call.resolve(["detail": LeapWidgetStorage.diagnose()])
    }

    /// 写入真实 2D 车图（data:image/png;base64,...，来自官方的 /carpicture/key/package 资源包）。
    /// 扩展渲染时优先读共享容器里的这张图，没有才回退到内置的银色默认车图。
    @objc func setCarImage(_ call: CAPPluginCall) {
        guard let raw = call.getString("data"), let comma = raw.range(of: ",") else {
            call.reject("车图数据无效")
            return
        }
        let header = raw[raw.startIndex..<comma.lowerBound]
        guard header.contains("base64"),
              let bytes = Data(base64Encoded: String(raw[comma.upperBound...]), options: .ignoreUnknownCharacters),
              bytes.count > 64 else {
            call.reject("车图数据无效")
            return
        }
        guard let file = LeapWidgetStorage.carImageFile else {
            call.reject("桌面卡片共享存储不可用（" + LeapWidgetStorage.hint() + "）")
            return
        }
        do {
            try bytes.write(to: file, options: .atomic)
        } catch {
            call.reject("车图写入失败：" + error.localizedDescription)
            return
        }
        WidgetCenter.shared.reloadTimelines(ofKind: "LeapMoreVehicle")
        call.resolve(["bytes": bytes.count])
    }

    @objc func publishQuick(_ call: CAPPluginCall) {
        guard let targets = call.getArray("targets"), let storage,
              let data = try? JSONSerialization.data(withJSONObject: targets, options: .sortedKeys) else {
            call.reject("无法更新快捷控制"); return
        }
        DirectQuickVault.ensureMigrated()
        if storage.data(forKey: "quick-targets") != data {
            storage.set(data, forKey: "quick-targets")
            if #available(iOS 18.0, *) { ControlCenter.shared.reloadAllControls() }
        }
        // 桌面卡片的直控按钮要在扩展进程里自己读登录态和操作密码。
        // 这里把「直控是否真的可用」写进共享容器：不可用时卡片按钮退回「跳 App 控车」，
        // 而不是点了之后停在「请先登录」。
        let direct = DirectQuickVault.sharedGroupUsable && DirectQuickVault.read("leapmotor-session") != nil
        let changed = storage.bool(forKey: "quick-direct") != direct
        storage.set(direct, forKey: "quick-direct")
        if changed { WidgetCenter.shared.reloadTimelines(ofKind: "LeapMoreVehicle") }
        call.resolve(["direct": direct])
    }

    @objc func take(_ call: CAPPluginCall) {
        if let review = storage?.dictionary(forKey: "quick-review") {
            storage?.removeObject(forKey: "quick-review")
            if let at = review["at"] as? Date, (0..<60).contains(Date.now.timeIntervalSince(at)),
               let action = review["action"] as? String, let target = review["target"] as? String {
                call.resolve(["action": action, "target": target]); return
            }
        }
        let action = storage?.string(forKey: "widget-action")
        let at = storage?.object(forKey: "widget-action-at") as? Date
        storage?.removeObject(forKey: "widget-action")
        storage?.removeObject(forKey: "widget-action-at")
        if let action, let at, Date.now.timeIntervalSince(at) < 60 { call.resolve(["action": action]) }
        else { call.resolve() }
    }

    @objc func takeDemo(_ call: CAPPluginCall) {
        call.resolve(["effects": DirectQuickRuntime.takeDemo()])
    }

    @objc func clear(_ call: CAPPluginCall) {
        _ = DirectQuickRuntime.takeDemo()
        storage?.removeObject(forKey: "vehicle-summary")
        storage?.removeObject(forKey: "vehicle-summary-at")
        if let file = LeapWidgetStorage.summaryFile { try? FileManager.default.removeItem(at: file) }
        if let atFile = LeapWidgetStorage.summaryAtFile { try? FileManager.default.removeItem(at: atFile) }
        if let car = LeapWidgetStorage.carImageFile { try? FileManager.default.removeItem(at: car) }
        storage?.removeObject(forKey: "quick-targets")
        storage?.removeObject(forKey: "quick-pending")
        storage?.removeObject(forKey: "quick-review")
        if #available(iOS 18.0, *) {
            for action in QuickVehicleAction.allCases { storage?.removeObject(forKey: QuickControlFeedback.key(action)) }
        }
        if #available(iOS 18.0, *) { ControlCenter.shared.reloadAllControls() }
        WidgetCenter.shared.reloadTimelines(ofKind: "LeapMoreVehicle")
        call.resolve()
    }
}

@objc(LeapSettingsPlugin)
final class LeapSettingsPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    let identifier = "LeapSettingsPlugin"
    let jsName = "LeapSettings"
    let pluginMethods: [CAPPluginMethod] = ["open", "openAmap", "saveCsv", "saveText", "saveRewardImage", "getAppIcon", "setAppIcon"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private var pendingExport: (call: CAPPluginCall, folder: URL)?

    @objc func getAppIcon(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let app = UIApplication.shared
            let icon = app.alternateIconName == "AppIconOriginal" ? "original" : "simple"
            call.resolve(["icon": icon, "canChange": app.supportsAlternateIcons])
        }
    }

    @objc func setAppIcon(_ call: CAPPluginCall) {
        guard let icon = call.getString("icon"), ["simple", "original"].contains(icon) else {
            call.reject("应用图标无效")
            return
        }
        DispatchQueue.main.async {
            let app = UIApplication.shared
            guard app.supportsAlternateIcons else { call.reject("当前系统不支持更换桌面图标"); return }
            let name = icon == "original" ? "AppIconOriginal" : nil
            guard app.alternateIconName != name else { call.resolve(); return }
            app.setAlternateIconName(name) { error in
                if error == nil { call.resolve() } else { call.reject("系统未能切换应用图标") }
            }
        }
    }

    @objc func openAmap(_ call: CAPPluginCall) {
        guard let appText = call.getString("app"), let app = URL(string: appText), app.scheme == "iosamap", app.host == "path",
              let webText = call.getString("web"), let web = URL(string: webText), web.scheme == "https",
              web.host == "uri.amap.com", web.path == "/navigation" else {
            call.reject("导航地址无效")
            return
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(app) { opened in
                if opened { call.resolve(); return }
                UIApplication.shared.open(web) { fallback in
                    if fallback { call.resolve() } else { call.reject("无法打开高德地图") }
                }
            }
        }
    }

    @objc func saveCsv(_ call: CAPPluginCall) { saveText(call) }

    @objc func saveText(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), name.range(of: #"^[a-zA-Z0-9_-]+\.(?:csv|txt)$"#, options: .regularExpression) != nil,
              let text = call.getString("text") else {
            call.reject("文件名或文本无效")
            return
        }
        exportFile(call, name: name) { file in
            try text.write(to: file, atomically: true, encoding: .utf8)
        }
    }

    @objc func saveRewardImage(_ call: CAPPluginCall) {
        guard let image = Bundle.main.url(forResource: "wechat-reward-qr", withExtension: "png", subdirectory: "public/assets") else {
            call.reject("找不到微信赞赏码")
            return
        }
        exportFile(call, name: "LeapMore-微信赞赏码.png") { file in
            try FileManager.default.copyItem(at: image, to: file)
        }
    }

    private func exportFile(_ call: CAPPluginCall, name: String, prepare: @escaping (URL) throws -> Void) {
        DispatchQueue.main.async {
            guard let controller = self.bridge?.viewController, self.pendingExport == nil else {
                call.reject("无法打开系统保存窗口")
                return
            }
            let manager = FileManager.default
            let folder = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let file = folder.appendingPathComponent(name)
            do {
                try manager.createDirectory(at: folder, withIntermediateDirectories: false)
                try prepare(file)
            } catch {
                try? manager.removeItem(at: folder)
                call.reject("无法准备导出文件")
                return
            }
            self.pendingExport = (call, folder)
            let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
            picker.delegate = self
            controller.present(picker, animated: true)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finishExport(saved: !urls.isEmpty)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finishExport(saved: false)
    }

    private func finishExport(saved: Bool) {
        guard let export = pendingExport else { return }
        pendingExport = nil
        try? FileManager.default.removeItem(at: export.folder)
        export.call.resolve(["saved": saved])
    }

    @objc func open(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("无法打开系统设置")
                return
            }
            UIApplication.shared.open(url) { ok in
                if ok { call.resolve() } else { call.reject("无法打开系统设置") }
            }
        }
    }
}

@objc(LeapRecorderPlugin)
final class LeapRecorderPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapRecorderPlugin"
    let jsName = "LeapRecorder"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)]

    @objc func clear(_ call: CAPPluginCall) {
        guard let vehicle = call.getString("vehicle"), !vehicle.isEmpty else {
            call.reject("车辆未选择")
            return
        }
        do {
            let manager = FileManager.default
            let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: false)
            let name = SHA256.hash(data: Data(vehicle.utf8)).map { String(format: "%02x", $0) }.joined()
            let file = support.appendingPathComponent("LeapMoreLocation").appendingPathComponent(name).appendingPathExtension("json")
            if manager.fileExists(atPath: file.path) { try manager.removeItem(at: file) }
            call.resolve()
        } catch let error as CocoaError where error.code == .fileNoSuchFile {
            call.resolve()
        } catch {
            call.reject("无法清理旧版定位采样")
        }
    }
}
