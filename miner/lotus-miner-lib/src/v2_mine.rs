//! Lotus V2 network mining loop and kernel benchmark.
//!
//! The loop fetches a job, searches its nonce space in batches and submits
//! the hits: every hit that meets the network target first, then at most
//! `max_shares_per_batch` other shares in pool mode (the first hit in solo
//! mode). It refetches when a block is found, a share is rejected as stale
//! or above the worker's current share target (`high-hash`: the pool
//! tightened it), the poll interval passes, or the nonce space runs out.

use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use eyre::{bail, Result};

use crate::{
    v2_header::meets_target,
    v2_rpc::{ChainProfile, JobSource, NetworkJob, RpcClient, Submission},
    v2_search::{NonceSearcher, SearchJob},
    Log,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum V2Mode {
    /// `getminingjob`/`submitminingshare` with this worker id.
    Pool { worker_id: String },
    /// `getrawunsolvedblock`/`submitblock` paying this address.
    Solo { address: String },
}

#[derive(Debug, Clone)]
pub struct V2MinerConfig {
    pub rpc_url: String,
    pub rpc_user: String,
    pub rpc_password: String,
    pub mode: V2Mode,
    pub poll_interval: Duration,
    /// Stop after this many accepted blocks (tests and demos).
    pub max_blocks: Option<u64>,
    pub max_shares_per_batch: usize,
    pub report_interval: Duration,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct V2Stats {
    pub hashes: u64,
    pub jobs: u64,
    pub shares_accepted: u64,
    pub shares_rejected: u64,
    pub blocks: u64,
}

/// Shared cancellation flag and live counters for callers (such as the GUI)
/// that need to stop mining cleanly and display real-time progress.
#[derive(Debug, Default)]
pub struct V2RunControl {
    stop: AtomicBool,
    hashes: AtomicU64,
    jobs: AtomicU64,
    shares_accepted: AtomicU64,
    shares_rejected: AtomicU64,
    blocks: AtomicU64,
}

impl V2RunControl {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn request_stop(&self) {
        self.stop.store(true, Ordering::Release);
    }

    pub fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }

    pub fn snapshot(&self) -> V2Stats {
        V2Stats {
            hashes: self.hashes.load(Ordering::Relaxed),
            jobs: self.jobs.load(Ordering::Relaxed),
            shares_accepted: self.shares_accepted.load(Ordering::Relaxed),
            shares_rejected: self.shares_rejected.load(Ordering::Relaxed),
            blocks: self.blocks.load(Ordering::Relaxed),
        }
    }

    fn sync_from(&self, stats: &V2Stats) {
        self.hashes.store(stats.hashes, Ordering::Relaxed);
        self.jobs.store(stats.jobs, Ordering::Relaxed);
        self.shares_accepted
            .store(stats.shares_accepted, Ordering::Relaxed);
        self.shares_rejected
            .store(stats.shares_rejected, Ordering::Relaxed);
        self.blocks.store(stats.blocks, Ordering::Relaxed);
    }
}

type SharedSearcher = Arc<Mutex<Box<dyn NonceSearcher>>>;

async fn fetch(rpc: &RpcClient, mode: &V2Mode, profile: &ChainProfile) -> Result<NetworkJob> {
    match mode {
        V2Mode::Pool { worker_id } => rpc.pool_job(worker_id, profile).await,
        V2Mode::Solo { address } => rpc.solo_job(address, profile).await,
    }
}

async fn search(
    searcher: &SharedSearcher,
    job: &NetworkJob,
    start: u64,
    count: u64,
    share_limit: usize,
) -> Result<Vec<u64>> {
    let searcher = Arc::clone(searcher);
    let job = job.clone();
    tokio::task::spawn_blocking(move || {
        submission_order(
            searcher.lock().unwrap().as_mut(),
            &job,
            start,
            count,
            share_limit,
        )
    })
    .await?
}

/// The harder (numerically lower) of two raw targets.
fn harder(a: [u8; 32], b: [u8; 32]) -> [u8; 32] {
    if meets_target(&a, &b) {
        a
    } else {
        b
    }
}

/// Search one batch and return the nonces to submit, in order: every hit
/// that meets the network target, then at most `share_limit` other shares.
///
/// A GPU keeps a fixed number of hits per batch (64), and at an easy share
/// target it can find more. When it drops some, the batch is searched again
/// at the harder of the share and network targets (a block the pool takes
/// must meet both), so every block-solving nonce in the batch is returned.
/// Only if the batch holds more blocks than the device keeps (an easy
/// regtest target) are some left out, and then it still returns as many
/// blocks as it keeps; one block per height is all that can be used.
pub fn submission_order(
    searcher: &mut dyn NonceSearcher,
    job: &NetworkJob,
    start: u64,
    count: u64,
    share_limit: usize,
) -> Result<Vec<u64>> {
    let (hits, overflowed) = searcher.search_capped(&job.search, start, count)?;
    let (mut blocks, shares): (Vec<u64>, Vec<u64>) =
        hits.into_iter().partition(|nonce| job.is_block(*nonce));
    if overflowed {
        let mut block_job = job.search.clone();
        block_job.target = harder(job.search.target, job.network_target);
        let (again, _) = searcher.search_capped(&block_job, start, count)?;
        for nonce in again {
            if job.is_block(nonce) && !blocks.contains(&nonce) {
                blocks.push(nonce);
            }
        }
    }
    // Lowest id first, so the block most likely to stand is sent first.
    blocks.sort_by(|a, b| {
        job.search
            .block_id(*a)
            .iter()
            .rev()
            .cmp(job.search.block_id(*b).iter().rev())
    });
    blocks.extend(shares.into_iter().take(share_limit));
    Ok(blocks)
}

/// What a submission's result means for the rest of the batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AfterSubmit {
    /// Fetch a new job once this batch's remaining blocks are sent.
    pub refetch: bool,
    /// Send nothing more from this batch.
    pub stop: bool,
}

pub fn after_submit(is_block: bool, result: &Submission) -> AfterSubmit {
    if result.accepted && (result.block_found || is_block) {
        // This job's block is taken (or held by the pool); any other block
        // in the batch is for the same height.
        return AfterSubmit {
            refetch: true,
            stop: true,
        };
    }
    if result.accepted {
        return AfterSubmit {
            refetch: false,
            stop: false,
        };
    }
    // A rejected block, a stale job, or a share above the worker's current
    // share target (the pool tightened it since the job): the job in hand
    // is stale, so fetch a fresh one at once rather than keep hashing at
    // the old target until the poll interval.
    AfterSubmit {
        refetch: is_block || result.reason == "job-not-found" || result.reason == "high-hash",
        stop: false,
    }
}

pub async fn run(
    config: V2MinerConfig,
    searcher: Box<dyn NonceSearcher>,
    log: &Log,
) -> Result<V2Stats> {
    run_cancellable(config, searcher, log, Arc::new(V2RunControl::new())).await
}

async fn sleep_or_stop(duration: Duration, control: &V2RunControl) -> bool {
    let deadline = Instant::now() + duration;
    while Instant::now() < deadline {
        if control.is_stopped() {
            return true;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        tokio::time::sleep(remaining.min(Duration::from_millis(200))).await;
    }
    control.is_stopped()
}

pub async fn run_cancellable(
    config: V2MinerConfig,
    searcher: Box<dyn NonceSearcher>,
    log: &Log,
    control: Arc<V2RunControl>,
) -> Result<V2Stats> {
    if control.is_stopped() {
        return Ok(V2Stats::default());
    }
    let rpc = RpcClient::new(&config.rpc_url, &config.rpc_user, &config.rpc_password);
    let profile = rpc.chain_profile().await?;
    log.info(format!(
        "Lotus {} via {}, ChainID {}, {}",
        profile.network,
        match &config.mode {
            V2Mode::Pool { .. } => "getminingjob/submitminingshare",
            V2Mode::Solo { .. } => "getrawunsolvedblock/submitblock",
        },
        hex::encode(profile.chain_id),
        searcher.name()
    ));
    let batch = searcher.preferred_batch();
    let searcher: SharedSearcher = Arc::new(Mutex::new(searcher));
    let mut stats = V2Stats::default();
    let mut report_at = Instant::now();
    let mut report_hashes = 0u64;

    'jobs: loop {
        if control.is_stopped() {
            return Ok(stats);
        }
        let job = match fetch(&rpc, &config.mode, &profile).await {
            Ok(job) => job,
            Err(err) => {
                log.error(format!("cannot get a mining job: {err:#}"));
                if sleep_or_stop(config.poll_interval, &control).await {
                    return Ok(stats);
                }
                continue;
            }
        };
        stats.jobs += 1;
        control.sync_from(&stats);
        let (base, space) = job.nonce_space();
        // Solo jobs start at a random point so restarts do not repeat work.
        let mut offset = match job.source {
            JobSource::Solo { .. } => rand::random::<u64>() >> 1,
            JobSource::Pool { .. } => 0,
        };
        let fetched = Instant::now();
        loop {
            if control.is_stopped() {
                return Ok(stats);
            }
            if fetched.elapsed() >= config.poll_interval {
                continue 'jobs;
            }
            let count = batch.min(space - offset.min(space));
            if count < batch {
                log.warn("job nonce space exhausted; fetching a new job");
                continue 'jobs;
            }
            let start = base + offset;
            let limit = match job.source {
                JobSource::Pool { .. } => config.max_shares_per_batch,
                JobSource::Solo { .. } => 1,
            };
            let hits = search(&searcher, &job, start, count, limit).await?;
            offset += count;
            stats.hashes += count;
            report_hashes += count;
            control.sync_from(&stats);
            if report_at.elapsed() >= config.report_interval {
                let rate = report_hashes as f64 / report_at.elapsed().as_secs_f64();
                log.report_hashrate(rate);
                log.info(format!("Hashrate {:.3} MH/s", rate / 1e6));
                report_at = Instant::now();
                report_hashes = 0;
            }
            let mut refetch = false;
            for nonce in hits {
                if control.is_stopped() {
                    return Ok(stats);
                }
                let is_block = job.is_block(nonce);
                if refetch && !is_block {
                    // Blocks come first; once the job is known stale, the
                    // remaining plain shares would only be rejected.
                    break;
                }
                let result = rpc.submit(&job, nonce).await?;
                if result.accepted {
                    stats.shares_accepted += 1;
                } else {
                    stats.shares_rejected += 1;
                }
                if result.block_found {
                    stats.blocks += 1;
                    log.info(format!(
                        "BLOCK ACCEPTED at height {} with nonce {nonce:#018x}",
                        job.height
                    ));
                } else if result.accepted && is_block {
                    // The pool reports block_found only when this share's
                    // block joined the chain during the call. A block found
                    // too soon for the real-time target is held by the pool
                    // and released later (getpoolinfo block_held and
                    // blocks_found show it), so it is not counted here.
                    log.info(format!(
                        "share at height {} meets the network target; the pool holds it or the chain moved",
                        job.height
                    ));
                } else if !result.accepted {
                    log.error(format!(
                        "daemon rejected nonce {nonce:#018x} for height {}: {}",
                        job.height, result.reason
                    ));
                }
                control.sync_from(&stats);
                let next = after_submit(is_block, &result);
                refetch |= next.refetch;
                if next.stop {
                    break;
                }
            }
            if let Some(max) = config.max_blocks {
                if stats.blocks >= max {
                    return Ok(stats);
                }
            }
            if refetch {
                continue 'jobs;
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BenchResult {
    pub searcher: String,
    pub hashes: u64,
    pub seconds: f64,
    pub batches: u64,
}

impl BenchResult {
    pub fn rate(&self) -> f64 {
        self.hashes as f64 / self.seconds
    }
}

/// Hash for `duration` against an unreachable (zero) target so no hit is
/// ever read back. The timer covers kernel dispatch, execution and the
/// hit-count readback; the first (warm-up) batch is excluded.
pub fn bench(searcher: &mut dyn NonceSearcher, duration: Duration) -> Result<BenchResult> {
    let mut header: [u8; crate::v2_header::HEADER_LEN] =
        std::array::from_fn(|i| (i as u8).wrapping_mul(31));
    header[32..36].copy_from_slice(&0x1d00_ffffu32.to_le_bytes());
    let job = SearchJob::new(header, &[0; 32], [0; 32]);
    let batch = searcher.preferred_batch();
    if !searcher.search(&job, 0, batch)?.is_empty() {
        bail!("benchmark found a hit for the zero target");
    }
    let started = Instant::now();
    let mut start = batch;
    let mut batches = 0;
    while started.elapsed() < duration {
        if !searcher.search(&job, start, batch)?.is_empty() {
            bail!("benchmark found a hit for the zero target");
        }
        start += batch;
        batches += 1;
    }
    Ok(BenchResult {
        searcher: searcher.name(),
        hashes: batches * batch,
        seconds: started.elapsed().as_secs_f64(),
        batches,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::genesis::tests::Capped;
    use crate::v2_search::{tests::sample_job, CpuSearcher};

    fn pool_job(share_target: [u8; 32], network_target: [u8; 32]) -> NetworkJob {
        NetworkJob {
            search: sample_job(share_target),
            network_target,
            height: 7,
            source: JobSource::Pool {
                job_id: "1".to_string(),
                worker_id: "w".to_string(),
                nonce_prefix: 1,
            },
        }
    }

    /// About one id in `1 << shift` meets this target.
    fn target(shift: usize) -> [u8; 32] {
        let mut target = [0xff; 32];
        for bit in 256 - shift..256 {
            target[bit / 8] &= !(1 << (bit % 8));
        }
        target
    }

    #[test]
    fn block_nonces_are_never_dropped_and_go_first() {
        // An easy share target: every nonce is a share, so a GPU-like
        // searcher keeping 8 hits drops almost all of them. About 1 in 1024
        // ids meets the network target, so the batch holds a few blocks.
        let job = pool_job([0xff; 32], target(10));
        let (start, count) = (1u64 << 40, 4096u64);
        let mut want: Vec<u64> = (start..start + count)
            .filter(|n| job.is_block(*n))
            .collect();
        assert!(
            (1..=8).contains(&want.len()),
            "the batch must hold a few blocks: {}",
            want.len()
        );
        let mut capped = Capped {
            inner: CpuSearcher::new(2),
            cap: 8,
            batch: count,
            calls: 0,
        };
        let order = submission_order(&mut capped, &job, start, count, 3).unwrap();
        let (blocks, shares) = order.split_at(want.len());
        let mut got = blocks.to_vec();
        got.sort_unstable();
        want.sort_unstable();
        assert_eq!(got, want, "every block nonce, first");
        assert!(shares.len() <= 3 && shares.iter().all(|n| !job.is_block(*n)));
        // Blocks are ordered lowest id first.
        for pair in blocks.windows(2) {
            assert!(meets_target(
                &job.search.block_id(pair[0]),
                &job.search.block_id(pair[1])
            ));
        }

        // More blocks than the device can report (regtest's easy network
        // target): the batch still yields only blocks, as many as it keeps.
        let job = pool_job([0xff; 32], target(3));
        let order = submission_order(&mut capped, &job, start, count, 3).unwrap();
        assert!(order.len() >= 8);
        assert!(order[..8].iter().all(|n| job.is_block(*n)));

        // Without overflow, the share limit still never cuts a block.
        let job = pool_job(target(4), target(6));
        let mut cpu = CpuSearcher::new(2);
        let order = submission_order(&mut cpu, &job, start, count, 0).unwrap();
        let blocks: Vec<u64> = (start..start + count)
            .filter(|n| job.is_block(*n))
            .collect();
        assert!(!blocks.is_empty());
        assert_eq!(order.len(), blocks.len());
        assert!(order.iter().all(|n| job.is_block(*n)));
    }

    #[test]
    fn a_tightened_share_target_refetches_at_once() {
        let rejected = |reason: &str| Submission {
            accepted: false,
            block_found: false,
            reason: reason.to_string(),
        };
        let next = after_submit(false, &rejected("high-hash"));
        assert!(next.refetch && !next.stop);
        assert!(after_submit(false, &rejected("job-not-found")).refetch);
        assert!(after_submit(true, &rejected("duplicate")).refetch);
        assert!(!after_submit(false, &rejected("duplicate")).refetch);
        let accepted = Submission {
            accepted: true,
            block_found: false,
            reason: String::new(),
        };
        assert_eq!(
            after_submit(false, &accepted),
            AfterSubmit {
                refetch: false,
                stop: false
            }
        );
        assert!(after_submit(true, &accepted).stop);
        let found = Submission {
            block_found: true,
            ..accepted
        };
        assert!(after_submit(false, &found).stop);
    }
}

/// End-to-end tests against a running regtest node of the testnet reset
/// started with `-regtest -pooladdress=<native regtest address>`. Configure with
/// LOTUS_V2_REGTEST_RPC_URL, _RPC_USER, _RPC_PASSWORD and _ADDRESS.
#[cfg(test)]
mod regtest {
    use std::convert::TryInto;

    use serde_json::json;

    use super::*;
    use crate::v2_header::{meets_target, NONCE_OFFSET};
    use crate::v2_search::CpuSearcher;

    fn env(name: &str) -> String {
        std::env::var(format!("LOTUS_V2_REGTEST_{name}"))
            .unwrap_or_else(|_| panic!("set LOTUS_V2_REGTEST_{}", name))
    }

    fn config(mode: V2Mode, max_blocks: u64) -> V2MinerConfig {
        V2MinerConfig {
            rpc_url: env("RPC_URL"),
            rpc_user: env("RPC_USER"),
            rpc_password: env("RPC_PASSWORD"),
            mode,
            poll_interval: Duration::from_secs(3),
            max_blocks: Some(max_blocks),
            max_shares_per_batch: 8,
            report_interval: Duration::from_secs(10),
        }
    }

    /// A fresh label worker. Without a `1` it cannot be read as a
    /// bech32 address, which the node refuses as an invalid payout.
    fn label(prefix: &str) -> String {
        format!("{prefix}{:x}", rand::random::<u32>()).replace('1', "g")
    }

    async fn setup() -> (RpcClient, ChainProfile) {
        let rpc = RpcClient::new(&env("RPC_URL"), &env("RPC_USER"), &env("RPC_PASSWORD"));
        let profile = rpc.chain_profile().await.unwrap();
        assert_eq!(
            profile.network, "regtest",
            "refusing to test outside regtest"
        );
        (rpc, profile)
    }

    async fn height(rpc: &RpcClient) -> u64 {
        rpc.call("getblockcount", json!([]))
            .await
            .unwrap()
            .as_u64()
            .unwrap()
    }

    /// The first nonce from `start` for which `wrong` accepts and `right` does not.
    fn find(
        start: u64,
        mut wrong: impl FnMut(u64) -> bool,
        mut right: impl FnMut(u64) -> bool,
    ) -> u64 {
        (start..start + 100_000)
            .find(|n| wrong(*n) && !right(*n))
            .expect("no distinguishing nonce in 100k tries")
    }

    #[tokio::test]
    #[ignore = "requires a regtest node; see module docs"]
    async fn wrong_byte_order_is_rejected() {
        let (rpc, profile) = setup().await;
        let before = height(&rpc).await;
        let worker = label("bo");

        // 1. Pool share target read as raw bytes (the pre-V2 miner's reading).
        let raw = rpc.call("getminingjob", json!([worker])).await.unwrap();
        let job = NetworkJob::from_pool_job(&raw, &profile).unwrap();
        let misread: [u8; 32] = hex::decode(raw["share_target"].as_str().unwrap())
            .unwrap()
            .try_into()
            .unwrap();
        let (base, _) = job.nonce_space();
        let nonce = find(
            base,
            |n| meets_target(&job.search.block_id(n), &misread),
            |n| meets_target(&job.search.block_id(n), &job.search.target),
        );
        let reply = rpc.submit(&job, nonce).await.unwrap();
        println!(
            "share target {} misread as raw bytes; nonce {nonce:#018x}: accepted={} reason={}",
            raw["share_target"], reply.accepted, reply.reason
        );
        assert!(!reply.accepted);
        assert_eq!(reply.reason, "high-hash");

        // 2. The same misreading of a solo template's target is refused by the
        //    miner before hashing, because it disagrees with the header bits.
        let address = env("ADDRESS");
        let mut block = rpc
            .call("getrawunsolvedblock", json!([address]))
            .await
            .unwrap();
        let mut reversed = hex::decode(block["target"].as_str().unwrap()).unwrap();
        reversed.reverse();
        let good = NetworkJob::from_unsolved_block(&block, &profile).unwrap();
        block["target"] = json!(hex::encode(reversed));
        let err = NetworkJob::from_unsolved_block(&block, &profile).unwrap_err();
        println!("solo target in raw byte order: miner refuses job: {err}");

        // 3. Nonce written big endian into the header: the daemon recomputes
        //    BlockID from the bytes it gets and rejects the block.
        let nonce = find(0, |n| good.is_block(n), |n| good.is_block(n.swap_bytes()));
        let mut header = good.search.header;
        header[NONCE_OFFSET..NONCE_OFFSET + 8].copy_from_slice(&nonce.to_be_bytes());
        let mut bytes = header.to_vec();
        let JobSource::Solo { body } = &good.source else {
            unreachable!()
        };
        bytes.extend_from_slice(body);
        let reply = rpc
            .call("submitblock", json!([hex::encode(bytes)]))
            .await
            .unwrap();
        println!("nonce {nonce:#018x} written big endian: submitblock -> {reply}");
        assert!(!reply.is_null(), "big-endian nonce must not be accepted");

        assert_eq!(height(&rpc).await, before, "no block may be accepted");
    }

    #[tokio::test]
    #[ignore = "requires a regtest node; see module docs"]
    async fn mines_accepted_blocks_in_pool_and_solo_modes() {
        let (rpc, _) = setup().await;
        let log = Log::new();
        let device = std::env::var("LOTUS_V2_REGTEST_DEVICE").unwrap_or_default();
        let searcher = || -> Box<dyn NonceSearcher> {
            if device == "gpu" {
                Box::new(crate::v2_gpu::V2GpuSearcher::setup(0, 1 << 16, 4).unwrap())
            } else {
                Box::new(CpuSearcher::new(4))
            }
        };
        for mode in [
            V2Mode::Pool {
                worker_id: label("e2e"),
            },
            V2Mode::Pool {
                worker_id: env("ADDRESS"),
            },
            V2Mode::Solo {
                address: env("ADDRESS"),
            },
        ] {
            let before = height(&rpc).await;
            let stats = run(config(mode.clone(), 3), searcher(), &log)
                .await
                .unwrap();
            let after = height(&rpc).await;
            let tip = rpc.call("getbestblockhash", json!([])).await.unwrap();
            println!("{mode:?}: height {before} -> {after}, tip {tip}, {stats:?}");
            assert_eq!(stats.blocks, 3);
            assert_eq!(after, before + 3);
        }
        for entry in log.get_logs_and_clear() {
            println!("{entry}");
        }
    }
}
