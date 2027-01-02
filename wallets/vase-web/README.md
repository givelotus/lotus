# Vase Web Wallet and Browser Extensions

Vase is the Lotus (`XPI`) web wallet and browser extension suite.

- **Hosted Lotus testnet wallet** at `https://wallet.lotus.net/` uses the profile that `active_profiles.testnet` names in `docs/lotus/network-profiles/v1.json` (`lotus-testnet`). Its `GET /node-profile` advertises `"walletPayments": true`, that profile's CAIP-2 identifier, and `txpi1…` addresses (`extension_signing_enabled: true`).
- **Browser extensions (`/downloads/vase-{chromium,firefox,safari}.zip`):** The Chrome, Firefox, and Safari Manifest V3 extensions implement the [`browser-connect/1`](../../docs/lotus/browser-connect.md) `MessageChannel` bridge — including SLIP-0013 sign-in (`wallet_authenticate` / `browser-connect-auth/1`) and payment intents (`wallet_fulfillIntent` with `kind: "payment"` and `broadcast: true` or `broadcast: false`). See the interactive demo at [`merchant.html`](merchant.html).
- **Local fixture preview and regtest lab:** Running `npm run preview` serves an offline-capable practice fixture (25 XPI disposable balance, 1 XPI simulated send with 0.287 XPI fee and 1.287 XPI total, fresh session on reload) for local UI review, while `npm run preview:live` connects to an isolated local regtest node.

## Run it locally

From this directory, with Node 22.12 or newer:

```sh
npm ci
npm run build
npm run preview
```

The build consumes `@givelotus/nakamoto` and the shared Lotus TypeScript SDK packages directly from [`sdk/typescript/`](../../sdk/typescript/) via local `file:` dependencies in `package.json`, requiring zero external sibling repositories or build-source archive variables. The wallet lockfile pins TypeScript and the SDK's Noble Curve and Hash dependencies, and SDK license notices ship with the built artifacts.

Open [Vase](http://127.0.0.1:4180/) on the same computer. After the first online load, the app shell is available offline. Use Chromium's install action to open it as a standalone window. The service worker caches only the app shell and assets, and the merchant remains online-only.

Open Chromium's extensions page, enable Developer mode and load the `artifacts/chromium/` folder unpacked. The same files are in `artifacts/vase-chromium.zip`. It opens the practice wallet and answers no payment or sign-in requests. The [test merchant](http://127.0.0.1:4180/merchant.html) needs the wallet extension that `npm run build:live` writes to `dist-live/downloads/vase-chromium.zip`; `tests/browser.mjs` pays that merchant from a wallet with made-up coins. The extension toolbar button also opens the shared wallet interface.

## While a deploy replaces the servers

For about three minutes servers of two versions answer, and a page of one asks the other for files it does not have. A visitor without the installed service worker then stayed on "Opening Vase" (38 of 40 test loads).

- **One server per visitor.** The load balancer sets a cookie, `GCLB`, for ten minutes (`deploy/citizens/cloudflare-only-backendpolicy.yaml` in `givelotus/lotus-infra`). It names a server, not a person; the wallet does not read it, and the watch below accepts this cookie in its exact form and no other, and sends it back like a visitor.
- **One reload.** [`src/startup.js`](src/startup.js) loads first and has a name that never changes, so the server sends it with `no-store`. If a script or stylesheet does not load before the wallet is on screen, it reloads the page once. After that, or once the wallet is on screen, it only shows a message with a button, so nothing typed is lost. `src/live-main.js` reads one-time links after the screen has loaded, so a link survives the reload. Hosted wallet only: the extension and the desktop app carry their files with them.

Test: `tests/missing-file-browser.mjs`, part of `npm run test:browsers`.

## Watching the live site

[`wallet-watch.yml`](../../.github/workflows/wallet-watch.yml) checks once a minute that `https://wallet.lotus.net` serves the build of `main`. [`scripts/watch-live.mjs`](scripts/watch-live.mjs) builds the public source again on a GitHub machine, asks that build's own server for every file, page address and header, and compares the answers with the live ones. The build gives the same bytes on every machine, so TeamCity and the cluster have no say in what is expected.

- **What may be live:** the tip of `main`, or a build it replaced less than 105 minutes ago, but never one older than a build already seen live. The last 44 deploys took 10 to 101 minutes from the merge, half of them under 15; the rest is TeamCity's queue. A deploy that takes longer raises the alarm too.
- **What it sends:** the headers of real Chrome, Firefox and Safari on computers and phones, for a page, its parts and the service worker, a different browser each time. Pages are opened directly, from a link on another site or in an app, and by reloading; files also as by a browser that has kept a copy. Payment, pairing, sign-in, connect and gift links are made up again for each check. `node scripts/capture-browser-headers.mjs` records the headers again; do that a few times a year, so that they stay those of current browsers.
- **What Cloudflare adds:** since 2026-12-31, and kept by the owner's decision, one script tag of its Web Analytics just before `</body>` on page visits, and the header `speculation-rules: "/cdn-cgi/speculation"`. About one page visit in thirty also gets `content-security-policy-report-only` and `reporting-endpoints`, with which its script monitor has the browser report the page's scripts and blocks nothing. The watch takes out that one tag before it compares, and accepts these headers in Cloudflare's form only. A new release of the script may change its path, hash and version number; another host, account, setting, place or number of tags raises the alarm. The page's Content-Security-Policy blocks the script, and that policy still has to be the build's. The header lets browsers fetch a link's page early when someone presses on it. That runs no script, Cloudflare answers it from its cache only, and no address of the wallet does anything on being fetched.
- **How soon:** within a minute or two for the pages and the service worker. Cloudflare keeps copies of the scripts, so in ten checks each file is asked for twice with a new query and twice with a new `origin`, once with the load balancer's cookie and once without, which only the wallet's own server can answer. A script changed under its old name can take ten minutes. So can any change while `main` does not build.
- **Alarm:** the run fails and GitHub notifies the person who last changed the schedule, or whose push started the run, by email or only on its site, as that person's GitHub settings say. The run's page names each file with its expected and served checksum, and the commit. "Could not build" means that nothing could be compared.
- **After an alarm** nothing watches until the next push to `main` or the next scheduled run. Once the cause is fixed, choose "Re-run all jobs" on the failed run. A run cannot start the next one itself: that takes a write permission.
- **To try the alarm,** choose "Run workflow" on the [workflow's page](https://github.com/givelotus/lotus/actions/workflows/wallet-watch.yml) and leave the test box ticked. The run fails like a real alarm and says that it is a test; the running watch goes on. GitHub sends this email to whoever started the run. Without the tick it starts a watch, if none is running.
- **If the watching stops,** Google Cloud Monitoring is to send an email (pull request 644 in `chancellordev/chancellor.dev`, not merged on 2026-12-31): it looks at GitHub's public API for a run in progress (`infra/observability/wallet-watch.tf` in `chancellordev/chancellor.dev`).
- **Not caught:** a malicious commit on `main`, a version shown only to some visitors by their address or place, a file that no served page refers to, and changes to the server's `/api/` and `/node-profile` answers.

GitHub starts most scheduled runs hours late. One run therefore watches for about 23 hours in four jobs, and a later one takes over after 17. A few minutes pass unwatched between two jobs, while the new one builds.

When the build steps, the account keys or the deployment's settings change in `chancellordev/chancellor.dev`, change them in [`scripts/watch-live-site.sh`](scripts/watch-live-site.sh) as well, or the alarm goes off. Each commit is built with its own copy of that file, so the change goes live like any other. When the script of the watch itself changes on `main`, the running watch goes on with the new one; a change to `wallet-watch.yml` counts from the next run.

## Fixture and protocol

The wallet imports [the shared regtest profile](../../sdk/fixtures/vase-v2-regtest/1.json). The wallet calls `encodeLotusAddress` from `@givelotus/nakamoto/lotus` to generate receive addresses from the shared vectors. Scanned or pasted recipients go through `decodeLotusAddress` with the SDK regtest descriptor before the wallet checks whether the address belongs to the fixture. The adapter verifies the descriptor and generated addresses against the profile. The build verifies the vector file against the profile's SHA-256. The amount, fee and total come from the pinned daemon observation. A receipt ID is a local fixture identifier. It does not refer to a transaction ID, confirmation, signed transaction or Chronik response.

| Transport surface | Private preview behavior |
| --- | --- |
| Discovery | An explicit merchant click starts a dedicated `MessageChannel`. No provider global or passive announcement. |
| Origin and frame | The isolated script checks the browser’s event origin, top frame and transient activation. The extension background checks Chromium's sender origin, URL and frame ID. Only `http://127.0.0.1:4180/merchant.html` can obtain a grant. |
| Handshake | Accepts one requested CAIP-2 chain. Returns `handshake-ack` with the single chain, chain ID, fixture profile and supported method. |
| Method | `wallet_fulfillIntent` with an explicit string ID, CAIP-2 chain, `broadcast: false`, and the fixture intent below. |
| Consent | One pending request per tab, one decision on the extension approval surface and a 90-second lifetime. Decline, closing the window, navigating away or expiry ends the request. Once the approval page starts to send (`{ sending: id }` to the background), neither expiry nor a closed window is answered as a refusal: the site gets the transaction, or `disconnected` with "may already be sent" and the advice to look at the balance in Vase. Do not send the user to the site: it may never show the transaction (the next block does not hold it, another offer hides it, somebody already took it), and a second try pays twice (`tests/intent-fulfillment.test.js`). |
| Scope | The only response capability is a simulated receipt. Session requests, message signing, transaction intents, PSBTs and other chains are unsupported. |

The subset follows the candidate [Browser Connect transport](../../docs/lotus/browser-connect.md), with a fixture-specific intent. The merchant sends:

```js
{
  protocol: 'browser-connect/1',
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

### Live extension identity check (regtest) and public testnet `browser-connect/1`

On the public Lotus testnet (`lotus-testnet`, `extension_signing_enabled: true`, CAIP-2 as recorded for that profile in the network registry), the Chrome, Firefox, and Safari MV3 extensions (`/downloads/vase-chromium.zip`, `/downloads/vase-firefox.zip`, `/downloads/vase-safari.zip`) implement the [`browser-connect/1`](../../docs/lotus/browser-connect.md) protocol over a dedicated `MessageChannel`:

- `wallet_authenticate` (`browser-connect-auth/1`) for origin-bound SLIP-0013 sign-in
- `wallet_fulfillIntent` (`kind: "payment"`) with `broadcast: true` (sign and broadcast) or `broadcast: false` (off-chain checkout returning signed transaction bytes)

Anyone can send thousands of coins to an address, also copies of a token with the value 0, and the user cannot get rid of them. The node gives 100 coins per request, and all pages belong to one view that ends with the next block. So every reading of coins follows one rule (`src/read-again.js`): after a new block it starts again, and only a node that shows no new view uses up the attempts. Never give such a reading a total time. It gets slower with the number of coins (30,000 copies cost a stranger about 700 XPI and take about half a minute), and when it lasts longer than several blocks, a payment waits until one reading fits between two blocks. `tests/stateful-ordinary-coins-regtest.test.mjs` mines such a flood with a block in the middle of the reading. A reading without a snapshot of its own, as the payment links use, follows the rule inside `src/lotus-wallet/chronik.ts`.

The address of a payment link is public once the link is in a block, so a stranger can send coins there too. Only plain XPI with a value above 0 counts as a payment link, and the search for links lists every such coin at an address, not the first one (`src/gift-claim.js`). Otherwise a worthless token reads as XPI, or a copy hides the user's own link on a new device. When a transaction cannot be read, or waits for its block, the search says that it is not `complete`, and the drawer searches again the next time it opens.

The amount in a short payment link is what its sender typed, and the link can name any coin. So the claim page shows what the coin holds (`src/GiftClaimView.vue`, and `gift_claim_sheet.dart` on the phone). Before the coin can be read, without the PIN or a wallet, the page says that the sender wrote the amount. Test: `tests/gift-claim-browser.mjs`, part of `npm run test:browsers`.

The wallet reserves the coins of each call that it signs. If the node refuses the call, for example because somebody else spent the same offer first, the coins must be free again at once (`broadcastSigned` in `src/lotus-wallet/wallet.ts`, tested in `tests/fee-planning.test.js`). A reorg can take back a call that was mined, and somebody else's call can take its place. So the wallet keeps the bytes of a mined send for six hours, and `chronikLotusIndexer` (`src/lotus-wallet/chronik.ts`) clears its confirmed-transaction caches whenever the observed chain tip changes so a reorg deeper than 10 blocks onto a longer fork never leaves a dropped return or send falsely cached as confirmed. When the index lists its coins as unspent again, the wallet asks the node, sends the same bytes again, and frees the coins if the node refuses them (`recallMined`). An index whose tip is lower than the one that showed the call mined is only behind, so it recalls nothing. Older versions kept no bytes; their coins are free as soon as the index lists them as unspent.

The approval screen of a contract call never repeats what the page says as if Vase said it. The title comes from `deriveContractCallActionSummary` and the lines under it from `deriveContractCallTerms`, both in the wallet SDK (`sdk/typescript/browser-connect/src/protocol.ts`, and the same rules in `sdk/dart/lib/src/v2/lotus_connect.dart` for the phone). They read only the checked contract and transaction: the price and the token of an order, the prices and times of an auction, the least step between bids, the ID of the NFT of a bid, coins that a cancel leaves for sale in the order, coins that stay in a contract Vase does not know (the page chooses its new state, so it may obey somebody else from then on), coins that go to someone else when the title does not name the whole price (a title that starts with "Receive" names only the user's part), new tokens that the user does not get, tokens that others take beside a mint of the same token (the wallet refuses that only when the call mints none), coins of a contract that takes a signature for one output only (sighash mode 2: the site can send the rest elsewhere after the approval, so no title promises them and they count against a session budget), and anything that the transaction destroys (every token of every input, of a contract or of the user, that no output holds). Without these lines a page can show one price and lock the coins at another. The memo of the page is marked as a note from the site. The order number of the page, the name of a session budget and the name that a site gives itself are marked in the same way and are never a heading. On the phone they stand in quotes, on one line, through `quoteForeignName`, and so does the address that an unverified site claims. The comments in the source of a contract change no byte of its script, so Details marks them as the words of its author. The node does not know the names of tokens, so the page sends a proof of each (`tokenMetadata`, checked by `verifyCryptographicTokenMetadataBundle`). The maker of a token chooses its name, so every name goes through `disambiguateTokenLabel`: only one plain word, with a number behind it or not (`WK`, `Art #1`), stands in a sentence as it is. Every other name is put in quotes with its token ID, because no list of words catches a name like "hold until you cancel". Any quote inside a name becomes `'`: a name that closes the wallet's own quote could write a forged token ID or price behind it. An auction contract calls any token an NFT and sells one atom of it, so the screen says "NFT" only if the token's own proof does, and otherwise names the amount: "Bid 50 XPI on 0.0001 WK". Both wallets are tested against `sdk/typescript/browser-connect/vectors/contract-approval-display.json`; change a rule there first.

### Cross-chain atomic swaps

Vase supports cross-chain HTLC swaps between Lotus (`XPI`) and four public UTXO chains — Bitcoin (`BTC`), Bitcoin Cash (`BCH`), eCash (`XEC`), and Dogecoin (`DOGE`) — under a small initiator-only design (`src/swap-policy.js`, `src/swap-parcel.js`, `src/swap-sender.js`, `src/cross-chain-rpc.js`):

- **User starts only:** A Vase user only ever locks first. Any site asking Vase to lock second gets a plain-English refusal. Swaps that were already open before this update (including pre-update responder records and Vase <= 2.8 records) are finished separately by `src/swap-legacy.js`. Their notice is a separate one (`legacyNotice` in `src/open-swaps.js`): who answered a swap has to open Vase between both refund times or can lose both coins, and who started one claims on the site.
- **One hash, one swap, one lock:** `lotus_htlcPrepareSecret` draws a random 32-byte secret on this device and seals it into a device-local unused list (`vase.crossChainUnusedSecrets.v1`, never synced to the account copy). Before signing `LOCK`, Vase removes the hash from the unused list and reads it back so each secret is good once.
- **Lock + fixed-fee refund signed and saved before broadcast:** At `lotus_htlcCreateLock`, Vase shows one approval with what the user normally gets, the least they can get, the deadline to reopen Vase (`TB - 6h`), and a plain-English notice that leaving Vase closed too long returns their own coins instead of the swap. Vase signs `LOCK` and all fixed-fee `REFUND` steps at once, saves the parcel (no private keys), reads it back to verify persistence, and only then sends `LOCK`. Own locks are tracked by the largest coin they spend, even if their txid changes on chain.
- **A saved lock is never called failed:** From the moment the parcel is saved, the open Vase sends the lock again until a block has it, also when the servers refused it, were busy or did not answer. So the site gets the lock when a server shows it, and otherwise the code `disconnected` with a text that it may still be sent (`answerSavedLock` in `src/cross-chain-rpc.js`). "Failed" made users start again, and both locks went into blocks. Who asks again for the same lock (same swap, chain, amount, refund time and key) gets that lock, without an approval and without a second transaction.
- **Starting a swap costs no question for each coin:** The public servers answer some 100 questions an hour. The age of a coin and its CashToken come from the list of coins. Only for a young coin, which can be a mining reward, or when the list shows no script, Vase reads the transaction that paid it: once, from one server, because its hash proves it (`coinFacts` in `src/cross-chain-utxo.js`, `readUnusable` in `src/cross-chain-rpc.js`).
- **Neither does sending a saved lock again:** While a lock is on no chain, Vase asks each minute about its largest coin, and the list of the address tells the rest (`findLockSpend` in `src/swap-sender.js`). One question for each coin made the free servers stop answering, and a lock of 110 small coins was never sent.
- **A lock that never came is taken back:** When the refund time is over and the lock is in no block and no mempool, Vase spends the largest coin of the lock back to the user (the first one can be too small to pay a fee) (`takeBackLostLock` in `src/swap-parcel.js`, `takeBackSwapLock` in `src/lotus-wallet/wallet.ts`). Otherwise whoever kept a copy of the lock could mine it after they took their own coins back, and the XPI wallet would reserve the whole coin for ever. The fee is at most half of the lock, and for XPI the normal fee, as long as that is less than the lock. Another payment of the user that already spends the coin stays as it is. A lock whose swap was never saved, because the tab closed in between, is forgotten after a minute (`unsavedSince`). When the payment that the lock spends has itself left the network, because its sender replaced it, there is no lock and nothing to take back: the notice says so and ends with the swap (`lockCoinGone`, written down again when the payment comes back).
- **The XPI go to an address of the wallet and nowhere else:** The claim opens the wallet by the chain of the saved swap, not by the one that the site names, and without an open wallet nothing is signed (`resolveWalletLotusDestination`). It used to pay the key of the swap in that case, which no screen shows.
- **The first claim is written down before it is sent** (`sendingKey` in `src/swap-sender.js`): when the tab closes while a server has it, Vase goes on sending it until the other side's refund time instead of holding it back. The same when the answer is lost. What is a refusal is told by the HTTP status and never by the words of the error: each browser has its own words for a broken connection, and Node, where the tests run, has others (`isTransientOrQuorumError`, `hadTransaction`). Only when the computer had no network before and after it, the claim counts as never sent (`sendTx`).
- **The clock is read again right before a claim leaves:** A computer that sleeps, or a page that the phone freezes, can stop between the question "is there time?" and the sending. So the gate also gives the last moment to show the secret (`showUntilMs` in `src/swap-sender.js`), and `assertInTime` looks at it before a claim is written down and again after every wait, also the wait for a turn at a server (`beforeSend` in `src/server-pace.js`). Every way to send a claim goes through it: the open Vase, the site, an old page, swaps from before the update. A claim that is late was not sent and counts as never sent. Once the secret is surely out this does not hold a claim back.
- **Live reveal gate and automatic claim:** While Vase is open and unlocked, `OpenSwaps.vue` runs `syncOpenSwaps` (`src/cross-chain-rpc.js`) and the portable, key-free sender (`src/swap-sender.js`). The gate reads chain B live (exact script/root and exact amount at any output index among dust outputs, spendable now / coinbase mature, confirmed deeply enough, and enough time before `min(TB, lotusCoinSafeUntil)` by the worse of chain MTP and local clock). When the gate says yes, Vase signs fixed-fee `CLAIM` steps, saves them with read-back before showing the secret, and broadcasts automatically with no second approval. Signing and saving a claim does not show the secret: until a server was offered the claim, every try asks the gate again, so a claim that never left the computer is not sent after the deadline. Once the secret is out (`secretShownAtMs` in the parcel, or seen on chain), a claim is never held back: one server that answers is enough, a silent server or one that stands still does not delay the next fee step, and a second device goes on until the claim is deep in the chain. A server that got a claim and did not take it may have passed the secret on (`secretLeftAtMs`): until the other side's refund time Vase then sends the claims as if the secret was public. A second device that was paired once has no claim, no secret and not the coin: it finds the claim of the first device by the address of their lock (`findTheirLockClaim` in `src/cross-chain-rpc.js`), reads the secret in it, signs the same fee steps and raises them. Before, it did nothing, and with the first device closed the other side could take both coins. It asks Blockchair for that only when another server could not tell, because Blockchair wants a question for each transaction of an address (`findClaims` in `src/cross-chain-utxo.js`). **Which coin is claimed once the secret is out** is decided by `findClaimableCoins` there, for new and old swaps and for XPI too: a list of coins proves nothing then, because one server can lie or refuse a long list, a claim that waits takes its coin out of every list, and anyone can send a coin of the same amount and take it back before a block has it. So Vase claims every coin that the record, a server or a waiting claim names, each with its own fee steps (`offerEveryClaim` in `src/swap-sender.js`), and writes one down (`isTheirLockSure`) only when two servers show it in a block and it can be spent. Until then it searches again on every check. A mining reward needs that last part: whoever mines a block can pay its reward to the address of the lock, and nobody can spend it for 100 blocks (240 on Dogecoin), so a Vase that took it for the lock claimed nothing until the other side had both coins. For the same reason a lock of the user is not paid with a young mining reward while the user has other coins (`readUnripe` in `src/cross-chain-rpc.js`). A public secret is saved on the device that saw it, since the transaction that showed it can be replaced (`keepPublicSecret`). Until it is out, the secret stays on the device that started the swap, so the notice on any other device says that only the first one can finish it (`isSecretHere`). Vase can claim by itself only when the site sends the other side's key with the lock (`terms.counterpartySenderPubkeyHex`); without it the approval and the notice tell the user to go back to the site. The answer to a lock and to a status question carries `claimBeforeUnix`, until when Vase shows the secret, for the site to show.
- **The open Vase is not always the one that the swap needs:** For a swap whose keys are in another wallet, or whose coins are on another network, Vase says which one to open and until when, for new swaps and for those of before the update, and leaves the record alone (`swapNeedsAnother` in `src/cross-chain-rpc.js`). An older copy of a browser profile has the secret but does not know that the claim left: when it finds no lock to claim, it looks for that claim and raises its fee. Once the secret is public, full browser storage holds no claim back, nor the refund of a lock whose id changed (`noteParcel`). When the other side took the coins of a swap from before the update and Vase knows no lock to claim, it sends the user to the site (`takenNotice` in `src/open-swaps.js`) and keeps the swap open.
- **No lock of the other side is ever forgotten:** In a swap from before the update the other side can have several locks for one secret (a payment in parts, or a second lock that the site names), and each device of the user can know another one. `src/swap-locks.js` is the one place that says what is the same lock, adds one to a record and joins two copies (`mergeLegacyPair`). Whichever copy is newer, every lock stays, and so does the fact that the secret may be out. "Finished" counts only from a copy that knows every lock. A change that a full browser refuses is kept in memory while Vase is open (`persistLegacyPatch`). A forgotten claim stays at the lowest fee, and the other side takes the lock back.
- **Fixed fee steps (no fee server for claims or refunds):** Bitcoin uses `[3, 9, 27, 81, 243, 729, 2187]` sat/vB; Lotus, Bitcoin Cash, eCash, and Dogecoin use `[10x, 100x]` normal fee. No step exceeds half of the coin. The sender offers steps from lowest up, stops at the first step the node accepts or already has, and steps up after 2 blocks unmined (or 1 day of blocks for an uncontested initiator refund). Which step waits, and since which block, is on disk (`vase.crossChainFeeSteps.v1`, one entry per ladder, `feeSteps` in `src/swap-parcel.js`), because a reload or a second swap must not start the count again. The blocks count when two servers saw them. Those that only one server saw count once the time of so many blocks is over too: a server that lies about the height must not make the user pay half of the coin. A claim or refund of a swap from before the update goes up in the same way; `src/swap-legacy.js` takes its coin from the record, since a coin whose spend waits is in no list of unspent coins. A site that asks for the refund again and again (`lotus_htlcRefund`) gets the same pace (`refundStepBlocks` in `src/swap-policy.js`). When one server refuses a step while another one is silent, the silent one can take it a moment later, so the fee goes up by one step a minute and not through all steps at once (`isPartial`, `SILENT_SERVER_STEP_MS`).
- **Multi-server public infrastructure:** Each foreign chain queries at least two independent public HTTPS servers (`src/foreign-endpoints.js`, `createQuorumForeignChainClient` in `src/cross-chain-utxo.js`): Bitcoin (`mempool.space`, `blockstream.info`), Bitcoin Cash (`api.haskoin.com/bch`, `api.blockchair.com/bitcoin-cash`), eCash (`chronik.e.cash`, `chronik-native1.fabien.cash`, `chronik.pay2stay.com/xec` using binary `application/x-protobuf` via `@givelotus/chronik-client`), and Dogecoin (`api.blockcypher.com/v1/doge/main`, `api.blockchair.com/dogecoin`). Vase acts on what two servers say: a height, a depth or a spend counts when two of them reach it, so the third eCash server can stand still, lie or be silent and nothing waits for it (`ofTwo`). The same for the time of the chain: the later one of two servers counts, and of three the second latest (`clockOf`). When no two agree, Vase waits, says so, and retries automatically. BlockCypher answers 100 questions an hour without a key and Blockchair shuts out an address that asks too much, so `src/server-pace.js` asks each of them at most about 80 an hour: it uses an answer again until it is that question's turn (never longer than 30 minutes), and leaves a server alone for 10 minutes after "too many requests". A new question, a claim and a refund are always sent. Anybody can send dust to the address of a lock, so Vase reads the whole list of unspent coins page by page and not the history of the address, and asks a server by name for a coin that another server listed. BlockCypher gives only 20 outputs of a transaction unless it is asked for more, and 2,000 at most (checked on 2027-01-02): `getTx` reads all pages. Its `/full` history gives 50 transactions and can never show the rest of a block that has more, so the history is read by coin, 2,000 at a time (`readBlockcypherRefs`, checked on 2027-01-01). The BlockCypher of `tests/l2-regtest-harness.mjs` cuts in the same way.
- **A swap paid with coins that wait:** On Bitcoin and Dogecoin a higher fee replaces the claim or refund that waits, and with it every transaction that spends its coins. So the coins of a waiting claim or refund pay a new lock only when no others are enough, and the approval says then that the swap may never start (`chooseLockCoins`, `isPaidByWaitingSwap`). The same counts for the change of a lock that such a coin pays, and so on, until a block has the claim or refund (`readReplaceable`). Two swaps that are approved at the same moment do not spend the same coin: the second one looks again every 2 seconds, for a minute at most, until the servers show the lock of the first. Vase refuses nobody here.
- **An approval that was left open is asked again** when what it said is worse by the time of the answer: not enough time any more, a higher fee, or coins that wait (`readLockTerms`).
- **Paid, and the other side is away:** Once the claim is deep in the chain Vase no longer asks to be kept open. It says that the user has the coins, and from when it can take the user's own coins back too (`claimDeepAtMs`).
- **When Vase forgets a swap:** when every coin in it is spent deeply, or after one year when nothing of the user is in it any more. A lock with a refund date further away is kept.
- **Three numbers awaiting owner confirmation (`UNCONFIRMED_SWAP_POLICY` in `src/swap-policy.js`):** counterparty refund window `24 hours`, secret reveal cutoff `6 hours` before `TB`, and max fee share `1/2` of a coin capped at `2,187 sat/vB` on Bitcoin or `100x` normal fee elsewhere.
- **Tests:** in `npm test`: `tests/cross-chain-l2-redesign.test.js`, `tests/cross-chain-utxo.test.js` (chain clients, approval, notices, swaps from before the update) and `tests/server-pace.test.js`. Against real nodes, with `npm run test:cross-chain-regtest` (needs Docker and `lotusd`): `tests/cross-chain-l2-regtest.test.mjs` (all five chains), `tests/cross-chain-l2-attacks-regtest.test.mjs` (a trader or server that tries to get both coins; every theft has to be mined to count), `tests/cross-chain-l2-servers-regtest.test.mjs` (public servers with their real page sizes and limits), `tests/cross-chain-l2-three-servers-regtest.test.mjs` (eCash, with one of its three servers standing still or telling a wrong time), `tests/cross-chain-l2-waiting-regtest.test.mjs` (a claim, a refund or an approval that waits: second device, next swap, user away) and `tests/cross-chain-l2-coins-regtest.test.mjs` (which coin is the lock: dust, a decoy, a server that lies; and which coins pay the next lock), `tests/cross-chain-l2-lost-answer-regtest.test.mjs` (a lock that the servers refuse or do not answer, and a user with many small coins), `tests/cross-chain-l2-sleep-regtest.test.mjs` (a computer that sleeps at each point between the look at the clock and the sending), `tests/cross-chain-l2-other-vase-regtest.test.mjs` (the open Vase is not the one that the swap needs: another wallet or network, a full browser, an older copy of the profile), `tests/cross-chain-l2-two-locks-regtest.test.mjs` (several locks of the other side, and two devices that each know another one). All ten use `tests/l2-regtest-harness.mjs`.

Exercise both flows against the hosted demo page at [`merchant.html`](merchant.html) (`https://wallet.lotus.net/merchant.html`).

For the isolated local regtest lab, open the [Browser Connect check](http://127.0.0.1:4181/connect.html) and select **Check wallet connection**. The page uses the regtest capture supplied at build time when one is configured. The default build uses the active regtest entry in the [network profile registry](../../docs/lotus/network-profiles/v1.json).

After the page discovers the extension, it reads the profile from the loopback gateway. RPC configuration and genesis must match the selected regtest profile, and peer networking must be disabled. The capture provides the expected block-1 checkpoint in captured builds. For the default build, the operator supplies the checkpoint to the gateway. The native and Explorer status endpoints must both be ready on the same RPC tip and report the configured signing domain and index profile. The page displays a diagnostic if the gateway fails these checks.

When the local regtest identity matches, the page displays `NATIVE_INTENT_UNAVAILABLE`. Run `node tests/connect-browser.mjs` with the local gateway and unpacked extension to verify the connection. The `--fixture-gateway` mode provides synthetic node responses to the same page and extension.

To check the downloadable Chromium extension against a local fixture, run
`npm run build:live` without the hosted flags, then run
`node tests/extension-local-browser.mjs`. The test uses the package in
`dist-live/downloads`, checks that the wallet opens on the verified block-one
checkpoint, and approves a challenge from a local test page using a disposable
wallet. The fixture supplies the gateway data and keeps the wallet in a fresh
browser profile.

### Hosted Lotus testnet wallet and extension packaging

The hosted wallet uses the commissioned testnet profile (`lotus-testnet`). Its `GET /node-profile` endpoint advertises `"walletPayments": true`, the chain the gateway verified against its node, and `txpi1…` addresses for that profile.

With `VITE_VASE_HOSTED_TESTNET=1` and `VITE_VASE_HOSTED_PAYMENTS=1`, set `VITE_VASE_TESTNET_REVIEW_PROFILE` to the active, owner-approved and release-eligible testnet entry in `docs/lotus/network-profiles/v1.json` (`active_profiles.testnet`, currently `lotus-testnet`). Both the build and the gateway reject the provisional review registry in hosted mode. The hosted build includes full wallet setup, encrypted vault backup/recovery, signing, and broadcast, and serves the downloadable Chrome, Firefox, and Safari MV3 `browser-connect/1` extensions at `/downloads/vase-{chromium,firefox,safari}.zip`.

No chain identity is compiled into the bundle or the image. The registry row supplies the network facts (network name, `txpi` prefix, transaction version, signing chain id). The chain instance is named at runtime by the gateway's environment: `VASE_TESTNET_CHECKPOINT` (block 1), `VASE_GENESIS_CHRONIK`, `VASE_GENESIS_RPC` and `VASE_INDEX_PROFILE`, all in Chronik wire byte order for this profile; unset genesis and index values fall back to the registry row. The gateway proves those values against its node before `/node-profile` answers, and publishes them there as `expectedCheckpoint` and `expectedIdentity`. The browser adopts the chain its own gateway reports and still refuses when the gateway fails or its observations disagree with what it reports. After a testnet reset, change the gateway's environment and restart it; no rebuild is needed. Stored wallets are keyed by block-1 checkpoint, so a wallet from the earlier chain stays in the browser untouched and the new chain gets a separate record.

The peer-testnet gateway uses the native Chronik explorer API. It reads block zero and block one in a single indexed snapshot and compares both with the pinned daemon identity and current RPC tip. The private regtest wallet reads its balance and history through the native API. Pending transaction lookup and broadcast still use the qualified compatibility routes.

The staged reset testnet node uses `testnet.lotus.net` as its first peer and learns other peers from it. Operators can specify a known reset peer with `-addnode=<peer>`, including on earlier builds that lack the default. The gateway's peer-enabled check requires at least one active connection in addition to the verified chain and checkpoint.

Run `npm run test:mining` with Chrome and WebGPU, `VASE_RPC_PORT` and `VASE_REGTEST_COOKIE` against a disposable regtest node with `-networkactive=0`, `-miningpool=1`, a valid `-pooladdress` and at least two blocks. The test uses RPC for the wallet tip and simulates a temporary job refusal and a rate limit. It then submits real shares over HTTP as JSON and as query fields, which can advance the regtest chain.

For hosted browser mining, set `VASE_MINING_POOL_URL` (or build-time `VITE_VASE_MINING_POOL_URL`) to the node's public HTTPS pool origin. Vase connects directly from the browser to the node's native `/pool/stats`, `/pool/jobs`, and `/pool/submit` endpoints (with node-enforced CORS and per-peer rate limiting); there is no mining proxy in Vase. The gateway advertises `miningPoolUrl` on `/node-profile` and adds that origin to `connect-src` in its Content Security Policy.

For a minimal zero-permission toolbar launcher (without `browser-connect/1` signing), run `node scripts/package-live-launcher.mjs --hosted-launcher` with `--chromium` (Chrome and Brave), `--firefox`, or `--safari`. Each run generates an unpacked extension and a reproducible `artifacts/vase-<browser>-hosted-launcher.zip` whose popup opens `https://wallet.lotus.net/` in a new tab. To test the Firefox toolbar launcher and its destination, run `node tests/testnet-firefox-launcher.mjs --hosted-launcher` with geckodriver as described below.

### Networks: testnet and mainnet

A hosted wallet offers the networks its gateway turns on with `VASE_NETWORKS`
(comma-separated names; unset means `testnet`). The gateway publishes the
setting in the page it serves. The extension and the desktop app carry their
own page and offer both. The list of networks, and what each one fixes, is
[`src/networks.js`](src/networks.js).

| Network | Wallet paths | Gateway node setting | Chain identity |
| --- | --- | --- | --- |
| testnet | `/node-profile`, `/api/v1/chronik/…` | `VASE_CHRONIK_ORIGIN` and the testnet settings | whatever its node reports, since a testnet is reset from time to time |
| mainnet | `/mainnet/node-profile`, `/mainnet/api/v1/chronik/…` | `VASE_MAINNET_CHRONIK_ORIGIN`, the origin of the mainnet node's Chronik, such as `http://10.0.0.1:19445` | genesis and signing chain from [the network registry](../../docs/lotus/network-profiles/v1.json), with the genesis block as the wallet's checkpoint; the index profile read from the node |

Mainnet is the network a new visitor starts on, from the first load, in the
hosted wallet, the extension and the desktop app alike. The page decides this
before it asks any node, so it holds when the node is slow or cannot be
reached. A browser starts on testnet instead only when:

- the person chose testnet (`vase.network` in local storage), or
- it holds a wallet that has never been used on mainnet. Until 2026-12-29 the
  wallet started on testnet, and stored mainnet as the choice by itself the
  first time it saw mainnet's node answer (marked by `vase.network.opened`).
  `settleNetworkChoice` in [`src/networks.js`](src/networks.js) puts such a
  wallet's choice back to testnet and removes the mark, once.

The first wallet opened in a browser with no stored choice stores the network
of the page it was opened on.

The gateway serves mainnet while its mainnet node answers and its genesis is
the one in the registry (`mainnetNode` in
[`scripts/chronik-node.mjs`](scripts/chronik-node.mjs)). The genesis block is
the checkpoint mainnet wallets are pinned to and file their state under; on
testnet it is still block 1. The genesis already names the chain, so a
replaced block 1 is an ordinary reorganisation. If the chain ever forks, its
chain id changes instead.

While no node is set, the node cannot be reached or it is on another genesis,
every path under `/mainnet` answers 503, the update socket included. Update
sockets that were already open are closed within five seconds. A broadcast is
checked against the node every time and answers 503 when that check fails.

A value of `VASE_MAINNET_CHRONIK_ORIGIN` that is not an origin (a path, a
query, another scheme; one trailing slash is accepted) is logged once at start
and treated as unset. Testnet starts either way.

Each gateway process reuses its answer to "can mainnet be served" for five
seconds, yes or no, and shares nothing between replicas, so replicas can
disagree for a few seconds.

A page serves the network it loaded on until it is loaded again. Nothing
switches network in place and nothing reloads by itself. Choosing a network
from either menu stores the choice; the page loads again only if it is on
another network. Both menus are disabled while anything is in progress: a
send, an account action, a site request, a Rain or a gift.

One page, one chain. [`src/live-wallet.js`](src/live-wallet.js) exports the
chain of the network the page loaded on, and the wallet, the recipient field,
Rain, gifts, handles and coupons are all given that object. A mainnet chain is
made in one place,
[`src/lotus-wallet/mainnet-chain.js`](src/lotus-wallet/mainnet-chain.js),
which is what gives it `xpi` addresses.

A request is answered only by a page loaded on the request's network:

- A site request (sign-in addresses, message signing, a payment) reaches the
  page after it has loaded, so the request's chains are also written in the
  address of the page that answers it: `#chains=` followed by CAIP-2 chains
  or signing chains, comma separated, in the site's order. The connect client
  ([`auth-client.ts`](../../sdk/typescript/browser-connect/src/auth-client.ts))
  writes a sign-in's `requestedChains` into the `/connect` popup address. The
  extension ([`extension/background.js`](extension/background.js)) has the
  whole request before it opens its approval or silent page, and writes the
  chains a sign-in asks for or the one chain any other request names (by
  CAIP-2, signing chain, network name or address).
  [`src/link-network.js`](src/link-network.js) reads them, and the page loads
  on the first of those networks this wallet offers. The stored choice is not
  read and not changed.
- A request for a network the page is not on is refused as an unsupported
  network, such as from a popup opened by a site with the earlier connect code
  (no chains in the address, so the page loads on the stored choice). A sign-in that asks for an address on another
  Lotus network is refused with that answer before the person is asked;
  earlier it was approved and returned no address.
- A one-time link that names a network (a `/send` link by its address or
  chain, an `/auth` link by its chains, a long gift link by name) loads the
  page on that network, without changing the stored choice.
  [`src/link-network.js`](src/link-network.js) reads this before the link is
  stripped from the address. A short gift link (`/c/<id>`) and a `#pay=`
  request keep their network where the page cannot read it before loading;
  they are refused on the wrong network.

If the page is on mainnet and the gateway cannot serve it, a page with
no earlier mainnet record asks four times over about five seconds (another
replica may answer) and then shows "Lotus mainnet can't be reached right
now." with Retry and "Use testnet". It does not reload by itself.

On mainnet the wallet turns off the links to free test XPI. The
payment request inbox is addressed by keys that are the same on every
network, so one inbox holds items for all of them: a page takes only the
items whose address is on its own network and leaves the rest on the server.

What a wallet trusts when it accepts mainnet: the genesis and the signing
chain are compiled in from the registry and must match, and the checkpoint the
gateway reports must be that genesis at height 0. The Chronik index profile is
taken from the wallet's own gateway, which read it from its node after
checking that node against the same genesis and signing chain. The browser
does not check proof of work.

Wallet state is filed under each chain's checkpoint (the genesis block on
mainnet, block 1 on testnet), and every node request goes
to the path of the network in use, so the two networks never share balances,
history or a signing chain.
[`tests/mainnet-opening.test.js`](tests/mainnet-opening.test.js) runs the
whole sequence against a stand-in node.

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

The separate [Vase live lab](http://127.0.0.1:4181/) runs the pinned Frank `LotusWallet`, its Chronik adapter and Nakamoto signing in the browser. It uses a fresh disposable browser-generated seed and a confirmed-coin wallet. The live wallet reads the fee rate its node publishes on `GET /status` and prices each payment at the fee the node asks for that transaction; without a published rate it does not send. The ordinary fixture uses the Dart wallet's separate 1,000-atoms-per-byte policy.

Use a disposable Lotus node with peer networking disabled, RPC bound to loopback port 42457 and Chronik to loopback port 42458. Mine one block locally if the node is at genesis, and obtain the hash of block 1 with `lotus-cli` against that isolated datadir. Run the following from this directory with the node's own RPC cookie file and that expected block hash.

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

### Run Vase Web against a captured regtest chain

Use the `candidate.json` from `sdk/tools/capture_regtest_checkpoint.mjs` in the same build and preview environment. Start the isolated node with the captured genesis and block 1, peer networking disabled, and RPC and Chronik listening on loopback. Use the capture's data directory or recreate its first block exactly. The preview checks the running node against the capture, and the browser verifies those same pins before opening wallet storage.

```sh
export VASE_REGTEST_PROFILE="$(cat /path/to/candidate.json)"
export VASE_REGTEST_COOKIE=/path/to/disposable/regtest/.cookie
npm run build:live
npm run preview:live
```

The wallet is available at `http://127.0.0.1:4181/`. Set `VASE_RPC_PORT` and `VASE_CHRONIK_PORT` at preview time if the isolated node uses different ports. For a different capture, rebuild and restart with that file.

To use the same capture in the Chromium extension, run `node scripts/package-extensions.mjs` with the capture and gateway port in that environment. Unzip `dist-live/downloads/vase-chromium.zip` into a fresh directory and use **Load unpacked** in Chromium's extension settings. Copy the installed ID from that page and set `VASE_REGTEST_EXTENSION_ORIGIN=chrome-extension://<installed-id>` before starting or restarting the preview. The package can send to a local regtest address from its wallet screen. It accepts site sign-in requests only from the configured loopback site.

### Checkout payment links

Link to `/send?to=<Lotus-address>&amount=<decimal-XPI>&return=<encoded-receipt-url>` on the live wallet origin. A payment always requires an explicit confirmation after the wallet opens. Omitting `return` keeps the wallet receipt open after sending. If the shop receipt cannot load after the payment was sent, use Browser Back and unlock Vase to find the payment. In the Send form, paste `lotus:<address>?amount=<decimal-XPI>` into the recipient field to fill the address and exact amount. Pasting `lotus:<address>` fills only the address. The live QR scanner accepts both forms.

Set `VITE_VASE_PAYMENT_RETURN_ORIGINS` at build time to a comma-separated list of exact origins, such as `https://shop.example`. A return must use a listed HTTPS origin and `/r/<token>`, where the token is 32 bytes in canonical unpadded base64url encoding. Literal `http://localhost` origins can be listed for loopback development. Use a status-only receipt URL for the wallet return. Keep any capability that reveals purchased codes in checkout. Configure the reverse proxy to omit query strings from access logs for `/send`. The wallet serves this route without cache or referrer data and discards the query from its address bar.

For the isolated browser suite, include `http://localhost:4187` in `VITE_VASE_PAYMENT_RETURN_ORIGINS`, build and serve the wallet, then run `npm run test:intent` with the same regtest environment. The test uses a separate local shop fixture on port 4187. Set `VASE_INTENT_RETURN_PORT` and the corresponding allowed origin if that port is already in use.

Run every browser test that needs no node. Several run at a
time, so a test must not send requests to an address where another one's server
listens. One that takes longer than 10 minutes is stopped with all it started, and
fails. CI runs them too. Add a new one to
[`tests/run-browsers.mjs`](tests/run-browsers.mjs):

```sh
npx playwright install chromium webkit   # once
npm run test:browsers
```

To run one alone, first build with the return site the checkout test uses:

```sh
VITE_VASE_PAYMENT_RETURN_ORIGINS=http://localhost:42733 npm run build:live
npm run test:nav         # phone navigation and the More screens
npm run test:responsive  # balance refresh, Send, Receive and a checkout link
```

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

## Payments from several wallets

In the merged view one payment can spend coins of every wallet on the account. `LotusWallet.sendMultiSeed` in `src/lotus-wallet/wallet.ts` reads all of them again, holds all their locks, and stores the whole payment in every wallet that gives a coin or takes the change. That is why any of them, opened alone, holds the coins back, shows the amount and fee, and can finish a payment that was interrupted. When the network turns the payment down, the first wallet to learn it removes the record from the others, so none of them sends it later. `mergeWalletHistories` in `src/multi-wallet.js` turns the records into one Ledger row. **Sweep to default** sends the most a payment can carry (`planMaxSend`) and repeats until nothing worth its fee is left.

Tests: `tests/multi-wallet-payments.test.js` uses real wallets on an in-memory chain. `node tests/multi-wallet-browser.mjs` runs the built app with funded test wallets; set `ENGINE=webkit` for WebKit.

## Funds that expire

Every coin on Lotus has an expiry date. After it, anyone can claim the coin. The wallet keeps its
keys only while it is open and unlocked, so that is when it acts: after each sync it asks
`planCoinRenewal` (`@givelotus/lotus-wallet/expiry`, the one place the rule lives) which coins are
ageing and sends them back to a new address of its own, as one coin. Nothing is asked of the
person. They are told what happened: a quiet line after a routine refresh, a warning when funds
were close to or past their date, and a plain statement when funds are gone, are too small to be
worth refreshing, or are tokens, which the wallet does not refresh. A coin of value 0, which anyone
can send as a copy of a token, holds nothing and is never mentioned. The locked screen says when
funds need refreshing and asks for an unlock; it stores two dates and nothing else.

All of that wording is in `src/coin-expiry.js`. This wallet has no translation catalogue, so the
sentences are English only, like the rest of its interface.

`npm test` covers the wallet's part with a stub node (`tests/coin-renewal.test.js`).
`npm run test:coin-renewal` runs the wallet engine against a disposable regtest node, where coins
live 1,000 blocks: set `VASE_RPC_PORT`, `VASE_CHRONIK_PORT` and `VASE_REGTEST_COOKIE` as for the
live lab.
