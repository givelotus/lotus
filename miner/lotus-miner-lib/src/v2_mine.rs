//! Lotus HTTP pool mining loop and kernel benchmark.
//!
//! The loop fetches a job from `/pool/jobs`, searches its assigned 40-bit nonce
//! space in batches, and submits hits to `/pool/submit`: every hit that meets
//! the network target first, then at most `max_shares_per_batch` other shares.
//! It refetches when a block is found, a share is rejected as stale or above
//! the worker's current share target (`high-hash`: the pool tightened it), the
//! poll interval passes, or the nonce space runs out. HTTP 429 (`Retry-After`)
//! responses back off cleanly without terminating the loop.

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
    v2_rpc::{NetworkJob, PoolClient, RateLimitedError, Submission},
    v2_search::{NonceSearcher, SearchJob},
    Log,
};

const MAX_SUBMIT_429_RETRIES: usize = 3;

#[derive(Debug, Clone)]
pub struct V2MinerConfig {
    pub pool_url: String,
    pub worker_id: String,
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

async fn submit_with_retry(
    pool: &PoolClient,
    job: &NetworkJob,
    nonce: u64,
    log: &Log,
    control: &V2RunControl,
) -> Option<Submission> {
    for attempt in 0..=MAX_SUBMIT_429_RETRIES {
        if control.is_stopped() {
            return None;
        }
        match pool.submit(job, nonce).await {
            Ok(result) => return Some(result),
            Err(err) => {
                if let Some(rl) = err.downcast_ref::<RateLimitedError>() {
                    log.warn(format!(
                        "pool rate limited on share submit (HTTP 429); retrying in {}s",
                        rl.retry_after.as_secs()
                    ));
                    if attempt == MAX_SUBMIT_429_RETRIES
                        || sleep_or_stop(rl.retry_after, control).await
                    {
                        return None;
                    }
                } else {
                    log.error(format!("share submit failed: {err:#}"));
                    return None;
                }
            }
        }
    }
    None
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
    let pool = PoolClient::new(&config.pool_url)?;
    log.info(format!(
        "Lotus pool {}, worker {}, {}",
        pool.base_url(),
        config.worker_id,
        searcher.name()
    ));
    let batch = searcher.preferred_batch();
    let searcher: SharedSearcher = Arc::new(Mutex::new(searcher));
    let mut stats = V2Stats::default();
    let mut report_at = Instant::now();
    let mut report_hashes = 0u64;
    let mut pinned_chain_id: Option<[u8; 32]> = None;

    'jobs: loop {
        if control.is_stopped() {
            return Ok(stats);
        }
        let job = match pool
            .pool_job(&config.worker_id, pinned_chain_id.as_ref())
            .await
        {
            Ok(job) => {
                if pinned_chain_id.is_none() {
                    pinned_chain_id = Some(job.chain_id);
                    log.info(format!(
                        "Connected to ChainID {}",
                        hex::encode(job.chain_id)
                    ));
                }
                job
            }
            Err(err) => {
                let wait = if let Some(rl) = err.downcast_ref::<RateLimitedError>() {
                    log.warn(format!(
                        "pool rate limited (HTTP 429); waiting {}s before fetching next job",
                        rl.retry_after.as_secs()
                    ));
                    rl.retry_after
                } else {
                    log.error(format!("cannot get a mining job: {err:#}"));
                    config.poll_interval
                };
                if sleep_or_stop(wait, &control).await {
                    return Ok(stats);
                }
                continue;
            }
        };
        stats.jobs += 1;
        control.sync_from(&stats);
        let (base, space) = job.nonce_space();
        let mut offset = 0u64;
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
            let hits = search(&searcher, &job, start, count, config.max_shares_per_batch).await?;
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
                let Some(result) = submit_with_retry(&pool, &job, nonce, log, &control).await
                else {
                    refetch = true;
                    break;
                };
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
                    // and released later, so it is not counted here.
                    log.info(format!(
                        "share at height {} meets the network target; the pool holds it or the chain moved",
                        job.height
                    ));
                } else if !result.accepted {
                    log.error(format!(
                        "pool rejected nonce {nonce:#018x} for height {}: {}",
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
    use serde_json::json;
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;
    use crate::genesis::tests::Capped;
    use crate::v2_header::{decode_compact, target_to_rpc_hex, HEADER_LEN, NONCE_OFFSET};
    use crate::v2_rpc::POOL_NONCE_BITS;
    use crate::v2_search::{tests::sample_job, CpuSearcher};

    fn pool_job(share_target: [u8; 32], network_target: [u8; 32]) -> NetworkJob {
        NetworkJob {
            search: sample_job(share_target),
            network_target,
            height: 7,
            job_id: "1".to_string(),
            worker_id: "txpi1pqqqq.miner".to_string(),
            nonce_prefix: 1,
            chain_id: [0; 32],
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

    fn mock_easy_job_json(worker: &str) -> String {
        let bits = 0x207f_ffffu32;
        let mut header = [0u8; HEADER_LEN];
        header[..32].copy_from_slice(&[0xab; 32]);
        header[32..36].copy_from_slice(&bits.to_le_bytes());
        header[36..42].copy_from_slice(&1_800_000_000u64.to_le_bytes()[..6]);
        header[NONCE_OFFSET..NONCE_OFFSET + 8]
            .copy_from_slice(&(1u64 << POOL_NONCE_BITS).to_le_bytes());
        header[50..54].copy_from_slice(&2u32.to_le_bytes());
        header[54..62].copy_from_slice(&400u64.to_le_bytes());
        header[62..70].copy_from_slice(&5u64.to_le_bytes());
        let body_hash = crate::v2_header::hashes(&header, &[0; 32]).unwrap().0;
        let network = target_to_rpc_hex(&decode_compact(bits).unwrap());
        json!({
            "job_id": "42",
            "protocol": 1,
            "worker_id": worker,
            "height": 5,
            "prev_block_hash": "ab".repeat(32),
            "header_hex": hex::encode(header),
            "body_hash": hex::encode(body_hash),
            "chain_id": "00".repeat(32),
            "bits": "207fffff",
            "nonce_prefix": 1,
            "share_target": network,
            "network_target": network,
        })
        .to_string()
    }

    async fn start_scripted_pool(
        rate_limit_once_per_endpoint: bool,
        worker: String,
    ) -> (String, Arc<Mutex<Vec<(String, String, String)>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let rec = Arc::clone(&requests);
        let job_body = mock_easy_job_json(&worker);
        tokio::spawn(async move {
            let mut job_429_sent = false;
            let mut submit_429_sent = false;
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                let mut header_end = None;
                let mut content_length = 0usize;
                loop {
                    let n = stream.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if header_end.is_none() {
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            header_end = Some(pos + 4);
                            let head = String::from_utf8_lossy(&buf[..pos]);
                            for line in head.lines().skip(1) {
                                if let Some((k, v)) = line.split_once(':') {
                                    if k.eq_ignore_ascii_case("content-length") {
                                        content_length = v.trim().parse().unwrap_or(0);
                                    }
                                }
                            }
                        }
                    }
                    if let Some(end) = header_end {
                        if buf.len() >= end + content_length {
                            break;
                        }
                    }
                }
                if buf.is_empty() {
                    continue;
                }
                let end = header_end.unwrap_or(buf.len());
                let head = String::from_utf8_lossy(&buf[..end]).to_string();
                let body = String::from_utf8_lossy(&buf[end..]).to_string();
                let mut parts = head.lines().next().unwrap_or_default().split_whitespace();
                let method = parts.next().unwrap_or_default().to_string();
                let path = parts.next().unwrap_or_default().to_string();
                rec.lock()
                    .unwrap()
                    .push((method.clone(), path.clone(), body));

                let (status, reason, extra, resp_body) = if path.starts_with("/pool/jobs") {
                    if rate_limit_once_per_endpoint && !job_429_sent {
                        job_429_sent = true;
                        (
                            429,
                            "Too Many Requests",
                            "Retry-After: 1\r\n",
                            r#"{"error":"rate-limited"}"#.to_string(),
                        )
                    } else {
                        (200, "OK", "", job_body.clone())
                    }
                } else if path == "/pool/submit" {
                    if rate_limit_once_per_endpoint && !submit_429_sent {
                        submit_429_sent = true;
                        (
                            429,
                            "Too Many Requests",
                            "Retry-After: 1\r\n",
                            r#"{"accepted":false,"reason":"rate-limited"}"#.to_string(),
                        )
                    } else {
                        (
                            200,
                            "OK",
                            "",
                            json!({"accepted": true, "block_found": true, "reason": "accepted"})
                                .to_string(),
                        )
                    }
                } else {
                    (404, "Not Found", "", r#"{"error":"not-found"}"#.to_string())
                };
                let resp = format!(
                    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                    resp_body.len()
                );
                let _ = stream.write_all(resp.as_bytes()).await;
            }
        });
        (format!("http://{addr}"), requests)
    }

    #[tokio::test]
    async fn lotus_mining_loop_uses_http_pool_and_never_calls_getrawunsolvedblock() {
        let worker = "txpi1pqqqq.rig1".to_string();
        let (pool_url, requests) = start_scripted_pool(false, worker.clone()).await;
        let config = V2MinerConfig {
            pool_url,
            worker_id: worker.clone(),
            poll_interval: Duration::from_secs(3),
            max_blocks: Some(1),
            max_shares_per_batch: 4,
            report_interval: Duration::from_secs(10),
        };
        let log = Log::new();
        let stats = run(config, Box::new(CpuSearcher::new(2)), &log)
            .await
            .unwrap();
        assert_eq!(stats.blocks, 1);
        assert!(stats.shares_accepted >= 1);
        assert!(stats.jobs >= 1);

        let recorded = requests.lock().unwrap();
        assert!(recorded
            .iter()
            .any(|(m, p, _)| m == "GET" && p == &format!("/pool/jobs?worker={worker}")));
        assert!(recorded
            .iter()
            .any(|(m, p, _)| m == "POST" && p == "/pool/submit"));
        assert!(!recorded
            .iter()
            .any(|(_, p, b)| p == "/" || b.contains("getrawunsolvedblock")));
    }

    #[tokio::test]
    async fn http_429_retries_gracefully_without_crashing() {
        let worker = "txpi1pqqqq.miner".to_string();
        let (pool_url, requests) = start_scripted_pool(true, worker.clone()).await;
        let config = V2MinerConfig {
            pool_url,
            worker_id: worker,
            poll_interval: Duration::from_secs(3),
            max_blocks: Some(1),
            max_shares_per_batch: 4,
            report_interval: Duration::from_secs(10),
        };
        let log = Log::new();
        let stats = run(config, Box::new(CpuSearcher::new(2)), &log)
            .await
            .unwrap();
        assert_eq!(stats.blocks, 1);
        assert!(stats.shares_accepted >= 1);

        let recorded = requests.lock().unwrap();
        let job_calls = recorded
            .iter()
            .filter(|(m, p, _)| m == "GET" && p.starts_with("/pool/jobs"))
            .count();
        let submit_calls = recorded
            .iter()
            .filter(|(m, p, _)| m == "POST" && p == "/pool/submit")
            .count();
        assert!(job_calls >= 2, "expected 429 retry on /pool/jobs");
        assert!(submit_calls >= 2, "expected 429 retry on /pool/submit");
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
