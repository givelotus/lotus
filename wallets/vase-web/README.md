# Vase Wallet Preview

Vase is a private Vue wallet preview for mobile browsers and unpacked Chromium. It starts with a 25 XPI disposable balance. Receive displays the fixture address as text and a QR code. Send accepts the checked-in recipient and the pinned 1 XPI amount, shows the 0.287 XPI fee and 1.287 XPI total, and records a simulated receipt. Cancel leaves the balance unchanged. The wallet starts a fresh fixture session on every reload. The extension opens its own wallet UI and uses a separate in-memory session for each merchant request.

## Run it locally

From this directory, with Node 22.12 or newer, and the `zip` command:

```sh
npm ci
npm run build
npm run preview
```

The build compiles the exact `@frank/nakamoto` sources from Frank commit `cca381de0e3f9900f7a0afe641783b4e42ecc7b2` with package tree `82824fe402600b3eef54bcc33d4f8bb7fb233b20`. A sibling Frank checkout can supply those Git objects even if its working branch is older. Alternatively, set `VASE_NAKAMOTO_REPO` to an available checkout with the pinned commit. If no checkout supplies it, the build fetches that commit from the private Frank origin using your Git SSH access. The source tree is verified before compilation. The wallet lockfile pins TypeScript and the SDK's Noble Curve and Hash dependencies. Generated SDK files stay in `node_modules` and SDK license notices ship with both artifacts.

Open [Vase](http://127.0.0.1:4180/) on the same computer. After the first online load, the app shell is available offline. Use Chromium's install action to open it as a standalone window. The service worker caches only the app shell and assets, and the merchant remains online-only.

Open Chromium's extensions page, enable Developer mode and load the `artifacts/chromium/` folder unpacked. The same files are in `artifacts/vase-chromium.zip`. Open the [test merchant](http://127.0.0.1:4180/merchant.html), click **Request fixture payment** and review the origin, network, recipient and total in the extension window. Approve or decline. Approving returns a simulated receipt to that page. The extension toolbar button also opens the shared wallet interface.

## Fixture and protocol

The wallet imports [the shared regtest profile](../../sdk/fixtures/vase-v2-regtest/1.json). The wallet calls `encodeLotusV2Address` from `@frank/nakamoto/lotus-v2` to generate receive addresses from the shared vectors. Scanned or pasted recipients go through `decodeLotusV2Address` with the SDK regtest descriptor before the wallet checks whether the address belongs to the fixture. The adapter verifies the descriptor and generated addresses against the profile. The build verifies the vector file against the profile's SHA-256. The amount, fee and total come from the pinned daemon observation. A receipt ID is a local fixture identifier. It does not refer to a transaction ID, confirmation, signed transaction or Chronik response.

| Transport surface | Private preview behavior |
| --- | --- |
| Discovery | An explicit merchant click starts a dedicated `MessageChannel`. No provider global or passive announcement. |
| Origin and frame | The isolated script checks the browser’s event origin, top frame and transient activation. The extension background checks Chromium's sender origin, URL and frame ID. Only `http://127.0.0.1:4180/merchant.html` can obtain a grant. |
| Handshake | Accepts one requested CAIP-2 chain. Returns `handshake-ack` with the single chain, chain ID, fixture profile and supported method. |
| Method | `wallet_fulfillIntent` with an explicit string ID, CAIP-2 chain, `broadcast: false`, and the fixture intent below. |
| Consent | One pending request per tab, one decision on the extension approval surface and a 90-second lifetime. Decline, closing the window, navigating away or expiry ends the request. |
| Scope | The only response capability is a simulated receipt. Session requests, message signing, transaction intents, PSBTs and other chains are unsupported. |

The subset follows the candidate [Browser Connect transport](../../docs/lotus-v2/browser-connect.md), with a fixture-specific intent. The merchant sends:

```js
{
  protocol: 'lotus-connect/1',
  id: 'merchant-request-1',
  method: 'wallet_fulfillIntent',
  caip2: 'bip122:b585aa892e1c53863bcb5810074a187f',
  broadcast: false,
  intent: {
    kind: 'vase-regtest-fixture-payment',
    profile: 'vase-v2-regtest/1',
    chainId: '0000000000000000000000000000000000000000000000000000000000000000',
    recipient: 'rxpi1qqqqsyqcyq5rqwzqfpg9scrgwpugpzysnzs23v9ccrydpk8qarc0s5npts63v',
    amount: '1',
  },
}
```

The CAIP-2 value uses the candidate transport specification. The profile independently records the observed daemon genesis RPC hex `1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe` and the all-zero signing chain ID. The relationship between the candidate CAIP-2 value and that daemon genesis still needs qualification before connecting a node, signing or broadcasting.

## Verification and limits

```sh
npm test
npx playwright install chromium
npm run test:browser
```

The Node signing tests use the shared Dart transaction vectors to compare Nakamoto signing digests, full signed bytes, transaction IDs, transaction hashes, size and fee for two deterministic cases. Production packaging runs these tests first. The signing vectors are loaded by the Node test and excluded from the browser bundles. The browser returns simulated receipts only.

Keep the built preview running during the browser test. Set `VASE_CHROMIUM_PATH` to the executable path if using an existing Chromium for Testing installation. The test checks the real browser's installability metadata and offline reload in a mobile viewport. It also loads the unpacked extension, opens and resolves real approval windows and verifies denied requests.

Separately, the Frank TypeScript wallet passed 13 integration cases against the pinned regtest daemon. The browser preview uses neither that wallet adapter nor a daemon connection.

Home follows the Flutter scanner layout. Camera access starts on request and recognizes the example recipient QR. Leaving the scanner stops the camera. Manual entry also works. The preview has no key entry, signing, network wallet, Chronik integration, telemetry or broadcast path. Physical iOS and Android installation, Firefox and Safari extension behavior, real regtest payments and recovery still need qualification. Use the canonical SDK and Chronik interfaces for those payment and recovery milestones. See [the product plan](../../web/lotus-net/review/v2-product-plan.md).
