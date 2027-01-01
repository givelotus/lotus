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
| Consent | One pending request per tab, one decision on the extension approval surface and a 90-second lifetime. Decline, closing the window, navigating away or expiry ends the request. |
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

The approval screen of a contract call never repeats what the page says as if Vase said it. The title comes from `deriveContractCallActionSummary` and the lines under it from `deriveContractCallTerms`, both in the wallet SDK (`sdk/typescript/browser-connect/src/protocol.ts`, and the same rules in `sdk/dart/lib/src/v2/lotus_connect.dart` for the phone). They read only the checked contract and transaction: the price and the token of an order, the prices and times of an auction, the least step between bids, the ID of the NFT of a bid, coins that a cancel leaves for sale in the order, coins that stay in a contract Vase does not know (the page chooses its new state, so it may obey somebody else from then on), coins that go to someone else or to another contract when the title does not name the whole price (a title that starts with "Receive" names only the user's part, and the title of a trade or a cancel names only what the user pays and gets, so the line is there when others get more than the user pays), new tokens that the user does not get, coins of a contract that takes a signature for one output only (sighash mode 2: the site can send the rest elsewhere after the approval, so no title promises them and they count against a session budget), and anything that the transaction destroys (every token of every input, of a contract or of the user, that no output holds). Without these lines a page can show one price and lock the coins at another. The memo of the page is marked as a note from the site. The order number of the page, the name of a session budget and the name that a site gives itself are marked in the same way and are never a heading. On the phone they stand in quotes, on one line, through `quoteForeignName`, and so does the address that an unverified site claims. The comments in the source of a contract change no byte of its script, so Details marks them as the words of its author. The node does not know the names of tokens, so the page sends a proof of each (`tokenMetadata`, checked by `verifyCryptographicTokenMetadataBundle`). The maker of a token chooses its name, so every name goes through `disambiguateTokenLabel`: only one plain word, with a number behind it or not (`WK`, `Art #1`), stands in a sentence as it is. Every other name is put in quotes with its token ID, because no list of words catches a name like "hold until you cancel". Any quote inside a name becomes `'`: a name that closes the wallet's own quote could write a forged token ID or price behind it. An auction contract calls any token an NFT and sells one atom of it, so the screen says "NFT" only if the token's own proof does, and otherwise names the amount: "Bid 50 XPI on 0.0001 WK". Both wallets are tested against `sdk/typescript/browser-connect/vectors/contract-approval-display.json`; change a rule there first. Vase does not refuse a call because it pays someone else: a draw, a settlement or a shared cancel does that (owner's decision, 2027-01-01). It names the amount, without a warning, and the amount counts against a session budget, so a call over the budget or with tokens for others is asked, never sent silently.

Cross-chain swaps finish without the page. When the other side takes the user's locked coins, the secret is on that chain, and `refundExpiredSwaps` in `src/cross-chain-rpc.js` claims the user's side with it; if nobody takes them, it refunds. `OpenSwaps.vue` runs it at the unlock and then once a minute. That component is next to every page of an unlocked Vase, also the question of a site in a window of its own, and waits for no wallet refresh, because the notice and the check must never go away while a swap is open. It opens the Lotus wallet only for swaps that have a Lotus side. It needs the seed, so it runs only while Vase is open and unlocked: the approval screen tells the user when to open Vase. Until our claim or refund is in a block the other side can still take both coins, so `openSwapNotice` (`src/open-swaps.js`) says there and on the lock screen that Vase must stay open, a window that a site opened does not close itself, and a refund counts as done only when it is mined. The user who started a swap claims on the site: until then Vase does not know the lock of the other side, and the notice says so. With several open swaps the notice names one time that is right for all of them, and it never names a time after which Vase itself refuses the claim. If the site did not give the refund time of the other side (`responderRefundTimeUnix`), the notice names no time: the refund time of the user is days too late for a claim. Each pair of chains is checked by itself, so a server that never comes to an end holds up only its own swaps. Inside a swap it holds up only what needs it (`endsInTime` in `src/cross-chain-rpc.js`): after a minute Vase goes on with the claims on the other chains and with our own refund, and says that a server is slow. A check waits one minute for the Lotus wallet, but a slow opening goes on and a later check uses it. A request of the open wallet ends after a minute (`fetchInTime` in `OpenSwaps.vue`): the check of a swap never starts twice at once, so one request that got no answer would end the checks of that swap until Vase is opened again. The request is ended, not only left behind, because an answer that comes late must not send a lock after its refund time. Vase is built for Safari 16.4, Chrome 111 and Firefox 114 and later (the default of Vite), so the check may use only what those have: without `AbortSignal.any`, which came later, every request of the wallet failed and no lock was taken back (`src/any-signal.js`; the linter refuses the other one). The check may not depend on a clock that only goes forward: the clock of a computer can be put back. Nothing may stand between a public secret and the claim: not a failed save, a stalled server, another swap, or an unusual way to push the secret. The public secret does not show who got the coins: the other side can put it in the refund of their own lock. So a spend of their lock whose lock time reaches their refund time is their refund, whatever else is in it (`isTheirRefund` in `src/cross-chain-utxo.js`). Never use that rule for our own lock: there the other side writes the claim and picks its lock time, and the secret always counts. The user who started the swap is in the same danger from the moment their claim is sent, so that claim is sent again until it is mined. The refund of the other side stops our claim only when it is in a block: while it waits in the mempool, Vase sends the claim, and pays more than the refund if a Bitcoin node asks for that (a Lotus node keeps the first one). The secret that Vase saw, or that a site gave with a claim, stays in the record (`publicPreimageHex`), in both roles, because the server that showed it can be down later, and the first claim can get lost. A claim with the secret of the other side has no window and needs no depth: they can take the user's coins already, so a late claim can only win. A reorg can put the claim of the other side in the place of our mined refund: then the swap is open again, also when the server fails to return the raw spending transaction (whenever the spend txid differs from our saved `refundTxid`, Vase reopens the swap and warns instead of staying silent on `refunded`). That we have the other coins does not mean that ours are gone: a site can give the secret before the other side takes our lock, their claim can be dropped, and with two locks of ours for the same secret they can take only one. So a user who answered has a finished swap only when our own lock is gone too (`isOwnLockLeft`): until then the swap is `responder_locked` with a `claimTxid`, and Vase refunds the lock at its refund time. The same holds for the user who started the swap, and while the server of our own lock is down: the swap is `claimed` then, but `ownLockLeft` in the record keeps it open (`isOwnLockOpen` in `src/swap-locks.js`) until Vase sees in a block what became of our lock. The notice says until then when to open Vase, because a user who closes it when the notice is gone would leave the coins in the lock, and the copy in the account never leaves such a swap out. Once Vase saw their claim in a block (`ourLockTaken`), a server that shows our lock unspent is probably behind: then the swap stays finished until the refund time, and only from then on Vase tries the refund. The other side can have more than one lock for the same secret: a payment in parts, or a small lock that a site names. Vase never chooses between them: `counterparty` is the first one that it knew, `moreLocks` has the others, each with the progress of its own claim (`src/swap-locks.js`), and the swap is `claimed` only when each of them is claimed or gone. When the copies of two devices meet, the locks of both stay, and so does what is never undone: that the secret is public, and that our claim may be out (`withLocksOf`). A copy that knows fewer locks never ends the swap, also when it is newer. A page can ask for the claim of a lock with another secret under the id of a swap. Vase claims it and leaves the swap as it is: another secret in the place of the real one would stop our claim and our refund. The same holds when the page asked before the swap had a lock, and the user answered later: a record without a lock never takes the place of one that has it (`savePendingSwap`). When the browser storage is full, Vase works with the update that it could not save for as long as it is open. That the other side took our lock never means that we were paid. A device whose copy is from before the claim of the user does not know the lock of the other side: it keeps the swap open (`counterpartyClaimTxid` without `counterparty`) and tells the user to claim on the site. When the other side took both coins, there is no notice of an open swap any more: Vase cannot finish it. The claim on the site gives Vase the terms, and the check finishes the swap from there, also when the claim window is over or the lock is spent already. A lock can be mined under another txid than the saved one (a changed signature, a reorg), so a lock that is gone under its txid is looked up by its address and exact amount. One transaction can pay the lock more than once, too. So a txid that a site gives without the number of the output names no lock, and never means output 0; a number without a txid names none either (`normalizeCounterpartyTerms`). Several coins can match. For our own lock, a spend that shows the secret counts first. For the lock of the other side, a coin that is still there counts first: the claim of one of two equal locks says nothing about the other one. The server of our own lock can start again from an older state and show the lock unspent: once Vase saw the secret, it claims anyway. One lock of the other side pays only once, but its secret opens every lock of the user with the same hash: a site can name it in two swaps, and the other side then takes both locks of the user. The secret can also be that of the user, who started one of the two swaps: Vase does not know the lock that pays for that one before the user claims. So when the site names no lock, Vase takes one that does not pay for another swap yet, and the approval of every lock says what the user locked for the same secret already, unless Vase knows that another lock pays for it (`lockWhenAgreed` in `src/cross-chain-rpc.js`). A lock that Vase took back counts for that until its refund is as deep in the chain as `meetsHtlcConfirmationDepth` asks (6 blocks on Bitcoin and Lotus): a reorg of the last block can put the claim of the other side in the place of the refund (`readFinalRefunds`). It does not refuse: the user decides. If another answer for the same secret came while the question was open, Vase asks again. Before the user locks or shows their secret, `verifyCounterpartyLockOnOwnConnection` checks that the lock of the other side can really be claimed until their refund time. Coins straight out of a mined block cannot be spent for 100 blocks (240 on Dogecoin), so Vase asks to try again after that. An old XPI coin expires, and from then on anyone can take it without a signature (`docs/lotus/client-changes-testnet-reset.md`), so its expiry must come at least a twenty-fourth of the shortest coin life (15 days on mainnet) after their refund time; a new lock lives a year. Once the secret is out neither check applies: the claim is sent until a block takes it. When the user's own XPI lock can expire before their refund time, the approval says until when it is safe. `tests/cross-chain-swap-security-regtest.test.mjs` mines each of these thefts (`npm run test:cross-chain-regtest`). The encrypted copy of the wallet state (`src/device-pairing.js`) carries the whole swap record, with the terms of the other side's lock, so any device of the user can finish it. When space runs out, swaps with locked money come before everything else in it (`encodeWithSwaps`): finished swaps stay out first, then the oldest payment notes, and at last the coins of the locks (`lockInputs`), which only a lock that never came needs. That copy is sent before the approval window closes, and again when a wallet with open swaps is opened. An older copy never replaces a newer record of a swap, not even when the user switches wallets, because it may be from before the lock. The keys of a swap are in one wallet, on one network: opened with another, Vase names the wallet or network to open. A claim shows the secret of the user who started the swap, so one that never went out is sent only for a lock that is deep enough (`claimMayBeOut` in the record means that nobody knows whether it went out).

The two chains of a swap have two clocks, and they do not go together. A chain with slow blocks falls behind, and then the other side can take their coins back before the refund time of the user comes, and then the user's coins with the secret. The deadlines of the SDK allow only for the usual difference. So before the user answers a swap, `checkTheirLock` in `src/cross-chain-rpc.js` reads both clocks, and the approval warns when the time between the two refund dates is too short for the difference (`clockLagSeconds`). Vase does not refuse such a lock. A question can also stay open for hours. So after the user agrees, Vase checks the lock of the other side and the clocks again before it signs a lock, or a claim that shows the secret, and asks again when a chain fell behind meanwhile. When a chain stops after the answer, a lock that is in a block cannot be helped: only more time between the two dates covers that. A lock that no block has can be. `mayStillLock` sends a lost XPI lock again only while both clocks leave enough time, and never when a server does not tell the time. `readIsTooLate` takes the coins of a lost lock back as soon as the clock of the other chain leaves too little time for both a claim of the user and the blocks of that return, however far behind the clock of our own lock is.

Each question of a site opens a window of its own, and windows share only the browser storage. A variable in `src/cross-chain-rpc.js` knows nothing of an answer in another window, and between an answer and its saved lock the Lotus wallet reads the network for seconds. So Vase compares the ledger with what the user agreed to when it saves the lock, just before the lock goes out (`assertAgreed`). If another answer came first, nothing is sent: Vase looks again, takes another lock of the other side if there is one, and asks again when the user must know more. A swap that got its lock in another window gets no second one, because the record has room for one and Vase would never take the other back. The coins of a BTC lock are read again after the answer, too: another payment can have spent them while the question was open. The fee rate stays the one that the user saw, and Vase asks again when the other coins make the fee higher.

A lock of the user that never gets into a block is not harmless: the other side can keep a copy, wait until their own coins are back, and then mine it with their claim. So Vase saves every coin of its lock (`lockInputs`), and once the refund time is over, or the other side has their own coins back or can soon have them, and the lock is not on the chain, coins of it go back to the user (`takeBackLockThatNeverCame` in `src/cross-chain-rpc.js`): the fewest that pay the fee, or, when all of them cannot, those that come nearest (`planLockInputReturn`), because one spent coin is enough to stop the lock. Coins that are in a block come first: the other side can have sent the user a coin that never gets mined, and mine it later together with the lock. The other coins of the user follow when the first ones cannot pay what a block asks for. A coin can also be the change of another swap lock that never came either: then the coins of that lock go back. The same goes for any other transaction that the lock comes after and that is in no block: a payment of the user, a refund of another swap, or a payment to the user. Before Vase sends a lock it saves what each of them spends (`lockParents`, at most 20 coins for each one), because later no server and no other device of the user knows them any more. A free coin among those that is the user's own goes back to the user. One that is spent in a block in another way means that the lock can never come, and the swap is `refunded`. What these coins do decides whether the lock came, never what is at the address of the lock: anyone can send a coin of the same amount there, or so many that the server lists none. The coins at the user's own address that pay for a BTC, BCH, XEC or DOGE lock also come from the whole address history when the list of the server is refused or too short (`getFundingUtxos` in `src/cross-chain-utxo.js`). That history has two lists on an Esplora server: the first page of mempool.space has 50 transactions, those that wait first, so 50 small payments that wait hide every mined one. `readAddressOutputs` reads the mined ones from `/txs/chain`. The swap is `refunded` only when the return is in a block; before that nothing is taken back, because the lock can still come. Until the refund time, and only while the other side cannot take their own coins back before that by the clock of their chain, the check of the swaps lets the Lotus wallet send an XPI lock again (`resendSwapLock`). The wallet never does that by itself, as it does with every other payment (`finishPending` in `src/lotus-wallet/wallet.ts`): a Vase that is opened after the other side has their coins back would hand them the user's coins too. A claim or refund that the node refuses because its fee is too low goes out again with twice the fee (`sendWithEnoughFee`): the fee page of a server can be down. The lock itself can wait in the mempool with a fee that is too low by now, and a miner takes a refund only together with the lock. So a refund, a claim and the return of a coin pay the fee rate for everything that they come after and that is in no block yet (`waitingVbytes` in `src/cross-chain-utxo.js`). Fees can also go up after a claim, a refund or a return was sent, and until a block has it the other side can put their own transaction in its place, or mine the old lock. So Vase looks at it again at every check of the swaps (`raiseWaitingFee` in `src/cross-chain-rpc.js`): it pays the higher fee rate of now, or twice what it paid when three blocks came without it (`waitingSince` in the saved swap keeps the block height, also over a reload). For that these transactions allow a replacement (sequence `0xfffffffd`); the lock itself does not. It finds the transaction that waits by what spends the coin, never by a txid that it saved: the answer of the server can have got lost, or another device of the user sent it. When the coins of a lock that never came wait in the lock of another swap, its change goes back to the user with a fee that pays for both (`followOwnCoin`), so that a block takes that lock and the lost one can never come. Without change that is worth that fee the coins themselves go back in its place, and the other swap does not happen: only one of the two locks can be saved. No choice of coins is final (`bringBack`): each time the fee has to go up, Vase looks again at all of them, because a small coin can be worth less than the fee that a block asks for, and the fee page can say too little. The first fee is never above the highest fee of the chain (`maxFeeSats`), so a wrong fee page costs little, nor above half of the coin. Above the highest fee Vase goes only when the chain itself shows that it is too low: up to half of the coin when blocks come without the transaction, and up to all but the dust when the node refuses less, when the transaction of the other side waits in the place of ours, or when the other side can take the coin within a day (`raiseWaitingFee`): a coin that they take is worth nothing to the user. In the last three hours before that, by the clock of the chain, steps of three blocks come too late: then Vase believes the fee page, up to half of the coin (`feeNow`). The return of a lock that never came can save only that lock, so the same bounds count from the amount of the lock, not from its coins (`planLockInputReturn`): a small lock can have a big coin, and without this the return of 20,000 sats cost 999,454. The approval of a lock shows the fee of the coins that it really spends (`planHtlcLock`). It also shows what the claim costs at the fees of now, and warns when the claim or the refund costs more than half of the coins, or when they are too few to ever move (`costOf` in `src/cross-chain-rpc.js`, `foreignMoveCost` and `lotusMoveCost` in `src/cross-chain-utxo.js`): below about 690 sats, or 0.0265 XPI for a claim, no fee leaves a payment that a node takes, so the other side would get the user's coins for nothing. It is a warning, not a limit. For the user who starts, the page has to name the amount (`counterpartyAmountAtoms`). A coin that cannot pay the rounded size that Vase uses for its fees pays for the real size (`realVbytes` in `computeForeignHtlcFee`), because a node takes that: with the rounded size Vase never claimed a lock of 700 sats, and the other side took both coins. That also goes for a refund when the other side has their own coins back and their late claim waits. On Lotus nothing that waits can be replaced, and the node says what it asks for: Vase pays that, however high it is while blocks are full, because a claim that never goes out loses the whole coin. The return of a lost XPI lock waits instead for as long as it costs more than the lock is worth (`takeBackSwapLock`). The Lotus wallet records an XPI lock before the swap is saved, and the lock goes out after both. When the swap cannot be saved (the browser storage is full), the lock is not sent and its coins are free at once; when the browser ends in between, they are free a minute later (`unsavedSince` in the record of the wallet). Without that no swap would know the lock, and its coins would stay out of the balance for ever.

A lock can hold more coins than the one that the other side sent. Anyone can add dust, a new coin of the same amount, or one straight out of a mined block, and a server can list any of them first or list only the newest. All of them are locked on the same terms, so Vase looks for one that it can use and never judges the lock by the first one in the list: `isGood` in `inspectLotusHtlcLock` and `watchHtlcLock` (`src/cross-chain-utxo.js`). A site can name the lock by its txid alone, without the output number. Vase does not trust that to pick the coin.

A coin on eCash or Bitcoin Cash can also hold a token, and anyone can put one in the coin that they lock. The user swaps for the coin, not for the token, so Vase claims and refunds such a lock like any other and the token is burned. That needs two things. Chronik sends no transaction that burns a token unless it is told to: `mayBurnToken` in `broadcastTx` (`src/cross-chain-utxo.js`). On Bitcoin Cash the signature covers the token too: `withToken` reads it from the raw transaction, and `tokenPrefix` of `sighash` in `@givelotus/nakamoto` puts it in. A claim or refund has to do both, or the other side takes the user's coins with the secret and later their own back. Coins of the user with a token never pay for a lock (`getFundingUtxos`), so no token of theirs is burned. The tests with "Bitcoin Cash" in their name need the Docker image of a real Bitcoin Cash node (`BCHN_IMAGE`).

Vase can lose its record of a swap: the browser data are gone, or another device has a copy from before the lock. The site can still ask for the claim or the refund. The Recovery Code gives the secret and the keys, and the site names the lock, which Vase looks up on the chain. `lotus_htlcClaim` then saves the lock of the other side, and `lotus_htlcRefund` with `terms` saves that of the user, before anything is sent, so the automatic check goes on until it is in a block. The claim or refund can also be out already and wait with a fee that is too low by now, with no coin of the lock left to see: then Vase asks the user, sends nothing new, and saves the swap, so that the automatic check raises the fee (`findOwnWaitingSpend`). `hasOwnLock` in `src/swap-locks.js` says whether Vase knows the user's own lock; without it Vase can only claim. The site can also have forgotten the id of the wallet: `knownSwapId` finds the swap by its hash or its lock.

Vase until 2.8 saved swaps in another way, and people can still have coins in them. It saved the script of the lock and not the keys, amount or role, its script did not check the size of the secret, a site could pick an id with `.` or `:`, and a lock could end at a block height. `withLockKeys` in `src/cross-chain-swap.js` reads the keys from the saved script, and `withoutSecretSize` in `src/cross-chain-utxo.js` is the earlier script. They are only for the claim and refund of what is there. A new swap never gets such an id, and Vase never answers a lock with the earlier script: the other side could take ours with a secret of another size.

The web page of Vase reaches a server only when three lists let it, and a swap needs all of them. The gateway (`scripts/live-server.mjs`) serves only the Chronik requests that it knows, and its `connect-src` names only exact servers. `src/foreign-endpoints.js` is the one list of the servers of the other chains: the wallet asks them, and the gateway puts them in `connect-src`, for the networks that it offers. When `VITE_VASE_FOREIGN_ENDPOINTS` is set, set it for the build and for the gateway. A server of another chain must also allow requests from any page (`access-control-allow-origin`). Behind the gateway, the relay in front of the public nodes has a list of its own (`RELAY_PATHS` in `tests/cross-chain-swap-security-regtest.test.mjs` is a copy): it serves `/block/<height>` and not `/blocks/<from>/<to>`. A refused request looks like a coin that is not on the chain, so Vase then never takes back a lock that never came. `tests/mainnet-opening.test.js` finds every Chronik call in `src/` and checks that the gateway serves it; the swap tests with "as it is served" and "the page of Vase" in their name go through the gateway, that list and a real browser.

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
