import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

/// Root-derived protected recording key. Only content keys cross the UI bridge.
public final class RecordingKeys {
    private let key: PqCrypto.KemKey
    public var publicKey: String { SessionCrypto.b64(key.publicKey) }
    public init(root: Data) throws { key = try PqCrypto.KemKey(root: root) }
    public static func validatePublic(_ value: String) throws {
        _ = try PqCrypto.encapsulate(SessionCrypto.unb64(value))
    }
    public func unwrap(document: SessionObject, keyId: String, recipient: String) throws -> Data {
        guard document["v"] as? Int == Protocols.storage, let keys = document["keys"] as? [SessionObject], (1...64).contains(keys.count) else { throw SessionError("Invalid access document") }
        let owner = try document.string("owner")
        var unsigned = document; unsigned.removeValue(forKey: "signature")
        try require(try SessionCrypto.verify(peer: owner, publicKey: document.string("signingKey"), data: Data(json(unsigned).utf8), signature: SessionCrypto.unb64(document.string("signature"))), "Invalid access signature")
        let entries = keys.filter { $0["id"] as? String == keyId }
        guard entries.count == 1, let grants = entries[0]["grants"] as? [SessionObject], (1...32).contains(grants.count) else { throw SessionError("Recording key is unavailable") }
        let selected = grants.filter { $0["to"] as? String == recipient }
        try require(selected.count == 1, "Recording access is unavailable")
        let grant = selected[0]
        try require(grant["v"] as? Int == Protocols.storage && grant["alg"] as? String == "XWING-HKDF-SHA384-A256GCM" && grant["from"] as? String == owner && grant["keyId"] as? String == keyId, "Invalid recording grant")
        var shared = try key.decapsulate(SessionCrypto.unb64(grant.string("kem")))
        defer { shared.resetBytes(in: 0..<shared.count) }
        let wrapping = HKDF<SHA384>.deriveKey(inputKeyMaterial: SymmetricKey(data: shared), salt: Data("asius-data-access-xwing-v1:\(owner):\(keyId)".utf8), info: Data("\(owner):\(recipient)".utf8), outputByteCount: 32)
        let iv = try SessionCrypto.unb64(grant.string("iv")); let ciphertext = try SessionCrypto.unb64(grant.string("ciphertext"))
        try require(iv.count == 12 && ciphertext.count == 48, "Invalid recording key envelope")
        var header = grant; header.removeValue(forKey: "ciphertext"); header["owner"] = owner
        let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: iv), ciphertext: ciphertext.dropLast(16), tag: ciphertext.suffix(16))
        let plain = try AES.GCM.open(box, using: wrapping, authenticating: Data(json(header).utf8))
        try require(plain.count == 32, "Invalid recording key length")
        return plain
    }
}
