import XCTest
@testable import AsiusCore

final class LocalVideoTests: XCTestCase {
    private let candidate = "a=candidate:1 1 UDP 2130706431 192.168.43.1 54321 typ host"
    func testOnlyAccessoryWifiCredentialsAreAccepted() throws {
        _ = try LocalVideoWifiRequest(ssid: "Asius-Live-1234", password: "temporary-password", session: "lease")
        for name in ["Public Wi-Fi", "Asius-Live-\n", "Asius-Live-" + String(repeating: "x", count: 30)] {
            XCTAssertThrowsError(try LocalVideoWifiRequest(ssid: name, password: "temporary-password", session: "lease"))
        }
        for password in ["short", "password\n", String(repeating: "x", count: 64)] {
            XCTAssertThrowsError(try LocalVideoWifiRequest(ssid: "Asius-Live-1234", password: password, session: "lease"))
        }
        XCTAssertThrowsError(try LocalVideoWifiRequest(ssid: "Asius-Live-1234", password: "temporary-password", session: ""))
    }
    func testRoutesOnlyDeviceUdpAndPreservesAuthentication() throws {
        let fingerprint = "a=fingerprint:sha-256 11:22:33:44"
        let sdp = ["v=0", "a=ice-pwd:test-ice-password", fingerprint, candidate,
                   "a=candidate:2 1 udp 1 8.8.8.8 1234 typ host",
                   "a=candidate:3 1 tcp 1 192.168.43.1 1234 typ host",
                   "a=candidate:4 2 udp 1 192.168.43.1 1234 typ host",
                   "a=candidate:5 1 udp 1 192.168.43.1 1234 typ relay", "a=end-of-candidates", ""].joined(separator: "\r\n")
        let answer = try LocalVideoAnswer(sdp: sdp)
        XCTAssertEqual(answer.ports, [54321])
        let routed = try answer.routed(to: [54321: 23456])
        XCTAssertTrue(routed.contains("127.0.0.1 23456 typ host"))
        XCTAssertTrue(routed.contains(fingerprint))
        XCTAssertTrue(routed.contains("a=ice-pwd:test-ice-password"))
        XCTAssertTrue(routed.hasSuffix("a=end-of-candidates\r\n"))
        XCTAssertFalse(routed.contains("8.8.8.8")); XCTAssertFalse(routed.contains("192.168.43.1"))
        XCTAssertThrowsError(try answer.routed(to: [:]))
    }
    func testRejectsMissingMalformedAndExcessiveCandidates() throws {
        for sdp in ["v=0\r\n", "v=0\n\(candidate)", "\(candidate)\r\nv=0\na=candidate:2 1 udp 1 8.8.8.8 1234 typ host",
                    candidate.replacingOccurrences(of: "54321", with: "-1"),
                    candidate.replacingOccurrences(of: "54321", with: "65536"),
                    candidate.replacingOccurrences(of: "54321", with: "80"), String(repeating: "x", count: 65_537)] {
            XCTAssertThrowsError(try LocalVideoAnswer(sdp: sdp))
        }
        let excessive = (0..<5).map { candidate.replacingOccurrences(of: "54321", with: String(20000 + $0)) }.joined(separator: "\r\n")
        XCTAssertThrowsError(try LocalVideoAnswer(sdp: excessive))
        XCTAssertEqual(try LocalVideoAnswer(sdp: "\(candidate)\r\n\(candidate)\r\n").ports, [54321])
    }
}

#if canImport(Network)
import Network

final class LocalVideoDatagramsTests: XCTestCase {
    func testEncryptedDatagramsPassBothWaysAndClosingStopsListener() async throws {
        let queue = DispatchQueue(label: "asius.video-test")
        let parameters = NWParameters.udp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let server = try NWListener(using: parameters)
        let ready = expectation(description: "UDP server")
        server.stateUpdateHandler = { if case .ready = $0 { ready.fulfill() } }
        var received: NWConnection?
        server.newConnectionHandler = { connection in
            received = connection
            connection.start(queue: queue)
            connection.receiveMessage { data, _, _, error in
                XCTAssertNil(error)
                connection.send(content: data, completion: .contentProcessed { XCTAssertNil($0) })
            }
        }
        server.start(queue: queue)
        defer { server.cancel(); received?.cancel() }
        await fulfillment(of: [ready], timeout: 5)
        let serverPort = try XCTUnwrap(server.port)
        let forward = try LocalVideoDatagrams(endpoint: .hostPort(host: "127.0.0.1", port: serverPort), interface: nil) { XCTFail($0) }
        let port = try await forward.start()
        defer { forward.close() }
        let client = NWConnection(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!, using: .udp)
        defer { client.cancel() }
        let reply = expectation(description: "Opaque media returned")
        let payload = Data((0..<1200).map { UInt8($0 % 256) })
        client.start(queue: queue)
        client.receiveMessage { data, _, _, error in
            XCTAssertNil(error); XCTAssertEqual(data, payload); reply.fulfill()
        }
        client.send(content: payload, completion: .contentProcessed { XCTAssertNil($0) })
        await fulfillment(of: [reply], timeout: 5)
        forward.close()
        do { _ = try await forward.start(); XCTFail("Closed forwarder started") } catch {}
    }
    func testCancelBeforeStartDoesNotOpenSockets() async throws {
        let forward = try LocalVideoDatagrams(endpoint: .hostPort(host: "127.0.0.1", port: 12345), interface: nil) { XCTFail($0) }
        forward.close()
        do { _ = try await forward.start(); XCTFail("Cancelled forwarder started") } catch {}
    }
}
#endif
