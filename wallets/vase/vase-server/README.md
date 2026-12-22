# Vase Server

Vase Server provides a hardened, self-authenticating `@handle` directory
directory API for Vase wallets. HTTP routing uses Go's standard `net/http`
package, and persistence uses an abstract `storage.HandleStore` interface with
both PostgreSQL (`pgx/v5`) and in-memory backends.
It also turns chain activity on registered addresses into push alerts; see
[Push alerts for wallet activity](#push-alerts-for-wallet-activity).

Unauthenticated location (`Longitude`/`Latitude`) and legacy `/userinfo` PII
collection have been purged. No location coordinates, phone numbers, or E.164
hashes are stored.

## API

### `GET /healthz`
Returns `200 OK` with `{"status":"ok"}`. Exempt from rate limiting.

### `PUT /v1/handles/{handle}`
Registers or updates a Vase-key-signed `@handle` record.

Request body (strict JSON, max `4096` bytes):
```json
{
  "handle": "alice",
  "payment_code": "PM8T...",
  "pubkey_hex": "02...",
  "seq": 1,
  "timestamp": 1733300000,
  "signature_hex": "..."
}
```

Validation & security rules:
- **Handle format:** `^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$` (3–24 lowercase chars) and not in the reserved blocklist (`admin`, `support`, `security`, `vase`, `lotus`, `givelotus`, `official`, `system`, `root`, `help`, `citizens`, `explorer`, `rapture`, `frank`, `wallet`).
- **Signature verification:** `signature_hex` (64-byte compact `r||s` or DER-encoded secp256k1 ECDSA) must verify under the 33-byte compressed secp256k1 `pubkey_hex` over `SHA256` of the canonical domain-separated message:
  ```
  vase-handle/1\n<handle>\n<payment_code>\n<seq>\n<timestamp>
  ```
- **Ownership & anti-replay:** If `handle` already exists, `pubkey_hex` must match the existing owner (`403 Forbidden` otherwise) and `seq` must be strictly greater than the stored `seq` (`409 Conflict` otherwise).
- **Clock skew:** `timestamp` (Unix seconds) must be within `±5m` of server time.
- **Rate limiting:** Per-IP token-bucket rate limiter (`429 Too Many Requests` with `Retry-After`).
- **Version 1:** Existing records sign a reusable `payment_code` (for example, a BIP47-style `PM8T…` code). Vase Web does not implement BIP47 address derivation, so it cannot pay these records directly.

### Version 2 Lotus address record

Version 2 keeps the reusable `payment_code` intact and adds a separate Lotus
`payment_address`. The owner signs both values, so a directory cannot substitute
the address independently:

```json
{
  "version": 2,
  "handle": "alice",
  "payment_code": "PM8T...",
  "payment_address": "rxpi1p...",
  "pubkey_hex": "02...",
  "seq": 2,
  "timestamp": 1733300000,
  "signature_hex": "..."
}
```

The signature message is
`vase-handle/2\n<handle>\n<payment_code>\n<payment_address>\n<seq>\n<timestamp>`.
Clients verify it locally and validate `payment_address` against their active
Lotus network before paying. Version 1 records and signatures remain supported.

### `GET /v1/handles/{handle}`
Returns the stored signed `HandleRecord` JSON so clients can verify the
secp256k1 signature locally without trusting the server. This public, read-only
endpoint allows credential-free cross-origin GET requests (`Access-Control-Allow-Origin: *`)
so hosted Vase clients can use a separately hosted handle directory.

## Push alerts for wallet activity

The server watches Chronik for transactions that spend from or pay to a
registered address and asks the Lotus push service to alert the wallet's
devices. Devices register with the push service (`/api/v1/push/*` on
`lotus.net`, in `web/lotus-net/hosting/members/go/internal/push`), which owns
device tokens, delivery to phones and browsers, and rate limits. This server
holds only pairs of address and topic, and sends no message text: the alert is
a wake-up, and the wallet shows its own wording after it refreshes.

Push alerts are **on by default**. There is no switch to enable them: the
server watches every network it has a Chronik URL for, and a wallet turns alerts
off for itself with `DELETE`.

### `PUT /api/v1/notifications/{address}/{topic}`
Turns alerts on for one address. `address` is an `xpi1…` (mainnet) or `txpi1…`
(testnet) address on a network this server watches; `topic` is the 64-character
lowercase hex topic the wallet's devices subscribed to at the push service.
Returns `204`; repeating it changes nothing. `400` for another network or a
malformed value, `503` once 10,000 pairs are registered.

### `DELETE /api/v1/notifications/{address}/{topic}`
Turns alerts off for that pair. Returns `204` whether or not it was registered.
Other topics registered for the same address keep their alerts.

Both routes are rate-limited per IP and may be called from another origin.
Anyone who knows a pair can remove it, and nothing proves that the caller owns
the address. That is acceptable because an alert carries no wallet data and
activity on an address is public.

### Configuration

| Environment variable | Meaning |
| --- | --- |
| `VASE_CHRONIK_URL` | Chronik base URL of a mainnet node. Set it to watch mainnet. |
| `VASE_CHRONIK_TESTNET_URL` | Chronik base URL of a testnet node. Set it to watch testnet as well. |
| `VASE_PUSH_NOTIFY_TOKEN` | The push service's notify credential (its `LOTUS_PUSH_NOTIFY_TOKEN`). Never log this value. |
| `VASE_PUSH_ORIGIN` | Push service origin. Defaults to `https://lotus.net`. |

- With no Chronik URL the routes are absent and the server logs
  `push alerts are off: no Chronik URL is set` once.
- With a Chronik URL but no `VASE_PUSH_NOTIFY_TOKEN` the server starts and runs
  normally, accepts registrations, sends nothing, and logs
  `push alerts are not being sent: VASE_PUSH_NOTIFY_TOKEN is not set` once.
- Registrations live in the `push_alerts` table; `go run ./migrate` creates it.

### Behaviour and limits

- One alert per transaction and topic: a transaction seen in the mempool does
  not alert again when it confirms. The push service also spaces alerts per
  topic.
- Sending and receiving both alert, including change returning to the wallet.
- Registrations are re-read every five seconds, so several server replicas stay
  in step without talking to each other. Replicas each send; the push service's
  spacing absorbs the duplicates.
- Chronik has no replay. Activity while the connection is down is not alerted
  afterwards, and a failed alert is retried three times and then dropped.
  Wallets still refresh their balance on their own.
- The watcher matches a transaction to addresses by looking for their branch
  roots in the output bytes Chronik returns; it does not parse the output
  layout.

## Development & Verification

```sh
GOTOOLCHAIN=local go mod tidy
GOTOOLCHAIN=local go test -v -race -count=1 ./...
GOTOOLCHAIN=local go vet ./...
GOTOOLCHAIN=local go build -o /tmp/vase-server .
GOTOOLCHAIN=local go build -o /tmp/vase-migrate ./migrate
```

The Docker image is built from the repository root, because the server uses the
Go SDK in `sdk/go`: `docker build -f wallets/vase/vase-server/Dockerfile .`

Set `STORAGE_BACKEND=memory` for local ephemeral testing without PostgreSQL, or
configure `DB_STRING` and run `go run ./migrate` for PostgreSQL persistence.

## Account-scoped encrypted wallet backup service

The original handle routes and migration remain unchanged. Encrypted backups
are an explicitly configured, separate deployment mode; they are disabled in
the default handle process. The backup server stores ciphertext only. It does
not validate the cryptographic integrity or decryptability of that ciphertext;
the interoperable client must verify the AEAD binding and recovery locally.

### Serving and migration

Set the following only for the separate backup deployment:

| Environment variable | Meaning |
| --- | --- |
| `VASE_ENABLE_BACKUPS=true` | Explicitly enable backup routes; invalid/missing dependencies fail startup. |
| `VASE_BACKUP_ONLY=true` | Serve backup endpoints, not the handle directory. |
| `VASE_BACKUP_DB_STRING` | Backup database runtime-role DSN. Never log this value. |
| `VASE_BACKUP_PROFILES_JSON` | Trusted operator-pinned array of objects `{ProfileID,ChainID,Genesis,Checkpoint}`; all three digests canonical lowercase 64 hex. Take qualified values from the reviewed chain registry, not client data. A previously stored profile must retain its immutable binding. |
| `VASE_ACCOUNT_AUTH_INTROSPECT_URL` | Dedicated private HTTPS authority endpoint ending exactly `/api/internal/vase-assertion/introspect`. |
| `VASE_ACCOUNT_AUTH_SERVICE_TOKEN` | Separate private service credential used to authenticate introspection requests. |
| `VASE_ACCOUNT_AUTH_CA_FILE` | Optional trust-root PEM file for the private authority certificate; if set, trust only its roots. |
| `VASE_ROTATION_SERVICE_TOKEN` | Separate private service credential the authority uses to check/cancel a credential-rotation fence. |
| `VASE_BACKUP_TLS_CERT_FILE`, `VASE_BACKUP_TLS_KEY_FILE` | Required TLS certificate and private key paths for the backup HTTP server. |
| `PORT` | Listen port (default 8080). Use HTTPS probes. |
| `VASE_BACKUP_BIND_HOST` | Optional explicit IP bind address; local fixtures use `127.0.0.1`, deployment uses its private service network. |

Run the migration binary explicitly with `VASE_MIGRATE_BACKUPS_ONLY=true`,
`VASE_BACKUP_DB_STRING` set to the **migration owner** DSN, and
`VASE_BACKUP_RUNTIME_ROLE` set to `vase_backup_stage_api` or
`vase_backup_prod_api` as appropriate. This installs only the backup tables
and grants the selected runtime role schema USAGE, SELECT/INSERT/UPDATE on
`public.wallet_backups` and `public.wallet_backup_epochs`, and
SELECT/INSERT/DELETE on `public.wallet_backup_rotations` and
`public.wallet_backup_rotation_cancellations`. The runtime role
must not own the schema/tables or have CREATE privileges. The owner and
runtime credentials are distinct by environment. Startup never migrates.
The `/readyz` path checks the migrated schema through the runtime connection;
`/healthz` is liveness. Neither returns account or database details.

The separate backup server is intended for private ClusterIP routing with
TLS verification at the PWA proxy. Expose only the listed user-facing API
routes through that proxy, never the private rotation endpoints. Use
least-privilege network policy and independently scoped secrets.

### User API

All routes require `Authorization: Bearer <short-lived Lotus account assertion>`.
The account authority verifies current session and credential epoch online via
private HTTPS introspection on every request. The server additionally verifies
issuer `lotus-accounts`, audience `vase-backup`, scope, expiry, immutable account
UUID and mutation freshness (5 minutes). The client never supplies the
authoritative account identity, credential epoch, chain ID, or genesis.
Membership and sponsorship are not authorization criteria.

The public backup routes use a process-wide preauthentication token bucket
(100 requests/second, burst 200) to bound authority introspection traffic,
then a bounded per-account bucket keyed exclusively by verified account UUID
(5 requests/second, burst 20). Neither trusts forwarding headers or allows
the shared PWA proxy's peer IP to consume another account's individual
budget. These are per-process limits, not a distributed quota. The existing
signed handle directory retains its separate IP-based limiter.

Authorization is checked at request admission by online introspection, not
an atomic transaction across the authority and backup databases. Requests
already admitted before an unrelated session/credential change may complete
within the bounded 12-second request deadline if no newer credential epoch
has been observed. Writes serialize on the account epoch row; once a newer
epoch is observed in a successful transaction, older admitted writes are
rejected across all wallets. CAS prevents a new-epoch write from silently
overwriting an intervening admitted mutation. Planned OPAQUE password
rotation uses the stronger explicit preactivation fence below.

- `GET /api/v1/backup-profiles`, scope `wallet-backup:read`: returns
  `{profiles:[{ProfileID,ChainID,Genesis,Checkpoint}]}`.
- `GET /api/v1/backups`, same read scope: returns
  `{backups:[{scope,revision,credentialEpoch,deleted}]}`; ciphertext is not
  included in the list. The scope is `{AccountID,WalletID,ProfileID,ChainID,Genesis,Checkpoint}`.
- `GET /api/v1/backups/{profile}/{walletUUID}`, same read scope: returns
  `{scope,revision,credentialEpoch,envelope}`. No record is 404; a deleted
  record is 410 with the summary (not the ciphertext). An unavailable or
  malformed stored envelope fails closed, never as an empty wallet.
- `PUT /api/v1/backups/{profile}/{walletUUID}`, scope `wallet-backup:write` and
  fresh auth: requires `{expectedRevision,envelope,consent:true}`, returning
  the committed full record. Wrapper IDs/epochs/kinds must match active or
  explicitly pending authority credential claims; at least one OPAQUE wrap
  must match an active credential. The server cannot verify whether a
  client-derived wrap can actually decrypt.
- `DELETE /api/v1/backups/{profile}/{walletUUID}`, scope
  `wallet-backup:delete` and fresh auth: requires
  `{expectedRevision,confirm:true}`, returns a deleted summary, and clears
  current ciphertext. It may explicitly remove a corrupt record with valid
  scope/revision metadata; ordinary updates cannot silently replace those
  bytes. Deletion cannot erase local seeds, previously copied envelopes,
  blockchain state, or database point-in-time backups before their retention
  interval expires.

Strict bounded JSON rejects unknown or duplicate fields; nonce/ciphertext/
salt sizes are fixed for v1 and the envelope uses the existing PascalCase Go
field names with standard padded Base64 bytes. The envelope is versioned
separately from the monotonic CAS revision. Revision zero means never
created; every distinct successful write advances it exactly once, including
deletion. An immediate identical retry returns the committed result without
advancing it again. Conflict/stale epoch/pending rotation is 409, requiring
explicit client reconciliation. Deleted records retain minimal scope/revision
tombstones so stale requests cannot recreate a wallet; a new opt-in write can
re-enable the exact current tombstone with its revision. Total records are
bounded to 128 per account including tombstones. Current ciphertext only is
retained in the application table, not an automatic history of old seed
envelopes; operator-managed database retention remains separate.

### Private credential-rotation protocol

The account authority holds its account row lock and uses the private
service credential for POST `/api/internal/credential-rotation/check`, body
`{accountId,credentialId,keyEpoch,currentCredentialEpoch}`. All current
non-deleted backups must contain the proposed OPAQUE wrap. The backup
transaction locks the same account epoch row as every user mutation. If
ready, it atomically installs a fence and returns `{ready:true}`. Retries of
that exact check are idempotent. The fence rejects all old-epoch writes and
deletes, including requests authorized before the check; a successfully
committed newer live credential epoch supersedes it. `{ready:false}` is a
failed readiness check and must not activate a credential.

If credential activation is abandoned or definitively uncommitted, the
authority can call POST `/api/internal/credential-rotation/cancel` with the
same exact body **while holding its account lock and verifying the old epoch
is still current**. It clears the exact matching fence or an already absent
one and records a durable terminal cancellation marker, returning
`{cancelled:true}`. A delayed or duplicate readiness check for that exact
cancelled account/credential/key/account-epoch tuple always returns
`{ready:false}`; it cannot recreate the fence. Retried cancellation is a
no-op even if a different new pending fence has since been installed. A new
legitimate pending rotation must use a fresh credential UUID. Cancellation
markers are discarded only after observing a strictly newer account epoch,
which permanently rejects delayed old-epoch requests. A newer observed epoch
or an unrelated, nonterminal mismatched fence is rejected. Never cancel on an
ambiguous activation result: first reconcile authoritative account state. Old credentials and reads remain
available during a fence; expired/abandoned rotations require authority-side
cancellation/retry. This is a distributed fenced transition, not an atomic
transaction spanning both services.

Testing uses disposable local PostgreSQL clusters and synthetic ciphertext.
No test uses a live database or actual wallet seed. A production release
requires independent review of the exact integrated account and wallet
protocol, real cross-device recovery and credential rotation, and the
reviewed staging-to-production deployment chain.
