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

To exercise signup, verification, sign-in, and sign-out without the member
features, run `node hosting/members/auth-browser-test.mjs` from the site directory.
Set `LOTUS_MEMBER_ORIGIN` to the loopback Nuxt origin if it differs from the
default and `LOTUS_MEMBER_STATE` to the disposable directory containing the
backend's `outbox/`. This test uses Chromium by default. Repeat it with
`LOTUS_SITE_BROWSER=webkit` against a fresh pilot so the browsers do not share
a throttling bucket. The same test can target a different backend through the
Nuxt proxy. The recovery journey is described below.

Before launch, qualify provider delivery for verification and password recovery,
then deploy the service behind a same-origin HTTPS route with persistent state
and backup. Exercise the Brevo sync and suppression flow with its dedicated
list before sending a campaign. The local preference does not sync contacts or
send mail. Passkeys, shared groups and wallet linking are separate follow-on
work. [Newsletter and payouts plan](../../review/newsletter-vase.md)

## Account mail over HTTPS

The local pilot uses its protected outbox. To run the member service behind
the lotus.net HTTPS edge, set `LOTUS_MEMBER_ORIGIN=https://lotus.net`,
`LOTUS_MEMBER_ACCOUNT_BREVO_KEY` and
`LOTUS_MEMBER_ACCOUNT_BREVO_SENDER`. Use a verified sender. The service
still listens on loopback and requires the canonical Host header. Route
only the intended account and member API paths through the HTTPS edge,
preserve Host and Origin, and keep account endpoints outside edge caches.
Do not log verification query strings. Rate-limit signup, resend and reset
at the edge by trusted client IP. The hosted origin is reachable only
through the Access-protected Pages path and trusts only the
`X-Lotus-Client-IP` header set by that worker from Cloudflare request
metadata. The fallback is a shared per-path bucket when the address is
unavailable. Keep address headers out of request logs.

Account mail uses the transactional endpoint with per-recipient tracking
consent set to false. Enable the corresponding Brevo account setting and
check the delivered links in an approved test inbox before rollout. Keep
the provider key outside the repository. Account mail creates no marketing
subscription. The separate newsletter settings and opt-in control that.
[Brevo transactional mail](https://developers.brevo.com/docs/send-a-transactional-email)
· [Brevo tracking configuration](https://help.brevo.com/hc/en-us/articles/37113920427922-About-email-tracking-pixels-and-the-CNIL-recommendation-in-Brevo)

## Select a mining network

The member service uses the admitted regtest profile by default. To test the
peer-enabled pool, explicitly set `LOTUS_MEMBER_POOL_PROFILE` to the reviewed
provisional testnet registry ID. The current local mining proof used
`lotus-v2-testnet-placeholder-5e8fa08f`.

Set `LOTUS_MEMBER_POOL_RPC_PORT` and `LOTUS_MEMBER_POOL_CHRONIK_PORT` to the
local ports, `LOTUS_MEMBER_POOL_COOKIE` to the absolute path to the protected
RPC cookie, and `LOTUS_MEMBER_POOL_CHECKPOINT` to this instance's verified
block-one hash in RPC byte order. Configure the daemon with its own native
testnet pool payout address. Keep the node endpoints behind the member service.

The peer-testnet adapter requires a connected peer and matching RPC and Chronik
identity, checkpoint and tip before review or start. Address links are stored
per profile. Keep the testnet wallet and explorer on that same instance before
offering this flow to reviewers. This switch does not enable wallet signing or
configure hosted routes. [Browser mining and payout evidence](../../review/member-mining-pilot-20261128.md)

## Request first test funds

Start the local member pilot with `LOTUS_MEMBER_FIRST_FUNDS=1` and the exact
regtest distribution checkpoint and Vase gateway configured. In a verified
account, save the receiving address from that wallet. The address panel then
offers **Request test XPI**. The pending request persists. Canceling it or
replacing its receiving address removes it from the active queue. Newsletter
and mining settings have no effect on eligibility.

Use the same flag in the local Nuxt member preview to show **Request test
XPI** under Get started → How to get XPI. The link preserves the receiving
address destination through verification and sign-in.

To review the active queue for this instance, use the same
`LOTUS_MEMBER_STATE` and `LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT` as the pilot
and run `node hosting/members/first-funds-queue.mjs` from the site directory.
The default command is a read-only operator view of requests that still need
funding and prepared payments that still need settlement. It shows each
prepared payment's ID and digest after an operator restart. Keep receiving
addresses and signed bytes out of logs and public artifacts.

To test the operator submission path on disposable regtest, use a signed
native payment from an isolated funding wallet, before broadcasting it. Set
the same regtest checkpoint, cookie, RPC port, and Chronik port as the Vase lab.

```sh
node hosting/members/first-funds-queue.mjs --prepare \
  "$request_id" "$amount_atoms" "$signed_hex_file" "$change_address"
node hosting/members/first-funds-queue.mjs --prepared-status "$request_id"
node hosting/members/first-funds-queue.mjs --submit "$request_id" "$prepared_txid"
```

Preparation verifies the recipient and exact amount, allows at most one
change output to the declared funding wallet address, checks node admission, and
stores one set of signed bytes. The request moves to the prepared list and
the member sees that a test payment is prepared. Run the same submit command
after a lost response or once a block includes the payment. A confirmed
transaction produces a receipt. Once reconciliation finds the exact signed
payment in the node's mempool, the member sees that it is waiting for a
block. If an unconfirmed payment is later absent from both the mempool
and the confirmed chain, the account returns it to the prepared state.
The command can only retry the stored bytes and reports
the transaction it sees.
If a request's current account or address changes before submission, the
command refuses to send. Keep the hold until the operator reconciles it.

To check a prepared payment without broadcasting, run
`node hosting/members/first-funds-queue.mjs --reconcile "$request_id" "$prepared_txid"`.
If the node removes the recorded block, reconciliation hides the old
confirmation in the member account and brings the payment back into the
operator's prepared list. It preserves the transaction ID and signed
bytes. Later observation of those same bytes in a different canonical
block updates the receipt. Neither reconciliation nor a later submit
command will broadcast a previously confirmed payment. An unavailable
index leaves the last successful observation in place.

To check up to eight prepared payouts at a time without broadcasting, run
`node hosting/members/first-funds-queue.mjs --reconcile-page`. Pass the returned
`next` request ID to the next invocation and continue until `next` is null.
Begin every new sweep without a cursor to pick up new requests and recheck
earlier confirmations. A check failure is reported per request and the
process exits nonzero after checking the page. Retry the failed request
with `--reconcile` or start a new sweep. The command needs the same verified
network instance as the single-payment command.

When upgrading an existing member database, start the member service with
first funds enabled before using the upgraded operator command. The service
creates the table for unconfirmed observations during startup.

For a payment sent outside the preparation flow, such as the earlier manual
Vase rehearsal, pass the raw signed hex from the daemon once it is mined.

```sh
node hosting/members/first-funds-queue.mjs --record-confirmed \
  "$request_id" "$amount_atoms" "$signed_hex_file"
```

Recording verifies the output and requires both independent RPC and Chronik
observations on the isolated node. It rechecks the request in SQLite before
recording the receipt. The member sees the recorded block and transaction ID.
Use Vase to check the current spendable balance. The command records an
existing transfer. Scheduling the reconciliation sweep, operator custody,
and the same reorganization checks on the approved peer testnet are still
hosted rollout work.

## Password recovery in the private pilot

From [the sign-in page](http://127.0.0.1:6285/review/account/?signin=1), choose
**Forgot your password?** and enter the address of a verified test account.
Open the matching `password-reset` entry in the disposable outbox within
15 minutes. Changing the password revokes existing web sessions and retires
the account’s outstanding reset links. A reset also clears that account’s
private mining session when a pool is connected. The link is a credential.
Use the outbox locally and avoid pasting the link in reports.

Run `node hosting/members/recovery-browser-test.mjs` with the preview origin
and disposable member state set as above. Chromium and WebKit passed the
request and recovery journey at 320 pixels with 200% text, including keyboard
navigation, old password rejection, revoked sessions and rejection of both
used and other outstanding links. The public build omitted both account
routes. The member suite passed 49 tests, with its opt-in live pool test
skipped. Independent UX and authority reviews passed at
`ab65093a4870ac664a20844bd0bc8ce61402dc66`. Logs are in
`~/repos/lotus-private-release-evidence/member-recovery.0mPbvf/`.

The pilot uses one member-service process and the pinned Better Auth SQLite
schema. Check the reset-link trigger and credential ordering when upgrading
Better Auth or introducing multiple workers. Known and unknown addresses
receive the same body. Delivery to an external inbox and response timing
remain to be qualified. [Better Auth email and password](https://better-auth.com/docs/authentication/email-password)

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
The pilot also accepts a restricted `rkcs_test_` key from Stripe's
claimable-sandbox CLI. Use a separate CLI project and config file in a
private directory. The same project must create the price and run the
listener. Check that the sandbox has an expiry date and that the returned
price reports `livemode: false`. Keep the claim URL alongside the other
private credentials. [Stripe claimable sandboxes](https://stripe.dev/blog/claimable-sandboxes-frictionless-stripe-accounts-for-agents)

After returning from Checkout, the account offers the portal and status refresh
once the customer record exists. An active Stripe subscription makes the
separate supporter-title choice available.
Test the portal's change and cancellation controls, event replay and the title
after cancellation. The app's local contract test (`node --test sponsorship.test.mjs`)
uses the Stripe SDK for signing and verification and an isolated provider
fixture. The [hosted sandbox run](../../review/sponsorship-panel.md#hosted-stripe-sandbox)
records the browser and webhook checkpoints for repeating qualification.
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
The member server prepares drafts locally. An operator can qualify delivery
separately with one approved test inbox.

Set `LOTUS_EXPECT_MEETUP_INBOX=1` and `LOTUS_EXPECT_MEETUP_EMAIL=1` when running
`node hosting/members/meetups-browser-test.mjs` against this version.

### Deliver a private test notice

The member server still prepares drafts only. The delivery command is a separate
operator action. It works against one local member database and one explicitly
configured, verified test inbox. Use the same disposable database as the
browser preview. Create a member with the test inbox, verify it, opt in to
meetup schedule emails, RSVP, and have a second test member move the meetup.

Set `LOTUS_MEMBER_STATE` to the preview state directory,
`LOTUS_MEETUP_TEST_INBOX` to the approved test address,
`LOTUS_MEETUP_BREVO_API_KEY` to the transactional credential, and
`LOTUS_MEETUP_BREVO_SENDER` to a verified sender email. Keep the credential
out of shell history and the repository. The transactional credential is
independent of the newsletter worker's configuration.

```sh
node hosting/members/meetup-delivery.mjs send
node hosting/members/meetup-delivery.mjs reconcile
# Or specify a held tag from the command output.
node hosting/members/meetup-delivery.mjs reconcile "$MEETUP_RECEIPT_TAG"
```

The first command checks the recipient and domain against Brevo's suppression
lists, rechecks current consent, attendance, and schedule revision, and reserves one draft before
making a send request. Superseded notices remain in the account inbox. The
sender stops if the suppression list would need more than one page to clear
the recipient. Offset pagination has no stable snapshot for this check.
An accepted receipt is stored with the provider message
ID and a random tag. Confirm actual delivery in the test inbox or Brevo's
transactional logs. If a request is held, the second command looks for matching
provider events by exact inbox and tag. A pending or ambiguous result stays
held. The sender never issues another POST for that reserved schedule revision.
Confirm the provider result before deciding how to handle a held notice. A host
change or withdrawal after the request starts cannot recall that request.
[Send API](https://developers.brevo.com/reference/send-transac-email) ·
[Transactional suppression list](https://developers.brevo.com/reference/get-transac-blocked-contacts) ·
[Blocked domains](https://developers.brevo.com/reference/get-blocked-domains) ·
[Event report](https://developers.brevo.com/reference/get-email-event-report)

For local qualification set `LOTUS_EXPECT_MEETUP_DELIVERY=1` along with both
meetup browser flags above. It exercises the transactional HTTP contract on
loopback without provider credentials. The member service has no automatic mailbox sender.

## Preview a test distribution for a Lotus Updates issue

From `web/lotus-net`, use the disposable member service directory and
the same `LOTUS_MEMBER_DISTRIBUTION_CHECKPOINT` and
`LOTUS_MEMBER_DISTRIBUTION_VASE_PORT` as its running pilot.

```sh
node hosting/members/distribution-preview.mjs a-gameplan-for-the-first-meetup 1250000
```

Use an issue ID from `app/data/updates.json` and an amount in whole atoms
per member. One XPI is one million atoms. The command checks the live
Vase gateway for the exact private regtest instance, then counts members
with a current verified email, a saved Lotus Updates opt-in for that
email, and a receiving address for the instance. It uses local choices
independently of Brevo delivery. Compare the recipient count and the
distinct address count to spot shared destinations.

The command prints aggregate data and a fingerprint of the issue,
amount, network, and current recipient addresses and revisions.
Re-run it to see whether the plan still matches. The command has no
send or persistence step. It opens member rows and schema read-only.
SQLite can create WAL and shared-memory sidecars alongside a stopped
WAL-mode database, so keep the disposable directory private.

After checking the preview total and recipient count, run the same command
with `--approve` followed by the displayed fingerprint. The operator command
uses the same private regtest instance and rechecks consent in the write
transaction. It records one approval for that issue and checkpoint. Repeating
the same approval while the roster is current returns the original time.
A changed roster or amount requires review and cannot replace an existing
approval. The record stores the amount, count and fingerprint without copying
email addresses or wallet addresses. Signing, sending and replacing an
approval require separate operator tooling.

Use `node hosting/members/distribution-preview.mjs <issue-id> --approval-status`
to recover the historical record after a lost response. It reads the saved
amount, count, fingerprint and UTC approval time for the configured
checkpoint, even if the gateway is unavailable or consent has changed.
It reports a past approval. Check the current preview before using it.

To stage a transaction on the same private regtest, create and sign a v7
transaction in a separate test funding wallet. Specify its native change
address during funding. Use the normal Vase Web SDK preparation so the
pinned Nakamoto decoder is available. Configure the same
`VASE_REGTEST_CHECKPOINT`, `VASE_REGTEST_COOKIE`, `VASE_RPC_PORT`, and
`VASE_CHRONIK_PORT` as the isolated payout node. Then run:

```sh
node hosting/members/distribution-preview.mjs a-gameplan-for-the-first-meetup --prepare /private/path/payout.hex "$change_address"
node hosting/members/distribution-preview.mjs a-gameplan-for-the-first-meetup --prepared-status
```

Preparation checks mempool admission without broadcasting and matches
each native output and amount against the current approved roster.
It accepts at most one output to the specified change address. The
private SQLite record preserves the exact signed bytes and leaves
their public transaction ID and byte digest available through status.
Status reports a historical record, even if the gateway is unavailable.
Keep the private database and backup restricted. Anyone with those
signed bytes and access to the same network can submit the transaction.
The operator signs externally and explicitly invokes submission and reconciliation. A live payout service needs a separate signing boundary.

Run `node hosting/members/distribution-preview.mjs <issue-id> --reconcile`
to check the prepared transaction on the same isolated node. Use the same
Vase RPC and Chronik settings as preparation. The command returns:

- `unseen` if the checked canonical history and mempool contain no match.
- `pending` if the exact bytes are in the local node's mempool.
- `confirmed` if the exact bytes are in the canonical block reported by
  Chronik and RPC. The result includes the block height and explorer-order ID.
- `wire-mismatch` if the ID is present with bytes different from the
  prepared transaction. This needs operator review.

An unavailable or changed chain view returns an error. This is a point-in-time
status check. Reconcile again after an uncertain submission, restart, or
reorganization. An unseen result alone gives no authority to retry payment.

For an explicit submission on the same isolated test node, run
`node hosting/members/distribution-preview.mjs <issue-id> --submit <prepared-txid>`.
Use the explorer-order transaction ID printed by `--prepared-status`.
An already pending or confirmed exact transaction is returned without
another broadcast. For an unseen transaction, the command rechecks consent
and verifies the recorded bytes and their transaction ID before sending.
A successful RPC response returns `submitted`. An uncertain response
exits with an error. Run `--reconcile` for that transaction before deciding whether to
run the explicit submit command again. This command is for loopback regtest
with peer networking disabled throughout the operation. Keep that setting
fixed while submitting.

### Private mining worker

`node mining-worker.mjs` runs the pool adapter separately from account storage.
It listens only on loopback. An authenticated account service can delegate work
through `POST /internal/mining/v1` using the service bearer secret. Delegate
only a currently verified account, its current canonical Vase address, its
wallet-link scope and epoch, and the pinned profile and block-one checkpoint. Use the
same scope for review, start, work, shares, and stop. The worker keeps one
process's reservations and forwards only the pool actions. A stop can cancel
the matching reservation after jobs are issued; a share already submitted to
the daemon can still settle. For unlink or login revocation, the account
service can send `{ "action": "revoke" }` under the retiring account scope
with `address: null`. This cancels only the matching scope, including a
reservation still starting. After a wallet change commits, the Go service
sends `{ "action": "revoke-wallet" }` with the retiring epoch and
`address: null`. This releases work for that address revision across
logins, including pending reservations. A delayed cleanup cannot release a
new revision, even if the user saves the same address again. The committed
revision fences old requests even when the worker is unavailable and its
reservation has to expire. Keep the Go caller and worker interface revisions
together when enabling mining.

The worker uses the existing `LOTUS_MEMBER_POOL_*` pins, loopback daemon cookie,
and Chronik configuration. Set the worker's loopback port, registry path,
registry SHA-256 and private bearer through `LOTUS_MINING_WORKER_PORT`,
`LOTUS_MINING_WORKER_REGISTRY`, `LOTUS_MINING_WORKER_REGISTRY_SHA256` and
`LOTUS_MINING_WORKER_SECRET`. The command uses the qualified testnet gate.
A local test can create the adapter with a disposable regtest profile.
Keep the worker address and credential in private infrastructure. A deployed
cross-host caller requires a private TLS path. The worker does not own PPLNS
accounting, which stays with the pool daemon.
