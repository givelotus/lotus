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

Check two states after returning from Checkout. The return page confirms only
that the browser is back. The account adds management controls after a verified
event has been reconciled with Stripe. The title takes a separate opt-in.
Test the portal's change and cancellation controls, event replay and the title
after cancellation. The app's local contract test (`node --test sponsorship.test.mjs`)
uses the Stripe SDK for signing and verification and an isolated provider
fixture. Use an actual Lotus sandbox to qualify hosted Checkout and Portal.
Run one member service per pilot database. An unresolved Checkout request keeps
its original Stripe idempotency key. An older unresolved request is searched
by customer and attempt metadata before the service allows a replacement.
[Stripe test cards](https://docs.stripe.com/testing) · [Stripe webhooks](https://docs.stripe.com/webhooks)
