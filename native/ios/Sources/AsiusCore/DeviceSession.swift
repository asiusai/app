import Foundation

/// The app owns this session. Capacitor and React only attach observers and issue commands.
@MainActor public final class DeviceSession {
    public var listener: ((SessionObject) -> Void)?
    private let store: SessionStorage
    private let ble: BluetoothLink
    private let relayFactory: @MainActor () -> RelayConnection
    private let automatic: Bool
    private var identity: SessionCrypto?
    private var authenticatedHttp: AuthenticatedHttp?
    private var recordingKeys: RecordingKeys?
    private var sessions: [String: SecureSession] = [:]
    private var handshakes: [String: AsyncReply<Void>] = [:]
    private var outgoing: [String: Task<Bool, Error>] = [:]
    private var transportRevision: [String: Int] = [:]
    private var peerRevision: [String: Int] = [:]
    private var peers: [String: SessionObject] = [:]
    private var devices: [String: String] = [:]
    private var selected = ""
    private var active = true
    private var pairing = false
    private var apiOrigin = "https://api.asius.ai"
    private var relayURL = "wss://api.asius.ai"
    private var storageOrigin = "https://storage.asius.ai"
    private var relay: RelayConnection?
    private var relayReady = false
    private var relayConnectedAt = 0.0
    private var webLastSeen: [String: Double] = [:]
    private struct WebProbe { let peer: String; let started: Double }
    private var webProbe: WebProbe?
    private var opening: AsyncReply<Void>?
    private var webState = transport("web")
    private var bleState = transport("bluetooth")
    private var bleAuthorized = false
    private var bleBusy = false
    private var blePairing = false
    private var generation = 0
    private var bleGeneration = 0
    private var lastBleReceive = 0.0
    private var pingId = ""
    private var pingSentAt = 0.0
    private var pending: [String: Pending] = [:]
    private var pairings: [String: Pairing] = [:]
    private let liveStates = LiveStateDecoder()
    private lazy var httpProxy = HttpProxy(call: { [weak self] peer, method, params in
        guard let self else { throw SessionError("Device session closed") }
        try require(self.peers[peer] != nil, "Unknown device")
        guard let result = try await self.call(peer: peer, method: method, params: params, timeout: 15) as? SessionObject else { throw SessionError("Invalid proxy reply") }
        return result
    })
    private var latest: [String: SessionObject] = [:]
    private var clockSyncs: [String: Double] = [:]
    private var loop: Task<Void, Never>?
    private var bluetoothAttempts = 0
    private var relayAttempts = 0
    private var messagesReceived = 0
    private struct Pending { let peer: String; let kind: String; let result: AsyncReply<Any> }
    private struct Pairing { let kind: String; let result: AsyncReply<SessionObject> }
    public var publicKey: String { identity?.publicKey ?? "" }
    public var savedDevices: [String: String] { devices }
    public var selectedPeer: String { selected }
    public var isActive: Bool { active }
    private func peerPermissions(_ peer: String) -> SessionObject? { peers[peer]?["permissions"] as? SessionObject }
    private func isStoragePeer(_ peer: String) -> Bool {
        if let perms = peerPermissions(peer) {
            return (perms["read"] as? Bool ?? false) == false && (perms["write"] as? Bool ?? false) == false
        }
        return peers[peer]?["role"] as? String == "storage"
    }
    // Only write peers sync the device clock and serve device HTTP requests (VamOS docs/vamosd.md, "Permissions").
    private func hasWriteRole(_ peer: String) -> Bool {
        guard peers[peer] != nil else { return false }
        if let perms = peerPermissions(peer) { return perms["write"] as? Bool ?? false }
        return (peers[peer]?["role"] as? String ?? "write") == "write"
    }
    private static var uptime: Double { ProcessInfo.processInfo.systemUptime }
    private static var milliseconds: Double { Date().timeIntervalSince1970 * 1000 }

    public init(store: SessionStorage, bluetooth: BluetoothLink, automatic: Bool = true, relayFactory: @escaping @MainActor () -> RelayConnection = { RelayLink() }) {
        self.store = store; ble = bluetooth; self.automatic = automatic; self.relayFactory = relayFactory
        ble.onMessage = { [weak self] text in self?.handle(text, kind: "bluetooth") }
        ble.onClose = { [weak self] error in
            guard let self else { return }
            self.bleAuthorized = false; self.rejectPending("bluetooth")
            self.state("bluetooth", peer: self.selected, error: error)
            // CoreBluetooth callbacks wake iOS. Reconnect from the event, not a background JS timer.
            self.tick()
        }
    }
    public func hasIdentity() throws -> Bool { try identity != nil || store.read() != nil }
    public func initialize(reset: Bool = false, serverUrls: SessionObject? = nil) throws -> SessionObject {
        let requested = try serverUrls.map { try ServerUrls.parse($0) }
        if let identity, !reset {
            if let urls = requested, urls != ServerUrls(api: apiOrigin, storage: storageOrigin) {
                try persist(urls: urls)
                if relayURL != urls.relay { closeRelay() }
                apiOrigin = urls.api; relayURL = urls.relay; storageOrigin = urls.storage
                authenticatedHttp = AuthenticatedHttp(identity: identity, storageOrigin: storageOrigin, apiOrigin: apiOrigin)
            }
            return snapshot()
        }
        let saved = try reset ? nil : store.read()
        let source = saved ?? [:]
        let urls = try requested ?? ServerUrls.parse(source["serverUrls"] as? SessionObject)
        let key = try saved == nil ? nil : SessionCrypto.unb64(source.string("privateKey"))
        let next = try SessionCrypto(seed: key)
        let nextRecordingKeys = try RecordingKeys(root: SessionCrypto.unb64(next.privateKey))
        let nextPeers = source["peers"] as? [String: SessionObject] ?? [:]
        let nextDevices = source["bluetoothDevices"] as? [String: String] ?? [:]
        let nextSelected = source["selected"] as? String ?? ""
        // Commit before closing the old session. Storage failure must not erase the current identity.
        try store.write(["privateKey": next.privateKey, "peers": nextPeers, "bluetoothDevices": nextDevices, "selected": nextSelected, "serverUrls": urls.object])
        close(); identity = next; recordingKeys = nextRecordingKeys; peers = nextPeers; devices = nextDevices; selected = nextSelected
        apiOrigin = urls.api; relayURL = urls.relay; storageOrigin = urls.storage
        authenticatedHttp = AuthenticatedHttp(identity: next, storageOrigin: storageOrigin, apiOrigin: apiOrigin)
        sessions["web"] = SecureSession(identity: next, transport: "web")
        sessions["bluetooth"] = SecureSession(identity: next, transport: "bluetooth")
        if automatic {
            loop = Task { [weak self] in
                var count = 0
                while !Task.isCancelled {
                    guard let self else { return }
                    if count % 5 == 0 { self.tick() }; count += 1
                    self.checkRelayHealth()
                    do { try await Task.sleep(nanoseconds: 1_000_000_000) } catch { return }
                }
            }
        }
        return snapshot()
    }
    public func unwrapRecordingKey(document: SessionObject, keyId: String) throws -> Data {
        guard let recordingKeys else { throw SessionError("App identity is not loaded") }
        return try recordingKeys.unwrap(document: document, keyId: keyId, recipient: publicKey)
    }
    public func snapshot() -> SessionObject {
        let result: SessionObject = ["publicKey": publicKey, "selected": selected, "peers": peers, "bluetoothDevices": devices,
            "web": webState, "bluetooth": bleState,
            "events": latest.values.filter { Self.milliseconds - ($0["receivedAt"] as? Double ?? 0) < 5000 },
            "diagnostics": ["implementation": "swift", "bluetoothAttempts": bluetoothAttempts, "relayAttempts": relayAttempts,
                            "messagesReceived": messagesReceived, "pendingRequests": pending.count, "active": active]]
        return result
    }
    private func persist(urls: ServerUrls? = nil) throws {
        guard let identity else { return }
        try store.write(["privateKey": identity.privateKey, "peers": peers, "bluetoothDevices": devices, "selected": selected, "serverUrls": (urls ?? ServerUrls(api: apiOrigin, storage: storageOrigin)).object])
    }
    public func updatePeers(_ values: [String: SessionObject]) throws {
        let previous = peers
        for key in peers.keys {
            for field in ["label", "deviceType"] {
                if let value = values[key]?[field] as? String { peers[key]?[field] = value }
            }
        }
        do { try persist() } catch { peers = previous; throw error }
    }
    public func configure(_ options: SessionObject) throws {
        let previousSelected = selected
        let previousDevices = devices
        let next = options["peer"] as? String ?? ""
        if selected != next { relay?.leave(selected); relayReady = false; closeBluetooth(); selected = next }
        // Native pairing is authoritative. UI can supply identifiers migrated from the older app.
        for (peer, id) in options["bluetoothDevices"] as? [String: String] ?? [:] where peers[peer] != nil { devices[peer] = id }
        pairing = options["pairing"] as? Bool ?? false
        let url = options["relay"] as? String ?? relayURL
        let relayChanged = relayURL != url
        if relayChanged { closeRelay(); relayURL = url }
        // QR pairing can open this room before the UI selects its device.
        if !relayReady && peers[selected] != nil && !isStoragePeer(selected) && relay?.connected(selected) == true {
            relayReady = true; relayConnectedAt = Self.uptime; state("web", connected: true)
        }
        if pairing && (!bleBusy || !blePairing) { closeBluetooth() }
        // Page switches reconfigure often. Write the Keychain only when saved state changed.
        if selected != previousSelected || devices != previousDevices || relayChanged { try persist() }
        tick(); emit("snapshot", snapshot())
    }
    public func setActive(_ active: Bool) {
        self.active = active
        tick()
        if active && identity != nil { emit("snapshot", snapshot()) }
    }
    private func emit(_ type: String, _ values: SessionObject = [:]) {
        guard active else { return }
        var event = values; event["type"] = type; listener?(event)
    }
    private static func transport(_ kind: String, connected: Bool = false, connecting: Bool = false, peer: String = "", error: String? = nil) -> SessionObject {
        var state: SessionObject = ["kind": kind, "connected": connected, "connecting": connecting]
        if !peer.isEmpty { state["peer"] = peer }
        if let error { state["error"] = error }
        return state
    }
    private func state(_ kind: String, connected: Bool = false, connecting: Bool = false, peer: String = "", error: String? = nil) {
        let value = Self.transport(kind, connected: connected, connecting: connecting, peer: peer, error: error)
        if kind == "web" { webState = value } else { bleState = value }
        emit("transport", value)
    }
    private func tick() {
        guard identity != nil else { return }
        // iOS has no general always-running service. Relay is foreground-only.
        // A storage app reads recordings from the storage server only. The device refuses its sessions.
        let wantConnection = active && !isStoragePeer(selected)
        checkRelayHealth()
        if wantConnection && !relayURL.isEmpty && !selected.isEmpty && relay?.connected(selected) != true && opening == nil && automatic { Task { try? await connect(url: relayURL) } }
        if !active { closeRelay() }
        if !active && !bleBusy { closeBluetooth() }
        if wantConnection && !pairing && !bleAuthorized && !bleBusy, peers[selected] != nil, let id = devices[selected], automatic {
            Task { try? await connectBluetooth(deviceId: id, expectedPeer: selected, pair: false) }
        }
        if bleAuthorized && wantConnection {
            if Self.uptime - lastBleReceive > 30 { closeBluetooth() }
            else { Task { _ = try? await send(peer: selected, text: json(["type": "ble-ping", "id": UUID().uuidString]), preferred: "bluetooth") } }
        }
    }
    private func checkRelayHealth() {
        guard active, relayReady, !pairing, pairings.isEmpty, peers[selected] != nil, !isStoragePeer(selected) else { webProbe = nil; return }
        if webProbe?.peer != selected { webProbe = nil }
        let now = Self.uptime
        if let probe = webProbe {
            if now - probe.started >= 3 { closeRelay(); tick() }
            return
        }
        guard now - (webLastSeen[selected] ?? relayConnectedAt) >= 5 else { return }
        let peer = selected
        webProbe = WebProbe(peer: peer, started: now)
        // Use the relay even when Bluetooth works. Device traffic cancels the probe.
        // The watchdog bounds the whole request, including session setup and send.
        Task { _ = try? await request(peer: peer, body: ["jsonrpc": "2.0", "method": "echo",
            "params": ["message": UUID().uuidString]], kind: "web", timeout: 3) }
    }
    private func relayLink() async throws -> RelayConnection {
        if let relay { return relay }
        guard let identity else { throw SessionError("App identity is not loaded") }
        let link = relayFactory(); relay = link
        link.onMessage = { [weak self, weak link] body in
            guard let self, let link, self.relay === link else { return }
            do {
                try self.receive(body, kind: "web")
            } catch { self.emit("error", ["message": error.localizedDescription]) }
        }
        link.onClose = { [weak self, weak link] peer, error in
            guard let self else { return }
            self.peerRevision[peer, default: 0] += 1
            self.sessions["web"]?.forget(peer)
            let reason = error ?? "Room closed"
            if self.pairings[peer]?.kind == "web" { self.pairings[peer]?.result.fail(SessionError(reason)) }
            self.handshakes.removeValue(forKey: "web:" + peer)?.fail(SessionError(reason))
            for waiting in self.pending.values where waiting.kind == "web" && waiting.peer == peer { waiting.result.fail(SessionError(reason)) }
            if self.selected == peer && self.relay === link { self.relayReady = false; self.webLastSeen.removeValue(forKey: peer); self.webProbe = nil; self.state("web", error: error) }
        }
        try await link.open(url: relayURL, identity: identity)
        return link
    }
    public func openRelayRoom(peer: String, invitation: String? = nil, handoff: Bool = false) async throws {
        try await relayLink().join(peer, invitation: invitation, handoff: handoff)
    }
    public func closeRelayRoom(peer: String) { relay?.leave(peer) }
    public func connect(url: String) async throws {
        try require(!url.isEmpty, "Relay is disabled. Use Bluetooth.")
        if relayURL != url { closeRelay(); relayURL = url }
        if selected.isEmpty { _ = try await relayLink(); return }
        if isStoragePeer(selected) { return }
        if relay?.connected(selected) == true { return }
        if let opening { try await opening.wait(seconds: 16, message: "Room admission timed out"); return }
        let opening = AsyncReply<Void>(); self.opening = opening
        relayAttempts += 1; state("web", connecting: true)
        let peer = selected
        do {
            try await openRelayRoom(peer: peer)
            if selected == peer { relayReady = true; relayConnectedAt = Self.uptime; webLastSeen.removeAll(); state("web", connected: true) }
            opening.succeed(())
            Task { _ = try? await send(peer: peer, text: json(["type": "event", "name": "session"]), preferred: "web") }
        } catch { opening.fail(error); state("web", error: error.localizedDescription); if self.opening === opening { self.opening = nil }; throw error }
        if self.opening === opening { self.opening = nil }
    }
    public func connectBluetooth(deviceId: String, expectedPeer: String?, pair: Bool) async throws -> SessionObject {
        if bleBusy {
            try require(pair && !blePairing, "Bluetooth is already connecting")
            closeBluetooth()
        }
        try require(identity != nil, "App identity is not loaded")
        if !pair, let expectedPeer { try require(!isStoragePeer(expectedPeer), "This app can view recordings only for this device") }
        closeBluetooth(); bleBusy = true; blePairing = pair; bluetoothAttempts += 1
        let revision = bleGeneration
        state("bluetooth", connecting: true, peer: expectedPeer ?? "")
        defer { if revision == bleGeneration { bleBusy = false; blePairing = false } }
        do {
            try await ble.open(deviceId: deviceId, expectedPeer: expectedPeer, pairing: pair, knownPeers: Set(peers.keys))
            try require(revision == bleGeneration && ble.connected, "Bluetooth connection was replaced")
            let peer = ble.peer
            if pair {
                let confirmation = AsyncReply<SessionObject>()
                pairings[peer] = Pairing(kind: "bluetooth", result: confirmation)
                defer { if pairings[peer]?.result === confirmation { pairings.removeValue(forKey: peer) } }
                let text = try json(["type": "ble-pair-request", "publicKey": publicKey, "storagePublicKey": recordingKeys!.publicKey, "id": UUID().uuidString, "label": "iOS app"])
                try require(try await send(peer: peer, text: text, preferred: "bluetooth", handshake: true), "Bluetooth is disconnected")
                _ = try await confirmation.wait(seconds: 20, message: "Device pairing timed out")
            } else {
                try require(peers[peer] != nil, "Pair this device before connecting")
                try require(!isStoragePeer(peer), "This app can view recordings only for this device")
                _ = try await request(peer: peer, body: ["type": "ble-session"], kind: "bluetooth", timeout: 10, handshake: true)
            }
            try require(revision == bleGeneration && ble.connected && peers[peer] != nil, "Bluetooth connection was replaced")
            devices[peer] = deviceId; selected = peer
            try persist()
            bleAuthorized = true; lastBleReceive = Self.uptime
            state("bluetooth", connected: true, peer: peer); syncClock(peer)
            return ["publicKey": peer, "deviceId": deviceId]
        } catch {
            if revision == bleGeneration { bleBusy = false; blePairing = false; closeBluetooth(); state("bluetooth", peer: expectedPeer ?? selected, error: error.localizedDescription) }
            throw error
        }
    }
    private func handle(_ text: String, kind: String) {
        do { try receive(object(text), kind: kind) } catch { emit("error", ["message": error.localizedDescription]) }
    }
    private func receive(_ body: SessionObject, kind: String) throws {
        guard identity != nil else { return }
        if kind == "bluetooth" && body["type"] as? String == "peer" && body["to"] as? String != publicKey { return }
        if body["type"] as? String == "error" { emit("error", ["message": body["error"] ?? "Relay error"]); return }
        try require(body["type"] as? String == "peer" && body["to"] as? String == publicKey, "Unexpected message recipient")
        let from = try body.string("from")
        if kind == "bluetooth" { try require(from == ble.peer, "Unexpected Bluetooth sender") }
        let wire = try object(body.string("payload"))
        try require(wire["from"] as? String == from && (wire["type"] as? String == "status" || wire["to"] as? String == publicKey), "Session envelope mismatch")
        guard let session = sessions[kind] else { return }
        let result = try session.receive(wire)
        if let reply = result.reply {
            let revision = transportRevision[kind, default: 0]
            let peerVersion = peerRevision[from]
            Task { if revision == self.transportRevision[kind, default: 0] && (kind != "web" || peerVersion == self.peerRevision[from]) { _ = try? await self.sendWire(reply, kind: kind) } }
        }
        if result.ready { handshakes[kind + ":" + from]?.succeed(()) }
        guard let text = result.text else { return }
        try receiveText(text, from: from, kind: kind)
    }
    private func receiveText(_ text: String, from: String, kind: String) throws {
        messagesReceived += 1
        if kind == "web" && peers[from] != nil {
            webLastSeen[from] = Self.uptime
            if webProbe?.peer == from { webProbe = nil }
        }
        if kind == "bluetooth" { lastBleReceive = Self.uptime }
        emit("activity", ["kind": kind, "peer": from])
        let message = try object(text)
        let id = message["id"] as? String ?? ""
        if let waiting = pending[id], waiting.peer == from && waiting.kind == kind {
            if let error = message["error"] {
                waiting.result.fail(DeviceRpcError.from(error))
            } else if message["type"] as? String == "ble-session" {
                try require(message["ready"] as? Bool == true, "Bluetooth authorization failed"); waiting.result.succeed(true)
            } else if message["jsonrpc"] as? String == "2.0", let result = message["result"] { waiting.result.succeed(result) }
            return
        }
        switch message["type"] as? String {
        case "pair-response":
            guard let confirmation = pairings[from], confirmation.kind == kind else { return }
            try require(message["publicKey"] as? String == from, "Pairing identity mismatch")
            let rawPerms = message["permissions"] as? SessionObject
            let write = rawPerms?["write"] as? Bool ?? true
            let read = (rawPerms?["read"] as? Bool ?? true) || write
            let storage = (rawPerms?["storage"] as? Bool ?? true) || write
            let permissions: SessionObject = ["storage": storage, "read": read, "write": write]
            let name = (message["name"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "Device"
            let peer: SessionObject = ["publicKey": from, "label": name, "deviceType": message["deviceType"] as? String ?? "", "permissions": permissions]
            let old = peers[from]; peers[from] = peer
            do { try persist() } catch { peers[from] = old; confirmation.result.fail(error); throw error }
            confirmation.result.succeed(peer); emit("paired", ["peer": peer])
        case "ble-error":
            let error = DeviceRpcError.from(message["error"])
            if pairings[from]?.kind == kind { pairings[from]?.result.fail(error) }
            emit("pairError", ["from": from, "message": error.message, "code": error.code ?? NSNull()])
        case "event":
            let name = try message.string("name")
            var payload: Any = message["payload"] ?? NSNull()
            if name == "liveState" {
                guard peers[from] != nil else { return }
                guard let state = liveStates.receive(peer: from, kind: kind, value: payload as? SessionObject) else { return }
                payload = state
            }
            let event: SessionObject = ["name": name, "payload": payload, "from": from, "receivedAt": Self.milliseconds]
            if name == "liveState" && peers[from] != nil {
                latest[from] = event
                if hasWriteRole(from) { httpProxy.update(peer: from, requests: (payload as? SessionObject)?["httpRequests"]) }
                if let label = (payload as? SessionObject)?["deviceName"] as? String, !label.isEmpty, peers[from]?["label"] as? String != label {
                    peers[from]?["label"] = label; try persist()
                }
            }
            emit("event", event)
        case "ble-pong":
            if kind == "bluetooth" && id == pingId { emit("bleLatency", ["peer": from, "milliseconds": (Self.uptime - pingSentAt) * 1000]); pingId = "" }
        default: emit("message", ["from": from, "text": text, "kind": kind])
        }
        syncClock(from)
    }
    private func sendWire(_ wire: SessionObject, kind: String) async throws -> Bool {
        let envelope: SessionObject = ["type": "peer", "from": publicKey, "to": try wire.string("to"), "payload": try json(wire)]
        if kind == "bluetooth" {
            guard ble.connected && ble.peer == wire["to"] as? String else { return false }
            try await ble.send(json(envelope)); return true
        }
        guard let relay, relay.canSend(try wire.string("to")) else { return false }
        try await relay.send(json(envelope)); return true
    }
    private func establish(_ peer: String, kind: String) async throws {
        guard let session = sessions[kind] else { throw SessionError("Identity is not loaded") }
        if session.ready(peer) { return }
        let key = kind + ":" + peer
        if let waiting = handshakes[key] { try await waiting.wait(seconds: 15, message: "Secure session timed out"); return }
        let waiting = AsyncReply<Void>(); handshakes[key] = waiting
        defer { if handshakes[key] === waiting { handshakes.removeValue(forKey: key) } }
        try require(try await sendWire(session.begin(peer), kind: kind), "Could not start secure session")
        try await waiting.wait(seconds: 15, message: "Secure session timed out")
    }
    public func send(peer: String, text: String, preferred: String? = nil, handshake: Bool = false) async throws -> Bool {
        try require(identity != nil, "App identity is not loaded")
        let viaBle = preferred != "web" && ble.peer == peer && ble.connected && (bleAuthorized || handshake)
        if preferred == "bluetooth" && !viaBle { return false }
        let kind = viaBle ? "bluetooth" : "web"
        if !viaBle && relay?.canSend(peer) != true { return false }
        let revision = transportRevision[kind, default: 0]
        let peerVersion = peerRevision[peer]
        try await establish(peer, kind: kind)
        let previous = outgoing[kind]
        let task = Task<Bool, Error> { [self] in
            _ = try? await previous?.value
            guard revision == transportRevision[kind, default: 0], let session = sessions[kind] else { return false }
            guard kind != "web" || peerVersion == peerRevision[peer] else { return false }
            if viaBle, let ping = try? object(text), ping["type"] as? String == "ble-ping" { pingId = ping["id"] as? String ?? ""; pingSentAt = Self.uptime }
            return try await sendWire(session.encrypt(peer, text: text), kind: kind)
        }
        outgoing[kind] = task
        return try await task.value
    }
    private func request(peer: String, body: SessionObject, kind: String, timeout: Double, handshake: Bool = false) async throws -> Any {
        let id = UUID().uuidString
        var body = body; body["id"] = id
        let reply = AsyncReply<Any>(); pending[id] = Pending(peer: peer, kind: kind, result: reply)
        defer { pending.removeValue(forKey: id) }
        try require(try await send(peer: peer, text: json(body), preferred: kind, handshake: handshake), "Device transport is disconnected")
        return try await reply.wait(seconds: timeout, message: "\(body["method"] as? String ?? "Bluetooth session") timed out")
    }
    public func call(peer: String, method: String, params: Any? = nil, timeout: Double = 10) async throws -> Any {
        try require(peers[peer] != nil, "Device is not paired")
        let hasLease = (params as? SessionObject)?["lease"] as? String != nil
        let networkOnly = method == "startStream" && !hasLease
        let kind = !networkOnly && bleAuthorized && ble.peer == peer ? "bluetooth" : "web"
        try require(!networkOnly || relayReady, "Connect to the internet for video")
        var body: SessionObject = ["jsonrpc": "2.0", "method": method]
        if let params, !(params is NSNull) { body["params"] = params }
        return try await request(peer: peer, body: body, kind: kind, timeout: min(900, max(0.1, timeout)))
    }
    public func pair(token: String) async throws -> SessionObject {
        let parts = token.split(separator: ".")
        try require(parts.count == 3, "Invalid pairing token")
        let data = try object(String(decoding: SessionCrypto.unb64(String(parts[1])), as: UTF8.self))
        let peer = try data.string("to")
        let verified = try SessionCrypto.verifyToken(token, peer: peer)
        try require(verified["type"] as? String == "pair", "Invalid pairing invitation")
        try await openRelayRoom(peer: peer, invitation: verified.string("jti"))
        try require(pairings[peer] == nil, "Pairing is already in progress")
        let reply = AsyncReply<SessionObject>(); pairings[peer] = Pairing(kind: "web", result: reply)
        defer { if pairings[peer]?.result === reply { pairings.removeValue(forKey: peer) } }
        try require(try await send(peer: peer, text: json(["type": "pair-request", "publicKey": publicKey, "storagePublicKey": recordingKeys!.publicKey, "pairToken": token, "label": "iOS app"]), preferred: "web"), "Relay is disconnected")
        return try await reply.wait(seconds: 20, message: "Device pairing timed out")
    }
    public func cancelPair(peer: String) { pairings.removeValue(forKey: peer)?.result.fail(SessionError("Pairing cancelled")) }
    public func authenticatedRequest(service: String, path: String, method: String, body: String?, storageOrigin: String? = nil) async throws -> SessionObject {
        guard let authenticatedHttp else { throw SessionError("App identity is not loaded") }
        return try await authenticatedHttp.request(service: service, path: path, method: method, body: body, requestedStorageOrigin: storageOrigin)
    }
    public func forget(peer: String) throws {
        let oldPeers = peers; let oldDevices = devices; let oldSelected = selected
        peers.removeValue(forKey: peer); devices.removeValue(forKey: peer)
        if selected == peer { selected = "" }
        do { try persist() } catch { peers = oldPeers; devices = oldDevices; selected = oldSelected; throw error }
        closeRelayRoom(peer: peer)
        cancelPair(peer: peer); latest.removeValue(forKey: peer); clockSyncs.removeValue(forKey: peer)
        if ble.peer == peer { closeBluetooth() }
    }
    private func syncClock(_ peer: String) {
        guard automatic, hasWriteRole(peer), Self.uptime - (clockSyncs[peer] ?? -60) >= 60 else { return }
        clockSyncs[peer] = Self.uptime
        Task {
            do {
                let challenge = try await call(peer: peer, method: "getTimeChallenge") as? SessionObject
                if let value = challenge?["challenge"] { _ = try await call(peer: peer, method: "syncTime", params: ["challenge": value, "unixTimeMs": Self.milliseconds]) }
            } catch { /* Reattempt after the next clock synchronization interval. */ }
        }
    }
    private func rejectPending(_ kind: String) {
        transportRevision[kind, default: 0] += 1
        sessions[kind]?.clear()
        for (key, waiting) in handshakes where key.hasPrefix(kind + ":") { waiting.fail(SessionError("Connection closed")); handshakes.removeValue(forKey: key) }
        outgoing.removeValue(forKey: kind)

        for item in pending.values where item.kind == kind { item.result.fail(SessionError("\(kind) connection closed")) }
        for item in pairings.values where item.kind == kind { item.result.fail(SessionError("\(kind) connection closed")) }
    }
    private func closeRelay() {
        let old = relay; relay = nil; relayReady = false; webProbe = nil; webLastSeen.removeAll(); old?.close()
        opening?.fail(SessionError("Relay connection closed")); opening = nil
        rejectPending("web"); state("web")
    }
    private func closeBluetooth() {
        bleGeneration += 1; bleBusy = false; blePairing = false; bleAuthorized = false; pingId = ""
        ble.close(); rejectPending("bluetooth"); state("bluetooth", peer: selected)
    }
    public func close(kind: String? = nil) {
        if kind == nil {
            generation += 1; loop?.cancel(); loop = nil
            latest.removeAll(); clockSyncs.removeAll()
            for item in pairings.values { item.result.fail(SessionError("Session closed")) }; pairings.removeAll()
        }
        if kind != "bluetooth" { closeRelay() }
        if kind != "web" { closeBluetooth() }
    }

}
