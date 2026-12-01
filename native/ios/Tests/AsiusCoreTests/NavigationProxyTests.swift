import XCTest
@testable import AsiusCore
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

final class NavigationProxyTests: XCTestCase {
    @MainActor func testForwardingWithoutWebViewAndRepeatedSnapshots() async throws {
        let id = String(repeating: "a", count: 32), lease = String(repeating: "b", count: 32)
        let path = "/v1/nav/directions/v5/mapbox/driving-traffic/24,59;25,60?steps=true"
        let noise = Data((0..<16000).map { _ in UInt8.random(in: 0...255) })
        let body = Data(try json(["routes": [], "padding": SessionCrypto.b64(noise)]).utf8)
        var packed = Data(); var claims = 0; var fetches = 0; var done = false
        let proxy = NavigationProxy(call: { peer, method, params in
            XCTAssertEqual(peer, "device")
            if method == "claimNavigationRequest" { claims += 1; return ["accepted": true, "authorization": "Bearer device.proof.signature", "lease": lease, "path": path] }
            XCTAssertEqual(method, "writeNavigationResponse")
            XCTAssertEqual(params["requestId"] as? String, id); XCTAssertEqual(params["lease"] as? String, lease)
            XCTAssertEqual(params["offset"] as? Int, packed.count)
            let part = try XCTUnwrap(Data(base64Encoded: params.string("chunk")))
            XCTAssertLessThanOrEqual(part.count, 3072)
            packed.append(part)
            done = packed.count == params["total"] as? Int
            if done { XCTAssertEqual(params["digest"] as? String, SHA256.hash(data: packed).map { String(format: "%02x", $0) }.joined()) }
            return ["nextOffset": packed.count, "done": done]
        }, fetch: { requested, authorization in
            XCTAssertEqual(authorization, "Bearer device.proof.signature")
            XCTAssertEqual(requested, path); fetches += 1
            return ["status": 200, "body": SessionCrypto.b64(body)]
        })
        for _ in 0..<20 { proxy.update(peer: "device", requests: [id]) }
        for _ in 0..<200 where !done { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(done); XCTAssertEqual(claims, 1); XCTAssertEqual(fetches, 1)
        XCTAssertEqual(try DeviceNavigationRoute.unzip(packed), body)
    }

    @MainActor func testOfflineAppReleasesClaim() async throws {
        var released = false
        let proxy = NavigationProxy(call: { _, method, _ in
            if method == "claimNavigationRequest" {
                return ["accepted": true, "authorization": "Bearer device.proof.signature", "lease": String(repeating: "b", count: 32), "path": "/v1/nav/search/searchbox/v1/suggest?q=Tartu"]
            }
            XCTAssertEqual(method, "releaseNavigationRequest"); released = true
            return ["released": true]
        }, fetch: { _, _ in throw SessionError("Offline") })
        proxy.update(peer: "device", requests: [String(repeating: "a", count: 32)])
        for _ in 0..<200 where !released { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(released)
    }

    @MainActor func testRejectsTilesAndOtherHosts() async {
        XCTAssertTrue(NavigationProxy.validPath("/v1/nav/search/searchbox/v1/suggest?q=Tartu"))
        for path in ["https://example.com/", "/v1/nav/maps/v4/roads/1/2/3.pbf?", "/v1/nav/../../storage?", "/v1/nav/search/searchbox/v1/suggest?q=Tartu#fragment"] {
            XCTAssertFalse(NavigationProxy.validPath(path))
        }
    }
}
