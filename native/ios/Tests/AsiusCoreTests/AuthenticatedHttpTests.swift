import XCTest
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
@testable import AsiusCore

private final class ServiceFixture: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path
        if path.hasPrefix("/v1/nav/") {
            guard request.url?.host == "api.asius.ai", request.value(forHTTPHeaderField: "Authorization") == "Asius " + String(repeating: "a", count: 12000) else {
                client?.urlProtocol(self, didFailWithError: SessionError("Device proof was changed"))
                return
            }
        }
        if path == "/v1/routes" {
            let expectedHost = "storage.example"
            let prefix = "Asius "
            guard request.url?.host == expectedHost, request.value(forHTTPHeaderField: "Authorization")?.hasPrefix(prefix) == true else {
                client?.urlProtocol(self, didFailWithError: SessionError("Wrong service destination or authentication"))
                return
            }
        }
        if path == "/wait" { return }
        let headers = path == "/declared-large" ? ["Content-Length": "1000000"] : [:]
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(repeating: 42, count: 16))
        if path == "/stream-large" { client?.urlProtocol(self, didLoad: Data(repeating: 42, count: 17)) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class AuthenticatedHttpTests: XCTestCase {
    @MainActor func testNavigationForwardsLargeDeviceProofWithoutAppSigning() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ServiceFixture.self]
        let http = AuthenticatedHttp(identity: try SessionCrypto(), configuration: configuration)
        let path = "/v1/nav/search?q=Tartu&session=0123456789abcdef"
        let reply = try await http.request(service: "navigation", path: path, method: "GET", body: nil,
                                           navigationAuthorization: "Asius " + String(repeating: "a", count: 12000))
        XCTAssertEqual(reply["status"] as? Int, 200)
        do {
            _ = try await http.request(service: "navigation", path: path, method: "GET", body: nil)
            XCTFail("App proof allowed for navigation")
        } catch {}
    }
    @MainActor func testCustomStorageKeepsOtherServicesAndPathRestrictions() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ServiceFixture.self]
        let http = AuthenticatedHttp(identity: try SessionCrypto(), storageOrigin: "https://storage.example:8443", configuration: configuration)
        for (service, path, method) in [("storage", "/v1/routes", "GET")] {
            let reply = try await http.request(service: service, path: path, method: method, body: nil)
            XCTAssertEqual(reply["status"] as? Int, 200)
        }
        let selected = AuthenticatedHttp(identity: try SessionCrypto(), configuration: configuration)
        let reply = try await selected.request(service: "storage", path: "/v1/routes", method: "GET", body: nil, requestedStorageOrigin: "https://storage.example")
        XCTAssertEqual(reply["status"] as? Int, 200)
        for origin in ["http://storage.example", "https://storage.example/path", "https://user@storage.example"] {
            do {
                _ = try await selected.request(service: "storage", path: "/v1/routes", method: "GET", body: nil, requestedStorageOrigin: origin)
                XCTFail("Invalid storage override accepted")
            } catch {}
        }
        do {
            _ = try await selected.request(service: "navigation", path: "/v1/nav/search", method: "GET", body: nil, requestedStorageOrigin: "https://storage.example")
            XCTFail("Navigation override accepted")
        } catch {}
        do {
            _ = try await http.request(service: "turn", path: "/v1/turn/credentials", method: "POST", body: nil)
            XCTFail("App TURN request allowed")
        } catch {}
        for path in ["//elsewhere.example/v1/routes", "/v1/../../other"] {
            do {
                _ = try await http.request(service: "storage", path: path, method: "GET", body: nil)
                XCTFail("Invalid path accepted")
            } catch {}
        }
    }
    private func client() -> BoundedServiceHttp {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ServiceFixture.self]
        return BoundedServiceHttp(configuration: configuration, limit: 32)
    }
    func testResponseBoundsWithAndWithoutContentLength() async throws {
        let client = client(); defer { client.invalidate() }
        for path in ["declared-large", "stream-large"] {
            do {
                _ = try await client.data(for: URLRequest(url: URL(string: "https://test.invalid/" + path)!))
                XCTFail("Oversized response was accepted")
            } catch { XCTAssertEqual(error.localizedDescription, SessionError("Service response is too large").localizedDescription) }
        }
        // A rejected response must not poison the pooled session or other requests.
        async let first = client.data(for: URLRequest(url: URL(string: "https://test.invalid/ok")!))
        async let second = client.data(for: URLRequest(url: URL(string: "https://test.invalid/ok")!))
        let replies = try await [first, second]
        XCTAssertEqual(replies.map { $0.0.count }, [16, 16])
    }
    func testCancellationBeforeAndDuringDownload() async throws {
        let client = client(); defer { client.invalidate() }
        for delay in [UInt64(0), 20_000_000] {
            let task = Task { try await client.data(for: URLRequest(url: URL(string: "https://test.invalid/wait")!)) }
            if delay > 0 { try await Task.sleep(nanoseconds: delay) }
            task.cancel()
            do { _ = try await task.value; XCTFail("Cancelled request completed") }
            catch { XCTAssertEqual((error as? URLError)?.code, .cancelled) }
        }
    }
}
