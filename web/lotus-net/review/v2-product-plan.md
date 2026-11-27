# From the Lotus homepage to a first payment

The first milestone is a new user receiving a small test payment, seeing exactly what a second payment will cost, and recovering the same wallet in a fresh browser. Give developers a way to reproduce that receipt against a named software version. Keep the product site, wallet, and explorer on independent release schedules. The ABC integration can then qualify a new daemon by running the same journey.

## 1. Find out where a first-time visitor gets stuck

The Nuxt review branch is `site/lotus-net-private-preview`. Its reviewed marketing build has routes for the homepage, getting started, wallets, learning, building, downloads and V2. Home leads with the purchasing-power question. The V2 page should first explain what a person can do, then show development status and the evidence for it. Keep V1 under Build → Documentation → Legacy releases. Use the reviewed brand assets and preserve the separate social project's deployment. Keep source notes and interview records outside the generated site.

Historical Vase reports give the interviews concrete starting points. Ask participants to explain the units on a request and payment, paste an address, find their balance while receiving and describe what “send all” should do with the fee. Watch their first attempt before suggesting a remedy. Check whether today's participants encounter the same problems. [Original Vase UX](https://github.com/givelotus/lotus/issues/5) · [Different send and receive units](https://github.com/givelotus/lotus-vase/issues/127) · [Address pasting](https://github.com/givelotus/lotus-vase/issues/133) · [Balance on receive](https://github.com/givelotus/lotus-vase/issues/137) · [Send maximum](https://github.com/givelotus/lotus-vase/issues/134)

Use the V2 page's feedback link for voluntary public product feedback. Review reports weekly during development, preserving device, version and failed step when supplied. Invite people to use fictional examples and keep wallet secrets and financial history out of issues. Track a repeated issue through the change and the next usability session. A historical issue is a reason to investigate present behavior.

**First review.** Ask the author to read the first-person homepage aloud, flag a sentence he would never say, and approve the non-guarantee about purchasing power. Then recruit five people who have never used a digital wallet and two developers unfamiliar with Lotus, with permission before outreach. Ask for the last time they paid someone directly, worried about a lost phone or tried to recover an account. Record vocabulary and points of uncertainty with consent. Use dummy balances throughout.

| Unprompted task | Observation and proposed decision |
|---|---|
| Explain why Lotus exists and what its price can do | Write down the visitor's words. Any impression of guaranteed buying power triggers a copy revision. |
| Find a wallet, say which network it supports, explain how to receive XPI | At least four of five novices reach a compatible live listing or correctly identify a development-only path. No one should mistake a planned web wallet or a closed exchange for a usable service. |
| Find the full debit, make a test payment and explain the receipt | Four of five identify recipient, amount and fee before sending. A wrong receiver, network, or misunderstood debit blocks progression. |
| Restore on a second device using a disposable backup | Require the same receive address and recovered test balance. Record any help needed. Nobody should enter recovery material into a marketing page. |
| Find an immutable spec, matching SDK example and appropriate release | Both developers identify the version and run its command from a clean checkout. For V2, correctly identifying the absence of a qualified release counts as success. |

Record success without prompting, time to first relevant action, wrong turns, assistance and the participant's final explanation. Rework the first failed step and repeat with new participants. These thresholds are proposed review gates. The existing automated route checks establish navigation; human sessions have not yet taken place.

## 2. Make one development profile usable across teams

Use `vase/v2` at `5505d10bea0a448fae3e5d7bea1fa28ee8661d3f` for wallet behavior and Dart reference tests. The known-good Chronik daemon is `0464de78596d78db30c769b09f7241ad15a99eb5`. Run the review checkpoint from a local checkout with the recorded binary. The profile pins genesis, signing chain ID, address, wire, fee, Chronik and finality fixtures. The November 26 run passed 125 Dart tests, 13 focused Flutter tests and one live two-payment scenario. Each 287-byte transaction sent 1 XPI and paid 0.287 test XPI under that wallet policy. Treat prices, fee settings and network identity as profile data. [Wallet fixture profile](regtest-v1.json) · [Checkpoint and rebase gates](abc-rebase.md)

A developer can run a V2 example today without a wallet, node or test funds. In a clean export of public commit `00505898840826b09be2ecbb4c176f37b4e040c9`, the following standard-library command passed six encoding tests. This is the first V2 quickstart for the Build page.

```sh
PYTHONPATH=tools/lotus-v2-reference python3 -m unittest discover -s tools/lotus-v2-reference/tests -p test_encoding.py
```

The first browser engineering checkpoint is read-only. From a disposable fixture seed, TypeScript and Dart must derive the same first receive and change addresses, reject a cross-network address, agree on the amount and show identical fee and total for the same inputs. Record a fixture failure before changing either implementation. Add one signed transaction whose serialized bytes, signing digest and displayed transaction ID match the reference. Then submit it only to a fresh loopback regtest and compare the resulting Chronik and node receipts.

## 3. Build Vase for the web and extension

**Ownership.** Plan the consumer Vue PWA and its new Lotus-only extension in the Lotus repository beside Vase. Use a separate wallet application origin, with wallet.lotus.net reserved for its eventual web home. Keep the web wallet independent of Nuxt marketing pages, account services and site analytics. Reuse the receive, scan, confirm and recovery flows from Flutter Vase. A visitor should need only an amount and a recipient to make their first payment.

The P1 proposal already has a distinct implementation under `wallets/node-pwa`, tree `463d4cd07016b11f626471994e7270d12c036c5d`. Its Preact views use the operator's authenticated node wallet RPC and the node holds the keys. The consumer wallet owns signing in its own client. Preserve P1's operator modes, packaging and RPC access boundaries. Its receive/QR tests, explicit fee presentation and separation of installer from daemon are useful precedents. [P1 proposal](../../../docs/lotus-v2/research/addendum-designs/P1-pwa-wallet-and-Q1-qt-removal.md) · [Node PWA](../../../wallets/node-pwa/README.md)

**What to reuse.** Frank's checked-out main is `c696f874c3ca8223c1f1465e01d0c2180383f723`. The remote main and local origin/main inspected on November 26 both resolve to `cca381de0e3f9900f7a0afe641783b4e42ecc7b2`. At that revision, `packages/nakamoto/src/lotus-v2` has address, hash, transaction and signing code. `packages/wallet/lotus-v2` has a regtest adapter and transaction journal. `app/src-bex` has manifests, isolated content scripts, approval windows and tests. The package is marked private. Start with a source-pinned local package build, inspect the browser bundle and license notices, then run the byte-parity test above. Reuse compatible primitives upstream with one maintained implementation. An install-from-registry quickstart needs a released package. The observed fee topic `origin/feat/lotus-v2-fees` at `d9033f2c2dd16049f1d59a83eff23dd56dc84da5` is separate from the inspected main ancestry. Evaluate its behavior with fixtures before selecting it. The existing Frank wallet selects confirmed coins, while Vase's tested branch can spend pending change. Choose a single documented pending-change policy before porting that UI.

| Increment | Work | Private acceptance |
|---|---|---|
| Browser wallet with shared core | Put network identity, address validation, deterministic derivation, exact integer amounts, signing, fee quotes and transaction journal behind one TypeScript API. Inject vault and Chronik adapters. Vue handles scan/paste, receive QR, review and receipt. Cache the app shell offline. | Restore a disposable backup in a fresh browser profile, check receive and change discovery, send and compare RPC/Chronik receipts. A changed quote returns the user to review. A lost connection preserves the signed payment's identity and displays an unknown outcome until reconciled. |
| Recovery and persistence | Show backup before receiving value. Establish the recovery format and derivation path with Dart. Protect secrets under an explicit browser vault and lock policy. Show last synchronized balance with timestamp when offline. | Browser restart, app upgrade, cleared storage and a fresh-device restore recover the same test funds when the backup is available. Verify camera-denied paste, keyboard navigation, offline/reconnect and two-tab concurrent sends. A failed store read must not silently create a new wallet. |
| One extension request | Ship a local unpacked Chromium prototype first. Reuse the core for validation, approval and signing. Keep key storage inside the extension's trusted runtime. Implement the candidate `lotus-connect/1` handshake over a transferred MessagePort after an explicit gesture, require browser-supplied origin/frame information, and bind both CAIP-2 and consensus chain ID. | A loopback merchant requests one simple payment using `wallet_fulfillIntent`. The wallet shows verified origin, network, receiver, fee and full debit. Cancel signs nothing. Approve once, return the matching receipt. A missing gesture/grant, conflicting chain, expired request or duplicate approval yields no second payment. |
| Expand proven surfaces | Add recovery coverage on a second browser, then qualify Firefox and Safari separately. Evaluate scoped sessions, origin-bound persona signing, contract artifacts, PSBT and compatibility shims against the rest of the candidate spec. | Track a method-by-method compatibility matrix. A payment-only prototype advertises only its supported capabilities. Approve broader access, store packages and full conformance claims separately. |

The PWA and extension share code and disposable test vectors. Their browser storage and permissions belong to different origins. Begin with explicit import of a disposable backup into each for parity testing. Seamless unlock, cross-origin synchronization, public accounts and multi-chain behavior each need a separate product decision. Verify active origin, gesture and capability handling through the normal extension API. [Browser Connect candidate](../../../docs/lotus-v2/browser-connect.md) · [Transaction runtime](../../../tools/lotus-v2-compiler/TRANSACTION-RUNTIME.md)

## 4. Give builders and operators the same evidence

| Lane | Smallest deliverable | Gate for a public status change |
|---|---|---|
| Versioned specifications | Associate the developer profile with an immutable docs revision, chain ID, transaction version, fixture hashes and list of open decisions. Render the checked-in source. | Spec links resolve to the reviewed revision. Distinguish draft, implemented and tested per feature. Record each incompatible change as a new profile and retain the older one. |
| SDKs | Keep the runnable Dart profile as the wallet reference. Run the clean public Rust fixture quickstart under its advertised version. Port one address, signature, fee and receipt example to TypeScript against the same fixtures. | A clean install and offline example pass for each advertised language/version. Require a real loopback payment before marking V2 sending supported. |
| Downloads | Record each daemon, PWA or extension build's tag/commit, platform, artifact URL, size, SHA-256, build inputs and validation log. Surface an explicit development state when a V2 artifact is unavailable. | Fetch the actual release bytes, check hashes and available signatures, then test startup on each claimed platform. Public legacy files stay under the versioned archive. |
| Explorer | Start from the existing private `explorer/v2` tree `3c9fc1511848782a1cfc900f63624205041b6ac9` and its read-only `/v2/explorer/v1` schema-3 API. Hand it the transaction ID from the payment checkpoint. | Independently reproduce the recipient output, block and input on the same pinned snapshot, then exercise a stale cursor and unavailable service. Show explicit unknowns for unsupported pending or finality data. Preserve snapshot identity on every link. [Explorer contract and tests](../../../explorer/v2/README.md) |
| Acquisition | Begin with a request for payment from someone who already has XPI. Keep future card purchase plus atomic swap in product discovery. | A buy path needs a supported region, real provider, total price and working native XPI withdrawal to a wallet the visitor controls. Prove failure and refund outcomes before recommending a two-leg route. [Acquisition evidence](product-evidence.md) |

## 5. Qualify the next daemon and decide what to release

Keep the baseline wallet, explorer and SDK lanes moving while shared ABC and Lotus-specific commits are replayed on an isolated branch. Run each proposed candidate against the same local fixtures and actual receipt comparison. Qualify the schema-3 explorer separately from the wallet's branch-query API. Add reorg and explicit finality evidence before using either in consumer status labels. A single confirmation never establishes finality by itself. The candidate gate includes an accounted-for old-to-new commit ledger, verified trees and both daemon tiers' build and test results. [Rebase plan](abc-rebase.md)

At review, decide the consumer recovery/derivation contract, policy for pending change, first extension target, and which site labels the available evidence supports. Private testing uses loopback RPC and Chronik, an isolated disposable datadir, no external peers and no real funds. The owner has authorized marketing deployment and the lotus.net domain cutover. Wallet, explorer and backend deployments, new public endpoints, pushes, PRs, software releases and public testnets require separate approval. Review wallet and developer progress locally through a task recording, pinned receipt, clean SDK run, explorer observation or reproducible package.

## Where shared improvements land

The human directory at /developers/ renders public/developers/tooling-v1.json. Each entry identifies a component and an immutable source. Start indexer changes in the existing daemon Chronik implementation, Dart changes in sdk/dart, Rust changes in sdk/rust, and browser primitives in Frank’s Nakamoto package. Keep app-specific screens and storage in Vase. A missing capability gets a reproducing vector in the shared corpus and an issue in its owning repository. Link the implementation and tests from that issue. A new downstream adapter should consume the existing API rather than introduce another indexer or signing implementation. Review any proposed replacement and its migration with the existing maintainers.

Promote a tested combination by recording the exact daemon, indexer, SDK, network and fixture revisions, the checks run and their results. Update the directory in the same release change. Preserve older profiles so applications can reproduce their builds. A source link, internal version field, package publication and tested wallet distribution each describe a different milestone.

For the first compiler and SDK releases, confirm package names and registry ownership, choose the first public versions, generate changelogs and locked build inputs, test a locally packed artifact in an empty project, then set up release CI and authorized publication. Verify a clean registry install against the shared vectors before adding install commands. For Flutter Vase, qualify a signed Android APK for testers and an AAB for Google Play, plus an iOS archive and signed IPA via TestFlight before App Store review. Keep signing credentials in the platform release environment. Record platform, version, hashes and official listing for every promoted download.

### Browser and indexer qualification, November 26

The private Vue preview uses Nakamoto from Frank commit cca381de0e3f9900f7a0afe641783b4e42ecc7b2, package tree 82824fe402600b3eef54bcc33d4f8bb7fb233b20. The address and QR path uses the SDK. Two signed-payment fixtures reproduce the exact Dart transaction bytes, signature digests, IDs and hashes.

Independently, the TypeScript wallet suite from the same Frank revision passed all 13 cases against the pinned 0464de78 daemon executable. The suite funded real disposable wallets, submitted transactions, mined blocks and read receipts through Chronik. It also exercised retry, restart, reorg-independent checkpoint isolation, concurrent spending and wrong-network rejection. Reproduce from the Frank checkout with its locked developer dependencies installed:

```sh
cd packages/wallet
LOTUSD_BIN=/absolute/path/to/verified/lotusd FRANK_REQUIRE_NODES=1 \
  ../../node_modules/.bin/jest --runInBand --runTestsByPath lotus-v2/wallet.regtest.jest.test.ts
```

The Frank wallet pins the block at height 1 to distinguish individual disposable runs and selects coins from the confirmed native index. RPC block hashes use display order while native Chronik returns wire order. The tested Frank policy uses 1 atom per byte. The Dart fixture uses 1,000 atoms per byte. Always display the quote for the selected wallet and network. Neither run establishes an interchange between the candidate browser-connect genesis b585… and the RPC genesis 1974… of this daemon. Preserve the distinction when adding website payment requests.

The address specification now links a typed corpus with 88 accepted and rejected cases, verified independently with the node-PWA JavaScript codec at 00505898 and the daemon's Python decode_typed at 0464de78. The type-0-only historical decoder rejected a checksummed selector 1. The typed corpus correctly accepts that same input as a keyhash. Ten application-message cases check UTF-8, whitespace, CompactSize and chain binding; digest checks do not establish signature or VM validation.

## Browser mining and first receipt

Test whether earning a first payment helps people understand how Lotus works and gives them a reason to keep a wallet. Start on an isolated network. A user opens a separate mining page, confirms a compatible receiving address from Vase or Rapture, and chooses Start. Show active work, a Stop control and what has reached the wallet. Ask users to locate the payout in Activity. Stop when the user stops or leaves the mining session. Keep recovery material in the wallet.

The existing GPU miner is a native OpenCL application. Evaluate browser compute separately, validate its work against the pinned daemon, and establish what payout path would be practical before promising an amount or a payout time. Qualify power use and supported devices on real hardware. The first checkpoint is one verified test payout that the wallet can identify. [WebGPU specification](https://www.w3.org/TR/webgpu/)
