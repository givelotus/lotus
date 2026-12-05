# Vase Wallet Preview

Vase is a private Vue wallet preview for mobile browsers and unpacked Chromium. It starts with a 25 XPI disposable balance. Receive displays the fixture address as text and a QR code. Send accepts the checked-in recipient and the pinned 1 XPI amount, shows the 0.287 XPI fee and 1.287 XPI total, and records a simulated receipt. Cancel leaves the balance unchanged. The wallet starts a fresh fixture session on every reload. The extension opens its own wallet UI and uses a separate in-memory session for each merchant request.

## Run it locally

From this directory, with Node 22.12 or newer, and the `zip` command:

```sh
npm ci
npm run build
npm run preview
```

The build compiles the exact `@frank/nakamoto` sources from Frank commit `d71fced75822a449a33c6c26b41b27082d6f37ef` with package tree `aadc9fecdfb9413c1b9951201a53bd072b322e18`. A sibling Frank checkout can supply those Git objects even if its working branch is older. Alternatively, set `VASE_NAKAMOTO_REPO` to an available checkout with the pinned commit. For another review machine, fetch the private `nakamoto-profile.bundle` into a Frank checkout containing parent `cca381de0e3f9900f7a0afe641783b4e42ecc7b2` using `git fetch /path/to/nakamoto-profile.bundle refs/heads/review/lotus-v2-generated-profile`. The source tree is verified before compilation. The wallet lockfile pins TypeScript and the SDK's Noble Curve and Hash dependencies. Generated SDK files stay in `node_modules` and SDK license notices ship with both artifacts.

Open [Vase](http://127.0.0.1:4180/) on the same computer. After the first online load, the app shell is available offline. Use Chromium's install action to open it as a standalone window. The service worker caches only the app shell and assets, and the merchant remains online-only.

Open Chromium's extensions page, enable Developer mode and load the `artifacts/chromium/` folder unpacked. The same files are in `artifacts/vase-chromium.zip`. Open the [test merchant](http://127.0.0.1:4180/merchant.html), choose **Connect Vase**, collect **5 practice XPI**, then choose **Request fixture payment** and review the origin, network, recipient and total in the extension window. Approve or decline. Approving returns a simulated receipt and debits the test merchant’s page-local balance. Reloading the merchant resets that balance. The extension toolbar button also opens the shared wallet interface.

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
  caip2: 'bip122:1974af31d01f0a6fdc73ce1d3cd26074',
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

Both the fixture transport and the live check use the canonical regtest identity below. The fixture transport accepts only the simulated intent shown above.

### Live extension identity check

With the live lab running, open the [Browser Connect check](http://127.0.0.1:4181/connect.html) and select **Check wallet connection**. The unpacked extension verifies the exact loopback URL, top frame and click, then checks the handshake through the extension background. It reads the generated [versioned network profile](../../docs/lotus-v2/network-profiles/v1.json). Its identity is `bip122:1974af31d01f0a6fdc73ce1d3cd26074` with the all-zero signing ChainID.

The content script reads the revalidated loopback gateway profile. RPC configuration and display-order genesis must match, with peer networking disabled. Both Chronik block lookups must match RPC heights 0 and 1. The operator supplies the expected block-1 checkpoint. The V2 and explorer status endpoints must both be ready on the same stable RPC tip and declare the pinned signing domain and index profile. Explorer genesis is verified in wire order. A stale index, wrong byte order or different checkpoint prevents any approval.

When identity matches, the extension returns local diagnostic `NATIVE_INTENT_UNAVAILABLE`. There is no live merchant chain grant, wallet access, signing or broadcast. The direct wallet and the fixture simulator remain separate. Run `node tests/connect-browser.mjs` with the updated live lab and unpacked extension to verify the path. The `--fixture-gateway` mode uses the same built extension and page with synthetic responses inside the test browser. It qualifies extension behavior only.

### Hosted Vase launcher candidates

From this directory, run `node scripts/package-live-launcher.mjs --hosted-launcher`
with `--chromium` (Chrome and Brave), `--firefox`, or `--safari`. Each run
generates an unpacked extension and a reproducible
`artifacts/vase-<browser>-hosted-launcher.zip`. Each popup opens
`https://wallet.lotus.net/live.html` in a new tab and requires no extension
permissions. Wallet setup and payments take place in Vase Web when the hosted
wallet is ready. The launcher has no Browser Connect signing.

These archives are candidates for review. Chrome and Brave can load the
unpacked directory, Firefox can temporarily load the ZIP, and the Safari
resources can be packaged into an Xcode project. To test the Firefox
toolbar and its destination, run
`node tests/testnet-firefox-launcher.mjs --hosted-launcher` with geckodriver
as described below.

The peer-testnet status gateway uses the native Chronik explorer API.
It reads block zero and block one in a single indexed snapshot and compares
both with the pinned daemon identity and current RPC tip. The private
regtest wallet reads its balance and history through the native API.
Pending transaction lookup and broadcast still use the qualified
compatibility routes.

With `VITE_VASE_HOSTED_TESTNET=1`, set `VITE_VASE_TESTNET_REVIEW_PROFILE`
to the active, owner-approved and release-eligible testnet entry in
`docs/lotus-v2/network-profiles/v1.json`. Both the build and the gateway
reject the provisional review registry in hosted mode. Supply the matching
block-one RPC hash for the instance through the existing checkpoint settings.
This hosted build serves network status. It has no wallet setup, signing, or
broadcast capability.

### Firefox private testnet status launcher

With the pinned private testnet gateway running, set
`VITE_VASE_TESTNET_REVIEW_PROFILE` to its provisional registry ID,
`VITE_VASE_TESTNET_REVIEW_CHECKPOINT` to its pinned block-1 hash, and
`VITE_VASE_LIVE_PORT` to its loopback port. From this directory run
`node scripts/package-live-launcher.mjs --firefox` to produce
`artifacts/vase-firefox-testnet-status.zip`. Use **Load Temporary Add-on**
in `about:debugging#/runtime/this-firefox` to open the ZIP. The popup
opens a status-only address bound to that registry profile and checkpoint.
The gateway rejects a different profile or checkpoint. Vase checks the
network and links to the indexed block. [Firefox temporary installation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Your_first_WebExtension#installing)

To qualify the ZIP on desktop Firefox, run geckodriver on loopback with
`--allow-system-access`. The test creates its own headless Firefox session,
pins the temporary add-on in that session's toolbar, and clicks its real
toolbar button. It follows the link from the remote extension popup into
the pinned testnet and explorer. The popup check uses Firefox's version-specific
Marionette actor because the toolbar popup is outside the page tab. The
review used Firefox 159.0 and geckodriver 0.37.1.
Set `VASE_GECKODRIVER_ORIGIN` if its port differs from 4444. Set
`VITE_VASE_TESTNET_REVIEW_CHECKPOINT` to the gateway's pinned block-1 hash,
then run `node tests/testnet-firefox-launcher.mjs`. The test defaults to
the Vase and explorer preview origins at 5091 and 5092. Override them with
`VASE_TESTNET_STATUS_ORIGIN` and `VASE_TESTNET_EXPLORER_ORIGIN` for a
different isolated fixture. [Geckodriver browser UI testing](https://firefox-source-docs.mozilla.org/testing/geckodriver/Flags.html#allow-system-access)

### Safari private testnet status launcher

Set the same provisional profile, pinned block-1 hash and loopback port as
above. Run `node scripts/package-live-launcher.mjs --safari` to generate
`artifacts/vase-safari-testnet-status.zip` and its unpacked resources.
The three-file ZIP requests no permissions and opens the dedicated status
page. Safari on macOS can load the ZIP as a temporary extension from
Developer settings. [Apple's temporary extension instructions](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)

Use the full Xcode toolchain to create a native wrapper for local testing.
Run the following from this directory with a new, private project location.

```sh
xcrun safari-web-extension-packager \
  --project-location /path/to/private-review \
  --app-name 'Vase Testnet Status' --bundle-identifier net.lotus.vase.testnetstatus \
  --swift --copy-resources --no-open --no-prompt artifacts/safari-testnet-status
```

The generated project includes macOS and iOS targets. After the macOS
build, point `VASE_SAFARI_EXTENSION_RESOURCES` at the extension bundle's
`Contents/Resources` and run `node tests/testnet-safari-launcher.mjs` to
follow the embedded popup into the real testnet status and explorer in
WebKit.
[Apple's Xcode packaging instructions](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)

For the pinned iOS simulator check, add [SafariLauncherTests.swift](tests/safari-native/SafariLauncherTests.swift)
to an iOS UI Testing Bundle targeting the generated **Vase Testnet Status
(iOS)** app. Install and launch that wrapper on a clean iPhone simulator.
Open `http://127.0.0.1:4178/get-started/` in Safari with the marketing preview
running. Run the test on that exact simulator with parallel testing off so it
uses the Safari state you prepared. The test enables Vase through Safari's
Manage Extensions screen, opens its native popup, follows its link, checks
the pinned testnet profile and checkpoint, and opens the indexed block.
Its expected values are for the private fixture on ports 6891 and 5092.
[Exact fixture and clean-install evidence](../../web/lotus-net/review/vase-testnet-status-20261128.md#ios-safari-native-extension)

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

## x402 and prepaid tokens (preview)

The unpacked extension pays [x402](https://github.com/x402-foundation/x402) offers in the `exact` scheme on Lotus (x402-lotus's earlier name for it, `lotus-xpi`, is accepted as an alias) on the loopback regtest lab. It buys prepaid tokens from POP v2 offers. POP v2 is the x402 extension specified in x402-lotus `docs/pop2/SPEC.md` and implemented on its `pop2-impl` branch, whose implementation decisions are in `docs/pop2/IMPL-DECISIONS.md`. The extension refuses every network except `lotus:regtest` and every origin except `http://127.0.0.1:<port>`. The protocol code is in `extension/pop/wire.js`, and its unit tests check it against the reference implementation's test vectors (`tests/fixtures/pop2-vectors`) and against bytes captured from demo-api (`tests/fixtures/pop2-demo-api`).

- **Observe.** The background reads each `402` with `PAYMENT-REQUIRED` from a tab's top-level navigation or from a fetch the page itself started (main frame, initiator equal to the top-level site). The extension cannot hold or replay the page's request.
- **Prepaid tokens (POP v2 offer).** The extension buys only when the offer's `audience` equals the origin that returned the `402`. It sends `POST purchaseUrl`, checks the purchase terms (PopPurchase) against the offer and selects the `exact` entry whose quote is kind `pop_purchase`, flow `upfront`, for the product's unit count and lifetime. Before paying, it checks the quote: amount, network, payee branch root, commitment, `METHOD path`, lifetime and a 60-second broadcast margin. It then stores `claimSecret`, `claimHash` and the challenge in `chrome.storage.local`, pays, stores the outpoint and presents the payment with `claimHash`. Every re-presentation carries `claimSecret`; `payment_already_used` on the first presentation is re-presented with it at once. `purchase_pending` retries the same payload through `chrome.alarms` at least 30 s apart, backing off to 1 h and never sooner than `Retry-After`. `tx_not_found`, `insufficient_confirmations` (cannot verify yet, nothing recorded) and `503` follow `Retry-After`, else 5 s doubling to 5 min. The retries continue after a service-worker restart, a second purchase for the same site and audience waits for them, and a grant that arrives on a retry reloads the tab that asked. The grant (`PopGrant`) is read from the JSON body, else from `PAYMENT-RESPONSE.extensions.pop`, and its `pop.` token's claims (`aud`, `scope`, `budget`, `exp`) must agree with it.
- **Tokens.** Each token is bound to the top-level site shown in the approval and stored once per site and audience. A lowest-priority session rule removes `PAYMENT-POP` from every request. Higher-priority rules set it for subresource requests to the audience, using an anchored `regexFilter`, `initiatorDomains` and `tabIds`. The `tabIds` list names only the tabs whose committed top-level document has exactly the token's site origin (scheme, host and port), so tab-less requests never match. The extension keeps that list current from `webNavigation` (a navigation or main-frame redirect to another origin unbinds the tab at once; the commit binds it), `tabs.onUpdated` and `tabs.onRemoved`, and rebuilds it from `chrome.tabs.query` when the service worker starts. `topDomains` is not used. A main-frame `402` is handled with a one-shot `main_frame` rule for that tab, which the extension removes when its own reload commits or fails. The extension reloads a tab at most once per navigation. It never buys again while a live token with budget exists, and it follows `PAYMENT-POP-REMAINING`.
- **Per-request x402 (no POP offer).** The extension offers this only for a top-level `GET` navigation and always asks first. After paying, it reloads that exact URL once with `PAYMENT-SIGNATURE`. Grants never apply to these payments. A page fetch without a POP offer cannot be paid, and the toolbar button shows `402`.
- **Approval.** Approval happens only in an extension window, never in the page. Its controls are inert for at least 500 ms after the window opens or regains focus, and the background also refuses faster decisions. The window shows the requesting site, the audience, the price, the network and the units. A purchase approval can create a grant for that site and audience. A grant sets a per-purchase maximum, a total maximum of at most 100 XPI and an expiry within 7 days, following `maxSpendAtoms` and `expiresAtUnix` in [Browser Connect](../../docs/lotus-v2/browser-connect.md#scoped-session-keys-and-bounded-micro-budgets). Silent purchases happen only within a grant, and each is debited before payment. The approved purchase counts towards the new grant.
- **Settings.** The extension's options page (`pop-settings.html`) creates, unlocks, locks and resets the vault, shows its receive address and confirmed balance, and shows the backup phrase again after the password. It also lists grants, tokens without their values, and recent purchases, and can revoke a grant or forget a token.

### Paying: the extension vault

A Lotus x402 payment needs an output to the payee and a zero-value `IS_BURN` output that carries the quote commitment (x402-lotus C-17). The extension pays from **its own vault**. That vault is separate from the live wallet, which it does not connect to.

- **Vault.** The options page creates a 32-byte seed in the extension. The seed is sealed under a password of at least 12 characters in `chrome.storage.local`. The envelope is the live wallet's own: `src/vault-envelope.js`, which uses browser-passworder with Web Crypto PBKDF2 (900,000 iterations) and AES-GCM. The vault is bound to the network's block-one checkpoint. Unlocking puts the seed in `chrome.storage.session`, which is in memory and open only to trusted extension contexts. The vault locks after 15 minutes, when **Lock now** is pressed, on browser restart, or on reset. The approval window enables **Approve** only while the vault is unlocked.
- **Backup phrase.** The backup phrase is Vase's BIP-93 recovery code (`ms10vases…`: seed and checkpoint). It is the same format as the live wallet's export, so it restores the same keys there. It is shown once, at creation, until the user types back its last eight characters. Showing it again requires the password. **Reset wallet** requires typing `RESET`.
- **Keys and coins.** The vault uses one receive key, `m/44'/10605'/0'/0/0`, and one change key, `m/44'/10605'/0'/1/0`. These are the first receive and change keys of a Frank or Vase Lotus wallet with the same seed. Reusing them is acceptable on the loopback regtest lab. Coins come from the confirmed-only Chronik `/v2` routes, so change can be spent once it is mined.
- **Chronik.** The vault reads one loopback Chronik, `http://127.0.0.1:<port>` (default `42458`, the lab's `VASE_CHRONIK_PORT`). The existing `connect-src http://127.0.0.1:*` already covers it. Chronik's `/v2/status` chain and index profile must match the pinned regtest profile, and its genesis must be the pinned genesis.
- **Payment.** `vasePayer` (`extension/pop/payer.js` → `extension/wallet/pay.js`) builds the outputs with Frank's commitment module. The payee goes at index 0 and the commitment output at index 1, followed by change. The fee is 1 atom per signed byte, so it covers the commitment output. The payer signs with the pinned Nakamoto and returns `(TxID, 0)`. The signed bytes and the coins they spend are recorded before broadcast. A broadcast whose outcome is unknown sends the same bytes again on the next payment, never a new payment. A refusal of bytes the node does not know frees the coins.
- **Frank source.** `extension/wallet/lotus.js` mirrors Frank's `packages/wallet/lotus` signing over the pinned Nakamoto. The live wallet's lab snapshot is not part of the extension build. The commitment output itself (`lotusCommitmentOutput`, `lotusPaymentOutputs`) and the BIP-93 codec come from Frank branch `wallet-commitment-output`, commit `e2307465a`. `npm run sdk:prepare` runs `scripts/prepare-frank-wallet.mjs`, which archives those files from that commit, checks their pinned object ids, and strips their types into `node_modules/@vase/frank-wallet`. `package.json` `imports` exposes them as `#frank-lotus-commitment` and `#frank-codex32`; the live build keeps its own `#frank-codex32` alias. Until that branch lands, set `VASE_FRANK_REPO` to a Frank checkout that has the commit, for example `VASE_FRANK_REPO=~/src/frank`.

**Use the loopback demo wallet** in the options page still pays through x402-lotus demo-api's `POST /demo/wallet/pay` (`MockLotusVerifier`, no coins move).

### Try it

```sh
# Frank branch wallet-commitment-output must be reachable (see "Frank source" above):
export VASE_FRANK_REPO=/path/to/frank
npm run build
```

Load `artifacts/chromium/` unpacked and open **Details → Extension options**. Then:

1. **Create the wallet.** Enter the regtest Chronik URL, for example `http://127.0.0.1:42458` for the lab node. Choose a password and save the backup phrase. Type back its last eight characters to confirm it.
2. **Fund the wallet.** Send regtest coins to the receive address shown. A coinbase becomes spendable 100 blocks after its own. Mine a block so that the balance appears.
3. **Pay.** Open a loopback page that answers `402` with a Lotus `exact` offer, and approve in the approval window. With a POP offer the extension buys a token and the tab reloads once with `PAYMENT-POP`; without one it pays per request and the tab reloads once with `PAYMENT-SIGNATURE`.

Checked on 2026-12-04 against a private `lotusd -regtest` with Chronik on loopback (`daemon/.build/v2-current/lotusd`, which serves the pinned index profile):

- The built extension created and confirmed a vault in Chromium and was funded by a coinbase. It paid a loopback per-request `402` through the approval window, and the tab reloaded with `PAYMENT-SIGNATURE`. The mined transaction had the payee output, the commitment `IS_BURN` output and change.
- End to end against x402-lotus `pop2-impl` (4094111), with real regtest payments verified through Chronik's Explorer: demo-api in regtest-real mode (`X402_EXPLORER_URL`, `X402_EXPLORER_PATH=chronik`) and `x402-pop-gateway serve` (explorer verifier) in front of an upstream. Headless, the extension's vault and wire code bought a token, spent it to `pop_exhausted` and bought again within a grant on both. In Chromium, the built extension did the same through its approval window, then bought again silently. The token never reached another origin and the gateway's upstream never saw `PAYMENT-POP`. See `tests/pop-regtest-e2e/README.md`.

**Use the loopback demo wallet** still exercises the flow against demo-api's mock chain without coins. `npm run test:pop-browser` exercises the POP v2 purchase, token and grant paths against a loopback mock, with no node needed.

### Production release

This preview's host permission covers only `http://127.0.0.1/*`. Observing `402` responses on arbitrary sites needs one of two release choices:

- `host_permissions: ["https://*/*"]`, so `webRequest` and the header rules work everywhere. Chrome then warns at install that the extension can "read and change all your data on all websites", and the warning covers sites the user never pays.
- `optional_host_permissions: ["https://*/*"]` with a per-site `chrome.permissions.request` from an extension UI gesture. The install warning is smaller, but the extension sees a site's `402` only after the user grants that site. The first payment on each site needs an explicit "enable Vase payments here" step.

Either release must also drop the loopback `http` exception in `isLabOrigin`, accept `https` origins only (POP v2 P-12, P-63) and keep the strip rule. The release also keeps `webNavigation` ("Read your browsing history" at install), which the extension uses to detect its own reload commit. Accepting `lotus:mainnet` waits for its own review; the extension vault refuses every network but `lotus:regtest`.

### Optional presence announcement

When **Tell a page that Vase can pay** is on (off by default), a top-level page receives `data-vase-x402="lotus-xpi"` on its `<html>` element. This happens only after a response from that page's own origin, in that tab, returned a `402` with a Lotus (`exact` or `lotus-xpi`) offer. The attribute value is unchanged so pages that already read it keep working. The page can then show a "pay with Vase" hint instead of a bare `402`. The cost is fingerprinting: any site can return such a `402` and read the attribute to learn that Vase is installed and enabled. That is why it stays off and never appears before such a `402`.

### Protocol assumptions

These follow x402-lotus's implementation decisions (ID-n in `docs/pop2/IMPL-DECISIONS.md`) where the POP v2 draft leaves a gap. Each one is isolated in `wire.js` or `client.js`:

- The purchase challenge and the paid purchase are both `POST purchaseUrl` with no body (ID-9). The quote's `res` must be `POST <path>`, its kind `pop_purchase`, its `calls` the product's units and its `ttl` the product's lifetime. A quote of kind `request` never pays a purchase, nor `pop_purchase` a request.
- The payload echoes `extensions.pop` as `{ info, schema }`: the PopPurchase fields minus `error` and every name in `dynamicInfoFields` (ID-7), with `claimHash` added, and `claimSecret` on re-presentation (ID-13). The client sends padded standard base64 and compares values as decoded 32-byte values, in either alphabet (ID-5).
- The refusal code is `extensions.pop.info.error` when set, else the x402 `error` (ID-8). An absent `error` and `""` mean no refusal (ID-5). A `pop_not_accepted` offer (`cost: "0"`, `products: []`, ID-4) has nothing to buy, and the token is kept.
- `PopGrant` is read from the JSON body (`Accept: application/json`), else from `PAYMENT-RESPONSE.extensions.pop`. The client decodes the token's PopClaims with the reference strict decoder rules (P-58), and checks them against the grant without verifying the signature, which needs the Issuer's keys. `exp` is compared with the local clock.
- The extension buys the first product, in server order, whose `units` cover the offer's `cost`.
- Only `exact` (alias `lotus-xpi`) on `lotus:regtest` with asset `XPI` is accepted. `extra.assetTransferMethod`, when present, must be `commitment` (P-41). Older x402-lotus builds sent `extra.paymentFlow` instead; it is read as an alias and, when present, must be `commitment` or `upfront`. The payers check the transfer method again before paying.
- Keeping one token per site and audience means one scope per audience. After `pop_scope_mismatch` or `pop_not_accepted` the extension keeps the token and does nothing more.
- DNR domain conditions ignore ports, so attach rules are bound to tabs by exact top-level origin instead of `topDomains`. A tab showing a page on another loopback port gets no token. DNR still cannot tell frames apart: a cross-origin iframe (another port included) inside a bound tab matches the tab's rule, limited by `initiatorDomains` to the same host. The background ignores 402s and `PAYMENT-POP-REMAINING` from such frames, because it compares initiator origins with the port.
- The lab accepts `http://127.0.0.1` where the draft requires `https`.

`npm test` includes `tests/pop-client.test.js`, which covers the parser, offer selection, grant and token logic, the DNR rules and the payers. It also includes `tests/extension-vault.test.js`, which covers sealing, the unlock round trip, auto-lock, backup confirmation and reveal, and reset. `tests/extension-payer.test.js` covers payee, commitment and change outputs, the fee as the signed size, the x402 output check, refusals, and claims across unknown and refused broadcasts. `npm run test:pop-browser`, run after `npm run build`, loads the extension in Chromium against the loopback mock. It covers declining with the unavailable Vase payer, inert controls, a purchase with `claimHash`, the one-shot reload, attachment to the audience only, a silent purchase again within a grant, per-request x402 and grant revocation.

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


## Parallel private staging

Set `VITE_VASE_LIVE_PORT` and `VITE_VASE_EXPLORER_PORT` before building and
serving the review artifacts. The default ports are 4181 and 4182. The wallet
and extension trust the exact loopback origin compiled into their build. Set
`VASE_RPC_PORT`, `VASE_CHRONIK_PORT`, `VASE_REGTEST_COOKIE`, and
`VASE_REGTEST_CHECKPOINT` for the private node before starting the gateway
or running payment tests. The default node ports are 42457 and 42458.

To test an installed PWA upgrade, preserve the previous `dist-live`, build
the candidate, and run `VASE_PREVIOUS_SHELL=/path/to/previous/dist-live node tests/pwa-update.mjs`.
The test installs both releases in sequence on a temporary loopback origin,
launches standalone, verifies shell cache rotation and offline startup, then
uninstalls the app.

## Wallet interaction design

The practice edition starts at the balance and keeps its own compact layout. Open
the live wallet for the desktop overview. It puts the balance and Send, Receive,
and Settings controls beside recent payments. Use **Payments** to open the
full activity view and search by transaction ID. If a refresh fails, Vase
labels the last loaded records or says the history is unavailable. A confirmed
receipt can copy its transaction ID or its Explorer link.

Vase opens Receive using the address already known by the wallet. It puts the
QR beside the address and copy action on desktop and below them on mobile.
Mobile offers an optional scanner and an exact decimal calculator. The Chromium
popup uses the practice actions in a compact layout.

Activity reads copied records through `readActivity(records)` in `src/activity.js`. Its input is native wallet transfer records or local practice receipts mapped to the same display fields. Pending activity leads, then records are ordered by block height and available recording time. Amounts are in atoms. This is an internal API for the wallet UI. Practice history is session-only. Live regtest activity uses Nakamoto and Chronik, including incoming payments discovered by the wallet.

Settings includes resetting the practice wallet. In the live wallet, it groups
encrypted backup, a deliberately revealed recovery code, and manual lock.
Restore a file or code in a separate browser profile or device with an empty
wallet. The existing wallet cannot be overwritten. Vase exports a single
BIP-93 `ms10vases...` code containing the 32-byte seed and 32-byte network
checkpoint. Treat it as a private key. The code restores funds without the
old password, and import asks for a new local encryption password. The encrypted
file requires its original password. The read-only wallet ID helps credential
managers recognize a vault on that browser profile and stays local to it.
Run `npm run test:recovery` to verify checksum and checkpoint rejection, exact
seed recovery and encrypted vault import. Rapture's `frk1` and `fr1` shares
contain Rapture account recovery material. They have different framing and
derivation requirements from the separate BIP-93 codec supported by Rapture.
Vase interoperability requires agreement on payload and derivation plus
verification that export and import recover the same wallet on each client.

The screen priorities reflect research on unclear payment fees and status and on making address confirmation usable without sight. Keep a labeled address and fee, a distinct review step and readable receipts. The scanner is a shortcut, with a keyboard-accessible address field retained. [CHI wallet-use interviews](https://doi.org/10.1145/3613904.3642534) · [SOUPS novice-wallet usability studies](https://www.usenix.org/conference/soups2023/presentation/zhou)
