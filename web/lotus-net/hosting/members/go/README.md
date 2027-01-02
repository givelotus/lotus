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

Set `LOTUS_CITIZENS_METRICS_LISTEN` (for example `0.0.0.0:9090`) to serve
`GET /metrics` on a port of its own when hosted accounts are on. It reports
totals for the usage dashboard: accounts, sign-ups per day, sign-ins and how
many accounts use each feature. It never reports a name, email, address or
account id. Do not add this port to a Service or public route.

Migrations 023 to 025 keep the UTC days on which each account signed in
(`citizens.login_days`), because a new sign-in deletes the browser's previous
session and the account's expired ones.
A trigger on `citizens.sessions` fills it, so every way of signing in counts
and a new one needs no code. Deleting an account deletes its days. The privacy
page says that these days are recorded: keep the two in step.

`citizens_retention_returned` over `citizens_retention_accounts` is the share
of accounts that came back in each week after joining. Only whole weeks since
recording began count. Days recovered from before then are marked `backfilled`
and are incomplete. Only signing in counts, and a sign-in lasts 7 days: someone
who visits about once a week may still be signed in and be missed, so the real
share is higher. Deleted accounts are in neither number. To leave out the
accounts of the team and of tests, add them as the schema owner:

```sql
INSERT INTO citizens.team_accounts SELECT id FROM citizens.accounts WHERE email IN ('...');
```

## Roles

`citizens.account_roles` says which roles an account has; one without a row is a
citizen. `rolePermissions` in [`admin.go`](admin.go) says what each role may do:

| Permission | Allows |
| --- | --- |
| `people` | See the list of accounts |
| `roles` | See each account's roles in that list |
| `updates` | Write, publish and delete Lotus Updates, and send a test to oneself |
| `send` | Send an update to everyone (with `updates`) |

Today there is one role besides citizen: `admin`, with all four. An account may
have several roles; what they allow adds up. For a new role, add a line to
`rolePermissions` and its name under `adminArea.role` in the site's languages.

An account with any permission sees an Admin tab in Citizens. Each
`/api/v1/admin/...` route asks for the permission it needs. Without it, signed
in or not, the answer is a JSON 404. That hides what the routes return, not that
they exist: a method that a route does not have answers 405.

No code gives a role, and the server's own database role can only read the
table. The schema owner does, to a verified account:

```sql
INSERT INTO citizens.account_roles (account_id, role)
SELECT id, 'admin' FROM citizens.accounts WHERE email = 'admin@example.com' AND email_verified_at IS NOT NULL;
```

Delete the row to take it back; the next request is refused. The privacy page
says what these people can see: keep the two in step.

`citizens.admins` was the table before roles. It is now a view, for the version
of the server that still reads it. Add nobody through it: that fails.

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
database and run `go test -race ./...` for the PostgreSQL checks. Set
`LOTUS_CITIZENS_GENESIS_TEST_DATABASE_URL` to another empty one for the test that
runs every migration in order, as a deploy does. The browser
test is `node browser-signup-test.mjs`, with Chromium by default and WebKit
available via `LOTUS_SITE_BROWSER=webkit`. Run it against a loopback Nuxt
preview forwarding `/api/auth/` and `/api/member` to Go.

## Newsletter consent

Citizens stores Lotus Updates consent separately from account mail. Updates
are on by default: the sign-up forms of lotus.net, Vase Web and the phone app offer them switched on, and a member can
decline there or turn them off later. The API itself subscribes only an account
whose sign-up form sent `lotusUpdates: true`. Migration 026 switched on, once,
the accounts that had them off on the day it first ran; their
`consent_version` is `default-on/1`.

Migrations 009 and 010 keep what the mail provider reports about an address.
Set `LOTUS_CITIZENS_RESEND_WEBHOOK_SECRET` to register
`POST /api/member/webhooks/resend`; the handler verifies the raw body and the
Svix timestamp. A permanent bounce, a complaint, a suppression, and an
unsubscribe or deletion at the provider each block the address and turn its
choice off (`citizens.block_updates`, migration 030). A temporary bounce does
not. Nothing the provider sends turns updates on.

## Writing and sending Lotus Updates

Posts are rows of `citizens.update_posts` (migration 028), written in the Admin
area. The summary and the body are Markdown. `update_posts.go` is the only
program that reads it, and makes the page's HTML, the RSS feed, both halves of
the email and the admin's preview. HTML inside a post is shown as text, and only
`https:`, `mailto:` and site links (`/path/`) become links. The feed and the
email get whole `https://lotus.net/...` links. The migration inserted the posts
that the site had before; it does nothing once the table exists, so edits and
deletions last.

`GET /api/v1/updates` returns the published posts as `{html, feed}`.
[The edge](../../../edge/README.md) puts them in `/updates/` and
`/updates/feed.xml`, the page asks for them once more in the browser, and the
site's build keeps a copy for when this service is down.

Sending to many people is one mechanism, `campaign.go` and migration 029. A
campaign holds the finished message; `campaign_deliveries` has one row for each
person, with the person's own values in `fields` (`{{name}}` in the message).
A worker in the serving process takes one row at a time:

- Each message has a fixed idempotency key, which the provider honors for 24
  hours. After a crash or a lost answer the row is tried again under that key.
  Past 23 hours it becomes `unknown` instead, as another try could be a second
  copy.
- The person's choice, the block on the address and whether the post is still
  published are read again just before each message. Turning updates off wins
  over anything queued (`skipped`).
- A refusal for good is `failed`, or `unknown` if an earlier try of that row may
  have been delivered. Pressing Send again queues only people who have no
  `sent`, `waiting` or `unknown` row for that post.
- Each serving process sends up to 5 messages a second. The provider allows 10
  for the whole team, and account mail shares them.

Every message has an unsubscribe link that works without signing in, also as
`List-Unsubscribe` with one-click `POST` (RFC 8058). Opening the link only shows
a page with a button, since mail scanners open links.

Settings:

| Setting | Purpose |
| --- | --- |
| `LOTUS_CITIZENS_UPDATES_SENDER` | Optional. Address that updates come from. Without it they come from `LOTUS_CITIZENS_RESEND_SENDER`, like account mail. Set it in `resend-relay` too, which accepts updates from that address only. The address must belong to a domain verified at the provider. |
| `LOTUS_CITIZENS_RESEND_WEBHOOK_SECRET` | Signing secret of the provider's webhook. Without it sending works, and the Admin area warns that bounces and complaints do not reach us. |

Set the webhook secret only once this version is out: an older one does not
know these events. Point the provider's webhook at
`https://citizens.lotus.net/api/member/webhooks/resend` for `email.bounced`,
`email.complained`, `email.suppressed`, `suppression.added`, `contact.updated`
and `contact.deleted`.

Where `LOTUS_CITIZENS_RESEND_RELAY_URL` is set, deploy `resend-relay` from the
same commit first: an older one refuses these messages. The relay takes only
messages to one person that carry our own unsubscribe link.

## Receiving address

Migration 012 adds the optional authenticated `GET` and `PUT`
`/api/member/wallet-address` route. One deployment serves Lotus mainnet and
the testnet together. A member has a separate receiving address, scope and
payout history on each, and saving or removing one leaves the other alone.

| Setting | Meaning |
| --- | --- |
| `LOTUS_CITIZENS_MAINNET_CHRONIK_ORIGIN` | The Chronik index of the mainnet node. Mainnet is served when this is set. |
| `LOTUS_CITIZENS_TESTNET_CHRONIK_ORIGIN` | The same for the testnet. |
| `LOTUS_CITIZENS_NETWORK` and `LOTUS_CITIZENS_MINING_CHRONIK_ORIGIN` | The earlier pair, from when one deployment served one network: the first names the network of the second. Still read, so a deployment that sets only this pair serves that one network as before, and one that sets both forms serves both. A network's own setting wins over the pair. Remove the pair from a deployment once its image reads the two settings above; then remove the reading of it here. |

With no origin, wallet linking is off. Mainnet is the default network wherever
it is served, and the testnet is where it is not; there is no setting for the
default. An origin is HTTPS, or plain HTTP to a loopback or private address
(the seeds' Chronik read relays are private endpoints).
`LOTUS_CITIZENS_MINING_TLS_CA`, `_CERT` and `_KEY` are the client certificate
for an HTTPS origin and are not used for an HTTP one. Citizens reads two paths
from an origin: `GET /explorer/blocks/by-height/1` and `POST /branches/outputs`.

**Which network a request is for.** `?network=mainnet` or `?network=testnet`
on `/api/member/wallet-address` and `/api/member/mining/payouts`; without it,
the default. A network this server does not serve answers 404. The address
in a PUT must be on the network the request names (`xpi1…` on mainnet,
`txpi1…` on the testnet), or the answer is 400. Test funds exist on the
testnet only. `/api/v1/citizens/handles` reads handle bindings on both
networks whichever is the default: an address picks its network by its
prefix, a new binding goes to the network of the address the wallet presents,
and a handle or key hash is looked up on the default network first. Its
default is the wallet default above; a server with no Chronik origin takes it
from `LOTUS_CITIZENS_NETWORK`, which may also be `regtest` there. An
account still has one binding, so binding on one network replaces a binding
on the other.

**Where the network facts come from.** Profile IDs, address prefixes, RPC
network names, hash byte order and chain IDs are generated from
`docs/lotus/network-profiles/v1.json` into `network_profiles.generated.go` by
`sdk/tools/generate_testnet_bindings.py`; nothing else in this package names
them. Address validation has one implementation, `decodeLotusKeyhashAddress`.
Migration 022 widens the saved-address check to admit the mainnet prefix; it
can run any number of times, and existing testnet rows are untouched because
rows are keyed by account, network profile and block one.

Mainnet is one chain: a mainnet node that reports a chain ID other than the
registry's is not read, and the mainnet routes answer 503. For the testnet,
Citizens holds no genesis hash, block-one hash or index profile. It asks
the node's index for block one and takes the answer: the testnet is reset
from time to time, and a reset needs no new setting, registry or image.
On both networks the answer is re-read every 30 seconds. Until a network's
node has answered once, that network's wallet, mining and test funds routes
return 503; start-up and `/readyz` do not wait for a node. Wallet links,
mining payouts and test funds are recorded per block one, so they start empty
on a reset chain.

A GET returns the network profile with the node's block one, the current
public receiving address or null, and an opaque session scope. PUT
accepts only `address` and `scope`. Use a native key-hash address on the
request's network to save, or JSON null to unlink. A stale scope returns 409
and requires a fresh GET. The scope is specific to the session, verified
email, network, receiving-address revision and block one. Changing email
verification retires any previous links on every network.

The staging API role needs SELECT, INSERT and UPDATE on
`citizens.wallet_links` and SELECT on `accounts.wallet_link_generation`.
The retire trigger covers deletion for
verification changes. Before exposing the route, add the exact paths and
methods to the private Pages edge configuration and rerun the signed-in
browser journey. A linked address is a payout destination supplied by the
member. A subsequent payout or mining service still has to verify the live
node and wallet profile, checkpoint and account eligibility before use.

## Container

Build from the repository root context so `sdk/go/browserconnect` is copied
alongside `web/lotus-net/hosting/members/go`. The image runs as a non-root UID
and listens on port 8080. Inject `DATABASE_URL` at runtime. Use `/healthz` for
liveness and `/readyz` for readiness.

```sh
docker buildx build --platform linux/amd64 --load -f web/lotus-net/hosting/members/go/Dockerfile -t citizens-go:local .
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

### Starter test funds

The hosted `GET` and `POST /api/member/test-funds` routes require a verified
member session and a qualified public testnet wallet profile. The POST also
requires the current receiving-address scope. They are disabled unless
`LOTUS_CITIZENS_TEST_FUNDS=1`. Enable the matched Citizens edge route and exact
Gateway path as part of the same rollout.

Run `citizens migrate-test-funds` with the schema owner before enabling the
routes. Grant the web runtime execute on
`citizens.reserve_test_funds(bytea,text,text,uuid,bigint)` and
`citizens.read_test_funds(bytea,text,text)`. Keep the payout tables private
from the runtime role. Open a finite campaign for the qualified profile and
checkpoint only after isolating and funding a testnet payout wallet. Set
`funding_address` to its verified receiving address when opening the campaign.

The payout operator uses a separate libpq role with schema usage, read access
to the request ID, profile, checkpoint, receiving address, amount and request
time. Grant read access to the campaign profile, checkpoint and funding address,
plus these payout grants:

- `test_funds_payouts` read, insert of the ID, txid and signed bytes, and update
  of the observation state, revision, observation time, block height and block ID.
- `test_funds_payout_inputs` insert of the input reservations.

The automatic runner builds with `npm run build:starter-funds` from
`wallets/vase-web` and uses the same qualified node and libpq settings. Run
`node dist-starter-funds/worker.mjs address` to print the address for the
owner-only raw 32-byte key file named by `LOTUS_STARTER_FUNDS_KEY_FILE`.
`node dist-starter-funds/worker.mjs probe` compares the exact testnet node
and index and reports spendable campaign funds without opening PostgreSQL
or broadcasting. A worker sharing the companion node's loopback RPC can
pin its read-only index to production with
`LOTUS_STARTER_FUNDS_CHRONIK_ORIGIN=https://explorer.lotus.net`. The daemon
cookie stays on loopback.

`node dist-starter-funds/worker.mjs advance` checks one confirmed receipt
and advances one pending request. The key, campaign address, max grant, and
fee ceiling must agree with the enabled public testnet. Configure the limits
through `LOTUS_STARTER_FUNDS_MAX_GRANT_ATOMS` and
`LOTUS_STARTER_FUNDS_MAX_FEE_ATOMS`. The worker prefers a previously signed
payment, including after a restart. Keep the key and libpq credentials
restricted to the payout worker.

For manual reconciliation from the Lotus checkout, use
`web/lotus-net/hosting/members/citizens-test-funds-payout.mjs` with Node.
Configure a libpq database or service and the existing qualified testnet
payout node settings used by `first-funds-queue.mjs`. The `list` command shows
up to 100 unconfirmed requests. Sign the exact request amount to the recorded
receiving address with the campaign testnet wallet. Use
`prepare REQUEST SIGNED_HEX_FILE CHANGE_ADDRESS`, then `submit REQUEST`.
`reconcile REQUEST` reads the pinned canonical view and mempool and updates
the receipt, including if an earlier confirmation is reorganized. Keep the
request ID for repeat reconciliation. A lost submit response requires
reconciliation before retry. Prepared bytes and their input reservations stay
fixed across retries. Campaign amounts and remaining capacity count only
testnet coins, and fee funding comes from the isolated campaign wallet.

## Unified Vase & Citizens Single-Binary Architecture

Both **Web Vase** (`wallets/vase-web`) and **Dart Mobile Vase**
(`wallets/vase/vase-client`, configured via `VaseServerConfig` /
`UnifiedBackendEndpoints`) talk to a single unified backend stack:
`lotusd -chronik=1` (plus the Explorer API) for chain data, and this single Go
`citizens` binary (`web/lotus-net/hosting/members/go/`) for all off-chain wallet
and account services:

- **Embedded Blind WebSocket Relay (`internal/relay/`, `wallet_relay_wire.go`)**:
  Mounted at `/api/v1/relay/ws`, `/relay`, `/ws/relay`, and root `/` on
  WebSocket upgrades (e.g. `relay.lotus.net`). Uses `PostgresBroker`
  (`relay_messages` UNLOGGED table + 64-shard `LISTEN/NOTIFY`) when
  `DATABASE_URL` is configured, or `MemoryBroker` in `public` / DB-free mode,
  enforcing 64 KiB max frames, 32 messages / 256 KiB per-topic quotas, 5–300s
  clamped TTLs, 16 subscriptions per connection, and per-topic publish rate
  limits (`PUBLISH_RATE_LIMIT`, `PUBLISH_BURST`).
- **SSRF-Hardened Domain Attestation Proxy (`well_known_connect.go`)**:
  `GET /api/v1/well-known-connect?origin=<https-origin>` fetches
  `/.well-known/lotus-connect.json` with strict `https://` origin validation,
  `net.DefaultResolver.LookupIPAddr` + dial-time IP checks blocking loopback,
  RFC1918, CGNAT (`100.64.0.0/10`), link-local/metadata (`169.254.0.0/16`),
  multicast, and IPv6 ULA/link-local addresses, no redirects (`CheckRedirect`),
  5s timeout, 8192-byte cap, Ed25519 key schema sanitization, and
  `Cache-Control: no-store`.
- **Pairing Bouncer (`pair_bouncer.go`)**: Ephemeral in-memory QR pairing
  rendezvous at `/api/v1/pair/sessions` and `/api/v1/pair/{sessionId}`.
- **Encrypted Backups (`vase_backup_service.go`)**: `/api/v1/backups`,
  `/api/v1/backup-profiles`, and `/api/v1/backups/{profile}/{wallet}`.
- **Handles, Push, Payreq, Oracle, Claims & Universal Links**:
  `/api/v1/handles`, `/api/v1/push/*`, `/api/v1/payreq/*`, `/api/v1/oracle/*`,
  `/api/v1/claims/*`, and `xpi.cash` short links (`/{s,a,p,c,w}`).

