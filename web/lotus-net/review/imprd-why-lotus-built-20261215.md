# IMPRD run: "What we added" section of Why Lotus

Date: 2026-12-15. Method: IMPRD skill with kernel `iterative-multi-perspective-rhetorical-debugging-v1.1.0-runtime.md`, **Mode C (marketing and landing-page copy)**. Voice guides loaded before round 1: `latex/VOICE.md`, `latex/blogs/STYLE.md` (read only).

The claims were settled first by the IMPCD run in `impcd-why-lotus-built-20261215.md`. This run changed wording and structure only. Every draft was regenerated from that ledger; where a draft said something the ledger does not, the accuracy audit removed it.

All personas are one model's simulations. No real reader took part. The machine-tell numbers are real tool output.

## Manipulation audit (before round 1)

- The copy asks a reader in a censored country to rely on it. A persuasive version that hid the limits could get someone hurt. The limits paragraph is therefore fixed in place beside the claim and was never traded for persuasiveness.
- No urgency, scarcity, social proof or price talk is used. No claim of being first.
- "We think that is a real advance" is marked as opinion.

## Content analysis

- Primary message: Lotus added its own engineering on top of inherited work, and the largest piece is a block announcement that stays a few hundred bytes however full the block is.
- Target audience: people who already follow cryptocurrency and reached the lower half of the Why Lotus page: home and small-pool miners, Bitcoin-literate sceptics, developers from Bitcoin Cash and eCash, and people who want to run a node on a censored network. They know what a block and a miner are. They resist marketing claims and unfamiliar brand names.
- Intended action: read the specifications, or run a node.
- Stakes: MEDIUM to HIGH. Professional platform, and one passage bears on personal safety. Persona simulation is not sufficient for that passage; a circumvention practitioner should read it before anyone relies on it.
- Content type: informational with a persuasive aim.
- Voice to keep: first person plural, plain statements of what is and is not ours, honest limits, a closing invitation.

## Persona pool (18)

Target: T1 home miner (enthusiast); T2 Bitcoin-literate sceptic; T3 Bitcoin Cash or eCash developer who half agrees; T4 small pool operator; T5 would-be node operator in a censored country.
Adjacent: A1 crypto journalist; A2 web developer new to crypto; A3 merchant; A4 investor skimming.
Experts: E1 node implementer; E2 censorship-circumvention researcher; E3 security auditor.
Accessibility (1.5x): X1 non-native English reader; X2 attention-limited reader; X3 screen-reader user.
Machine-tell critic (1.2x): M1.
Hostile: H1 Bitcoin maximalist looking for a line to screenshot; H2 rival-chain engineer hunting overclaims.

Weights: target 1.5, adjacent 1.0, accessibility 1.5, machine-tell 1.2, each multiplied by confidence. Overall = (U + S + HV + F + P + 1.4 VF + 1.3 Pa) / 7.7.

## Machine-tell Stage 1, every draft (exact tool output)

Command: `conceptual-refinement/.venv/bin/python conceptual-refinement/tools/machine_tell_ensemble.py <draft>`; vale with `latex/.vale.ini` (the `ai-tells` package).

| Draft | Words | Ensemble AI% | Desklib% | RADAR% | Curvature z (AI%) | Perplexity | Burstiness CV | vale errors / warnings | Paragraphs >= 55% | Highest paragraph |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 996 | 30.4 | 3.6 | 1.2 | 4.69 (97.1) | 40.84 | 0.462 | 21 / 0 | 2 | 79.0 |
| 1 | 1057 | 32.2 | 4.4 | 4.5 | 5.425 (98.7) | 37.09 | 0.396 | 2 / 0 | 6 | 86.1 |
| 2 | 1120 | 30.7 | 2.3 | 3.6 | 4.638 (96.9) | 37.03 | 0.414 | 2 / 0 | 5 | 74.2 |
| 3 | 1107 | 32.7 | 3.0 | 9.0 | 5.063 (98.1) | 36.26 | 0.424 | 0 / 0 | 4 | 77.9 |
| 4 | 1105 | 31.8 | 3.1 | 6.7 | 4.683 (97.1) | 37.13 | 0.446 | 1 / 0 | 4 | 62.4 |
| **5 (published)** | 1081 | **31.9** | 3.2 | 6.7 | 4.727 (97.2) | 37.0 | 0.426 | **0 / 0** | 4 | 62.4 |
| 6 (rejected) | 1026 | 29.6 | 0.7 | 0.9 | 4.435 (96.2) | 38.5 | 0.386 | 2 / 0 | 5 | 87.5 |

Word counts are `wc -w` of the draft file and include headings. Draft 5's flagged paragraphs: the pull-quote (62.4), the browser paragraph (58.2), the joining paragraph (57.6), the closing (61.8). In every case RADAR alone drives the figure; Desklib is between 16 and 25.

The ensemble is 0.55 x the mean of the two neural classifiers + 0.30 x the curvature figure + 0.15 x stylometry. In draft 5 the classifiers contribute 2.7 points and stylometry 0; the curvature term contributes 29.2 of the 31.9. Curvature measures how predictable each word is to a language model. It did not move below z = 4.4 in any draft.

## Hard gates on the published draft

| Gate | Result |
| --- | --- |
| vale errors = 0 | **pass** (0 errors, 0 warnings, 0 suggestions; down from 21) |
| No paragraph at or above 75% | **pass** (highest 62.4) |
| Ensemble below 20% | **fail** (31.9; 30.4 before) |
| Accessibility personas at or above 7 on understandability | pass, narrowly (X1 7, X2 7, X3 8) |
| Mean human voice, voice fidelity, passion at or above 7 | pass (7.2, 7.1, 7.1) |
| No hostile finding unanswered | **one open**: the page says anyone may spend an expired coin and how to avoid it, and gives no reason for the rule. The evidence states none; only the author can |

## Machine-tell Stage 2, structural counts

| Pattern | Draft 0 | Published |
| --- | ---: | ---: |
| Bold-lead items (the phase-one draft had 12) | 0 | 0 |
| Antithesis ("X, not Y") | 2 | 1 ("agreement, not finality") |
| Tricolons flagged by vale | 7 | 0 |
| Semicolons | 4 | 0 |
| Em dashes | 0 | 0 |
| Mic-drop closers | 0 | 0 (one light paragraph ending, "but we will take the perk") |
| Explainer headings ("Why X matters") | 0 | 0 |
| Rhetorical questions | 0 | 1 |
| Pull-quotes | 0 | 1 |
| Section weight in words | 60 / 250 / 230 / 110 / 75 / 230 / 25 | 65 / 330 / 250 / 110 / 85 / 215 / 27 |

## Score trajectory (weighted means over each iteration's sample)

| Iteration | Understandability | Style | Human voice | Forward-ability | Persuasiveness | Voice fidelity (1.4x) | Passion (1.3x) | Overall |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 (draft 0) | 6.6 | 5.7 | 5.7 | 4.6 | 5.9 | 5.8 | 5.7 | 5.72 |
| 2 | 7.4 | 6.8 | 6.6 | 5.9 | 6.9 | 6.6 | 6.6 | 6.68 |
| 3 | 7.7 | 7.1 | 7.0 | 6.3 | 7.1 | 6.9 | 6.9 | 6.99 |
| 4 | 7.9 | 7.3 | 7.2 | 6.5 | 7.3 | 7.1 | 7.0 | 7.17 |
| 5 | 7.9 | 7.3 | 7.2 | 6.5 | 7.3 | 7.1 | 7.1 | 7.19 |
| 6 | 7.9 | 7.3 | 7.2 | 6.5 | 7.3 | 7.1 | 7.1 | 7.19 |

Iteration k scores draft k-1 and produces draft k.

## Iterations

### Iteration 1 (draft 0)

Sample (9): T2, T5, A2, E2, X1, X2, X3, M1, H1.

| Persona | U | S | HV | F | P | VF | Pa | Confidence |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T2 | 7 | 6 | 6 | 5 | 6 | 6 | 6 | 8 |
| T5 | 7 | 6 | 6 | 6 | 7 | 6 | 6 | 7 |
| A2 | 6 | 6 | 6 | 5 | 6 | 6 | 6 | 7 |
| E2 | 8 | 6 | 6 | 5 | 7 | 6 | 6 | 8 |
| X1 | 6 | 6 | 6 | 4 | 6 | 6 | 6 | 7 |
| X2 | 5 | 5 | 6 | 4 | 5 | 6 | 5 | 8 |
| X3 | 7 | 6 | 6 | 5 | 6 | 6 | 6 | 6 |
| M1 | n/a | 5 | 4 | n/a | n/a | 5 | 5 | 9 |
| H1 | 7 | 5 | 5 | 3 | 4 | 5 | 5 | 8 |

- A. Accessibility: fail. X1 stalls on "dearer side", "pads", "connected out". X2 loses the SnapBlock section because it opens with mechanism and no stated problem.
- B. Authenticity: mixed "we" and "I"; "I want to be honest" is a formula (vale agrees).
- C. Persuasion: Mode C wants the problem named before the solution. The SnapBlock section does not name one.
- D. Viral: no quotable line.
- E. Accuracy: "the fund's address" names a fund the reader has never met. All else matches the ledger.
- M1: 21 vale errors (7 tricolons, 4 semicolons, 2 formulas, "a handful", two "therefore", others). Closing paragraph at 79%.
- H1 would screenshot "After expiry anyone may spend the coin and keep its value." The remedy is on the page; the reason is not.
- Changes (support above 70%): open SnapBlock with the announcement problem; add the pull-quote; split every tricolon; remove semicolons; "more expensive side" for "dearer side"; rework the closing.

### Iteration 2 (draft 1)

Sample (9): T1, T4, A1, E1, X1, X2, X3, M1, H2.

| Persona | U | S | HV | F | P | VF | Pa | Confidence |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T1 | 8 | 7 | 7 | 7 | 7 | 7 | 7 | 7 |
| T4 | 8 | 7 | 7 | 6 | 7 | 7 | 7 | 8 |
| A1 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 7 |
| E1 | 8 | 7 | 7 | 6 | 7 | 7 | 7 | 9 |
| X1 | 7 | 7 | 7 | 5 | 7 | 7 | 6 | 7 |
| X2 | 6 | 6 | 6 | 5 | 6 | 6 | 6 | 8 |
| X3 | 8 | 7 | 7 | 6 | 7 | 7 | 7 | 6 |
| M1 | n/a | 6 | 5 | n/a | n/a | 6 | 6 | 9 |
| H2 | 8 | 7 | 6 | 5 | 6 | 6 | 6 | 8 |

- A: X2 still at 6; the numbers paragraph reads as a spec line.
- E: E1 notes "Peers already hold the transactions" is right only because Snowstorm ran; acceptable beside the previous paragraph.
- M1: vale 2 ("block's 134-byte header" noun stack; "Every rule above" blanket claim). The numbers paragraph is at 86.1%.
- H2 checks "looks like ordinary encrypted web traffic" first and finds the limits paragraph directly under it. Answered. H2's open point: "a real advance" has no measured benchmark behind it.
- Changes: rewrite the opening of SnapBlock and the numbers paragraph; explain why a web page can reach a node; add a lead sentence to the joining paragraph; shorten the closing.

### Iteration 3 (draft 2)

Sample (9): T2, T3, A3, E3, X1, X2, X3, M1, H1.

| Persona | U | S | HV | F | P | VF | Pa | Confidence |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T2 | 8 | 7 | 7 | 6 | 7 | 7 | 7 | 8 |
| T3 | 8 | 7 | 7 | 7 | 7 | 7 | 7 | 8 |
| A3 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 6 |
| E3 | 8 | 7 | 7 | 6 | 8 | 7 | 7 | 8 |
| X1 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 7 |
| X2 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 8 |
| X3 | 8 | 7 | 7 | 6 | 7 | 7 | 7 | 6 |
| M1 | n/a | 7 | 6 | n/a | n/a | 6 | 7 | 9 |
| H1 | 8 | 7 | 7 | 5 | 6 | 7 | 6 | 8 |

- E. Accuracy (decisive this round): draft 2 contained "it is the piece of Lotus I most want people to look at". The author never said that; the ledger does not hold it. Removed. "Since a node already answers web requests" was also not a ledger claim (the IMPCD run dropped a similar clause in its iteration 2) and was removed.
- E3 (from the IMPCD minority report): "judged by the ordinary block rules alone" claims more than the evidence once Avalanche parking is active. Rendered as "whatever the batches say".
- C44's fund is the default treasury key; rendered as "the treasury's address".
- M1: vale 2 ("every block carries", a tricolon in the closing).
- Changes: the removals above; parenthesis for the header gloss; one rhetorical question to vary cadence.

### Iteration 4 (draft 3)

Sample (7): T5, A2, E2, X1, X2, M1, H2.

| Persona | U | S | HV | F | P | VF | Pa | Confidence |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T5 | 8 | 7 | 7 | 7 | 8 | 7 | 7 | 7 |
| A2 | 8 | 7 | 7 | 6 | 7 | 7 | 7 | 7 |
| E2 | 9 | 7 | 7 | 6 | 8 | 7 | 7 | 8 |
| X1 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 7 |
| X2 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 8 |
| M1 | n/a | 7 | 7 | n/a | n/a | 7 | 7 | 9 |
| H2 | 8 | 8 | 7 | 6 | 7 | 7 | 7 | 8 |

- First draft with 0 vale errors. The browser paragraph is at 77.9%, over the 75% gate.
- E2: the limits paragraph says what a practitioner needs. It should not be shortened.
- Changes: rewrite the browser paragraph and the closing.

### Iteration 5 (draft 4)

Sample (9): T1, T4, A4, E1, X1, X2, X3, M1, H1.

| Persona | U | S | HV | F | P | VF | Pa | Confidence |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T1 | 8 | 7 | 7 | 7 | 7 | 7 | 7 | 7 |
| T4 | 8 | 7 | 7 | 6 | 8 | 7 | 7 | 8 |
| A4 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 6 |
| E1 | 9 | 7 | 7 | 6 | 7 | 7 | 7 | 9 |
| X1 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 7 |
| X2 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 8 |
| X3 | 8 | 8 | 7 | 7 | 7 | 7 | 7 | 6 |
| M1 | n/a | 7 | 7 | n/a | n/a | 7 | 7 | 9 |
| H1 | 8 | 7 | 7 | 5 | 6 | 7 | 7 | 8 |

- One vale error (a tricolon introduced by the browser rewrite). Split into two sentences. No other change had 70% support.

### Iteration 6 (draft 5)

Sample (7): T2, A1, E3, X1, X2, M1, H2.

| Persona | U | S | HV | F | P | VF | Pa | Confidence |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| T2 | 8 | 7 | 7 | 6 | 7 | 7 | 7 | 8 |
| A1 | 8 | 7 | 7 | 7 | 7 | 7 | 7 | 7 |
| E3 | 8 | 7 | 7 | 6 | 8 | 7 | 7 | 8 |
| X1 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 7 |
| X2 | 7 | 7 | 7 | 6 | 7 | 7 | 7 | 8 |
| M1 | n/a | 7 | 7 | n/a | n/a | 7 | 7 | 9 |
| H2 | 8 | 8 | 7 | 6 | 7 | 7 | 7 | 8 |

- Scores unchanged from iteration 5.
- X2 and A1 asked for a shorter page: 1,081 words is over four minutes, and the target was about three. A tightened draft 6 (1,026 words) was tried. It brought two vale errors back, pushed the numbers paragraph to 87.5%, lowered burstiness from 0.426 to 0.386, and read flatter (human voice 6.9 on a re-score). **Declined; reverted to draft 5.** Cutting further means dropping claims, which is a ledger decision and the author's.

## Outcome

**Not converged under the skill's definition; stopped at the six-iteration cap with draft 5.** Scores are stable across iterations 4 to 6, nothing is declining, vale is at 0, and no paragraph is at or above 75%. Two things block convergence:

1. Ensemble 31.9%, against a target below 20%. The curvature detector accounts for 29.2 of those points and did not respond to any revision that kept the claims exact and the words plain.
2. One hostile finding only the author can answer: why coins expire.

The post-processor (`imprd-postprocess`, with `--regenerate` or `--rephrasy`) is available and was **not** run. Running it would invalidate the accuracy audit until the text is re-checked claim by claim.

Length: 1,081 words with headings, a little over four minutes at 250 words a minute. The three-minute target was missed.

## Minority reports

- H1: "After expiry anyone may spend the coin and keep its value" will be quoted without the sentence after it.
- H2: "For a mined coin, we think that is a real advance" has no benchmark beside it.
- X2: still long. The last section, "And the rest", is the place to cut.

## 9.0+ Author Action Items

- **[MISSING EVIDENCE]** SnapBlock: no measured propagation or rebuild time exists in the node or the specifications. A published benchmark (announcement bytes and rebuild time for a full block against a compact block) would let the page give a number where it now says "a real advance".
- **[MISSING EVIDENCE]** Censorship resistance: no independent audit and no test against a real filtering network. The page says so.
- **[AUTHOR FLAG: FOUNDER WAR STORY]** After "For a mined coin, we think that is a real advance": one or two sentences in your own words on why block announcement size mattered to you (the block-size years at Bitcoin ABC would fit). Draft 2 had an invented sentence here and it was removed.
- **[AUTHOR FLAG: FOUNDER WAR STORY]** "Coins that expire": one sentence giving your reason for the rule. The specification states none.
- **[AUTHOR FLAG: WORKED ARTIFACT]** A small diagram or byte table under the pull-quote: header 134 bytes + reward transaction 107 bytes = 241 bytes for a one-payout block, beside what a compact block sends for the same block.
- Length: decide which of the items in "And the rest" to drop to reach three minutes.

## Published text (draft 5)

## What we added

Most of Lotus stands on other people's work, and we would rather say so up front. The proof of work and the coin model come from Bitcoin. The rule that adjusts mining difficulty comes from Bitcoin Cash, and eCash gave us Avalanche voting, the chain index and the engine behind our web connections. The BLAKE3 hash is not ours either. What follows is the part we added.

### Snowstorm™ and SnapBlock™

When a miner finds a block, the rest of the network has to hear about it. A compact block, the usual way of announcing one, sends a short code for every transaction in the block. We wanted the announcement to stay small however full the block gets. In Lotus the work for that starts before the block exists.

Between blocks, each Lotus node compares the transactions it is holding with a sample of its peers. The nodes vote, and they freeze the set they agree on as a batch. We call that Snowstorm™. While Snowstorm runs, miners build the next block on those frozen batches.

So by the time a block is found, peers already hold its transactions, and the block can be announced as a SnapBlock™. That is the header of the block (134 bytes, a short summary of it) plus the one transaction that pays out the block reward. Nothing else is sent. Each peer rebuilds the block from transactions it already holds and accepts the rebuild only if it matches the header. Then it validates the block in full. What if a peer cannot rebuild it? It asks for the block the ordinary way.

> However many transactions a block holds, its announcement does not grow.

To put numbers on it, a block whose reward has a few payouts is announced in a few hundred bytes. No announcement can pass about ten kilobytes. For a mined coin, we think that is a real advance.

Snowstorm is agreement, not finality. Blocks are still judged by the network's ordinary block rules, whatever the batches say. Snowstorm also runs only on a node that has itself connected out to at least 37 peers on the main network, or 15 on the test network. With fewer peers than that, the vote never opens. Final settlement comes from Avalanche voting, and only once enough people who stake coins to vote take part.

### Built for a censored internet

We designed Lotus's networking so that a node can run where the internet is censored. Lotus nodes connect to each other only over web connections, the kind web pages use. The older plain connection is refused, and every connection to a public peer is encrypted the way secure websites are. Put a node behind an ordinary web server, on a domain name and port 443, and to someone watching the connection it looks like ordinary encrypted web traffic to that domain.

Somebody's safety may depend on the limits, so here they are. Out of the box a node uses its own port and a self-made security certificate, and it does not blend in until you set up the domain and the web server. A node that has both can still be picked out. Its connection details differ from a browser's and its timing is not disguised. A node that advertises its domain also hands that domain to every peer. None of this has been independently audited, and it does not guarantee safety. If being found would put you in danger, please use Tor. The node's guide covers it.

We had not planned the next part. A web page can work with a node directly, with nothing in between. Vase does exactly that when it mines against a node's built-in pool or reads the chain from the node's index. The page is not a peer on the network, mind you, but we will take the perk.

### A cost you know before you sign

The cost of the spending rules on a coin is worked out from the rules as written, before they run. Loops are charged at their limit, and either-or choices are charged at the more expensive side. So a wallet knows a payment's cost before it signs, and a node knows the cost before it reads a coin. The network's rules set a minimum fee for every transaction in proportion to that cost. The minimum follows the block reward instead of a fixed constant, and it rises steeply only as a block fills. At least half of every block's fees is burned, so a miner that pads its own blocks pays for them.

### Coins that expire

Every coin gets an expiry when it is created. The shortest is about a year and the longest about eighty, and paying a larger fee buys a longer one. The owner can spend the coin at any time, before or after expiry. After expiry anyone may spend the coin and keep its value, although nothing removes it automatically. Spending or moving a coin gives the new coin a fresh expiry, so a coin you care about should move before its date.

### And the rest

Joining the network does not mean replaying its whole history first. The header of every block includes a fingerprint of all unspent coins and of every earlier block, so a new node can download the current coins and check them against a header. After that it starts validating new blocks, and then it checks history backwards.

A coin can carry up to four separate sets of spending rules and up to six ways to spend it. It can also keep an optional record of its own state. Those rules can limit where the transaction that spends the coin sends the money. They can check four kinds of digital signature too, among them the kind used by passkeys and phone security chips. A token is identified by the rules allowed to create it, and only those rules can create more of it. Contracts can include helper calculations that run only in the wallet. These can share formulas with the contract's rules, and they change nothing the network checks.

A mining pool is built into the node as well, and it is on by default when the node's server is on. The pool hands out work and counts shares. It pays miners in the block-reward transaction of each block it finds, so it never holds their money. The operator's cut is 5% unless changed, and by default it goes to the treasury's address.

The exact rules are in the specifications. Should this page and the node ever disagree, the node is right, and we would like to know about it.

## Follow-up, 2026-12-15: post-processing pass

The "Coins that expire" section gained one paragraph giving the author's stated purpose (see the IMPCD record). The post-processing skill was then run once on the English page copy with the hosted rewriting pass.

Command: `postprocess_imprd.sh <page copy> --rephrasy --rephrasy-model ft_clean-v3 --nli`. Only the page copy was sent. The model was chosen for meaning retention, as the skill advises for text dense with figures. The skill also warns against using this pass on protocol writing at all; the result bears that out.

| | Ensemble | Desklib | RADAR | Curvature z | PPL | Burst CV | vale errors |
|---|---:|---:|---:|---:|---:|---:|---:|
| Before (draft 5 plus the new paragraph) | 29.9% | 1.1% | 1.1% | 4.89 | 36.73 | 0.432 | 0 |
| After rewriting and selective restore | 34.8% | 13.9% | 9.9% | 4.048 | 29.43 | 0.447 | 13 |

What happened:

- The rewritten text failed the fact gate: two inverted claims, ten dropped numbers, one dropped name. The trademark marks were also flattened into the words.
- The skill's selective restore reverted 6 blocks, kept 11 rewritten blocks and left 6 unchanged. The tool's gate then passed.
- The sentence-by-sentence review of the 11 kept blocks did not pass. Examples: the compact block, described on the page as the usual way other networks announce a block, became what "is currently done"; the coin's optional record of its own state became "arbitrary data"; the new expiry paragraph lost the sentence about a wallet tracking and moving your coins and gained a claim that there will be "little to no expired coins"; the closing sentence became "the latter shall prevail".
- Voice declined. vale went from 0 errors to 13 (seven formal transitions such as "Therefore" and "Furthermore", three padding phrases, three flattery markers).
- The ensemble score rose from 29.9% to 34.8%, so the pass moved away from the gate, not toward it.

Outcome: not published. The pre-processing text was restored and is what the site carries, with the new expiry paragraph. The ensemble gate (under 20%) is still not met at 29.9%; curvature dominates, as before. Nothing further was tried, and no other service was substituted. The page text is model-assisted and is not described anywhere as human-written.
