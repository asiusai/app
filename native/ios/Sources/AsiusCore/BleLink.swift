#if canImport(CoreBluetooth)
import CoreBluetooth
import Foundation

/// One central manager and one selected peripheral. iOS handles OS bonding when required by GATT.
// The central manager and all delegate callbacks use the main queue.
@MainActor public final class BleLink: NSObject, BluetoothLink, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
    public static let service = CBUUID(string: "84a48ccf-5c26-56f7-91b8-5c39abd40cb9")
    public static let pairingService = CBUUID(string: "49898f6f-f19b-51a5-bbf6-9e41be3161a9")
    private static let rx = CBUUID(string: "756e901e-4d8e-53ca-a196-41927498a27d")
    private static let tx = CBUUID(string: "6871393b-21dc-5830-b5b1-0debe5fd29c8")
    private static let status = CBUUID(string: "0673914b-aee6-53b5-bb41-53674b7f9510")
    public var onMessage: ((String) -> Void)?
    public var onClose: ((String?) -> Void)?
    public private(set) var peer = ""
    public private(set) var connected = false
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var discovered: [String: CBPeripheral] = [:]
    private var discoveredNames: [String: String] = [:]
    private var scanServices: [CBUUID] = []
    private var scanListener: (([SessionObject]) -> Void)?
    private var power: AsyncReply<Void>?
    private var ready: AsyncReply<Void>?
    private var operation: AsyncReply<Data>?
    private var operationKind = ""
    private var hello: AsyncReply<SessionObject>?
    private var characteristics: [CBUUID: CBCharacteristic] = [:]
    private let assembler = BleFrames.Assembler()
    private var frameBytes = 20
    private var writeTail: Task<Void, Error>?
    private var writeNumber = 0
    private var writeCapacity: AsyncReply<Void>?
    private var generation = 0
    public override init() { super.init() }

    private func poweredOn() async throws -> CBCentralManager {
        if central == nil { central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: true]) }
        guard let central else { throw SessionError("Bluetooth is unavailable") }
        if central.state == .unknown || central.state == .resetting {
            if power == nil { power = AsyncReply<Void>() }
            try await power!.wait(seconds: 30, message: "Bluetooth is not ready. Check Bluetooth permission.")
        }
        try require(central.state == .poweredOn, central.state == .unauthorized ? "Allow Bluetooth for Asius in phone settings." : "Turn on Bluetooth")
        return central
    }
    public func scan(pairing: Bool, _ listener: @escaping ([SessionObject]) -> Void) async throws {
        let central = try await poweredOn()
        try Task.checkCancellation()
        stopScan(); discovered.removeAll(); discoveredNames.removeAll(); scanListener = listener
        scanServices = pairing ? [Self.pairingService] : [Self.service, Self.pairingService]
        listener([])
        central.scanForPeripherals(withServices: scanServices, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
    }
    public func stopScan() { central?.stopScan(); scanListener = nil }
    public func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn { power?.succeed(()); power = nil; return }
        if central.state == .unknown || central.state == .resetting { return }
        let message = central.state == .unauthorized ? "Allow Bluetooth for Asius in phone settings." : "Turn on Bluetooth"
        let error = SessionError(message)
        power?.fail(error); power = nil; ready?.fail(error); operation?.fail(error); hello?.fail(error)
        let hadConnection = peripheral != nil
        close(); stopScan()
        if hadConnection { onClose?(message) }
    }
    public func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        guard scanListener != nil, let services = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID],
              services.contains(where: { scanServices.contains($0) }) else { return }
        discovered[peripheral.identifier.uuidString] = peripheral
        discoveredNames[peripheral.identifier.uuidString] = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? peripheral.name ?? "Asius device"
        let list = discovered.values.map { ["id": $0.identifier.uuidString, "name": discoveredNames[$0.identifier.uuidString] ?? "Asius device"] as SessionObject }
            .sorted { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
        scanListener?(list)
    }
    public func open(deviceId: String, expectedPeer: String?, pairing: Bool, knownPeers: Set<String>) async throws {
        close()
        let central = try await poweredOn()
        stopScan()
        guard let id = UUID(uuidString: deviceId), let peripheral = discovered[deviceId] ?? central.retrievePeripherals(withIdentifiers: [id]).first else {
            throw SessionError("Saved Bluetooth device was not found. Select it again.")
        }
        let revision = generation
        self.peripheral = peripheral; peripheral.delegate = self
        let ready = AsyncReply<Void>(); self.ready = ready
        central.connect(peripheral)
        do {
            try await ready.wait(seconds: 20, message: "Bluetooth connection timed out")
            let data = try await Self.readStatus({
                try await self.perform("read") { peripheral.readValue(for: try self.characteristic(Self.status)) }
            }, rediscover: {
                try require(self.generation == revision && peripheral.state == .connected, "Bluetooth connection was replaced")
                let discovery = AsyncReply<Void>(); self.ready = discovery
                self.characteristics.removeAll()
                peripheral.discoverServices([Self.service])
                try await discovery.wait(seconds: 10, message: "Bluetooth service discovery timed out")
            })
            let status = try object(String(decoding: data, as: UTF8.self))
            try require(status["v"] as? Int == Protocols.bluetooth && status["pairingMode"] is Bool, "Update the device Bluetooth software")
            peer = try status.string("publicKey")
            try require((try? SessionCrypto.unbase58(peer)) != nil, "Device identity is unavailable. Check device setup before pairing.")
            if let expectedPeer, !expectedPeer.isEmpty { try require(peer == expectedPeer, "Selected Bluetooth device does not match this device") }
            try require(knownPeers.contains(peer) || (pairing && status["pairingMode"] as? Bool == true), "Device pairing mode is off. Hold the device button for 3 seconds until the lights blink blue.")
            let secured = try await Self.readSecureStatus({
                try await self.perform("secureRead", timeout: 65) { peripheral.readValue(for: try self.characteristic(Self.rx)) }
            }, connected: { self.generation == revision && peripheral.state == .connected })
            try require(secured == Data([1]), "Invalid Bluetooth security status")
            let hello = AsyncReply<SessionObject>(); self.hello = hello
            _ = try await perform("notify", timeout: 65) { peripheral.setNotifyValue(true, for: try characteristic(Self.tx)) }
            let localMaximum = min(180, peripheral.maximumWriteValueLength(for: .withoutResponse))
            try require(localMaximum > 6, "Bluetooth frame size is too small")
            let greeting = try json(["type": "hello", "v": Protocols.bluetooth, "maxFrameBytes": localMaximum])
            try await self.send(greeting)
            let response = try await hello.wait(seconds: 10, message: "Bluetooth handshake timed out")
            try require(response["v"] as? Int == Protocols.bluetooth && response["publicKey"] as? String == peer && (response["deviceType"] as? String)?.hasPrefix(Protocols.deviceTypePrefix) == true, "Invalid Bluetooth device identity")
            guard let maximum = response["maxFrameBytes"] as? Int else { throw SessionError("Missing Bluetooth frame size") }
            frameBytes = min(localMaximum, maximum)
            try require(frameBytes > 6 && revision == generation && peripheral.state == .connected, "Bluetooth connection was replaced")
            connected = true; self.hello = nil; self.ready = nil
        } catch { if generation == revision { close() }; throw error }
    }
    static func readStatus(_ read: () async throws -> Data, rediscover: () async throws -> Void) async throws -> Data {
        for attempt in 0..<3 {
            do { return try await read() }
            catch {
                // Let CoreBluetooth invalidate its cached handles before retrying
                // this public read. Authenticated commands are never replayed.
                let failure = error as NSError
                guard attempt < 2, failure.domain == CBATTErrorDomain,
                      failure.code == CBATTError.Code.invalidHandle.rawValue else { throw error }
                try await Task.sleep(nanoseconds: 500_000_000)
                try await rediscover()
            }
        }
        throw SessionError("Bluetooth service discovery failed")
    }
    static func readSecureStatus(_ read: () async throws -> Data, connected: () -> Bool) async throws -> Data {
        for attempt in 0..<3 {
            do { return try await read() }
            catch {
                // BlueZ can briefly lose the peripheral object when iOS completes
                // its first bond and resolves the private address. Only repeat
                // this read, never a command.
                let failure = error as NSError
                guard attempt < 2, failure.domain == CBATTErrorDomain,
                      failure.code == CBATTError.Code.unlikelyError.rawValue,
                      connected() else { throw error }
                try await Task.sleep(nanoseconds: UInt64(attempt + 1) * 1_000_000_000)
                try require(connected(), "Bluetooth connection was replaced")
            }
        }
        throw SessionError("Bluetooth security setup failed")
    }
    private func characteristic(_ uuid: CBUUID) throws -> CBCharacteristic {
        guard let value = characteristics[uuid] else { throw SessionError("The device does not provide the Asius Bluetooth service") }
        return value
    }
    private func perform(_ kind: String, timeout: Double = 15, start: () throws -> Void) async throws -> Data {
        try require(operation == nil && peripheral?.state == .connected, "Bluetooth is disconnected or busy")
        let reply = AsyncReply<Data>(); operation = reply; operationKind = kind
        defer { if operation === reply { operation = nil; operationKind = "" } }
        try start()
        return try await reply.wait(seconds: timeout, message: "Bluetooth \(kind) timed out")
    }
    public func send(_ text: String) async throws {
        let previous = writeTail; let revision = generation
        writeNumber += 1; let number = writeNumber
        let task = Task { [self] in
            _ = try? await previous?.value
            try Task.checkCancellation()
            try require(generation == revision, "Bluetooth connection was replaced")
            for frame in try BleFrames.encode(BleWire.encode(text), frameBytes: frameBytes) {
                try Task.checkCancellation()
                guard let peripheral, generation == revision else { throw SessionError("Bluetooth disconnected") }
                if connected {
                    if !peripheral.canSendWriteWithoutResponse {
                        let capacity = AsyncReply<Void>(); writeCapacity = capacity
                        defer { if writeCapacity === capacity { writeCapacity = nil } }
                        try await capacity.wait(seconds: 15, message: "Bluetooth write timed out")
                    }
                    try require(generation == revision && peripheral.state == .connected, "Bluetooth disconnected")
                    peripheral.writeValue(frame, for: try characteristic(Self.rx), type: .withoutResponse)
                } else {
                    _ = try await perform("write", timeout: 65) {
                        peripheral.writeValue(frame, for: try characteristic(Self.rx), type: .withResponse)
                    }
                }
            }
        }
        writeTail = task
        defer { if number == writeNumber { writeTail = nil } }
        try await task.value
    }
    public func close() {
        generation += 1; connected = false
        let old = peripheral; peripheral = nil
        ready?.fail(SessionError("Bluetooth disconnected")); ready = nil
        operation?.fail(SessionError("Bluetooth disconnected")); operation = nil; operationKind = ""
        hello?.fail(SessionError("Bluetooth disconnected")); hello = nil
        writeCapacity?.fail(SessionError("Bluetooth disconnected")); writeCapacity = nil
        writeTail?.cancel(); writeTail = nil
        assembler.reset(); characteristics.removeAll(); frameBytes = 20
        if let old { old.delegate = nil; central?.cancelPeripheralConnection(old) }
    }
    public func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard self.peripheral === peripheral else { return }
        peripheral.discoverServices([Self.service])
    }
    public func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        guard self.peripheral === peripheral else { return }
        ready?.fail(error ?? SessionError("Bluetooth connection failed"))
    }
    public func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        guard self.peripheral === peripheral else { return }
        close(); onClose?(error?.localizedDescription)
    }
    public func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        guard self.peripheral === peripheral else { return }
        if let error { ready?.fail(error); return }
        guard let service = peripheral.services?.first(where: { $0.uuid == Self.service }) else { ready?.fail(SessionError("Missing Asius Bluetooth service")); return }
        peripheral.discoverCharacteristics([Self.rx, Self.tx, Self.status], for: service)
    }
    public func peripheral(_ peripheral: CBPeripheral, didModifyServices invalidatedServices: [CBService]) {
        guard self.peripheral === peripheral, invalidatedServices.contains(where: { $0.uuid == Self.service }) else { return }
        if connected {
            close(); onClose?("Bluetooth service changed")
        } else {
            characteristics.removeAll()
            peripheral.discoverServices([Self.service])
        }
    }
    public func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        guard self.peripheral === peripheral else { return }
        if let error { ready?.fail(error); return }
        for item in service.characteristics ?? [] { characteristics[item.uuid] = item }
        if [Self.rx, Self.tx, Self.status].allSatisfy({ characteristics[$0] != nil }) { ready?.succeed(()) }
        else { ready?.fail(SessionError("Missing Asius Bluetooth characteristics")) }
    }
    public func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        guard self.peripheral === peripheral, characteristic.uuid == Self.tx, operationKind == "notify" else { return }
        if let error { operation?.fail(error) }
        else if !characteristic.isNotifying { operation?.fail(SessionError("Bluetooth notifications are unavailable")) }
        else { operation?.succeed(Data()) }
    }
    public func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        guard self.peripheral === peripheral else { return }
        writeCapacity?.succeed(())
    }
    public func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        guard self.peripheral === peripheral, characteristic.uuid == Self.rx, operationKind == "write" else { return }
        if let error { operation?.fail(error) } else { operation?.succeed(Data()) }
    }
    public func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard self.peripheral === peripheral else { return }
        if (characteristic.uuid == Self.status && operationKind == "read") ||
           (characteristic.uuid == Self.rx && operationKind == "secureRead") {
            if let error { operation?.fail(error) } else { operation?.succeed(characteristic.value ?? Data()) }; return
        }
        guard characteristic.uuid == Self.tx else { return }
        if let error { hello?.fail(error); return }
        guard let data = characteristic.value else { return }
        do {
            guard let bytes = try assembler.feed(data) else { return }
            let text = try BleWire.decode(bytes)
            let body = try object(text)
            if body["type"] as? String == "hello" { hello?.succeed(body) } else { onMessage?(text) }
        } catch { hello?.fail(error) }
    }
}
#endif
