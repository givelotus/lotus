# Vase for web and mobile browsers

A person receiving their first payment should see a balance, Receive and Send. Use Flutter Vase at 5505d10bea0a448fae3e5d7bea1fa28ee8661d3f as the flow reference. Design for narrow touch screens, keyboard use and standalone installation. Put advanced connection details behind the payment review. Never collect keys or analytics on the marketing site.

## Private first increment

Build one Vue application under wallets/vase-web with an installable manifest, offline shell and a separately packaged browser-extension surface. Both use one set of wallet components and one profile adapter. Use the pinned regtest-v1.json, a reproducible disposable payment and explicit preview status. Show the network, recipient, amount, fee, total and receipt. Support pasting and copying an address, returning home, cancelling without mutation and handling invalid amounts. Keep secrets out of URLs, logs and the service worker. If using fixture funds, label them on every payment screen and never accept real recovery words. The fixture must never broadcast.

The extension starts with a user gesture, a dedicated MessagePort, an explicit origin and a constrained profile. Implement and document a small tested subset of browser-connect/1. Deny unsupported methods, untrusted origins and networks. Show what a site requests before granting access. Target unpacked Chromium first and qualify Firefox separately. Test the extension in a real browser. Mobile browsers get the PWA.

## From preview to self-custody

Reuse the canonical Lotus SDK and Chronik interface for addresses, keys, payment preparation, signing and receipts. Never add a parallel consensus implementation just to finish a screen. Before enabling real keys, qualify encrypted local storage, lock/unlock, backup confirmation and recovery on a second device. Compare address, signed bytes, fee and transaction ID to the shared wallet fixtures, broadcast only to an isolated regtest and compare the receipt with the pinned daemon. The extension and PWA have distinct storage. Add camera scanning with a paste fallback and test installation on physical iOS and Android devices. Before publishing, qualify update and recovery behavior, dependent SDK versions, permissions, release hashes and store packages. Release gates and the full device and consent test matrix live in v2-product-plan.md.

The private live wallet now uses the Vase scanner, QR and paste input, a user-supplied regtest amount, a fee quote, an approval step, transaction history, and explorer links. Funds and receipts come from the same isolated node at the 4181 wallet and 4182 explorer. Live browser transactions were mined and matched against Chronik and RPC. The installable live app caches only static assets. A locked wallet opens again with its password, and encrypted backup restoration was tested in independent Chromium, Firefox and WebKit profiles with funded accounts. To repeat for each engine, run tests/vault-browser.mjs from wallets/vase-web with VASE_TEST_BROWSER set and the documented isolated node credentials. Physical-device installation, production key management review, full Wallet Connect signing compatibility and public network deployment are still open.


## What to validate with wallet users

The first session should answer three questions. How much can I spend? Did the right person get paid? Can I find that payment again? The Flutter send screen puts the amount and recipient in one flow, with paste and scan available during entry and confirmation as a separate step. Keep that flow familiar on the web. Put the camera behind a deliberate action on mobile. Keep address paste available on every device and keep the receiving QR visible on desktop, where a phone can scan it.

- A CHI analysis of mobile wallet reviews identified recurring confusion about transaction fees and status. Show what the recipient gets, the fee, the total and what the wallet knows about confirmation. [CHI wallet review study](https://doi.org/10.1145/3411764.3445407)
- A CHI interview study found participants used mobile wallets for basic payments between trusted contacts. Recruit people to try sending and receiving as a pair and ask what would make them do it a second time. [CHI wallet choice study](https://doi.org/10.1145/3613904.3642534)
- A SOUPS study tested a wallet redesign with novice users including blind and low-vision participants. Use named actions, text alongside the QR, visible focus and text confirmation states. Test with assistive technology users. [USENIX accessibility study](https://www.usenix.org/conference/soups2023/presentation/zhou)

Give first-time users the practice wallet with no introduction. Ask them to find a receiving address, send an example payment, explain the difference between the amount and total, then find the payment again. Run on a phone and a laptop. For the network-backed flow, ask them what pending means, how they tell a payment arrived, and to restore a disposable wallet on a second device. Record first clicks, where they need help, and their exact explanation of the status. These are proposed Vase sessions based on published studies. Vase-specific participant results are pending.

Keep the history API local and read-only inside the wallet. Both practice and node-backed screens should use the same presentation model for direction, amount and status. Use exact integers internally and decimal strings for any JSON boundary. For the network-backed adapter, source records from the wallet's existing Nakamoto and Chronik connection. Show unavailable fees or finality as unknown. A website's wallet connection must never grant access to the user's balance or history without a separately designed and approved capability. Verify extension popup, locked wallet, empty history and camera-denied paths before release.

## Wallet surfaces and settings

| Surface | First screen and amount entry |
| --- | --- |
| Mobile PWA | Balance, Send, Receive and Activity within thumb reach. Offer a scanner from Send when camera access is available. Use the Dart Vase calculator as the reference for entering an amount and keep review separate. |
| Desktop browser | Balance and recent activity visible together where space permits. Make Send, address paste and keyboard entry straightforward. Receiving still shows the address and QR. |
| Extension popup | A compact balance and primary actions. Open an extension page for longer workflows such as backup or full history when the popup is too small. Keep the requesting origin and approval visible during an extension request. |

Settings should give people a predictable place to find wallet and backup controls. Review Rapture's existing Codex32 package and verify its encoding and seed derivation against the Lotus wallet before claiming cross-wallet restoration. Test export, checksum rejection, mismatched shares and recovery to the same addresses and balance on a second disposable wallet. Keep practice-mode backup interactions free of real recovery material. Store and process actual shares locally in the wallet.


## Visual checks in browser review

Check what each reader can see before asking them to verify a screenshot. A mobile payer needs a scannable QR and an easy-to-reach Copy button. A desktop payer needs the address prefix and checksum together to compare with the sender. A narrow extension popup and a reader who enlarges text need those same details without scrolling sideways. A keyboard or assistive technology user needs named buttons, the complete address on request, and feedback after copying.

The Chromium suite checks that constrained receiving and approval screens keep both address ends visible and shorten the middle. It exercises a mobile viewport, a 320-pixel popup, enlarged text, full-address disclosure, and exact clipboard content. Run it when changing wallet layout. For visual review of other screens, check primary actions, scroll, focus, and whether long amounts, addresses, and status text fit at the same widths.

### Shared handles with Rapture

Use the Rapture/CashWeb identity directory in both apps. A reader can
recognize a fully qualified handle such as `alice@example.test` in
either app. The shared implementation should verify the signed
directory statement, bind the result to the chosen network and relay,
and retain an existing contact's identity across a reassigned handle
unless the rotation is verified. Ordinary Rapture messaging already
uses signed-directory admission after relay discovery. The generic
lookup in the CashWeb package can return an identity with optional
signature verification. A wallet payment path needs mandatory
verification.

An identity lookup answers who the recipient is. A payment still needs
a Lotus receiving address for the exact target chain. A first shared
flow can use a signed payment request from the resolved Rapture
identity, with an explicit amount and destination review in Vase.
This gives the recipient control over when to share an address and
leaves room to use a fresh one. Test missing, expired, changed and
wrong-network requests, verified and unverified key rotation, and
the complete paste-an-address fallback before offering handle-based
payments.

Read the Rapture source at `c696f874c3ca8223c1f1465e01d0c2180383f723` in
`~/repos/frank`. The relevant entry points are
`docs/dns-dual-protocol-routing.md`,
`packages/cashweb/directory/domain-discovery.ts` and
`app/src/stores/contacts.ts`. This is an interface direction. The
current wallet still uses explicit receiving addresses.

The Rapture name can guide the product toward attention freely given.
The public headline “Send a message. Send something with it.” gives
first-time readers the concrete use.
