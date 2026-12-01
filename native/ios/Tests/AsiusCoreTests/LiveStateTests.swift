import XCTest
@testable import AsiusCore

final class LiveStateTests: XCTestCase {
    private func fixture() throws -> SessionObject {
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try object(String(contentsOf: source.appendingPathComponent("android/fixtures/live-state.json")))
    }
    func testReconstructsPythonBatches() throws {
        let fixture = try fixture(), decoder = LiveStateDecoder()
        let frames = fixture["frames"] as! [SessionObject], states = fixture["states"] as! [SessionObject]
        for i in frames.indices {
            XCTAssertEqual(try json(decoder.receive(peer: "peer", kind: "bluetooth", value: frames[i])!), try json(states[i]))
        }
    }
    func testLostBatchAndLateTransportCannotRollback() throws {
        let frames = try fixture()["frames"] as! [SessionObject], decoder = LiveStateDecoder()
        XCTAssertNotNil(decoder.receive(peer: "peer", kind: "bluetooth", value: frames[0]))
        XCTAssertNil(decoder.receive(peer: "peer", kind: "bluetooth", value: frames[2]))
        XCTAssertNotNil(decoder.receive(peer: "peer", kind: "bluetooth", value: frames[3]))
        XCTAssertNil(decoder.receive(peer: "peer", kind: "web", value: frames[0]))
        XCTAssertNil(decoder.receive(peer: "peer", kind: "bluetooth", value: frames[3]))
    }
}
