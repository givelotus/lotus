# Trade circle reports and cash-out check

[Private trade preview](http://127.0.0.1:5285/review/trade/)

Members of an invited group can report a listing, see a reference and check
the outcome. The host sees the listing and reason and can keep or remove it.
The queue exposes neither reporter name, email, nor anyone else's private
replies. The reporter keeps a reference and outcome after deletion. Removed
listing content stays out of those receipts.

## What readers wanted

Baseline Chromium at the earlier preview exercised invite, post, interest,
private reply, direct payment information and host removal. It reproduced the
buyer problem. A member who saw a questionable listing could ignore it or
contact the host somewhere else. The revised journey gives that member a
private action at the listing. It offers a concrete reason to return without
promising that a report decides a dispute or checks a seller.

IMPRD v1.1.0 scoped the copy to English-speaking private pilot participants.
Six recurring lenses were a second-language buyer, short-phone skimmer,
keyboard reader, generated-prose critic, skeptical participant and privacy
reviewer. The additional pool was G buyer waiting for an outcome, H seller
with regular bills, I host in a repair group, J volunteer moderator, K
first-time Vase user, L seller of a wanted item, M returning buyer with two
reports, N listing author, O member who doubts cash-out claims, P repeat
keyboard reviewer, Q potential market organizer. Python
`random.Random(2026112823)` drew H/I/G before revision, P/M/Q for the first
candidate and G/K/I for the final check.

I and Q wanted a straightforward host decision without access to unrelated
buyer and seller messages. H wanted to know what can reach cash and what
participants can do while a route is unverified. The first candidate resolved
report delivery but left M unable to tell which of two reports with the same
reason had been reviewed after both titles disappeared. The second candidate
puts the same reference at submission and in history, gives the reason picker
a visible prompt and leaves the host's decision in plain language. A reader
can find the next action from a phone and distinguish the trial from a
real-money market. The final screen and receipt passed the clarity and
accuracy checks without a further major copy change. These model-simulated
readers and browser runs find likely obstacles in English. They cannot
establish real demand or substitute for a session with actual participants.

## Verification

The generated preview uses reviewed application code
`e80493dcd88e5561f0e19786d35503926133fe30`. Chromium and WebKit ran the invite,
offer and wanted listing, private replies, payment handoff and report paths.
Each drove report submission, a host keeping a listing, a host opening the
exact listing from the queue, removal, and the matching reporter receipt.
Both checked narrow layouts at 320 pixels and 200 percent text size. Reports
used disposable members and test listings.

All 36 member tests passed. The report-specific tests cover attempts by
nonmembers and listing authors, repeat reports, forged or cross-group review
requests, owner-only decisions, report visibility, prior review state, and
author-account deletion. In the deletion regression the original reporter
can retrieve the closed receipt by retrying and another member gets 404.
The independent reviews passed. The full site suite passed 18 applicable
journeys in each browser.

The local verification outbox and browser logs are under
`/private/tmp/lotus-trade-moderation.b409Xw`. Neither paid checkout nor an
external email provider was configured for this preview.

## Cash-out evidence

The legacy Lotusia FAQ names an Exbitron XPI/USDT pair for its 2021-genesis
network. Its network sheet distinguishes that chain from the V2 one using
`xpi1` addresses. Exbitron's indexed shutdown notice instructs existing
customers to withdraw as the venue closes. The direct fetch of that notice
returned HTTP 502 during this check. The notice gives no basis for a new
deposit or a Lotus V2 cash route. [Legacy FAQ](https://lotusia.network/faq/) ·
[Network identities](https://lotusia.network/network/) ·
[Exbitron notice](https://app.exbitron.com/)

The documented XeggeX public asset and pair endpoints for XPI and XPI/USDT
were inaccessible through the browser research tool. The direct check failed
certificate verification and yielded no trustworthy market evidence. This
check is inconclusive. [Exchange API documentation](https://xeggex.com/api)

The current site has no verified V2 cash-out route. A venue needs to identify
the exact Lotus V2 chain and show an active market, supported deposits and
withdrawals, and a cash withdrawal for an eligible user before it can appear
as an available route. The current trade pilot uses test XPI. Its browser
evidence covers how a buyer and seller plan a payment and report a listing.
Real trades, buyer demand, host workload and disposition fairness remain
questions for a small real-participant trial before a wider launch.

## Suspend and restore a member

[Private trade preview](http://127.0.0.1:7483/review/trade/).
A host can match a group-only member code next to a listing or a reply to
the same code in Manage group members. The roster goes only to the host and
includes neither email nor the account ID. A host can suspend one account
even when the rest of the group continues trading. The account cannot read,
post or rejoin that group. Its listings close and the board clears payment
addresses in conversations involving it. Other participants keep the
message history and their unrelated payment paths. A wallet address someone
already copied can still receive payments.

Restoring access brings the person's old conversations back. Their listings
stay closed and a seller must explicitly share a receiving address again.
A stale tab cannot restore or remove an address with a request prepared
before the suspension. Suspended accounts count against the group's roster
limit, but the group no longer uses one of their ten active memberships.
Restoration can fail if all ten are now occupied and the host sees the reason.

Seed `2026112895` drew a shared-tablet member, seller with paid trades,
keyboard organizer and newcomer. They wanted a host to stop a specific
participant, preserve evidence of what had already been agreed, and avoid
sharing account identifiers. Seed `2026112896` drew sellers with prior or
pending sales, a keyboard organizer and privacy-focused buyer. Their
objections exposed the need to preserve unrelated trades and make a failed
restore or stale share visible. Ask a real host “If you suspended someone
after a disagreement, which parts of the old conversation would you expect
both parties to keep?” These are simulated reactions.

Both independent reviews passed product commit
`841333095457ec8a51ec29893cd5b6df28e4ee89`. Chromium and WebKit exercised a
verified buyer and seller, real suspension, renewal denial, restoration,
and explicit reshare. A second seller tab submitted the old request and
received the real 409. At 320 px with 200 percent text the entire focused
alert was visible. The restoration-capacity failure used an injected
response in the browser and a real SQLite limit test. The full member
suite had 53 passes and one opt-in daemon skip. Tests also covered old
databases, reopening the database, both seller roles, and unrelated buyers.
An intermediate Chromium run hit the signup throttle. The final Chromium
run passed on a fresh disposable database. Logs are under
`/tmp/lotus-trade-suspend.hKtTp8`.

**Rollback.** Keep the new member API serving this database during a
frontend rollback. If the member API must go back to a version without
suspensions, first disable both GET and POST of `/api/member/trade` at the
routing layer. The earlier store treats retained suspended membership rows
as active. Hiding only the page would leave the old endpoint reachable.
Keep the database and turn the endpoints back on with a compatible API.

## Find offers or requests without losing a report

[Private trade preview](http://127.0.0.1:55833/review/trade/).
The board shows All listings, Offers, or Requests inside the selected
group. It announces the number shown and clears the filter on a group
change. Posting a listing of the other type returns the member to All
listings so their post is visible. A host opening a report can still
reach the exact listing. If the filter hides it, the board clears the
filter and focuses the listing heading.

The baseline browser opened the authenticated repair group and found
no way to look at offers separately. A buyer looking for a repair and a
neighbor who could answer a request need different subsets. The host
needs the report link to work independently of that choice. A question
for the next participant trial is “What would you look for here first,
and what would you post that someone else in your group needs?” Browser
tasks exercise navigation and moderation. Actual trading demand still
needs people making real decisions in a group.

Chromium and WebKit 2370 each exercised disposable verified members and
the real local member API at 320 px and 200% text. They switched between
the bike repair offer and the request for garden help. Filtering to
Requests hid the reported pump offer, and Enter on View listing cleared
the filter and focused that exact offer. Both also passed the existing
keep, remove, suspension, restoration, privacy, and wallet handoff checks.
The first run encountered a stopped default wallet URL. Final checks
use the running isolated regtest wallet on 54641. The wallet handoff
checked the destination, and this test did not send a new payment.
The member suite passed 63 tests with one optional daemon check skipped.

Application commit `a408e145eb271b1e6aaadf52f71dffed415344a4`.
The trade preview HTML SHA-256 is
`98816d30b1a5008e802573e8687e8d0e87aa9b2f09e33fa129d6b3907f8682cd`.
The fixture account, phone screenshot and logs are under
`~/repos/lotus-private-release-evidence/trade-listing-filter.UDh77j/`.
Use the local mode-0600 `preview-account.json` to open two labeled sample
listings.
