# Lotus V2 launch benchmark preparation

Reviewed at parent release-integration commit `e3dcaa310b543f1d8ab0d262c7596c545fc32aae`.
The performance target remains 100,000 transactions per second. Launch throughput
and finality require a paired run on the qualified release build.

## Inputs and preflight

| Role | Exact source and binary | Status |
| --- | --- | --- |
| Private wallet and benchmark compatibility reference | macOS ARM64 native Chronik, source `0464de78596d78db30c769b09f7241ad15a99eb5`, tree `a304ef76fb0082c41de5e3339a88879aa14f823e`, daemon SHA-256 `fa5177a32b1b3589300b8dfacc861f27d9a553885a56a3f6a59e2462291792e7` | Existing packaging and persistent restart receipt. Frozen fixture adapter compiled against the exact source snapshot. |
| Linux portability and benchmark compatibility candidate | Linux ARM64 native Chronik, source `cfd7fad8d4173ea80b5260e8711e61bd30459e20`, tree `2b0869bcf39438b201209d242c2e2091ba0833dd`. GCC 14 daemon SHA-256 `4327adbfa9943a95ab15ad44ac14c99fa97a7c34b7b386b2b7f18f12f6c6e054`. Clang daemon SHA-256 `58bf4b57e26a00c52419ce64e315ae3492f4acb17828bb62c60437dc9d6bd1f2`. | Retained folded7 portability proof and executable pairs. GCC fixture adapter compiled against the exact source snapshot. Qualification of a Linux runtime on the intended release profile remains separate. |
| Comparable release benchmark endpoints | Last qualified pre-rebase V2 tree with matching network and feature settings, and nominated post-rebase V2 tree. | Select after the source ledger closes relevant fixups. Build both on the same native Linux host with the same compiler, flags, configuration and storage. The retained macOS and Linux ARM64 executables are compatibility inputs. |

The [frozen native workload adapter](../bench/workloads/scripts/matched_loopback.py)
passed `--series v2 --steady --fixture-smoke --prepare-only` for both exact
source snapshots. Prepared script hashes are
`99d95d4c8ab4fa2329b7899f411a0f14f67e15e41d57aa0a37ad844e8f57d36e`
and `14639f001db5d7cb46485840d95c9460f3276a42f305f1d4314f51ead0ba3c97`.
The [paired admission runner](../bench/commit-regressions/paired_admission.py)
and [storage component runner](../../tools/lotus-v2-bench/run.py) both
displayed their CLI help successfully. Of 44 sources in
`daemon/bench/workloads/COPY-PROVENANCE.json`, 43 match their listed digests.
The differing `scripts/historical_loopback.py` is outside the selected
`matched_loopback.py` execution path. Carry that path explicitly if a later
run needs the legacy workload. The preflight emitted the prepared sources,
JSON provenance and executable hashes in
`~/repos/lotus-snowstorm-wt/scratch/launch-bench-preflight.Lg8uv5`.
It launched zero daemons.

For context, archived commit `912719a281` measures about 22k origin
acceptances/s at two historical endpoints for ordinary RPC arrays
of 50 transactions, on one host with Chronik and Avalanche disabled.
It verifies all-peer loopback acceptance for that case. The timed stage
contains no block confirmation or finality. The combined endpoint at
`e6442a1b01` records correctness and a frozen binary hash but no paired
performance result. Their original artifact archive paths are absent from
this checkout. Retain these results as historical diagnostics.

## Bounded runtime smoke

The native harness compatibility smoke funds and submits 32 signed
transactions and 32 OP_TRUE transactions in distinct phases over three
bounded regtest nodes. Each phase checks the exact accepted count. It
samples the batch RPC capability and performs no sustained-throughput
measurement.

The macOS reference run passed using the exact 0464 binary above.
All three fresh loopback-only regtest nodes reported two peers. The
origin admitted all 32 distinct signed transactions and all 32 distinct
OP_TRUE transactions in their respective phases. Individual submission,
RPC arrays and the dedicated batch RPC were exercised. The signed fixture
SHA-256 is `38211f84ab0d40325528d358b6253c7a0655f19d5f0c52a2159174150279f7ee`.
The OP_TRUE fixture SHA-256 is
`c5c9fb970dfc6a4d3dda224d27464958d5a7e8f69aa671aaaacebe0c6fa22903`.
Results record `throughput_measured: false` for both phases.

The run used `--series v2 --steady --fixture-smoke --max-fixture-transactions 128 --maxmempool-mb 128 --port-base 56740`.
It held the shared heavy-build lock and a 2 GiB whole-process-group
memguard, with host memory showing 10 GiB before the run and the existing
6 GiB benchmark admission threshold. The runtime exited zero, removed its
temporary datadirs and released all six loopback ports. The result and
provenance are in `~/repos/lotus-snowstorm-wt/scratch/launch-bench-smoke.7Pozw7`.
Result SHA-256 is
`243a2dbc3c6998d23756fdf8eed11bec33fecf2d3b04d14f062157fc7f00ea87`.
Provenance SHA-256 is
`f0a6ed7df3755b7e21f8462a77d38f8a7459bf0040f268f0a6bdca491d16dc35`.

Run the candidate side only after the coordinator assigns the next
topology slot. Use a Linux guest without egress, mount only new scratch
and the exact source and binary inputs, and give each run a new result
prefix. This localhost compatibility smoke does not qualify comparable
macOS-versus-Linux timings. The paired launch sweep still requires a
frozen candidate and matching native Linux baseline.

## Paired sweep

Use independently qualified trees, a seed recorded with each workload,
fresh data and fixed node count, thread counts, cache settings and fee
configuration. Alternate A/B, B/A, A/B for at least three paired rounds.
Record executable and tool hashes, data and peer topology, raw JSON,
resources, timeouts and versioned result summaries. An initial paired run
should isolate host and fixture noise before regression limits are fixed.

| Case | In-tree starting point and required result |
| --- | --- |
| Admission and loaded reads | Workload `single_tx_steady`, `json_rpc_batch50_steady` and `single_tx_loaded_steady`. Run the signed/chained dedicated batch cases only when both builds expose the same endpoint. Record accepted unique IDs, offer rate, p50/p95/p99 and queue trend. |
| Propagation and finality | Daemon `contrib/bench/tx-relay/relay_onehop.py`, `relay_cluster.py` and `run_interleaved.py` for hop, fan-out and controlled latency measurements. The stock Avalanche mode measures Avalanche and needs separate labeling. Require a real Snowstorm host and chosen quorum for Snowstorm finality. Verify every accepted transaction is accounted for through relay, mining, indexing and finality during the hold and completed drain. |
| Resource and state | Daemon C++ bench and in-tree state/relay workloads. Sweep peer count and UTXO size. Record peak and settled RSS, per-peer memory, disk use and connect/disconnect/reorg and restart times. The historical LevelDB storage component test can explain a bottleneck when its matching executable is available. |
| Chronik and Explorer | `contrib/chronik-parity/bench_tx_reads.py` for read control. Exercise reads with index writes on the exact daemon and compare daemon and index height/hash while measuring backlog, restart and p95/p99 reads. Validate indexed counts independently of HTTP response rates. |
| Contract and wallet workloads | Reuse the pinned compiler/SDK and functional cases for signatures, token/covenant, expiry, sweep and wallet writes. Measure fee calculation and time to confirmation separately from admission-only fixtures. |

Produce throughput versus offered load and p95/p99 versus load charts from
the paired series. Include peer RSS and disk/index growth curves and
sync/reorg recovery time. Mark failures, early stops and undrained
backlog in the results. Full performance measurements follow V2
correctness and candidate freeze. Public release claims require the
same release build and profile that produced the recorded measurements.

## Historical aggregation rehearsal and graph inputs

On the current checkout, the in-tree `daemon/bench/commit-regressions/summarize.py`
parsed archived raw results from `9d992096150735ca4347e0002adacf88ccda9a88`.
The paired #29–31 study regenerated 12 summary cells from 27 runs.
The shared progression regenerated 36 cells from 76 runs and retained
all five failure flags. Exact commit IDs, sample counts, medians, minima,
maxima and preceding-point changes matched the retained CSVs.
The successful reproduction is staged under
`~/repos/lotus-snowstorm-wt/scratch/launch-bench-preflight.Lg8uv5/historical-aggregation`.
The paired summary CSV SHA-256 is
`be946923480f3b9349b70aeeb3d3adff901afa655ac8ed0d44f13629d4d999a9`.
The progression summary CSV SHA-256 is
`4dd94ab2f2e64107cd37f54f4c6eeab70868143e8cd43a5f8fc4621d7ef4e02e`.
The older 527/528 native receipts mark their timing as fixed-work diagnostic
and `throughput_publishable: false`. Keep them out of throughput graphs.

The admission aggregator consumes a `RESULTS.json` object with `status`,
`runs[]` and optional `failures[]`. Each successful row carries `point`,
`source_commit`, `case`, `round` and `result` with `tx_count`,
`seconds`, and `loaded_read.rpc_per_second` for the loaded case.
Each failure carries at least `point`, `case`, `round`,
`disposition` and `evidence`. Keep failed results and pass only genuine steady
runs into the aggregator. The graph-ready `SUMMARY.csv` includes
`point, commit, workload, unit, median, minimum, maximum, n, failed_samples,
previous_point, change_percent, versus_abc_percent, ranges_overlap, disposition`.
Use separate panels for each workload and unit. Treat failed summary cells
as missing performance observations.

```sh
python3 daemon/bench/commit-regressions/summarize.py \
  "$evidence/RESULTS.json" --output "$evidence/admission-summary" \
  > "$evidence/admission-summary-table.csv"
```

No versioned chart renderer was present. On the benchmark analysis host
with Gnuplot, generate the admission panels directly from that CSV. The
labels refer to the candidate measured by the input. Use a historical
label if rendering the archived rehearsal CSV.

```sh
cd "$evidence/admission-summary"
gnuplot <<'PLOT'
set datafile separator ","
set datafile columnheaders
set terminal svg size 1100,760
set output "admission-by-workload.svg"
set multiplot layout 2,2 title "Lotus V2 release candidate RPC measurements"
set xlabel "Qualified build point"
set key off
do for [workload in "single_tx_steady json_rpc_batch50_steady single_tx_loaded_steady concurrent_reads"] {
    set title workload noenhanced
    set ylabel (workload eq "concurrent_reads" ? "RPC/s" : "Accepted tx/s")
    plot "SUMMARY.csv" using (strcol(3) eq workload && $9 == 0 ? $1 : 1/0):5:6:7 with yerrorlines
}
unset multiplot
PLOT
```

For the release sweep also retain one JSONL record per build, pair,
workload, phase and observation interval. Use `schema_version`, `run_id`,
`source_commit`, `binary_sha256`, `profile_id`, `variant`, `pair`,
`workload`, `phase`, `elapsed_s`, `status` and `error` on each record.
Keep cumulative `offered_tx_total`, `accepted_tx_total`, `relayed_tx_total`,
`mined_tx_total`, `indexed_tx_total` and `finalized_tx_total` separate.
Pair stage counters with unique-ID reconciliation and outcome evidence.
Store metrics as `latency_stage`, `latency_p50_ms`, `latency_p95_ms`,
`latency_p99_ms`, `queue_count`, `peer_count`, `rss_bytes`, `state_bytes`,
`index_bytes`, `sync_elapsed_s` and `reorg_elapsed_s`. Leave unmeasured
fields null. Export one CSV per graph family after selecting the sustained
hold and checking the subsequent drain. Compute rates from deltas in
cumulative counters divided by elapsed time. Publish separate figures for
offered/accepted/mined/finalized throughput, stage latency, peer memory,
state/index growth and recovery time. Pair every graph with its raw JSONL,
CSV, source and profile IDs, command and digest.
