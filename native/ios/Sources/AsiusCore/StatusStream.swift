import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// The containing private session owns this RAM-only status receiver.
final class StatusStream {
    private let epoch: String
    private let key: SymmetricKey
    private let mac: SymmetricKey
    private let until: Double
    private var counter: UInt32
    private var used = 0
    init(_ body: SessionObject, now: Double) throws {
        epoch = try body.string("epoch")
        let rawKey = try SessionCrypto.unb64(body.string("key")), rawMac = try SessionCrypto.unb64(body.string("mac"))
        try require(try SessionCrypto.unb64(epoch).count == 16 && rawKey.count == 32 && rawMac.count == 32, "Invalid status keys")
        guard let after = body["after"] as? NSNumber, String(cString: after.objCType) != "c", after.doubleValue == Double(after.uint32Value), after.uint32Value < (1 << 20),
              let expires = body["expires"] as? Double, expires.isFinite, expires > 0, expires <= 86400 else { throw SessionError("Invalid status limits") }
        counter = after.uint32Value; until = now + expires
        key = SymmetricKey(data: rawKey); mac = SymmetricKey(data: rawMac)
    }
    func receive(_ message: SessionObject, now: Double) throws -> String {
        guard message["v"] as? Int == Protocols.status, message["type"] as? String == "status", message["epoch"] as? String == epoch,
              let n = message["n"] as? NSNumber, String(cString: n.objCType) != "c", n.doubleValue == Double(n.uint32Value), n.uint32Value > counter, n.uint32Value < (1 << 20), now < until
        else { throw SessionError("Replayed or expired status") }
        let packet = message.filter { $0.key != "tag" }
        let expected = Array(HMAC<SHA384>.authenticationCode(for: Data(try ("asius-status-v1\n" + json(packet)).utf8), using: mac).prefix(32))
        let received = Array(try SessionCrypto.unb64(message.string("tag")))
        try require(received.count == 32, "Invalid status tag")
        var difference: UInt8 = 0
        for i in 0..<32 { difference |= expected[i] ^ received[i] }
        try require(difference == 0, "Invalid status authentication")
        var big = n.uint32Value.bigEndian
        let nonce = try AES.GCM.Nonce(data: Data(repeating: 0, count: 8) + withUnsafeBytes(of: &big) { Data($0) })
        let ciphertext = try SessionCrypto.unb64(message.string("ciphertext"))
        try require(ciphertext.count >= 16, "Invalid status ciphertext")
        let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext.dropLast(16), tag: ciphertext.suffix(16))
        let header = message.filter { ["v", "type", "from", "epoch", "n"].contains($0.key) }
        let plain = try AES.GCM.open(box, using: key, authenticating: Data(json(header).utf8))
        try require(used + plain.count <= (1 << 30), "Status key usage limit reached")
        guard let text = String(data: plain, encoding: .utf8) else { throw SessionError("Invalid status text") }
        let body = try object(text)
        try require(body["type"] as? String == "event" && body["name"] as? String == "liveState", "Invalid shared status body")
        counter = n.uint32Value; used += plain.count
        return text
    }
}
