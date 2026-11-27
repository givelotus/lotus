# Vase Wallet Preview

Vase is a private Vue wallet preview for mobile browsers and unpacked Chromium. It starts with a 25 XPI disposable balance. Receive displays the fixture address as text and a QR code. Send accepts the checked-in recipient and the pinned 1 XPI amount, shows the 0.287 XPI fee and 1.287 XPI total, and records a simulated receipt. Cancel leaves the balance unchanged. The wallet starts a fresh fixture session on every reload. The extension opens its own wallet UI and uses a separate in-memory session for each merchant request.

## Run it locally

From this directory, with Node 22.12 or newer, and the `zip` command:

```sh
npm ci
npm run build
npm run preview
```

The build compiles the exact `@frank/nakamoto` sources from Frank commit `cca381de0e3f9900f7a0afe641783b4e42ecc7b2` with package tree `82824fe402600b3eef54bcc33d4f8bb7fb233b20`. A sibling Frank checkout can supply those Git objects even if its working branch is older. Alternatively, set `VASE_NAKAMOTO_REPO` to an available checkout with the pinned commit. If no checkout supplies it, the build fetches that commit from Frank over HTTPS. The source tree is verified before compilation. The wallet lockfile pins TypeScript and the SDK's Noble Curve and Hash dependencies. Generated SDK files stay in `node_modules` and SDK license notices ship with both artifacts.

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

The CAIP-2 value above identifies the fixture transport case only. The live connection check requires a matching genesis and signing chain ID before a merchant can request a payment.

### Live extension identity check

With the live lab running, open the [Browser Connect check](http://127.0.0.1:4181/connect.html) and select **Check wallet connection**. The unpacked extension checks the exact loopback URL and top frame, requires the user gesture, and passes the one-time handshake over a transferred `MessagePort`. The isolated content script reads the gateway's revalidated node profile and Chronik chain ID. The background independently checks Chrome's sender metadata before responding.

The pinned lab currently returns local diagnostic `CHAIN_IDENTITY_MISMATCH`. The [Browser Connect candidate](../../docs/lotus-v2/browser-connect.md) lists `bip122:b585aa892e1c53863bcb5810074a187f` with an all-zero signing chain ID for its combined regtest/devnet row. The [development profile](../../docs/lotus-v2/development-profile.md) associates the full genesis `b585aa892e1c53863bcb5810074a187fc8dc3b0c12e81e015b4b73a7f88c8e15` with a nonzero signing chain ID. The pinned lab reports an all-zero signing chain ID and a different genesis, `1974af31d01f0a6fdc73ce1d3cd26074a3581bf5fdb137bcff96739339917afe` in RPC display order. Reversing the RPC bytes still yields a different genesis. The failure event and diagnostic code are local preview behavior. The candidate specifies the successful handshake response.

This live handshake grants no chain or methods. Native `wallet_fulfillIntent`, wallet access, signing and broadcast remain disabled for merchant connections until both identity fields agree with the approved profile. The direct live wallet can still send to the pinned node, and the separate fixture merchant still supports simulated approvals. Run `node tests/connect-browser.mjs` with the live lab running and the unpacked extension built to verify the gate in Chromium.

## Live regtest lab

The separate [Vase live lab](http://127.0.0.1:4181/live.html) runs the pinned Frank `LotusV2Wallet`, its Chronik adapter and Nakamoto signing in the browser. It uses a fresh disposable browser-generated seed and a confirmed-coin wallet. The live fee is 1 atom per byte under the Frank regtest policy. The ordinary fixture uses the Dart wallet's separate 1,000-atoms-per-byte policy.

Use a disposable Lotus V2 node with peer networking disabled, RPC bound to loopback port 42457 and Chronik to loopback port 42458. Mine one block locally if the node is at genesis, and obtain the hash of block 1 with `lotus-cli` against that isolated datadir. Run the following from this directory with the node's own RPC cookie file and that expected block hash.

```sh
npm ci
npm run build:live
export VASE_REGTEST_COOKIE=/path/to/disposable/regtest/.cookie
export VASE_REGTEST_CHECKPOINT="paste-the-expected-block-1-hash"
npm run preview:live
```

Open the live lab, create or unlock the wallet, choose Receive, copy the disposable funding address, and run this command in a second terminal with the same environment variables.

```sh
npm run fund:live -- "paste-the-rxpi-funding-address"
```

The command verifies both loopback services and mines 101 disposable blocks to the address so the first coinbase can be spent. It is a terminal command with no corresponding HTTP route. Refresh the balance, scan or paste a regtest recipient, enter an amount and review the full debit before approving. The lab displays the exact fee and wire-order transaction ID. Mine one more block on the same node and refresh the receipt to see it marked **Mined**. The live lab makes no claim of finality.

The local server verifies the expected regtest genesis, the block-1 checkpoint, the all-zero signing chain ID and that peer networking is disabled. It forwards only the Chronik paths needed by the wallet, to a fixed loopback target. The RPC cookie stays on the host. The browser encrypts the disposable seed with a wallet password using browser-passworder (PBKDF2 and AES-GCM). Earlier lab wallets prompt for a password and retain their original address. The wallet locks on reload, manual lock and idle timeout. Only one tab can unlock it at a time. Use it only with isolated regtest funds. The live lab has its own installable manifest. Its service worker caches the app shell and static assets. Node identity, wallet balances and Chronik responses require a connection to the isolated node.

Choose **Download encrypted backup** while unlocked. On a new browser profile connected to the same regtest chain, select **Use a backup**, choose the file and enter its password. The file recovers the key and confirmed funds from Chronik. Keep the original device and its local transaction journal until pending payments have settled. The backup does not contain the journal, recent activity labels or the password. Losing the password and the unlocked wallet makes the encrypted backup unusable. Usage is limited to disposable regtest funds.

Run `node tests/vault-browser.mjs` with the same node credentials to check migration, locking, rejected passwords, backup and restoration in an independent profile. This test funds and recovers a wallet and checks its spendable balance and next receive address.

The first verified browser payment sent 1 XPI in 287 signed bytes with a 287-atom fee and was mined at height 103. Its wire-order transaction ID is `1dbb9f9d3616b4eb25a0721fc969618289f6898974e432888ba9dfd9d1e151fc`. The RPC display order is `fc51e1d1d9dfa98b8832e4748989f689826169c91f72a025ebb416369d9fbb1d`. This is a reference receipt from the disposable review chain.

Run `npm run test:live` while the lab and node are running, with the same environment variables. It funds a disposable Chromium profile, verifies Cancel, sends a real Nakamoto-signed transaction, compares the wire to RPC and checks pending and mined Chronik states and receipt recovery on reload. The test mines into the disposable node.

## Verification and limits

```sh
npm test
npx playwright install chromium
npm run test:browser
```

The Node signing tests use the shared Dart transaction vectors to compare Nakamoto signing digests, full signed bytes, transaction IDs, transaction hashes, size and fee for two deterministic cases. Production packaging runs these tests first. The signing vectors are loaded by the Node test and excluded from the browser bundles. The fixture browser preview returns simulated receipts.

Keep the built preview running during the browser test. Set `VASE_CHROMIUM_PATH` to the executable path if using an existing Chromium for Testing installation. The test checks the real browser's installability metadata and offline reload in a mobile viewport. It also loads the unpacked extension, opens and resolves real approval windows and verifies denied requests.

Separately, the Frank TypeScript wallet passed 13 integration cases against the pinned regtest daemon. The fixture preview runs independently of the live adapter and daemon.

Home follows the Flutter scanner layout. Camera access starts on request and recognizes the example recipient QR. Leaving the scanner stops the camera. Manual entry also works. The fixture preview has no key entry, signing, network wallet, Chronik integration, telemetry or broadcast path. Physical iOS and Android installation, Firefox and Safari extension behavior, and production wallet recovery still need qualification. Use the canonical SDK and Chronik interfaces for those payment and recovery milestones. See [the product plan](../../web/lotus-net/review/v2-product-plan.md).
