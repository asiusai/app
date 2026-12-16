import AsiusCore
import Capacitor
import UIKit

@objc(DeviceSessionPlugin)
public final class DeviceSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DeviceSessionPlugin"
    public let jsName = "DeviceSession"
    public let pluginMethods: [CAPPluginMethod] = [
        "hasIdentity", "initialize", "snapshot", "configure", "persist", "connect", "connectBluetooth",
        "request", "send", "pair", "cancelPair", "forget", "close", "authenticatedRequest", "unwrapRecordingKey", "relayRoom"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }
    @MainActor private var picker: BluetoothPicker?

    public override func load() {
        Task { @MainActor [weak self] in
            AsiusRuntime.shared.session.listener = { [weak self] event in self?.notifyListeners("session", data: event) }
        }
    }
    private func perform(_ call: CAPPluginCall, checkIdentity: Bool = true, _ operation: @escaping @MainActor (DeviceSession) async throws -> SessionObject) {
        Task { @MainActor in
            let session = AsiusRuntime.shared.session
            do {
                if checkIdentity && call.getString("identity") != session.publicKey { throw SessionError("The app identity changed. Reload this screen.") }
                call.resolve(try await operation(session))
            } catch let error as DeviceRpcError {
                // JavaScript matches on the JSON-RPC code (src/device-errors.ts).
                call.reject(error.message, error.code.map(String.init), error, ["rpc": ["code": error.code ?? NSNull(), "message": error.message, "data": error.data ?? NSNull()]])
            } catch { call.reject(error.localizedDescription) }
        }
    }
    @objc func hasIdentity(_ call: CAPPluginCall) { perform(call, checkIdentity: false) { ["exists": try $0.hasIdentity()] } }
    @objc func initialize(_ call: CAPPluginCall) { perform(call, checkIdentity: false) { try $0.initialize(reset: call.getBool("reset") ?? false, serverUrls: call.getObject("serverUrls")) } }
    @objc func snapshot(_ call: CAPPluginCall) { perform(call) { $0.snapshot() } }
    @objc func configure(_ call: CAPPluginCall) { perform(call) { try $0.configure(call.getObject("options") ?? [:]); return [:] } }
    @objc func persist(_ call: CAPPluginCall) { perform(call) { try $0.updatePeers(call.getObject("peers") as? [String: SessionObject] ?? [:]); return [:] } }
    @objc func connect(_ call: CAPPluginCall) { perform(call) { try await $0.connect(url: call.getString("url") ?? "wss://api.asius.ai"); return [:] } }
    @objc func relayRoom(_ call: CAPPluginCall) { perform(call) {
        let peer = call.getString("peer") ?? ""
        if call.getBool("close") == true { $0.closeRelayRoom(peer: peer) }
        else { try await $0.openRelayRoom(peer: peer, invitation: call.getString("invitation"), handoff: call.getBool("handoff") ?? false) }
        return [:]
    } }
    @objc func send(_ call: CAPPluginCall) { perform(call) {
        ["sent": try await $0.send(peer: call.getString("peer") ?? "", text: call.getString("text") ?? "", preferred: call.getString("preferred"))]
    } }
    @objc func request(_ call: CAPPluginCall) { perform(call) {
        ["result": try await $0.call(peer: call.getString("peer") ?? "", method: call.getString("method") ?? "", params: call.getValue("params"), timeout: Double(call.getInt("timeout") ?? 10000) / 1000)]
    } }
    @objc func authenticatedRequest(_ call: CAPPluginCall) {
        perform(call) { try await $0.authenticatedRequest(service: call.getString("service") ?? "", path: call.getString("path") ?? "", method: call.getString("method") ?? "GET", body: call.getString("body"), storageOrigin: call.getString("storageOrigin")) }
    }
    @objc func unwrapRecordingKey(_ call: CAPPluginCall) { perform(call) {
        ["key": try $0.unwrapRecordingKey(document: call.getObject("document") ?? [:], keyId: call.getString("keyId") ?? "").base64EncodedString()]
    } }
    @objc func pair(_ call: CAPPluginCall) { perform(call) { ["peer": try await $0.pair(token: call.getString("token") ?? "")] } }
    @objc func cancelPair(_ call: CAPPluginCall) { perform(call) { $0.cancelPair(peer: call.getString("peer") ?? ""); return [:] } }
    @objc func forget(_ call: CAPPluginCall) { perform(call) { try $0.forget(peer: call.getString("peer") ?? ""); return [:] } }
    @objc func close(_ call: CAPPluginCall) { perform(call) { $0.close(kind: call.getString("kind")); return [:] } }
    @objc func connectBluetooth(_ call: CAPPluginCall) { perform(call) { [self] session in
        let expected = call.getString("peer")
        let deviceId: String
        if call.getBool("pick") == true {
            guard picker == nil, let controller = bridge?.viewController else { throw SessionError("The Bluetooth picker is unavailable") }
            let picker = BluetoothPicker(bluetooth: AsiusRuntime.shared.bluetooth)
            self.picker = picker
            defer { self.picker = nil }
            deviceId = try await picker.select(from: controller, pairing: call.getBool("startPairing") ?? false)
            // Selection can outlive the original page or app-key reset.
            guard call.getString("identity") == session.publicKey else { throw SessionError("The app identity changed. Reload this screen.") }
        } else {
            guard let saved = session.savedDevices[expected ?? ""] else { throw SessionError("No saved Bluetooth device. Select it again.") }
            deviceId = saved
        }
        return try await session.connectBluetooth(deviceId: deviceId, expectedPeer: expected, pair: call.getBool("startPairing") ?? false)
    } }
}

@MainActor private final class BluetoothPicker: UITableViewController, UIAdaptivePresentationControllerDelegate {
    private let bluetooth: BleLink
    private var items: [SessionObject] = []
    private var continuation: CheckedContinuation<String, Error>?
    private var scan: Task<Void, Never>?
    private let status = UILabel()
    init(bluetooth: BleLink) { self.bluetooth = bluetooth; super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { fatalError("Use init(bluetooth:)") }
    func select(from controller: UIViewController, pairing: Bool) async throws -> String {
        title = "Select your Asius device"
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
        status.text = "Looking for devices…"; status.textColor = .secondaryLabel; status.textAlignment = .center; status.numberOfLines = 0
        tableView.backgroundView = status
        let navigation = UINavigationController(rootViewController: self)
        navigation.presentationController?.delegate = self
        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            controller.present(navigation, animated: true)
            scan = Task { [weak self] in
                guard let self else { return }
                do {
                    try await bluetooth.scan(pairing: pairing) { [weak self] values in
                        guard let self, self.continuation != nil else { return }
                        items = values; status.isHidden = !values.isEmpty; tableView.reloadData()
                    }
                    try await Task.sleep(nanoseconds: 20_000_000_000)
                    bluetooth.stopScan()
                    status.text = pairing ? "No device in pairing mode. Hold the device button for 3 seconds and try again." : "No saved device found. Check device power."
                } catch is CancellationError { /* Picker was closed. */ }
                catch { finish(.failure(error)) }
            }
        }
    }
    private func finish(_ result: Result<String, Error>) {
        guard let continuation else { return }
        self.continuation = nil
        scan?.cancel(); scan = nil; bluetooth.stopScan()
        navigationController?.dismiss(animated: true)
        continuation.resume(with: result)
    }
    @objc private func cancel() { finish(.failure(SessionError("Bluetooth selection cancelled"))) }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { cancel() }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { items.count }
    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
        cell.textLabel?.text = items[indexPath.row]["name"] as? String ?? "Asius device"
        cell.imageView?.image = UIImage(systemName: "cpu")
        return cell
    }
    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        guard let id = items[indexPath.row]["id"] as? String else { return }
        finish(.success(id))
    }
}
