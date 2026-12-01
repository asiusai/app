// Simulator target only. Uses the production CarPlay controller and encrypted session.
// No real Bluetooth peripheral, relay, account or device is accessible from this target.
import AsiusCore
import CryptoKit
import UIKit

@main final class CarPlaySimulatorApp: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        setbuf(stdout, nil)
        _ = AsiusRuntime.shared
        return true
    }
}

final class CarPlaySimulatorPhoneScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let controller = UIViewController()
        controller.view.backgroundColor = .systemBackground
        let label = UILabel()
        label.text = "Asius CarPlay test\n\nSimulated device data\nOpen Asius Test on the CarPlay display."
        label.numberOfLines = 0; label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        controller.view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerYAnchor.constraint(equalTo: controller.view.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: controller.view.leadingAnchor, constant: 24),
            label.trailingAnchor.constraint(equalTo: controller.view.trailingAnchor, constant: -24)
        ])
        window = UIWindow(windowScene: scene); window?.rootViewController = controller; window?.makeKeyAndVisible()
    }
}

@MainActor final class AsiusRuntime {
    static let shared = AsiusRuntime()
    let device = SimulatedCarDevice()
    let session: DeviceSession
    private var activity = SessionActivity()
    private var loop: Task<Void, Never>?
    private init() {
        let store = SimulatorStore()
        session = DeviceSession(store: store, bluetooth: device, automatic: false)
        do {
            try store.write(["privateKey": SessionCrypto().privateKey, "recordingKey": RecordingKeys().saved,
                "peers": [device.peer: ["publicKey": device.peer, "label": "Asius simulator"]],
                "selected": device.peer, "bluetoothDevices": [device.peer: "simulator"]])
            _ = try session.initialize()
        } catch { fatalError("Simulator setup: \(error)") }
        loop = Task { [weak self] in
            guard let self else { return }
            do {
                _ = try await session.connectBluetooth(deviceId: "simulator", expectedPeer: device.peer, pair: false)
                try await checkDeviceFlow()
                while !Task.isCancelled {
                    try device.publish()
                    checkCommand()
                    try await Task.sleep(nanoseconds: 500_000_000)
                }
            } catch { print("SIMULATOR ERROR: \(error)") }
        }
    }
    func setCarPlayActive(_ scene: String, active: Bool) {
        activity.set(scene, active: active)
        session.setActive(activity.isActive)
    }
    private func checkDeviceFlow() async throws {
        let search = NavigationSearch(session: session)
        let places = try await search.recent(peer: device.peer)
        guard places.count == 3 else { throw SessionError("Recent destinations failed") }
        let results = try await search.search("Tallinn", searchSession: "test", position: nil, peer: device.peer)
        let place = try await search.retrieve(results[0], searchSession: "test", peer: device.peer)
        try await search.navigate(peer: device.peer, place: place)
        try device.publish()
        let events = session.snapshot()["events"] as? [SessionObject] ?? []
        let state = CarNavigationState(event: events.first, snapshot: session.snapshot(), peer: device.peer)
        guard state.instruction != nil, state.connection == "Bluetooth", let revision = state.routeRevision else {
            throw SessionError("Device guidance failed")
        }
        let route = try await DeviceNavigationRoute.read(revision: revision) { offset in
            try await self.session.call(peer: self.device.peer, method: "getNavigationRoute", params: ["revision": revision, "offset": offset]) as! SessionObject
        }
        guard route.points.count > 100 else { throw SessionError("Route transfer failed") }
        _ = try await session.call(peer: device.peer, method: "saveParams", params: ["params_to_update": ["IsMetric": false]])
        try device.publish()
        let changed = (session.snapshot()["events"] as? [SessionObject])?.first
        guard CarNavigationState(event: changed).metric == false else { throw SessionError("Speed unit confirmation failed") }
        try await search.stop(peer: device.peer)
        print("SIMULATOR CHECKS PASSED: encrypted search, recents, route selection, route chunks, guidance, Speed unit confirmation and cancellation")
    }
    private func checkCommand() {
        let url = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("scenario.txt")
        guard let command = try? String(contentsOf: url).trimmingCharacters(in: .whitespacesAndNewlines), !command.isEmpty else { return }
        try? FileManager.default.removeItem(at: url)
        device.warning = command == "warning"
        if command == "navigation" || command == "warning" { device.destination = device.places[0] }
        if command == "home" { device.destination = nil }
        try? device.publish()
        CarPlayController.shared.simulatorScenario(command)
    }
}

@MainActor private final class SimulatorStore: SessionStorage {
    private var state: SessionObject?
    func read() throws -> SessionObject? { state }
    func write(_ state: SessionObject) throws { self.state = state }
}

@MainActor final class SimulatedCarDevice: BluetoothLink {
    private let identity = try! SessionCrypto()
    private lazy var secure = SecureSession(identity: identity, transport: "bluetooth")
    var peer: String { identity.publicKey }
    var connected = false
    var onMessage: ((String) -> Void)?
    var onClose: ((String?) -> Void)?
    private var client = ""
    private var sequence = 0
    private var metric = true
    var destination: SessionObject?
    var warning = false
    let places: [SessionObject] = [
        ["latitude": 59.417203, "longitude": 24.798386, "name": "Tallinn Airport", "address": "Tartu mnt 101, Tallinn"],
        ["latitude": 59.41259, "longitude": 24.72177, "name": "Home", "address": "Rebase 17, Tallinn"],
        ["latitude": 59.44515, "longitude": 24.76839, "name": "Port of Tallinn", "address": "Sadama 25, Tallinn"]
    ]
    private let route = try! Data(contentsOf: Bundle.main.url(forResource: "route", withExtension: "gz")!)
    private lazy var revision = SHA256.hash(data: route).map { String(format: "%02x", $0) }.joined()
    func open(deviceId: String, expectedPeer: String?, pairing: Bool, knownPeers: Set<String>) async throws { connected = true }
    func close() { connected = false; secure.clear() }
    func send(_ text: String) async throws {
        let envelope = try decode(text)
        guard let from = envelope["from"] as? String, let payload = envelope["payload"] as? String else { return }
        client = from
        let result = try secure.receive(decode(payload))
        if let reply = result.reply { onMessage?(try encode(["type": "peer", "to": from, "from": peer, "payload": encode(reply)])) }
        guard let text = result.text else { return }
        let message = try decode(text)
        if message["type"] as? String == "ble-session" {
            try deliver(["type": "ble-session", "requestId": message["requestId"]!, "ready": true]); return
        }
        guard let method = message["method"] as? String, let id = message["id"] else { return }
        let params = message["params"] as? SessionObject ?? [:]
        let result: Any
        switch method {
        case "getNavigationRoute":
            let offset = params["offset"] as? Int ?? 0
            guard params["revision"] as? String == revision, (0..<route.count).contains(offset) else { throw SessionError("Invalid fixture route request") }
            let next = min(offset + 3072, route.count)
            result = ["revision": revision, "offset": offset, "nextOffset": next, "total": route.count,
                "done": next == route.count, "chunk": route.subdata(in: offset..<next).base64EncodedString()]
        case "getRecentNavDestinations": result = places
        case "searchNavigation":
            result = ["suggestions": places.enumerated().map { i, place in
                ["name": place["name"]!, "full_address": place["address"]!, "mapbox_id": String(i)]
            }]
        case "retrieveNavigationLocation": result = places[Int(params["mapboxId"] as? String ?? "0") ?? 0]
        case "setNavDestination": destination = params; result = ["success": true]
        case "clearNavDestination": destination = nil; result = ["success": true]
        case "saveParams":
            let values = params["params_to_update"] as? SessionObject ?? [:]
            if let value = values["IsMetric"] as? Bool { metric = value }
            result = Dictionary(uniqueKeysWithValues: values.keys.map { ($0, "ok") })
        default: result = NSNull()
        }
        print("SIMULATOR RPC: \(method)")
        try deliver(["jsonrpc": "2.0", "id": id, "result": result])
        try publish()
    }
    func publish() throws {
        guard !client.isEmpty, connected else { return }
        sequence += 1
        let now = Date().timeIntervalSince1970 * 1000
        let drive: SessionObject = ["enabled": true, "alertText1": warning ? "Pay attention" : "",
            "alertText2": warning ? "Driver distracted" : "", "alertSize": warning ? "small" : "none",
            "alertStatus": warning ? "userPrompt" : "normal"]
        let payload: SessionObject = ["bootId": "carplay-simulator", "sampledAt": now / 1000,
            "navigation": ["status": destination == nil ? "idle" : "ready", "revision": revision, "destination": destination ?? [:]],
            "params": ["IsMetric": metric, "NavDestination": destination ?? [:]],
            "services": ["deviceState": ["started": true, "chestnutPresent": true],
                "carState": ["canValid": true, "vEgo": 22, "vEgoCluster": 22.8, "vCruiseCluster": 90],
                "selfdriveState": drive,
                "gpsLocation": ["hasFix": true, "latitude": 59.429657, "longitude": 24.747566, "speed": 15,
                    "bearingDeg": 27.26, "unixTimestampMillis": now],
                "navInstruction": ["maneuverPrimaryText": "Tatari", "maneuverSecondaryText": "Turn right onto Tatari",
                    "maneuverType": "turn", "maneuverModifier": "right", "maneuverDistance": 150,
                    "distanceRemaining": 4341, "timeRemaining": 704]]]
        try deliver(["type": "event", "name": "liveState", "payload": ["stream": "carplay-test", "sequence": sequence, "full": true, "changes": payload]])
    }
    private func deliver(_ value: SessionObject) throws {
        onMessage?(try encode(["type": "peer", "to": client, "from": peer, "payload": encode(secure.encrypt(client, text: encode(value)))]))
    }
    private func encode(_ value: Any) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self) }
    private func decode(_ text: String) throws -> SessionObject { try JSONSerialization.jsonObject(with: Data(text.utf8)) as! SessionObject }
}
