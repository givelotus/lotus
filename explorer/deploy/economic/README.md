# Economic history deployment and rollback

The main Explorer OCI image contains both Node and `/app/stats-service`
from the same source revision. TeamCity publishes one immutable linux/amd64
digest (the existing Explorer registry and release chain). No independently
rebuilt stats image or floating tag is used. The public service remains current
Lotus testnet, and its price reference is not eligible for commerce.

## Preflight gates

Before a source merge that auto-promotes:

1. Verify the settings-only compatibility import and the scoped automatic
   `+:explorer/**` trigger in TeamCity. The legacy build ID may be an alias;
   read the returned actual ID and steps, not merely HTTP status. Independently
   review the exact source and CI candidates.
2. Inventory the live existing `lotus-staging` namespace, candidate deployment
   `lotus-explorer-candidate` and production deployment `lotus-explorer` using
   the mandated GCP account/project/context. Confirm actual Chronik origin,
   profile, checkpoint and existing service/DB resources, storage, egress,
   BinAuthz and RBAC. Do not expose another public service.
3. Use an existing authorized PostgreSQL service if suitable, or an explicitly
   owner-approved dedicated instance. A Lotus-owned private managed SQL
   instance may connect to the shared cluster through private service connect;
   the database is not hosted by the shared-platform project. Do not provision
   additional paid resources or external accounts without owner authorization.
   Prepare isolated staging and production databases with independent
   credentials, backups, storage and capacity for two full chain slots during
   rebuild. Neither environment points to the other's database.
4. Capture the current Deployment templates and exact old image digests
   in a private operational record. Do not export Secret values. Confirm
   rollback authorization and reviewed templates. Verify the staging and
   production rootfs/security/resource limits and existing OIDC deployment
   scope can patch only the intended Deployment.

## Database role bootstrap

The operator/admin creates distinct DBs named `lotus_stats_stage` and `lotus_stats_prod` and non-superuser logins before the
automatic rollout. For suffix `stage` or `prod`, the four names are:

- `lotus_stats_<suffix>_owner`: database/schema migration owner, no superuser,
  no create role, no replication.
- `lotus_stats_<suffix>_chain`: writes chain state/blocks/hourly/daily/lifetime
  aggregates, cannot change source observations.
- `lotus_stats_<suffix>_sources`: publishes append-only external observations
  and poll-health/revision events; cannot change canonical chain facts.
- `lotus_stats_<suffix>_reader`: SELECT-only qualified aggregation/source read,
  no write/DDL privilege.

Use approved secret generation/injection; do not include real passwords or DSNs
in Git, logs, deployment annotations or browser bundles. Revoke CONNECT on the
dedicated DB from PUBLIC and grant only its roles CONNECT. The owner runs
`STATS_MANAGED_ROLE_SUFFIX=stage|prod /app/stats-service init`; the migration
transaction creates/migrates schema, validates bound identity and baseline,
then grants explicit table/column privileges. It does not create logins,
grant superuser, change role passwords or grant access to PUBLIC. The role
isolation and rollback-on-missing-role regression is covered by the race-enabled
PostgreSQL gate.

## Required namespace objects (per environment)

| Deployment name | ConfigMap | Secret names (key `dsn`) |
|---|---|---|
| lotus-explorer-candidate | lotus-explorer-candidate-economic-config | lotus-explorer-candidate-db-owner, -db-chain, -db-sources, -db-reader |
| lotus-explorer | lotus-explorer-economic-config | lotus-explorer-db-owner, -db-chain, -db-sources, -db-reader |

For a private managed SQL deployment, each environment additionally requires
a non-secret ConfigMap `<deployment>-db-ca` with key `ca.pem` containing the
provider's authenticated CA bundle. The release mounts it read-only at
`/etc/lotus-db/ca.pem` in the four stats processes only. Use the private DNS
name from the instance's actual certificate, including a terminal dot if
required by its SAN; do not use an IP-only or unverified TLS connection.
Each DSN must specify
`sslmode=verify-full&sslrootcert=/etc/lotus-db/ca.pem`. Independently test
actual login, TLS, role flags and cross-environment connection denial before
rollout. The public Node process receives neither credentials nor the CA mount.

The ConfigMap is non-secret and must supply:

```text
STATS_PROFILE=<active approved current Lotus testnet profile from bundled registry>
STATS_SIGNING_CHAIN=<profile.signing_chain_id_hex>
STATS_GENESIS=<profile.genesis_chronik_hex>
STATS_INDEX_PROFILE=<profile.chronik_index_profile_id>
STATS_BLOCK_ONE=<independently recorded native Chronik block-one checkpoint>
STATS_CHRONIK_ORIGIN=<same trusted native origin as Explorer>
STATS_HTTP_ADDR=127.0.0.1:8091
```

For mainnet, which is pinned to its genesis block, omit `STATS_BLOCK_ONE` and
`STATS_INDEX_PROFILE`; see the [statistics service](../../stats/README.md).
Mainnet statistics need their own database: `init` rebinds a database to the
chain it is configured for and discards the rows of the chain it held.

Set network identity from the actual registry and verified live deployment, not
a guessed or outdated historical checkpoint. Use the exact existing cluster
origin and TLS policy; keep the stats service loopback-only. The TeamCity
strategic-merge patch adds the same candidate digest to all four normal
containers and schema owner init container, injects only the assigned DSN into
each sidecar, and chooses the environment's managed role suffix explicitly for every stats process. The service validates both the configured and actual database/login identity against that suffix before any read or write.
The public Node container receives loopback URL only, no DB credential.

All containers run non-root with RuntimeDefault seccomp, dropped capabilities,
read-only root filesystem, no service-account token, and 250m requested CPU
minimum. EIA source poller needs bounded HTTPS egress to the fixed EIA origins;
chain ingest needs the qualified Chronik origin and DB; reader and migration
need only DB. If private egress policy is deployed, assess the existing
namespace policy and authorize narrowly scoped changes rather than opening
public inbound access.

## Delivery and acceptance

- TeamCity builds once, runs Node unit/integration and Go race-enabled
  socket-only PostgreSQL tests in pinned toolchain/test containers. Immutable
  image contains the same baseline and stats binary. A release marker binds
  the enhanced smoke acceptance to the exact artifact.
- Initial schema migration happens before app startup. If the chain outgrows the 12-minute startup budget, pre-backfill the isolated candidate DB with the same reviewed immutable digest and keep the ordinary production deployment unchanged until the source reaches the live anchor. Chain reconciliation
  progresses in bounded batches from genesis, checking pin/ancestry and
  publishing only qualified revisions. Startup probe `/economic-readyz`
  prevents the candidate serving until the durable anchor, both source
  series and a successful current EIA poll are available; normal readiness remains the native chain check
  to avoid short-reconciliation-lag flapping. Staging smoke must wait for
  actual positive qualified current reference, persistent live EIA health,
  native totals, real price/stats histories, source observations, method
  endpoint and browser chart read-only workflow. Stale/error/503 is not a pass.
- Staging proof records source revision, scope, exact image digest and
  enhanced economic gate. Production cannot reuse a legacy receipt.
  Promotion uses that exact digest for every component including migration
  init container; production repeats the positive read-only smoke and
  verifies chart display across responsive viewports. Confirm API source
  poll events, reconciliation backfill and actual deployed digest after.
- Local deterministic browser acceptance additionally covers throttled 3G,
  touch/keyboard, all four viewports and WebKit/Chromium. Do not use real
  funds, mainnet balances or supplier credits in any test.

## Rollback

Stop promotion if staging fails; leave previous production untouched. Inspect
failed candidate logs, source freshness, migration state/role permissions,
canonical anchor and history readiness without dumping credentials. Keep
the durable DB and source observations for diagnosis and possible replay.
Do not clear either chain slot manually or revert schema by deleting tables.

If a production rollout is authorized but fails, restore the previously
captured reviewed Deployment template and exact prior staging-proven digest,
including removing the new startup probe/sidecars/loopback setting when the old
runtime predates the economic service. An old image cannot run the new sidecar
binary. Rollback is an explicitly approved operational action, not a floating
tag or automatically re-running an old source build. New DB schema is additive;
the prior Explorer can operate without it, and history must remain available
for a subsequent corrected release. Re-verify public current routes and native
identity after rollback. Never undo verified source observations or modify
production nodes/data without separate authorization.
