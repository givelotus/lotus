# Local shared-account wallet backup acceptance fixture

This tests the real assembled Citizens Go authority, Vase Go backup API, Vase
Web UI, and Citizens browser application with **separate disposable PostgreSQL
databases**. It is not a production proof. Run the same candidate through the
TeamCity staging and exact-artifact promotion gates; production smoke must use
a dedicated test account and approved isolated wallet fixture.

The browser runner does not inject session cookies, mock auth or backup API
responses, manufacture stored wallet keys, use real user wallets, or broadcast
transactions. It rejects non-loopback origins and synthetic fixture signup uses
only randomized `@example.test` email addresses with a temporary local outbox.
Chromium uses two distinct browser contexts/storage and two separate virtual
WebAuthn authenticators. Virtual PRF support validates browser protocol and SDK
integration, **not** physical authenticator interoperability. The two fixture
HTTPS origins are distinct ports on localhost: this qualifies exact configured
local origins, not production cookie/domain isolation. Independently qualify
the production edge, RP/origin allowlist, independent actual origins, physical
passkeys, and production account migration paths before launch.

## Run against assembled source

Requirements:

- Go version required by the checked-in modules, Node per both package
  manifests, PostgreSQL `initdb`, `pg_ctl`, `createuser`, `createdb`,
  `psql` (not root), OpenSSL with SAN support, Playwright Chromium.
- Exact pinned Nakamoto repository/archives available locally, not a fabricated
  preparation marker. Set either `VASE_NAKAMOTO_ARCHIVE` to the qualified
  retained source archive or `VASE_NAKAMOTO_REPO` to the exact commit's repository
  if not at the sibling `../frank` location. Never set both.
- The launcher constructs an explicit empty synthetic loopback RPC/Chronik
  read fixture from committed profile constants, solely to isolate wallet
  account/backup UI. No actual node or live chain credential is required; the
  fixture can never broadcast or fund a wallet. This is not proof of production
  chain identity. Unset inherited node relay/cookie/port environment variables.
- Install dependencies in the isolated assembled checkout:
  `npm ci --prefix web/lotus-net` and
  `npm ci --prefix wallets/vase-web`, and install Chromium with the repository's
  Playwright version. Ensure PostgreSQL binaries are on PATH or specify
  `VASE_TEST_POSTGRES_BIN`.

Then from the assembled root:

```sh
node wallets/vase-web/scripts/shared-account-e2e-local.mjs
```

The launcher fails closed if an inherited database DSN is present. It builds
the actual source, generates disposable TLS and OPAQUE setup key material,
uses separate database owners on an exclusively private Unix socket PG
cluster, starts the two backends, isolated empty chain-read fixture and local application previews, and runs the
browser test. It deletes its temporary workspace after orderly shutdown. No
private process output (such as passwords, cookies, bearer tokens, setup keys,
mail links or recovery codes) is emitted. Staging promotion is not attempted.

You can also run the browser test against equivalent already-running disposable
loopback services. **Do not use public origins, existing databases, real accounts
or a live outbox.**

```sh
LOTUS_E2E_CITIZENS_ORIGIN=https://localhost:18443 \
LOTUS_E2E_WALLET_ORIGIN=https://localhost:18444 \
LOTUS_E2E_BACKUP_ORIGIN=https://localhost:18445 \
LOTUS_E2E_OUTBOX=/path/to/private-fixture-outbox \
node wallets/vase-web/tests/shared-account-e2e.mjs
```

Guard utility tests run without services and without a browser:

```sh
node --test wallets/vase-web/tests/shared-account-e2e-support.test.mjs
```

## Qualification matrix

| Requirement | Integrated local gate | Additional evidence needed before release |
|---|---|---|
| Existing identities, enrollment, OPAQUE migration | Actual signup/verification, consent-based legacy migration; old password endpoint cannot sign migrated account in; new mail-link OPAQUE enrollment | Existing-data migration isolated DB snapshot, rate/unknown-account behavior, account authority/service tests, production account smoke |
| Shared account authorization | Vase obtains same immutable subject; no backup before opt-in; separate synthetic account lists only its own records; anonymous retrieval rejected | Independent security review of live issuer/audiences/scope/epoch assertions and revocation; production access and role separation |
| Passkeys | Multiple per-device virtual WebAuthn credentials, PRF-based independent unlock, offline local unlock, non-PRF auth-only credential and removal in Citizens | Actual hardware on intended web/native platforms; separate origins, RP pin and associated domains; regression for lost devices and stale local copies |
| Backup and restoration | Explicit opt-in; actual encrypted service writes; restored second browser context has same receive address; recorded envelope contains independent OPAQUE and PRF wraps | Browser SDK cryptographic key interoperability/audit, storage lifecycle QA across migrations, independent backend tests |
| Password/email changes | Explicit stale-revision refresh, wallet-aware rotation verified on new context; email change verified outbox link preserving subject | Account and wallet rotation failure/interruption tests; native UX review |
| Recovery | Independent existing Codex32 recovery UI; reset warning; new account password alone cannot unlock existing ciphertext; explicit code-assisted recovery/rewrap and opt-in backup | Sufficient Codex32 shares/recovery code coverage for supported wallet formats, inaccessible device/credential recovery review |
| Conflict and deletion | Real successful CAS update, stale-revision conflict preserves record, session revocation invalidates assertion, explicit confirmed tombstone deletion preserves local wallet | Retention/deletion and access audit, concurrent database and credential changes, service outage/rollback/invalid-envelope endpoint tests |
| Secret and fund boundaries | Observed wallet traffic does not transmit synthetic password or recovery code; no broadcast request; exact local origins | Independent packet/implementation review and runtime secret handling checks; isolated dedicated production smoke using no transactions |
| Deployment | Not certified by this fixture | Terraform reviewed/landed before apply; separate stage/prod DB roles, private routes and certificates; TeamCity real stage→smoke→same-digest prod; verify promoted artifact identity and deployed end-to-end restore |

Any unexecuted check remains unproved. A passing guard test or local candidate
fixture does not count as a successful staging or production restore.


## Deployed smoke gate

A separate script qualifies actual deployed wallet account and backup services
through their production client and current qualified relay, not the synthetic
node fixture. It accepts only the exact production wallet origin or an
explicit private localhost HTTPS stage port. Use a separately provisioned,
verified, OPAQUE-enrolled and disposable test account whose email localpart
starts with `lotus-wallet-smoke`, `vase-smoke`, or `citizens-vase-smoke`. No
existing active backup is allowed. The test creates its own random wallet,
restores it across two contexts, enrolls two independently simulated PRF
credentials, verifies independent unlocks and Codex32 local recovery, deletes
only its explicitly confirmed test backup, and removes the two fixture
credentials identified by unique labels. On failure, do not auto-delete an
uncertain record: inspect the dedicated fixture account.

Inject secrets from a protected TeamCity parameter or owner-approved local
environment; never pass credentials on a command line or print them:

```sh
export LOTUS_ACCOUNT_SMOKE_ORIGIN=https://localhost:18443
export LOTUS_ACCOUNT_SMOKE_CONFIRM=isolated-test-wallet
export LOTUS_ACCOUNT_SMOKE_NO_BROADCAST=1
# Stage only: exact CA file for private forwarded TLS
export LOTUS_ACCOUNT_SMOKE_CA_FILE=/absolute/path/to/stage-ca.pem
# Supply LOTUS_ACCOUNT_SMOKE_EMAIL and LOTUS_ACCOUNT_SMOKE_PASSWORD securely.
node wallets/vase-web/tests/shared-account-deployed-smoke.mjs
```

For production, use `https://wallet.lotus.net` (normal system TLS verification;
no stage CA override) and specify
`LOTUS_ACCOUNT_SMOKE_CITIZENS_ORIGIN=https://lotus.net` to verify the same
immutable account identity through the real Citizens sign-in page. Stage
Citizens UI, if served via a separate localhost HTTPS candidate, may be
qualified with its independently trusted exact origin. The fixture aborts all
broadcast-related requests before they reach the deployed service. Any
negative/missing proof remains unqualified; virtual passkeys do not prove
physical hardware support.
