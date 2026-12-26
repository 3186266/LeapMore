import Capacitor
import CoreBluetooth
import Foundation

/// 通用 BLE GATT 桥：只负责扫描/连接/订阅/分片写入/读 RSSI，协议与加解密全部在 JS 侧完成。
/// 对应零跑蓝牙数字钥匙服务 FFFE / 特征 FFF2（Notify + Write）。
@objc(LeapBlePlugin)
final class LeapBlePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LeapBlePlugin"
    let jsName = "LeapBle"
    let pluginMethods: [CAPPluginMethod] = [
        "status", "startScan", "stopScan", "connect", "disconnect", "readRssi", "write", "setAutoReconnect",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let serviceUUID = CBUUID(string: "0000FFFE-0000-1000-8000-00805F9B34FB")
    private let characteristicUUID = CBUUID(string: "0000FFF2-0000-1000-8000-00805F9B34FB")
    private let restoreIdentifier = "com.leapmore.app.ble.central"

    private var central: CBCentralManager?
    private var peripherals: [UUID: CBPeripheral] = [:]
    private var scanCall: CAPPluginCall?
    private var activePeripheral: CBPeripheral?
    private var controlCharacteristic: CBCharacteristic?
    private var targetIdentifier: UUID?
    private var autoReconnect = false
    private var userDisconnected = false
    private var reconnectWork: DispatchWorkItem?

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
        userDisconnected = false
        peripherals.removeAll()
        manager.stopScan()
        manager.scanForPeripherals(withServices: [serviceUUID], options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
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
        resetWriteState()
        target.delegate = self
        manager.connect(target, options: nil)
        call.resolve(["ok": true])
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        userDisconnected = true
        autoReconnect = false
        cancelReconnect()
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
        let chunkSize = min(max(mtu, 20), 180)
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
            emit(["type": "restored", "id": first.identifier.uuidString, "name": first.name ?? "零跑车辆"])
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let uuidStrings = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID])?.map { $0.uuidString.lowercased() } ?? []
        var minor: Int?
        let regex = try? NSRegularExpression(pattern: "^000001([0-9a-f]{2})-0000-1000-8000-00805f9b34fb$", options: [.caseInsensitive])
        for uuid in uuidStrings {
            if let match = regex?.firstMatch(in: uuid, range: NSRange(uuid.startIndex..., in: uuid)),
               let range = Range(match.range(at: 1), in: uuid) {
                minor = Int(uuid[range], radix: 16)
                break
            }
        }
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            ?? peripheral.name ?? "零跑车辆"
        peripherals[peripheral.identifier] = peripheral
        emit([
            "type": "discovered",
            "id": peripheral.identifier.uuidString,
            "name": name.isEmpty ? "零跑车辆" : name,
            "rssi": RSSI.intValue,
            "minor": minor ?? 8,
            "hasMinor": minor != nil,
            "serviceUuids": uuidStrings,
        ])
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        activePeripheral = peripheral
        targetIdentifier = peripheral.identifier
        emit(["type": "connected", "id": peripheral.identifier.uuidString, "name": peripheral.name ?? "零跑车辆"])
        peripheral.discoverServices([serviceUUID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        emit(["type": "connectFailed", "id": peripheral.identifier.uuidString, "message": error?.localizedDescription ?? "连接失败"])
        scheduleReconnect(peripheral.identifier)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        controlCharacteristic = nil
        activePeripheral = nil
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
        guard let service = peripheral.services?.first(where: { $0.uuid == serviceUUID }) else {
            emitError("未发现车辆蓝牙服务 FFFE", stage: "services")
            return
        }
        peripheral.discoverCharacteristics(nil, for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let error {
            emitError("发现特征失败：\(error.localizedDescription)", stage: "characteristics")
            return
        }
        guard let characteristic = service.characteristics?.first(where: { $0.uuid == characteristicUUID }) else {
            emitError("未发现蓝牙钥匙读写特征 FFF2", stage: "characteristics")
            return
        }
        controlCharacteristic = characteristic
        peripheral.setNotifyValue(true, for: characteristic)
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            emitError("开启通知失败：\(error.localizedDescription)", stage: "notify")
            return
        }
        guard characteristic.isNotifying else {
            emitError("蓝牙通知未开启", stage: "notify")
            return
        }
        var properties: [String] = []
        if characteristic.properties.contains(.write) { properties.append("write") }
        if characteristic.properties.contains(.writeWithoutResponse) { properties.append("writeWithoutResponse") }
        if characteristic.properties.contains(.notify) { properties.append("notify") }
        emit([
            "type": "ready",
            "id": peripheral.identifier.uuidString,
            "characteristic": characteristic.uuid.uuidString,
            "properties": properties,
            "mtu": peripheral.maximumWriteValueLength(for: .withResponse),
        ])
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
