import XCTest
@testable import AsiusCore

@MainActor private final class MemoryStore: SessionStorage {
    var state: SessionObject?
    var fail = false
    func read() throws -> SessionObject? { if fail { throw SessionError("Keychain locked") }; return state }
    func write(_ state: SessionObject) throws { if fail { throw SessionError("Keychain locked") }; self.state = state }
}
@MainActor private final class DeviceLink: BluetoothLink {
    let identity = try! SessionCrypto()
    var peer: String { identity.publicKey }
    lazy var secure = SecureSession(identity: identity, transport: "bluetooth")
    var connected = false
    var onMessage: ((String) -> Void)?
    var onClose: ((String?) -> Void)?
    var calls: [SessionObject] = []
    var incomingPeer = ""
    var answer = true
    var pairingEnabled = true
    var blockNonPairingOpen: AsyncReply<Void>? = nil
    func open(deviceId: String, expectedPeer: String?, pairing: Bool, knownPeers: Set<String>) async throws {
        if pairing && !pairingEnabled { throw SessionError("Pairing mode is off") }
        if !pairing, let blocker = blockNonPairingOpen {
            try await blocker.wait(seconds: 5, message: "Background reconnect timed out")
        }
        connected = true
    }
    func send(_ text: String) async throws {
        let envelope = try object(text); incomingPeer = try envelope.string("from")
        let result = try secure.receive(object(envelope.string("payload")))
        if let reply = result.reply { onMessage?(try json(["type": "peer", "from": peer, "to": incomingPeer, "payload": json(reply)])) }
        guard let text = result.text else { return }
        let message = try object(text)
        calls.append(message)
        guard answer else { return }
        if message["type"] as? String == "ble-session" {
            try deliver(["type": "ble-session", "id": message["id"]!, "ready": true])
        } else if message["type"] as? String == "ble-pair-request" {
            try deliver(["type": "pair-response", "publicKey": peer, "name": "Test device", "deviceType": "asius-v0"])
        } else if message["method"] != nil {
            let result: Any = (message["params"] as? SessionObject)?["message"] ?? NSNull()
            try deliver(["jsonrpc": "2.0", "id": message["id"]!, "result": result])
        }
    }
    func deliver(_ body: SessionObject) throws {
        onMessage?(try json(["type": "peer", "to": incomingPeer, "from": peer, "payload": json(secure.encrypt(incomingPeer, text: json(body)))]))
    }
    func close() {
        connected = false; secure.clear()
        blockNonPairingOpen?.fail(SessionError("Bluetooth disconnected")); blockNonPairingOpen = nil
    }
}
@MainActor private final class TestRelay: RelayConnection {
    var onMessage: ((SessionObject) -> Void)?
    var onClose: ((String, String?) -> Void)?
    var sent = [String]()
    let identity: SessionCrypto
    let secure: SecureSession
    var sequence: Int64 = 0
    init(identity: SessionCrypto) { self.identity = identity; secure = SecureSession(identity: identity, transport: "web") }
    func deliver(_ wire: SessionObject) throws {
        sequence += 1
        onMessage?(["type": "peer", "from": identity.publicKey, "to": app, "payload": try json(wire)])
    }
    var app: String = ""
    var isConnected = false
    func open(url: String, identity: SessionCrypto) async throws { app = identity.publicKey; isConnected = true }
    func join(_ peer: String, invitation: String?, handoff: Bool) async throws { isConnected = true }
    func leave(_ peer: String) {
        guard peer == identity.publicKey && isConnected else { return }
        isConnected = false; onClose?(peer, nil)
    }
    func connected(_ peer: String) -> Bool { isConnected && peer == identity.publicKey }
    func canSend(_ peer: String) -> Bool { connected(peer) }
    func send(_ text: String) async throws {
        sent.append(text)
        let result = try secure.receive(object(object(text).string("payload")))
        if let reply = result.reply { try deliver(reply) }
    }
    func close() { isConnected = false }
}

final class SessionTests: XCTestCase {
    @MainActor func testSelectingAnAlreadyOpenQRRoomReportsConnected() async throws {
        let store = MemoryStore(); let device = DeviceLink(); let relay = TestRelay(identity: device.identity)
        let session = DeviceSession(store: store, bluetooth: device, automatic: false, relayFactory: { relay })
        defer { session.close() }
        store.state = ["privateKey": try SessionCrypto().privateKey, "peers": [device.peer: ["publicKey": device.peer]]]
        _ = try session.initialize()
        try await session.openRelayRoom(peer: device.peer, invitation: "test invitation")
        try session.configure(["peer": device.peer, "relay": "wss://api.asius.ai"])
        XCTAssertEqual((session.snapshot()["web"] as? SessionObject)?["connected"] as? Bool, true)
        XCTAssertTrue(relay.isConnected)
    }
    @MainActor func testServerUrlsPersistAcrossNativeRestarts() async throws {
        let (session, store, device) = try setup()
        defer { session.close() }
        let key = session.publicKey
        let urls: SessionObject = ["api": "https://api.example", "storage": "https://storage.example:8443"]
        _ = try session.initialize(serverUrls: urls)
        XCTAssertEqual(try ServerUrls.parse(store.state?["serverUrls"] as? SessionObject), try ServerUrls.parse(urls))
        XCTAssertEqual(session.publicKey, key)
        let restored = DeviceSession(store: store, bluetooth: device, automatic: false)
        defer { restored.close() }
        _ = try restored.initialize()
        try restored.updatePeers([:])
        XCTAssertEqual(try ServerUrls.parse(store.state?["serverUrls"] as? SessionObject), try ServerUrls.parse(urls))
        store.fail = true
        XCTAssertThrowsError(try restored.initialize(serverUrls: ServerUrls().object))
        store.fail = false
        try restored.updatePeers([:])
        XCTAssertEqual(try ServerUrls.parse(store.state?["serverUrls"] as? SessionObject), try ServerUrls.parse(urls))
    }
    @MainActor private func setup() throws -> (DeviceSession, MemoryStore, DeviceLink) {
        let store = MemoryStore(); let device = DeviceLink()
        let session = DeviceSession(store: store, bluetooth: device, automatic: false)
        store.state = ["privateKey": try SessionCrypto().privateKey, "peers": [device.peer: ["publicKey": device.peer, "label": "Existing"]], "bluetoothDevices": [device.peer: "test-peripheral"]]
        XCTAssertNil(try session.initialize()["privateKey"])
        return (session, store, device)
    }
    @MainActor func testNativeStorageReloadAndFailedResetPreserveIdentity() async throws {
        let (session, store, device) = try setup()
        let key = session.publicKey
        XCTAssertNil(session.snapshot()["privateKey"])
        let restored = DeviceSession(store: store, bluetooth: device, automatic: false)
        _ = try restored.initialize()
        XCTAssertEqual(restored.publicKey, key)
        XCTAssertEqual(restored.savedDevices[device.peer], "test-peripheral")
        store.fail = true
        XCTAssertThrowsError(try session.initialize(reset: true))
        XCTAssertEqual(session.publicKey, key)
        store.fail = false
        _ = try session.initialize(reset: true)
        XCTAssertNotEqual(session.publicKey, key)
        XCTAssertTrue(session.savedDevices.isEmpty)
        XCTAssertTrue((session.snapshot()["peers"] as! [String: SessionObject]).isEmpty)
        session.close(); restored.close()
    }
    @MainActor func testOfflineCallsAndNativeTelemetryWithoutUI() async throws {
        let (session, _, device) = try setup()
        _ = try await session.connectBluetooth(deviceId: "test-peripheral", expectedPeer: device.peer, pair: false)
        let response = try await session.call(peer: device.peer, method: "echo", params: ["message": "offline"])
        XCTAssertEqual(response as? String, "offline")
        session.listener = nil
        XCTAssertTrue(device.connected)
        try device.deliver(["type": "event", "name": "liveState", "payload": ["stream": "test", "sequence": 1, "full": true, "changes": ["bootId": "test", "sampledAt": 1.0, "ignition": true, "deviceName": "Asius test"]]])
        let events = session.snapshot()["events"] as! [SessionObject]
        XCTAssertEqual(events.count, 1)
        XCTAssertEqual((events[0]["payload"] as? SessionObject)?["ignition"] as? Bool, true)
        session.setActive(false)
        XCTAssertFalse(device.connected)
        session.close()
    }
    @MainActor func testPairingAndForgetAreNativeOwned() async throws {
        let store = MemoryStore(); let device = DeviceLink()
        let session = DeviceSession(store: store, bluetooth: device, automatic: false)
        _ = try session.initialize()
        _ = try await session.connectBluetooth(deviceId: "new-peripheral", expectedPeer: nil, pair: true)
        try session.updatePeers([device.peer: ["label": "Renamed"], "unpaired": ["publicKey": "unpaired"]])
        let peers = session.snapshot()["peers"] as! [String: SessionObject]
        XCTAssertEqual(session.snapshot()["selected"] as? String, device.peer)
        XCTAssertEqual(peers[device.peer]?["label"] as? String, "Renamed")
        XCTAssertEqual((peers[device.peer]?["permissions"] as? SessionObject)?["write"] as? Bool, true)
        XCTAssertNil(peers["unpaired"])
        try session.forget(peer: device.peer)
        XCTAssertFalse(device.connected)
        XCTAssertNil(session.savedDevices[device.peer])
        session.close()
    }
    @MainActor func testStorageOnlyPeersDoNotConnectOverRelayOrBluetooth() async throws {
        let store = MemoryStore(); let device = DeviceLink(); let relay = TestRelay(identity: device.identity)
        let session = DeviceSession(store: store, bluetooth: device, automatic: false, relayFactory: { relay })
        defer { session.close() }
        store.state = ["privateKey": try SessionCrypto().privateKey, "peers": [device.peer: ["publicKey": device.peer, "permissions": ["storage": true, "read": false, "write": false]]], "selected": device.peer, "bluetoothDevices": [device.peer: "test-peripheral"]]
        let snap = try session.initialize()
        XCTAssertEqual(snap["selected"] as? String, device.peer)
        try await session.connect(url: "wss://api.asius.ai")
        XCTAssertFalse(relay.isConnected)
        do {
            _ = try await session.connectBluetooth(deviceId: "test-peripheral", expectedPeer: device.peer, pair: false)
            XCTFail("Expected storage-only peer to refuse Bluetooth connection")
        } catch {}
        XCTAssertFalse(device.connected)
    }
    @MainActor func testDisconnectRejectsPendingCalls() async throws {
        let (session, _, device) = try setup()
        _ = try await session.connectBluetooth(deviceId: "test-peripheral", expectedPeer: device.peer, pair: false)
        device.answer = false
        let request = Task { try await session.call(peer: device.peer, method: "echo", params: ["message": "pending"]) }
        try await Task.sleep(nanoseconds: 30_000_000)
        session.close(kind: "bluetooth")
        do { _ = try await request.value; XCTFail("Expected a disconnected request to fail") } catch {}
        XCTAssertEqual((session.snapshot()["diagnostics"] as? SessionObject)?["pendingRequests"] as? Int, 0)
        session.close()
    }
    @MainActor func testCancelledDestinationSelectionDoesNotRestartNavigation() async throws {
        let (session, _, device) = try setup()
        try session.configure(["peer": device.peer])
        _ = try await session.connectBluetooth(deviceId: "test-peripheral", expectedPeer: device.peer, pair: false)
        let search = NavigationSearch(session: session)
        let place = try XCTUnwrap(NavigationPlace(["latitude": 59.44, "longitude": 24.75, "name": "Harbour"]))
        let cancelled = Task { try await search.navigate(peer: device.peer, place: place) }
        cancelled.cancel()
        do { try await cancelled.value; XCTFail("Cancelled selection succeeded") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertFalse(device.calls.contains { $0["method"] as? String == "setNavigationDestination" })

        device.answer = false
        let pending = Task { try await search.navigate(peer: device.peer, place: place) }
        for _ in 0..<100 {
            if device.calls.contains(where: { $0["method"] as? String == "setNavigationDestination" }) { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        let request = try XCTUnwrap(device.calls.first { $0["method"] as? String == "setNavigationDestination" })
        pending.cancel()
        try device.deliver(["jsonrpc": "2.0", "id": request["id"]!, "result": NSNull()])
        do { try await pending.value; XCTFail("Late reply resumed cancelled selection") }
        catch { XCTAssertTrue(error is CancellationError) }
        session.close()
    }
    @MainActor func testRelayRejectsReplayAndDoesNotSurviveBackgroundWithoutGPS() async throws {
        let store = MemoryStore(); let device = DeviceLink(); let relay = TestRelay(identity: device.identity)
        let session = DeviceSession(store: store, bluetooth: device, automatic: false, relayFactory: { relay })
        store.state = ["privateKey": try SessionCrypto().privateKey, "peers": [device.peer: ["publicKey": device.peer]], "selected": device.peer]
        _ = try session.initialize()
        try await session.connect(url: "wss://api.asius.ai")
        for _ in 0..<100 {
            if relay.secure.ready(session.publicKey) { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        var count = 0
        session.listener = { if $0["type"] as? String == "event" { count += 1 } }
        let payload = try json(relay.secure.encrypt(session.publicKey, text: json(["type": "event", "name": "liveState", "payload": ["stream": "test", "sequence": 1, "full": true, "changes": ["bootId": "test", "sampledAt": 1.0, "ignition": false]]])))
        let envelope: SessionObject = ["type": "peer", "from": device.peer, "to": session.publicKey, "payload": payload]
        relay.onMessage?(envelope); relay.onMessage?(envelope)
        XCTAssertEqual(count, 1)
        session.setActive(false)
        XCTAssertFalse(relay.isConnected)
        session.close()
    }
    @MainActor func testExplicitPairingCancelsBackgroundBluetoothReconnect() async throws {
        let store = MemoryStore(); let device = DeviceLink()
        let offlinePeer = try SessionCrypto().publicKey
        store.state = [
            "privateKey": try SessionCrypto().privateKey,
            "peers": [offlinePeer: ["publicKey": offlinePeer, "label": "Office"]],
            "bluetoothDevices": [offlinePeer: "offline-peripheral"],
            "selected": offlinePeer,
        ]
        let session = DeviceSession(store: store, bluetooth: device, automatic: false)
        defer { session.close() }
        _ = try session.initialize()
        device.blockNonPairingOpen = AsyncReply<Void>()
        let bgReconnect = Task { try await session.connectBluetooth(deviceId: "offline-peripheral", expectedPeer: offlinePeer, pair: false) }
        try await Task.sleep(nanoseconds: 20_000_000)

        // Entering pairing mode and pairing a new device must preempt the stuck background reconnect.
        try session.configure(["peer": offlinePeer, "pairing": true])
        let paired = try await session.connectBluetooth(deviceId: "bench-peripheral", expectedPeer: nil, pair: true)
        XCTAssertEqual(paired["publicKey"] as? String, device.peer)
        XCTAssertEqual(session.selectedPeer, device.peer)
        do { _ = try await bgReconnect.value; XCTFail("Expected background reconnect to be cancelled") } catch {}
    }
}
