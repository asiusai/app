import XCTest

@MainActor
final class LaunchTests: XCTestCase {
    func testNativeIdentityAndDemo() {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "ai.asius.app")
        app.launch()
        let demo = app.buttons["Try a demo"]
        guard demo.waitForExistence(timeout: 30) else {
            print(app.debugDescription)
            XCTFail("Native identity must load before the welcome screen.")
            return
        }
        demo.tap()
        XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 30))
        app.buttons["Routes"].tap()
        XCTAssertTrue(app.staticTexts["Routes"].waitForExistence(timeout: 10))
        let route = app.switches["Sample drive Road, wide and driver recordings"]
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: route)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 15), .completed)
        // This WebKit toggle is a full-width route row, not a native switch thumb.
        route.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(app.buttons["Close route preview"].waitForExistence(timeout: 15), app.debugDescription)
        let play = app.buttons["Start recording playback"]
        XCTAssertTrue(play.waitForExistence(timeout: 60), app.debugDescription)
        play.tap()
        XCTAssertTrue(app.buttons["Pause recording"].waitForExistence(timeout: 10))
        let progress = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value != %@", "0:00"), object: app.sliders["Seek recording"])
        XCTAssertEqual(XCTWaiter.wait(for: [progress], timeout: 15), .completed)
        XCTAssertFalse(app.staticTexts["Unable to play this recording"].exists)
        XCTAssertTrue(app.buttons["Download all segments preview.mp4"].exists)
    }
}
