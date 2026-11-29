# Get started and the testnet reviewer handoff

This is an IMPRD v1.1.0 editorial pass by Codex using simulated English-language readers. The actual generated pages, recorded payment and links were opened in Chromium and WebKit. Simulated reactions are hypotheses for the designers and copy editors. One model and two browser engines cannot establish comprehension across audiences, assistive technology, or languages.

## Brief

Readers should be able to tell a friend what to open first, what the testnet will let them do, and what kind of wallet they need to send or receive. The target is a visitor learning to pay someone they know, including newcomers wary of token promotions. The intended first action is to follow a real recorded test payment. The guide is informational, with moderate product-trust stakes. The opening borrows the founder’s neighbor question from the homepage and keeps the question tied to the details of one payment. The evidence is the existing private regtest receipt and the current read-only testnet wallet with a separate member-mining service.

The accuracy veto caught the old proximity of a read-only status link and an unconditional-looking Receive instruction. The revised copy states the wallet prerequisite and test-fund limit. The archived transaction shows the amount and fee for a test payment. The hosted account can mine only with an existing testnet receiving address. Readers with no such address can still follow the receipt and browse the explorer.

## Simulated reader pool

The first six are present in each round to cover accessibility, human voice, and the two strongest skeptical readings. Pool entries list audience, accessibility, engagement and confidence weights in that order. The voice critic has an additional ×1.2 weight.

| ID | Reader and what they look for | Weight inputs |
|---|---|---|
| 1 | Second-language newcomer who wants to know what the other person gets | 1.5 × 1.5 × 1 × 8 |
| 2 | Shift worker scanning on a short phone, looking for one no-cost action | 1.5 × 1.5 × 1.3 × 9 |
| 3 | Keyboard-only reader who needs a named action and a direct destination | 1.5 × 1.5 × 1.2 × 8 |
| 4 | Local copy editor listening for generic prompts and founder cadence | 1 × 1 × 1.2 × 8 × 1.2 |
| 5 | Consumer advocate looking for promises that mining pays cash | 1.5 × 1 × 1.2 × 9 |
| 6 | Wallet reviewer looking for a contradiction between status and sending | 1 × 1 × 1.2 × 9 |
| 7 | Sibling who wants to send the guide to a recipient | 1.5 × 1 × 1 × 8 |
| 8 | Small merchant who needs to know whether they can pay for supplies | 1.5 × 1 × 1.2 × 8 |
| 9 | Young worker looking for a way to try it without buying in | 1.5 × 1 × 1 × 8 |
| 10 | Freelancer who wants an amount and fee before offering to take Lotus | 1 × 1 × 1.2 × 8 |
| 11 | Developer checking which chain the receipt belongs to | 1 × 1 × 1.2 × 9 |
| 12 | Older cash user who prefers a concrete bill to a protocol explanation | 1 × 1 × 1 × 8 |
| 13 | Neighbor organizing a first Lotus meetup and looking for a shareable demo | 1.5 × 1 × 1 × 8 |
| 14 | Community newsletter editor who wants an honestly labeled link | 1 × 1 × 1.2 × 7 |
| 15 | Volunteer helping a first-time recipient back up a wallet | 1.5 × 1 × 1 × 8 |
| 16 | Reviewer opening the browser wallet to compare it with the phone app | 1 × 1 × 1.2 × 9 |

## Trajectory

The remaining three personas per round came from Python Random(20261129). Each score string measures comprehension, style, human voice, shareability and fidelity. Fidelity has a 1.4 multiplier. These are qualitative simulated judgments on the rendered pages.

| Pass | Sample in score order | Scores | Weighted composite |
|---|---|---|---|
| Starting hosted page | 1, 2, 3, 4, 5, 6, 7, 13, 11 | 67567, 67667, 67657, 67766, 67656, 67656, 67766, 67556, 77767 | 6.27 |
| Wallet prerequisites and early action | 1, 2, 3, 4, 5, 6, 9, 7, 13 | 87778, 77767, 87778, 77777, 87778, 87768, 87778, 87878, 77777 | 7.25 |
| Short neighbor question and prerequisites | 1, 2, 3, 4, 5, 6, 11, 9, 10 | 88878, 88878, 88878, 88888, 88778, 88778, 88888, 88878, 88878 | 7.81 |
| Same copy with a fresh read | 1, 2, 3, 4, 5, 6, 7, 8, 14 | 88878, 88878, 88878, 88888, 88778, 88778, 88878, 88878, 88888 | 7.81 |

The first simulated sample thought the nearby Receive steps might apply to the status page. The consumer advocate wanted the test-reward value stated with the mining link. The meetup organizer would share the receipt only if it was clear that the group could look at it immediately. The first revision defined the wallet prerequisite and the reward limit. Its generic opening also pushed the first action to about 578 px on a 568 px phone, so the copy and layout audit sent it back.

The shorter neighbor question recovered the founder’s cadence and moved the receipt action back above the fold. It kept the label “recorded” in the link and identified the historic transaction as testnet material in the first paragraph. The accessibility checks found all final simulated readers at 8 in comprehension. Approximate Flesch-Kincaid grade was 4.2 in the starting render and 4.3 in the final render. The browser replay checked the link at 320 × 568 and checked horizontal overflow at 200% text. Keyboard activation led to the actual archived 1.234567 test XPI receipt with its 0.000287 test XPI fee.

The writing audit retained the familiar payment rather than adding a promotion line. The shareability audit favored forwarding the receipt as a concrete reading of how a payment works. The accuracy audit verified the difference between the testnet explorer, the read-only status page and a wallet with spending capability. Marketing omits the mining action. Hosted copy puts “already have a receiving address” before it. The last fresh draw raised no further copy revision. Its persistent objection was practical availability for someone arriving without a wallet. The hosted read-only preview needs a separate path toward wallet creation and payment qualification.

For real interviews, ask **“You don’t have a Lotus wallet yet. What would you try from this page today?”** Watch the first click before saying what you expected.

Candidate `56dded3b9d0f652c4d2531bed3a7775fa3b351f2`. Generated before, draft, hosted and marketing pages and browser logs are in
`~/repos/lotus-private-release-evidence/peer-runtime-recovery.ild6I7/first-use-editorial.lbtW3K/`.
The hosted build was exercised through an origin fixture. No public routing or deployment changed.
