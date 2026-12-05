# Explorer economic reference delivery

Author intent: make Explorer the shared open and auditable neutral energy-spend reference for current Lotus and the network analytics service. No market-price claim, merchant policy, legacy-chain pricing or real-money testnet use. Acceptance is the full phase and exit criteria in the supplied initiative, including live reviewed immutable delivery, not merely local tests.

## Initial evidence (2026-12-05)

Remote Lotus main `2368a42fbd`, isolated relocation candidate `ac73775ced`; canonical dirty checkout left intact. Remote CI main `fcadccf`; local relocation prerequisite `80c8d6a` requires integration review. Live `/v1/explorer/price` returned 200 on testnet at height 1056 with a 144-block window and gross coinbase payout basis, USD/XPI `0.00000000000002780315144328809483`; EIA September 2026 label and BLAKE3 assumed hardware profile are not proof of measurements. Existing Go/Postgres daily service supports transactional shallow fork replacement and staged two-slot deep rebuild, but persists only counts, timestamp and ancestry currently. No evidence of live history service provisioning yet.

## IMPCD v3 initial ledger and settings

All claims initially open. Author's prompt fixes intent and acceptance. Independent revisers receive the same initial ledger, independently critique and revise; compare changed-claim union, tolerance 25%, halve next scope on rejection, widen on acceptance, maximum eight iterations. Preserve disputed and severe unresolved findings. Evidence outranks preferences. Perspectives: anchor, adversary, minimalist, protocol/economics, persistence, API/consumer, accessibility and delivery. Fixed point is not proof of correctness; test gates remain mandatory.

1. Neutral reference estimates work energy/XPI with dated BLAKE3 efficiency and USD/kWh; no market/merchant policy.
2. Only qualified current Lotus chain, pinned canonical sources; no Legacy.
3. Incomplete accounting returns null, genesis coverage required for cumulative.
4. Persistent qualified per-block history with transactional reorg reconciliation, bounded queries.
5. Durable versioned source observations with publication/retrieval/effective dates, provenance, freshness, validation, revision; bootstrap verified baseline; never guess.
6. Current and historical APIs preserve existing envelope/paths and decimal strings, bind cursors to canonical snapshot.
7. UI headline cards drill into accessible charts with gaps and uncertainty, low-bandwidth mobile, preserve nav.
8. Deployment via reviewed exact heads and TeamCity staging/live smoke/exact digest prod; no unapproved production merge.

## Delivery gates and ownership

- First integrate backward-compatible CI path and verify settings import before publishing relocation; independent exact-head review and explicit production authorization required for auto-promoting merges.
- Reuse Go persistent reconciliation; extend qualified per-block measurements and datasets without asserting unknown allocation, then API/UI, consumer docs and integration gates.
- Test exact decimal and date selection, canonical pin and reorg, missing data, bounded cursors, ingestion failure and source revisions; synthetic and pinned native fixtures, database restart and concurrency, Chromium/WebKit responsive and accessibility checks.
- Provision least-privilege separate history read and writer identities in staging and production only with required authorization; verify migration/backfill and source health before promotion.
- Verify TeamCity automatically builds only Explorer, stages the immutable digest, succeeds on positive qualified API and chart checks; prod promotion of that exact digest and read-only public proof. Do not accept a 503 as a smoke success.

## Primary source research

- [EIA EPM Table 5.6.A](https://www.eia.gov/electricity/monthly/epm_table_grapher.php?quot=&t=table_5_06_a) and [summary table](https://www.eia.gov/electricity/monthly/epm_table_grapher.php?t=epmt_es1a): September 2026 U.S. industrial retail price **9.52 cents/kWh = 0.0952 USD/kWh**, published November 24, 2026; next scheduled release December 23. The previous 0.0840 claim for September is contradicted. EIA monthly data are preliminary and revised; 50 states and DC, not a miner's contract. [EIA reuse policy](https://www.eia.gov/about/copyrights_reuse.php) permits redistribution with attribution and publication date (except separately protected third-party materials).
- [EIA API v2](https://www.eia.gov/opendata/documentation.php): retail-sales monthly price, sector IND, state US, requires an API key. Alternative machine-readable public-domain [MER Table 9.8 CSV](https://www.eia.gov/totalenergy/data/browser/csv.php?tbl=T09.08) (series ESICUUS, monthly YYYYMM excluding annual month 13, cents/kWh including taxes). Actual retrieval by independent reviser ended August 2026, 9.64 cents; lag differs from EPM. Use explicit series metadata, do not silently mix or infer publication dates. Prefer EPM verified dated baseline and same EPM API source if key already available, otherwise choose and disclose MER source with its lag.
- [EIA wholesale data](https://www.eia.gov/electricity/wholesale/index.php) covers selected spot hubs and products; ICE third-party rights require separate verification. Wholesale is not interchangeable with industrial retail, so omit this source from the neutral reference. Regional retail alternatives can be distinct series, not substitution.
- [BITMAIN AL1 specifications](https://support.bitmain.com/hc/en-us/articles/35412695385881-ALPH-Miner-AL1-Specifications), updated July 25, 2024: BLAKE3 ALPH 15.6 TH/s at 3510 W or 16.6 TH/s at 3730 W, 225 J/TH = 0.225 J/GH nominal wall power at 25°C. Vendor specification, not independently measured Lotus hashing. Lotus uses domain-tagged 134-byte header work; Alephium ASIC compatibility and equivalent compression workload are unproven. Do not substitute this directly as measured Lotus efficiency. A curated benchmark must record Lotus work implementation/revision, hardware, operating conditions, hash attempt count and measured wall energy with uncertainty; historical model assumptions can be explicitly labeled as such, not observations. [BLAKE3 specification](https://github.com/BLAKE3-team/BLAKE3-specs/blob/master/blake3.tex) bulk byte throughput varies by input size/SIMD; not a mining power benchmark.

## IMPCD iteration 1 (accepted)

Independent agent revisers A and B used inherited GPT-6.2 model (same model, independent contexts). Findings, severity/evidence class: 

| Claim | A | B |
|---|---|---|
| 1 | 9 counterexample: existing gross payout isn't miner reward; IEEE754 arithmetic and four-decimal displayed efficiency do not reproduce output | 9 counterexample: model wattage unmeasured; denominator and date policy implicit |
| 2 | 8 argument: preserve native pinned status/ancestry and checkpoint checks | 8 argument: generic LOTUS label and positive-price Top-Up parser insufficient to establish network eligibility |
| 3 | 9 counterexample: default missing reward/burn zero; cumulative starts at partial window; draft consensus cannot prove deployed monetary rules | 9 counterexample: source coverage != calculation coverage, unknown cumulative not zero |
| 4 | 9 argument: current durable source counts only; extend qualified facts | 9 counterexample: CREATE IF NOT EXISTS doesn't migrate old rows, replay needed |
| 5 | 9 counterexample: future schedule fallback; no credible auto hardware source | 10 counterexample: EIA September label contradicted by primary data; validate exact monthly series and preserve revisions/health |
| 6 | 9 counterexample: cursor ignores independent assumption revisions | 9 counterexample: no date range, Top-Up 8 fractional digits rejects tiny values; strict compatibility and new qualification fields |
| 7 | 8 argument: significant digits/accessible table and explicit gaps required | 8 counterexample: existing network cards and sequential raw lists do not meet analytics/mobile goals |
| 8 | 9 argument: CI path transition/import must precede merge and actual positive smoke | 9 counterexample: no history provisioning in existing deployment, 100m CPU below floor; separate roles and rollback |

Revisions A and B independently changed all eight claims in substantively equivalent directions. Both explicitly required qualification, dated exact assumptions, no unknown-as-zero, bounded transactionality, revision-aware cursors, explicit uncertainty, CI and staging evidence. A explicitly demanded no silently truncated bucket (existing history applies a 720-block cap within a bucket but reports whole bucket heights). B explicitly proposed additive schema migration/backfill and per-block assumption selection. These are compatible refinements rather than conflicting alternatives. Disagreement 0/8 on substance; all 8 changes accepted. No claims locked yet. Provider selection remains evidence-driven, not a vote. Date policy selected as per-block applicable observation, disclosed as methodology revision; history aggregation sums energy and matching denominator rather than averaging ratios. Pending real external tests and measured Lotus hardware input.

### Round 1 consensus ledger (all open)

1. Exact work-energy sum over applicable dated assumptions divided by qualified matching reward, explicit gross coinbase proxy vs verified miner share, model vs measured; no market/merchant.
2. Independently pinned current profile/signing chain/genesis/index/checkpoint, complete canonical status/ancestry, testnet noncommercial, no Legacy.
3. Null reason and metric coverage, no implicit zero, cumulative genesis or verified opening, distinguish categories only where proven.
4. Extend existing durable Go per-block source with bounded atomic fork/replay, schema-versioned migration/backfill, revision/read consistency and UTC bucket coverage; no truncated bucket presented as complete.
5. Append-only idempotent transactional source revisions, exact units/dates/provenance/checksum/health, validated bounded poll cadence/backoff, no future fallback, stale/as-known/revised rules, curated hardware/verified baseline; separate optional BTC.
6. Compatible paths/envelopes/decimal strings, range/interval/pagination bound chain+dataset+methodology+query, explicit failure/coverage; strict consumer qualification examples/tests.
7. Accessible headline cards/charts/table, mobile bounded requests, shareable ranges, uncertainty, existing navigation.
8. Exact-head independent review, CI transition/import first, least privilege staged history/backfill/source health and staging smoke then exact digest prod only authorized.

## IMPCD iteration 2 (accepted) and iteration 3 (fixed point)

A: C1 severity 8 counterexample, Lotus complete PoW nonce trial evaluates tagged WorkHash then BlockID, not a generic BLAKE3 hash; benchmark complete trials and power boundary. C4/C6 severity 8 argument, independent data/chain revisions must be read consistently and current anchor rechecked. C5 severity 7 argument, monthly price only published after period; effective date alone does not establish as-known vintage. C6 severity 9 counterexample, Top-Up read_price checks positive string and max 8 decimals, not qualification; cannot round tiny reference up to please old parser.

B: C1/C5 severity 8 argument, measured hashrate plus assumed power is not measured J/GH; explicit model-only scenario/strict verified-only rejection. C5 severity 8 counterexample, latest MER vintage is not history of what was known; first-observed and last-verified distinct from publication date, null if unknown. C4 severity 6 argument, raw block times may regress or be future-dated; UTC bucket coverage distinct from chain height. C6 severity 6 argument, distinguish chain/source/model status rather than ambiguous single freshness. Both revisions change claims 1,4,5,6; substantive disagreement 0/4; accepted, widened scope. Claims 2,3,7,8 have stayed unchanged for only one accepted iteration since their revision and are not locked yet.

Final ledger is round 1 plus these agreed refinements:

- C1 energy efficiency in J per billion **complete Lotus PoW nonce trials**, record harness/software/operating conditions/wall power boundary; declared reproducible scenario separate from measured observation, strict verified-only mode rejects scenario; testnet noncommercial.
- C4 use one immutable transactional persisted read of canonical facts and dataset revisions, revalidate live anchor before current claim; otherwise explicit stale historical revision or unavailable. UTC buckets by native timestamp, not implied complete by height coverage.
- C5 selection cutoff based on recorded availability/publication or first verified retrieval when unknown, no retroactive knowledge; revised mode identified, distinct first-observed/last-verified/effective dates; latest prior observation labeled as such and stale where applicable.
- C6 independent chain/assumption/model status, strict consumer rejects missing/stale/unqualified/testnet, existing Top-Up parser is not production-safe and cannot accept current tiny decimal; preserve exact precision rather than inflating.

Round 3 independent A and B both made no changes and no open concept-level severity ≥8 findings. Empty consensus accepted as termination, not an accepted lock-progress iteration. Stop rule: fixed point, all author's design criteria addressed. External evidence gates remain: independently measured hardware power & complete-trial throughput, active deployed testnet consensus source or native qualified accounting evidence, durable production history and source provisioning, strict consumer qualification, review and live release. No claims that these gates have passed merely from simulation. Models same inherited GPT-6.2, independent contexts; no different-model sample was permitted by current harness. No human experts or actual users participated in this run.

## IMPRD v1.1.0: content, hierarchy and communication acceptance

Primary message: Explorer shows what current Lotus testnet has recorded and a model of energy spent per XPI, not a market or redemption price. Audience: holders/learners on constrained mobile connections, merchants, treasury, mining analysts and independent integrators. Intended action: understand the latest reference and its limits, drill into dated series and verify evidence; don't use testnet for real-money decisions. Informational, high stakes due to possible financial misreading, not persuasion/viral marketing. Voice: precise, plain and direct, with protocol-specific units preserved. Baseline is actual `/network` card grid and raw `/stats`, `/price` technical records; the current electricity claim is contradicted and must be removed/corrected before communication optimization. Manipulation audit of proposed rendering (not the old misleading assumption): no urgency, exploitation, claim of investment value, or fictitious observations; audit passes subject to implementation matching the ledger.

Persona pool (18, derived from actual journeys): mobile learner enthusiast, mobile skeptic, wallet holder, Top-Up merchant, small shop bookkeeper, treasury distribution operator, miner, energy analyst, researcher, API integrator, non-native English learner, attention-limited mobile reader, screen-reader operator, low literacy learner, dyslexic reader, hostile market skeptic, hostile protocol auditor, machine-tell critic. Random sample with required accessibility/hostile/critic inclusion and target journey coverage; see iteration records below. These are simulated personas, not audience research; real reader testing required before commercial use. English/Western method scope, model predictions vary, stereotype risk, accessibility needs real disabled readers; not a guarantee of success or ethical communication. Source methodology IMPRD v1.1.0 (CC BY-SA 4.0).

Initial proposed rendering A: "Network overview. XPI reference price. USD/XPI; AVU/XPI. Supply, burns, issuance, hashrate and transaction history. View history and assumptions." Candidate is informational, direct; avoid encouraging purchases. Review simulation uses scores U/S/H/V (understandability/style/human voice/voice fidelity); sharing and persuasion omitted because not goals. Audience weight multiplied by accessibility, engagement, confidence; V weighted 1.4. Machine critic 1.2.

Iteration 1, random seed 1214 (five journey samples plus mandatory six). Scores U/S/H/V, confidence, weight (target 1.5, adjacent 1; accessibility 1.5; skimming 1.3, deep 1.2, critic 1.2):

|Persona|Scores|Confidence/weight|Highest impact feedback|
|---|---|---|---|
|Bookkeeper|6/7/7/7|8/12|USD is internal accounting; label rate versus quote|
|Mobile skeptic|6/7/7/7|9/17.55|Testnet badge beside price, no suggestion of real value|
|Researcher|6/7/8/8|9/16.2|Specify dated assumptions, method and snapshot|
|Merchant|5/7/7/7|9/13.5|Reject commercial eligibility visibly, merchant policies elsewhere|
|Treasury|6/7/7/8|8/12|Distinguish gross issuance from circulating amount|
|Non-native English learner|5/6/7/7|8/18|Define AVU directly, avoid oracle jargon|
|Attention-limited mobile|5/6/7/7|9/26.325|One main value then optional details; reduce card clutter|
|Screen-reader operator|4/6/7/7|9/20.25|No chart-only data or unlabelled links|
|Hostile market skeptic|4/6/7/7|9/10.8|Screenshot 'reference price' could imply redemption; explicitly deny|
|Hostile protocol auditor|5/6/7/8|9/10.8|Screenshot supply and coinbase without coverage misstates issuance|
|Machine-tell critic|7/6/7/7|7/8.4|One redundant generic heading, no distinctive product explanation|

Audit A fails (three access scores below 7 and chart interaction missing); B neutral but generic; C deficient testnet context, must not persuade; D N/A; E fails to distinguish assumption, current coverage and metrics. Weighted support >70% for clear testnet/unknown wording and accessible drilldown; accuracy/accessibility mandatory regardless. Minority severe: merchant testnet eligibility, researcher reproducibility, screen-reader table. Revision B: "Network overview — Current Lotus testnet. XPI energy-spend reference (not a market price). 1 AVU = 1 kWh. Model estimate only; not for real-money transactions. Last verified … / Source date … . View price history and calculation. Network activity: estimated hashrate, difficulty, recent block interval, confirmed transactions, indexed height. Supply and issuance: Unknown where source cannot establish totals. Show coverage and definitions. View chart / Table." Price precision: three significant digits, scientific notation for tiny values with exact decimal in details and API. Price first, activity next, unknown supply/reward metrics separate and plainly labeled. Chart range selection is shareable via URL and text table is available.

Iteration 2, random seed 1205 + required six. Scores as before:

|Persona|Scores|Confidence/weight|Finding|
|---|---|---|---|
|Miner|8/8/8/8|9/16.2|Estimated hashrate label needed; exact native bits in details|
|Integrator|9/8/8/8|9/16.2|Method and application eligibility separate; decimal strings documented|
|Energy analyst|8/8/8/8|9/16.2|Show retail rate period and assumption status independently|
|Wallet holder|8/8/8/8|8/12|Readable tiny value; no fiat quote confusion|
|Mobile learner|8/8/8/8|8/15.6|Plain AVU definition; may hide exact details|
|Non-native learner|8/8/8/8|8/18|Testnet and kWh understandable|
|Attention-limited|8/8/8/8|9/26.325|Scan cards; avoid duplicated caveat between cards|
|Screen-reader operator|8/8/8/8|9/20.25|Table, keyboard range controls, labeled chart and focus order|
|Hostile market skeptic|8/8/8/8|9/10.8|Explicit no market/real-money interpretation|
|Hostile protocol auditor|8/8/8/8|9/10.8|Metric-specific coverage, no reward invention|
|Machine-tell critic|8/8/8/8|7/8.4|0 repetitive generic headings; self-score ceiling|

A passes for proposed content, still requires browser/disabled-reader tests; B natural concise voice; C claims calibrated and non-persuasive; D N/A; E source dates, assumptions and unknowns distinct. Revision C clarifies freshness independent of data observation, adds chart gaps/partial coverage explanation and avoids repetitive labels. No major preference-driven revision.

Iteration 3, seed 1206 + required six. Scores:

|Persona|Scores|Confidence/weight|Finding|
|---|---|---|---|
|Treasury|8/8/8/8|8/12|Unknown categories explicitly separated|
|Energy analyst|8/8/8/8|9/16.2|Model label and publication lag clear|
|Bookkeeper|8/8/8/8|8/12|USD internal accounting reference not exchange quote|
|Wallet holder|8/8/8/8|8/12|Range links predictable|
|Mobile learner|8/8/8/8|8/15.6|Cards readable with narrow width|
|Non-native learner|8/8/8/8|8/18|Clear kWh and testnet|
|Attention-limited|8/8/8/8|9/26.325|Short headings and progressive detail|
|Screen-reader operator|8/8/8/8|9/20.25|No keyboard-only trap, table with units|
|Hostile market skeptic|8/8/8/8|9/10.8|No unsupported claim left in proposed copy|
|Hostile protocol auditor|8/8/8/8|9/10.8|Known/unknown/coverage separately labeled|
|Machine-tell critic|8/8/8/8|7/8.4|0 detected repetitive generic headings|

A–E unchanged/pass for proposed communication (D N/A). Weighted mean trajectory computed below; no score decline beyond sampling noise; hard requirements met in rounds 2 and 3, convergence for communication design, not actual usability. Keep minority report: don't confuse testnet estimate with real-world entitlement or measurement; real source and disabled-reader testing remains mandatory.

Implementation acceptance: 320/390px one-column cards, tablet two-column, desktop responsive grid, no horizontal overflow; touch controls >=44px, keyboard focus, readable units/axis/time labels, semantic table alternative and data gaps not interpolated. Progressive chart requests bounded, loading status and retry with previous data explicitly stale, history date ranges 24h/7d/30d/90d/all available subject to explicit coverage/pagination. Preserve existing navigation and wallet/detail links. Validate 3G throttling and Chromium/WebKit with 1440x900,768x900,390x844,320x568. Public testnet label always visible near reference. Real-world user testing remains recommended before any commercial release; persona simulation cannot establish accessibility, ethics or accuracy alone.

Weighted mean trajectory: 6.5725 → 8.0219 (one integrator U=9, all other scores 8) → 8.0000; stable within 0.3% across the final two sampled rounds. Human voice/fidelity both 8, accessibility all 8.
