import XCTest

final class SafariLauncherTests: XCTestCase {
    @MainActor
    func testNativePopup() throws {
        continueAfterFailure = false
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        XCTAssertTrue(safari.staticTexts["Send and receive Lotus"].waitForExistence(timeout: 12))
        XCTAssertFalse(safari.staticTexts["Connected to the private Lotus V2 testnet."].exists)
        let menu = safari.buttons["MoreMenuButton"]
        let extensionName = "Vase · Testnet status"
        let launcher = safari.buttons[extensionName]
        if !launcher.exists { menu.tap() }
        if !launcher.exists {
            safari.buttons["ManageExtensions"].tap()
            let toggle = safari.switches[extensionName]
            XCTAssertTrue(toggle.waitForExistence(timeout: 5))
            if toggle.value as? String == "0" { toggle.tap() }
            XCTAssertEqual(toggle.value as? String, "1")
            safari.navigationBars["Manage Extensions"].buttons["Done"].tap()
            if !launcher.exists { menu.tap() }
        }
        XCTAssertTrue(launcher.waitForExistence(timeout: 5))
        launcher.tap()
        let launch = safari.links["Open Vase testnet status"]
        XCTAssertTrue(launch.waitForExistence(timeout: 8))
        XCTAssertTrue(safari.staticTexts["Private testnet · Read-only status"].exists)
        save("Native Safari extension popup")
        launch.tap()

        XCTAssertTrue(safari.staticTexts["Connected to the private Lotus V2 testnet."].waitForExistence(timeout: 12))
        XCTAssertTrue(safari.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Wallet setup and payments require separate approval.")).firstMatch.exists)
        let details = safari.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Network details")).firstMatch
        XCTAssertTrue(details.exists)
        details.tap()
        XCTAssertTrue(safari.staticTexts["lotus-v2-testnet-placeholder-5e8fa08f"].waitForExistence(timeout: 5))
        XCTAssertTrue(safari.staticTexts["000020f309c801f2999afc2feea6c541b2c1954fd36f32470bb9c36d7cbb39a2"].exists)
        save("Pinned private Vase status")
        let block = safari.links["View this block in the explorer"]
        XCTAssertTrue(block.exists)
        block.tap()
        XCTAssertTrue(safari.staticTexts["f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000"].waitForExistence(timeout: 12))
        save("Chronik indexed block")
    }

    @MainActor
    private func save(_ name: String) {
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = name
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }
}
