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
