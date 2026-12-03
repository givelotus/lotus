# Meetup notifications in the member account

[Private account preview](http://127.0.0.1:5185/review/account/)

A free member can sign back in and see whether a host approved their request
or moved or cancelled a meetup. A host can open pending requests directly
from the account. Marking a notification read or unread persists with the
member. Meetup notifications appear in the account. The Lotus Updates
email choice still appears in its existing form.

## Reader and engineering round

The baseline Chromium journey at the earlier preview covered requesting a
place, going to the meetup page to look for decisions and receiving a schedule
notice there. The account had no inbox. The revised journey starts in the
account and opens the affected meetup or the guest requests directly.

IMPRD v1.1.0 scoped the copy to informational English for people arranging
a local visit. Six lenses recur for usability and accuracy. A second-language
guest, B short-phone skimmer, C keyboard and screen-reader guest, D prose
critic, E organizer skeptical of access control and F guest wary of unwanted
mail. The wider pool includes G first-time host, H returning cohost, I
neighbor waiting for a decision, J newsletter subscriber, K guest planning
transport, L member without a meetup, M community moderator, N withdrawn
guest, O privacy-conscious applicant, P member reopening another device and
Q host with several pending requests.

Three seeded draws with `random.Random(2026112820)` added I/O/G to the
baseline, Q/K/P to the revised text and N/P/K to confirmation. What brings
these readers back is a decision they can act on and an accurate date or
time. I would sign up if I knew the request reached a host. O wanted a visible
boundary around the venue and their private note. G and Q wanted a route
straight into approvals. K wanted the new time in its named zone. P wanted
read state to survive a reload. N expected no fresh cancellation notice
after withdrawing. The final copy says where the notices appear and gives
each action a meetup title. For a closed request, the wording covers
automatic closure on cancellation or unlisting as well as a host decision.

The draft moved from generic updates wording to identifying replies, new
guest requests and changed plans. It uses readable headings and says which
action each link opens. The mandatory lenses could distinguish the account
inbox from Lotus Updates and chose an initial action. Independent browser
testing resolved a keyboard focus failure and confirmed the actual links
and privacy boundaries. The second pass found no other major copy change.
No purchase, donation or token claim is made. These are simulated English
readers and browser checks. Actual members and assistive technology users
can validate the result.

## Verification

Reviewed application commit `4fbe1f8a009f541fe7b11640befc8ac9f22e2287`.
The backend projects existing meetup state and adds a member-owned read
receipt. It keeps email addresses, venue, invitation codes and request notes
out of the inbox response. Marking a visible notice read can push it below
the 40-item display limit. The exact scoped lookup lets the member retry
that write while a different member using the same ID gets 404.

- Chromium and WebKit ran the private host and guest journeys, including
  anonymous denial, mark read and unread, refresh, the request links, keyboard
  focus, and a 320-pixel viewport with 200 percent text size.
- All 33 member tests passed. The meetup suite covers host and guest
  separation, repeated decisions, closure, read receipts across a SQLite
  reopen, and replay below the inbox display cap.
- The general site suite passed all 18 applicable journeys in each engine.
  An initial back-to-back WebKit meetup run timed out while waiting for
  signup verification. The isolated retry passed.
- The environment used the earlier loopback regtest connection and
  disposable member data with email and sponsorship providers disabled.
  Email verification is in the local outbox under
  `/private/tmp/lotus-meetup-inbox.OJw33h/outbox`. Build and browser logs
  are in that same preview state folder.

The release question for a real member is “Would you prefer a meetup
decision to appear here, come as an email you opt into, or both?” The
account-only path gives participants a usable first step for that research.

## Returning to the account

The account links to meetup notifications beside email preferences. It
shows the number of unread items when the inbox has any. The count comes
from the private inbox and refreshes when the member returns to the tab.
It clears after an account switch or if the inbox cannot be checked.
Opening the shortcut takes keyboard focus to the notification heading.

In an editorial walkthrough a guest waiting for approval wanted the
decision near the top of the account. A member who signed in to change
email preferences wanted a separate link to the inbox. A keyboard reader
needed the new count to leave focus in place until they chose to open it.
The revised link identifies the task and shows the number without
including meetup names or meeting places. Ask real members where they
would look for the host's answer before pointing out the shortcut.

## Meetup schedule email opt-in

[Private account preview](http://127.0.0.1:5485/review/account/#meetup-email).
A verified guest can save a separate choice for time changes or cancellations.
From a meetup, **Choose emails for meetup schedule changes** opens that
control. The unchecked default keeps the existing in-account notices usable.
The copy beside the checkbox says the pilot saves local drafts and email delivery
is disabled. Save reports whether those drafts are on or off.

### Reader rounds

IMPRD v1.1.0, using simulated English readers. The audience was an attendee
with a schedule to protect and a host who needs guests to see changes. The
goal was to find one setting, understand its destination, and return to the
event. The draft makes no delivery or funding promise. The reviews used the
actual meetup and account journeys. The first round used the earlier inbox
flow, the second used the first implementation, and the third used the keyboard
and direct-link corrections. Editorial observations indicate likely friction
and should be checked with attendees.

The fixed lenses were A a second-language reader, B a distracted phone user,
C a keyboard-only guest, D a prose critic, E a privacy skeptic, and F a
mail-deliverability auditor. The rest of the 17-reader pool included G a
shift worker, H a parent arranging transport, I an organizer, J a repeat guest,
K a community newcomer, L a first-time host, M a gig worker, N a returning
host, O a guest on a slow connection, P an email-averse member, Q a newsletter
subscriber. Sampling with `Random(2026112841)` gave L/M/Q, G/I/Q, then H/I/O
alongside the fixed lenses.

- Earlier inbox. A notification becomes useful once the guest visits the
  account. The host and gig worker had no way to request a separate schedule
  email. The newsletter subscriber treated Lotus Updates as a different job.
- First opt-in. Guests could distinguish the two preferences and knew which
  events counted. The confirmation “emails are on” implied delivery to some
  readers. Keyboard focus went to the page body after Save and Retry.
- Revised preview. A link from the meetup goes straight to the setting.
  The confirmation refers to drafts, and the heading takes focus when a Save
  or Retry removed the active control. A user who deliberately moved focus
  keeps it. A question for an actual attendee is “If the meetup moves the day
  before, where would you look first, and what permission would you give us
  to tell you sooner?”

### Proof and remaining work

Reviewed product commit `ab8b441dce67db03444fba85d2d8961d08180ea5`.
Chromium and WebKit independently ran verified signup, RSVP, keyboard opt-in,
and an actual schedule change. They read exactly one eligible SQLite draft,
with no venue, invite code, or other account address. They exercised stale
revision rejection, withdrawal and redaction, direct-link focus, an injected
failed preference read followed by keyboard Retry, and the opt-out. The
320-pixel account layout fit at 200% text size. The first consecutive WebKit
run stalled before its signup verification prompt. The isolated WebKit retry
and the final run passed.

The full member suite passed 38 tests and skipped one daemon-dependent pool
test. An independently launched member API confirmed anonymous and cross-origin
denial, strict input, separate account choices, and no outbox endpoint.
SQLite regression tests cover opt-out, address or verification changes,
withdrawal, restart, and rollback if writing the draft fails. Both independent
reviewers passed the exact product commit. Public-mode generation excludes
the member page and email preference code.

Private logs and disposable state are in `/private/tmp/lotus-meetup-email.P7yVy5`.
The meetup coordinator can now qualify transactional delivery with a dedicated
test inbox. The next slice needs a provider receipt, suppression and current
eligibility checks at dispatch, and a way to reconcile uncertain sends.

## Transactional delivery checkpoint

[Private preview](http://127.0.0.1:5585/review/account/#meetup-email). An
operator can take a draft through a dedicated Brevo sender command for one
verified test inbox. The member website continues to show a local draft
workflow. The CLI checks provider suppression and then current consent,
attendance, address, and schedule revision at reservation and just before
dispatch. The older notice stays in the account when a move is superseded.
The pending draft view remains usable by the previous version of the pilot.

One durable receipt records the attempted revision and an opaque tag. A lost
response, process crash, ambiguous reply, or absent reconciliation evidence
leaves the receipt held. Reconciliation is an exact inbox-and-tag lookup, and
a held revision never triggers a second POST. A Brevo message ID means
provider acceptance. A real recipient or delivery event must establish actual
delivery. The operator command is separate from account activation and
newsletters. [Send API](https://developers.brevo.com/reference/send-transac-email)
· [Event report](https://developers.brevo.com/reference/get-email-event-report)

Exact reviewed candidate `b87956212287a2747464bbefdc8f7635d55df449`.
Two independent reviewers passed after reproducing two defects on the
previous candidate. First, an outdated time could be queued after a
cancellation or another move. Second, a changing account suppression list
could skip a blocked address between offset pages while keeping the same
total. The final command sends only the current revision. A first-page
recipient block is sufficient to suppress. Clearing a recipient requires a
complete contact-blocklist response of at most 100 entries. The command
always checks domain blocks too. The one-page limit is a pilot design decision
because the documented API offers no snapshot or recipient filter.
[Blocked contacts](https://developers.brevo.com/reference/get-transac-blocked-contacts)
· [Blocked domains](https://developers.brevo.com/reference/get-blocked-domains)

- The full member suite passed 49 tests with one opt-in daemon check skipped.
  Eleven focused delivery tests use a loopback HTTP fixture. They cover
  current-revision changes, suppression, consent and RSVP changes during
  lookup, concurrent reservation, and a child process killed after POST.
- Chromium and WebKit each ran verified guest signup, opt-in, a real host
  reschedule, one fixture POST, and no duplicate after closing and reopening
  SQLite. The fixture returned `<meetup-browser@provider.example.test>`.
  One Chromium draft-only run also checked the previous journey without the
  delivery test enabled.
- Logs and disposable receipts are in `/private/tmp/lotus-meetup-delivery.Zm2xVL`.
  A configured recipient, transactional credential, and verified sender were
  absent from this run. No real inbox delivery occurred.

Qualify one approved real sender and test inbox with the
[operator runbook](../hosting/members/README.md#deliver-a-private-test-notice).
After arrival, match the provider receipt to the delivered event and exercise
a suppressed recipient before enabling unattended delivery.

## Save a confirmed meetup to a calendar

[Private meetup preview](http://127.0.0.1:7283/review/meetups/).
Hosts and guests who have RSVP'd can download an iCalendar file from a
scheduled meetup. The calendar keeps the event's ID when the host moves the
time and advances its sequence from zero. The file contains the start time
and title. The address or call link stays on the meetup page. The page tells
guests to check for changes and update saved events as needed. Importing a
download does not subscribe the calendar to future changes.
[iCalendar event and sequence rules](https://www.rfc-editor.org/rfc/rfc5545#section-3.6.1)

The fresh draw at seed `2026112891` covered a parent planning childcare,
local merchant, shift worker and traveler. In the baseline browser a
confirmed guest could read the date but had no calendar action. In the new
draw at `2026112892`, a keyboard organizer wanted each link to name the
event, and a privacy-minded attendee wanted the meeting place kept out of
calendar sync. The merchant and shift worker wanted the correct time after
a move. The title is in the accessible name and the download includes only
the scheduling fields. These are simulated reactions. Ask a real attendee
“When a meetup moves, what do you expect to happen to the event you saved?”

Two independent reviewers passed product commit
`ecbd2b7d182e5a5426f45bdd6746af70cb399af0`. Chromium and WebKit drove
verified host and guest accounts, downloaded both actual files by keyboard
at a 320 px viewport, and checked the UTC times, stable ID, new sequence,
and absence of private venue and invite data. The guest link disappeared
after withdrawal. The host link disappeared after cancellation. The
existing browser-only planner still exported the one-hour event with its
locally supplied location and agenda. All 16 meetup API tests passed.
One earlier WebKit rehearsal timed out on the signup prompt. The
later exact-tip WebKit run passed after a separate run. Browser logs are
in `/tmp/lotus-meetup-calendar.6ml5o8`. Calendar app import behavior was
outside this browser check.

## Check for meetup updates without reloading

[Private member preview](http://127.0.0.1:7593/review/meetups/). Members
can check for a new time or a host's decision from the meetup page. The
check preserves unfinished forms while the same session is active. A host
editing an earlier schedule must reopen the edit before saving over a newer
one. An expired or switched session clears the previous member's view and
drafts. A guest invitation opened mid-check loads when the check finishes.

Seed `20261128110` drew a first-time member, organizer, shift worker, and
keyboard reader for the baseline. The shift worker could see a reschedule
after reload but found no way to check from the current page. The organizer
wanted the same action for a pending request. The second draw included a
shift worker, reader with intermittent internet, keyboard reader, and a
traveler. They wanted clear retry feedback, retained form values, and the
current time without moving keyboard focus unnecessarily. The final draw
included a reader with intermittent internet, caregiver, shift worker, and
first-time member. They could distinguish checking the account from receiving
email. These reactions are simulated. Ask a real guest “When the host moves
this meetup, where would you look first and what would you want to see?”

Both independent reviewers passed exact tip
`0606da6e9565322e363fa3e49f9be572f7d1920c`. Baseline Chromium timed out on
the missing update control. Exact-tip Chromium and WebKit used separate local
member services with verified accounts. They covered a real reschedule, a
real approval while the request page stayed open, retry after an injected
503, held 200 and 401 responses, stale drafts, calendar downloads, actual
authentication as another member, and rejection of the old tab's write.
Both exercised a 320 px viewport and 200 percent text. Earlier review found
focus loss when a response removed the active input and an invitation dropped
during refresh. Additional focused Chromium and WebKit checks covered the
removed editor, expiry alert, and latest queued invitation. Clearing a hash
still leaves an already shown public invitation open.

The member suite passed 53 tests with one opt-in daemon test skipped. The
anonymous preview API returned 401. Browser and unit logs are under
`~/repos/lotus-private-release-evidence/meetup-refresh-20261128/`.
The preview uses fresh local SQLite state and writes verification links to
its local outbox. The session marker binds this page's reads and writes to
the authenticated session that loaded it. The marker grants no authority
without the request's cookie. The previous member API can still serve its
previous controls. Its UI omits the new update check. Provider delivery and
public membership remain outside this preview.

## See which meetup has requests waiting

[Private meetup preview](http://127.0.0.1:54999/review/meetups/).
An organizer can see the count of requests to review on the closed listing
summary. Opening it brings up the existing request notes and decisions.
After a decision, the visible count follows the host's updated request list.

The simulated reader draw at seed `20261128118` included a first-time host,
a phone-only organizer, a keyboard-only host, a reader at 200% text, a
time-limited organizer, a skeptical guest and an offline commuter. The
baseline gave organizers an RSVP total and a generic label that could hide
a request. In the second draw (`20261128119`), the time-limited organizer
needed a reason to open the panel, the first-time host wanted the action
in plain language and the member awaiting a decision wanted the request
kept private. The host label says “1 request to review” until a decision.
Ask a real organizer “Which meetup needs you to do something, and how can
you tell?”

Baseline Chromium reached a real request and timed out at the missing
count. At `743a9395fe281ec359ac171f37d9fcc6679461e7`, Chromium and WebKit used
separate members and SQLite state. Each checked that the guest could not
see the host count, then opened the host’s collapsed summary with Enter
at 320 px and 200% text. The pending count cleared after approval and the
guest could then see the venue. Both passed the wider reservation, notice
and account-switch journey. Two independent exact-tip reviews passed,
covering host-only visibility, request-state filtering, layout and keyboard
access. Member tests passed 53 with one optional
daemon check skipped. Local verification links used the disposable outbox.
Logs are in `~/repos/lotus-private-release-evidence/meetup-pending.EITb7x/`.

## Find a meetup by city or Online

[Private meetup listings](http://127.0.0.1:55015/review/meetups/#find-a-meetup).
Visitors can filter upcoming listings before signing in. The search matches
partial public city names and Online regardless of case or accents. A live
count reports one match, no matches, or the restored total when cleared.
The filter is local to the current page visit. Listed meeting places still
follow the existing guest invitation or host approval flow.

Seed `20261128131` drew a second-language reader, first host, traveler,
repeat organizer, privacy skeptic, enlarged-text reader and visitor without
an account. The baseline left visitors to scan every listing for a place.
Seed `20261128132` drew a rural member, phone commuter, traveler, unsigned
visitor, keyboard visitor, newcomer to town and second-language reader.
The initial filter let them narrow the list, but a screen-reader visitor
would get no result count after clearing it. The final filter announces
the restored count and keeps focus on the search box. These are simulated
reactions. Ask a real visitor “If there’s nothing near you, what would you
do next from this page?”

The baseline Chromium journey reached actual Oakland and Online listings
and timed out at the missing filter. Both independent reviews passed
`a4ac6bf9dc11cc2519862bf205fc678b14170b6b`. Chromium and WebKit exercised
the exact generated site and authenticated host and guest service at
320 px and 200% text. An unsigned visitor found Online, matched Oakland
with an accented search, reached no results, and restored both cards.
The private example call URL stayed hidden. Both browsers then completed
verification, the request, host approval and venue reveal. All 55 member
tests passed with the disposable daemon enabled. The new preview contains
two labeled sample listings. Logs and the local database are under
`~/repos/lotus-private-release-evidence/meetup-filter.TbZhBC/`.

## Open meetup notifications from the meetup page

[Private meetup pilot](http://127.0.0.1:54632/review/meetups/) ·
[Member inbox](http://127.0.0.1:54632/review/account/#meetup-inbox-title).

Signed-in members can reach their inbox from the meetup page. The link
lands at the inbox heading so a keyboard reader can continue from there.
Members with an expired session can sign in and resume at that heading.
The inbox retains its existing links to the request or meetup it
describes. Verification uses the local outbox. The preview contains
labeled Oakland and Online sample listings.

Seed `20261128233` drew an invited guest, returning host, commuter,
keyboard host and member waiting for a decision. The baseline required
them to infer that notices lived under Member account. The revised
experience gives hosts and guests a clear route to their notices.
Seed `20261128234` drew an unsigned newcomer, regular host, rural
visitor, invited guest and member with a pending request. Their review
highlighted the need to keep browsing open and route an expired
session through sign-in. These are simulated reactions. Ask a returning
guest “Where would you go to see whether the host replied?”

The baseline browser reached a real request and failed on the missing
inbox link. The final Chromium and WebKit journeys used disposable
SQLite and separate verified host and guest accounts. They opened the
inbox with Enter, verified visible heading focus and routing back to
the affected meetup, changed its durable read state, and checked that
an expired session required sign-in before the same member could see
the notice. Both ran at 320 px and 200% text and passed the existing
invite, RSVP, calendar, non-disclosure, cancellation and account-switch
checks. All 63 member tests passed with the optional daemon enabled.
Both independent reviews passed exact
`4d8df26f341480bbdea07439c71c07e58db209cb`.

The meetup HTML SHA-256 is
`da141f3be378c49b477df249a16b39707a1403faa8a03b4406b70e2cd4c8ec60`.
The application, logs, reproducible local runner and verification outbox
are under `~/repos/lotus-private-release-evidence/meetup-inbox-entry.srxNRw/`.
The next membership checkpoint is the approved provider delivery test
for meetup reminders.

## Return a new member to the meetup they chose

[Private preview with sample Oakland and Online listings](http://127.0.0.1:55763/review/meetups/#find-a-meetup).
A visitor who chooses a listed meetup can verify their email, sign in and
return directly to that meetup. The public listing ID travels in the
verification callback fragment so the return can work without the original
tab's storage. An invite code still follows the existing private invite flow.
If the selected meetup has been removed, the page explains the change and
focuses the listings heading. The host still controls venue disclosure.

The IMPRD pass covered the action and fallback text. The intended audience
is first-time guests who have chosen something specific. The text should
tell them where they will go next in short, ordinary words. It passed the
initial accuracy and manipulation audit. Sharing and persuasion were outside
the task. The pool contained 16 roles. Second-language, keyboard and
attention-limited readers, a generic-copy critic, a privacy reviewer and a
guest skeptical of signup were fixed lenses. The other ten were a local
guest, remote guest, shift worker, returning member, organizer, mobile
commuter, screen magnifier user, first-time host, member crossing devices,
and a person with two similarly named events available. Seeds
`20261128301`, `20261128302` and `20261128303` drew additional roles
`9/16/8`, `14/10/13` and `12/15/13` respectively, numbered from seven.

In the baseline, guests trusted seeing the city and keeping the venue
private, but “Return to meetup listings” left them to find the same event
twice. Simulated task comprehension moved from roughly 6 to 8 out of 10
after “Return to the meetup you chose,” and stayed at 8 on the fresh draw.
Plain language and voice stayed steady. The off-device and privacy lenses
found two conditions worth preserving. The return must work when the
verification link opens without the original page's storage, and carrying
the reference must never carry a private venue or invite code. The unlisted
case gives the guest a short explanation and the next available place to
look. These are qualitative simulated reactions. Ask a real guest “You
chose the repair meetup and just verified your email. What do you expect
this link to open?”

Baseline Chromium reached the verified account and failed because the
return action was missing. On `e0eabe6b9785ed936d9a02cd725a573623118fc0`,
Chromium and WebKit exercised the generated preview with separate member
databases and the local email outbox. With two listings present, each
cleared the original tab's storage before opening verification, activated
the return with Enter, checked focus at the chosen listing at 320 px and
200% text, and completed the request and host approval. Both checked the
fallback for an unlisted event and the previous RSVP, inbox, private
venue and account-switch journeys. The backend suite passed 63 tests
with one optional daemon-dependent check skipped.

Meetups HTML SHA-256 is
`aeabbf66066d5af10b064d3eb7d564ecfd3d8b605a3547ec6d9c55ff1c5dcbe3`.
Account HTML SHA-256 is
`47558da2175988618819ceae7ebf021e478c9b7f87187a84be50083545376d4e`.
The generated site, disposable databases and browser logs are under
`~/repos/lotus-private-release-evidence/meetup-exact-return.qVOXmZ/`.
