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
