import XCTest
@testable import AsiusCore
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

final class HttpProxyTests: XCTestCase {
    @MainActor func testForwardingWithoutWebViewAndRepeatedSnapshots() async throws {
        let id = String(repeating: "a", count: 32), lease = String(repeating: "b", count: 32)
        let url = "https://api.asius.ai/v1/nav/directions?from=24,59&to=25,60&alternatives=true"
        let noise = Data((0..<16000).map { _ in UInt8.random(in: 0...255) })
        let body = Data(try json(["routes": [], "padding": SessionCrypto.b64(noise)]).utf8)
        var packed = Data(); var claims = 0; var fetches = 0; var done = false
        let proxy = HttpProxy(call: { peer, method, params in
            XCTAssertEqual(peer, "device")
            if method == "claimHttpRequest" {
                claims += 1
                return ["accepted": true, "lease": lease, "method": "GET", "url": url, "headers": ["Authorization": "Asius deviceproof"]]
            }
            XCTAssertEqual(method, "sendHttpResponse")
            XCTAssertEqual(params["requestId"] as? String, id); XCTAssertEqual(params["lease"] as? String, lease)
            XCTAssertEqual(params["offset"] as? Int, packed.count)
            let part = try XCTUnwrap(Data(base64Encoded: params.string("chunk")))
            XCTAssertLessThanOrEqual(part.count, 3072)
            packed.append(part)
            done = packed.count == params["total"] as? Int
            if done { XCTAssertEqual(params["digest"] as? String, SHA256.hash(data: packed).map { String(format: "%02x", $0) }.joined()) }
            return ["nextOffset": packed.count, "done": done]
        }, fetch: { method, requested, headers, reqBody in
            XCTAssertEqual(method, "GET")
            XCTAssertEqual(headers["Authorization"], "Asius deviceproof")
            XCTAssertEqual(requested, url)
            XCTAssertNil(reqBody)
            fetches += 1
            return (200, body)
        })
        for _ in 0..<20 { proxy.update(peer: "device", requests: [id]) }
        for _ in 0..<200 where !done { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(done); XCTAssertEqual(claims, 1); XCTAssertEqual(fetches, 1)
        XCTAssertEqual(try DeviceNavigationRoute.unzip(packed), body)
    }

    @MainActor func testOfflineAppCancelsClaim() async throws {
        var cancelled = false
        let proxy = HttpProxy(call: { _, method, params in
            if method == "claimHttpRequest" {
                return ["accepted": true, "lease": String(repeating: "b", count: 32), "method": "GET",
                        "url": "https://api.asius.ai/v1/nav/search?q=Tartu&session=0123456789abcdef"]
            }
            XCTAssertEqual(method, "sendHttpResponse")
            XCTAssertEqual(params["cancel"] as? Bool, true)
            cancelled = true
            return ["cancelled": true]
        }, fetch: { _, _, _, _ in throw SessionError("Offline") })
        proxy.update(peer: "device", requests: [String(repeating: "a", count: 32)])
        for _ in 0..<200 where !cancelled { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(cancelled)
    }

    @MainActor func testRejectsNonHttpsUrls() async {
        XCTAssertTrue(HttpProxy.validUrl("https://api.asius.ai/v1/nav/search?q=Tartu"))
        XCTAssertTrue(HttpProxy.validUrl("https://example.com/custom/path"))
        for url in ["http://example.com/", "file:///etc/passwd", "/v1/nav/search?q=Tartu", "not-a-url"] {
            XCTAssertFalse(HttpProxy.validUrl(url))
        }
    }
}
