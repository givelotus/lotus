# Economic reference delivery evidence checkpoint

This checkpoint records completed local and settings integration work, not an
assertion of production delivery. The master plan and converged IMPCD/IMPRD
records are in [Explorer economic reference delivery](explorer-economic-reference.md).

## Reviewed prerequisites and actual settings readback

- Central TeamCity compatibility [PR #43](https://github.com/chancellordev/chancellor.dev/pull/43)
  reviewed exact `cdc52723889ee8531607eec3d0dde6718d227238`, squash merged
  `233267004567829b43c425cce8f1535c870c0c95`. 16/16 shell tests, both flat-layout
  and ambiguity fail-before/pass-after, diff/syntax checks. Actual authenticated
  versioned-settings status HTTP 200 applied descendant `f9f175e044fb82b1ad2092d6a9222b09b7a8946e`
  at 2026-12-05 19:31:35 UTC. Live build steps read back both path checks and
  address-codec named context; active `LotusExplorerMainAutoPromoteVcs` watches
  `+:explorer/**`. The historical build ID `Lotus_DeployProdWeb` resolves to
  actual `Lotus_AppsPromoteProd`, not a second direct-prod configuration.
- Isolated relocation [Lotus PR #143](https://github.com/givelotus/lotus/pull/143)
  base `26603c8ebc1a54ac4d5c054e1d05233de3030993`, independently reviewed exact
  `dfa34e57faa6cc1fab8d9869600e925af49a1763`, PASS. 124/124 Node tests, Go and
  race PostgreSQL suite, public-testnet build, website i18n parity across 14
  locales, local linux/amd64 image, extracted-only archive runtime and all 16
  static HTTP 200 routes. The base archive fails boot because it omits
  oracle-source.mjs. The canonical dirty original checkout and its original
  three local relocation commits remain preserved. PR is open, not merged.
- Enhanced TeamCity [PR #46](https://github.com/chancellordev/chancellor.dev/pull/46)
  exact reviewed head `84ab45df2a430246c05df22d706f1d47ed8ccfc9` (two independent
  reviewers) squash merged `6eafd426d6c22c0d45299b027cc85ad58d9ee10c`. 23/23 shell
  regressions, syntax/diff pass, actual pinned linux/amd64 Node **144/144** and
  compiled Go race + PostgreSQL + Node captured-native HTTP contract gate
  passed at Lotus `587498b994b50fd72ad999913c408f9094d07376`. No cloud database
  was used by this disposable gate. Live authenticated TeamCity status HTTP
  200 applied that exact settings merge at 2026-12-05 20:05:31 UTC. Read back
  active flat path trigger, economic marker in build, and economic marker +
  actual browser gate in both stage and prod steps. Latest prod build still
  1792 (prior historical release), not this candidate. Settings-only integration
  performs no Lotus production deployment.

## Independent findings and repairs

Review used exact frozen candidates, risk-derived perspectives, separate
verification of reproduced defects, and repeated test gates. Models were
independent contexts of the inherited GPT-6.2 model. No human reviewer or actual
merchant pilot is represented by these checks.

- CI C1–C7: full race fixture cannot invoke a missing compiler in PostgreSQL
  container; compile both test and crash-helper service in pinned Go image,
  copy pinned Node and its tested libatomic runtime, run isolated offline gate.
  Refuse legacy downgrade of a new sidecar deployment; use reviewed prior full
  template for rollback. Bind economic stage smoke to actual candidate even in
  all-app scope, fail closed if enhanced receipt absent, enforce environment
  DB/name/role identity per connection, positive plotted hashrate/price, bounded
  logged retry, actual source poll and history startup gate. Pinned Node ABI
  actually verified in PostgreSQL image; the whole compiled cross-image gate
  passed. Browser-current assertion also checks exact positive price, not merely
  text lacking “Unknown”.
- Node/API N1–N9: numeric JSON source health incompatible with Client string
  schema; string counters and actual Go→HTTP→Client test. Align age with Go
  (100 days period end, 14 days verification, poll health); independent measured
  freshness. Add historical applied source IDs/effective dates/status/carry
  forward and current health separately. Method includes source IDs, primary
  links and explicit chain/testnet qualification. Bound paired dates and reject
  unsupported years up front. Preserve tiny difficulty via 10^18 integer scale,
  exact current rational work and uint256 validation. Align hardware 200 / URL
  2048 bounds and verify complete measured-trial evidence. Independently reject
  malformed EIA conversion/month/vintage, bucket misalignment/impossible counts/
  timestamps, revision zero and identity mismatches; tests exercise those cases.
- Final cross-layer L1–L7: source freshness stays current even when matching
  payout unknown, while reference eligibility remains false; self-hosted
  recent-window fallback reports observed extent with incomplete coverage, so
  “All available” can show real partial data; no silent date-range substitution.
  Verify measured energy/trial ratio, duration and power boundary; consistent
  half-up hashrate estimate; explicit nullable foundation, treasury, miner,
  circulating and signed net issuance when unknown; carry actual source vintage
  in current quote and reject ignored stats query parameters. Exact grouped
  work and reward atom contribution inputs make the calculation reproducible
  without rounded averages, including a two-block genesis exclusion regression.
- Source vintage: independent disposable PostgreSQL fail-before reproduced a
  newer same-value publication followed by acceptance of an older publication.
  Repair fences older releases against every previously verified electricity
  poll in the same transaction as the immutable observation guard; regression
  verifies rejection, durable stale health/backoff, unchanged IDs/revision and
  valid correction recovery.

## Source and runtime evidence

- EIA official Table 5.3 workbook and publication page verified September 2026
  industrial retail 9.52 cents/kWh = 0.0952 USD/kWh, release 2026-11-24. Pinned
  actual workbook/metadata and normalized 33 monthly observations in
  `explorer/stats/source-evidence` / `source-baseline.json`; checksums and
  provider rules documented in `explorer/stats/sources.md`. Actual read-only
  Go HTTPS EIA provider smoke passed independently twice. No API key or
  invented publication time. Poll events, revisions and readiness behavior
  verified in disposable DB.
- Hardware: original 100 W / 2.2 GH/s scenario recorded as exact 500/11 J per
  billion complete Lotus nonce trials, not a measured fleet benchmark; actual
  measured dataset is empty pending credible whole-device evidence. Curated
  validated import requires exact trial count, measured energy, duration,
  device, software revision, power boundary and provenance. Strict commercial
  qualification false. No Bitcoin comparison exposed because evaluated public
  relay source was stale and not qualified; no BTC data enters Lotus price.
- Captured actual testnet block-one fixture yields exact expected work 131072,
  gross native payout 5000000000 atoms, explicit native burn 0; model result
  `0.0000000000000315102383838383838383838 USD/XPI` under verified baseline.
  This is a testnet model estimate, not a market price or a commercial pilot.
  Actual pinned native regtest archive plus real Go/PG/Node/Client gates prove
  fork/rollback/restart, exact tiny difficulty, source history, snapshot/revision
  stale cursor rejection, baseline-only readiness failure and verified
  synthetic-provider readiness success. No mainnet funds or supplier credits.
- UI deterministic Chromium and WebKit at 1440×900, 768×900, 390×844, 320×568
  and Chromium 390 throttled 3G; keyboard/touch, 200% font at 320, gap/table
  exact decimals and active nav verified. Fixture visual screenshots reviewed;
  zero browser/page errors, unexpected HTTP responses or horizontal overflow.
  Latest checked fixture 3G whole multi-route scenario ~19s. These are local
  fixture checks, not live production UI acceptance.
- Top-Up existing unmodified Rust oracle contract smoke 3/3 PASS
  (`cargo test --locked oracle::tests`), including 503 without fallback and
  tiny unsupported precision rejection. Current legacy consumer is not strict
  network/freshness safe; testnet remains noncommercial. No consumer policy
  change or deployment performed.

## Final local review and regression checkpoint

The integrated code at `4f18a8d5222c6fccf9252b1cec5ae1884885b7ae` passed
independent source/persistence verification (original fail-before vintage
reproduction and both race PG source regressions), full 148/148 Node suite,
public-testnet build, Go vet and full native/PG/Node cross-service gates
including the compiler-free prebuilt fixture runtime. Final Node/API/UI
review at `65623bfeb8e7d53a40ce39fad0d0b0de52db5832` passed after
two additional exact fixes: bounded adaptive chart pagination (valid 366-day
data can require more than four pages when source provenance is long; now
up to 16 pages, 366 rows, no repeated or empty nonterminal cursors), and
validation of derived date bounds near 1970. Final 149/149 Node tests passed.
No remaining confirmed product defects were reported by the independent
reviewers at those reviewed code tips. Any future source rebase or product
edit requires the exact-head review and applicable gates again.

## Deployment gates still open

As of 2026-12-05, actual public Explorer price/stats/recent history endpoints
respond, but public price still carries `pow-avu-v1` and old unverified
0.0840 electricity assumption. No new economic production endpoints or
dashboard are claimed live.

Production merge authorization is pending: relocation also touches developer
link/docs and therefore matches the existing gated lotus.net website
staging→production pipeline. The feature docs likewise match that trigger.
No merge that auto-promotes either service until owner authorizes both scopes.

GCP read-only deployment/DB inventory fails with account
`shammah@chancellor.dev` noninteractive reauthentication required; the ADC/
access-token fallback also cannot obtain a token. Renew that account before
live inventory, compare actual network policies, resource quotas (sidecars
request 1 CPU per Explorer pod), existing PostgreSQL and isolated role
CONNECT grants, Secret Manager configuration, rollback template, and EIA/
Chronik egress. New paid database resource requires owner approval if existing
service unsuitable. Operational template is
`explorer/deploy/economic/README.md`. The enhanced TeamCity release does not
provision a secret or database by guessing. After approved relocation merge,
rebase the economic feature on remote main with original unrelated work
preserved and independently review exact landing candidate; automatic
build→staging positive read-only browser and source smoke→same digest prod
must be verified. Merely passing local tests or settings import is not the
exit criterion.
