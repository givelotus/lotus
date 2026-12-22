# Vase Web wallet first-use review

Owner intent is a useful consumer wallet with discoverable settings, recovery
and activity, and a desktop layout that supports ordinary paste and copy.
This slice uses the current wallet and vault. It covers the live regtest UI.
The separate practice edition uses the existing compact design and simulated
receipts.

## IMPCD v3.0.0

The base is `2cfffbd55188e34973269e298e33ff0ef2e28f48`. The acceptance
questions are whether a user can find the balance, activity and Settings,
receive without a camera on desktop or use QR on mobile, and back up and
restore without replacing another wallet. The provisional claim ledger
records the initial claims and the evidence-backed changes.

| Claim | Initial | Critique and evidence | Accepted for this slice |
| --- | --- | --- | --- |
| C1 · Home | The compact scanner shell serves every device. | Desktop operator, 8/10, counterexample. On a 1440×900 desktop the wallet was 576 px wide and Settings started at y=840. Accessibility reviewer, 7/10, counterexample. On the 320 px mobile viewport Settings started at y=522. | Give desktop separate balance and activity columns. Put core actions above secondary controls in both layouts. |
| C2 · Activity | A Payments button is enough to discover history. | First payment recipient, 8/10, counterexample. The home page had no recent entries and no feedback while history loaded. Support, 8/10, argument. A failed refresh can leave a previous list on screen, which needs its own state. | Show recent payments on the home page. Report expired reads and preserve useful prior entries with a label. Keep the existing full history and receipt paths. |
| C3 · Receive | Show a QR on arrival. | Desktop operator, 6/10, preference. Clipboard comes first on desktop. Minimalist, 5/10, argument. A second receive flow would repeat the existing address work. | Put the address and copy on both surfaces. Make desktop QR an explicit action and keep the mobile QR. |
| C4 · Backup | Settings is an export and lock button group. | Anchor, 8/10, counterexample. Settings offered export with no in-app direction for restoring. Recovery user, 8/10, argument. Importing into a browser with a wallet could replace access to its funds. | Group the existing encrypted file, private code and lock actions. Give directions to restore in a fresh profile or on another device. |
| C5 · Keys | Restore needs the existing network and vault checks. | Security adversary, 9/10, evidence from code. A copied recovery code gives control of the key. A raw key viewer or replacement flow would widen the custody boundary. | Keep the vault guard and existing file and code formats. Reveal the code only after a user action, warn before the reveal, and clear it when leaving Settings. |

Different app layouts, activity and recovery directions answer the acceptance
questions in Chromium and WebKit. The regression suite includes a history
refresh interrupted by a failed network request. The review used GPT-6 in one
implementation lane. It stopped at the scope cap for this slice with no
independent revisions completed. The accepted implementation is supported by
the observed browser counterexamples and the scoped tests. It does not claim
IMPCD convergence or stakeholder agreement. One significant open concern is
how users keep an encrypted file and password usable after device loss. Real
recovery sessions without coaching remain open.

## IMPRD v1.1.0

Primary message. You can find what you sent or received and keep a backup
that opens the same wallet. The audience is an English-speaking tester
trying their first Lotus V2 payment, plus a returning tester restoring to
another browser. The content is informational. Test funds make this preview
medium stakes, while the same concepts applied to real funds need direct user
validation. Preserve the wallet's brief, plain action labels. Reviewers
checked the copy against the current vault and Chronik behavior before scoring.

The persona pool was 19. IDs 1–5 cover a repeat desktop sender, a mobile
recipient, a cautious newcomer, an enthusiastic tester, and an operator familiar
with wallets. IDs 6–9 cover a keyboard user, an English learner, an
attention-limited phone user, and a 200% zoom user. IDs 10–16 cover a parent
helping someone through setup, a power user, a public-testnet supporter, a
returning tester, a skeptical merchant, a wallet maintainer and a first-time
backer-upper. IDs 17–19 cover the machine-tell reviewer, a custody critic, and
an indexer critic. Samples include IDs 6–9 and 17–19 and two randomly selected
others. Python seeds 1129, 1130 and 1131 selected the samples. The persona
review was simulated by the implementer.

Scores below are understandability/style/human voice/voice fidelity followed by
confidence and weight. Sharing and persuasion scores do not apply to this
transactional copy. The weight multiplies audience relevance, accessibility,
engagement and confidence. IDs 1, 6–10 and 16 are target readers at 1.5×. IDs
6–9 add 1.5× for accessibility. IDs 8 and 12 skim at 1.3×, IDs 13 and 18–19
read deeply at 1.2×, and ID 17 adds 1.2× for the machine-tell check.

| Pass | Persona scores and weights | Observations and decisions |
| --- | --- | --- |
| 1 · Baseline | 6 5/6/7/7 c8 w18<br>7 5/6/7/7 c7 w15.75<br>8 4/5/7/7 c8 w23.4<br>9 5/6/7/7 c8 w18<br>12 5/6/7/7 c7 w9.1<br>16 5/6/7/7 c8 w12<br>17 5/6/7/7 c6 w7.2<br>18 4/6/7/7 c9 w10.8<br>19 5/6/7/7 c9 w10.8 | Readers missed Settings or history. The custody critic could not tell where to restore or what a backup recovers. The indexer critic asked how to tell a failed refresh from an empty history. Agreement on each of those changes exceeded 70% after weighting the reasons in this simulated panel. |
| 2 · Candidate copy | 6 8/8/8/8 c8 w18<br>7 8/8/8/8 c7 w15.75<br>8 8/8/8/8 c8 w23.4<br>9 8/8/8/8 c8 w18<br>10 8/8/8/8 c8 w12<br>13 8/8/8/8 c8 w9.6<br>17 8/8/8/8 c6 w7.2<br>18 9/8/8/8 c9 w10.8<br>19 9/8/8/8 c9 w10.8 | “Back up this wallet” and “Restore a wallet” split distinct tasks. The text identifies the password for file restore and a new password for code restore. The custody critic affirmed the fresh-profile boundary after checking the vault guard. The indexer critic found the stale state and retained payment. |
| 3 · Candidate resample | 1 8/8/8/8 c8 w12<br>6 8/8/8/8 c8 w18<br>7 8/8/8/8 c7 w15.75<br>8 8/8/8/8 c8 w23.4<br>9 8/8/8/8 c8 w18<br>13 8/8/8/8 c8 w9.6<br>17 8/8/8/8 c6 w7.2<br>18 9/8/8/8 c9 w10.8<br>19 9/8/8/8 c9 w10.8 | The same candidate held when the returning desktop sender replaced the device helper. The high-severity accuracy requests remained satisfied and the simulated accessibility floor was 8. |

The weighted mean across four applicable dimensions was approximately
6.1 → 8.0 → 8.0. Readability was reviewed for short action labels, short
paragraphs and jargon, with no calculated reading-grade score. Accessibility
audit evidence is desktop and 320 px mobile screenshots, keyboard-ready
controls, and 200% text geometry. Human voice audit kept compact payment
language. The machine-tell lens identified one repetitive heading/action pair
on the baseline and one intentional pair on the candidate, “Lock this wallet”
and “Lock wallet.” Its self-assessed score is a ceiling. The persuasion audit
found informational wording with no promises about finality or recovery of
browser-local labels. The viral audit was inapplicable. Accuracy audit relied
on live disposable recovery, the code import test and the refresh test.
The internal copy pass reached its stability threshold on the two candidate
samples. It is a single-model exercise with synthetic English-language
readers, including simulated accessibility needs. No real readers, languages,
assistive-technology user sessions or A/B tests contributed. Model and cultural
differences may change the findings. The manipulation check covers this narrow
test-funds flow and cannot establish ethical or real-world success.

## Browser evidence and remaining product decisions

The 1440 px base had Send at y=745 and Settings at y=840. The candidate moved
them to y=177 and y=233. The 320 px candidate moved Settings from y=522 to y=195
and showed recent activity above the scanner. No page overflow appeared at
200% text in the desktop or mobile geometry check.

Chromium and WebKit restored the same funded regtest account from an encrypted
file and from the existing recovery code in separate browser profiles.
The live Chromium test covered mobile QR, paste, a reviewable fee, payments
that moved from accepted to mined, an explorer URL copy, reload, and a failed
history refresh followed by recovery. The design does not propose changing the
existing recovery format or making this UI a hosted testnet qualification.
