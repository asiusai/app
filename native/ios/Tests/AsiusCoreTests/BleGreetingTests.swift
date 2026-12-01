#if canImport(CoreBluetooth)
import CoreBluetooth
import XCTest
@testable import AsiusCore

final class BleGreetingTests: XCTestCase {
    @MainActor func testStatusReadRecoversStaleHandlesWithoutReconnecting() async throws {
        var reads = 0
        var discoveries = 0
        let data = try await BleLink.readStatus({
            reads += 1
            if reads == 1 { throw NSError(domain: CBATTErrorDomain, code: CBATTError.Code.invalidHandle.rawValue) }
            return Data("status".utf8)
        }, rediscover: { discoveries += 1 })
        XCTAssertEqual(data, Data("status".utf8))
        XCTAssertEqual(reads, 2)
        XCTAssertEqual(discoveries, 1)
    }

    @MainActor func testStatusRecoveryIsBoundedAndDoesNotRetryAuthorizationErrors() async throws {
        for (code, expected) in [(CBATTError.Code.invalidHandle, 3), (.insufficientAuthentication, 1)] {
            var reads = 0
            do {
                _ = try await BleLink.readStatus({
                    reads += 1
                    throw NSError(domain: CBATTErrorDomain, code: code.rawValue)
                }, rediscover: {})
                XCTFail("The Bluetooth error must propagate")
            } catch { XCTAssertEqual((error as NSError).code, code.rawValue) }
            XCTAssertEqual(reads, expected)
        }
    }

    @MainActor func testSecurityReadRecoversAfterBondResolution() async throws {
        var attempts = 0
        _ = try await BleLink.readSecureStatus({
            attempts += 1
            if attempts < 3 { throw NSError(domain: CBATTErrorDomain, code: CBATTError.Code.unlikelyError.rawValue) }
            return Data([1])
        }, connected: { true })
        XCTAssertEqual(attempts, 3)
    }

    @MainActor func testSecurityReadRetryIsBoundedAndPreservesOtherFailures() async throws {
        for (code, connected, expected) in [
            (CBATTError.Code.unlikelyError, true, 3),
            (.unlikelyError, false, 1),
            (.insufficientAuthentication, true, 1)
        ] {
            var attempts = 0
            do {
                _ = try await BleLink.readSecureStatus({
                    attempts += 1
                    throw NSError(domain: CBATTErrorDomain, code: code.rawValue)
                }, connected: { connected })
                XCTFail("The Bluetooth error must propagate")
            } catch { XCTAssertEqual((error as NSError).code, code.rawValue) }
            XCTAssertEqual(attempts, expected)
        }
    }
}
#endif
