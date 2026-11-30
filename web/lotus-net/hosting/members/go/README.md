# Citizens backend in Go

This service is the start of the Citizens backend rewrite. It uses Go's HTTP
server and PostgreSQL via pgx. The package includes liveness, database readiness,
and opt-in local signup, email verification, and sessions for new test accounts.

## Run locally

Supply a PostgreSQL connection string as `DATABASE_URL` and run `go run .`.
The server listens on `127.0.0.1:8080` by default. Set
`LOTUS_CITIZENS_LISTEN` to override it. `GET /healthz` checks the HTTP
process. `GET /readyz` returns 204 when PostgreSQL responds and 503 when it
is unavailable. Neither route is cached. Keep deployment values and
credentials in the private infrastructure repository or secret store.

## Private signup review

Point `DATABASE_URL` to a **disposable** PostgreSQL database over an absolute
Unix socket path and create a review directory with mode 0700 for the outbox.
Enable signup explicitly and choose the browser origin used by the local Nuxt
preview. The Go listener and browser origin both require `127.0.0.1` and an
explicit port.

```sh
export DATABASE_URL='host=/absolute/path/to/socket dbname=citizens_review sslmode=disable'
export LOTUS_CITIZENS_PRIVATE_SIGNUP=1
export LOTUS_CITIZENS_LISTEN=127.0.0.1:4184
export LOTUS_CITIZENS_ORIGIN=http://127.0.0.1:4183
export LOTUS_CITIZENS_OUTBOX="$(mktemp -d)"
chmod 700 "$LOTUS_CITIZENS_OUTBOX"
go run .
```

Startup applies the versioned SQL in a transaction before serving signup.
The database role needs schema creation privileges in the review database.
With signup enabled, startup rejects an incomplete signup schema and
`/readyz` also checks that the signup tables are available.
The three enabled routes are `POST /api/auth/sign-up/email`,
`POST /api/auth/send-verification-email`, and `GET /api/auth/verify-email`.
Signup creates a pending account with a salted Argon2id credential and returns
a null session token. Each link is valid for 15 minutes. Verification updates the
account once, and valid links replay the success callback within their original
lifetime. Resends are capped at 32 outstanding links per pending account.

Open a link from its `{to,url,kind}` JSON entry in the private outbox. Files are
mode 0600, and the database stores the link token's SHA-256 digest. If delivery
fails after the database commit, a pending account can request another link.
Use synthetic addresses and discard the outbox alongside the review database.

Verified accounts may sign in through `POST /api/auth/sign-in/email`.
The host-only, HttpOnly cookie carries a random token whose SHA-256 digest
is stored in PostgreSQL for up to seven days. `GET /api/member` identifies the
account whose session is active. `POST /api/auth/sign-out` revokes that
session in PostgreSQL and clears the browser cookie. Sessions are shared
across app instances. The minimal member response carries no consent
changes or sponsorship operations.
Unset `LOTUS_CITIZENS_PRIVATE_SIGNUP` to disable signup, verification, and session routes.

Set `LOTUS_CITIZENS_SIGNUP_TEST_DATABASE_URL` to a disposable Unix socket
database and run `go test -race ./...` for the PostgreSQL checks. The browser
test is `node browser-signup-test.mjs`, with Chromium by default and WebKit
available via `LOTUS_SITE_BROWSER=webkit`. Run it against a loopback Nuxt
preview forwarding `/api/auth/` and `/api/member` to Go.

## Newsletter consent

Citizens stores Lotus Updates consent separately from account mail. Creating
or verifying an account leaves newsletter consent off. Migration 009 records
a pending reconciliation revision in the same transaction as an explicit
preference change. Removing the approved address or deleting its account
also queues reconciliation. Each normalized email has one row, which
survives account deletion. Installing the migration does not queue a bulk
import of earlier preferences.

The pending row is a request to reconcile. The delivery worker must check
the address's current verified consent before using the Resend adapter
and may acknowledge only its observed revision. An older acknowledgement
leaves a newer revision pending. The runtime role requires read access to the
projection health-check columns `revision`, `applied_revision` and
`requested_at`. The trigger functions own the enqueue. A separate worker
must hold acknowledgement authority.

Migration 010 holds a negative Resend decision for a previously tracked
address. Configure `LOTUS_CITIZENS_RESEND_WEBHOOK_SECRET` to register
`POST /api/member/webhooks/resend` in hosted mode. The handler verifies
the raw body and Svix timestamp before reading the event. Contact
unsubscribe and deletion events must match the stored Resend contact ID.
A team delivery suppression is keyed by the tracked recipient address.
A negative decision disables the current preference and leaves a new
projection revision pending. Positive events and repeated deliveries
do not restore consent.

The staging API role needs EXECUTE on `citizens.newsletter_blocked_reason(uuid,text)`
and `citizens.apply_resend_newsletter_block(text,text,uuid,text,timestamptz)`.
It does not need direct writes to the queue or receipt table. Staging
must separately allow the exact POST at the Pages edge and verify the
signature on the forwarded raw body.

Migration 011 enables `citizens reconcile-newsletter` as a separate
bounded worker command. It processes up to 16 attempts per invocation.
Give it a dedicated database role with schema USAGE and EXECUTE on
`citizens.newsletter_work(text)`, `citizens.block_newsletter_work(text,bigint)`,
`citizens.arm_newsletter_admission(text,bigint)`, and
`citizens.record_newsletter_work(text,bigint,boolean,uuid,uuid,boolean,integer,boolean)`.
It does not need table grants. Configure its own `DATABASE_URL`,
`LOTUS_CITIZENS_RESEND_NEWSLETTER_KEY` and
`LOTUS_CITIZENS_RESEND_NEWSLETTER_SEGMENT`. Schedule one worker against
the dedicated test segment. Concurrent invocations serialize their attempts
with a PostgreSQL advisory lock. Contact discovery commits the immutable ID
before a fresh provider read can lead to a segment mutation. The worker
acknowledges its exact revision after confirmed readback. An import ID
and retry time survive process exit. A provider suppression or unsubscribe
blocks admission even if it was first seen by a poll. A replaced contact or
an accepted import that never becomes visible stays pending for investigation.
The worker commits an admission fence before making an add request. If that
request has an unknown outcome, subsequent opt-outs keep checking and removing
membership until the provider outcome can be resolved.
Campaign delivery is a separate workflow.

## Receiving address

Migration 012 adds the optional authenticated `GET` and `PUT`
`/api/member/wallet-address` route. Enable it only with the active
owner-approved registry selected for the wallet and Explorer. Set
`LOTUS_CITIZENS_WALLET_REGISTRY` to the mounted registry path,
`LOTUS_CITIZENS_WALLET_REGISTRY_SHA256` to its lowercase checksum, and
`LOTUS_CITIZENS_WALLET_CHECKPOINT` to the exact block-one RPC hash.
Without all three settings the hosted API cannot enable the route.

A GET returns the pinned profile, current public receiving address or
null, and an opaque session scope. PUT accepts only `address` and
`scope`. Use a native testnet key-hash address to save, or JSON null to
unlink. A stale scope returns 409 and requires a fresh GET. The scope is
specific to the session, verified email, receiving-address revision and
checkpoint. Changing email verification retires any previous links.

The staging API role needs SELECT, INSERT and UPDATE on
`citizens.wallet_links` and SELECT on `accounts.wallet_link_generation`.
The retire trigger covers deletion for
verification changes. Before exposing the route, add the exact paths and
methods to the private Pages edge configuration and rerun the signed-in
browser journey. A linked address is a payout destination supplied by the
member. A subsequent payout or mining service still has to verify the live
node and wallet profile, checkpoint and account eligibility before use.

## Container

Build with this directory as the context. The image runs as a non-root
UID and listens on port 8080. Inject `DATABASE_URL` at runtime. Use
`/healthz` for liveness and `/readyz` for readiness.

```sh
docker buildx build --platform linux/amd64 --load -t citizens-go:local .
```

## Replacement order

1. Review the private signup candidate and choose the auth provider and durable
   schema before adopting Go auth. Qualify sign-in, session revocation, and
   password recovery against the existing browser contract.
2. Port Lotus Updates preferences with versioned SQL migrations. Test
   default opt-out, restart persistence, and retries that preserve the
   member's latest choice. Keep transactional mail and newsletter
   permissions separate.
3. Port member features individually, with explicit staging gates for
   sponsorships, meetup and trade data, and testnet wallet operations.
4. Provision PostgreSQL through the private infrastructure plan. Verify
   backups and a restore before routing the Nuxt client to the new API.
   Preserve the SQLite pilot and its backups during qualification. If
   pilot accounts need to move, test the import or re-verification flow
   before any cutover.

When authorized browser mining is enabled, Citizens reserves one connection
from the configured PostgreSQL pool limit for mining Stop requests. Set a
pool limit of at least two. Stop checks the verified session and current
wallet scope with a short read on that reservation, then releases the
connection before asking the worker to cancel the exact mining session.
General mining work and account traffic continue to share the rest.
