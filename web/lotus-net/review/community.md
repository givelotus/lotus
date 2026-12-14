# Lotus community

Someone who cares about Lotus should be able to visit the site, find others nearby, organize something useful together, and eventually hand it over to another member. Their first activity can be as simple as getting three people together to explain what they would pay one another for and what would make that practical.

## First usable step

The community page lets a host save, edit and remove meetup plans locally and share an iCalendar file. It includes a short first-meeting format, the recorded payment and current site logos and stickers. A host can use these with people they already know. The browser tool has no attendee list or shared event state.

## Shared meetup checkpoint

Use the existing Vue site as the entry point. Qualify account signup and email verification, then test the full flow with a host, co-host and guest using separate accounts and browsers.

1. The host creates a group and drafts a meetup with a timezone, capacity and location or call link. Invite-only is the default. Public discovery is a group-level choice and can show the city without publishing the exact venue.
2. A second member becomes co-host and can reschedule or cancel. The host can transfer ownership. The change appears for both accounts and registered guests receive a single notification.
3. A guest opens the invite, RSVPs, changes their answer and removes their account. Attendee details are scoped to the group roles that actually need them. A separate opt-in controls newsletter subscription.
4. Publish paper-friendly materials for local hosts. Add new languages when people can review them locally. Assess the first gatherings by whether they meet again or someone else takes a turn hosting.

Start with invite links and a few local hosts before opening a searchable directory. Pick a moderation contact before public submissions. Keep wallet linking and rewards optional and independent of RSVP and group membership. Have someone attend the first sessions and bring the requests back to the product and engineering work.

## Brand materials

The first downloads are the current site wordmark and icon. The printable sheet uses the wordmark at its original usable resolution. Add original vector masters and the approved usage notes when their provenance is settled.

For a later store, require an actual one-unit screen printing sample for apparel, including a wash test before listing it. Hats and mugs can have their own production requirements. Test embroidery for hats and decorated mug durability separately.

## Simulated reader round

Each reader started with one job. The first pass used the shipped page to judge discovery, wording and feasibility. The second pass retested the revised entry and used the proposed flow as a tabletop exercise. The quoted reactions are modeled in first person.

| Reader | First pass | What the shared flow needs |
| --- | --- | --- |
| Curious newcomer on a short phone | “I came here to find people. The page asks me to organize a meetup before I know anyone.” | Open a real invitation and see the group name, event time and who sent it before verifying an email. Then choose whether to join or just RSVP. |
| Merchant who can host once | “I can save a Thursday meetup and send a calendar file. Next month I need someone else to take over.” | Invite a co-host without giving them ownership. Give clear rules for who can reschedule, cancel or transfer the group. |
| Shift worker who needs timely updates | “If I switched my shift for this, I need to hear if it moves. I don’t want a newsletter for every event.” | Confirm the RSVP, send one email for reschedules or cancellation, and make reminders and new-meetup announcements optional separately. |
| Privacy-conscious guest | “I’ll give an email for this event. Who else sees it, and will you add me to a list?” | Email belongs to the account and is hidden from other guests. Announcements, newsletter and wallet linking require separate choices. |
| Keyboard and zoom user | “I scroll through the introduction before I see an action. Edit and Remove look like unstyled browser controls.” | Keep the primary action visible early, preserve focus on edit, and give controls ample touch and keyboard space. Invitations and settings need the same treatment. |
| Volunteer responsible for access and spam | “The calendar file contains the place. I want people to share the invite without posting someone’s home address.” | Offer a group and event preview with no private venue. Reveal private details only to approved guests and let hosts revoke an invite. |

The revision puts the current availability before the planner action, adds a keyboard-operable jump to the form, and improves touch targets for saved plans. Browser checks use a 320px viewport, enlarged text, a distinct guest browser profile, a saved meetup, and a real calendar download. The mock email and membership steps remain requirements for testing a future backend. No simulated reader stands in for participant demand.

For the first invite pilot, the acceptance case is one guest who joins, RSVPs, and turns off group announcements. A co-host then moves the meetup twice, with the first update retried. Verify exactly one notification per change, that the guest’s link shows the latest time, that no announcement or newsletter was sent, and that a private location never appears to an anonymous visitor.

## Shared meetup solution contract

Software Factory Tier 3. The current planner can export a calendar file, but a second browser cannot see a host's plan, RSVP or learn that the time changed. The first private candidate gives a host, co-host and guest on separate authenticated sessions a shared meetup they can all act on within their role.

- Keep the Nuxt marketing site and browser-only planner as working entry points. The shared path adds Vue screens and a same-origin community API backed by a private datastore. The API owns group membership, meetup state and email decisions. Vue renders those decisions and never makes an authority decision from a label or route.
- Store verified account IDs separately from email addresses. A group has an owner and can have many members and co-hosts. A meetup belongs to one group and records a UTC instant and an IANA timezone. An RSVP belongs to one meetup and one account. This keeps organizer roles, future public discovery and recurring meetups possible without redefining existing records.
- Invite-only groups are the pilot default. The preview shows group, host and time. A private venue or call link requires an authorized guest session. Keep member emails out of guest responses. Expired or revoked invitations fail closed. The owner's role cannot be removed without a valid transfer.
- Save each committed meetup revision and its notification work together. A retry does not generate another delivery for the same event revision, recipient and message kind. Concurrent edits reject stale revisions. RSVP confirmation and cancellation or time-change notices are scoped to the relevant RSVP. Reminders, new-meetup announcements and the project newsletter have separate controls.
- Start with the site, a community API and its database and mail integration. The account and datastore proof can run locally with a captured mail sink and separate browser profiles. Before a hosted pilot, repeat the proof against the actual identity, persistence and mail delivery boundaries, including a datastore restart, a rejected guest request, a stale edit, a revoked invite and a retried email job.
- Keep public discovery, wallet links, rewards and the shop outside this candidate. Rollback hides the shared entry and disables sending while preserving participant records. The local planner continues to work during a rollback. The project owner decides the pilot audience and who handles reports before a public listing is offered.

## Lotusia membership and sponsorship

Lotusia is a community people can join and build through voluntary participation. The founder described it in terms of the biblical Kingdom of Heaven and changing how we treat each other. The Gameplan grounds this in giving someone a way in, making a payment useful to a second person, and sharing what worked. Eligibility for membership should come from joining under the same community rules. A monthly sponsorship and its optional title are separate from roles, access, voting, wallet balances, and membership.

The private card preview uses “Lotusia Citizen” as a community designation. For real issuance, use the verified member's stable opaque ID internally and either an opt-in display name or no name. A shareable card should expose only what the member chooses to show. If verification is added, use a revocable, random share token and return the minimum membership state. Keep legal identity, addresses, email and wallet links out of the card.

Qualify sponsorship after the account and group flow. Start with hosted recurring checkout and a hosted cancellation and billing page once the organization and provider are confirmed. Show the amount, renewal cadence, what funding supports, and how to stop it. Use the provider's signed lifecycle events and reconcile the current subscription. Deduplicate retries. An optional recognition label reflects active sponsorship, while a canceled or failed subscription never changes membership. Card payments would sponsor the project and would confer no XPI or promised return. Test renewal, cancellation, payment failure, duplicate events and access after cancellation before enabling live billing. [Stripe hosted subscription checkout](https://docs.stripe.com/payments/checkout/build-subscriptions) · [Stripe subscription events](https://docs.stripe.com/billing/subscriptions/webhooks)

### Optional Citizen account in Vase

Offer **Link Lotusia Citizen account** from settings in Vase Web and the V2 mobile app. Members can skip linking, unlink later, or open one shared member portal for subscriptions, billing, and communication preferences. Keep wallet keys and wallet access local. The account link shares an opaque member reference with the app and gives the membership service no wallet address or balance. In-app notifications and email newsletters have independent opt-ins.

A possible follow-up is a capped monthly allotment of non-transferable member credits based on the paid plan. Define a concrete use for the credits before promising them. Reconcile successful renewals, issue once per paid period, and document refunds, cancellations, and expiry. A transferable token delivered to a wallet would be a separate product decision with its own issuance, redemption, and privacy review. The existing sponsorship proposal remains independent of XPI, voting, membership eligibility, and mining payouts.

### Card, event admission, and wallet QR

Use a distinctive illustrated Lotusia document with original emblems and a visible community designation. The dark-plum specimen is a layout brief for the artist. The card can show an opt-in display name and recognition title. Avoid any machine-readable passport or government ID conventions.

At an event, the member opens an event pass and the organizer scans an event-specific, short-lived token. The event check-in API checks event authorization, the active RSVP or admission, token expiry, and prior use together. A printed card can identify the community and point to the member site, but it cannot authorize admission on its own. Give organizers a manual check-in path for a visitor without a phone. Keep payment in a separate, explicitly opened Vase Receive view. That way an event organizer does not learn the member’s wallet address. Use minimal disclosure rather than a standing member ID that can be correlated across events. [W3C guidance on identifier correlation](https://www.w3.org/TR/vc-data-model-2.0/#identifier-based-correlation)

### Paid tiers and the mining pool

Start with free membership and a single monthly Sponsor option. Test whether support for the work and optional recognition are enough. Keep core membership, event eligibility, and the same pool payout rules available regardless of subscription. If a separate Organizer plan is useful later, base it on real hosted services with recurring costs, such as recurring meetup administration, organizer email allowances, or a defined materials credit. Do not promise a perk until it can be delivered.

For the private pool trial, evaluate pay per last N shares (PPLNS) using a window that counts work by difficulty. When the pool mines a block, allocate its distributable reward among the eligible work in the window. A browser miner may see accepted shares during a session and still earn zero if the pool finds no block before those shares age out. Match the share target to small devices so they can measure participation, and distinguish accepted shares, an on-chain reward, and when it can be spent. The current pool source pays in the block reward transaction. Measure time to the first spendable output and how often small shares round to zero. A project-funded welcome gift can be tested separately from mining. Pay per share would need a treasury willing to absorb the variance and should be a separate decision. [Pooled mining reward analysis](https://arxiv.org/abs/1112.4980)

## Private invitation pilot, November 28

The [shared meetup pilot](http://127.0.0.1:4483/review/meetups/) runs on
loopback. A host publishes an invitation to people they choose. A guest can
see the host’s stated name and date before creating an account. A verified
guest RSVPs to see the meeting place. The host sees how many guests are going.
Replacing a code revokes earlier links. A schedule change appears once in
each attending guest’s in-app updates. Withdrawing hides the location and
stops subsequent notices. The public site retains its independent calendar
planner.

The practical baseline on the earlier private preview showed only the
browser-local planner at 320 × 568 in Chromium and WebKit. The working
invitation focuses on three questions a guest can answer before creating an
account: who invited me, when is it, and will I have to pay? The verified
journey then makes attendance and the meeting place explicit.

The two fresh simulated reader draws used Python
`Random(seed).sample(pool, 7)` on the following ordered pool: new resident,
parent with limited time, shift worker, skeptical newcomer, remote coworker,
keyboard visitor, low vision reader, privacy cautious guest, community host,
prospective sponsor, small merchant, wallet developer, merchant who accepts
cash, first time meetup guest, community moderator.

- Seed `2026112803`: first time meetup guest, low vision reader, merchant
  who accepts cash, skeptical newcomer, small merchant, community moderator,
  remote coworker. The first screen needed a way to open an invitation
  without exposing a venue. The host needed to know whether guests were coming.
- Seed `2026112804`: new resident, small merchant, community host, parent with
  limited time, remote coworker, first time meetup guest, shift worker. The
  useful first action was RSVP without a wallet or sponsorship. A time change
  and a way to withdraw matter more than a membership-card reward. For someone
  arriving without a host, the missing reason to return is still a plausible
  way to meet people. Ask actual guests and hosts how they obtained the invite.

The copy promises only an action that the pilot can verify. Invitation receipts
use plain host and time language with a visible time zone. Venue text is guarded
by the authenticated RSVP. Guests have a separate choice about Lotus Updates.
The first browser run exposed a dropped invitation after account verification.
Independent review caught a misleading success message from the host’s own
guest preview. The signing-in tab now preserves the invitation and the server
rejects host RSVP. People who verify outside that tab can reopen the original
link. These simulated judgments describe likely points of friction. Real
attendance, repeat participation and sponsor interest remain unmeasured.

Private integration `fac0f5f2b3`, corrections and served source `c615467ce2`.
Independent review passed the corrected scope. All 23 member tests passed.
Chromium and WebKit completed the invitation, verification, RSVP, reschedule,
stale retry, revocation, and withdrawal journey. They checked venue privacy
and 200% type at a 320 px viewport. Rescheduling produced one notice and
cancelling after withdrawal added none for that guest. The public URL returned
404. Hosted mail delivery, co-hosts, capacity and public discovery are open.

## Finding a meetup without a code

The [private discovery pilot](http://127.0.0.1:4583/review/meetups/#find-a-meetup)
lets a visitor browse an opt-in list of upcoming meetups before signing in.
A host supplies a city or “Online” and decides each request. The listing
shows the meetup name, host name, city, and time. A verified visitor can
leave a short note for the host. Approval creates their RSVP and allows
them to see the meeting place. Removing a listing closes pending requests
and preserves existing RSVPs. Guests can withdraw at any time.

On the previous preview, a 320 px visitor could open an invitation but
could not find a meetup without a code in either Chromium or WebKit. Two
fresh simulated draws used Python `Random(seed).sample(pool, 7)` over this
ordered pool: new resident, shift worker, privacy cautious attendee,
reliability-minded host, reader with 200% type, keyboard-only guest, first-time
sponsor, volunteer moderator, local repairer, skeptical first-time reader,
reader who wants remote meetups, parent planning childcare, guest without a
wallet, person returning after one event, local merchant.

- Seed `2026112805` drew a returning attendee, repairer, shift worker,
  moderator, remote attendee, new resident, and guest without a wallet.
  The newcomer wanted a first meetup without already knowing a host.
  The shift worker needed to see when it would happen. The moderator
  wanted the host to decide who could see the venue.
- Seed `2026112806` drew a local merchant, guest without a wallet, parent
  planning childcare, skeptical first-time reader, reliability-minded
  host, remote attendee, and keyboard-only guest. Their proposed reasons
  to sign in were an actual meetup with a named host and a way to return to
  the request. The host wanted to know who was asking, so the form offers
  a short optional note scoped to the requester and host.

Copy puts the city, time, purpose of signup, and venue access decision
beside the action. The pilot has no signup reward, payment or participation
promise. The empty list honestly describes an empty pilot. The measures
above describe simulated friction and expectations. Actual attendance,
repeat participation, moderation effort and provider delivery need their
own live evidence.

Private discovery source `37952005fe`, served corrections `e413d29c2b`.
Independent review caught a paste of the saved venue into the city field
and an approved label that persisted after attendance was withdrawn.
The field now rejects an exact normalized venue, numbered addresses and
full URLs. The confirmation names the published city. This checks the
shape of the text. A host still chooses and verifies what they publish.
Pending requests can be withdrawn before a host decides. An approved guest
who withdraws loses venue access and sees withdrawn on their request.

All 28 member tests passed. An independent upgrade probe preserved a
pre-discovery invitation, RSVP, venue access and notice. Chromium and
WebKit exercised opening the list without a code, returning after signup,
unlisting, withdrawing a request and RSVP, and reaching the meeting place
only after the host approves. The public meetup review page returned 404.

## From signup to a first meetup

[Private account preview](http://127.0.0.1:7483/review/account/). The signup
page now says what free membership is for, describes trading as a test, and
offers meetup browsing before joining. On sign-in, an invitation or a
pending discovery request takes priority. Other members land on the Find a
meetup link, with trade groups and the recorded payment beside it. No wallet
or sponsorship is needed to join.

The baseline short-phone journey completed verification and sign-in, then
left focus at the document instead of a useful action. Seed `2026112897`
drew a person with an invitation, skeptical newcomer, second-language
reader, parent on a budget, and Updates subscriber. Their trust and
motivation questions were whether membership costs anything, what they could
see first, and whether an invitation survives signup. Seed `2026112898`
drew a group seeker, parent on a budget, keyboard newcomer, Updates
subscriber, and second-language reader. This round favored a direct path to
the meetup list and test-only trade wording. The likely reason to return
was a new invite or a reply to an existing one. These reactions are simulated.
Ask an actual newcomer “What would you do here if you had two minutes and
had never used a wallet?”

Both independent reviews passed product commit
`f259f2be7687dc220ec78a021ffd33de1cdb6cba`. Chromium and WebKit each ran
ordinary signup, verified sign-in, the invitation RSVP return, and the
listing request return. Each asserted that the applicable link had focus
and was fully within a 320 by 568 viewport at 200 percent text. In
intermediate WebKit runs, moving focus to a heading left Tab behavior
browser-dependent, and focusing the invitation without explicit scrolling
could leave it outside the viewport. The final implementation focuses and
centers the actual link. Suites used fresh loopback SQLite state per run
after a shared-state rehearsal stalled at verification resend. Logs are in
`/tmp/lotus-first-action.jb53MR`. These runs verified the local account flow
and notification preferences. External mail delivery remains separate.
