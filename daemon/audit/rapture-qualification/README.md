# Rapture private qualification

This runbook attaches the existing guarded Rapture, Frank, CashWeb and Lotus
test drivers to one candidate. It is an operator checklist. The saved-evidence
checker does not bind listeners, start browsers, fund wallets, or spend
anything. Stop on a failed admission and preserve the material already written.

## Select and record the runtime first

1. Record the Rapture Git commit and tree, exact assembled asset inventory,
   resolved install ID/start URL/scope, active service-worker hash, CashWeb
   executable/configuration and signed relay binding, daemon commit/tree and
   both executable hashes. Record the generated registry SHA-256 and profile
   ID, genesis in both orders, signing domain, native Chronik profile ID and
   block-1 anchor. Use fresh independent actor profiles and a disposable node
   and relay. Never reuse a historical wallet, faucet allocation, transaction,
   receipt expiry or physical process binding.
2. Run the checked-in generator in read-only mode.

   ```sh
   python3 -B sdk/tools/generate_profile_bindings.py \
     --frank "$HOME/repos/frank-lotus-release-review" --check
   ```

   This proves the current Rust, Dart and Frank source bindings agree. A built
   PWA needs separately measured asset bytes and the expected runtime identity.
   Retain the exact build environment and its input plan; the source check
   cannot identify the daemon, relay or service worker behind a browser.
3. Use the existing [V2 native identity gate](../../releases/v2-private/README.md)
   to produce before/after receipts for the same volume and binary pair. Save
   fresh simultaneous direct and CashWeb-routed native Chronik status on the
   quiescent, identified staging node after restart. Bind both captures to the
   same readiness timestamp, private process owner and endpoint. Collect a
   second caller-observed capture in the scoped browser case. The relay
   authentication, leased owner and expiry checks belong to the existing
   private admission code. The file checker does not attest process custody.
4. Verify saved evidence before any protected send route opens.

   ```sh
   python3 -B daemon/audit/rapture-qualification/check-binding.py \
     --build "$build_record" --binaries "$bins" \
     --before "$receipts/before.json" --after "$receipts/after.json" \
     --direct "$direct" --routed "$routed"
   ```

   The checker is limited to generated ordinary regtest. The optional absence
   of both captures is a saved daemon check, with no relay readiness claim. The
   two hashes in the build record must match the supplied binaries. For a new
   private Linux record also pin `registry_sha256` and
   `restart_receipt_sha256` from the exact reviewed inputs and receipts. An
   indexed-fee candidate needs its own approved generated profile, source,
   signing domain, quote contract, and receipt. Do not relax comparison to
   CAIP-2 or the name “regtest” alone.

The known ordinary profile is `lotus-v2-regtest-0464de78` with source
`0464de78596d78db30c769b09f7241ad15a99eb5`, tree
`a304ef76fb0082c41de5e3339a88879aa14f823e`, zero signing domain,
and index profile `79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96`.
The retained indexed CashWeb fixture used daemon `15f6172f`, signing domain
`a5c8254d2ba65c7ccc33ad87cdf6fe39cadfb9428e0afc343ce5b6feeff7c039`, and index
profile `9cfa41284b3fa0d2497f198920f2d428caa6cf6a95ba33b1fdb4ceb817037e4a`.
Its direct/routed agreement at height 226 establishes parity on that exact
fixture only. Its old lease and physical endpoints are historical inputs.

## Payments, quote and recovery

Paths in this section and the plugin table are under
`~/repos/frank-preview-scratch/`. The historical drivers are evidence and
templates. Never invoke a sealed launcher that names an expired lease, old
endpoint owner, retained-profile path, or prior exposure journal.

| Step | Existing entrypoint | Admission and expected result |
| --- | --- | --- |
| Funded native send | `frank-successor-funded-driver.2ppcPzka/README.md`, `browser.mjs RUN RUN/browser-inputs.json SHA --finality` via the case supervisor | Rebind the driver to the exact candidate and one disposable wallet pair. First replenish a fresh fixture from a separately authorized test-only source on the same chain. Read source custody, maturity, value and exact outpoint. Require the intended payee, amount and unchanged wallet fee ceiling in browser review, deterministic output/script checks, and exactly one admitted broadcast. Compare the expected transaction ID and bytes digest with native mempool or canonical confirmation and with direct and routed Chronik. Reconcile an ambiguous attempt read-only. |
| Authenticated fee quote | `frank-9030-exact-owner-funded-design.waJmtD6X/DESIGN.md` and the driver's exact native checker | Bind authenticated relay challenge, signed Directory head, exact unsigned shape, reviewed ceiling, and daemon parent/anchor immediately before forwarding. Compare native and app-required fee on the named profile and reject stale or altered shape/anchor before custody use. Ordinary byte-floor acceptance and indexed quote enforcement each need their own evidence. The earlier SDK-only fee PR does not switch the running Frank wallet to indexed quote behavior. |
| Persisted same-volume state and parity | `daemon/releases/v2-private/restart-image.sh` plus `check-binding.py` above | Shut down only owned isolated services. Hold ingress while comparing exact height, tip, block-1, chain domain and both index anchors. Reopen the wallet and relay from the disposable custody copies. Verify the payment receipt/history, same wallet identities and zero new broadcasts. Test reorg, quorum finality and depth-finality fallback only with the final candidate and an owned topology. |
| Private relay rollback after a write | `frank-private-9030-overnight-renewal.wquzoNK5/README.md`, `rollback.py`, and the design's post-write section | Capture a newly quiescent disposable store with independently compared inventory. Reopen separate previous/candidate copies and read the exact new signed history plus prior mailbox controls. A rollback of relay storage cannot undo a native payment. |

Do not copy actor credentials, recovery shares or raw signed bytes into
evidence. Save approved shape and outpoint observations, canonical txids,
hashes, fee/amount in atoms, current readiness bindings and readback receipts.

## Installed PWA update and rollback

The original external-output build failed before compilation. The corrected
project-output runner is `frank-71bd-rapture-project-dist.qb4Wt9xr`. Its
read-only preflight passed and its build stage has no sealed branded output.
The launcher needs the existing 12 GiB gate and shared build lock. Preserve its
partial execution and use a freshly seeded, separately sealed retry. The
old Frank PWA is pinned by source `71bd49ae`. A branded successor for the
unified generated profile requires a newly measured package.

Run `frank-rapture-update-integration.iTO0t5LL/integration.mjs --check-candidate
RESULT_SHA` after a real sealed artifact exists. The guarded actor proxy serves
the logical installed origin privately. Real legacy listener traffic stays
outside the proxy. Bind a cold independent copy of an eligible fixture
recipient to an actual current read of the same exact Article and a fresh lease.
Use `runPhases` with its real UI and mailbox callbacks, one browser profile at a
time. Check the same resolved manifest identity, wallet, persisted message and
scope across `Frank → Rapture → Frank`. Measure the old worker before switching,
use Update now, verify active worker bytes and stale cache eviction, and cold
reopen on each side. Use the original exact stock bytes for rollback. Record
fresh install and offline shell as separate assertions. OS installer behavior
needs separate platform receipts. The offline integration deliberately fails
to qualify a browser runtime or nominate a candidate.

## Plugin case matrix

Use original positive receipts to select assertions. Carry their harnesses into
new owned stages with exact candidate and owner bindings. Run one case at a
time with fresh actors. For free-flow cases restrict the relay to the permitted
zero-stamp behavior and deny native writes.

| Plugin | Retained driver or receipt | Replay on the exact Rapture artifact |
| --- | --- | --- |
| Contact Card | `frank-plugin-post-upgrade.QSE88Pye/plugin.mjs` | Export matches canonical fixture bytes, signed opt-in delivery is seen once, independent recipient renders after update. |
| Article | `frank-71bd-plugin-upgrade-seventh.GtHdhwrV/article-run.mjs` | Compose/preview/submit one frozen item, render to both wallets, verify historical payload by current authenticated read after install update and rollback. |
| Calendar invite and RSVP | Same seventh stage, `calendar-run.mjs` | One invite and one RSVP, both confirmed by both wallets, organizer sees accept, local calendar export matches expected bytes. |
| Newsletter | `frank-plugin-upgrade-newsletter.U8EcVFWc/newsletter.mjs` | Verify signed publisher, subscribe once, render one exact typed edition on the reader after update. |
| Dice and Rock/Paper/Scissors | `frank-plugin-upgrade-games.PJZPUFi6/game.mjs` and `frank-plugin-upgrade-games.yG9Nqe4M/game.mjs` | Both independent peers agree on commitments and outcomes under zero stakes, with no payout. |
| Mental Poker | `frank-plugin-upgrade-poker.pArEF8w1/poker.mjs` | Compare verified deck, action acknowledgments and saved showdown on both peers, zero stake without settlement. Verify the new artifact's menu surface before calling this supported. |
| Invoice | `frank-invoice-funded-proof.QaZMe5Rr/verify.sh` | Existing private funded proof is isolated. Repeat supported browser invoice lifecycle with distinct actor wallets only after the final fee and payment gates. |

The retained Raffle and WebRTC runs stopped before end-to-end confirmation.
Paid games, digital goods settlement, and any other plugin beyond the witnessed
scope need their own admission and evidence before release. Confirm final
feature scope with the owner and keep unsupported actions out of release claims.

## Checks completed November 27

Offline logs are in
`~/repos/frank-preview-scratch/rapture-qualification-preflight.0aFJJpCo`.
The corrected build and update input seals, deny-network build exact check,
six update integration tests, five funded driver tests, generated SDK view
check, and ten retained plugin result manifests all passed. The saved daemon
gate passed the real ordinary macOS build and its preserved same-volume
restart, registry digest
`a483f9bddd31af1ed5225133aa30e8ddfd4a7b6024f82dfdbddaef4ca20f66d8`, restart
digest `7e5382ffe8ea4beafb03855746825c21c9fcff6e375d89788f431d9cb5535994`.
Using the old real indexed captures in that check refused admission at the
signing-domain comparison. No PWA was opened and no funding, quote or
broadcast was attempted.

The branding/install rehearsal and free plugin checks can run on an independently
admitted private candidate once its sealed artifact and fresh actor bindings
exist. Final fee, payment, indexer/finality, funded invoice, paid settlement,
and recovery claims need the final selected daemon, relay and generated
runtime profile. No public action was taken.
