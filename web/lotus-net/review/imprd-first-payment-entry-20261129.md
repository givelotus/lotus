# First payment entry on the Lotus homepage

Codex simulated English-language readers using IMPRD v1.1.0. The audience is
a newcomer who wants to pay someone they know, including people wary of
financial promotions. This is a medium-stakes product introduction. A
neighbor can try sending Lotus by asking for test funds and using Vase.
The intended action is to find that path or watch a recorded payment
first. Keep the founder's question about paying a neighbor and use
ordinary payment language.

The accuracy veto treats a working payment as a condition for showing the
action. The release checklist gates first-funds builds on the exact
payment-ready network, wallet and account route. The site additionally
checks the configured site origin before showing the action. The copy
states that test XPI has no cash value. It describes requesting funds and
waiting for them to arrive. The private browser rehearsal establishes
product behavior on regtest. The hosted build is a preview pending
qualification of the public testnet.

## Simulated reader trajectory

The fixed lenses and weights were as follows.

| ID | Reader | Weight |
| --- | --- | --- |
| 1 | Second-language newcomer | 18 |
| 2 | Distracted phone reader | 26.325 |
| 3 | Reader with dyslexia | 18 |
| 4 | Screen-reader visitor | 20.25 |
| 5 | Literal reader new to digital wallets | 18 |
| 6 | Generated-prose critic | 11.52 |
| 7 | Consumer advocate | 10.8 |
| 8 | Testnet engineer skeptical of launch claims | 10.8 |

The adjacent pool included a pharmacist (9), part-time maker (10), local
meetup organizer (11), older bank-app user (12), skeptical shopkeeper (13),
family member teaching another to use a wallet (14), financial writer (15),
and remittance user (16). Each adjacent weight is 12 except 15 at 10.8.
Weights multiply relevance, accessibility, engagement and confidence.
Confidence was 8 for the fixed lenses except 2 and 4 at 9. It was 8 for
the sampled adjacent readers.

Python Random(20261129061) drew three adjacent readers per round. Scores
are comprehension, style, human voice, willingness to share, persuasion,
and fidelity. Fidelity gets 1.4 weight in the composite.

| Round | Additional lenses | Scores in order | Composite |
| --- | --- | --- | --- |
| Recorded payment is the primary action | 12, 14, 13 | 787778, 687678, 687677, 687677, 787778, 788778, 786679, 786679, 787678, 787778, 787778 | 7.194 |
| A direct test-payment action on the qualified build | 12, 14, 10 | 887888, 788888, 887787, 887788, 887888, 888888, 787687, 787688, 887788, 887888, 887788 | 7.700 |
| Canonical origin gate and language for arrivals | 11, 16, 14 | 887888, 887888, 887888, 887888, 887888, 888888, 887889, 887889, 887788, 887888, 887888 | 7.871 |
| Fresh draw on the same copy | 16, 10, 12 | 887888, 887888, 887888, 887888, 887888, 888888, 887889, 887889, 887888, 887888, 887788 | 7.871 |

Accessibility favored a short action and a focused destination, with
the recorded payment available as a separate link. The authenticity
audit kept the neighbor question and found one repeated label, XPI,
whose presence helps match what Vase shows. The persuasive element is
a chance to try a payment with a friend. The shareability audit found
the recorded payment the easiest link to send without asking the other
person to sign up. The accuracy check kept that recording's private
regtest label and the new action's test-fund label. The destination names email verification beside the request. The main skeptical
objections were whether “get” implied instant delivery and whether the
wallet link could merely show status. The copy says “request” and
“when the funds arrive,” and the wallet link changes only on a build
qualified for funding. The merchant would still need separate evidence
of an exchange path to pay a cash bill.

The last two simulated rounds were stable. The methodology is designed
for Western English-language digital content. These scores and browser
checks surface likely problems. Real visitor and assistive-technology
sessions are still needed. Ask a first-time visitor, “What would you
open here, and what would you expect to happen after that?”
