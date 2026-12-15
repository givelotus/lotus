//! Lotus V2 network mining loop and kernel benchmark.
//!
//! The loop fetches a job, searches its nonce space in batches, submits every
//! hit (at most `max_shares_per_batch` shares per batch in pool mode, the
//! first hit in solo mode) and refetches when a block is found, a job is
//! rejected as stale, a share is rejected above the worker's current share
//! target (`high-hash`: the pool tightened it), the poll interval passes,
//! or the nonce space runs out.

use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use eyre::{bail, Result};

use crate::{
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

type SharedSearcher = Arc<Mutex<Box<dyn NonceSearcher>>>;

async fn fetch(rpc: &RpcClient, mode: &V2Mode, profile: &ChainProfile) -> Result<NetworkJob> {
    match mode {
        V2Mode::Pool { worker_id } => rpc.pool_job(worker_id, profile).await,
        V2Mode::Solo { address } => rpc.solo_job(address, profile).await,
    }
}

async fn search(
    searcher: &SharedSearcher,
    job: &SearchJob,
    start: u64,
    count: u64,
) -> Result<Vec<u64>> {
    let searcher = Arc::clone(searcher);
    let job = job.clone();
    tokio::task::spawn_blocking(move || searcher.lock().unwrap().search(&job, start, count)).await?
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
    let rpc = RpcClient::new(&config.rpc_url, &config.rpc_user, &config.rpc_password);
    let profile = rpc.chain_profile().await?;
    log.info(format!(
        "Lotus V2 {} via {}, ChainID {}, {}",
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
        let job = match fetch(&rpc, &config.mode, &profile).await {
            Ok(job) => job,
            Err(err) => {
                log.error(format!("cannot get a V2 job: {err:#}"));
                tokio::time::sleep(config.poll_interval).await;
                continue;
            }
        };
        stats.jobs += 1;
        let (base, space) = job.nonce_space();
        // Solo jobs start at a random point so restarts do not repeat work.
        let mut offset = match job.source {
            JobSource::Solo { .. } => rand::random::<u64>() >> 1,
            JobSource::Pool { .. } => 0,
        };
        let fetched = Instant::now();
        loop {
            if fetched.elapsed() >= config.poll_interval {
                continue 'jobs;
            }
            let count = batch.min(space - offset.min(space));
            if count < batch {
                log.warn("V2 job nonce space exhausted; fetching a new job");
                continue 'jobs;
            }
            let start = base + offset;
            let hits = search(&searcher, &job.search, start, count).await?;
            offset += count;
            stats.hashes += count;
            report_hashes += count;
            if report_at.elapsed() >= config.report_interval {
                let rate = report_hashes as f64 / report_at.elapsed().as_secs_f64();
                log.report_hashrate(rate);
                log.info(format!("V2 hashrate {:.3} MH/s", rate / 1e6));
                report_at = Instant::now();
                report_hashes = 0;
            }
            let limit = match job.source {
                JobSource::Pool { .. } => config.max_shares_per_batch,
                JobSource::Solo { .. } => 1,
            };
            let mut refetch = false;
            for nonce in hits.into_iter().take(limit) {
                let is_block = job.is_block(nonce);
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
                let next = after_submit(is_block, &result);
                refetch |= next.refetch;
                if next.stop || refetch {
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
        let worker = format!("bo{}", rand::random::<u32>());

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
                worker_id: format!("e2e{}", rand::random::<u32>()),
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
