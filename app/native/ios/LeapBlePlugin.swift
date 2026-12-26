import Capacitor
import CoreBluetooth
import Foundation

/// 通用 BLE GATT 桥：只负责扫描/连接/订阅/分片写入/读 RSSI，协议与加解密全部在 JS 侧完成。
/// 支持两种服务布局：
///  - T03：服务 FFF0 / 特征 FFF1（Notify + Write），广播厂商数据 0xAAFF 前 8 字节为 MD5(VIN)[8..16]；
///  - FFFE：服务 FFFE / 特征 FFF2（Notify + Write）。
@objc(LeapBlePlugin)
final class LeapBlePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapBlePlugin"
    let jsName = "LeapBle"
    let pluginMethods: [CAPPluginMethod] = [
        "status", "startScan", "stopScan", "connect", "disconnect", "readRssi", "write", "setAutoReconnect", "setRssiPolling",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let t03ServiceUUID = CBUUID(string: "0000FFF0-0000-1000-8000-00805F9B34FB")
    private let t03CharacteristicUUID = CBUUID(string: "0000FFF1-0000-1000-8000-00805F9B34FB")
    private let ffeServiceUUID = CBUUID(string: "0000FFFE-0000-1000-8000-00805F9B34FB")
    private let ffeCharacteristicUUID = CBUUID(string: "0000FFF2-0000-1000-8000-00805F9B34FB")
    private let restoreIdentifier = "com.leapmore.app.ble.central"

    private var central: CBCentralManager?
    private var peripherals: [UUID: CBPeripheral] = [:]
    private var scanCall: CAPPluginCall?
    private var activePeripheral: CBPeripheral?
    private var controlCharacteristic: CBCharacteristic?
    private var activeProfile = "ffe"
    private var targetIdentifier: UUID?
    private var autoReconnect = false
    private var userDisconnected = false
    private var reconnectWork: DispatchWorkItem?
    private var connectTimeoutWork: DispatchWorkItem?
    private var rssiPollTimer: DispatchSourceTimer?

    private var writeCall: CAPPluginCall?
    private var writeChunks: [Data] = []
    private var writeIndex = 0
    private var writeType: CBCharacteristicWriteType = .withResponse
    private var writeActive = false

    override func load() {
        super.load()
        central = CBCentralManager(delegate: self, queue: .main, options: [
            CBCentralManagerOptionRestoreIdentifierKey: restoreIdentifier,
            CBCentralManagerOptionShowPowerAlertKey: true,
        ])
    }

    private func ensureCentral() -> CBCentralManager {
        if let central { return central }
        let manager = CBCentralManager(delegate: self, queue: .main, options: [
            CBCentralManagerOptionRestoreIdentifierKey: restoreIdentifier,
            CBCentralManagerOptionShowPowerAlertKey: true,
        ])
        central = manager
        return manager
    }

    private func stateName(_ state: CBManagerState) -> String {
        switch state {
        case .poweredOn: return "poweredOn"
        case .poweredOff: return "poweredOff"
        case .unauthorized: return "unauthorized"
        case .unsupported: return "unsupported"
        case .resetting: return "resetting"
        default: return "unknown"
        }
    }

    private func emit(_ payload: [String: Any]) {
        notifyListeners("bleEvent", data: payload)
    }

    private func emitError(_ message: String, stage: String = "") {
        var payload: [String: Any] = ["type": "error", "message": message]
        if !stage.isEmpty { payload["stage"] = stage }
        emit(payload)
    }

    @objc func status(_ call: CAPPluginCall) {
        let manager = ensureCentral()
        call.resolve(["state": stateName(manager.state), "platform": "ios"])
    }

    @objc func startScan(_ call: CAPPluginCall) {
        let manager = ensureCentral()
        guard manager.state == .poweredOn else {
            call.reject("蓝牙未开启，请在系统设置中打开蓝牙并允许本 App 使用蓝牙")
            return
        }
        cancelReconnect()
        cancelConnectTimeout()
        stopRssiPolling()
        userDisconnected = false
        peripherals.removeAll()
        manager.stopScan()
        // 同时扫描 T03 的 FFF0 与新协议的 FFFE 服务。
        manager.scanForPeripherals(withServices: [t03ServiceUUID, ffeServiceUUID], options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
        scanCall = call
        call.resolve(["ok": true])
        // 扫描由 JS 侧定时 stopScan 控制；这里无限扫描直到显式停止。
    }

    @objc func stopScan(_ call: CAPPluginCall) {
        ensureCentral().stopScan()
        scanCall?.resolve(["ok": true])
        scanCall = nil
        call.resolve(["ok": true])
    }

    @objc func connect(_ call: CAPPluginCall) {
        guard let raw = call.getString("id"), let uuid = UUID(uuidString: raw) else {
            call.reject("无效的蓝牙设备标识")
            return
        }
        let manager = ensureCentral()
        guard manager.state == .poweredOn else {
            call.reject("蓝牙未开启")
            return
        }
        var peripheral = peripherals[uuid]
        if peripheral == nil {
            peripheral = manager.retrievePeripherals(withIdentifiers: [uuid]).first
        }
        guard let target = peripheral else {
            call.reject("找不到该车辆蓝牙，请重新扫描")
            return
        }
        cancelReconnect()
        manager.stopScan()
        userDisconnected = false
        targetIdentifier = uuid
        peripherals[uuid] = target
        activePeripheral = target
        controlCharacteristic = nil
        activeProfile = "ffe"
        resetWriteState()
        target.delegate = self
        manager.connect(target, options: nil)
        scheduleConnectTimeout(uuid)
        call.resolve(["ok": true])
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        userDisconnected = true
        autoReconnect = false
        cancelReconnect()
        cancelConnectTimeout()
        stopRssiPolling()
        if let peripheral = activePeripheral ?? targetIdentifier.flatMap({ peripherals[$0] }) {
            ensureCentral().cancelPeripheralConnection(peripheral)
        }
        activePeripheral = nil
        controlCharacteristic = nil
        resetWriteState()
        call.resolve(["ok": true])
    }

    @objc func readRssi(_ call: CAPPluginCall) {
        guard let peripheral = activePeripheral else {
            call.reject("蓝牙未连接")
            return
        }
        peripheral.readRSSI()
        call.resolve(["ok": true])
    }

    @objc func setAutoReconnect(_ call: CAPPluginCall) {
        autoReconnect = call.getBool("enabled") ?? false
        if autoReconnect { userDisconnected = false }
        call.resolve(["enabled": autoReconnect])
    }

    /// 已连接状态下由原生定时轮询 RSSI（无感感应/后台更稳定），事件仍通过 bleEvent.rssi 发出。
    @objc func setRssiPolling(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let intervalMs = max(500, call.getInt("intervalMs") ?? 1000)
        stopRssiPolling()
        if enabled && activePeripheral != nil {
            let timer = DispatchSource.makeTimerSource(queue: .main)
            timer.schedule(deadline: .now(), repeating: .milliseconds(intervalMs))
            timer.setEventHandler { [weak self] in
                guard let self, let peripheral = self.activePeripheral else { return }
                peripheral.readRSSI()
            }
            timer.resume()
            rssiPollTimer = timer
        }
        call.resolve(["enabled": enabled])
    }

    private func stopRssiPolling() {
        rssiPollTimer?.cancel()
        rssiPollTimer = nil
    }

    private func scheduleConnectTimeout(_ uuid: UUID) {
        cancelConnectTimeout()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.targetIdentifier == uuid else { return }
            guard self.controlCharacteristic == nil else { return }
            self.emit(["type": "connectFailed", "id": uuid.uuidString, "message": "连接超时（10 秒），未发现车辆蓝牙服务"])
            if let peripheral = self.activePeripheral ?? self.peripherals[uuid] {
                self.ensureCentral().cancelPeripheralConnection(peripheral)
            }
        }
        connectTimeoutWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 10, execute: work)
    }

    private func cancelConnectTimeout() {
        connectTimeoutWork?.cancel()
        connectTimeoutWork = nil
    }

    @objc func write(_ call: CAPPluginCall) {
        guard let base64 = call.getString("data"), let data = Data(base64Encoded: base64), !data.isEmpty else {
            call.reject("蓝牙写入数据无效")
            return
        }
        guard let peripheral = activePeripheral, let characteristic = controlCharacteristic else {
            call.reject("蓝牙服务尚未就绪")
            return
        }
        if writeActive {
            call.reject("上一帧仍在发送")
            return
        }
        let canWrite = characteristic.properties.contains(.write)
        writeType = canWrite ? .withResponse : .withoutResponse
        let mtu = max(peripheral.maximumWriteValueLength(for: writeType), 20)
        // 与官方 App 对齐：分片上限 160 字节（T03）且不小于 20（FFFE 通用）。
        let chunkSize = min(mtu, 160)
        var chunks: [Data] = []
        var offset = 0
        while offset < data.count {
            let end = min(offset + chunkSize, data.count)
            chunks.append(data.subdata(in: offset..<end))
            offset = end
        }
        writeCall = call
        writeChunks = chunks
        writeIndex = 0
        writeActive = true
        sendNextChunk(peripheral: peripheral, characteristic: characteristic)
    }

    private func sendNextChunk(peripheral: CBPeripheral, characteristic: CBCharacteristic) {
        guard writeActive, writeIndex < writeChunks.count else {
            finishWrite(error: nil)
            return
        }
        let chunk = writeChunks[writeIndex]
        if writeType == .withResponse {
            peripheral.writeValue(chunk, for: characteristic, type: .withResponse)
            return
        }
        // Without response: CoreBluetooth 队列可能有限，逐片间隔发送避免丢包。
        peripheral.writeValue(chunk, for: characteristic, type: .withoutResponse)
        writeIndex += 1
        if writeIndex >= writeChunks.count {
            finishWrite(error: nil)
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.022) { [weak self] in
            guard let self, self.writeActive, let p = self.activePeripheral, let c = self.controlCharacteristic else { return }
            self.sendNextChunk(peripheral: p, characteristic: c)
        }
    }

    private func finishWrite(error: String?) {
        let call = writeCall
        let hadError = error != nil
        writeCall = nil
        writeChunks = []
        writeIndex = 0
        writeActive = false
        if let error {
            call?.reject(error)
            emit(["type": "txError", "message": error])
        } else if !hadError {
            call?.resolve(["ok": true])
            emit(["type": "txDone"])
        }
    }

    private func resetWriteState() {
        writeCall?.reject("蓝牙连接已断开")
        writeCall = nil
        writeChunks = []
        writeIndex = 0
        writeActive = false
    }

    private func cancelReconnect() {
        reconnectWork?.cancel()
        reconnectWork = nil
    }

    private func scheduleReconnect(_ uuid: UUID) {
        guard autoReconnect, !userDisconnected else { return }
        cancelReconnect()
        let work = DispatchWorkItem { [weak self] in
            guard let self, let peripheral = self.peripherals[uuid] else { return }
            guard let manager = self.central, manager.state == .poweredOn else { return }
            self.emit(["type": "reconnecting", "id": uuid.uuidString])
            self.activePeripheral = peripheral
            peripheral.delegate = self
            manager.connect(peripheral, options: nil)
        }
        reconnectWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: work)
    }

    // MARK: - 服务/特征选择与就绪回调

    private func beginNotify(_ peripheral: CBPeripheral, _ characteristic: CBCharacteristic, profile: String) {
        activeProfile = profile
        controlCharacteristic = characteristic
        let canNotify = characteristic.properties.contains(.notify) || characteristic.properties.contains(.indicate)
        if !canNotify {
            // 对应官方 App 的「无 CCCD 直接写」路径：不强行开启通知，直接允许写入。
            emitReady(peripheral, characteristic, profile: profile)
            return
        }
        peripheral.setNotifyValue(true, for: characteristic)
    }

    private func emitReady(_ peripheral: CBPeripheral, _ characteristic: CBCharacteristic, profile: String) {
        var properties: [String] = []
        if characteristic.properties.contains(.write) { properties.append("write") }
        if characteristic.properties.contains(.writeWithoutResponse) { properties.append("writeWithoutResponse") }
        if characteristic.properties.contains(.notify) { properties.append("notify") }
        if characteristic.properties.contains(.indicate) { properties.append("indicate") }
        emit([
            "type": "ready",
            "profile": profile,
            "id": peripheral.identifier.uuidString,
            "characteristic": characteristic.uuid.uuidString,
            "properties": properties,
            "mtu": peripheral.maximumWriteValueLength(for: .withResponse),
            "maxWithoutResponse": peripheral.maximumWriteValueLength(for: .withoutResponse),
        ])
    }
}

extension LeapBlePlugin: CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        emit(["type": "state", "state": stateName(central.state)])
        if central.state != .poweredOn && scanCall != nil {
            scanCall?.reject("蓝牙不可用")
            scanCall = nil
        }
    }

    func centralManager(_ central: CBCentralManager, willRestoreState dict: [String: Any]) {
        if let restored = dict[CBCentralManagerRestoredStatePeripheralsKey] as? [CBPeripheral], let first = restored.first {
            peripherals[first.identifier] = first
            first.delegate = self
            activePeripheral = first
            targetIdentifier = first.identifier
            emit(["type": "restored", "id": first.identifier.uuidString, "name": first.name ?? "未知蓝牙设备"])
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let uuidStrings = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID])?.map { $0.uuidString.lowercased() } ?? []
        let manufacturer = (advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data)?.base64EncodedString() ?? ""
        var minor: Int?
        let regex = try? NSRegularExpression(pattern: "^000001([0-9a-f]{2})-0000-1000-8000-00805f9b34fb$", options: [.caseInsensitive])
        for uuid in uuidStrings {
            if let match = regex?.firstMatch(in: uuid, range: NSRange(uuid.startIndex..., in: uuid)),
               let range = Range(match.range(at: 1), in: uuid) {
                minor = Int(uuid[range], radix: 16)
                break
            }
        }
        let localName = (advertisementData[CBAdvertisementDataLocalNameKey] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let peripheralName = (peripheral.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let name = !localName.isEmpty ? localName : (!peripheralName.isEmpty ? peripheralName : "未知蓝牙设备")
        peripherals[peripheral.identifier] = peripheral
        var payload: [String: Any] = [
            "type": "discovered",
            "id": peripheral.identifier.uuidString,
            "name": name,
            "rssi": RSSI.intValue,
            "minor": minor ?? 8,
            "hasMinor": minor != nil,
            "serviceUuids": uuidStrings,
            "manufacturerData": manufacturer,
        ]
        if manufacturer.isEmpty { payload.removeValue(forKey: "manufacturerData") }
        emit(payload)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        cancelConnectTimeout()
        activePeripheral = peripheral
        targetIdentifier = peripheral.identifier
        activeProfile = "ffe"
        controlCharacteristic = nil
        emit(["type": "connected", "id": peripheral.identifier.uuidString, "name": peripheral.name ?? "未知蓝牙设备"])
        peripheral.discoverServices([t03ServiceUUID, ffeServiceUUID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        cancelConnectTimeout()
        emit(["type": "connectFailed", "id": peripheral.identifier.uuidString, "message": error?.localizedDescription ?? "连接失败"])
        scheduleReconnect(peripheral.identifier)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        cancelConnectTimeout()
        stopRssiPolling()
        controlCharacteristic = nil
        activePeripheral = nil
        activeProfile = "ffe"
        resetWriteState()
        emit(["type": "disconnected", "id": peripheral.identifier.uuidString, "message": error?.localizedDescription ?? ""])
        scheduleReconnect(peripheral.identifier)
    }
}

extension LeapBlePlugin: CBPeripheralDelegate {
    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error {
            emitError("发现服务失败：\(error.localizedDescription)", stage: "services")
            return
        }
        let services = peripheral.services ?? []
        guard !services.isEmpty else {
            emitError("未发现车辆蓝牙服务（FFF0/FFFE）", stage: "services")
            return
        }
        if let fff0 = services.first(where: { $0.uuid == t03ServiceUUID }) {
            activeProfile = "t03"
            peripheral.discoverCharacteristics(nil, for: fff0)
        } else if let fffe = services.first(where: { $0.uuid == ffeServiceUUID }) {
            activeProfile = "ffe"
            peripheral.discoverCharacteristics(nil, for: fffe)
        } else {
            let list = services.map { $0.uuid.uuidString }.joined(separator: ",")
            emitError("未发现车辆蓝牙服务 FFF0/FFFE（实际：\(list)）", stage: "services")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let error {
            emitError("发现特征失败：\(error.localizedDescription)", stage: "characteristics")
            return
        }
        if service.uuid == t03ServiceUUID {
            if let characteristic = service.characteristics?.first(where: { $0.uuid == t03CharacteristicUUID }) {
                beginNotify(peripheral, characteristic, profile: "t03")
                return
            }
            // T03 服务存在但缺 FFF1 时回退到 FFFE（如果设备同时暴露）。
            if let fffe = peripheral.services?.first(where: { $0.uuid == ffeServiceUUID }) {
                activeProfile = "ffe"
                peripheral.discoverCharacteristics(nil, for: fffe)
                return
            }
            emitError("未发现 T03 蓝牙特征 FFF1", stage: "characteristics")
            return
        }
        if service.uuid == ffeServiceUUID {
            guard let characteristic = service.characteristics?.first(where: { $0.uuid == ffeCharacteristicUUID }) else {
                emitError("未发现蓝牙钥匙读写特征 FFF2", stage: "characteristics")
                return
            }
            beginNotify(peripheral, characteristic, profile: "ffe")
            return
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard let control = controlCharacteristic, characteristic == control else { return }
        if let error {
            // T03 车辆 FFF1 部分固件没有 CCCD 描述符，允许直接写入（可能收不到通知回执）。
            if activeProfile == "t03" {
                emitReady(peripheral, characteristic, profile: "t03")
                return
            }
            emitError("开启通知失败：\(error.localizedDescription)", stage: "notify")
            return
        }
        if !characteristic.isNotifying {
            if activeProfile == "t03" {
                emitReady(peripheral, characteristic, profile: "t03")
                return
            }
            emitError("蓝牙通知未开启", stage: "notify")
            return
        }
        emitReady(peripheral, characteristic, profile: activeProfile)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            emitError("读取通知失败：\(error.localizedDescription)", stage: "notify")
            return
        }
        guard let value = characteristic.value, !value.isEmpty else { return }
        emit(["type": "data", "data": value.base64EncodedString()])
    }

    func peripheral(_ peripheral: CBPeripheral, didReadRSSI RSSI: NSNumber, error: Error?) {
        if error == nil {
            emit(["type": "rssi", "rssi": RSSI.intValue])
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard writeActive, writeType == .withResponse else { return }
        if let error {
            finishWrite(error: "写入失败：\(error.localizedDescription)")
            return
        }
        writeIndex += 1
        if writeIndex >= writeChunks.count {
            finishWrite(error: nil)
        } else {
            sendNextChunk(peripheral: peripheral, characteristic: characteristic)
        }
    }
}
