# Vase for web and mobile browsers

A person receiving their first payment should see a balance, Receive and Send. Use Flutter Vase at 5505d10bea0a448fae3e5d7bea1fa28ee8661d3f as the flow reference. Design for narrow touch screens, keyboard use and standalone installation. Put advanced connection details behind the payment review. Never collect keys or analytics on the marketing site.

## Private first increment

Build one Vue application under wallets/vase-web with an installable manifest, offline shell and a separately packaged browser-extension surface. Both use one set of wallet components and one profile adapter. Use the pinned regtest-v1.json, a reproducible disposable payment and explicit preview status. Show the network, recipient, amount, fee, total and receipt. Support pasting and copying an address, returning home, cancelling without mutation and handling invalid amounts. Keep secrets out of URLs, logs and the service worker. If using fixture funds, label them on every payment screen and never accept real recovery words. The fixture must never broadcast.

The extension starts with a user gesture, a dedicated MessagePort, an explicit origin and a constrained profile. Implement and document a small tested subset of lotus-connect/1. Deny unsupported methods, untrusted origins and networks. Show what a site requests before granting access. Target unpacked Chromium first and qualify Firefox separately. Test the extension in a real browser. Mobile browsers get the PWA.

## From preview to self-custody

Reuse the canonical Lotus SDK and Chronik interface for addresses, keys, payment preparation, signing and receipts. Never add a parallel consensus implementation just to finish a screen. Before enabling real keys, qualify encrypted local storage, lock/unlock, backup confirmation and recovery on a second device. Compare address, signed bytes, fee and transaction ID to the shared wallet fixtures, broadcast only to an isolated regtest and compare the receipt with the pinned daemon. The extension and PWA have distinct storage. Add camera scanning with a paste fallback and test installation on physical iOS and Android devices. Before publishing, qualify update and recovery behavior, dependent SDK versions, permissions, release hashes and store packages. Release gates and the full device and consent test matrix live in v2-product-plan.md.
