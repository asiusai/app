import XCTest
@testable import AsiusCore

final class DeviceNavigationRouteTests: XCTestCase {
    private let encoded = "H4sIAAAAAAACAx3HQQqAIBAAwL/sWcRspfIr4kF0CQ8p6HYI8e9Fc5sBJ9WLuD1gB8RaW8olMHWwzmmUGwpzSFy9+Gf+ofdTQMqdQ4kEdtmV+n63wLkWsBrVfAE1JhYnWQAAAA=="
    private let revision = "db465cbe69c08986df5353e149654d9b15e93505319aaaf738d33350df6bdb63"
    private func chunk() -> SessionObject {
        let size = Data(base64Encoded: encoded)!.count
        return ["revision": revision, "offset": 0, "nextOffset": size, "total": size, "chunk": encoded, "done": true]
    }
    @MainActor func testDeviceRouteIntegrityAndDecode() async throws {
        var requests = 0
        let route = try await DeviceNavigationRoute.read(revision: revision) { offset in
            requests += 1; XCTAssertEqual(offset, 0); return self.chunk()
        }
        XCTAssertEqual(requests, 1); XCTAssertEqual(route.points.count, 2)
        XCTAssertEqual(route.points[0].longitude, 24.74)
        XCTAssertEqual(route.distance, 1800); XCTAssertEqual(route.duration, 240)
    }
    @MainActor func testInvalidChunksCannotBecomeVisibleRoutes() async {
        for field in ["revision", "offset", "nextOffset", "total", "done", "chunk"] {
            var reply = chunk()
            switch field {
            case "revision": reply[field] = String(repeating: "a", count: 64)
            case "offset": reply[field] = 3072
            case "nextOffset": reply[field] = 0
            case "total": reply[field] = DeviceNavigationRoute.maximumBytes + 1
            case "done": reply[field] = false
            default: reply[field] = Data(repeating: 0, count: Data(base64Encoded: encoded)!.count).base64EncodedString()
            }
            do { _ = try await DeviceNavigationRoute.read(revision: revision) { _ in reply }; XCTFail("Accepted invalid \(field)") }
            catch { XCTAssertTrue(error is SessionError) }
        }
    }
    func testTruncatedCompressedDataAndInvalidGeometryAreRejected() throws {
        let packed = Data(base64Encoded: encoded)!
        XCTAssertThrowsError(try DeviceNavigationRoute.unzip(packed.dropLast()))
        XCTAssertThrowsError(try DeviceNavigationRoute.unzip(packed + Data([0])))
        XCTAssertThrowsError(try DeviceNavigationRoute.decode(Data("{\"distance\":10,\"duration\":2,\"geometry\":{\"coordinates\":[[20,100],[21,59]]}}".utf8)))
    }
}
