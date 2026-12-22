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

## Find the testnet from lotus.net review

[Private Wallets preview](http://127.0.0.1:5685/wallets/) ·
[Get started](http://127.0.0.1:5685/get-started/) ·
[Explorer overview](http://127.0.0.1:5685/developers/explorer/).

The private preview now groups **Check Vase on private testnet** and
**Browse the private testnet explorer** on all three pages. The Explorer
navigation goes to the overview in this mode so a reviewer can choose the
network. The existing named regtest destinations remain available. Vase
opens the exact block it read, even if a different block later appears
at the same height. The recorded payment still opens its own regtest
receipt.

Enable the paired testnet links with `LOTUS_PEER_TESTNET_REVIEW=1` and
`LOTUS_INTEGRATED_REVIEW=1`. The mode uses the existing pair of dedicated
loopback listeners on ports 5091 and 5092. The browser shows the links only
at the configured site preview origin. `LOTUS_PUBLIC_BUILD=1` excludes
the URL pair even with the other flags set. There is no new daemon,
wallet signing route, or public hosting step.

### What a visitor saw

IMPRD v1.1.0 guided the informational copy. The audience was a tester who
wants to verify a concrete network record. The first action is opening Vase
or the explorer. In the earlier browser preview on port 5585, Wallets,
Get started and the Explorer overview offered regtest only. Simulated
visitors who came looking for the peer-enabled testnet could not reach it.
The second round made both destinations visible and asked readers what
they could do. An explicit “read-only” sentence let the first-time payer
distinguish reading a block from paying. The fresh third-round readers
could identify the status and explorer from the link names, and understood
that a connected peer offers more evidence than a static screenshot. The
reader can return to follow a later verified block as the testnet grows.
The third round kept the copy after adjusting the browser test to read the
same network response as Vase. These simulated reactions are editorial
evidence and are ready to take to real testers.

The pool contained A a second-language reader, B a phone skimmer, C a
keyboard reviewer, D a prose critic, E a signing skeptic, F an evidence
skeptic, G a wallet developer, H a casual payments tester, I a regtest
operator, J a first-time explorer user, K a data privacy reader, L a
returning member, M a wallet backup reader, N a support volunteer,
O an extension user, P a test coordinator, and Q a small merchant.
`Random(2026112860)` included A–F and drew I/L/N, J/H/G, and P/J/G.
A question for a real tester is “Show me which preview you’d use to read a
block and which link you’d try if you wanted to make a test payment.”

### Exact browser and service evidence

The two independent reviewers passed
`9d34b755d9ac9fd3c4fe2a0fc4948283aa5d741e`. Chromium and WebKit passed
21 site journeys each, including all three routes and opening the exact
Vase-linked block at a 320 px viewport. The paired links fit at 200% text.
Keyboard activation captured the same `/node-profile` response displayed by
Vase, then checked the explorer against that response. The public build and
the private files on a different web origin showed neither link in either
engine. The earlier local regtest link remains the default when peer
preview is off.

Both daemon RPCs reported `test`, height 4, and the same block 1 and tip.
Native Chronik independently reported indexed block 4 in native order.
The profile is `lotus-v2-testnet-placeholder-5e8fa08f`. The gateway
observation hashes to
`9959858bca2b519adad950a37405d607383f344373d342244dd735b56cf0c0e8`
with SHA-256. The receipts, 200% screenshots and test logs are in
`/private/tmp/lotus-testnet-site.L0qGyC`.

The separate Vase browser suite verified service-worker control, losing
and recovering network status, the block link, and the installed Chromium
launcher. The testnet gateway returned 404 for Browser Connect and
transaction broadcast. A funded payment on this exact profile still
requires approval for native signing. Public testnet identity and exposure
remain separate decisions.

## Explorer mobile and keyboard follow-up

[Open the updated private explorer](http://127.0.0.1:6182/). It points at the
same pinned native Chronik instance used by Vase. The Vase gateway reported
one connected peer. RPC and Chronik agreed on the block-1 checkpoint, and
the updated explorer returned the same binding and indexed tip as Vase.

A phone visitor checking a block hit horizontal scrolling at 320 pixels
with 200% text. A keyboard visitor could activate Branch inspector without
getting to its fields. A reader looking up an output had to decipher
`TxID:index` in the menu. The revised page fits the narrow viewport, opens
and focuses the inspector, and explains the output format next to the search
box. Independent review found that Skip to records replaced the block
permalink. Both local jumps now preserve the record URL.

Reviewed product commit `32df29c49eae5b4965916866a7a80e943b8e4709` passed all
31 explorer tests. Chromium and WebKit both passed the narrow keyboard
journey against the real network, opening block 4, finding a confirmed
output by transaction ID and index, and reloading both direct jump links.
A separate browser run submitted that output's branch root and found the
same output through the native branch index. The browser journey uses a
stable testnet tip. Public launch finality and funded testnet wallet signing
still have their own qualification gates.

Logs, screenshots and the checksummed preview files are under
`~/repos/lotus-private-release-evidence/explorer-testnet-mobile.hR7ANo/`.

## Firefox temporary launcher

The local Firefox ZIP is
`~/repos/lotus-private-release-evidence/vase-firefox.BSdUjF/vase-firefox-testnet-status.zip`.
Its SHA-256 is
`b016d735b6d898ea24112d22a5535cec6a4ec872bceb5dc2e23276f425def995`.
The artifact contains an icon, a popup document and the manifest. It
requests no permissions and has no content or background script.

The launcher targets the dedicated status page on loopback port 6891,
with the exact profile `lotus-v2-testnet-placeholder-5e8fa08f` and block-1
checkpoint `000020f309c801f2999afc2feea6c541b2c1954fd36f32470bb9c36d7cbb39a2`.
Missing pins, wrong pins and the same route on regtest returned 404.
The testnet gateway also refused to start with the known regtest build,
which lacks the dedicated status page.

Firefox 159.0 with geckodriver 0.37.1 installed the ZIP temporarily in an
isolated session, opened its popup document as a tab, and followed the
launcher through Vase to Chronik block
`f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000`.
The gateway reported one connected peer. Chromium and WebKit passed
the associated status, offline and narrow-screen checks. Chromium
also loaded its unpacked launcher. Browser Connect and transaction
broadcast checks remained blocked. The reviewed implementation tip is
`f8950e62599458b0c49298b5321cdc017f5e6a53`.

A tester can now install a Firefox artifact and see the exact network and
block it opens. Testnet wallet payments, the Firefox toolbar panel itself
and Safari extension behavior remain open. The downloaded ZIP and the
supporting gateway remained private. [Temporary install and qualification](../../../wallets/vase-web/README.md)

## Safari status launcher

The private ZIP at
`~/repos/lotus-private-release-evidence/vase-safari.hTyXPG/vase-safari-testnet-status.zip`
has SHA-256
`357a7cafefe2a672b66095a06d8093048d4f42d44e94787e81f2500079f9a8f2`.
It contains the manifest, popup and icon and requests no permissions.
Repacking gave identical bytes. The Firefox ZIP matched its previous hash.
Safari packaging rejected an unset port, invalid profile and invalid checkpoint.

Xcode 27.2 built the macOS ARM64 and iOS simulator wrappers. Both contain
the same popup and manifest as the ZIP. On a disposable iPhone 17e running
iOS 27.0, the installed wrapper displayed activation instructions and
Safari loaded the pinned status page itself, showing block 4 and one peer.
The extension toolbar control in native Safari still needs verification.
Build logs, WebKit output and screenshots are beside the ZIP.

WebKit exercised the popup resources embedded in the macOS app. It opened
the exact private status URL and resolved the Chronik block link against
the authoritative anchor in the browser's gateway response. The indexed block
was `f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000`.
At 320 px and 200 percent text, both pages fit and Enter opened the focused
launcher link. Two independent reviews passed
`1fe8db645697bd26e57b2a12c3b82808724e1394`. The first round caught a
test that ignored the operator's configured port. The final test honors
that port and fails before navigation if the explorer origin is wrong.

A fresh reader draw with seed `2026112887` gave a fee-conscious returner,
community volunteer, keyboard reader and small merchant. The returner and
merchant could see that payment was outside this screen. The volunteer
could point a tester to a block they could look up themselves. The keyboard
reader had a single first action at enlarged size. The status page has
no signup path. The only repeat use identified here was checking the
network again. These reactions are simulated. A real visitor question is
“What would you come back to this extension for after opening it once?”

## Firefox native toolbar check

The earlier Firefox journey installed the add-on and opened its popup
document as a tab. The exact reviewed test
`89c067f9718ec96ba90dfa6cc7ef4b8e562ca7be` now uses the actual browser toolbar.
It installs the temporary ZIP in a disposable headless Firefox 159.0
profile using geckodriver 0.37.1. It pins the button within that profile,
clicks it, waits for the remote popup, checks the displayed read-only
scope and exact link, and clicks from that popup. Firefox opens a new
tab for the pinned status. The test then follows the explorer link to
block `f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000`.
The gateway showed one peer and its exact block-one checkpoint.

A separately modified archive with the wrong loopback port failed before
the link was clicked. The qualified ZIP rebuilt byte for byte with
SHA-256 `b016d735b6d898ea24112d22a5535cec6a4ec872bceb5dc2e23276f425def995`.
Both exact-tip reviewers passed. The two logs are in
`/tmp/lotus-firefox-toolbar.GaS1dr`.
[Firefox extension action implementation](https://searchfox.org/firefox-main/source/browser/components/extensions/parent/ext-browserAction.js)

Seed `20261128107` drew a wallet newcomer, community volunteer,
extension installer and phone-first reader. They needed the label on
the actual popup, rather than a generic launcher screenshot. Seed
`20261128108` drew a returning explorer reader, phone-first reader,
volunteer and a tester who expected signing. They could follow the
same block and identify the access limit from the panel and status page.
These reactions are simulated. A real tester question is “From this
popup, can you tell what you can try and what still needs to be enabled?”

This qualifies Firefox's native toolbar action for the private read-only
launcher. Funded testnet wallet signing and Browser Connect still require
their own approval and verification. Safari native toolbar activation
also remains open.

For a funded Firefox rehearsal, point both commands at the loopback port
of a running Vase regtest gateway. Set the exact regtest checkpoint and
daemon ports as for the live wallet test. Set `VASE_TESTNET_EXPLORER_ORIGIN`
to the private explorer backed by that same Chronik instance. Start
geckodriver on loopback with `--allow-system-access` so the test can use
Firefox's native toolbar. It uses a disposable browser profile.

```sh
node scripts/package-live-launcher.mjs --regtest-wallet --firefox
node tests/testnet-firefox-launcher.mjs --regtest-wallet
```

The temporary ZIP has a separate add-on ID and no extension permissions.
Its popup opens the pinned loopback wallet in a new tab. The test creates a
wallet, funds it, sends 1.234567 test XPI with Vase and follows the confirmed
receipt to the same transaction in the explorer. RPC identifies the mined
transaction and Chronik independently reports the receiving output and
block. The regtest ZIP is for local qualification only. The exact hosted
wallet and native Safari payment still need separate qualification.

For the iOS payment rehearsal, pass `--regtest-wallet --safari` to the
launcher packager and embed that temporary ZIP's resources in the Safari
extension wrapper. Build and install the wrapper in the simulator before
opening the private explorer in Safari. Restart Safari on that simulator
after installing the wrapper so the extension appears in its Page Menu. Run
`SafariLauncherTests/testRegtestPayment` after setting the loopback fixture
ports and exact checkpoint. Pass the disposable daemon cookie only to the
test runner via `TEST_RUNNER_VASE_RPC_FIXTURE_COOKIE`, never to the extension
or web page. See the test for the matching `VASE_RPC_PORT`,
`VASE_CHRONIK_PORT`, `VASE_WALLET_PORT`, `VASE_REGTEST_CHECKPOINT` and
`VASE_DISPOSABLE_RECIPIENT` variables. Xcode passes them to the simulator
test with the `TEST_RUNNER_` prefix removed.

## iOS Safari native extension

Xcode 27.2 installed the Vase wrapper on a clean iPhone 17e simulator
running iOS 27.0. XCTest started on the separate Get started preview,
selected Safari's Page Menu and Manage Extensions, enabled the initially
off Vase switch, and activated the real extension entry. From its popup it
tapped Open Vase testnet status. The status page reported one peer and
showed profile `lotus-v2-testnet-placeholder-5e8fa08f` and block-one
checkpoint `000020f309c801f2999afc2feea6c541b2c1954fd36f32470bb9c36d7cbb39a2`.
The browser then tapped through to Chronik block
`f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000` at height 4.
The gateway reported matching RPC and Chronik checkpoints and the same
authoritative and indexed anchor. The iOS extension's manifest and popup
matched the previously reviewed ZIP byte for byte. Xcode optimized the
embedded PNG during the build. The ZIP SHA-256 remains
`357a7cafefe2a672b66095a06d8093048d4f42d44e94787e81f2500079f9a8f2`.

The first run on an already enabled extension and the clean install each
passed. Build and simulator tests used the shared heavy-build lock. The
XCTest source is in `wallets/vase-web/tests/safari-native/`. The generated
project, result bundle, three screenshots, and profile and resource checks
are under `~/repos/lotus-private-release-evidence/vase-safari-native.pfZQ0f/`.
The clean run is `clean-native.xcresult`. Safari's sheet shows a repeated
Vase heading and a small text link. In a seeded simulated draw
(`20261128111`), the phone reader found the first action but wanted a larger
target. The merchant wanted to know whether tapping could move money. The
returning wallet user initially expected a balance. The wallet developer
found the checkpoint under Network details. Ask a real user what they
expected after seeing Vase in Safari's menu. This run qualifies the
read-only iOS Safari launcher. The native macOS
toolbar, physical iOS hardware, funded testnet payments, and Browser Connect
signing remain separate checks.

## Phone and keyboard access to the verified block

[Private Vase status](http://127.0.0.1:54991/live.html) ·
[Verified block 4](http://127.0.0.1:5092/#/blocks/f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000).

A phone user in the iOS launcher review found the explorer link small.
The earlier preview confirmed this at 320 px in Chromium. A seeded
simulated draw (`20261128116`) included a longtime Lotus user, an extension
tester, a developer looking for a checkpoint, and a wallet newcomer. The
newcomer needed the first action to read as an invitation to look at the
block. The developer needed to open the same block the status page had
just verified. The revised link puts that action in a distinct target and
keeps the existing block permalink. In the next draw (`20261128117`), a
newcomer, keyboard user, enlarged-text reader and phone skimmer checked
that the first action remained clear and the label readable. Ask a real
visitor “What do you expect to happen when you tap this link?”

Chromium and WebKit both opened the exact indexed block with Enter and
with a tap at 320 × 568. The target measured 44 px high at the default
mobile text size and 115 px at 200%, with no horizontal page overflow.
The browser also checked that offline status clears and reconnecting
restores the verified result. The testnet gateway reported one peer and
the pinned block-one checkpoint. Browser Connect and broadcast returned
404. These runs used mobile browser emulation.

Both independent reviews passed `08e8d6160e01d8d3644f7871f016f10bf48d6958`
for layout and keyboard access, test coverage, and the read-only boundary. Test logs,
screenshots and the static build are under
`~/repos/lotus-private-release-evidence/vase-testnet-target.WBXdZu/`.
The SHA-256 of the build checksum manifest is
`017298302d258095d256bfe4085caf22f279b63ab8344a1d6956c43bc9025806`.

## Reconnect after going offline

[Private Vase PWA preview](http://127.0.0.1:54894/live.html) ·
[Private explorer block 4](http://127.0.0.1:6182/#/blocks/f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000).

The baseline continued to say “Connected” until the visitor pressed Check
connection. Vase now clears that status and the explorer link on the
browser's offline event. On reconnect it checks the exact network,
checkpoint, and index again. The gateway shares a single verification
while it is running so a standalone window and other tabs do not compete
for the same Chronik snapshot. Each later request can start a fresh check.
Keyboard focus moves to Check connection if the focused part of the
verified panel disappears. Network details reopen at their previous setting.

Simulated readers at seed `20261128161` included a phone-first commuter,
a returning wallet owner, a low-vision reader, a second-language reader,
a volunteer, a peer operator and a developer checking the explorer. Their
concern was whether a still-visible block could be relied on after losing
the connection. The next draw at `20261128162` included someone returning
after a train ride, a returning wallet owner, a first-time visitor, a
shopkeeper, a connection skeptic, a second-language reader and a volunteer.
They needed the offline message to say what Vase would do next. Ask a real
reader “When you open this again after a train ride, what tells you that the
network is back?”

Both independent reviewers passed exact
`022dcc09bf850d4bff165821321e0e41763f49e6`. Two runs each passed Chromium
and WebKit service-worker-controlled offline recovery, narrow keyboard
navigation, and the pinned explorer link. An installed Chromium standalone
window recovered after losing its connection and after reopening the cached
page offline. Only static shell assets were cached. A separate one-shot
503 keyboard retry is covered in Chromium. Four simultaneous requests
verified the pinned testnet without any 503, which had failed before the
fix. The gateway still returned 404 for Connect and transaction broadcast.
All 29 Vase identity and parity tests passed.

The preview uses daemon commit `5e8fa08fa05f3ad3cff102d56ee1bac08319a7af`
and binary SHA-256
`4d6cf9616021256b357025b4fc69e084ad0d1255e7da3dd80e23a43d9de94e37`.
It reported one peer and checkpoint
`000020f309c801f2999afc2feea6c541b2c1954fd36f32470bb9c36d7cbb39a2`.
The packaged checksum manifest SHA-256 is
`289a4ea38bd8f9226a02838eec1634da05b407033db24e6c2862084e1a4cca9c`.
Build, identity, baseline logs and browser results are under
`~/repos/lotus-private-release-evidence/vase-reconnect.vRnN3u/`.
This checks a single installed status build and connectivity recovery.
An installed update across two peer-testnet builds, physical devices, and
funded peer-testnet wallet qualification remain open.

## Installed PWA upgrade between two peer-testnet builds

[Private Vase status preview](http://127.0.0.1:54894/live.html) ·
[Verified block 4](http://127.0.0.1:6182/#/blocks/f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000).

The new upgrade test uses two sealed status builds on one disposable
loopback origin. It checks the HTML entry module and the loaded status
bundle in the actual app window, along with the active worker and cache.
The build markers must distinguish the releases before the server starts.
The test forwards only the live `GET /node-profile` read to the pinned
gateway. The alternate origin has no signing or broadcast routes.

The installed Chromium app kept the old build while the new worker waited.
After quitting Chromium and relaunching the installed app in the same
profile, it loaded the new bundle and retained origin storage. The app
then opened its offline shell without showing a verified block. On
reconnect it made a fresh identity read and linked to the same indexed
block. WebKit loaded the new build after closing the old tab and
reloading, with origin storage retained. This was a WebKit tab journey.
The installed macOS or iOS Safari update remains unverified. This preview
has no wallet balances or keys to retain during an update.

Closing and immediately relaunching just the Chromium app window is
still broken. The first probe saw the old bundle with the new cache
already present. DevTools showed the old worker still handling the
document navigation as the new worker had been installed. The exact
reproduction can also stall before rendering a verified status.
Enable `VASE_PWA_REQUIRE_FAST_REOPEN=1` to run that check. The normal
restart test does not prove a seamless background upgrade.

The first simulated draw at `20261128171` included a first-time app
installer, a Safari-only visitor, a support volunteer, a screen magnifier
reader, an occasional extension user, a privacy-sensitive member and a
browser app developer. They expected the first reopening to show the
new build. The second draw at `20261128172` included someone who rarely
quits Chrome and someone returning to the app after a commute. They
would need a clear way to update from inside the app if closing only
the window could leave it stale. Ask a real tester “How would you tell
whether the app has updated without opening DevTools?”

Both reviewers passed the test at `75e741968e28c29384c6f5bae37b29a5d0a9ff04`.
The two build sources were `80bc07df7b265b9d1e4f6c0fcc8b506f408a1c75`
and `d4015df236cdb64255ff86dfa588db5f242aac0c`. Both used the exact peer
profile and checkpoint in the previous section. Their checksum manifest
SHA-256s are `af5808f400f1547f3e9b4e38a1423ba312ccab02071644e5b3fa7a78dd240441`
and `d5ba2ddb06d113f483ed2bf7655d401ca80def8977d98f14c79d9c10178e8b45`.
The regtest upgrade comparison and all 29 identity and parity tests passed.
The artifacts, exact passes, and fast-reopen failure are under
`~/repos/lotus-private-release-evidence/vase-peer-upgrade.iSuKKn/`.

To repeat, build both status packages with the same disposable
`VITE_VASE_LIVE_PORT` and the same testnet profile, checkpoint, and explorer
origin. Set `VASE_PREVIOUS_SHELL` and `VASE_LIVE_OUT_DIR` to those packages.
Set `VASE_PWA_TESTNET_GATEWAY` to a separate active loopback read-only
gateway. Set `VASE_TESTNET_EXPLORER_ORIGIN` and
`VASE_TESTNET_EXPECTED_TIP` to its explorer origin and pinned RPC tip.
From `wallets/vase-web` run `node tests/pwa-update.mjs`.

For the funded regtest upgrade, build two distinct wallet revisions with the
same explicit `VITE_VASE_LIVE_PORT` and set `VASE_PREVIOUS_SHELL` and
`VASE_LIVE_OUT_DIR` to those two builds. Keep the separate private Vase
gateway connected to the isolated daemon and set
`VASE_PWA_REGTEST_GATEWAY` to its loopback origin. Use the same
`VASE_RPC_PORT`, `VASE_CHRONIK_PORT`, `VASE_REGTEST_COOKIE` and
`VASE_REGTEST_CHECKPOINT` as that gateway.

The funded check opens the older wallet as an installed Chromium app, funds
it, sends a real regtest payment and verifies the mined transaction through
RPC and Chronik. It then reopens the installed wallet after updating and
checks the unlocked balance, receiving address and confirmed payment.
Finally it restores the wallet from the recovery code in fresh Chromium
and WebKit contexts. It checks the balance, address, original funding receipt
and the original confirmed send by transaction ID. A recovered send shows
the net debit from the wallet, including any fee. Original recipient and fee
details remain in the sending browser. The test does not print the recovery code.
The peer-testnet status update and the funded regtest update have separate
results. Qualify the payment-enabled hosted build and Safari installation
separately before release.

The SDK checks confirmed spends of owned outputs within a single pinned
Chronik snapshot. Its real regtest suite covers sends with and without
change, self-transfers and a reorganized spend. A recovery code cannot
recreate a pending send from another browser.

## Apply the next status update without quitting the browser

[Private Vase status preview](http://127.0.0.1:54893/live.html) ·
[Verified explorer block](http://127.0.0.1:6182/#/blocks/f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000).

The read-only status app now offers **Update Vase** when a release is waiting.
The action refreshes only the window that chose it. Another open window can
keep using its existing view and update when ready, even if it misses
the browser's `controllerchange` event. The confirmation appears when the
worker controlling the reloaded page reports the exact expected release.
This update command is absent from the regtest and practice workers.
The status launcher cannot send the update command.

The worker records its active build and the previous active build separately
from any downloading releases. It serves the previous build's static assets
to a window that started opening just before promotion. A failed download
leaves the running app usable. A rollback keeps files from the build it
replaces. Network identity and transaction endpoints are outside the
offline cache.

The first simulated draw at `20261128181` included returning wallet
owners, a keyboard reader, a support volunteer, a maintainer, a person
helping family, a privacy-sensitive member and someone who never quits
Chromium. They wanted a visible action and a way to know it had taken
effect. At `20261128182`, the second draw included a merchant with several
tabs, a Safari-only visitor, a shared-laptop reader, an extension tester,
a keyboard reader, a second-language reader and a volunteer. They wanted
to keep the other tab open and know what happens if the connection drops.
These reactions are simulated. Ask a real visitor to update after the
connection drops once and explain how they know the new version is running.

Two independent reviewers passed exact
`1d80be0e983127a676dd1d95e036d522b3024cbe`. The installed Chromium
journey verified detection after reconnect, keyboard activation, offline
feedback, a lost activation message and retry, an incomplete precache,
an unrelated cache left intact during activation, and rollback with the
prior bundle retained. Playwright WebKit updated two live tabs with
`controllerchange` suppressed at 320 px and 200% text. Both loaded the
expected upgraded bundle, retained origin storage, and reverified
the same private peer and explorer block. Regtest's prior install and
update behavior and all 29 identity and parity tests passed.

The two action-capable builds used the same source and profile, with
different explorer ports reaching the same native index. The separate
rollout check migrated the older build, which has no **Update Vase**
button, after restarting Chromium. Immediate relaunch of that older
build remains unqualified. Installed Safari still needs a native update
test. The preview remains read-only.

The packaged checksum manifest SHA-256s are
`35e3afc8d7769266761928c06abae8285fb6fea17a2dbf909e0a1afc9215a4bf`
and `7c023caeb95e855d41f93df244c3864e068985ef6d1a30c36703e8563034a48e`.
The private preview manifest SHA-256 is
`f01a967fed85ae475692f961e79d16641004b6fc24ac0dd1774598f7e2c41701`.
The exact built artifacts, checksums, and browser logs are under
`~/repos/lotus-private-release-evidence/vase-status-update.ZH8COD/`.

## Peer status and a separate funded review lab

[Peer-enabled status preview](http://127.0.0.1:54893/live.html) ·
[Private first-funds journey](http://127.0.0.1:54640/get-started/#get-xpi) ·
[Isolated Vase wallet](http://127.0.0.1:54641/live.html) ·
[Confirmed wallet payment](http://127.0.0.1:54642/#/transactions/by-id/fe294e535b1150045084d7b2bbba1c2edcc2a8df54b3e1f5773bc7f77ec227a6).

The provisional peer-enabled testnet reported profile
`lotus-v2-testnet-placeholder-5e8fa08f`, one connected peer, height 4,
and block-one checkpoint
`000020f309c801f2999afc2feea6c541b2c1954fd36f32470bb9c36d7cbb39a2`.
Four concurrent status reads and the narrow Chromium and WebKit
journeys verified the same checkpoint and the block in its explorer.
Both Browser Connect and the broadcast route remained unavailable.

The private first-funds review now points to its own running wallet
and explorer. Set `LOTUS_REVIEW_WALLET_PORT` and
`LOTUS_REVIEW_EXPLORER_PORT` when generating the review site at a
custom loopback origin. The public build excludes these destinations.
The custom review continues to offer the saved historical receipt
without linking it to a different ledger. Two independent reviewers
passed application commit `91ed707a71982a64508a203cd391c47b10042772`.
Chromium and WebKit followed Get started into the working wallet and
used the same explorer to locate its exact transactions.

The funded lab used a new disposable datadir, zero peers and disabled
networking, with block-one checkpoint
`32ba55687af17d859f9e67871beb6c8bd87107178e262df16d21d16c92a480cb`.
Chromium signed and submitted two direct wallet transactions. The
unpacked Chromium extension also opened the wallet, where the tester
authorized two more. Native Chronik confirmed all four at heights
103, 104, 206 and 207. Each run checked the signed bytes, recipient and
fee against RPC and Chronik, and recovered the first receipt after
reload. This funded run used regtest. The peer-enabled preview serves
status only.

- Daemon SHA-256 `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`
- Wallet direct run log SHA-256 `c1d7a882ff469b60481e6ce738fe8d2e67cdc8118f0805281089c1141c3904be`
- Runtime configuration, launcher, exact transaction IDs, logs and isolated state in
  `~/repos/lotus-private-release-evidence/private-funds-live.yGz2tJ/`

The next funded testnet checkpoint requires approval for native
wallet signing on the exact peer-enabled profile. The public network
identity and Browser Connect signing remain separate decisions.

## Restored the live explorer link from Vase

[Private Vase status](http://127.0.0.1:54893/live.html) ·
[Indexed block 4](http://127.0.0.1:6182/#/blocks/f1dc59495d5ee0f0164fc6de5980a6c7b20c365db946f8a9739bee17725a0000).

The browser could reach Vase and Chronik, but the explorer on port 6182
had stopped. The restored loopback explorer uses the same running Chronik
on 5088 and the pinned block-one hash
`000020f309c801f2999afc2feea6c541b2c1954fd36f32470bb9c36d7cbb39a2`.
Vase reported one peer and RPC height 4. Direct Chronik and proxied Chronik
agreed on genesis, signing ChainID, index profile, indexed tip, and
checkpoint. Standard byte reversal matched the RPC hashes. An isolated
proxy configured with the different block-one checkpoint from the other
instance of this profile returned HTTP 503 for readiness and the block
read.

The browser-facing source checkout was
`fc790c8eb9679900b11aabdebb8db8cb411defba`. Both running daemon executables
had SHA-256
`da8c4ac70a168dd05893d1d006d211cd731a5e07c0172d90f3e9d8867f5c96d6`.
This is the existing read-only preview rather than the separate qualified
Linux release artifact. Its Chronik status does not advertise finality.
No peer, chain state or public endpoint was changed.

Chromium and WebKit followed Vase's live link at 320 px with 200% text
and opened the exact indexed block. They also passed the separate
explorer route, output search and keyboard tests. The installed Chromium
PWA recovered the same testnet after going offline and reloading. All 31
explorer tests passed with the deployment environment removed. The first
Vase browser run timed out on the recovery step for an injected HTTP 503.
The existing full suite passed on two subsequent runs. Browser Connect
and broadcast returned 404 in the status gateway.

The logs and receipt are in
`~/repos/lotus-private-release-evidence/peer-explorer-restore.S1LB0X/`.
`profile-proof.json` SHA-256 is
`3977fd8552b50c6c5d35ec5e277aa219e478fe974fa74a14924383e417b94b23`.
The funded native testnet signing check still requires approval for the
exact profile and native intent flow.

## Reach both working labs from the private site

[Get started](http://127.0.0.1:55815/get-started/#get-xpi) ·
[Explorer choices](http://127.0.0.1:55815/developers/explorer/).

The integrated site can select separate loopback ports for its own origin,
the read-only testnet pair, and the funded regtest pair. Use the port
variables in the site README. The standard containers and default ports
remain supported. The site rejects a remote URL where a port is expected.
A public build ignores the preview settings. Serving the private files
on a different origin also leaves the local links hidden.

The browser roles were a first-time testnet reviewer who wants a real
block and a prospective payer who wants a wallet with a working explorer.
They needed the Explorer navigation to offer a choice when two private
networks were enabled. Chromium and WebKit followed read-only status and
the same indexed block from Wallets, Get started, and the explorer
overview. They separately opened the funded Vase regtest wallet and found
the two existing payments at heights 103 and 104 in that lab's own
explorer. The recorded marketing payment kept its separate saved receipt.
Both engines confirmed the configured-origin restriction after Vue
mounted. These checks read existing wallet payments.

The testnet container had exited when the first site journey reached
Vase. Restarting that same loopback-only container brought back one peer,
the same block-one checkpoint and the same indexed block 4. The testnet
remains read-only for wallets. Regtest retains its separate checkpoint,
zero peers and disabled network. The two site builds, test logs and
configuration checks are under
`~/repos/lotus-private-release-evidence/first-funds-paired.qsUtDV/`.

Application commit `c88056469c3b5cbd119d30c618d0482cc34467ed`.
Get started HTML SHA-256 is
`06909486ceb150bbc8ac05493ad451d359b01ed8974066802ebabbf309583e9a`
for the private build and
`69d6f7001301a1e48a94f756a76764450fa84fdb5c7b3b025f1ca187fa7dec68`
for the public build.

## Detect a testnet outage from an open Vase tab

[Local status preview](http://127.0.0.1:49868/live.html) forwards its status
request to the existing peer-testnet gateway. At verification time both that
gateway and the explorer readiness endpoint returned HTTP 503. The direct
Chronik request and the container engine's management socket timed out.
The engine log recorded a container query deadline. This is an upstream
availability problem. There was no new observation of the peer count, height,
or index agreement during this outage.

On the first simulated reader draw (`2026112900`), technical newcomers and
short-phone readers treated “Connected” on the open page as current. The
release engineer, skeptic, and node operator needed the last known block
distinguished from a fresh check. On the second draw (`2026112901`), an iPhone
returner, a multiple-tab developer, a slow-connection reader, a skeptic, a
technical newcomer and a large-text reader wanted stale-link handling and a
bounded wait. The revision checks again after 20 seconds in a visible tab,
stops while hidden or offline, and clears the old result before checking on
return. During a periodic check the link identifies the last verified block.
A failed check removes the link, preserves a keyboard route to **Check
connection**, and retries while the tab remains visible. A request times out
after 15 seconds. These are local editorial observations with six roles sampled
per round from the resident reviewer roles, not live participant feedback.

Application commit `6b902febf1257b2ffddacf5e1f83dde2b634e285`. Independent source
re-review passed. Chromium and WebKit used the archived real checkpoint response
plus controlled outage and stalled-request responses to prove retry, foreground
return, idle hidden tab, timeout, keyboard focus, and 320 px at 200% text. A
separate fresh Chromium visit forwarded the actual upstream HTTP 503 and showed
the outage without a block link. All 30 wallet unit tests passed. Full live
peer-testnet recovery and funded signing were outside this verification. Browser
Connect and broadcast remain gated.

The preview HTML SHA-256 is
`bc5587f45e9e81691e4446490159c92c591e7a1ad300a00e888773ec7088e29b`. The final
status script SHA-256 is
`c9253eafdd7b31871e0e24f19d44e29ceefd3031d021989b98d1ce723214df56`.
[Browser and outage evidence](../../../../lotus-private-release-evidence/vase-visible-status.WmQ9to/).
