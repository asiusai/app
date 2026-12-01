import XCTest
@testable import AsiusCore

final class ServerUrlsTests: XCTestCase {
    func testDisabledServers() throws {
        XCTAssertEqual(try ServerUrls.parse(["api": "", "storage": ""]), ServerUrls(api: "", storage: ""))
    }
    func testValidationAndNormalization() throws {
        XCTAssertEqual(try ServerUrls.parse(["api": " https://API.example:443/ ", "storage": "https://storage.example:8443/"]),
                       ServerUrls(api: "https://api.example", storage: "https://storage.example:8443"))
        for storage in ["http://storage.example", "https://user@storage.example", "https://storage.example/api",
                      "https://storage.example/../", "https://storage.example?", "https://storage.example#",
                      "https://storage.example\\other", "not a URL"] {
            XCTAssertThrowsError(try ServerUrls.parse(["api": "https://api.example", "storage": storage]))
        }
        XCTAssertEqual(try ServerUrls.parse(nil), ServerUrls())
        XCTAssertEqual(try ServerUrls.parse(["relay": "wss://relay.example", "storage": ""]), ServerUrls())
    }
}
