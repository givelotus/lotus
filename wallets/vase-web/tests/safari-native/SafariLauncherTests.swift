import XCTest

private final class FixtureSessionDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

final class SafariLauncherTests: XCTestCase {
    @MainActor
    func testNativePopup() throws {
        continueAfterFailure = false
        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        XCTAssertTrue(safari.staticTexts["Send and receive Lotus"].waitForExistence(timeout: 12))
        XCTAssertFalse(safari.staticTexts["Connected to the private Lotus testnet."].exists)
        openLauncher(safari, name: "Vase · Testnet status", action: "Open Vase testnet status",
                     copy: "Private testnet · Read-only status")

        XCTAssertTrue(safari.staticTexts["Connected to the private Lotus testnet."].waitForExistence(timeout: 12))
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
    private func openLauncher(_ safari: XCUIApplication, name extensionName: String, action: String, copy: String) {
        let menu = safari.buttons["MoreMenuButton"]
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
        let launch = safari.links[action]
        XCTAssertTrue(launch.waitForExistence(timeout: 8))
        XCTAssertTrue(safari.staticTexts[copy].exists)
        save("Native Safari extension popup")
        launch.tap()
    }

    @MainActor
    func testRegtestPayment() async throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let rpcPort = env["VASE_RPC_PORT"], let rpcNumber = UInt16(rpcPort),
              let indexPort = env["VASE_CHRONIK_PORT"], let indexNumber = UInt16(indexPort),
              let walletPort = env["VASE_WALLET_PORT"], let walletNumber = UInt16(walletPort),
              let credentials = env["VASE_RPC_FIXTURE_COOKIE"],
              let checkpoint = env["VASE_REGTEST_CHECKPOINT"],
              let recipient = env["VASE_DISPOSABLE_RECIPIENT"] else {
            throw XCTSkip("Set the private Safari regtest fixture environment")
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.connectionProxyDictionary = [:]
        let session = URLSession(configuration: configuration, delegate: FixtureSessionDelegate(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        func json(_ request: URLRequest) async throws -> [String: Any] {
            let (bytes, response) = try await session.data(for: request)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        }
        func get(_ port: UInt16, _ path: String) async throws -> [String: Any] {
            try await json(URLRequest(url: try XCTUnwrap(URL(string: "http://127.0.0.1:\(port)\(path)")), timeoutInterval: 8))
        }
        func rpc<T>(_ method: String, _ parameters: [Any] = []) async throws -> T {
            var request = URLRequest(url: try XCTUnwrap(URL(string: "http://127.0.0.1:\(rpcNumber)/")), timeoutInterval: 12)
            request.httpMethod = "POST"
            request.setValue("Basic " + Data(credentials.utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: ["jsonrpc": "1.0", "id": "vase-safari", "method": method, "params": parameters])
            let result = try await json(request)
            return try XCTUnwrap(result["result"] as? T, "No fixture RPC result for \(method)")
        }
        let chain: [String: Any] = try await rpc("getblockchaininfo")
        let network: [String: Any] = try await rpc("getnetworkinfo")
        let first: String = try await rpc("getblockhash", [1])
        XCTAssertEqual(chain["chain"] as? String, "regtest")
        XCTAssertEqual(network["networkactive"] as? Bool, false)
        XCTAssertEqual(first, checkpoint)
        let gateway = try await get(walletNumber, "/node-profile")
        XCTAssertEqual(gateway["expectedCheckpoint"] as? String, checkpoint)

        let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
        safari.activate()
        XCTAssertTrue(safari.staticTexts["Lotus explorer"].waitForExistence(timeout: 15))
        openLauncher(safari, name: "Vase · Regtest wallet review", action: "Open Vase network wallet",
                     copy: "Private regtest · Test funds only")
        XCTAssertTrue(safari.staticTexts["Create your wallet"].waitForExistence(timeout: 15))
        let password = "Disposable Safari wallet check"
        let fields = safari.webViews.secureTextFields
        XCTAssertEqual(fields.count, 2)
        let autofill = safari.buttons["xmark"]
        for index in 0..<2 {
            if autofill.exists { autofill.tap() }
            let field = fields.element(boundBy: index)
            field.tap()
            if autofill.exists {
                autofill.tap()
                field.tap()
            }
            field.typeText(password)
        }
        let keyboardDone = safari.buttons["Done"]
        if keyboardDone.exists { keyboardDone.firstMatch.tap() }
        safari.webViews.buttons["Create wallet"].tap()
        let receive = safari.webViews.buttons["Receive"]
        XCTAssertTrue(receive.waitForExistence(timeout: 20))
        receive.tap()
        safari.webViews.buttons["Show full address"].tap()
        let address = try XCTUnwrap(safari.webViews.textViews["Full receiving address"].value as? String)
        XCTAssertTrue(address.hasPrefix("rxpi1p"))
        safari.webViews.buttons["Back to balance"].tap()
        let funding: [String] = try await rpc("generatetoaddress", [101, address])
        XCTAssertEqual(funding.count, 101)
        safari.webViews.buttons["Refresh balance"].tap()
        let send = safari.webViews.buttons["Send"]
        XCTAssertTrue(send.waitForExistence(timeout: 20))
        let enabled = expectation(for: NSPredicate(format: "enabled == true"), evaluatedWith: send)
        await fulfillment(of: [enabled], timeout: 20)
        send.tap()
        let amount = safari.webViews.textFields["Amount in XPI"]
        XCTAssertTrue(amount.waitForExistence(timeout: 8))
        amount.tap()
        amount.typeText("1.234567")
        let to = safari.webViews.textViews["Recipient address"]
        to.tap()
        to.typeText(recipient)
        if keyboardDone.exists { keyboardDone.firstMatch.tap() }
        safari.webViews.buttons["Review payment"].tap()
        XCTAssertTrue(safari.staticTexts["Total debit"].waitForExistence(timeout: 12))
        safari.webViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Pay '")).firstMatch.tap()
        XCTAssertTrue(safari.staticTexts["Sent · Waiting for confirmation"].waitForExistence(timeout: 20))
        let txid = try XCTUnwrap(safari.webViews.textViews["Transaction ID"].value as? String)
        XCTAssertNotNil(txid.range(of: "^[a-f0-9]{64}$", options: .regularExpression))
        func reverse(_ id: String) -> String {
            let hex = Array(id)
            return stride(from: hex.count - 2, through: 0, by: -2).map { String(hex[$0...($0 + 1)]) }.joined()
        }
        let rpcId = reverse(txid)
        let mempool: [String] = try await rpc("getrawmempool")
        XCTAssertTrue(mempool.contains(rpcId))
        let mined: [String] = try await rpc("generatetoaddress", [1, recipient])
        let blockHash = try XCTUnwrap(mined.first)
        let block: [String: Any] = try await rpc("getblock", [blockHash])
        XCTAssertTrue((block["tx"] as? [String])?.contains(rpcId) == true)

        let indexed = try await get(indexNumber, "/v2/explorer/v1/transactions/by-id/" + txid)
        let details = try XCTUnwrap(indexed["data"] as? [String: Any])
        let location = try XCTUnwrap(details["location"] as? [String: Any])
        XCTAssertEqual(location["block_id"] as? String, reverse(blockHash))
        let output = try await get(indexNumber, "/v2/explorer/v1/outputs/" + txid + "/0")
        let paid = try XCTUnwrap(output["data"] as? [String: Any])
        XCTAssertEqual(paid["value"] as? String, "1234567")
        let validated: [String: Any] = try await rpc("validateaddress", [recipient])
        let script = try XCTUnwrap(validated["scriptPubKey"] as? String)
        XCTAssertEqual(paid["branches"] as? [String], [String(script.dropFirst(20).prefix(64))])
        safari.webViews.buttons["Refresh receipt"].tap()
        XCTAssertTrue(safari.staticTexts["Confirmed"].waitForExistence(timeout: 12))
        save("Vase confirmed test payment")
        safari.links["Open in private explorer"].tap()
        XCTAssertTrue(safari.staticTexts[txid].waitForExistence(timeout: 12))
        save("Matching native Chronik transaction")
        add(XCTAttachment(string: "Checkpoint \(checkpoint)\nTransaction \(txid)\nRPC transaction \(rpcId)\nBlock \(blockHash)"))
    }

    @MainActor
    private func save(_ name: String) {
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.name = name
        screenshot.lifetime = .keepAlways
        add(screenshot)
    }
}
