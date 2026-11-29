import XCTest

final class RunnerTests: XCTestCase {
  func testWatchOnlyPreviewBundle() {
    let app = Bundle.main
    XCTAssertEqual(app.bundleIdentifier, "net.lotus.preview.vaseClientV2")
    XCTAssertEqual(
      app.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String,
      "Vase V2 Preview"
    )

    for key in [
      "NSCameraUsageDescription",
      "NSContactsUsageDescription",
      "NSFaceIDUsageDescription",
      "NSLocalNetworkUsageDescription",
      "NSBonjourServices",
      "CFBundleURLTypes",
      "NSAppTransportSecurity",
    ] {
      XCTAssertNil(app.object(forInfoDictionaryKey: key), key)
    }
  }
}
