import XCTest
@testable import AsiusCore

final class StatusStreamTests: XCTestCase {
    private func fixture() throws -> SessionObject {
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try object(String(contentsOf: source.appendingPathComponent("android/fixtures/status.json")))
    }
    func testPythonStatusRejectsForgeryReplayAndExpiredKeys() throws {
        let f = try fixture(), first = f["first"] as! SessionObject, installation = f["installation"] as! SessionObject
        let stream = try StatusStream(installation, now: 0)
        var tampered = first; tampered["n"] = 500
        XCTAssertThrowsError(try stream.receive(tampered, now: 0))
        XCTAssertTrue(try stream.receive(first, now: 0).contains("Test õäöü"))
        XCTAssertThrowsError(try stream.receive(first, now: 0))
        _ = try stream.receive(f["second"] as! SessionObject, now: 0)
        var wrong = installation; wrong["mac"] = (f["late"] as! SessionObject)["mac"]
        XCTAssertThrowsError(try StatusStream(wrong, now: 0).receive(first, now: 0))
        XCTAssertThrowsError(try StatusStream(installation, now: 0).receive(first, now: 86400))
        let rotated = try StatusStream(f["replacement"] as! SessionObject, now: 0)
        XCTAssertThrowsError(try rotated.receive(first, now: 0))
        _ = try rotated.receive(f["third"] as! SessionObject, now: 0)
    }
    func testSessionConsumesKeysBeforeTheBridge() throws {
        let f = try fixture(), alice = try SessionCrypto(), bob = try SessionCrypto()
        let a = SecureSession(identity: alice, transport: "web"), b = SecureSession(identity: bob, transport: "web")
        _ = try a.receive(b.receive(a.begin(bob.publicKey)).reply!)
        _ = try b.receive(a.encrypt(bob.publicKey, text: "{}"))
        XCTAssertNil(try a.receive(b.encrypt(alice.publicKey, text: json(f["installation"]!))).text)
        let baseline = try a.receive(b.encrypt(alice.publicKey, text: json(f["late"]!))).text!
        XCTAssertEqual(try object(baseline)["name"] as? String, "liveState")
        XCTAssertFalse(baseline.contains((f["late"] as! SessionObject)["key"] as! String))
        a.forget(bob.publicKey)
        var packet = f["first"] as! SessionObject; packet["from"] = bob.publicKey
        XCTAssertThrowsError(try a.receive(packet))
    }
}
