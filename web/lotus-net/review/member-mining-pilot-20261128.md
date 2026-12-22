# Private member mining pilot

A verified Lotusia member can open Vase, create a wallet, link its receiving
address, and choose when to mine. Chrome ran the BLAKE3 WebGPU worker and sent
real shares to Lotus V2. Vase showed the payout that Chronik indexed and opened
that exact transaction in the private explorer.

| Local service | URL |
| --- | --- |
| Generated account and browser mining preview | http://127.0.0.1:4785/review/account/ |
| Development preview | http://127.0.0.1:4783/review/account/ |
| Vase for this mining instance | http://127.0.0.1:4791/live.html |
| Checkpoint-pinned explorer | http://127.0.0.1:4792/ |

The member service saves verification email in the private preview outbox at
`/private/tmp/lotus-pool-preview.nPd2Al/static/outbox`. Use a disposable account and
wallet. The rest of the review site's links still point to the earlier review
chain where its recorded payment lives. This mining instance has a separate
loopback daemon with peer networking disabled.

## Exact inputs and receipts

| Item | ID or SHA-256 |
| --- | --- |
| Private branch and reviewed code | `pilot/lotus-member-pool` at `93b5dc0595b686d6c8c49d4c0659a39c0087e692` |
| Starting site and wallet source | `078cd01d7592b0df5be9fd14651dc2e685a56a2d` |
| Regtest source and selected profile | `0464de78596d78db30c769b09f7241ad15a99eb5`, `lotus-v2-regtest-0464de78` |
| Daemon binary | `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7` |
| Vase JavaScript | `d2ab234f69695126bc29cf53e3918c4b5684331fc072a7b776c1fd3b085be73d` |
| Explorer JavaScript | `2a12fd4fdde7d3eaaaa3a6c83e492309c48f08d98bf2e52882c1c3f87f0a01fa` |
| Block 1 checkpoint in RPC display order | `6737b808d0ef449e03937c09756fda6132c7b708cc3b163784d35805515c4459` |

Chrome found block 2 in the first complete run. The linked wallet's output
contained 4,937,499,714 atoms. The native explorer uses the transaction ID
`2e3fc352bfce3abe6ca2c794bc28309b51fd14c38ec1444d48e33953b4ff830d`.
The member page and Vase showed the same ID.

The repeat run exercised the PPLNS distinction. The member found block 4.
The node accepted the share and the block contained zero coins for that address.
The member explicitly started again, then found block 5 and received
1,153,546,800 atoms at output 2. The explorer lookup used
`fdf871d83bde94352f60b750ca08c3b557acebbe2e390d911a4093e3ba73c18f`.
The browser opened it from Vase's Payments screen. These are immature test
coinbase outputs verified on the same node.

The generated preview repeated the full journey and verified 459,857,356 atoms
at output 3 in block 7. Vase and the explorer showed transaction
`83ee93af0c20c90e41ea20c65b2d5f84b0e5d4156340016082e82c0ac6fd2da1`.

## Review and verification

- The first independent review found that the daemon's quote was for the whole
  pool, a stop could race a cookie read, and the explorer link used a different
  chain. A second worker's estimate now comes from its own outputs. The RPC
  dispatch rechecks the session after asynchronous credential I/O. The explorer
  and Vase bind to the same independently recorded instance checkpoint.
- Independent verification replayed revocation during queued job and share
  dispatch against a real daemon. Both returned 409 with zero downstream calls.
  The last review also verified that the native explorer resolves the wire-order
  ID and the legacy Chronik client resolves the same output using RPC order.
- All 31 member tests passed, including a two-worker PPLNS scenario with a real
  daemon. The isolated adapter rejected the wrong checkpoint, another account's
  session and a nonce outside the assigned range.
- Two complete Chrome and WebKit journeys passed on the same instance. Both
  checked keyboard-only review, explicit consent and no horizontal overflow at
  320 pixels with 200 percent text size. Chrome also stopped a pending job
  manually and mined real blocks on a subsequent explicit start. One additional
  repeated Chrome run passed while WebKit timed out during signup. A subsequent
  full rerun passed on both. WebKit did not qualify GPU hashing.
- Chromium and WebKit also passed the standard member journey with the pool
  disabled. The review button was absent and the endpoint returned 404.

## What the pilot still needs

The browser stops after one block per start. Work submitted before Stop can
still settle. The member panel reports a payout only for the block found by
its current tab. Vase can find subsequent receipts. Next, make account payout
history read the linked address's coinbase outputs and cover payouts from another
worker's block, reorgs and restarts. The current daemon loses unpaid work when
its in-memory pool state restarts.

The Linux x86-64 candidate at
`01ee783e801606c1ccc08a23e875bffa56b17096` linked under the shared lock.
Its `lotusd` SHA-256 is
`9e0ce2f64689bec3a94fe59e8ee3c2ace4d44e523b9cf3e36590e73e57fcabae`.
Next qualify the exact peer-enabled profile with a second host and repeat
wallet and native Chronik verification across restart. The public marketing site, production data and existing network
services received no changes in this pass.

## Cancel before the first mining job

[Current private account preview](http://127.0.0.1:6785/review/account/).
Use a disposable account and the verification outbox under
`~/repos/lotus-private-release-evidence/mining-cancel.mjN2qI/final-accepted/members/outbox`.

A seeded sample (`202611280331`) selected a Vase newcomer, a keyboard-only
first miner, and a skeptical payout reader. They need an explicit stop
before hashing begins, a keyboard path into and away from the controls, and
a distinction between work requested and a reward the chain actually paid.
The old flow exposed Stop only after a worker started. It now exposes Stop
while the server is reserving a session. If a late reservation needs to be
released, Start waits for confirmation. If release fails, the member can
retry the same session without asking for mining work.

Exact product commit `7630b501a2b55be3894df71d066b52bc4a61200d` passed
independent state and UX review. The real Chrome run delayed a successful
pool response, canceled using only the keyboard, rejected the first cleanup
with a controlled 429, and sent the retry to the real member service.
There was no job or share before the next explicit Start. The same run then
mined an actual block with WebGPU and verified `4937.499714` test XPI in
Vase, RPC, Chronik, and Explorer at height 2. WebKit passed the account and
wallet checks. Both engines also passed the intercepted keyboard and
retry path with 200% text at 320 pixels. The two real-daemon pool tests
passed with their binary set.

The node is Lotus V2 regtest source `0464de78596d78db30c769b09f7241ad15a99eb5`,
binary SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`.
Restart restored block 1
`1d6d7a7d01a2ef3ec9fa4eb7e928c000505e493766b2bd8d3bcd4f85a2e55068`
and native payout ID
`b811c44c0b6f13df1fbd7c2b6a9589f266e3ed414dcd71f4b66ae0172c2fed4b`.
The restarted gateway still reported zero peers and networking disabled.
Evidence and checksums are under
`~/repos/lotus-private-release-evidence/mining-cancel.mjN2qI/`.
If the response containing a reserved session ID is lost entirely, the
browser cannot request cleanup for that ID and the service lease expires.
Peer-enabled testnet signing and public mining remain separate gates.

## Open a confirmed payout from the mining result

[Private mining account](http://127.0.0.1:52984/review/account/) ·
[Matching Vase](http://127.0.0.1:52982/live.html) ·
[Confirmed reward](http://127.0.0.1:52983/#/transactions/by-id/4594ef78be93eff6c7f89e0397dc8f86a2348ae7079873eeb05b817806c73e8a).

The browser mining result now opens the exact reward transaction when the
node verifies a payout to the linked address. The label announces the new
tab. Stop stays available during startup, including after the pool reserves
the session and while the first job loads. When a block ends mining and
Stop held focus, focus moves to the receipt or the outcome message.

Seed `20261128124` drew a first miner, keyboard miner, phone reader,
enlarged-text reader, explorer reader, merchant and regular wallet user.
The old result gave them a transaction ID, but to open it they needed to
find the same row in history. Seed `20261128125` drew a meetup host,
first miner, battery-conscious worker, regular wallet user, phone reader,
merchant and enlarged-text reader. They could distinguish the result
from the current work estimate and follow the receipt directly. These are
simulated reactions. Ask a real miner “How would you show another person
what the node actually paid you?”

Baseline Chrome mined a block but timed out at the missing result link.
The first link worked with manually placed focus. A subsequent natural
keyboard check failed when Stop disappeared between the reservation and
the first job. The final browser run held that request, showed that Stop
kept focus, and canceled by Enter before any share submission. The next
explicit start mined a real WebGPU block. At 320 × 568 and 200% text, the
full result link took focus and Enter opened the matching explorer record.
The account, Vase and Chronik confirmed the same native transaction and
`4937499714` atoms (4,937.499714 test XPI) at block 2. After restarting the
isolated daemon, WebKit opened the same record and the Vase gateway
reported the same block-one checkpoint
`2da78e49b3e69cf8148bf535c015bf213e41c3ec7c2234c7024ac7fab069a711`
with zero peers and networking disabled.

Both independent reviews passed
`1c9ffd2e8c2a01e82141db9bd6b2503d8247a5fc`. All 54 member tests passed
with the real daemon enabled. Chromium and WebKit passed account, Vase,
explicit opt-in and enlarged-text checks. WebGPU verification used Chrome.
The logs, browser screenshot and retained private node are under
`~/repos/lotus-private-release-evidence/mining-reward-link.IGuxBv/`.
The browser receipt log has SHA-256
`6527f1eb6deea6696c0b417599c6ae8361d0bd3b790f7d3a10c7241a2af8e1f2`.

## Show what the worker and node have actually reported

[Private mining account](http://127.0.0.1:49478/review/account/) ·
[Confirmed WebGPU payout](http://127.0.0.1:49477/#/transactions/by-id/676fed8d43aad4b8e5f89988a0e5a37fb819ebe8b4ca124b1269c3a4e9be3941).

The browser waits for an observed worker counter. The initial UI state
from the mining client can no longer appear as an accepted share count.
The job estimate is shown only while a job is known and clears when
mining stops. The result keeps the reported worker count and distinguishes
it from the payout in that block. The terms explain that a node restart
resets the count and can lose unpaid work. A first-time miner looking for
income needs to know which amount is an estimate. A returning miner needs
a confirmed receipt even after a worker counter resets. Ask a real miner
“Which number would you rely on after restarting?”

In a new private regtest browser run, Chrome withheld delivery of the
first job and checked that neither the count nor estimate appeared before
the node responded. The next explicit start mined one real WebGPU block.
The displayed worker count matched the actual share response. The
estimate disappeared and Vase, RPC, Chronik and the explorer agreed on
4,937.499714 test XPI at block 2. WebKit passed the opt-in, account and
narrow layout checks. Both engines opened the same native receipt after
restarting the same daemon and data directory.

A separate real pool RPC rehearsal compared the accepted-share and
block counters and PPLNS window before and after a graceful restart.
All five sampled counters went from one to zero. Block and coinbase
bytes survived unchanged. This establishes the volatility of the
tested daemon's accounting. A durable shared payout policy still
needs an operator-level share ledger, a replay-safe payout calculation,
and a handoff between that ledger and a selected block candidate.
All 64 member tests passed with the disposable daemon enabled.

- Application commit `c233cd831e641aff893f12008e9a8eb7f32fb81e`
- Daemon SHA-256 `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`
- Browser regtest checkpoint `69e81aab63fc20405e503109065ada1e9e81225fd5a5252ec44584ee4bed6f6e`
- Browser log SHA-256 `f15a252ec1eceaeed378c1b7e76dc340ebe8b473edc5b0b8b98cece90f197ca1`
- Restart accounting receipt SHA-256 `1198e5f3ada530a5b0b25808b855e433fa975f1de71bab602100b44c86a9d042`

## End a mining session when its node changes

[Private mining account](http://127.0.0.1:49988/review/account/) ·
[Reward after restart](http://127.0.0.1:49987/#/transactions/by-id/088037d625d83f0b8605573713563c508515cfa914b30f2f701a2bd6b7e8a45a).

The member service bounds a running session to the daemon RPC cookie it
started with. It checks the same credential before dispatching work or
submitting a nonce. A change retires the session. A 401 can confirm the cookie
changed without replaying the request. The browser clears the old share count
and reviewed terms on an unexpected stop. If the node said a block was found
before it changed, Vase's companion member page directs the miner to payout
history to check what was actually paid.

The first simulated draw (`2026112906`) included a first miner, explorer
reader, payout skeptic, keyboard reader, short-phone reviewer, and small
merchant. They wanted a plain distinction between work and a paid reward,
and a way back to a control when mining stopped. The second (`2026112907`)
included a slow-connection reader, merchant, node operator, power user,
payout skeptic, and short-phone reviewer. They wanted fresh terms after an
interruption, and an actual receipt even if the first confirmation read
failed. Ask a real miner “After this message, where would you look to see
whether you were paid?”

Independent source review passed. In Chrome, a real private daemon restart
ended the open session, removed the old counts, focused **Review pool terms**,
and left the chain at block 1. After a fresh review, WebGPU found block 2 on
the same chain. The harness restarted the real daemon between block acceptance
and the payout lookup. The new session boundary preserved the block-found
result and omitted previous counters. The browser refreshed payout history
and opened the exact transaction in the native Chronik explorer. RPC and the
index agreed on the block and the `4937499714`-atom payout. All 65 member tests
passed with the daemon enabled, including rejection of a pre-restart nonce.
The preview reopened the verified volume with networking disabled and no peers.

- Application `c8305d568e602ab40cf455635e85703fae311f5b`
- Daemon SHA-256 `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`
- Block-one checkpoint `586dff54248cc901f2939a51bfaa887014ee73d3dcf50cc5c2f962ad31b99a9e`
- Browser receipt SHA-256 `1c6cb3866c3df47e0c5f8a95f2c48b2aa55f3906c15746fd5cbcc0342e753c8e`

This verifies the recovery path for a confirmed reward. The daemon's unpaid
share window is still volatile. A durable pool ledger and peer-testnet mining
qualification remain separate work. [Private browser and daemon evidence](../../../../lotus-private-release-evidence/mining-node-bound.c8nRdk/).

The retained preview volume, screenshots and receipts are under
`~/repos/lotus-private-release-evidence/mining-worker-count.xiBehG/`.

## Browser-mined block on the provisional peer testnet

Chromium ran the repository's BLAKE3 WebGPU worker against a real pool job
from the retained Linux daemon at `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af`.
The daemon SHA-256 was
`4d6cf9616021256b357025b4fc69e084ad0d1255e7da3dd80e23a43d9de94e37`.
Two separate datadirs in the local Linux guest ran ordinary `-testnet`.
They started from a copy of the reviewer chain at block 4 with the same
block-one checkpoint. The mining copy required an explicit native
`-pooladdress`. Its commission was zero.

The browser returned a nonce after a 2,048-hash dispatch. The repository's
CPU reference verified it before the operator submitted it over local RPC.
The daemon accepted the share and found block 5. Its peer received the same
block. Both Chronik indexes found the coinbase transaction. The output
policy matched the worker's native `txpi` address. After stopping the mining
daemon and reopening the same disk, Chronik returned the same transaction
and an indexed 5,000 test XPI at output 0. The peer reconnected. The pool
share counter and PPLNS window were empty after restart.

- Profile `lotus-v2-testnet-placeholder-5e8fa08f`
- Application source `f85094e4fa348feb8b558793cd1c5a0ae84d3ed1`
- RPC block `00000970869ddd0a820dbcc058115a040f44f10c046efb92512a40d4a70013e5`
- Explorer transaction `0e3a55a378c76d98d96908f4f8e3d459ac98d7032742c09f0a0012836ce97d65`
- Receipt SHA-256 `2006f4aba10200a9b3d5bb7599c8ebd914bc34e6c06b0be442abdbfca94989a9`

The disposable fork has one confirmation for this immature coinbase.
Finality was unknown. The evidence covers the browser worker, real pool RPC,
P2P relay within one guest, and same-disk payout recovery. The member account
and Vase signing still require explicit testnet profile integration and
their own browser pass. The public reviewer site and cross-host testnet
remain open. The local reviewer chain is still at block 4. The disposable
miners were shut down after the check.

Private evidence lives at
`~/repos/lotus-private-release-evidence/peer-runtime-recovery.ild6I7/testnet-pool.GSx1Uh/`.

## Member account mining on the isolated peer testnet

The operator selects a registered provisional testnet with
`LOTUS_MEMBER_POOL_PROFILE`. Address links remain scoped to the selected
registry profile. Review and Start require a live peer, matching RPC and
Chronik identity and block-one checkpoint, and the same tip. The service
denied a regtest link, a wrong RPC checkpoint, and an index on the original
reviewer chain's lower tip. The member suite passed 66 checks including the
real regtest integration. The additional opt-in peer test passed against the
exact Linux candidate. Independent source review passed at
`ec9567fc8e8c7d4ea475777a1c08136213fb8270`. Index agreement is checked at
admission and for indexed history. An index lag after admission does not
stop an existing session.

Chrome followed Community into a fresh member account, verified its email
through the local outbox, signed in and checked the linked read-only Vase
status. The browser pasted the disposable testnet payout address. Its
earlier reward appeared in history. The screen fit at 320 pixels with 200%
text. Reviewing terms sent no mining write. Keyboard activation of Start
ran the real WebGPU miner. The member page submitted a share and opened
the resulting block-six payout in Chronik. The independent peer indexed
the same block. The output contained 5,000 test XPI. Email delivery beyond
the local outbox and signed wallet sends are still separate checks.

- [Member account](http://127.0.0.1:50113/review/account/)
- [Vase status for the mining fork](http://127.0.0.1:50116/live.html)
- [Block-six reward](http://127.0.0.1:50115/#/transactions/by-id/e46927e1368260fa568bd161148a47961740ed1fae33be4c414f13ffb5d4b6af)
- Receipt SHA-256 `e3d02d71f665484773d8c3b030e4a36256935fc166a96ad1f747a1fb31de81e9`
- Browser evidence SHA-256 `45d19cb83b4b0458d9f5516c2a22ac264a8f784a5134c144c794facbc877175f`

The browser used a pre-existing disposable `txpi` address because Vase on
this testnet is read-only. The browser and service ran against two daemons
in one VM. The next hosted checkpoint requires a second host and the same
reviewer journey over HTTPS. Public site and GCP resources received no changes.
Evidence is under
`~/repos/lotus-private-release-evidence/peer-runtime-recovery.ild6I7/testnet-pool.GSx1Uh/`.

### Member payout recovery after restart

Chromium opened the block-six reward from a signed-in member account, then
the disposable mining node stopped and reopened its original data disk. Its
RPC cookie changed and the peer reconnected at height 6. The member service
stayed running. In the same browser session, keyboard refresh found the
5,000 test XPI reward and moved focus to Mining payouts. Enter opened the
confirmed transaction in the Chronik explorer. The browser sent zero mining
writes during recovery. A fresh WebKit member repeated the post-restart
refresh and explorer journey. The payout panel fit at 320 px and 200%
text in both browsers.

The daemon reported zero accepted shares and an empty unpaid share window
after restart. The history UI showed “Maturity unavailable” because this
peer-testnet profile has no verified maturity value in the member adapter.
That label needs plain-language treatment before the designer review.
The [account preview](http://127.0.0.1:50113/review/account/) and
[reward](http://127.0.0.1:50115/#/transactions/by-id/e46927e1368260fa568bd161148a47961740ed1fae33be4c414f13ffb5d4b6af)
use the local fork. Chromium receipt SHA-256 is `2033dcf447571090cd08a09904fd6016b876f4eb2dd0ed92c026c94b01168832`. The logs,
harness and WebKit screenshot are in
`~/repos/lotus-private-release-evidence/peer-runtime-recovery.ild6I7/testnet-pool.GSx1Uh/member-restart/`.

### Show the block wait for a confirmed reward

The provisional testnet source at `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af`
sets `COINBASE_MATURITY` to 100 in `src/consensus/consensus.h`.
`CheckTxInputsFromSpentCoins` enforces the delay and mempool admission
uses the next candidate height. At tip 6, a reward created in block 6 has
99 more blocks to wait. The generated profile records that source-derived
rule. The other testnet profiles receive no maturity value from it. The
previous regtest fixture remains the source for ordinary regtest.

In [the current member preview](http://127.0.0.1:50117/review/account/),
Chromium and WebKit signed in to disposable accounts, linked the test
address, refreshed at 320 px and 200% text, read “Wait 99 more blocks
before spending,” and opened the confirmed block-six transaction in
Chronik. The earlier block-five reward correctly showed 98. Both
browser runs sent zero mining writes. The account still directs members
to Vase for their available balance.

The six targeted tests passed with both real daemon profiles.
All 28 generated profile vectors passed. Independent source review passed
for `fd18fdd470a9d85eeb847989a584e25010b59870`. The generated registry SHA-256 is
`8e87dd566ed1414957d6deb05a4fe1df678a547c2eb9afe023cf2cf47453c27d`.
Logs and screenshots are in
`~/repos/lotus-private-release-evidence/peer-runtime-recovery.ild6I7/testnet-pool.GSx1Uh/maturity/`.
