import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

@MainActor public final class RelayLink: RelayConnection {
    public var onMessage: ((SessionObject) -> Void)?
    public var onClose: ((String, String?) -> Void)?
    private let session = URLSession(configuration: .ephemeral)
    private var identity: SessionCrypto?
    private var url = ""
    @MainActor private final class Room {
        let socket: URLSessionWebSocketTask
        let invitation: String?
        let handoff: Bool
        let opening = AsyncReply<Void>()
        var ready = false
        var sequence = 0
        var members: [String: String] = [:]
        var receiver: Task<Void, Never>?
        var ping: Task<Void, Never>?
        init(_ socket: URLSessionWebSocketTask, _ invitation: String?, _ handoff: Bool) { self.socket = socket; self.invitation = invitation; self.handoff = handoff }
    }
    private var rooms: [String: Room] = [:]
    public init() {}
    public func open(url: String, identity: SessionCrypto) async throws { close(); self.url = url; self.identity = identity }
    public func connected(_ peer: String) -> Bool { rooms[peer]?.ready == true }
    public func canSend(_ peer: String) -> Bool { connected(peer) || identity.flatMap { rooms[$0.publicKey] }.map { $0.ready && $0.members[peer] != nil } == true }
    public func join(_ peer: String, invitation: String?, handoff: Bool = false) async throws {
        guard let identity else { throw SessionError("Relay is not configured") }
        if let old = rooms[peer], old.invitation == invitation && old.handoff == handoff { try await old.opening.wait(seconds: 15, message: "Room admission timed out"); return }
        leave(peer)
        let path = handoff ? "/v1/pairing/\(peer)/\(identity.publicKey)" : "/v1/devices/\(peer)/relay/\(identity.publicKey)"
        guard let endpoint = URL(string: url.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path), ["wss", "ws"].contains(endpoint.scheme) else { throw SessionError("Invalid relay URL") }
        let socket = session.webSocketTask(with: endpoint); socket.maximumMessageSize = 300000
        let room = Room(socket, invitation, handoff); rooms[peer] = room
        let admission = invitation.map { SHA256.hash(data: Data($0.utf8)).map { String(format: "%02x", $0) }.joined() } ?? ""
        socket.resume()
        room.receiver = Task { [weak self, weak room] in
            guard let room else { return }
            var challenged = false
            do {
                while !Task.isCancelled {
                    let data = try await socket.receive()
                    guard let self, self.rooms[peer] === room else { return }
                    let text: String
                    switch data {
                    case .string(let value): text = value
                    case .data(let bytes): text = String(decoding: bytes, as: UTF8.self)
                    @unknown default: throw SessionError("Unsupported relay message")
                    }
                    let body = try object(text)
                    if !room.ready {
                        if body["type"] as? String == "challenge" && !challenged {
                            challenged = true
                            let proof = "asius-room-auth-pq-v1\n\(peer)\n\(identity.publicKey)\n\(try body.string("challenge"))\n\(admission)"
                            var auth: SessionObject = ["type": "authenticate", "key": identity.signingPublicKey, "signature": SessionCrypto.b64(try identity.sign(Data(proof.utf8)))]
                            if !admission.isEmpty { auth["admission"] = admission }
                            try await socket.send(.string(json(auth)))
                        } else if body["type"] as? String == "ready" && challenged { room.ready = true; room.opening.succeed(()) }
                        else { throw SessionError("Room authentication failed") }
                        continue
                    }
                    switch body["type"] as? String {
                    case "join":
                        try require(peer == identity.publicKey, "Only owners admit members")
                        let accept = invitation != nil && body["admission"] as? String == admission && room.members.isEmpty
                        if accept { room.members[try body.string("from")] = try body.string("connection") }
                        room.sequence += 1
                        try await socket.send(.string(json(["type": accept ? "admit" : "remove", "connection": try body.string("connection"), "sequence": room.sequence])))
                    case "leave":
                        let from = try body.string("from")
                        if room.members[from] == body["connection"] as? String { room.members.removeValue(forKey: from); self.onClose?(from, nil) }
                    case "error":
                        self.onMessage?(body)
                    default:
                        let from = try body.string("from")
                        try require(peer == identity.publicKey ? room.members[from] == body["connection"] as? String : from == peer, "Unexpected room sender")
                        self.onMessage?(body)
                        if let delivery = body["delivery"] { try await socket.send(.string(json(["type": "ack", "delivery": delivery]))) }
                    }
                }
            } catch {
                guard let self, self.rooms[peer] === room else { return }
                self.leave(peer, error: error.localizedDescription)
            }
        }
        do { try await room.opening.wait(seconds: 15, message: "Room admission timed out") }
        catch { if rooms[peer] === room { leave(peer, error: error.localizedDescription) }; throw error }
        room.ping = Task { [weak self, weak room] in
            do {
                while !Task.isCancelled {
                    try await Task.sleep(nanoseconds: 20_000_000_000)
                    guard let self, let room, self.rooms[peer] === room else { return }
                    try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
                        socket.sendPing { error in if let error { reply.resume(throwing: error) } else { reply.resume() } }
                    }
                }
            } catch { if let self, let room, self.rooms[peer] === room { self.leave(peer, error: error.localizedDescription) } }
        }
    }
    public func send(_ text: String) async throws {
        var body = try object(text)
        let to = try body.string("to")
        guard let identity, let room = rooms[to] ?? rooms[identity.publicKey], room.ready else { throw SessionError("Room is disconnected") }
        if room === rooms[identity.publicKey] {
            guard let connection = room.members[to] else { throw SessionError("Unknown room member") }
            body["connection"] = connection
        }
        room.sequence += 1; body["sequence"] = room.sequence
        try await room.socket.send(.string(json(body)))
    }
    public func leave(_ peer: String) { leave(peer, error: nil) }
    private func leave(_ peer: String, error: String?) {
        guard let room = rooms.removeValue(forKey: peer) else { return }
        room.opening.fail(SessionError(error ?? "Room closed")); room.receiver?.cancel(); room.ping?.cancel()
        room.socket.cancel(with: .goingAway, reason: nil)
        for member in room.members.keys { onClose?(member, error) }
        onClose?(peer, error)
    }
    public func close() { for peer in Array(rooms.keys) { leave(peer) } }
}
