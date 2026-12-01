import Foundation
import Crypto
import CCryptoBoringSSL

/// The pinned native provider also supports iOS versions before system PQ APIs.
enum PqCrypto {
    static let rootBytes = 64
    static let signingPublicBytes = 1952
    static let signatureBytes = 3309
    static let kemPublicBytes = 1216
    static let kemCiphertextBytes = 1120

    static func randomRoot() -> Data {
        SymmetricKey(size: SymmetricKeySize(bitCount: 512)).withUnsafeBytes { Data($0) }
    }
    static func derive(_ root: Data, context: String, count: Int) throws -> Data {
        try require(root.count == rootBytes, "Identity requires a 64-byte root secret")
        return HKDF<SHA384>.deriveKey(inputKeyMaterial: SymmetricKey(data: root), salt: Data("asius-root-keys-v1".utf8),
            info: Data(context.utf8), outputByteCount: count).withUnsafeBytes { Data($0) }
    }
    static func identity(_ publicKey: Data) throws -> String {
        try require(publicKey.count == signingPublicBytes, "Invalid ML-DSA-65 public key length")
        return SessionCrypto.base58(Data(SHA256.hash(data: Data("asius-identity-v1\0ML-DSA-65\0".utf8) + publicKey)))
    }

    final class SigningKey {
        private var key = MLDSA65_private_key()
        let publicKey: Data
        init(root: Data) throws {
            var seed = try PqCrypto.derive(root, context: "identity:ML-DSA-65", count: 32)
            defer { seed.resetBytes(in: 0..<seed.count) }
            var privateKey = MLDSA65_private_key()
            try require(seed.withUnsafeBytes { CCryptoBoringSSL_MLDSA65_private_key_from_seed(&privateKey, $0.bindMemory(to: UInt8.self).baseAddress, $0.count) } == 1, "Cannot derive signing key")
            var publicKey = MLDSA65_public_key()
            try require(CCryptoBoringSSL_MLDSA65_public_from_private(&publicKey, &privateKey) == 1, "Cannot derive signing public key")
            var encoded = CBB()
            try require(CCryptoBoringSSL_CBB_init(&encoded, signingPublicBytes) == 1, "Cannot allocate signing public key")
            defer { CCryptoBoringSSL_CBB_cleanup(&encoded) }
            try require(CCryptoBoringSSL_MLDSA65_marshal_public_key(&encoded, &publicKey) == 1, "Cannot encode signing public key")
            self.publicKey = Data(bytes: CCryptoBoringSSL_CBB_data(&encoded), count: CCryptoBoringSSL_CBB_len(&encoded))
            self.key = privateKey
            withUnsafeMutableBytes(of: &privateKey) { CCryptoBoringSSL_OPENSSL_cleanse($0.baseAddress, $0.count) }
        }
        deinit { withUnsafeMutableBytes(of: &key) { CCryptoBoringSSL_OPENSSL_cleanse($0.baseAddress, $0.count) } }
        func sign(_ message: Data) throws -> Data {
            var signature = Data(count: signatureBytes)
            let result = signature.withUnsafeMutableBytes { output in message.withUnsafeBytes { input in
                CCryptoBoringSSL_MLDSA65_sign(output.bindMemory(to: UInt8.self).baseAddress, &key,
                    input.bindMemory(to: UInt8.self).baseAddress, input.count, nil, 0)
            } }
            try require(result == 1, "Cannot sign message")
            return signature
        }
    }

    static func verify(identity: String, publicKey: Data, signature: Data, message: Data) throws -> Bool {
        guard publicKey.count == signingPublicBytes, signature.count == signatureBytes, try self.identity(publicKey) == identity else { return false }
        var parsed = MLDSA65_public_key()
        let valid = publicKey.withUnsafeBytes { input in
            var cbs = CBS(data: input.bindMemory(to: UInt8.self).baseAddress, len: input.count)
            return CCryptoBoringSSL_MLDSA65_parse_public_key(&parsed, &cbs)
        }
        guard valid == 1 else { return false }
        return signature.withUnsafeBytes { sig in message.withUnsafeBytes { msg in
            CCryptoBoringSSL_MLDSA65_verify(&parsed, sig.bindMemory(to: UInt8.self).baseAddress, sig.count,
                msg.bindMemory(to: UInt8.self).baseAddress, msg.count, nil, 0) == 1
        } }
    }

    final class KemKey {
        private var key = XWING_private_key()
        let publicKey: Data
        init(seed: Data) throws {
            try require(seed.count == 32, "Invalid X-Wing seed")
            var privateKey = XWING_private_key()
            let parsed = seed.withUnsafeBytes { input in
                var cbs = CBS(data: input.bindMemory(to: UInt8.self).baseAddress, len: input.count)
                return CCryptoBoringSSL_XWING_parse_private_key(&privateKey, &cbs)
            }
            try require(parsed == 1, "Cannot derive recording key")
            var publicKey = Data(count: kemPublicBytes)
            try require(publicKey.withUnsafeMutableBytes { CCryptoBoringSSL_XWING_public_from_private($0.bindMemory(to: UInt8.self).baseAddress, &privateKey) } == 1, "Cannot encode recording public key")
            self.publicKey = publicKey
            self.key = privateKey
            withUnsafeMutableBytes(of: &privateKey) { CCryptoBoringSSL_OPENSSL_cleanse($0.baseAddress, $0.count) }
        }
        convenience init(root: Data) throws {
            var seed = try PqCrypto.derive(root, context: "recording:X-Wing", count: 32)
            defer { seed.resetBytes(in: 0..<seed.count) }
            try self.init(seed: seed)
        }
        convenience init() throws { try self.init(seed: SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }) }
        deinit { withUnsafeMutableBytes(of: &key) { CCryptoBoringSSL_OPENSSL_cleanse($0.baseAddress, $0.count) } }
        func decapsulate(_ ciphertext: Data) throws -> Data {
            try require(ciphertext.count == kemCiphertextBytes, "Invalid X-Wing ciphertext length")
            var secret = Data(count: 32)
            let result = secret.withUnsafeMutableBytes { out in ciphertext.withUnsafeBytes { input in
                CCryptoBoringSSL_XWING_decap(out.bindMemory(to: UInt8.self).baseAddress,
                    input.bindMemory(to: UInt8.self).baseAddress, &key)
            } }
            try require(result == 1, "Cannot decapsulate key")
            return secret
        }
    }

    static func encapsulate(_ publicKey: Data) throws -> (secret: Data, ciphertext: Data) {
        try require(publicKey.count == kemPublicBytes, "Invalid X-Wing public key length")
        var ciphertext = Data(count: kemCiphertextBytes), secret = Data(count: 32)
        let result = ciphertext.withUnsafeMutableBytes { out in secret.withUnsafeMutableBytes { shared in publicKey.withUnsafeBytes { input in
            CCryptoBoringSSL_XWING_encap(out.bindMemory(to: UInt8.self).baseAddress, shared.bindMemory(to: UInt8.self).baseAddress, input.bindMemory(to: UInt8.self).baseAddress)
        } } }
        try require(result == 1, "Cannot encapsulate key")
        return (secret, ciphertext)
    }
}
