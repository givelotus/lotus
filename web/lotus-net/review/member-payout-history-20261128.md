# Member mining payout history

[Generated account preview](http://127.0.0.1:4985/review/account/) · [Matching Vase](http://127.0.0.1:4791/live.html) · [Matching explorer](http://127.0.0.1:4792/)

What brings a miner back after their first session? A verified receipt they
can find even when someone else mined the block. The old account showed an
estimate and the output from a block the current tab found. The new panel
reads confirmed native coinbase outputs for the linked receiving address.
It keeps the per-session estimate separate and directs the member to Vase
for spendability.

## IMPRD v1.1.0

Informational copy for English-speaking preview members learning to mine and
check a wallet receipt. The action is to revisit the account and open a reward
in the explorer. The funds are test funds, the account is private, and the
copy claims neither a real-money return nor a pool attribution Chronik cannot
supply. The voice is short, direct and practical. Three rounds used AI-simulated
readers and Codex-assisted browser observation. These judgments find plausible
friction. Real readers, especially assistive technology users, can give
stronger evidence. Scores are specific to the English interface, this model,
and this sample. Forwardability and persuasion were outside the informational
task.

Selected pool of 17 lenses. A second-language first miner, B mobile skimmer,
C keyboard and screen-reader user, D generated-prose critic, E skeptical pool
accounting reviewer, F privacy reviewer, G hobbyist miner, H mobile data user,
I verified member with no linked address, J wallet developer, K buyer skeptical
of rewards, L miner who found no paying block, M meetup host demonstrating the
app, N V1 miner, O member checking whether a reward is spendable, P maintainer
checking canonical history, Q returning wallet user. A–F appeared each round.
Three additional lenses were drawn without replacement using
`random.Random(2026112812)`. Scores are understanding, style and human voice.

| Round | Draw | Scores for A through F, followed by the three drawn readers | Weighted composite |
| --- | --- | --- | --- |
| Before | P L K | 577 · 577 · 467 · 677 · 467 · 677 · 577 · 467 · 577 | 6.13 |
| Revised | G O J | 888 · 888 · 888 · 788 · 888 · 888 · 888 · 888 · 888 | 7.98 |
| Confirm | K G L | 888 · 888 · 888 · 788 · 888 · 888 · 888 · 888 · 888 | 7.98 |

Weights apply reader relevance, accessibility, engagement and confidence.
The resulting weights for A–F are 18, 23.4, 24.3, 10.08, 16.2 and 10.8.
Weights for P, L, K, G, O and J are 10.8, 12, 12, 16.2, 12 and 10.8.
Accessibility got its 1.5 multiplier and the prose critic got 1.2. Confidence
was 7–9. The opening changed from a reference to Vase for other payouts to
“See rewards sent to the address you linked, including from blocks other
people mine. Vase shows what you can spend.”

The signed-in baseline browser visit confirmed that the account had no
history region. Readers A and B could understand the need to start and stop.
C could find the mining action and lacked a return path for rewards. D favored
a direct “See rewards” instruction. E wanted a claim limited to block rewards
and F wanted the address context explicit. P wanted the observation height.
L wanted earlier work to appear after a different miner's block. K wanted
exactly what could be spent. After revision, G could find a reason to return
after a test session. O found the spendability answer in Vase. J could open the
exact transaction and check the output. The last draw could identify the
action and what a missing payment meant. The strongest reason to sign up was
seeing the direct relationship between the linked wallet and the shared work.
The trust signals were block height, amounts in test XPI and the link to the
exact explorer record. Rescoring left no major wording change.

Accessibility audit covered short copy, direct headings, live result status,
320-pixel viewports, 200 percent text size and keyboard focus. The authenticity
audit kept action verbs and left out sales language. The persuasion audit checked
that opt-in still precedes work and the history creates no demand to mine again.
The accuracy audit checked native amounts, canonical tip, address and reorg
behavior. The sharing audit was outside the informational scope.

## Engineering and browser evidence

- Code tested and independently reviewed at
  `22b2ded212dade8c3cf39ad774ee0bc4694c2af2` on
  `pilot/lotus-member-pool`. Preview files were generated from that exact code.
- The real-daemon regression paid the first member in a second miner's block,
  removed that reward when the block was invalidated, and retained the earlier
  reward after restart. The test also exercises distinct block-one checkpoints,
  shared checkpoint with divergent equal-height tips, cross-account scope,
  25-item pagination, and a stale cursor. An independent reviewer advanced
  the actual tip during a history read and reproduced the 409 refresh response.
  All 31 member tests passed.
- Chrome opened the new panel, verified an empty payout page, chose to mine
  and checked the resulting 627.501033 test XPI on the member page against
  Chronik. Both the history link and the Vase receipt opened transaction
  `5f22cd318f78c7b8ad0fbb46b042634b6abbee1ab0d054dcd58e478e5e153ba8`
  at block 10 on the same instance. Chromium and WebKit passed all 18 applicable
  site persona journeys on the generated preview. The targeted journey covered
  the account and wallet pairing on both engines. GPU mining was tested in Chrome.
  A separate browser check loaded 26 real coinbase outputs across two pages
  in both engines. Keyboard activation showed the last output, restored focus
  to the heading and fit a 320-pixel screen at 200 percent text size.
- The preview uses a private service on port 4986 and sets
  `LOTUS_MEMBER_POOL_CHRONIK_PORT` to the local node's Chronik port.
  Users with no configured payout index still have the earlier mining view.
  Use the verification mail in
  `/private/tmp/lotus-payout-preview.iGnGAH/outbox` to sign in with a disposable
  account. Browser logs and the isolated build log are in the same state folder.
- The first build reused a shared Nuxt cache and failed during prerender.
  The generated preview passed after copying the existing dependencies into
  the isolated checkout without that cache. The project files needed no change.

The independent daemon lane now has a private two-peer checkpoint on
`5e8fa08fa05f3ad3cff102d56ee1bac08319a7af`. The local DNS retry also completed.
The account preview continues to use the older isolated regtest profile.
Repeat the real wallet, native explorer and mining checks on the exact
peer-enabled profile before changing the preview's network binding. The
public identity and exposure still require owner approval.

## When a confirmed reward matures

[Private mining account](http://127.0.0.1:8083/review/account/).
Mining payouts now give the number of blocks still needed or say **Mature**.
The countdown uses the same verified RPC and Chronik tip as the payout page.
It uses the existing Vase regtest fixture only when the network, genesis,
signing identity and receiving prefix match. A mature historical reward can
already have been spent. The account sends readers to Vase for the available
balance. The older daemon wallet's label waits one extra confirmation.
This countdown follows Vase and the daemon's next-block consensus rule.

The first reader draw at `20261128105` gave a returning miner,
recipient of another worker's payout, battery-conscious member and
first miner. They understood that the reward had arrived but wanted to
know why Vase still showed zero and whether they had to keep mining.
The second draw at `20261128106` gave a mobile reader using large type,
merchant waiting to be paid, wallet newcomer and first miner. They could
find the countdown next to the exact reward. The merchant prompted the
distinction between maturity and today's balance. These are simulated
reactions. Ask a real miner “If your history shows a reward with one block
left, what would you expect Vase to show now?”

Both independent reviewers passed `2ecca64dc22c5ad14e243e3feccc502363b2844e`.
All 54 member tests passed with the retained daemon enabled. The real
RPC and Chronik test covered rewards from another miner, restart, one
remaining block, maturity and a one-block reorganization. A clean Chrome
run mined test XPI with WebGPU, then matched the history row, Vase receipt
and explorer to native transaction
`c5115e1b1713e7a69f80e71d9268883fd0c8cb5c8e028928e7cfba58b134f16b`
at height 2, for 4,937.499714 test XPI. WebKit passed onboarding, linking
and the explicit start boundary. No WebKit GPU result is claimed.

A second run used fresh browser-generated Vase addresses on the same
isolated regtest node. Chromium and WebKit both saw 99 blocks remaining,
then one, then **Mature** after an actual block. Vase went from zero to a
positive available balance at the same boundary. Invalidating only the
last block restored the account's one-block wait. Both ran at 320 px with
200 percent account text. The checkpoint is
`437bd24119e9a1e1e6560bbefcf0834a3c469b01f804d71c79da8e09eb90ef11`.
Browser logs, two screenshots, and the verification script are under
`/tmp/lotus-maturity-proof.qPYrhb`. This preview and evidence use private
regtest. A separate peer-enabled testnet still needs funded wallet
qualification and its network approval gates.

## Return to an earlier payout page

[Private mining account](http://127.0.0.1:7703/review/account/) ·
[Vase on the same regtest node](http://127.0.0.1:7705/live.html).
Members can move backward and forward through confirmed rewards. The page
number and controls appear before the results. Keyboard navigation moves
focus to the page number after a successful page change. If the chain
advances while a cursor is open, the page clears its old results and
focuses the explanation. Refresh payouts is the next keyboard stop and
starts from Page 1.

Seed `20261128112` first drew a short-phone reader, payment newcomer,
reader waiting for spendability and reader with a slow connection. The
old preview reached older rewards but the only way back was to start over.
The second draw included a merchant, keyboard reader, returning miner
and reader with a slow connection. The first implementation made them
cross the list again for every page change. The final draw included a
skeptic, wallet developer, reader with a slow connection and keyboard
reader. They could move repeatedly and find the recovery action beside
the chain-change message. These are simulated reactions. Ask a real
miner “After a payout disappears when the chain changes, what evidence
would help you know whether it returned?”

Two independent reviews passed `ff45edf82f723670f870a641baf5e4ab125a40a0`.
Baseline Chromium reached Page 2 and failed to find Previous page. In
the exact preview, verified Chromium and WebKit accounts used the
same 51 real regtest rewards. Both moved through 25, 25, 1, 25, and 25
rows using successive keyboard actions at 320 × 568 and 200 percent
text. The first WebKit run used plain Tab and skipped the expected
control. The passing run used Option–Tab with the host's current keyboard
settings. A new real block invalidated the Page 3 cursor, returning 409.
Both browsers then refreshed to Page 1 and opened exact native reward
`008e13ffbf00d0b96ae1b48d6a910c47a474c8d620f998ba5b0238e8efe2a009`
in the local explorer. The test invalidated only its extra block after
each run. The preview uses block-one checkpoint
`367703ff29062d8079dbd720d5b68794aa61fd9cff66ac5354867420a5ebb42a`.
[Apple's keyboard navigation reference](https://support.apple.com/en-ca/guide/safari/cpsh003/mac)

All 54 member tests passed with the disposable daemon check enabled.
Browser receipts, screenshots, binary checksums and the harness are in
`~/repos/lotus-private-release-evidence/payout-paging-20261128/`. Use the
private `preview-members/outbox/` for verification and the address in
`receiving-address` to see the 51 funded records. The node has peer
networking disabled. These receipts were funded by regtest block generation.
