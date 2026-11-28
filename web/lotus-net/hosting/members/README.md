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
