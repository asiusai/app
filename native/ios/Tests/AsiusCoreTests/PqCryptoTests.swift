import XCTest
@testable import AsiusCore

final class PqCryptoTests: XCTestCase {
    func testUpstreamXWingVectors() throws {
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let vectors = try JSONSerialization.jsonObject(with: Data(contentsOf: source.appendingPathComponent("android/fixtures/xwing.json"))) as! [[String: String]]
        func hex(_ value: String) -> Data {
            let chars = Array(value)
            return Data(stride(from: 0, to: chars.count, by: 2).map { UInt8(String(chars[$0..<$0 + 2]), radix: 16)! })
        }
        for vector in vectors {
            let key = try PqCrypto.KemKey(seed: hex(vector["seed"]!))
            let ciphertext = hex(vector["ct"]!), secret = hex(vector["ss"]!)
            XCTAssertEqual(key.publicKey, hex(vector["pk"]!))
            XCTAssertEqual(try key.decapsulate(ciphertext), secret)
            let generated = try PqCrypto.encapsulate(key.publicKey)
            XCTAssertEqual(try key.decapsulate(generated.ciphertext), generated.secret)
            for offset in [0, 1088] {
                var changed = ciphertext; changed[offset] ^= 1
                XCTAssertNotEqual(try key.decapsulate(changed), secret)
            }
            XCTAssertThrowsError(try key.decapsulate(ciphertext.dropLast()))
            let lowOrderCiphertext = ciphertext.prefix(1088) + Data(count: 32)
            XCTAssertThrowsError(try key.decapsulate(lowOrderCiphertext))
            let lowOrderPublic = key.publicKey.prefix(1184) + Data(count: 32)
            XCTAssertThrowsError(try PqCrypto.encapsulate(lowOrderPublic))
            let invalidPqPublic = Data(repeating: 255, count: 1152) + key.publicKey.dropFirst(1152)
            XCTAssertThrowsError(try PqCrypto.encapsulate(invalidPqPublic))
        }
    }
    func testRootRecoveryAndAuthenticatedIdentity() throws {
        let root = PqCrypto.randomRoot()
        let signing = try PqCrypto.SigningKey(root: root)
        let restored = try PqCrypto.SigningKey(root: root)
        XCTAssertEqual(signing.publicKey, restored.publicKey)
        let identity = try PqCrypto.identity(signing.publicKey)
        XCTAssertEqual(identity.count, 44)
        let message = Data("Asius PQ identity test".utf8)
        var signature = try signing.sign(message)
        XCTAssertTrue(try PqCrypto.verify(identity: identity, publicKey: signing.publicKey, signature: signature, message: message))
        XCTAssertFalse(try PqCrypto.verify(identity: String(repeating: "1", count: 44), publicKey: signing.publicKey, signature: signature, message: message))
        signature[0] ^= 1
        XCTAssertFalse(try PqCrypto.verify(identity: identity, publicKey: signing.publicKey, signature: signature, message: message))
        let recording = try PqCrypto.KemKey(root: root)
        let (secret, ciphertext) = try PqCrypto.encapsulate(recording.publicKey)
        XCTAssertEqual(try PqCrypto.KemKey(root: root).decapsulate(ciphertext), secret)
        XCTAssertNotEqual(try PqCrypto.KemKey().decapsulate(ciphertext), secret)
        XCTAssertThrowsError(try PqCrypto.SigningKey(root: Data(count: 32)))
        XCTAssertThrowsError(try recording.decapsulate(ciphertext.dropLast()))
    }
}
