#if canImport(Network)
import Foundation
import Network

/// A bounded UDP forwarder. WebRTC still authenticates and encrypts media end to end.
public final class LocalVideoDatagrams: @unchecked Sendable {
    private let queue = DispatchQueue(label: "ai.asius.local-video")
    private let remote: NWConnection
    private let listener: NWListener
    private var local: NWConnection?
    private var completion: CheckedContinuation<UInt16, Error>?
    private var remoteReady = false
    private var listenerReady = false
    private var closed = false
    private var started = false
    private let onFailure: @Sendable (String) -> Void

    public convenience init(port: UInt16, onFailure: @escaping @Sendable (String) -> Void) throws {
        guard port >= 1024 else { throw SessionError("Invalid local video port") }
        try self.init(endpoint: .hostPort(host: "192.168.43.1", port: NWEndpoint.Port(rawValue: port)!), interface: .wifi, onFailure: onFailure)
    }
    // The test target can use a loopback UDP peer without a physical Wi-Fi interface.
    init(endpoint: NWEndpoint, interface: NWInterface.InterfaceType?, onFailure: @escaping @Sendable (String) -> Void) throws {
        let parameters = NWParameters.udp
        if let interface { parameters.requiredInterfaceType = interface }
        remote = NWConnection(to: endpoint, using: parameters)
        let incoming = NWParameters.udp
        incoming.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: incoming)
        self.onFailure = onFailure
    }
    public func start() async throws -> UInt16 {
        try await withTaskCancellationHandler(operation: {
            try await withCheckedThrowingContinuation { continuation in
                queue.async { [self] in
                    guard !closed, !started else { continuation.resume(throwing: SessionError("Local video closed")); return }
                    started = true; completion = continuation
                    listener.stateUpdateHandler = { [weak self] state in
                        guard let self else { return }
                        switch state {
                        case .ready: self.listenerReady = true; self.finishStart()
                        case .failed: self.fail("Local video socket failed. Try again.")
                        default: break
                        }
                    }
                    listener.newConnectionHandler = { [weak self] connection in
                        guard let self, !self.closed, self.local == nil else { connection.cancel(); return }
                        self.local = connection
                        connection.stateUpdateHandler = { [weak self] state in
                            if case .ready = state { self?.receiveLocal() }
                            if case .failed = state { self?.fail("Local video connection failed. Try again.") }
                        }
                        connection.start(queue: self.queue)
                    }
                    remote.stateUpdateHandler = { [weak self] state in
                        guard let self else { return }
                        switch state {
                        case .ready:
                            if !self.remoteReady { self.remoteReady = true; self.receiveRemote(); self.finishStart() }
                        case .failed: self.fail("Device Wi-Fi is unavailable. Check Local Network permission and VPN settings, then retry.")
                        default: break // Wait for permission and Wi-Fi routing to become available.
                        }
                    }
                    listener.start(queue: queue); remote.start(queue: queue)
                    queue.asyncAfter(deadline: .now() + 20) { [weak self] in
                        guard let self, self.completion != nil else { return }
                        self.fail("Cannot reach device Wi-Fi. Allow Local Network access in iOS Settings and check your VPN.")
                    }
                }
            }
        }, onCancel: { self.close() })
    }
    private func finishStart() {
        guard !closed, remoteReady, listenerReady, let port = listener.port, let completion else { return }
        self.completion = nil
        completion.resume(returning: port.rawValue)
    }
    private func receiveLocal() {
        guard !closed, let local else { return }
        local.receiveMessage { [weak self] data, _, _, error in
            guard let self, !self.closed else { return }
            guard error == nil, let data, data.count <= 65_507 else { self.fail("Local video connection closed"); return }
            self.remote.send(content: data, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                if error != nil { self.fail("Device Wi-Fi disconnected. Try again.") }
                else { self.receiveLocal() }
            })
        }
    }
    private func receiveRemote() {
        guard !closed else { return }
        remote.receiveMessage { [weak self] data, _, _, error in
            guard let self, !self.closed else { return }
            guard error == nil, let data, data.count <= 65_507 else { self.fail("Device Wi-Fi disconnected. Try again."); return }
            guard let local = self.local else { self.receiveRemote(); return }
            local.send(content: data, completion: .contentProcessed { [weak self] error in
                guard let self else { return }
                if error != nil { self.fail("Local video connection closed") }
                else { self.receiveRemote() }
            })
        }
    }
    private func fail(_ reason: String) {
        guard !closed else { return }
        stop(reason); onFailure(reason)
    }
    private func stop(_ reason: String) {
        guard !closed else { return }
        closed = true
        let pending = completion; completion = nil
        listener.stateUpdateHandler = nil; listener.newConnectionHandler = nil
        remote.stateUpdateHandler = nil; local?.stateUpdateHandler = nil
        local?.cancel(); remote.cancel(); listener.cancel(); local = nil
        pending?.resume(throwing: SessionError(reason))
    }
    public func close() { queue.async { [self] in stop("Local video closed") } }
}
#endif
