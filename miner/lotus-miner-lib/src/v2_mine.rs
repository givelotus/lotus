//! Lotus HTTP pool mining loop and kernel benchmark.
//!
//! A background job-watcher task fetches an initial job from `/pool/jobs`,
//! publishes it over a `tokio::sync::watch` channel, and then long-polls
//! `/pool/jobs?worker=...&longpoll=1&since_tip=...&timeout_ms=...` so new
//! chain tips arrive immediately. If the server or proxy rejects long-polling
//! (HTTP 504/400/404/501), the watcher falls back cleanly to `poll_interval`
//! polling and retries long-polling periodically.
//!
//! The mining loop searches each job's assigned 40-bit nonce space in batches,
//! checks `job_rx.has_changed()` after every batch to switch immediately on
//! new tips, and submits hits to `/pool/submit`: every hit that meets the
//! network target first, then at most `max_shares_per_batch` other shares.
//! Share-target tightening (`high-hash`), stale rejections, block finds, or
//! nonce-space exhaustion trigger an immediate non-longpoll refresh via
//! `Notify`. HTTP 429 (`Retry-After`) responses back off cleanly without
//! terminating the loop.

use std::{
    convert::TryInto,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

use eyre::{bail, Result};
use rand::Rng;
use tokio::sync::{mpsc, watch, Notify};

use crate::{
    v2_header::meets_target,
    v2_rpc::{
        LongPollUnsupportedError, NetworkJob, PoolClient, RateLimitedError, Submission,
        WorkerRefusedError,
    },
    v2_search::{NonceSearcher, SearchJob},
    Log, LogSeverity,
};

const MAX_SUBMIT_429_RETRIES: usize = 3;
const LONGPOLL_TIMEOUT_MS: u64 = 25_000;
const LONGPOLL_FALLBACK_RETRY_INTERVAL: Duration = Duration::from_secs(60);
/// A pool that refuses the worker name will refuse it again; ask rarely.
const WORKER_REFUSED_RETRY_INTERVAL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub struct V2MinerConfig {
    pub pool_url: String,
    pub worker_id: String,
    /// Text for the coinbase of a block found on our jobs; empty for none.
    pub message: String,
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
    stop_notify: Notify,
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
        self.stop_notify.notify_waiters();
    }

    pub fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }

    async fn stopped(&self) {
        loop {
            let notified = self.stop_notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.is_stopped() {
                return;
            }
            notified.await;
        }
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

/// True when `candidate` is strictly tighter (numerically smaller) than `current`.
fn is_tighter_target(candidate: &[u8; 32], current: &[u8; 32]) -> bool {
    candidate.iter().rev().cmp(current.iter().rev()).is_lt()
}

pub fn after_submit(
    is_block: bool,
    current_share_target: &[u8; 32],
    result: &Submission,
) -> AfterSubmit {
    if result.accepted && result.block_found {
        // This job's block joined the chain; any remaining hits in the batch
        // are for the old height.
        return AfterSubmit {
            refetch: true,
            stop: true,
        };
    }
    if result.accepted {
        // If vardiff tightened the worker's share target on this accepted share,
        // fetch a fresh job immediately so we stop mining against the stale
        // easier target. When a share meets the network target without
        // block_found (e.g. held by the pool for the real-time target), stop
        // sending remaining hits from this batch, but do not interrupt
        // long-poll to refetch the same height unless share_target tightened.
        let tightened = result
            .share_target
            .as_ref()
            .is_some_and(|next| is_tighter_target(next, current_share_target));
        return AfterSubmit {
            refetch: tightened,
            stop: is_block,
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
    tokio::select! {
        biased;
        _ = control.stopped() => true,
        _ = tokio::time::sleep(duration) => control.is_stopped(),
    }
}

enum SleepOutcome {
    Elapsed,
    RefreshRequested,
    Stopped,
}

async fn sleep_or_interrupt(
    duration: Duration,
    control: &V2RunControl,
    refresh_notify: &Notify,
) -> SleepOutcome {
    tokio::select! {
        biased;
        _ = control.stopped() => SleepOutcome::Stopped,
        _ = refresh_notify.notified() => SleepOutcome::RefreshRequested,
        _ = tokio::time::sleep(duration) => {
            if control.is_stopped() {
                SleepOutcome::Stopped
            } else {
                SleepOutcome::Elapsed
            }
        }
    }
}

fn jittered_longpoll_timeout_ms(base_ms: u64) -> u64 {
    let spread = base_ms / 10;
    if spread == 0 {
        return base_ms;
    }
    let delta = rand::thread_rng().gen_range(0..=spread * 2);
    base_ms.saturating_sub(spread).saturating_add(delta)
}

struct WatcherGuard(Option<tokio::task::JoinHandle<()>>);

impl WatcherGuard {
    async fn shutdown(mut self) {
        if let Some(handle) = self.0.take() {
            handle.abort();
            let _ = handle.await;
        }
    }
}

impl Drop for WatcherGuard {
    fn drop(&mut self) {
        if let Some(handle) = self.0.take() {
            handle.abort();
        }
    }
}

fn drain_logs(log_rx: &mut mpsc::UnboundedReceiver<(LogSeverity, String)>, log: &Log) {
    while let Ok((severity, msg)) = log_rx.try_recv() {
        log.log_str(msg, severity);
    }
}

async fn wait_for_next_job(
    job_rx: &mut watch::Receiver<Option<NetworkJob>>,
    log_rx: &mut mpsc::UnboundedReceiver<(LogSeverity, String)>,
    log: &Log,
    control: &V2RunControl,
) -> bool {
    loop {
        tokio::select! {
            biased;
            _ = control.stopped() => return false,
            Some((severity, msg)) = log_rx.recv() => log.log_str(msg, severity),
            changed = job_rx.changed() => return changed.is_ok(),
        }
    }
}

/// What to tell a user who set a message, by whether the pool says the job
/// carries it. A pool older than messages says nothing about it.
fn message_notice(included: Option<bool>, max_bytes: Option<u64>) -> (LogSeverity, String) {
    match included {
        Some(true) => (
            LogSeverity::Info,
            "A block found on these jobs carries your message".to_string(),
        ),
        Some(false) => {
            let limit = max_bytes.map_or(String::new(), |max| format!(" (at most {max} bytes)"));
            (
                LogSeverity::Warn,
                format!("The pool did not take your message{limit}; mining without it"),
            )
        }
        None => (
            LogSeverity::Warn,
            "This pool does not support messages; mining without yours".to_string(),
        ),
    }
}

async fn job_watcher(
    pool: PoolClient,
    worker_id: String,
    poll_interval: Duration,
    job_tx: watch::Sender<Option<NetworkJob>>,
    refresh_notify: Arc<Notify>,
    control: Arc<V2RunControl>,
    log_tx: mpsc::UnboundedSender<(LogSeverity, String)>,
) {
    let mut pinned_chain_id: Option<[u8; 32]> = None;
    let mut last_tip: Option<String> = None;
    let mut last_prev_id: Option<[u8; 32]> = None;
    let mut longpoll_disabled_until: Option<Instant> = None;
    let mut force_immediate_poll = true;
    // What the user was last told about their message.
    let mut message_told: Option<Option<bool>> = None;

    loop {
        if control.is_stopped() || job_tx.is_closed() {
            break;
        }
        if let Some(until) = longpoll_disabled_until {
            if Instant::now() >= until {
                longpoll_disabled_until = None;
            }
        }
        let use_longpoll = !force_immediate_poll && longpoll_disabled_until.is_none();
        let started = Instant::now();

        let fetch_result = if use_longpoll {
            let timeout_ms = jittered_longpoll_timeout_ms(LONGPOLL_TIMEOUT_MS);
            let fut = pool.get_job_longpoll(
                &worker_id,
                last_tip.as_deref(),
                timeout_ms,
                pinned_chain_id.as_ref(),
            );
            tokio::select! {
                biased;
                _ = control.stopped() => break,
                _ = refresh_notify.notified() => {
                    force_immediate_poll = true;
                    continue;
                }
                res = fut => res,
            }
        } else {
            let fut = pool.pool_job(&worker_id, pinned_chain_id.as_ref());
            tokio::select! {
                biased;
                _ = control.stopped() => break,
                res = fut => res,
            }
        };

        match fetch_result {
            Ok(job) => {
                if pinned_chain_id.is_none() {
                    pinned_chain_id = Some(job.chain_id);
                    let _ = log_tx.send((
                        LogSeverity::Info,
                        format!("Connected to ChainID {}", hex::encode(job.chain_id)),
                    ));
                }
                if pool.has_message() && message_told != Some(job.message_included) {
                    message_told = Some(job.message_included);
                    let _ =
                        log_tx.send(message_notice(job.message_included, job.message_max_bytes));
                }
                let new_tip =
                    (!job.prev_block_hash.is_empty()).then(|| job.prev_block_hash.clone());
                let new_prev_id: [u8; 32] = job.prev_id().try_into().unwrap_or([0u8; 32]);
                let tip_changed = match (&last_tip, &new_tip) {
                    (Some(old), Some(new)) => old != new,
                    _ => last_prev_id != Some(new_prev_id),
                };
                last_tip = new_tip;
                last_prev_id = Some(new_prev_id);
                if job_tx.send(Some(job)).is_err() {
                    break;
                }
                force_immediate_poll = false;

                // In fallback polling mode, or when a server/proxy ignores longpoll=1
                // (or is busy) and returns the same tip immediately, pace by poll_interval.
                let rapid_same_tip = use_longpoll
                    && !tip_changed
                    && started.elapsed() < poll_interval.min(Duration::from_secs(1));
                if longpoll_disabled_until.is_some() || rapid_same_tip {
                    match sleep_or_interrupt(poll_interval, &control, &refresh_notify).await {
                        SleepOutcome::Stopped => break,
                        SleepOutcome::RefreshRequested => force_immediate_poll = true,
                        SleepOutcome::Elapsed => {}
                    }
                }
            }
            Err(err) => {
                if let Some(lp_err) = err.downcast_ref::<LongPollUnsupportedError>() {
                    let _ = log_tx.send((
                        LogSeverity::Warn,
                        format!(
                            "pool long-poll unavailable (HTTP {}); falling back to {}s polling",
                            lp_err.status.as_u16(),
                            poll_interval.as_secs()
                        ),
                    ));
                    longpoll_disabled_until =
                        Some(Instant::now() + LONGPOLL_FALLBACK_RETRY_INTERVAL);
                    force_immediate_poll = false;
                    match sleep_or_interrupt(poll_interval, &control, &refresh_notify).await {
                        SleepOutcome::Stopped => break,
                        SleepOutcome::RefreshRequested => force_immediate_poll = true,
                        SleepOutcome::Elapsed => {}
                    }
                } else if let Some(rl) = err.downcast_ref::<RateLimitedError>() {
                    let _ = log_tx.send((
                        LogSeverity::Warn,
                        format!(
                            "pool rate limited (HTTP 429); waiting {}s before fetching next job",
                            rl.retry_after.as_secs()
                        ),
                    ));
                    if sleep_or_stop(rl.retry_after, &control).await {
                        break;
                    }
                } else {
                    let _ = log_tx.send((
                        LogSeverity::Error,
                        format!("cannot get a mining job: {err:#}"),
                    ));
                    let wait = job_error_retry_wait(&err, poll_interval);
                    match sleep_or_interrupt(wait, &control, &refresh_notify).await {
                        SleepOutcome::Stopped => break,
                        SleepOutcome::RefreshRequested => force_immediate_poll = true,
                        SleepOutcome::Elapsed => {}
                    }
                }
            }
        }
    }
}

/// How long to wait after a failed job request before asking again.
fn job_error_retry_wait(err: &eyre::Report, poll_interval: Duration) -> Duration {
    if err.downcast_ref::<WorkerRefusedError>().is_some() {
        poll_interval.max(WORKER_REFUSED_RETRY_INTERVAL)
    } else {
        poll_interval
    }
}

enum RetryWait {
    Ready,
    TipAdvanced,
    Stopped,
}

enum SubmitOutcome {
    Submitted(Submission),
    TipAdvanced,
    Failed,
    Stopped,
}

async fn wait_retry_or_tip_advance(
    duration: Duration,
    current_job: &NetworkJob,
    job_rx: &mut watch::Receiver<Option<NetworkJob>>,
    control: &V2RunControl,
) -> RetryWait {
    let deadline = tokio::time::Instant::now() + duration;
    loop {
        if control.is_stopped() {
            return RetryWait::Stopped;
        }
        if job_rx.borrow().as_ref().is_some_and(|next| {
            next.height != current_job.height || next.prev_id() != current_job.prev_id()
        }) {
            return RetryWait::TipAdvanced;
        }
        tokio::select! {
            biased;
            _ = control.stopped() => return RetryWait::Stopped,
            changed = job_rx.changed() => {
                if changed.is_err() {
                    return RetryWait::Stopped;
                }
            }
            _ = tokio::time::sleep_until(deadline) => {
                return if control.is_stopped() {
                    RetryWait::Stopped
                } else {
                    RetryWait::Ready
                };
            }
        }
    }
}

async fn submit_with_retry(
    pool: &PoolClient,
    job: &NetworkJob,
    nonce: u64,
    log: &Log,
    control: &V2RunControl,
    job_rx: &mut watch::Receiver<Option<NetworkJob>>,
) -> SubmitOutcome {
    for attempt in 0..=MAX_SUBMIT_429_RETRIES {
        if control.is_stopped() {
            return SubmitOutcome::Stopped;
        }
        match pool.submit(job, nonce).await {
            Ok(result) => return SubmitOutcome::Submitted(result),
            Err(err) => {
                if let Some(rl) = err.downcast_ref::<RateLimitedError>() {
                    log.warn(format!(
                        "pool rate limited on share submit (HTTP 429); retrying in {}s",
                        rl.retry_after.as_secs()
                    ));
                    if attempt == MAX_SUBMIT_429_RETRIES {
                        return SubmitOutcome::Failed;
                    }
                    match wait_retry_or_tip_advance(rl.retry_after, job, job_rx, control).await {
                        RetryWait::Ready => {}
                        RetryWait::TipAdvanced => return SubmitOutcome::TipAdvanced,
                        RetryWait::Stopped => return SubmitOutcome::Stopped,
                    }
                } else {
                    log.error(format!("share submit failed: {err:#}"));
                    return SubmitOutcome::Failed;
                }
            }
        }
    }
    SubmitOutcome::Failed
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
    if let Some(warning) = crate::v2_rpc::shortened_warning(&config.message) {
        log.warn(warning);
    }
    let pool = PoolClient::new(&config.pool_url)?.with_message(&config.message);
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
    let mut held_block_logged_height: Option<u64> = None;

    let (job_tx, mut job_rx) = watch::channel::<Option<NetworkJob>>(None);
    let (log_tx, mut log_rx) = mpsc::unbounded_channel::<(LogSeverity, String)>();
    let refresh_notify = Arc::new(Notify::new());
    let watcher_guard = WatcherGuard(Some(tokio::spawn(job_watcher(
        pool.clone(),
        config.worker_id.clone(),
        config.poll_interval,
        job_tx,
        Arc::clone(&refresh_notify),
        Arc::clone(&control),
        log_tx,
    ))));

    'jobs: loop {
        if control.is_stopped() {
            break 'jobs;
        }
        drain_logs(&mut log_rx, log);
        let job = loop {
            if let Some(job) = job_rx.borrow_and_update().clone() {
                break job;
            }
            if !wait_for_next_job(&mut job_rx, &mut log_rx, log, &control).await {
                break 'jobs;
            }
        };
        stats.jobs += 1;
        control.sync_from(&stats);
        let (base, space) = job.nonce_space();
        let mut offset = 0u64;
        loop {
            if control.is_stopped() {
                break 'jobs;
            }
            drain_logs(&mut log_rx, log);
            if job_rx.has_changed().unwrap_or(false) {
                continue 'jobs;
            }
            let count = batch.min(space - offset.min(space));
            if count < batch {
                log.warn("job nonce space exhausted; fetching a new job");
                refresh_notify.notify_one();
                if !wait_for_next_job(&mut job_rx, &mut log_rx, log, &control).await {
                    break 'jobs;
                }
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
                log.info(format!(
                    "Hashrate {:.3} MH/s (shares: {} accepted, {} rejected, {} blocks)",
                    rate / 1e6,
                    stats.shares_accepted,
                    stats.shares_rejected,
                    stats.blocks
                ));
                report_at = Instant::now();
                report_hashes = 0;
            }
            let mut refetch = false;
            for nonce in hits {
                if control.is_stopped() {
                    break 'jobs;
                }
                let is_block = job.is_block(nonce);
                if refetch && !is_block {
                    // Blocks come first; once the job is known stale, the
                    // remaining plain shares would only be rejected.
                    break;
                }
                let result =
                    match submit_with_retry(&pool, &job, nonce, log, &control, &mut job_rx).await {
                        SubmitOutcome::Submitted(result) => result,
                        SubmitOutcome::TipAdvanced => continue 'jobs,
                        SubmitOutcome::Stopped => break 'jobs,
                        SubmitOutcome::Failed => {
                            refetch = true;
                            break;
                        }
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
                    // and released later, so log once per height rather than
                    // spamming identical lines on every share.
                    if held_block_logged_height != Some(job.height) {
                        held_block_logged_height = Some(job.height);
                        log.info(format!(
                            "Share accepted at height {} (meets network target; waiting for pool/real-time target)",
                            job.height
                        ));
                    }
                } else if !result.accepted {
                    log.error(format!(
                        "pool rejected nonce {nonce:#018x} for height {}: {}",
                        job.height, result.reason
                    ));
                }
                control.sync_from(&stats);
                let next = after_submit(is_block, &job.search.target, &result);
                refetch |= next.refetch;
                if next.stop {
                    break;
                }
            }
            if let Some(max) = config.max_blocks {
                if stats.blocks >= max {
                    break 'jobs;
                }
            }
            if job_rx.has_changed().unwrap_or(false) {
                continue 'jobs;
            }
            if refetch {
                refresh_notify.notify_one();
                if !wait_for_next_job(&mut job_rx, &mut log_rx, log, &control).await {
                    break 'jobs;
                }
                continue 'jobs;
            }
        }
    }

    watcher_guard.shutdown().await;
    drain_logs(&mut log_rx, log);
    Ok(stats)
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
            prev_block_hash: String::new(),
            message_included: None,
            message_max_bytes: None,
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

    #[test]
    fn a_user_with_a_message_is_told_what_became_of_it() {
        let (severity, text) = message_notice(Some(true), Some(1024));
        assert!(severity == LogSeverity::Info && text.contains("carries your message"));
        let (severity, text) = message_notice(Some(false), Some(1024));
        assert!(severity == LogSeverity::Warn && text.contains("(at most 1024 bytes)"));
        let (severity, text) = message_notice(Some(false), None);
        assert!(severity == LogSeverity::Warn && !text.contains("at most"));
        let (severity, text) = message_notice(None, None);
        assert!(severity == LogSeverity::Warn && text.contains("does not support messages"));
    }

    /// Everything the job watcher logs while it fetches a few jobs from a pool
    /// that knows nothing of messages.
    async fn logs_from_a_pool_without_messages(message: &str) -> Vec<String> {
        let worker = "txpi1pqqqq.rig1".to_string();
        let (pool_url, requests) = start_scripted_pool(false, worker.clone()).await;
        let (job_tx, _job_rx) = watch::channel(None);
        let (log_tx, mut log_rx) = mpsc::unbounded_channel();
        let control = Arc::new(V2RunControl::new());
        let watcher = tokio::spawn(job_watcher(
            PoolClient::new(&pool_url).unwrap().with_message(message),
            worker,
            Duration::from_millis(10),
            job_tx,
            Arc::new(Notify::new()),
            Arc::clone(&control),
            log_tx,
        ));
        while requests.lock().unwrap().len() < 4 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        control.request_stop();
        watcher.await.unwrap();
        let mut logs = Vec::new();
        while let Ok((_, text)) = log_rx.try_recv() {
            logs.push(text);
        }
        logs
    }

    #[tokio::test]
    async fn a_pool_that_ignores_messages_is_reported_once() {
        let about = |logs: Vec<String>| logs.iter().filter(|l| l.contains("messages")).count();
        assert_eq!(about(logs_from_a_pool_without_messages("hello").await), 1);
        assert_eq!(about(logs_from_a_pool_without_messages("").await), 0);
    }

    #[tokio::test]
    async fn mining_goes_on_with_a_message_that_is_too_long() {
        let worker = "txpi1pqqqq.rig1".to_string();
        let (pool_url, requests) = start_scripted_pool(false, worker.clone()).await;
        let config = V2MinerConfig {
            pool_url,
            worker_id: worker,
            message: "x".repeat(1030),
            poll_interval: Duration::from_secs(3),
            max_blocks: Some(1),
            max_shares_per_batch: 4,
            report_interval: Duration::from_secs(10),
        };
        let stats = run(config, Box::new(CpuSearcher::new(2)), &Log::new())
            .await
            .unwrap();
        assert_eq!(stats.blocks, 1);
        let sent = format!("message={}", "x".repeat(1024));
        assert!(requests
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, path, _)| path.starts_with("/pool/jobs"))
            .all(|(_, path, _)| path.ends_with(&sent)));
    }

    #[tokio::test]
    async fn lotus_mining_loop_uses_http_pool_and_never_calls_getrawunsolvedblock() {
        let worker = "txpi1pqqqq.rig1".to_string();
        let (pool_url, requests) = start_scripted_pool(false, worker.clone()).await;
        let config = V2MinerConfig {
            pool_url,
            worker_id: worker.clone(),
            message: String::new(),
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
            message: String::new(),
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
        let current = target(4);
        let rejected = |reason: &str| Submission {
            accepted: false,
            block_found: false,
            reason: reason.to_string(),
            share_target: None,
        };
        let next = after_submit(false, &current, &rejected("high-hash"));
        assert!(next.refetch && !next.stop);
        assert!(after_submit(false, &current, &rejected("job-not-found")).refetch);
        assert!(after_submit(true, &current, &rejected("duplicate")).refetch);
        assert!(!after_submit(false, &current, &rejected("duplicate")).refetch);
        let accepted = Submission {
            accepted: true,
            block_found: false,
            reason: String::new(),
            share_target: None,
        };
        assert_eq!(
            after_submit(false, &current, &accepted),
            AfterSubmit {
                refetch: false,
                stop: false
            }
        );
        // Unchanged or looser share_target keeps mining the current job.
        let same_target = Submission {
            share_target: Some(current),
            ..accepted.clone()
        };
        assert_eq!(
            after_submit(false, &current, &same_target),
            AfterSubmit {
                refetch: false,
                stop: false
            }
        );
        let looser_target = Submission {
            share_target: Some(target(2)),
            ..accepted.clone()
        };
        assert_eq!(
            after_submit(false, &current, &looser_target),
            AfterSubmit {
                refetch: false,
                stop: false
            }
        );
        // Strictly tighter share_target triggers an immediate job refetch.
        let tighter_target = Submission {
            share_target: Some(target(6)),
            ..accepted.clone()
        };
        assert_eq!(
            after_submit(false, &current, &tighter_target),
            AfterSubmit {
                refetch: true,
                stop: false
            }
        );
        // A held block (accepted, meets network target, block_found == false)
        // stops submitting remaining hits in the batch without interrupting
        // long-poll to refetch the same height.
        assert_eq!(
            after_submit(true, &current, &accepted),
            AfterSubmit {
                refetch: false,
                stop: true
            }
        );
        // If vardiff also tightened on that held-block share, refetch immediately.
        assert_eq!(
            after_submit(true, &current, &tighter_target),
            AfterSubmit {
                refetch: true,
                stop: true
            }
        );
        let found = Submission {
            block_found: true,
            ..accepted
        };
        assert_eq!(
            after_submit(false, &current, &found),
            AfterSubmit {
                refetch: true,
                stop: true
            }
        );
    }

    fn mock_job_json(worker: &str, job_id: &str, height: u64, prev_byte: u8, bits: u32) -> String {
        let mut header = [0u8; HEADER_LEN];
        header[..32].copy_from_slice(&[prev_byte; 32]);
        header[32..36].copy_from_slice(&bits.to_le_bytes());
        header[36..42].copy_from_slice(&1_800_000_000u64.to_le_bytes()[..6]);
        header[NONCE_OFFSET..NONCE_OFFSET + 8]
            .copy_from_slice(&(1u64 << POOL_NONCE_BITS).to_le_bytes());
        header[50..54].copy_from_slice(&2u32.to_le_bytes());
        header[54..62].copy_from_slice(&400u64.to_le_bytes());
        header[62..70].copy_from_slice(&height.to_le_bytes());
        let body_hash = crate::v2_header::hashes(&header, &[0; 32]).unwrap().0;
        let network = target_to_rpc_hex(&decode_compact(bits).unwrap());
        let prev_hex = hex::encode([prev_byte; 32]);
        json!({
            "job_id": job_id,
            "protocol": 1,
            "worker_id": worker,
            "height": height,
            "prev_block_hash": prev_hex,
            "header_hex": hex::encode(header),
            "body_hash": hex::encode(body_hash),
            "chain_id": "00".repeat(32),
            "bits": format!("{bits:08x}"),
            "nonce_prefix": 1,
            "share_target": network,
            "network_target": network,
        })
        .to_string()
    }

    struct TipTrackingSearcher {
        inner: CpuSearcher,
        batch: u64,
        tip1_prev: [u8; 32],
        tip1_pushed: Arc<AtomicBool>,
        tip1_batches_after_push: Arc<AtomicU64>,
        on_first_tip1_batch: Option<Arc<Notify>>,
    }

    impl NonceSearcher for TipTrackingSearcher {
        fn name(&self) -> String {
            "tip-tracking-cpu".to_string()
        }

        fn preferred_batch(&self) -> u64 {
            self.batch
        }

        fn search(&mut self, job: &SearchJob, start: u64, count: u64) -> Result<Vec<u64>> {
            self.inner.search(job, start, count)
        }

        fn search_capped(
            &mut self,
            job: &SearchJob,
            start: u64,
            count: u64,
        ) -> Result<(Vec<u64>, bool)> {
            let is_tip1 = job.header[..32] == self.tip1_prev;
            if is_tip1 && self.tip1_pushed.load(Ordering::Acquire) {
                self.tip1_batches_after_push.fetch_add(1, Ordering::Relaxed);
            }
            let res = self.inner.search_capped(job, start, count);
            if is_tip1 {
                // Slow down slightly so the watcher task has a clear window to
                // deliver tip 2 while at most one batch is in flight.
                std::thread::sleep(Duration::from_millis(15));
                if let Some(notify) = self.on_first_tip1_batch.take() {
                    notify.notify_one();
                }
            }
            res
        }
    }

    #[tokio::test]
    async fn longpoll_pushes_new_tip_and_switches_miner_within_one_batch() {
        let worker = "txpi1pqqqq.rig1".to_string();
        let tip1_hash = "aa".repeat(32);
        let tip1_body = mock_job_json(&worker, "10", 5, 0xaa, 0x1d00_ffff);
        let tip2_body = mock_job_json(&worker, "11", 6, 0xbb, 0x207f_ffff);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
        let rec = Arc::clone(&requests);
        let tip1_started = Arc::new(Notify::new());
        let tip1_started_srv = Arc::clone(&tip1_started);
        let tip2_pushed = Arc::new(AtomicBool::new(false));
        let tip2_pushed_srv = Arc::clone(&tip2_pushed);

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let rec = Arc::clone(&rec);
                let tip1_started = Arc::clone(&tip1_started_srv);
                let tip2_pushed = Arc::clone(&tip2_pushed_srv);
                let tip1_body = tip1_body.clone();
                let tip2_body = tip2_body.clone();
                tokio::spawn(async move {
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
                        return;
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

                    let resp_body = if path.starts_with("/pool/jobs") {
                        if path.contains("longpoll=1") {
                            if !tip2_pushed.load(Ordering::Acquire) {
                                tip1_started.notified().await;
                                tip2_pushed.store(true, Ordering::Release);
                                tip2_body
                            } else {
                                // Subsequent long-poll for tip 2: sleep until aborted.
                                tokio::time::sleep(Duration::from_secs(30)).await;
                                tip2_body
                            }
                        } else {
                            tip1_body
                        }
                    } else if path == "/pool/submit" {
                        json!({"accepted": true, "block_found": true, "reason": "accepted"})
                            .to_string()
                    } else {
                        r#"{"error":"not-found"}"#.to_string()
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let tip1_batches_after_push = Arc::new(AtomicU64::new(0));
        let searcher = TipTrackingSearcher {
            inner: CpuSearcher::new(2),
            batch: 64,
            tip1_prev: [0xaa; 32],
            tip1_pushed: Arc::clone(&tip2_pushed),
            tip1_batches_after_push: Arc::clone(&tip1_batches_after_push),
            on_first_tip1_batch: Some(tip1_started),
        };
        let config = V2MinerConfig {
            pool_url: format!("http://{addr}"),
            worker_id: worker.clone(),
            message: String::new(),
            // Very large poll_interval so standard polling cannot fire in this test.
            poll_interval: Duration::from_secs(60),
            max_blocks: Some(1),
            max_shares_per_batch: 4,
            report_interval: Duration::from_secs(60),
        };
        let log = Log::new();
        let started = Instant::now();
        let stats = tokio::time::timeout(
            Duration::from_secs(5),
            run(config, Box::new(searcher), &log),
        )
        .await
        .expect("miner did not switch to long-polled tip in time")
        .unwrap();

        assert_eq!(stats.blocks, 1);
        assert!(stats.jobs >= 2);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "switched too slowly: {:?}",
            started.elapsed()
        );
        assert!(
            tip1_batches_after_push.load(Ordering::Relaxed) <= 1,
            "miner ran {} extra batches on stale tip after push",
            tip1_batches_after_push.load(Ordering::Relaxed)
        );

        let recorded = requests.lock().unwrap();
        assert!(
            recorded.iter().any(|(m, p, _)| {
                m == "GET"
                    && p.starts_with(&format!("/pool/jobs?worker={worker}&longpoll=1"))
                    && p.contains(&format!("since_tip={tip1_hash}"))
            }),
            "expected longpoll=1 with since_tip={}, got: {:?}",
            tip1_hash,
            recorded
        );
        assert!(
            recorded.iter().any(|(m, p, b)| m == "POST"
                && p == "/pool/submit"
                && b.contains(r#""job_id":"11""#)),
            "expected submit for pushed job 11, got: {:?}",
            recorded
        );
    }

    #[tokio::test]
    async fn http_504_on_longpoll_falls_back_cleanly_to_polling() {
        let worker = "txpi1pqqqq.rig2".to_string();
        let tip1_body = mock_job_json(&worker, "20", 5, 0xcc, 0x1d00_ffff);
        let tip2_body = mock_job_json(&worker, "21", 6, 0xdd, 0x207f_ffff);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let rec = Arc::clone(&requests);
        let non_longpoll_count = Arc::new(AtomicU64::new(0));
        let non_lp_srv = Arc::clone(&non_longpoll_count);

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let rec = Arc::clone(&rec);
                let non_lp = Arc::clone(&non_lp_srv);
                let tip1_body = tip1_body.clone();
                let tip2_body = tip2_body.clone();
                tokio::spawn(async move {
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
                        return;
                    }
                    let end = header_end.unwrap_or(buf.len());
                    let head = String::from_utf8_lossy(&buf[..end]).to_string();
                    let mut parts = head.lines().next().unwrap_or_default().split_whitespace();
                    let method = parts.next().unwrap_or_default().to_string();
                    let path = parts.next().unwrap_or_default().to_string();
                    rec.lock().unwrap().push((method.clone(), path.clone()));

                    let (status, reason, resp_body) = if path.starts_with("/pool/jobs") {
                        if path.contains("longpoll=1") {
                            (
                                504,
                                "Gateway Timeout",
                                r#"{"error":"gateway timeout"}"#.to_string(),
                            )
                        } else {
                            let n = non_lp.fetch_add(1, Ordering::Relaxed);
                            if n == 0 {
                                (200, "OK", tip1_body)
                            } else {
                                (200, "OK", tip2_body)
                            }
                        }
                    } else if path == "/pool/submit" {
                        (
                            200,
                            "OK",
                            json!({"accepted": true, "block_found": true, "reason": "accepted"})
                                .to_string(),
                        )
                    } else {
                        (404, "Not Found", r#"{"error":"not-found"}"#.to_string())
                    };
                    let resp = format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let config = V2MinerConfig {
            pool_url: format!("http://{addr}"),
            worker_id: worker.clone(),
            message: String::new(),
            poll_interval: Duration::from_millis(100),
            max_blocks: Some(1),
            max_shares_per_batch: 4,
            report_interval: Duration::from_secs(60),
        };
        let log = Log::new();
        let searcher = Capped {
            inner: CpuSearcher::new(2),
            cap: 64,
            batch: 64,
            calls: 0,
        };
        let stats = tokio::time::timeout(
            Duration::from_secs(5),
            run(config, Box::new(searcher), &log),
        )
        .await
        .expect("miner did not fall back to polling after HTTP 504")
        .unwrap();

        assert_eq!(stats.blocks, 1);
        assert!(stats.jobs >= 2);

        let recorded = requests.lock().unwrap();
        let longpoll_calls = recorded
            .iter()
            .filter(|(m, p)| m == "GET" && p.contains("longpoll=1"))
            .count();
        let plain_job_calls = recorded
            .iter()
            .filter(|(m, p)| m == "GET" && p == &format!("/pool/jobs?worker={worker}"))
            .count();
        assert_eq!(
            longpoll_calls, 1,
            "expected 1 long-poll attempt before 504 fallback"
        );
        assert!(
            plain_job_calls >= 2,
            "expected initial + fallback standard polling calls, got {}",
            plain_job_calls
        );
    }

    #[tokio::test]
    async fn held_block_shares_do_not_refetch_or_spam_logs() {
        let worker = "txpi1pqqqq.rig3".to_string();
        let tip1_body = mock_job_json(&worker, "30", 100, 0x11, 0x207f_ffff);
        let tip2_body = mock_job_json(&worker, "31", 101, 0x22, 0x207f_ffff);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
        let rec = Arc::clone(&requests);
        let held_submits = Arc::new(AtomicU64::new(0));
        let held_submits_srv = Arc::clone(&held_submits);
        let advance_tip = Arc::new(Notify::new());
        let advance_tip_srv = Arc::clone(&advance_tip);

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let rec = Arc::clone(&rec);
                let held_submits = Arc::clone(&held_submits_srv);
                let advance_tip = Arc::clone(&advance_tip_srv);
                let tip1_body = tip1_body.clone();
                let tip2_body = tip2_body.clone();
                tokio::spawn(async move {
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
                        return;
                    }
                    let end = header_end.unwrap_or(buf.len());
                    let head = String::from_utf8_lossy(&buf[..end]).to_string();
                    let body = String::from_utf8_lossy(&buf[end..]).to_string();
                    let mut parts = head.lines().next().unwrap_or_default().split_whitespace();
                    let method = parts.next().unwrap_or_default().to_string();
                    let path = parts.next().unwrap_or_default().to_string();
                    rec.lock()
                        .unwrap()
                        .push((method.clone(), path.clone(), body.clone()));

                    let resp_body = if path.starts_with("/pool/jobs") {
                        if path.contains("longpoll=1") {
                            if held_submits.load(Ordering::Acquire) < 3 {
                                advance_tip.notified().await;
                            }
                            tip2_body
                        } else {
                            tip1_body
                        }
                    } else if path == "/pool/submit" {
                        if body.contains(r#""job_id":"30""#) {
                            let n = held_submits.fetch_add(1, Ordering::AcqRel) + 1;
                            if n >= 3 {
                                advance_tip.notify_waiters();
                            }
                            json!({"accepted": true, "block_found": false, "reason": "accepted"})
                                .to_string()
                        } else {
                            json!({"accepted": true, "block_found": true, "reason": "accepted"})
                                .to_string()
                        }
                    } else {
                        r#"{"error":"not-found"}"#.to_string()
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{resp_body}",
                        resp_body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                });
            }
        });

        let config = V2MinerConfig {
            pool_url: format!("http://{addr}"),
            worker_id: worker.clone(),
            message: String::new(),
            poll_interval: Duration::from_secs(60),
            max_blocks: Some(1),
            max_shares_per_batch: 4,
            report_interval: Duration::from_secs(60),
        };
        let log = Log::new();
        let searcher = Capped {
            inner: CpuSearcher::new(2),
            cap: 64,
            batch: 64,
            calls: 0,
        };
        let stats = tokio::time::timeout(
            Duration::from_secs(5),
            run(config, Box::new(searcher), &log),
        )
        .await
        .expect("miner timed out waiting for tip advance after held blocks")
        .unwrap();

        assert_eq!(stats.blocks, 1);
        assert!(
            stats.shares_accepted >= 4,
            "expected >= 3 held shares + 1 block share, got {}",
            stats.shares_accepted
        );

        let recorded = requests.lock().unwrap();
        let plain_job_calls = recorded
            .iter()
            .filter(|(m, p, _)| m == "GET" && p == &format!("/pool/jobs?worker={worker}"))
            .count();
        assert_eq!(
            plain_job_calls, 1,
            "held-block shares should not trigger non-longpoll /pool/jobs refetches; got {:?}",
            recorded
        );

        let logs = log.get_logs_and_clear();
        let held_log_lines = logs
            .iter()
            .filter(|entry| {
                entry
                    .to_string()
                    .contains("Share accepted at height 100 (meets network target")
            })
            .count();
        assert_eq!(
            held_log_lines, 1,
            "expected held-block message once for height 100, got {held_log_lines}"
        );
    }

    #[tokio::test]
    async fn http_429_submit_drops_stale_share_when_tip_advances() {
        let worker = "txpi1pqqqq.rig4".to_string();
        let tip1_body = mock_job_json(&worker, "40", 200, 0x33, 0x207f_ffff);
        let tip2_body = mock_job_json(&worker, "41", 201, 0x44, 0x207f_ffff);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
        let rec = Arc::clone(&requests);
        let submit_429_hit = Arc::new(Notify::new());
        let submit_429_hit_srv = Arc::clone(&submit_429_hit);

        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let rec = Arc::clone(&rec);
                let submit_429_hit = Arc::clone(&submit_429_hit_srv);
                let tip1_body = tip1_body.clone();
                let tip2_body = tip2_body.clone();
                tokio::spawn(async move {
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
                        return;
                    }
                    let end = header_end.unwrap_or(buf.len());
                    let head = String::from_utf8_lossy(&buf[..end]).to_string();
                    let body = String::from_utf8_lossy(&buf[end..]).to_string();
                    let mut parts = head.lines().next().unwrap_or_default().split_whitespace();
                    let method = parts.next().unwrap_or_default().to_string();
                    let path = parts.next().unwrap_or_default().to_string();
                    rec.lock()
                        .unwrap()
                        .push((method.clone(), path.clone(), body.clone()));

                    let (status, reason, extra, resp_body) = if path.starts_with("/pool/jobs") {
                        if path.contains("longpoll=1") {
                            submit_429_hit.notified().await;
                            tokio::time::sleep(Duration::from_millis(50)).await;
                            (200, "OK", "", tip2_body)
                        } else {
                            (200, "OK", "", tip1_body)
                        }
                    } else if path == "/pool/submit" {
                        if body.contains(r#""job_id":"40""#) {
                            submit_429_hit.notify_waiters();
                            (
                                429,
                                "Too Many Requests",
                                "Retry-After: 30\r\n",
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
                });
            }
        });

        let config = V2MinerConfig {
            pool_url: format!("http://{addr}"),
            worker_id: worker,
            message: String::new(),
            poll_interval: Duration::from_secs(60),
            max_blocks: Some(1),
            max_shares_per_batch: 4,
            report_interval: Duration::from_secs(60),
        };
        let log = Log::new();
        let searcher = Capped {
            inner: CpuSearcher::new(2),
            cap: 64,
            batch: 64,
            calls: 0,
        };
        let started = Instant::now();
        let stats = tokio::time::timeout(
            Duration::from_secs(5),
            run(config, Box::new(searcher), &log),
        )
        .await
        .expect("miner should wake up immediately when tip advances during 429 backoff")
        .unwrap();

        assert_eq!(stats.blocks, 1);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "waited too long during 429 backoff: {:?}",
            started.elapsed()
        );
        let recorded = requests.lock().unwrap();
        let job40_submits = recorded
            .iter()
            .filter(|(m, p, b)| {
                m == "POST" && p == "/pool/submit" && b.contains(r#""job_id":"40""#)
            })
            .count();
        assert_eq!(
            job40_submits, 1,
            "stale job 40 share should not be retried after tip advanced; got {:?}",
            recorded
        );
    }

    #[test]
    fn a_refused_worker_is_retried_slowly() {
        let poll = Duration::from_secs(3);
        let refused: eyre::Report = WorkerRefusedError {
            status: reqwest::StatusCode::NOT_FOUND,
            worker: "xpi1zcode.miner".to_string(),
            detail: None,
        }
        .into();
        assert_eq!(
            job_error_retry_wait(&refused, poll),
            WORKER_REFUSED_RETRY_INTERVAL
        );
        assert_eq!(
            job_error_retry_wait(&refused, Duration::from_secs(300)),
            Duration::from_secs(300)
        );
        assert_eq!(
            job_error_retry_wait(&eyre::eyre!("connection reset"), poll),
            poll
        );
    }
}
