import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import AsiusCore

final class ProtocolTests: XCTestCase {
    func testExpiredSessionsRequireNewKeys() throws {
        var now = 100.0
        let alice = try SessionCrypto(); let bob = try SessionCrypto()
        let a = SecureSession(identity: alice, transport: "web", now: { now })
        let b = SecureSession(identity: bob, transport: "web", now: { now })
        _ = try a.receive(b.receive(a.begin(bob.publicKey)).reply!)
        _ = try b.receive(a.encrypt(bob.publicKey, text: "confirm"))
        let delayed = try a.encrypt(bob.publicKey, text: "delayed")
        now += 86400
        XCTAssertFalse(a.ready(bob.publicKey))
        XCTAssertThrowsError(try a.encrypt(bob.publicKey, text: "expired"))
        XCTAssertThrowsError(try b.receive(delayed))
        _ = try a.receive(b.receive(a.begin(bob.publicKey)).reply!)
        XCTAssertEqual(try b.receive(a.encrypt(bob.publicKey, text: "fresh")).text, "fresh")
    }
    @MainActor func testAuthenticatedHttpRejectsUnsupportedDestinationsBeforeSending() async throws {
        let http = AuthenticatedHttp(identity: try SessionCrypto())
        for (service, path, method) in [
            ("navigation", "https://example.com/v1/nav/search", "GET"),
            ("navigation", "//example.com/v1/nav/search", "GET"),
            ("navigation", "/v1/nav/search#fragment", "GET"),
            ("navigation", "/v1/nav/../other", "GET"),
            ("navigation", "/v1/nav/%2e%2e/other", "GET"),
            ("turn", "/v1/turn/credentials", "GET"),
            ("storage", "/v1/device/routes", "PATCH"),
            ("storage", "/other/device/routes", "DELETE"),
            ("other", "/v1/routes", "GET")] {
            do { _ = try await http.request(service: service, path: path, method: method, body: nil); XCTFail("Unsupported request succeeded: \(service) \(method) \(path)") }
            catch { XCTAssertTrue(error is SessionError) }
        }
    }

    func testPythonDeviceInteroperability() async throws {
        guard let origin = ProcessInfo.processInfo.environment["ASIUS_SESSION_TEST_URL"] else { throw XCTSkip("Start the loopback Python protocol harness") }
        func post(_ path: String, _ body: SessionObject) async throws -> (Int, SessionObject) {
            var request = URLRequest(url: URL(string: origin + path)!, timeoutInterval: 5)
            request.httpMethod = "POST"; request.httpBody = Data(try json(body).utf8)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            let (data, response) = try await URLSession.shared.data(for: request)
            return ((response as! HTTPURLResponse).statusCode, try object(String(decoding: data, as: UTF8.self)))
        }
        let (_, device) = try await post("/session", ["transport": "bluetooth"])
        let peer = try device.string("publicKey"); let path = try "/wire/" + device.string("id")
        let client = SecureSession(identity: try SessionCrypto(), transport: "bluetooth")
        func exchange(_ wire: SessionObject) async throws -> SessionObject {
            let (status, result) = try await post(path, wire)
            XCTAssertEqual(status, 200)
            return result["wire"] as! SessionObject
        }
        _ = try client.receive(await exchange(client.begin(peer)))
        for text in ["Hello, Tallinn - õäöü", String(repeating: "x", count: 10000)] {
            let wire = try client.encrypt(peer, text: text)
            let reply = try client.receive(await exchange(wire))
            XCTAssertEqual(reply.text, text)
            let replay = try await post(path, wire)
            XCTAssertEqual(replay.0, 400)
        }
        let valid = try client.encrypt(peer, text: "still connected")
        var tampered = valid; tampered["n"] = 500
        let rejected = try await post(path, tampered)
        XCTAssertEqual(rejected.0, 400)
        let reply = try client.receive(await exchange(valid))
        XCTAssertEqual(reply.text, "still connected")
    }
    func testRecordingEnvelopesAndTampering() throws {
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        for name in ["recording.json", "recording-device.json"] {
            let f = try object(String(contentsOf: source.appendingPathComponent("android/fixtures/" + name)))
            let keys = try RecordingKeys(root: SessionCrypto.unb64(f.string("root")))
            XCTAssertEqual(keys.publicKey, try f.string("storagePublicKey"))
            var document = f["document"] as! SessionObject
            XCTAssertEqual(try keys.unwrap(document: document, keyId: "interop-key", recipient: f.string("recipient")), try SessionCrypto.unb64(f.string("contentKey")))
            XCTAssertThrowsError(try RecordingKeys(root: PqCrypto.randomRoot()).unwrap(document: document, keyId: "interop-key", recipient: f.string("recipient")))
            XCTAssertThrowsError(try keys.unwrap(document: document, keyId: "other", recipient: f.string("recipient")))
            document["version"] = 2
            XCTAssertThrowsError(try keys.unwrap(document: document, keyId: "interop-key", recipient: f.string("recipient")))
        }
    }
    private func fixture() throws -> SessionObject {
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try object(String(contentsOf: source.appendingPathComponent("android/fixtures/protocol.json")))
    }
    private func hex(_ value: String) -> Data {
        let bytes = Array(value.utf8)
        return Data(stride(from: 0, to: bytes.count, by: 2).map { UInt8(String(decoding: bytes[$0..<$0 + 2], as: UTF8.self), radix: 16)! })
    }
    func testEphemeralSessionReplayAndReconnect() throws {
        let alice = try SessionCrypto(); let bob = try SessionCrypto()
        let a = SecureSession(identity: alice, transport: "bluetooth")
        let b = SecureSession(identity: bob, transport: "bluetooth")
        let hello = try a.begin(bob.publicKey)
        var downgraded = hello; downgraded["v"] = 6
        XCTAssertThrowsError(try b.receive(downgraded))
        for offset in [0, 1184] {
            var kem = try SessionCrypto.unb64(hello.string("kem"))
            kem[offset] ^= 1
            var tampered = hello; tampered["kem"] = SessionCrypto.b64(kem)
            XCTAssertThrowsError(try b.receive(tampered))
        }
        _ = try a.receive(b.receive(hello).reply!)
        let first = try a.encrypt(bob.publicKey, text: "hello")
        XCTAssertEqual(try b.receive(first).text, "hello")
        XCTAssertThrowsError(try b.receive(first))
        let replay = try b.receive(hello).reply!
        XCTAssertThrowsError(try a.receive(replay))
        XCTAssertEqual(try b.receive(a.encrypt(bob.publicKey, text: "second")).text, "second")
        XCTAssertEqual(try a.receive(b.encrypt(alice.publicKey, text: "reply")).text, "reply")
        b.clear()
        XCTAssertThrowsError(try b.receive(a.encrypt(bob.publicKey, text: "stale")))
        let web = SecureSession(identity: alice, transport: "web")
        XCTAssertThrowsError(try b.receive(web.begin(bob.publicKey)))
    }
    func testFramingFixtureAndLossRecovery() throws {
        let f = try fixture()
        let encoded = try BleFrames.encode(Data(f.string("plaintext").utf8), frameBytes: 20, id: 1234)
        XCTAssertEqual(encoded, (f["frames"] as! [String]).map(hex))
        let parser = BleFrames.Assembler()
        XCTAssertNil(try parser.feed(encoded[1]))
        XCTAssertNil(try parser.feed(encoded[0]))
        XCTAssertThrowsError(try parser.feed(encoded[2]))
        var result: Data?
        for frame in encoded { result = try parser.feed(frame) }
        XCTAssertEqual(result, Data(try f.string("plaintext").utf8))
        XCTAssertEqual(try parser.feed(BleFrames.encode(Data(), frameBytes: 20)[0]), Data())
        XCTAssertThrowsError(try BleFrames.encode(Data(count: BleFrames.maximumMessage + 1), frameBytes: 20))
    }
    private func signToken(_ signer: SessionCrypto, claims: SessionObject) throws -> String {
        let header = SessionCrypto.b64(Data(try json(["alg": "ML-DSA-65", "typ": "JWT", "key": signer.signingPublicKey]).utf8))
        let message = header + "." + SessionCrypto.b64(Data(try json(claims).utf8))
        return message + "." + SessionCrypto.b64(try signer.sign(Data(message.utf8)))
    }
    func testPairingTokenVerification() throws {
        let signer = try SessionCrypto(); let other = try SessionCrypto()
        let jti = String(repeating: "a", count: 36)
        let token = try signToken(signer, claims: ["type": "pair", "to": signer.publicKey, "jti": jti])
        let verified = try SessionCrypto.verifyToken(token, peer: signer.publicKey)
        XCTAssertEqual(verified["to"] as? String, signer.publicKey)
        XCTAssertEqual(verified["jti"] as? String, jti)
        XCTAssertThrowsError(try SessionCrypto.verifyToken(token, peer: other.publicKey))
        XCTAssertThrowsError(try SessionCrypto.verifyToken(try signToken(signer, claims: ["type": "navigation", "to": signer.publicKey, "jti": jti]), peer: signer.publicKey))
        XCTAssertThrowsError(try SessionCrypto.verifyToken(try signToken(signer, claims: ["type": "pair", "to": signer.publicKey, "jti": "short"]), peer: signer.publicKey))
    }
}
