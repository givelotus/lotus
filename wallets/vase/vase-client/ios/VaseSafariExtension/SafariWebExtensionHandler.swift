import Foundation
import os.log
import SafariServices
import Security

/// Native messaging handler for the optional iOS Safari Web Extension ("Vase for Safari").
///
/// Security invariants:
/// - Shares only public wallet metadata and approval-handoff state with the host Vase app
///   via the `group.net.lotus.vase` App Group / Keychain access group.
/// - Never reads, decrypts, or returns recovery phrases, raw seeds, or private keys.
/// - Validates all `browser-connect/1` request envelopes and origins fail-closed.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    static let appGroupIdentifier = "group.net.lotus.vase"
    static let protocolVersion = "browser-connect/1"
    static let publicIdentityKeychainService = "net.lotus.vase.browser-connect.public-identity"
    static let publicIdentityKeychainAccount = "active-identity"

    private static let allowedMethods: Set<String> = [
        "wallet_authenticate",
        "wallet_fulfillIntent",
    ]

    private let logger = OSLog(
        subsystem: "net.lotus.vase.safari-extension",
        category: "NativeBridge"
    )

    func beginRequest(with context: NSExtensionContext) {
        let request = context.inputItems.first as? NSExtensionItem
        let message = extractMessage(from: request)
        let reply = handleMessage(message)

        let response = NSExtensionItem()
        if #available(iOS 15.0, macOS 11.0, *) {
            response.userInfo = [SFExtensionMessageKey: reply]
        } else {
            response.userInfo = ["message": reply]
        }
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }

    private func extractMessage(from item: NSExtensionItem?) -> [String: Any] {
        guard let userInfo = item?.userInfo else {
            return [:]
        }
        if #available(iOS 15.0, macOS 11.0, *),
           let payload = userInfo[SFExtensionMessageKey] as? [String: Any] {
            return payload
        }
        if let payload = userInfo["message"] as? [String: Any] {
            return payload
        }
        return [:]
    }

    func handleMessage(_ message: [String: Any]) -> [String: Any] {
        guard let action = message["action"] as? String else {
            return errorResponse(code: "INVALID_REQUEST", message: "Missing bridge action.")
        }

        switch action {
        case "getBridgeStatus":
            let hasIdentity = loadPublicIdentity() != nil
            return [
                "ok": true,
                "protocol": Self.protocolVersion,
                "appGroup": Self.appGroupIdentifier,
                "walletLinked": hasIdentity,
            ]

        case "getPublicIdentity":
            guard let identity = loadPublicIdentity() else {
                return errorResponse(
                    code: "WALLET_LOCKED",
                    message: "Open Vase to initialize or unlock your Lotus wallet."
                )
            }
            return [
                "ok": true,
                "protocol": Self.protocolVersion,
                "identity": identity,
            ]

        case "requestBrowserConnectApproval":
            return buildApprovalHandoff(for: message)

        default:
            os_log("Rejected unknown Safari bridge action", log: logger, type: .info)
            return errorResponse(code: "UNSUPPORTED_METHOD", message: "Unsupported bridge action.")
        }
    }

    /// Reads public-only wallet identity metadata (e.g., active address, public key hex,
    /// network profile) stored by the host Vase app in the shared App Group Keychain.
    /// Private key material is intentionally stored under a separate non-shared service
    /// and is never accessed from the Safari Web Extension process.
    private func loadPublicIdentity() -> [String: Any]? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.publicIdentityKeychainService,
            kSecAttrAccount as String: Self.publicIdentityKeychainAccount,
            kSecAttrAccessGroup as String: Self.appGroupIdentifier,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess,
              let data = result as? Data,
              let decoded = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any] else {
            return nil
        }

        // Strict allowlist of public-only fields; never forward any unexpected keys.
        var sanitized: [String: Any] = [:]
        if let address = decoded["address"] as? String, !address.isEmpty {
            sanitized["address"] = address
        }
        if let publicKeyHex = decoded["publicKeyHex"] as? String, !publicKeyHex.isEmpty {
            sanitized["publicKeyHex"] = publicKeyHex
        }
        if let network = decoded["network"] as? String, !network.isEmpty {
            sanitized["network"] = network
        }
        return sanitized.isEmpty ? nil : sanitized
    }

    /// Validates a `browser-connect/1` request from the extension and returns a Universal Link
    /// handoff target so the user explicitly reviews and signs inside the host Vase app.
    private func buildApprovalHandoff(for message: [String: Any]) -> [String: Any] {
        guard let protocolId = message["protocol"] as? String,
              protocolId == Self.protocolVersion else {
            return errorResponse(code: "INVALID_REQUEST", message: "Expected browser-connect/1 protocol.")
        }
        guard let method = message["method"] as? String,
              Self.allowedMethods.contains(method) else {
            return errorResponse(code: "UNSUPPORTED_METHOD", message: "Unsupported browser-connect/1 method.")
        }
        guard let origin = message["origin"] as? String,
              isAllowedOrigin(origin) else {
            return errorResponse(code: "INVALID_ORIGIN", message: "Origin must be HTTPS or loopback.")
        }
        guard let requestId = message["id"] as? String,
              isValidIdentifier(requestId) else {
            return errorResponse(code: "INVALID_REQUEST", message: "Invalid request identifier.")
        }

        let route = method == "wallet_authenticate" ? "auth" : "send"
        var components = URLComponents()
        components.scheme = "https"
        components.host = "wallet.lotus.net"
        components.path = "/\(route)"
        components.queryItems = [
            URLQueryItem(name: "protocol", value: Self.protocolVersion),
            URLQueryItem(name: "origin", value: origin),
            URLQueryItem(name: "state", value: requestId),
        ]

        guard let handoffUrl = components.url?.absoluteString else {
            return errorResponse(code: "INVALID_REQUEST", message: "Could not encode approval handoff URL.")
        }

        return [
            "ok": true,
            "protocol": Self.protocolVersion,
            "requiresHostApproval": true,
            "handoffUrl": handoffUrl,
        ]
    }

    private func isAllowedOrigin(_ origin: String) -> Bool {
        guard let url = URL(string: origin),
              let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased(),
              url.path.isEmpty || url.path == "/" else {
            return false
        }
        if scheme == "https" {
            return true
        }
        if scheme == "http" && (host == "localhost" || host == "127.0.0.1") {
            return true
        }
        return false
    }

    private func isValidIdentifier(_ value: String) -> Bool {
        guard !value.isEmpty, value.count <= 80 else {
            return false
        }
        return value.unicodeScalars.allSatisfy { scalar in
            CharacterSet.alphanumerics.contains(scalar) || scalar == "_" || scalar == "-"
        }
    }

    private func errorResponse(code: String, message: String) -> [String: Any] {
        return [
            "ok": false,
            "protocol": Self.protocolVersion,
            "error": [
                "code": code,
                "message": message,
            ],
        ]
    }
}
