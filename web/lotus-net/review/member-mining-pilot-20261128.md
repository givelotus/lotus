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
