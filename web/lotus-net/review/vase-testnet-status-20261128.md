# Vase on the private peer-enabled testnet

[Open Vase](http://127.0.0.1:5091/live.html) · [Open the matching explorer](http://127.0.0.1:5092/)

Vase can verify the private testnet, count connected peers and open the exact
indexed block. The browser uses the generated provisional profile and pins an
independently recorded block 1. The page states that wallet setup and payments
need separate approval. This build serves network status and links to a
read-only explorer.

## Exact preview

| Item | Value |
| --- | --- |
| Reviewed application code | `a70ff0a88e727903853b2c245608a504165d8842` |
| Daemon source | `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af` |
| Daemon SHA-256 | `4d6cf9616021256b357025b4fc69e084ad0d1255e7da3dd80e23a43d9de94e37` |
| Registry row | `lotus-v2-testnet-placeholder-5e8fa08f` |
| Restored DNS rehearsal block 1, RPC display order | `000020f309c801f2999afc2feea6c541b2c1954fd36f32470bb9c36d7cbb39a2` |
| Block 4, RPC display order | `00005a7217ee9b73a9f846b95d360cb2c7a68059dec64f16f0e05e5d4959dcf1` |
| Block 4, native explorer order | `f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000` |
| Vase checksum manifest SHA-256 | `cc2a29ab4d317b537f0ad56b7cf2712678aaf03cb0f31a5acd74ba60078d88e1` |
| Chromium launcher checksum manifest SHA-256 | `9990b570cb249e87aaa8502447aa866cb90c3b8893745e323a30958f5b1d27a1` |

Two Linux AMD64 daemons run as separate peers inside one local container,
using disposable copies of the DNS rehearsal volumes. P2P connects inside the
container over an explicit WebSocket endpoint. Only the selected RPC and
Chronik ports have loopback mappings. Neither service listens on a LAN
interface. The testnet site still uses a distinct wallet origin and the
explorer proxy checks the compiled profile and expected block 1.

The fast rehearsal and the DNS rehearsal have different block 1 hashes.
The first startup used the fast checkpoint and the preview refused the
restored DNS run. Its original node log provided the DNS run's block 1.
RPC and both Chronik views then agreed. After stopping and reopening both
volumes, the browser gateway returned the same profile, checkpoint and tip
with one connected peer. The exact Explorer block remained available.

## Browser and review evidence

- 28 Vase profile, parity and identity tests passed. The existing regtest
  entrance showed its wallet setup in Chromium and WebKit, on a separately
  generated compatibility build using the earlier admitted regtest.
- Chromium and WebKit checked the exact height and block ID, keyboard access
  and no horizontal overflow at 320 pixels with 200 percent text size.
  Their service workers controlled the page. Going offline cleared verified
  status. Reconnecting verified the network again. These are browser shell
  checks.
- The installed unpacked Chromium launcher opened the same status page.
  It requests neither site permissions nor signing access. The generated
  testnet package excludes the wallet and Connect entry. Live requests for
  Browser Connect and the broadcast route returned 404.
- Independent review found that linking by height could open another
  block after a reorg. The resulting link uses the verified native block ID.
  The UI now calls the static registry field “Pinned profile source.”
  Both reviews passed at the resulting code commit.

The isolated files and logs are in
`/private/tmp/lotus-vase-testnet.Jfm47F`. These include the before and after
RPC and Chronik identities, browser log, a phone screenshot, and the
checksum manifests. The unpacked launcher is under
`wallets/vase-web/artifacts/chromium-testnet-status` in this review checkout.

## Reader round

IMPRD v1.1.0 guided the informational copy. The audience is a member or wallet
tester who wants to tell a real network connection from an app promise.
Six mandatory lenses were a second-language reader, phone skimmer, keyboard
reader, prose critic, signing skeptic and evidence skeptic. A fresh pool added
G wallet operator, H first-time browser wallet visitor, I merchant, J developer,
K test coordinator, L returning miner, M mobile data user, N browser extension
user, O prospective sender, P protocol reviewer and Q explorer reader.
Seed `2026112816` drew H/Q/G, O/H/N and K/L/G for the three rounds.

The reader needed to know what they could do first, what would earn trust,
and whether to return when payments open. The initial design was readable but
assumed that chain status at a height was enough for trust. The evidence
skeptic found that the exact block could change at that height. The skimmer
wanted the action and its limit separated from the technical fields. The final
copy puts those in the opening and reserves the source, profile and checkpoint
for the details. The case for returning was following a verifiable explorer
record now and trying a real payment after the native gate opens. There is no
signup or permission grant in this status view. On the final browser round
each sampled reader could find the explorer and distinguish viewing from
sending. There was no further major change. These are simulated English
readers and engineering checks. Real participants and disabled readers can
validate comprehension and usability.

## Remaining decision

Frank's wallet pinned by Vase retains the owner rule that native v7 signing
is restricted to regtest. The earlier real regtest payment and the current
testnet status evidence establish different checkpoints. The next wallet
qualification needs owner approval to enable native payments on an exact
private testnet profile. Browser Connect signing and public exposure remain
separate approval decisions.
