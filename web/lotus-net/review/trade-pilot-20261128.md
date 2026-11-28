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
