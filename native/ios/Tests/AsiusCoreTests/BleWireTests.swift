import XCTest
@testable import AsiusCore

final class BleWireTests: XCTestCase {
    func testSharedWireFixturesAndMalformedPackets() throws {
        let source = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let data = try Data(contentsOf: source.appendingPathComponent("android/fixtures/ble-wire.json"))
        let fixtures = try JSONSerialization.jsonObject(with: data) as! [SessionObject]
        for fixture in fixtures {
            let hex = Array(try fixture.string("hex"))
            let bytes = Data(stride(from: 0, to: hex.count, by: 2).map { UInt8(String(hex[$0...($0 + 1)]), radix: 16)! })
            XCTAssertEqual(try BleWire.encode(fixture.string("text")), bytes)
            XCTAssertEqual(try BleWire.encode(BleWire.decode(bytes)), bytes)
            if bytes.first != 0xa7 { continue }
            let minimum = bytes[1] == 3 ? 134 : bytes.count
            for length in 0..<minimum { XCTAssertThrowsError(try BleWire.decode(bytes.prefix(length))) }
            if bytes[1] != 3 { XCTAssertThrowsError(try BleWire.decode(bytes + Data([0]))) }
            XCTAssertThrowsError(try BleWire.decode(Data(fixture.string("text").utf8)))
        }
    }
}
