import Foundation
#if canImport(Security)
import Security
#endif

@MainActor public protocol SessionStorage {
    func read() throws -> SessionObject?
    func write(_ state: SessionObject) throws
}

#if canImport(Security)
/// One atomic Keychain item. Accessible after first unlock for authorized background Bluetooth/GPS.
@MainActor public final class KeychainSessionStore: SessionStorage {
    private let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "ai.asius.app.session",
        kSecAttrAccount as String: "identity-v1",
        kSecAttrSynchronizable as String: false
    ]
    public init() {}
    public func read() throws -> SessionObject? {
        var request = query
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        try require(status == errSecSuccess, "Cannot read app identity from Keychain (\(status)). Unlock the phone and retry.")
        guard let bytes = value as? Data else { throw SessionError("Invalid saved app identity") }
        return try object(String(decoding: bytes, as: UTF8.self))
    }
    public func write(_ state: SessionObject) throws {
        let values: [String: Any] = [kSecValueData as String: Data(try json(state).utf8),
                                    kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) }
        try require(status == errSecSuccess, "Cannot save app identity to Keychain (\(status))")
    }
}
#endif

@MainActor final class AsyncReply<Value> {
    private var result: Result<Value, Error>?
    private var continuations: [CheckedContinuation<Value, Error>] = []
    private var timer: Task<Void, Never>?
    func complete(_ result: Result<Value, Error>) {
        guard self.result == nil else { return }
        self.result = result
        timer?.cancel(); timer = nil
        for continuation in continuations { continuation.resume(with: result) }; continuations.removeAll()
    }
    func succeed(_ value: Value) { complete(.success(value)) }
    func fail(_ error: Error) { complete(.failure(error)) }
    func wait(seconds: Double, message: String) async throws -> Value {
        if let result { return try result.get() }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                self.continuations.append(continuation)
                guard timer == nil else { return }
                timer = Task { [weak self] in
                    do { try await Task.sleep(nanoseconds: UInt64(max(0.001, seconds) * 1_000_000_000)) }
                    catch { return }
                    self?.fail(SessionError(message))
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.fail(CancellationError()) }
        }
    }
}

@MainActor public protocol BluetoothLink: AnyObject {
    var peer: String { get }
    var connected: Bool { get }
    var onMessage: ((String) -> Void)? { get set }
    var onClose: ((String?) -> Void)? { get set }
    func open(deviceId: String, expectedPeer: String?, pairing: Bool, knownPeers: Set<String>) async throws
    func send(_ text: String) async throws
    func close()
}
@MainActor public protocol RelayConnection: AnyObject {
    var onMessage: ((SessionObject) -> Void)? { get set }
    var onClose: ((String, String?) -> Void)? { get set }
    func open(url: String, identity: SessionCrypto) async throws
    func join(_ peer: String, invitation: String?, handoff: Bool) async throws
    func leave(_ peer: String)
    func connected(_ peer: String) -> Bool
    func canSend(_ peer: String) -> Bool
    func send(_ text: String) async throws
    func close()
}
