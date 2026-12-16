import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// One authenticated AES-GCM envelope. Callers enforce audience and replay state.
enum EncryptedMessage {
    static func header(_ message: SessionObject) -> SessionObject {
        message.filter { ["v", "type", "from", "to", "transport", "sid", "n"].contains($0.key) }
    }
    private static func nonce(_ message: SessionObject) throws -> AES.GCM.Nonce {
        guard message["v"] as? Int == Protocols.session, message["type"] as? String == "data",
              let n = message["n"] as? NSNumber, String(cString: n.objCType) != "c",
              n.doubleValue == Double(n.uint32Value), n.uint32Value > 0, n.uint32Value < UInt32.max
        else { throw SessionError("Invalid encrypted message") }
        var big = n.uint32Value.bigEndian
        return try AES.GCM.Nonce(data: Data(repeating: 0, count: 8) + withUnsafeBytes(of: &big) { Data($0) })
    }
    static func encrypt(_ key: SymmetricKey, header: SessionObject, text: String) throws -> SessionObject {
        let sealed = try AES.GCM.seal(Data(text.utf8), using: key, nonce: nonce(header), authenticating: Data(json(header).utf8))
        var message = header
        message["ciphertext"] = SessionCrypto.b64(sealed.ciphertext + sealed.tag)
        return message
    }
    static func decrypt(_ key: SymmetricKey, message: SessionObject) throws -> String {
        let ciphertext = try SessionCrypto.unb64(message.string("ciphertext"))
        try require(ciphertext.count >= 16, "Invalid ciphertext")
        let box = try AES.GCM.SealedBox(nonce: nonce(message), ciphertext: ciphertext.dropLast(16), tag: ciphertext.suffix(16))
        let plain = try AES.GCM.open(box, using: key, authenticating: Data(json(header(message)).utf8))
        guard let text = String(data: plain, encoding: .utf8) else { throw SessionError("Invalid message text") }
        return text
    }
}

/// Wire v7 with X-Wing. The owning session serializes access on its actor.
public final class SecureSession {
    public struct Result { public let peer: String; public var reply: SessionObject?; public var text: String?; public var ready = false }
    private struct Pending { let hello: SessionObject; let key: PqCrypto.KemKey; let created: Double }
    private struct Channel { let sid: String; let peer: String; let send: SymmetricKey; let receive: SymmetricKey; var created: Double; let started: Double; var bytesUsed: Int = 0; var tx: UInt32 = 0; var rx: UInt32 = 0; var status: StatusStream? }
    private let identity: SessionCrypto
    private let transport: String
    private let now: () -> Double
    private var pending: [String: Pending] = [:]
    private var active: [String: Channel] = [:]
    private var candidates: [String: Channel] = [:]
    public init(identity: SessionCrypto, transport: String, now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) {
        self.identity = identity; self.transport = transport; self.now = now
    }
    public func clear() { pending.removeAll(); active.removeAll(); candidates.removeAll() }
    public func forget(_ peer: String) { active.removeValue(forKey: peer); pending.removeValue(forKey: peer); candidates = candidates.filter { $0.value.peer != peer } }
    public func ready(_ peer: String) -> Bool { active[peer].map { usable($0) } ?? false }
    private func usable(_ channel: Channel, extra: Int = 0) -> Bool { now() - channel.started < 86400 && max(channel.tx, channel.rx) < (1 << 20) - 1 && channel.bytesUsed + extra <= (1 << 30) }
    private func prune() { pending = pending.filter { now() - $0.value.created <= 15 }; candidates = candidates.filter { now() - $0.value.created <= 15 } }
    private func activate(_ value: Channel) {
        if active[value.peer] == nil && active.count >= 128, let oldest = active.min(by: { $0.value.created < $1.value.created }) { active.removeValue(forKey: oldest.key) }
        var channel = value; channel.created = now(); active[channel.peer] = channel
    }
    private func unsigned(_ value: SessionObject) -> SessionObject { value.filter { $0.key != "sig" } }
    private func digest(_ value: Any) throws -> Data { Data(SHA384.hash(data: Data(try json(value).utf8))) }
    private func signed(_ value: SessionObject) throws -> SessionObject {
        var value = value
        value["sig"] = SessionCrypto.b64(try identity.sign(Data(("asius-session-xwing-v1\n" + json(value)).utf8)))
        return value
    }
    private func hello(_ type: String, peer: String, kem: Data) -> SessionObject {
        var random = SystemRandomNumberGenerator()
        let nonce = Data((0..<32).map { _ in UInt8.random(in: .min ... .max, using: &random) })
        return ["v": Protocols.session, "type": type, "from": identity.publicKey, "to": peer, "transport": transport,
                "nonce": SessionCrypto.b64(nonce), "kem": SessionCrypto.b64(kem), "key": identity.signingPublicKey]
    }
    public func begin(_ peer: String) throws -> SessionObject {
        _ = try SessionCrypto.unbase58(peer); prune()
        try require(pending.count < 32, "Too many pending sessions")
        let key = try PqCrypto.KemKey()
        let message = try signed(hello("hello", peer: peer, kem: key.publicKey))
        pending[peer] = Pending(hello: message, key: key, created: now())
        return message
    }
    private func derive(_ hello: SessionObject, _ welcome: SessionObject, secret: Data, initiator: Bool) throws -> Channel {
        let salt = try digest([unsigned(hello), unsigned(welcome)])
        let peer = initiator ? welcome : hello
        let forward = HKDF<SHA384>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret), salt: salt, info: Data("asius-session-xwing-v1:initiator".utf8), outputByteCount: 32)
        let reverse = HKDF<SHA384>.deriveKey(inputKeyMaterial: SymmetricKey(data: secret), salt: salt, info: Data("asius-session-xwing-v1:responder".utf8), outputByteCount: 32)
        return Channel(sid: SessionCrypto.b64(salt), peer: try peer.string("from"), send: initiator ? forward : reverse, receive: initiator ? reverse : forward, created: now(), started: now())
    }
    public func encrypt(_ peer: String, text: String) throws -> SessionObject {
        guard var channel = active[peer] else { throw SessionError("Session is not ready") }
        try require(usable(channel, extra: text.utf8.count), "Session key usage limit reached")
        channel.bytesUsed += text.utf8.count
        channel.tx += 1; activate(channel)
        let header: SessionObject = ["v": Protocols.session, "type": "data", "from": identity.publicKey, "to": peer, "transport": transport, "sid": channel.sid, "n": channel.tx]
        return try EncryptedMessage.encrypt(channel.send, header: header, text: text)
    }
    public func receive(_ message: SessionObject) throws -> Result {
        prune()
        let peer = try message.string("from")
        if message["type"] as? String == "status" {
            guard transport == "web", let channel = active[peer], usable(channel), let status = channel.status else { throw SessionError("Status session is not ready") }
            return Result(peer: peer, text: try status.receive(message, now: now()), ready: true)
        }
        try require(message["v"] as? Int == Protocols.session && message["to"] as? String == identity.publicKey && message["transport"] as? String == transport && peer != identity.publicKey, "Invalid session context")
        _ = try SessionCrypto.unbase58(peer)
        let type = try message.string("type")
        if type == "data" {
            let sid = try message.string("sid")
            guard var channel = active[peer].flatMap({ $0.sid == sid ? $0 : nil }) ?? candidates[sid],
                  let n = message["n"] as? NSNumber, n.doubleValue == Double(n.uint32Value), n.uint32Value > channel.rx,
                  String(cString: n.objCType) != "c", n.uint32Value < (1 << 20), channel.peer == peer, usable(channel) else { throw SessionError("Replayed or unknown session") }
            let text = try EncryptedMessage.decrypt(channel.receive, message: message)
            try require(usable(channel, extra: text.utf8.count), "Session key usage limit reached")
            channel.bytesUsed += text.utf8.count
            channel.rx = n.uint32Value; activate(channel); candidates = candidates.filter { $0.value.peer != peer }
            if let body = try? object(text), body["type"] as? String == "status-key" {
                try require(transport == "web", "Status keys require relay")
                channel.status = try StatusStream(body, now: now()); active[peer] = channel
                let baseline = try (body["baseline"] as? SessionObject).map { try json(["type": "event", "name": "liveState", "payload": $0]) }
                return Result(peer: peer, text: baseline, ready: true)
            }
            return Result(peer: peer, text: text, ready: true)
        }
        try require(["hello", "welcome"].contains(type), "Invalid handshake")
        try require(try SessionCrypto.unb64(message.string("nonce")).count == 32 && SessionCrypto.unb64(message.string("kem")).count == (type == "hello" ? PqCrypto.kemPublicBytes : PqCrypto.kemCiphertextBytes), "Invalid handshake keys")
        try require(try SessionCrypto.verify(peer: peer, publicKey: message.string("key"), data: Data(("asius-session-xwing-v1\n" + json(unsigned(message))).utf8), signature: SessionCrypto.unb64(message.string("sig"))), "Invalid handshake signature")
        if type == "hello" {
            try require(candidates.count < 32, "Too many pending sessions")
            var encapsulated = try PqCrypto.encapsulate(SessionCrypto.unb64(message.string("kem")))
            defer { encapsulated.secret.resetBytes(in: 0..<encapsulated.secret.count) }
            var welcome = hello("welcome", peer: peer, kem: encapsulated.ciphertext)
            welcome["hello"] = SessionCrypto.b64(try digest(unsigned(message)))
            welcome = try signed(welcome)
            let channel = try derive(message, welcome, secret: encapsulated.secret, initiator: false)
            candidates[channel.sid] = channel
            return Result(peer: peer, reply: welcome)
        }
        guard let waiting = pending[peer] else { throw SessionError("Unsolicited handshake response") }
        try require(try message.string("hello") == SessionCrypto.b64(digest(unsigned(waiting.hello))), "Handshake mismatch")
        var secret = try waiting.key.decapsulate(SessionCrypto.unb64(message.string("kem")))
        defer { secret.resetBytes(in: 0..<secret.count) }
        activate(try derive(waiting.hello, message, secret: secret, initiator: true)); pending.removeValue(forKey: peer)
        return Result(peer: peer, ready: true)
    }
}
