# Lotus trade group pilot

The current site can explain a payment, but a wallet by itself cannot tell a
person who will take their Lotus next. We want to see whether a small group
can make its first two-way exchange useful. The prototype is available on
[loopback](http://127.0.0.1:4383/review/trade/) using a verified pilot account.
[Lotus.net](https://lotus.net/) remains the current public home.

## Reader rounds

The working line is “Offer something you can make or do, or ask for something
you need.” It needs to make sense to someone who has never held XPI. The older
account offered a payment recording and calendar planner. Neither let someone
show another person what they could sell or needed to buy. This round tests
whether the missing step is a useful offer plus a conversation.

Draws used Python's `Random(seed).sample(pool, 7)` and this ordered pool:
shift worker, bike repairer, privacy cautious buyer, keyboard user, trusted
local host, cash-first seller, newcomer without an invite, merchant who accepts
cards, low vision reader, open-source sponsor, small event organizer, remote
family payer, wallet power user, skeptical friend, community moderator.

| Sample | What the simulated readers wanted | Revision or open hypothesis |
| --- | --- | --- |
| 2026112801. Remote family payer, bike repairer, low vision reader, privacy cautious buyer, small event organizer, wallet power user, merchant who accepts cards. | A maker wanted to write an ordinary price. The buyer wanted to know who would read the reply. The organizer wanted to pause the group. The card-taking merchant needed a straight answer about converting to cash. | Accept `12.5` without rounding. Show a private message path, give hosts a pause control, and say that the pilot offers no cash withdrawal. Check the form at 320 px and 200% text. |
| 2026112802. Remote family payer, newcomer without an invite, privacy cautious buyer, merchant who accepts cards, skeptical friend, cash-first seller, shift worker. | The newcomer could understand the offer but could not tell who to ask for a code. The seller wanted a reason to open the wallet once someone answered. The shift worker would return for a reply or a repeat meeting. | Explain that invitations come from the host and give the test wallet a visible entry. Next, try one real host-to-guest invitation and test whether anyone wants to return for a response. |

Manipulation and accuracy check: the offer is optional and bounded to test XPI.
It has no implied earnings or guaranteed cash conversion. The language check
keeps the ordinary bike repair example and puts each disclosure near its
action. The two browser environments cover basic mobile and enlarged-text
visibility. The remaining engagement questions need real readers. Simulated
reader judgments cannot establish demand, inclusion, or willingness to pay.

## Engineering evidence and limits

Local store `2ea74f2c0a`, member routes/UI `bb5b5e22bb`, normal decimal
entry `b93bc0c61c`, clarity/removal `76ff4e7b2c`, wallet link `a3e449ff12`.
Independent review caught the normal-price rejection and wording that implied
cash withdrawal existed. It passed the corrections at `76ff4e7b2c`.
The store suite probes cross-member isolation and reply scope, invite rotation,
owner permissions, price validation, and SQLite reopen.

A verified account can start a group, invite another verified account, list a
good or service or say what they want, and exchange an initial private note
and reply. The host can pause the group or remove a listing. Invitation
rotation affects future joins. The host still needs a way to remove someone
who already joined. Only the posting member and responder see their exchange.
Funds stay in Vase. The listing app does not settle payments, escrow funds,
resolve disputes, or run cash exchange. Public marketplace host and launch
timing remain open.

For the next session, ask a host to invite two people who already have a
reason to exchange. See if one person who earns Lotus can point to a second
place to spend it. Run the real test payment with the exact qualified network
and verify the receipt independently. Qualify any route into or out of XPI
with the exact ledger identity, provider or peer settlement, total fees and
withdrawal to the intended wallet or bank. No past or unrelated listing counts
as a V2 route.

Chromium and WebKit both passed the full journey at `a3e449ff12`. It verifies
two disposable accounts, outsider denial, a host invitation, an offer for
12.5 test XPI and a member request, private replies after reload, the live
loopback Vase link, and host removal and pause. It completed at 320 px with
200% text enlargement. All 17 member tests passed. The public trade URL
returned 404. The test used disposable member data and sent no money.

## First participant session

Use the [private meetup preview](http://127.0.0.1:49578/review/meetups/) on the
review Mac. Invite one host and two or three people who already have a reason
to exchange. Use separate browser contexts, disposable accounts, and test XPI.
The facilitator can open the local verification link in the right browser
context. Remote participants need an approved private endpoint and a qualified
way to receive verification links.

1. **Before showing the app**, ask each person what they would bring, do, or ask
   for in this group. Record whether the answer was volunteered or prompted.
2. **Find the meetup.** Ask the host to list it and a guest to request a spot.
   Have the guest say who can see the meeting place and how they expect to learn
   whether they were approved. Let them return in their own time.
3. **Find an exchange.** Ask the host how they would tell confirmed guests where
   to trade. See whether two people can join the group, post a real offer or
   request, and agree privately on an exchange. Ask the seller what they would
   spend the Lotus on next. If the rehearsal includes payment, use the qualified
   private Vase wallet and check the recipient's receipt in Chronik independently.
4. **Test one report.** Use a prearranged fixture. Ask the host to find the report,
   decide whether to keep or remove the listing, and explain what they would do
   if the same problem happened again. Confirm the reporter can find the result.
   Pause if a location or private message appears where it shouldn't, or if
   anyone is unsure about the recipient or which network a payment will use.

Record task completion, whether help was needed, time the host spent on each
decision, and what people came back for without another prompt. Use participant
codes and omit addresses, emails and message contents from research notes. A
real signal to run another trial is a volunteered offer, a willing buyer and a
plausible onward use, with a host who would do the work again. A successful
rehearsal establishes that the controls work. Demand and moderation workload
need observation with real participants. Cash withdrawal is outside this pilot.

### Simulated reader rounds

I sampled six roles per round using Python `Random(seed).sample` from an ordered
pool of shift worker, cash-first repairer, rural organizer, privacy-focused
buyer, volunteer meetup host, older phone user, keyboard-first buyer, first-time
wallet user, parent arranging a swap, market stall operator, second-language
reader, community moderator, remote caregiver and cash-budget newcomer.

| Seed | What the readers wanted | What changed |
| --- | --- | --- |
| `2026112894` | The keyboard-first buyer and older-phone reader needed a next action from the approved meetup. The parent arranging a swap and remote caregiver wanted a reason to come back before the event. The cash-budget newcomer wanted to know what could actually be paid for. The host wanted venue approval and trade membership to stay independently controlled. | The old path returned both roles to the member account. The revised meetup links directly to the trade board after approval, with one line about the separate trade invitation. |
| `2026112895` | The volunteer host and moderator wanted to know how much follow-up a group would require. The privacy-focused buyer wanted a report that exposed no private reply. The rural organizer, keyboard buyer and caregiver wanted to know whether a reply or approval was ready without repeatedly searching. | The browser rehearsal has a distinct host, buyer and seller. It checks the guest's view before approval, the jump to trade, the private reply and the report outcome. Whether people return without a reminder remains a trial question. |

At `56fd4e8750`, Chromium and WebKit both completed the three-account browser
journey. The unapproved guest saw the listing without its venue or the trade
link. After approval, keyboard activation opened the trade board, which still
asked for its own code. A buyer and seller exchanged a private reply. The host
processed a fixture report without seeing that reply. The buyer found the
decision. The 320 px layout passed at 200% text. The 31 meetup and trade unit
tests passed. The broader Chromium meetup suite also passed after the temporary
preview proxy was corrected to forward the meetup session header. It verified
that switching accounts rejects a write from the previous session. Scripted
reviewer actions took about 0.1 seconds each and provide no estimate of how long
a human host would take to read or decide. This session used no payments. The
independently qualified Vase payment remains available below.
[Browser logs and screenshot](../../../../lotus-private-release-evidence/community-trial.GJ4W1J/)

### Share an invitation

In the [invitation preview](http://127.0.0.1:49708/review/trade/), a host opens
**Manage invitations and listings** and copies the invitation link. Ask a guest
to open it from a message and tell you what clicking it does. Check whether they
can return after verifying an account. The link fills in the code. Only a
verified member who chooses **Join a group** sends it to the member service.
The link is private and reusable until the host replaces the code. Existing
members keep their membership after rotation.

For this pass the ordered role pool was new maker, privacy-minded newcomer,
shift worker, keyboard returner, volunteer host, small merchant, older Android
user, iPhone email reader, two-group regular, first-time wallet user, rural
organizer, skeptical observer, lapsed member and phone-only parent. Sampling
six without replacement gave these revisions.

| Seed | Reader reaction and revision |
| --- | --- |
| `2026112896` | The rural organizer and shift worker wanted one thing to share. The privacy-minded newcomer wanted control over joining. The keyboard reader, lapsed member and iPhone email reader wanted an obvious return. The first revision added a shareable link, an explicit join step, and a return from sign-in on the same tab. |
| `2026112897` | The two-group regular expected the invited group to open, and the keyboard reader wanted focus on it. The maker and merchant asked what a forwarded link allowed. The skeptical observer and shift worker needed to know what happens if email opens another tab. The next revision named who can use the link, documented reopening the original invitation after cross-tab verification, and focused the chosen group. |

Invite acceptance and onward use are still questions for actual participants.
An account can qualify to join without a wallet, and the invitation does not
create an offer, send funds, or subscribe the recipient to Lotus Updates.

On `62a95bc8e2`, Chromium and WebKit passed clipboard or manual-copy fallback,
same-tab and cross-tab verification, explicit join, and reopening an invitation
while another group was selected. At 320 px and 200% text, the invited group
heading received keyboard focus and remained in view. The invitation code stayed
out of request URLs and the verification email. The join POST was the first
request containing it. Replacing the code denied the old link while retaining
existing memberships. Independent source review passed the revised behavior,
the existing Chromium trade browser suite passed, and 32 meetup and trade unit
tests passed. [Browser evidence](../../../../lotus-private-release-evidence/trade-invites.38Fvum/)

## Payment handoff and circulation

On the earlier browser preview a buyer could read a private reply and open
Vase. The board left them to find the correct price and receiving address
elsewhere. The current [private trade preview](http://127.0.0.1:4683/review/trade/)
puts the exact test XPI price and seller-supplied regtest address together.
For an offer the listing author shares the address. For a wanted listing
the responding seller shares it. The server checks the address for the
pinned regtest profile and returns it only to the seller and buyer in that
reply. Leaving an address in the board never signs or broadcasts a payment.
The seller can remove it, and pausing the circle hides it from the buyer
on subsequent reads. A previously copied address remains an ordinary
wallet address.

Two fresh simulated draws used Python `Random(seed).sample(pool, 7)` over
this ordered pool: bike repairer, neighbor who wants a repair, market host,
seller balancing cash bills, seller answering a wanted post, new Vase user,
guest on a short phone, keyboard visitor, privacy cautious seller, skeptical
merchant, explorer reviewer, local volunteer, returning buyer, person with
older wallet, merchant accepting payment outside Lotus.

- Seed `2026112807` yielded person with older wallet, guest on a short phone,
  explorer reviewer, keyboard visitor, skeptical merchant, returning buyer
  and local volunteer. The buyer needs the exact price and a clear handoff
  to Vase. The explorer reader needs to distinguish independent confirmation
  from a message in the board. These needs prompted the private price and
  address and the separate recorded proof.
- Seed `2026112808` yielded explorer reviewer, local volunteer, seller
  answering a wanted post, keyboard visitor, returning buyer, seller
  balancing cash bills and merchant accepting payment outside Lotus.
  A responder who wants to sell has to be able to share their address.
  A seller also wants to know where they can spend what they receive or
  turn it into cash. The example explains spending onward but the cash-out
  question and real merchant demand remain open.

The [recorded circulation](http://127.0.0.1:4683/review/circulation/) uses the
exact fresh isolated test from harness commit `143e3de95536f4e9336c8cbc72f3de2df6146f08`
(integrated as `801cf9d2c8`). On the retained daemon at commit
`0464de78596d` (SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`), A paid
12.5 test XPI to an unfunded browser wallet B in block 103. B sent 5 test XPI
to C in block 104, using output 0 of that first payment as its sole input.
Each fee was 287 atoms. The raw RPC transactions, Chronik spend record and
Explorer records were checked against the same edge. The harness launched a
new loopback chain with peer networking disabled and stopped its services
afterward. [Full private receipt](../../../../lotus-private-release-evidence/vase-circulation.exQL1R/final/receipt.json)

The handoff run uses its own disposable fixture address and does not send a
payment. The two-hop wallet run used browser-generated wallets and did not
perform a real sale. The page describes these boundaries, avoids promising
earnings or cash conversion, and puts the buyer’s payment decision in
Vase. Simulated responses supply hypotheses about interest. They do not
show that actual customers, hosts or merchants will trade.

Private address handoff `e667c45655`, recorded proof view `558a87d377`,
served snapshot `feef355d9b`. Independent review passed the address controls
and receipt claims, including nine archived evidence checksums. Chromium
and WebKit both passed the updated trade journey and 20 general site
journeys each. The proof page was checked at 320 and 1280 px with 200%
text, including expanded transaction identifiers. The desktop check found
horizontal overflow in the shared header and footer, now resolved by allowing
navigation to wrap. The production proof URL still returns 404. The
Trade pilot passes all 29 member tests and the separate Vase harness passed
its 27 Vase tests. No shared V2 testnet or cash withdrawal was exercised.

## A trade reply paid in Vase

The earlier trade journey used a fixture receiving address, and the
circulation recording started from standalone wallets. This checkpoint
joins the real browser actions. A verified seller posts a bicycle brake
repair for 12.5 test XPI, responds privately, and shares the address their
Vase wallet generated. The verified buyer reads that reply, opens its
Vase link, enters the exact amount and address from the board, reviews the
fee, and sends. The seller's separate wallet shows the payment as mined.
The seller opens its matching explorer transaction from their receipt.

An operator can point a member review build at an isolated Vase instance
using the numeric loopback-only `LOTUS_TRADE_VASE_PORT`. Without that
option, the review uses its existing default wallet target. The public
artifact includes neither the trade route nor the private target. This
is a regtest check using disposable members and funds. The example did
not involve a real sale.

### Reader observations

The fresh simulated audience used the actual buyer and seller browser
steps. A was a second-language reader, B a short-phone skimmer, C a
keyboard buyer, D a clarity reviewer, E a payment skeptic, F a privacy
skeptic, G a buyer comparing fees, H a bike repairer, I a first-time Vase
payer, J a host, K a buyer seeking cash conversion, L a merchant, M an
explorer reader, N a shift worker, O a newcomer, P a sponsor, Q a wallet
developer. Seed `2026112887` kept A–F and sampled H/L/J, M/I/H, and
G/N/I in the three reads.

The baseline left the repairer guessing whether an address shown in the
board had actually received anything. The first joined run gave the buyer
an exact amount and a separate final review. The evidence reader could
then go from the seller's history to the matching explorer receipt. The
final run made network agreement explicit before it funded the buyer.
At phone width the board shows the start of the address in a field and
has a separate control to copy the entire address. The actual follow-up
question for a seller is “Would this receipt be enough to hand over what
you sold, and where would you spend the Lotus next?” These reactions are
simulated. Repeat trading, trust and cash-out still need real evidence.

### Receipts and reproduction

The exact reviewed code was `ba3bf63ba87173ad10b331eb8c8c726c26c4375d`.
Both independent reviewers passed. Chromium and WebKit each started with a
separate height-1, peer-disabled regtest and fresh browser wallets. RPC,
the generated profile, the Vase gateway, and native Chronik agreed on the
checkpoint before setup and funding. A deliberately wrong Vase gateway
was rejected in each run at height 1 with an empty mempool.

Both payments delivered 12,500,000 atoms at height 103. Vase quoted a
287-atom fee, and the signed transaction was 287 bytes in each run.
RPC, Chronik and the explorer matched the recipient commitment, amount,
block, and exact transaction bytes or identity at their respective
boundaries. The explorer receipt pins the output and transaction to the
same snapshot. The browser observed the board, buyer receipt, seller
receipt and rendered explorer before the disposable services shut down.

| Engine | Native transaction ID | Receipt SHA-256 |
| --- | --- | --- |
| Chromium | `17c8fc7c6d09785e3de7a75ea2d8b2804ce574290e43e4cae49be1045761171a` | `dc85d15a3876ab6a90350544ccdb546df30e4a76b7d6fa4f3427b6f902bfa9e5` |
| WebKit | `8c1714a8a09eddfa645563f7f93ca37f5164ca22154bda5ed21ceb1ee635f23b` | `477212a14c196d6c8c2c5408ea3ed83ae9c7aaf093bb201eb137864cd2c9b366` |

The local evidence archive is
`~/repos/lotus-private-release-evidence/trade-wallet-proof.MyGQdr/`.
It contains the four screenshots for each engine, receipts, manifest and
disposable runner. Use `python3 run.py chromium-new /path/to/checkout` or
`python3 run.py webkit-new /path/to/checkout` from the archive with local
dependencies, built explorer output and the admitted daemon binary installed.
Runs are serial and use different loopback ports and databases. The
member suite had
49 passes and one disabled daemon-dependent test. All 31 explorer tests
passed. The browser run also passed private reporting, host decisions,
privacy while paused, and the 320 px enlarged-text trade journey.

A payment on the peer-enabled testnet still requires native-signing
approval for that exact profile. The private trade result gives a
working regtest journey to show prospective participants.

## Check the seller’s receiving address on a phone

[Private trade preview](http://127.0.0.1:5985/review/trade/).
The old phone screenshot showed the start of the seller’s address in a
read-only field and clipped the checksum at the other end. The buyer’s
reply now reuses Vase’s compact display. At 320 px with 200% text it shows
six starting characters, the ellipsis, and all eight checksum characters.
The copy action passes the entire address to the clipboard API. The
keyboard-accessible **Full address** disclosure provides an independent
way to see the exact value. If copying is denied, the disclosure opens
and selects the whole read-only field. Closing it clears the instruction.
Vase’s existing calls keep their ten-character prefix.

The reader task was comparing the board address with the address in Vase,
then copying it or obtaining it with the keyboard when permission fails.
The audience pool was A second-language reader, B short-phone skimmer,
C keyboard-only buyer, D prose critic, E address-checking skeptic,
F permission skeptic, G wallet expert, H repairer, I low-vision shopper,
J newcomer, K privacy-conscious seller, L shift worker, M merchant,
N Android wallet user, O returning buyer, P accessibility reviewer,
and Q market host. `Random(2026112891)` sampled M/N/H, P/L/K, and H/O/P
alongside A–F. The first after-state made the checksum readable but the
copy label wrapped to three lines at 200% text. The final labels,
**Copy address** and **Full address**, fit in one line and preserve the
seller context. These findings come from simulated readers and actual
browser screenshots. Ask an actual buyer “Which characters would you
compare before sending, and what would you do if Copy were blocked?”

Both independent reviewers passed exact
`f52abc4d489921e508d796211303d1f79308a701`. Chromium and WebKit exercised
keyboard disclosure, the exact clipboard payload through a controlled
test replacement, and selection/focus after a simulated permission
failure. Both repeated the real trade-wallet test on fresh independent
regtest nodes and verified 12.5 test XPI at block 103 with a 287-atom fee.
The focused Vase suite passed all 28 tests. Nuxt generated the private
and public builds without the Vase package dependencies installed. The
public build omitted the trade route and the test wallet target. Chromium
also passed the ordinary private trade journey with the default Vase link.

The evidence archive is
`~/repos/lotus-private-release-evidence/trade-compact-address.rOXGd0/`.
It contains both 320 px, 200% address screenshots and the exact receipts.
Chromium transaction `f5c0bbcf4a2a88321a36b9df451b39a698d62b5893f18c7cb7ef74ee459f9e11`.
WebKit transaction `65965542980bb6efad6ed786be714d7405e13f22f8c023fa58ec37b4d6d8dc86`.

## Close a listing and keep the conversation

[Private trade board](http://127.0.0.1:6485/review/trade/). Authors can close
their listings when they are no longer taking offers or requests. Members can
still see that a listing has closed. The original participants retain their
private messages. Closing removes shared payment addresses in the same SQLite
transaction and stops new replies and address sharing. Reopening never
restores an earlier address. A buyer who copied an address beforehand still
has an ordinary wallet address.

A simulated draw (seed `202611280320`) selected a returning buyer, a seller
with one item, a moderator, and a seller with several buyers. The returning
buyer needed to keep the conversation without reaching an old payment action.
The seller needed to close an offer without deleting what was agreed. The
moderator still needed ordinary report and removal controls. The seller with
several buyers expected closure to cover every private reply. Browser and
store checks exercised those cases. Ask real participants whether they would
reopen a listing for the next available item or keep each sale separate.

Both browsers ran the exact candidate `db80e2cfe4c2d4d0d2ce56033beb34f0b2456888`
against disposable SQLite accounts and an isolated regtest daemon. Each paid
12.5 test XPI in Vase and matched the transaction to RPC, Chronik and the
explorer before closing the listing. Both then verified the retained reply,
lost payment handoff, explicit resharing on reopen, keyboard focus at a stale
paused-group rejection, and the sign-in alert after real sign-out. The 12
store tests passed, including the migration for listings created before this
change. [Private evidence folder](../../../../lotus-private-release-evidence/trade-close.rfN1UJ/).
The native transaction IDs were
`84dd79b3f909b135d0de5a9fd7505dcf232e7c24cbaa6e6f2afcc4c423a6955b`
and `abb05ec6b40fcb4a77851e4bfea803001359ab509e307343f8c37e182193bd19`.

The renewed cash-out search found the same Exbitron listing reference for
the 2021 chain. It found no venue with verified deposits, sales and fiat
withdrawals for the current Lotus chain. The next evidence needed is an
operator-confirmed exact chain and an end-to-end withdrawal for an eligible
user. [Legacy exchange reference](https://lotusia.network/faq/) ·
[Published network identifiers](https://lotusia.network/network/)

### Expired-session alert at enlarged text

WebKit focused the alert but left it above the viewport after a stale listing
action following sign-out. In `cc80e8355ccb1e455b114d2bb91f348772e293ce`,
keyboard focus and scrolling are explicit. On the
[updated private trade board](http://127.0.0.1:6585/review/trade/), Chromium
and WebKit passed the real sign-out regression with the entire alert visible
at 320 × 568 and 200% text. The prior WebKit build failed the same viewport
assertion. The two independent reviews passed. Logs are in
`~/repos/lotus-private-release-evidence/trade-alert.HoEul1/`.

## Check for replies without losing a draft

[Private trade preview](http://127.0.0.1:7283/review/trade/).
A member can check the current board for new replies, receiving addresses
and listing changes. The same group stays selected and drafts stay in the
browser while the request runs. The control announces the check and offers
a retry after a temporary failure. If the session has ended, the private
board and its drafts are cleared and the sign-in alert appears.

The first draw, seed `2026112893`, included a returning seller, privacy
skeptic, phone repairer and meetup organizer. The seller wanted to see if
anyone had answered, and the repairer needed to read a reply and payment
details without starting over. The baseline two-account browser journey
reached the real private-reply screen but found no check button. The fresh
draw at `2026112894` included a member on a shared tablet, meetup organizer,
low-bandwidth shopper and member in several groups. Their concerns were
session expiry, retry feedback and keeping the selected group. Review
added feedback while the request is pending. These reactions are simulated.
Ask a real member “If you had an offer up, what would make you come back
here for a reply?”

Both independent reviewers passed
`a50bd3155531293f84a95c80a8b3108c49d3baf4`. Chromium and WebKit used verified
buyer and seller accounts. They confirmed the seller can read new interest,
the buyer can load the response and receiving address, an unsent draft
survives a held request, 503 and retry, and a closed listing removes the
payment action without reloading. Pointer activation after real sign-out
put the full alert in view at 320 px and 200 percent text. Both engines ran
the reporting and host-decision journey. The 12 store tests passed. Logs
are in `/tmp/lotus-trade-refresh.NifLLI`. The existing Vase destination
returned HTTP 200. This run exercised the board and payment entry; the
earlier isolated regtest runs remain the receipts for funded transfers.

The next moderation question for a host is what should happen to old private
replies and shared receiving addresses when the host revokes a member's
access. Invitation rotation alone only changes who can join later.

## Can I use what I earn?

[Live Get started](https://lotus.net/get-started/#cash-out) ·
[Marketing build on loopback](http://127.0.0.1:4178/get-started/#cash-out) ·
[Private member preview](http://127.0.0.1:7283/get-started/#get-xpi).

The baseline browser visit from the homepage could answer how to receive and
whether a purchase had been verified. It gave a seller no answer about
turning the proceeds into cash. The revised page uses a neighbor's bike
repair to ask what the recipient could spend Lotus on next. It distinguishes
receiving on the original network from Vase's separate test network and puts
cash-out in its own heading. The private member preview links to the trade
pilot, which uses test XPI. The live page links to the Gameplan and the
recorded payment. Previous marketplace and cash-out evidence above remains
the basis for availability. The legacy network operator's identification
page independently documents the original and new networks' different
addresses and chains. [Network identity reference](https://lotusia.network/network/)

The IMPRD brief was an English-language visit by someone considering a small
sale, including a reader meeting a cash bill. The fixed lenses were a
second-language seller, a short-phone skimmer, a keyboard visitor, a prose
critic, a consumer advocate and a network reviewer. The additional pool was
7 parent receiving payment, 8 reader meeting a rent bill, 9 bike mechanic,
10 longtime Lotus user, 11 buyer with a wallet, 12 meetup host, 13 merchant
with supplier bills, 14 first-time wallet owner, 15 seller expecting a market,
16 buyer comparing checkout options. Seed `20261128109` drew 12/16/9 for
the baseline, 13/7/8 for the first rewrite and 9/8/16 for the final wording.

The first pass found an accuracy gap around the phrase “live Lotus network”
and a comprehension gap around whether a sale could pay a cash bill. The
first rewrite answered both but described cash-out as happening “on” a
network. The final wording gives the answer and a practical choice in two
sentences, with the test-payment qualification beside the receiving steps.
The last draw could distinguish the three situations without another
substantive change. These are simulated reactions. Ask a real seller “If you
fix a bike and need to pay for parts tomorrow, what would you ask the buyer
before you agree to take Lotus?” An editorial pass and navigation tests do
not establish real willingness to accept Lotus.

Product and browser assertions are in `6a329a7a805a19e76733aa9246fb82bd860074ff`.
The 18 public journeys passed in each of Chromium and WebKit on the
generated build and again on lotus.net. An earlier hot-reload run showed
WebKit module-loading errors and a timeline timeout. Those issues did not
recur in either generated-build run. Both engines opened the real private
trade board by keyboard and reached the member sign-in entry. Screenshots
at 320 × 568 and 200% text showed the new heading and answer fitting the
viewport in both browsers. The private trade route and member API returned
404 on production. Evidence lives under
`~/repos/lotus-private-release-evidence/get-started-6a329a7a80/`.

Marketing Pages deployment `762abf29-1b73-4f42-bdca-036aa3b4785f`.
Rollback `f915ab0e-6daf-4ce4-a4be-90613c6532eb`. The rollback URL answered
before upload and the Pages project listed it as the previous production
deployment afterward. No new public marketplace or cash service was enabled.

## Copy the agreed payment amount

[Private trade board](http://127.0.0.1:54262/review/trade/) ·
[Vase Web](http://127.0.0.1:54260/live.html) ·
[Confirmed WebKit payment](http://127.0.0.1:54261/#/transactions/by-id/746bbf672af2f2dd4dcd3cb7fb92df09eae4886833022415ba45e4e026cc91d2).

The buyer can copy the receiving address and exact amount from an agreed
listing, then review and send in Vase. The simulated readers included a
skeptical buyer, a first-time wallet user, a merchant and a reader paying in
their second language. A reader who could copy the address still had to
retype the price. Ask a real buyer “Which part of this payment would you
double-check before you press Send?”

Review found that a delayed clipboard denial took keyboard focus away from
the next control, and that older listings could have prices outside Vase’s
supported range. The copy fallback now keeps the user’s focus, and Trade
uses the wallet’s amount parser before offering payment. Sellers can still
revoke an address already shared for an older listing. The amount limit is
checked in the Trade interface. The member API still accepts such prices.

Both independent reviewers passed
`e97ad8c94d31189e1c0eb04c035f4a849e3b9209`. Chromium and WebKit exercised the
board at 320 px and 200% text, including keyboard navigation and simulated
clipboard success and denial. Each browser used the copied amount to send
12.5 test XPI with a 287 atom fee on its isolated Lotus V2 regtest node.
Both transfers confirmed at block 103. WebKit reopened the transaction in the
explorer after restart. The Chromium transaction ID was
`a6c26d83f37cdd0ce3537caf92e3b74bd30dc240b80854871ebe2ad793a328c5`.
All 54 member tests and 29 Vase tests passed. Logs, receipts and screenshots
are under `~/repos/lotus-private-release-evidence/trade-amount.MP22wS/`.

## Check whether a sale was paid

[Private Trade preview](http://127.0.0.1:64704/review/trade/) ·
[Private Vase Payments entry](http://127.0.0.1:64702/live.html#payments) ·
[Confirmed WebKit payment](http://127.0.0.1:64703/#/transactions/by-id/712e12e82331857fad52651add8c98bf11a448f81a93f55a835d5c1bcead3c63).

A seller who has shared an address can open Payments from the private reply.
The mined payment appears in Vase so the seller can open the receipt and check
it in the explorer. The Trade reply gives access to the wallet’s history. It
does not match a payment to a listing, identify the buyer from the payment, or
mark a sale as paid. Incoming payments appear in Vase after confirmation.

The baseline draw at seed `20261128131` included a casual cash seller, a
low-bandwidth meetup organizer, a volunteer checking receipts later, and a
seller using a shared laptop. The bare board link required finding Payments
separately. The first draft added the direct link. The next draw at
`20261128132` included a casual seller, a buyer on a short phone, a first-time
wallet seller, and a seller on a shared laptop. The biggest ambiguities were
what to do with an already-unlocked tab and whether an empty list meant the
buyer had never sent the payment. The revised copy names the existing tab and
explains when to expect incoming payments. The browser runs checked the actual
interactions. These reactions are simulated. Ask a real seller “What would
you look at before handing over the bike?”

The exact reviewed and tested change is
`cec9f2f1a1e305b83f303cbfcab6ac623510a764`. The Chromium baseline failed
at the missing seller link. Two independent reviewers passed the final
candidate following corrections for the other-tab lock, confirmed-only
history, retry on Payments, and receipt selection during refresh. Chromium
159 and WebKit 27.2 completed the funded journey. Both checked the existing
tab lock and recovery, a one-time 503 on unlock, keyboard focus through
retry, a held Chronik refresh, and the seller view before and after mining.
The Trade journey checked 320 px at 200% text. All 55 member tests and 29 Vase
tests passed.

Each run used the private `lotus-v2-regtest-0464de78` profile, whose daemon
commit was `0464de78596d78db30c769b09f7241ad15a99eb5` and binary SHA-256 was
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`.
Each payment sent 12,500,000 atoms with a 287 atom fee and confirmed at block
103. The Chromium transaction ID was
`58ba8fcf0948d12aa255439a2c3aad7e556aaf1ac44cd9995bb493d2af8570f6`.
WebKit’s explorer rendered the confirmed transaction again after the private
node restarted with the same checkpoint. The runner, exact chain receipts,
screenshots, and logs are under
`~/repos/lotus-private-release-evidence/trade-seller.tcRtBl/`.

The next marketplace test is two equal-price incoming payments in one seller
wallet. Observe what a seller uses to distinguish them before designing a
listing-linked receipt flow.

## Tell two payments of the same amount apart

[Private Trade preview](http://127.0.0.1:51817/review/trade/) ·
[Private Vase Payments entry](http://127.0.0.1:51815/live.html#payments) ·
[First WebKit receipt](http://127.0.0.1:51816/#/transactions/by-id/43881abcad4ad53d758f0264848132ef98cca80c625205c0c45ccfdcde6ba3ef) ·
[Second WebKit receipt](http://127.0.0.1:51816/#/transactions/by-id/ccd1d816103835ac5021e3fda9ac9b34222da7bfb9ce16126d9ccffc123ac46c).

Two funded buyers each sent 12.5 test XPI to the same seller. On the baseline
the two history entries read “Received 12.50 XPI” and “Mined.” The seller
could inspect the IDs one at a time. The test reached both rows and failed
on the missing copy action. Vase now copies the full ID from the buyer’s
receipt and can find that exact ID in the seller’s own wallet history. The
field is available before the first confirmation and preserves the ID on
refresh. Trade tells the seller what to ask for. After the initial exchange
of messages on Trade, the buyer still needs a way to send a follow-up in
that thread. This change does not write an ID into Trade or assign a payment
to a sale.

The first simulated draw, seed `20261128141`, included a market-stall
seller, low-bandwidth volunteer, short-phone merchant, first-time and
second-language buyers, a shopper who lost the wallet tab, and a seller
looking at equal amounts. They needed an identifier the buyer could relay
without guessing from the amount or order of the rows. The second draw,
`20261128142`, included a low-vision vendor, keyboard-only seller, support
volunteer, consumer advocate, first-time buyer, repeat customer, and
market-stall seller. They prompted the first-payment, invalid input,
clipboard denial and clear-filter checks. A real reader could help answer
“Where would you expect to send the seller this ID?”

Both independent reviewers passed exact
`5b3ecc421f6e968e23d38818c33ee96b153ecd9b`. Chromium and WebKit each sent
two independent real payments. The browser checks exercised pre-mining
lookup, refresh, invalid, unrelated and exact IDs, restoring the list,
and both clipboard responses through the browser clipboard API. The
320 px and 200% type check now rejects overlap between the back control
and Payments heading. All 55 member tests and 29 Vase tests passed. Both
WebKit transactions remained visible in the explorer after restarting the
private node at height 205 and the same checkpoint.

The browser builds used the private regtest daemon
`0464de78596d78db30c769b09f7241ad15a99eb5`, binary SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`.
Both browser receipts, baseline evidence, screenshots, and restart log
are under `~/repos/lotus-private-release-evidence/trade-exact.n5Hmrm/`.

## Send the receipt ID inside Trade

[Private Trade preview](http://127.0.0.1:54396/review/trade/) ·
[Member sign-in](http://127.0.0.1:54396/review/account/) ·
[Shared WebKit payment](http://127.0.0.1:54395/#/transactions/by-id/6ad1be940a4b6d30e6fd24526977b68837272aeaaf7d547ecc7ed3bb53585e68).
The two disposable preview logins are in the mode-0600 file
`~/repos/lotus-private-release-evidence/trade-sharing.LsmoLs/preview-accounts.json`.
The seeded group is Saturday repair group. Its explorer link shows the test
payment. The automated journey used the actual seller wallet in its own
browser context.

The buyer can put the ID from their Vase receipt in the same private reply
where the seller shared the receiving address. The seller checks the buyer's
reported ID in Vase Payments. The thread does not certify settlement. Only
the buyer can share, fix, or remove that reference. The current address and
its revision bind the reference. Changing or withdrawing the address,
closing the listing, or suspending either participant retires it. A pause
stops buyer writes while the seller can reconcile a previously shared ID.

The simulated draw at `20261128151` included first-time and returning
buyers, a short-phone visitor, a screen magnifier user, an organizer, a
wallet developer, and a vendor whose group had been paused. They could
copy an ID from Vase but had no place to put it on Trade. In the revised
flow the draw at `20261128152` included a keyboard-only trader, a seller
with equal amounts, a newcomer who mistypes an ID, a repair shop, a member
leaving a circle, a screen magnifier user and an organizer. The main
questions were how the buyer could correct a wrong ID and whether the label
meant payment was already verified. The final copy says who reported it
and asks the seller to check the wallet. The browser checks exercise
keyboard sharing, removal and re-sharing. These are simulated reactions.
Ask a real pair to send and reconcile a payment without coaching either
person on where the transaction ID goes.

Two independent reviewers passed exact
`1533319e6947b3fc825cc3eb3a6869ad84e919bb`. Chromium and WebKit both used
two independent funded 12.5 test XPI payments on private Lotus V2 regtest
(`0464de78596d78db30c769b09f7241ad15a99eb5`, binary SHA-256
`fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7`).
The buyer reported the actual ID in Trade and the seller found the matching
confirmed receipt in Vase. The enlarged-text Trade screenshot was checked at
320 px and 200% type. The restarted explorer showed the same payment. A
third signed-in group member in the restarted preview saw neither the ID
in the browser nor the ID in the Trade API. All 56 member and 29 Vase tests
passed. Logs, screenshots and exact receipts are under
`~/repos/lotus-private-release-evidence/trade-sharing.LsmoLs/`.

The migration preserves addresses created on the prior review branch tip.
The sole intermediate review schema at `1259b14011` used throwaway test
volumes. Use the final seeded preview or migrate from the accepted branch.

## Getting test funds and checking the way back to cash

[Private Get started preview](http://127.0.0.1:54698/get-started/#get-xpi) ·
[Cash-out answer](http://127.0.0.1:54698/get-started/#cash-out).

Exbitron’s own indexed announcement says it is shutting down and asks
existing customers to withdraw. The older Lotusia FAQ still lists its
XPI/USDT pair. The announcement removes the last candidate previously
recorded here for the original network. The direct announcement host
failed DNS resolution during the check. Record the status as the
operator’s announced shutdown. No other provider was verified for
buying, wallet withdrawal, or cash settlement. This check did not
attempt a trade, deposit, or withdrawal. The original chain’s own
identity page independently documents why a balance on that chain
cannot fund the separate Vase preview. [Exbitron announcement](https://app.exbitron.com/) ·
[Older listing reference](https://lotusia.network/faq/) ·
[Original network identity](https://lotusia.network/network/)

The revised onboarding puts the private test-funds answer before the
instructions. Someone who is already taking part asks the group running
the test. Test funds have no cash value. A visitor who needs money to
buy parts gets a concrete example of agreeing on a cash payment for
those parts first. The public next action is to read testing news.
The old exchange mention is on Legacy. Neither page offers a Buy
button or a third-party wallet referral.

IMPRD used English informational copy for a first-time wallet reader
or a seller planning to cover real costs. The fixed lenses in order
were a second-language phone reader, a keyboard visitor, a skimmer,
a consumer advocate, a ledger-identity skeptic, and an AI prose critic.
Seed `20261128191` drew an exchange reviewer, skeptical former buyer,
and family remittance sender. They found that the first paragraph
described the original network, leaving the preview reader unclear
about what to ask for. Seed `20261128192` drew a merchant, exchange
reviewer and first-time wallet user. They could find test funds and
the withdrawal limit, but asked whether an identical ticker meant
the balances could cross chains and what to do about a bill. Seed
`20261128193` drew a community organizer, original-network holder
and first-time wallet user. The final wording passed those checks.
Confidence-weighted mean comprehension moved `5.91 → 8.18 → 8.69`.
The composite with extra weight for voice fidelity moved
`6.58 → 7.99 → 8.16`. The final two rounds stabilized. The simulated
copy audits moved the answer ahead of the procedures, kept the
bike-and-parts example, and retained an evidence-qualified market claim
without a return or giveaway promise. Sharing mechanics were outside
this informational task. The ratings are editorial judgments based on
simulated readers. Ask real visitors “If someone offers to pay you in
Lotus for a repair today, what could you do with it next?”

Both independent reviews passed exact
`81e537af856ae95993897f762537b887f204de08`. Both engines passed all 18
preview journeys. The old page failed the new first-funds assertion.
Review reproduced the missing keyboard focus and caught a browser test
whose zoom rule had lost to the site stylesheet. The revised journey
uses Enter from Home, puts focus at the destination heading, verifies
computed 200% size, and uses Tab to reach Updates. The separate
publication build passed the cash and Legacy checks at 320 px and
kept private Trade and its API off the public build. Logs, screenshots
and both generated builds are under
`~/repos/lotus-private-release-evidence/first-funds.gQCjf1/`.

### A next step at first funds

At `2b90443ad7e53638435ffe637ba440b762388a6d`, private participants
can open Vase from the receiving instructions. A public reader can
plan a meetup with someone they already know and walk through a
recorded payment together. The private trade link keeps its existing
membership-preview gate. The Updates link remains available after
the cash-out answer.

For the new simulated panel, seed `20261128231` drew an original-
network holder, rural host, uninvited newcomer, keyboard-only Safari
reader and family remittance sender. The earlier page made the host
return through Gameplan to reach the meetup planner, and the wallet
link was above the section reached by the first-funds shortcut. The
remittance and original-network readers needed the same-network
condition to stay by the address instructions. Seed `20261128232`
drew the original-network holder, a developer, a skeptical repair
seller, a newsletter reader and an uninvited newcomer. On the revision
they could distinguish planning a recorded walk-through from obtaining
test funds. The uninvited newcomer still needed clearer wording about
whether the site provided someone to meet. The final copy says to
bring someone you know and plan in your browser. These are simulated
reactions. Ask a real visitor “What could you do from here this week?”

The baseline browser journey failed at the missing meetup link. Both
Chromium and WebKit passed the 18 public persona journeys against
the final application assets. With the private build, both engines
traversed the receiving wallet, Trade, Meetup and Updates in order
at 200% text. Separate 320 px checks opened the planner by keyboard
and verified the exact wallet and Trade destinations in private,
their absence in public, and a public 404 for the private Trade
route. Independent review found that on a cold WebKit load, a very
fast Tab can reach Meetup before the private links finish loading.
The focus guard preserves the action the reader reached. Once the
links are visible, the required order and focus restoration pass.

[Private first-funds preview](http://127.0.0.1:54623/get-started/#get-xpi) ·
[Public-build first-funds preview](http://127.0.0.1:54624/get-started/#get-xpi).
Both are on loopback. Builds, screenshots and logs are under
`~/repos/lotus-private-release-evidence/get-started-next.ryo8Dr/`.
Public first-funds HTML SHA-256
`c13dc134f3eb0a62441463862033886b939cfd168e74fc78e5c22a3df5303ecc`.

### Open the reported payment in the seller wallet

[Private Trade preview](http://127.0.0.1:59038/review/trade/) ·
[Confirmed sample payment](http://127.0.0.1:59037/#/transactions/by-id/f9046f92bae2a47525f9e05af7d5b1dd7b154bd5293372024005bec4ae335792).

The seller can choose **Find this transaction in Vase** beside the ID
the buyer reported. After unlock, Vase applies that exact ID to the
seller's own payment history. The link carries only the ID in the
browser fragment. The seller still checks the amount and mined status
in Vase. The ordinary Payments link remains available before an ID
is shared. Removing the ID from the reply removes the exact link.
The seeded browser preview has disposable seller and buyer logins in
the local mode-0600 `preview-accounts.json`. The sample explorer
receipt is available independently of wallet storage.

Seed `20261128237` drew a seller opening a locked wallet, a keyboard
trader, a buyer correcting an ID, a seller with two tabs and a moderator.
They needed a clear result after unlock and the ability to fix a wrong ID.
Seed `20261128238` brought a keyboard seller, a moderator, a
link-skeptical seller, a buyer correcting an ID and a vendor with repeat
prices. They still wanted to see the ID and check that the wallet
observed the payment. The final path keeps the reported ID visible in
Trade and the confirmation in Vase. These reactions are simulated.
Ask a seller “What did the buyer tell you, and what did your wallet verify?”

The baseline private board showed the reported ID but only opened the
unfiltered history. The exact application commit
`78c40dd3106825ff7eb02ebc8f0459575e6c2721` passed both independent
source reviews and a funded Chromium journey. The final test commit
`d1be1de67ba5cd8185a9c89e12d448d1e6c58166` changed only sign-in
activation. WebKit pointer hit-testing timed out on account controls
and reproduced on the prior preview. The full WebKit proof used
keyboard activation for those controls and the rest of the journey.

Each run sent two real 12.5 XPI payments on isolated Lotus V2 regtest
and verified the seller's exact match after unlock, with the other
same-price payment excluded. The browser and Chronik agreed on the
mined ID at height 103. The WebKit explorer served the same receipt
after restarting its daemon. A third signed-in group member could see
neither the ID nor the link. All 63 member and 30 wallet tests passed.

- Chromium receipt SHA-256 `cf218a38a68f75d121bc49bbb663d15eddf01d2e28cea01f8c9fb310aa542ec3`
- WebKit receipt SHA-256 `6e23eecbd1e5f42d3d36f593f001a5de7514c3857cc8e859552f2c8664ef2d5b`
- Proofs, screenshots, generated preview and private login file in
  `~/repos/lotus-private-release-evidence/trade-exact-handoff.Q806mm/`
