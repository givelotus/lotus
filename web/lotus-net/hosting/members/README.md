# Private member pilot

The pilot adds an account entry to the header, Community and Updates. A visitor
can create an account, verify their email, sign in and save a separate Lotus
Updates choice. The account and preference live in SQLite. Verification
messages go to a local outbox for the reviewer to open. The pilot listens on
loopback and has no public deployment target.

From `web/lotus-net`:

```sh
npm --prefix hosting/members ci
export LOTUS_MEMBER_STATE="$(mktemp -d /tmp/lotus-members.XXXXXX)"
export BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
printf '%s\n' "$LOTUS_MEMBER_STATE"
npm --prefix hosting/members start
```

In a second terminal from the same directory:

```sh
LOTUS_INTEGRATED_REVIEW=1 LOTUS_MEMBER_PILOT=1 npm run dev -- --port 4183
```

Open [the account page](http://127.0.0.1:4183/review/account/), use a disposable
`example.test` email, and open the verification URL in the matching JSON
message in the state directory’s `outbox/`. Treat those links as credentials.
Use a fresh directory between pilots, or keep the state and the same secret to
resume. Run the Chromium and WebKit journey by setting `LOTUS_MEMBER_STATE` to
that same directory and running `node hosting/members/browser-test.mjs`.
The test creates disposable accounts.

Before launch, qualify verified delivery to a test inbox and password recovery,
then deploy the service behind a same-origin HTTPS route with persistent state
and backup. Exercise the Brevo sync and suppression flow with its dedicated
list before sending a campaign. The local preference does not sync contacts or
send mail. Passkeys, shared groups and wallet linking are separate follow-on
work. [Newsletter and payouts plan](../../review/newsletter-vase.md)

## Stripe test sponsorship

Set `LOTUS_STRIPE_TEST_KEY`, `LOTUS_STRIPE_PRICE` (an active monthly USD
test price), and `LOTUS_STRIPE_WEBHOOK_SECRET` to connect a dedicated
Lotus sandbox. Keep these values outside the repo. Enable subscription changes
and cancellation in the sandbox’s Customer Portal. Use `stripe listen` in
that sandbox to forward `checkout.session.completed` and
`customer.subscription.created`, `.updated` and `.deleted` events to
`http://127.0.0.1:4184/api/member/sponsorship/webhook`. Pass the listener’s
signing secret as the webhook secret. Use the supported test card from Stripe’s
test documentation. The preview rejects live keys, prices and events.

After returning from Checkout, the account offers the portal and status refresh
once the customer record exists. An active Stripe subscription makes the
separate supporter-title choice available.
Test the portal's change and cancellation controls, event replay and the title
after cancellation. The app's local contract test (`node --test sponsorship.test.mjs`)
uses the Stripe SDK for signing and verification and an isolated provider
fixture. Use an actual Lotus sandbox to qualify hosted Checkout and Portal.
Run one member service per pilot database. An unresolved Checkout request keeps
its original Stripe idempotency key. An older unresolved request is searched
by customer and attempt metadata before the service allows a replacement.
[Stripe test cards](https://docs.stripe.com/testing) · [Stripe webhooks](https://docs.stripe.com/webhooks)

## Meetup schedule email pilot

From a verified member account, open **Meetup notifications**. The **Meetup
schedule emails** checkbox starts off. It covers time changes and cancellations
for meetups the member is going to. Lotus Updates has its own preference.
The inbox still shows its usual notices whether either email preference is on.

The pilot writes local drafts in the same SQLite transaction as the schedule
revision. Eligible drafts contain the recipient, a subject, the meetup title,
and a time and time zone for a move. A draft directs the reader to their
account. The draft omits the venue, the invitation code and other participants.
Inspect counts without exposing recipient addresses with:

```sh
sqlite3 "$LOTUS_MEMBER_STATE/members.sqlite" \
  'SELECT revision, count(*) FROM member_meetup_email_pending GROUP BY revision;'
```

Use the `member_meetup_email_pending` view to inspect the current queue with
private test data. Drafts are removed on opt-out, address or verification
changes, or RSVP withdrawal. Turning the preference on affects future changes.
The pilot prepares drafts locally. A real transactional delivery adapter needs
a dispatch receipt, suppression checks, and reconciliation for ambiguous
provider outcomes before an approved test inbox receives an email.

Set `LOTUS_EXPECT_MEETUP_INBOX=1` and `LOTUS_EXPECT_MEETUP_EMAIL=1` when running
`node hosting/members/meetups-browser-test.mjs` against this version.
