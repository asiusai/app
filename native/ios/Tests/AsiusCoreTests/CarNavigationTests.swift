import XCTest
@testable import AsiusCore

final class CarNavigationTests: XCTestCase {
    private let now = 1_800_000_000_000.0
    private func event(started: Bool = true, engaged: Bool = true) -> SessionObject {
        ["receivedAt": now, "payload": ["navigation": ["status": "ready", "revision": String(repeating: "a", count: 64), "destination": ["latitude": 59.44, "longitude": 24.75]], "params": ["IsMetric": true,
            "NavDestination": ["latitude": 59.44, "longitude": 24.75, "name": "Harbour", "address": "Tallinn"]],
            "services": ["deviceState": ["started": started],
                "carState": ["canValid": true, "vEgo": 20, "vEgoCluster": 21, "vCruiseCluster": 90],
                "selfdriveState": ["enabled": engaged],
                "gpsLocation": ["hasFix": true, "latitude": 59.43, "longitude": 24.74, "speed": 20, "bearingDeg": 359, "unixTimestampMillis": now],
                "navInstruction": ["maneuverPrimaryText": "Mere pst", "maneuverType": "turn", "maneuverModifier": "right", "maneuverDistance": 100, "distanceRemaining": 1800, "timeRemaining": 240]]]]
    }
    func testFreshGuidanceAndEngagedCruise() {
        let state = CarNavigationState(event: event(), now: now)
        XCTAssertEqual(state.speed, 76); XCTAssertEqual(state.cruise, 90)
        XCTAssertEqual(state.heading, 359)
        XCTAssertEqual(state.instruction?.remainingTime, 240)
        XCTAssertEqual(state.instruction?.symbol, "arrow.turn.up.right")
        XCTAssertNil(CarNavigationState(event: event(engaged: false), now: now).cruise)
    }
    func testIgnitionOffKeepsDestinationWithoutDrivingGuidance() {
        let state = CarNavigationState(event: event(started: false), now: now)
        XCTAssertEqual(state.speed, 0); XCTAssertNil(state.cruise); XCTAssertNil(state.instruction)
        XCTAssertEqual(state.destination?.name, "Harbour")
    }
    func testExpiredOrFutureTelemetryCannotEnableControls() {
        for time in [now + 5000, now - 100] {
            let state = CarNavigationState(event: event(), now: time)
            XCTAssertFalse(state.fresh); XCTAssertNil(state.position); XCTAssertNil(state.speed)
            XCTAssertNil(state.destination); XCTAssertNil(state.instruction)
        }
    }
    func testRelayAuthenticationAloneIsNotDeviceConnection() {
        let snapshot: SessionObject = ["web": ["connected": true]]
        XCTAssertEqual(CarNavigationState(event: nil, snapshot: snapshot, now: now).connection, "Disconnected")
        XCTAssertEqual(CarNavigationState(event: event(), snapshot: snapshot, now: now).connection, "Internet")
        let bluetooth: SessionObject = ["bluetooth": ["connected": true, "peer": "device"]]
        XCTAssertEqual(CarNavigationState(event: event(), snapshot: bluetooth, peer: "device", now: now).connection, "Bluetooth")
        XCTAssertEqual(CarNavigationState(event: nil, snapshot: bluetooth, peer: "other", now: now).connection, "Disconnected")
    }
    func testOtherDestinationCannotSupplyGuidance() {
        var value = event()
        var payload = value["payload"] as! SessionObject
        payload["navigation"] = ["status": "ready", "revision": String(repeating: "a", count: 64), "destination": ["latitude": 60.0, "longitude": 25.0]]
        value["payload"] = payload
        let state = CarNavigationState(event: value, now: now)
        XCTAssertNil(state.routeRevision); XCTAssertNil(state.instruction)
    }
    func testGPSUsesDeviceClockWhenPhoneUTCIsDifferent() {
        for offset in [-60_000.0, 60_000.0] {
            var value = event()
            var payload = value["payload"] as! SessionObject
            var services = payload["services"] as! SessionObject
            var gps = services["gpsLocation"] as! SessionObject
            gps["unixTimestampMillis"] = now + offset
            gps["sampleMonoTime"] = 100.0
            services["gpsLocation"] = gps
            payload["sampledAt"] = 100.2
            payload["services"] = services
            value["payload"] = payload
            XCTAssertEqual(CarNavigationState(event: value, now: now).position?.latitude, 59.43)
        }
    }
    func testGPSAgeIncludesTimeSinceReceipt() {
        var value = event()
        var payload = value["payload"] as! SessionObject
        var services = payload["services"] as! SessionObject
        var gps = services["gpsLocation"] as! SessionObject
        gps["sampleMonoTime"] = 92.0
        services["gpsLocation"] = gps
        payload["sampledAt"] = 100.0
        payload["services"] = services
        value["payload"] = payload
        XCTAssertNotNil(CarNavigationState(event: value, now: now).position)
        let aged = CarNavigationState(event: value, now: now + 2000)
        XCTAssertTrue(aged.fresh)
        XCTAssertNil(aged.position)
    }
    func testGPSSelectsFreshestDeviceSampleInsteadOfLatestUTC() {
        var value = event()
        var payload = value["payload"] as! SessionObject
        var services = payload["services"] as! SessionObject
        var gps = services["gpsLocation"] as! SessionObject
        gps["sampleMonoTime"] = 98.0
        services["gpsLocation"] = gps
        gps["sampleMonoTime"] = 99.5
        gps["unixTimestampMillis"] = now - 60_000
        gps["latitude"] = 59.435
        services["gpsLocationExternal"] = gps
        payload["sampledAt"] = 100.0
        payload["services"] = services
        value["payload"] = payload
        XCTAssertEqual(CarNavigationState(event: value, now: now).position?.latitude, 59.435)
    }
    func testPhoneBackgroundAndDashboardDoNotStopCarSession() {
        var activity = SessionActivity()
        activity.set("phone", active: true)
        activity.set("carplay:main", active: true)
        activity.set("phone", active: false)
        XCTAssertTrue(activity.isActive)
        activity.set("carplay:dashboard", active: true)
        activity.set("carplay:main", active: false)
        XCTAssertTrue(activity.isActive)
        activity.set("carplay:dashboard", active: false)
        XCTAssertFalse(activity.isActive)
        activity.set("phone", active: true)
        activity.set("carplay:main", active: false)
        XCTAssertTrue(activity.isActive)
    }
    func testCancelledTripCannotRestartFromStaleOrRepeatedTelemetry() {
        let state = CarNavigationState(event: event(), now: now)
        var cancellation = CarNavigationCancellation()
        cancellation.cancel(peer: "device", destination: state.destination)
        XCTAssertTrue(cancellation.blocks(peer: "device", state: state))
        XCTAssertTrue(cancellation.blocks(peer: "device", state: CarNavigationState(event: nil, now: now)))
        XCTAssertTrue(cancellation.blocks(peer: "device", state: state))
        var cleared = event()
        var payload = cleared["payload"] as! SessionObject
        payload["params"] = ["IsMetric": true]
        cleared["payload"] = payload
        XCTAssertFalse(cancellation.blocks(peer: "device", state: CarNavigationState(event: cleared, now: now)))
        XCTAssertFalse(cancellation.blocks(peer: "device", state: state))
    }
    func testCancellationDoesNotBlockANewSelectionOrAnotherDevice() {
        let state = CarNavigationState(event: event(), now: now)
        var cancellation = CarNavigationCancellation()
        cancellation.cancel(peer: "device", destination: state.destination)
        XCTAssertFalse(cancellation.blocks(peer: "other", state: state))
        cancellation.cancel(peer: "device", destination: state.destination)
        cancellation.resume()
        XCTAssertFalse(cancellation.blocks(peer: "device", state: state))
    }
}
