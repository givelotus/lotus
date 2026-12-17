//! Offline genesis nonce grind.
//!
//! A genesis block has no parent and no network to ask for work. Its id need
//! not meet the block's own target: the chosen nonce is the one with the
//! lowest BlockID found by the deadline. This module searches a nonce range
//! of a fixed 134-byte header for that lowest id.
//!
//! The node prints the inputs (`lotus_v2_genesis_tests/mainnet_genesis_work`
//! in lotusd): the header with nonce 0 and its BodyHash. The BodyHash is the
//! same for every nonce, so the search needs nothing else.
//!
//! Each new lowest id is re-hashed on the CPU with the `blake3` crate (not
//! the OpenCL kernel) and then appended to a results file, flushed and
//! synced, before it is printed. A killed process loses no reported result.
//! The results file also records the next unsearched nonce at every progress
//! report, so a stopped search resumes from there with the best it had.

use std::{
    convert::TryInto,
    fs::{File, OpenOptions},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use eyre::{bail, eyre, Result, WrapErr};

use crate::v2_header::{id_to_display_hex, target_from_rpc_hex, work_and_id, HEADER_LEN};
use crate::v2_search::{NonceSearcher, SearchJob};

/// The header and BodyHash to grind; the header's own nonce is ignored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GenesisWork {
    pub header: [u8; HEADER_LEN],
    pub body_hash: [u8; 32],
}

impl GenesisWork {
    /// Hex as the node prints it: 268 hex digits of header, 64 of BodyHash.
    pub fn from_hex(header: &str, body_hash: &str) -> Result<Self> {
        let header: [u8; HEADER_LEN] = hex::decode(header.trim())
            .wrap_err("genesis header is not hex")?
            .try_into()
            .map_err(|b: Vec<u8>| {
                eyre!("genesis header must be {HEADER_LEN} bytes, got {}", b.len())
            })?;
        let body_hash: [u8; 32] = hex::decode(body_hash.trim())
            .wrap_err("genesis body hash is not hex")?
            .try_into()
            .map_err(|b: Vec<u8>| eyre!("genesis body hash must be 32 bytes, got {}", b.len()))?;
        Ok(Self { header, body_hash })
    }

    pub fn job(&self, target: [u8; 32]) -> SearchJob {
        SearchJob {
            header: self.header,
            body_hash: self.body_hash,
            target,
        }
    }

    /// The raw BlockID of `nonce`, on the CPU.
    pub fn block_id(&self, nonce: u64) -> [u8; 32] {
        work_and_id(&self.job([0; 32]).with_nonce(nonce), &self.body_hash).1
    }

    /// The first line of a results file, naming the work it belongs to.
    fn results_heading(&self) -> String {
        format!(
            "# genesis header {} body {}",
            hex::encode(self.header_without_nonce()),
            hex::encode(self.body_hash)
        )
    }

    fn header_without_nonce(&self) -> [u8; HEADER_LEN] {
        self.job([0; 32]).with_nonce(0)
    }
}

/// `a < b` as little-endian 256-bit numbers.
pub fn id_lower(a: &[u8; 32], b: &[u8; 32]) -> bool {
    a.iter().rev().cmp(b.iter().rev()).is_lt()
}

/// A nonce and its raw BlockID.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Best {
    pub nonce: u64,
    pub id: [u8; 32],
}

impl Best {
    /// `nonce id`: the nonce in decimal (as `LOTUS_GENESIS_NONCE` takes it)
    /// and the id as the node prints it (byte-reversed hex).
    pub fn line(&self) -> String {
        format!("{} {}", self.nonce, id_to_display_hex(&self.id))
    }
}

/// Parse a nonce in decimal or `0x` hexadecimal.
pub fn parse_nonce(text: &str) -> Result<u64> {
    let text = text.trim();
    match text.strip_prefix("0x") {
        Some(hex) => u64::from_str_radix(hex, 16),
        None => text.parse(),
    }
    .map_err(|_| eyre!("{text:?} is not a 64-bit nonce (decimal or 0x hex)"))
}

/// Parse a stop target written as the node writes targets: a 64-digit
/// big-endian number (most significant digit first), e.g.
/// `00000000ffff0000000000000000000000000000000000000000000000000000`.
pub fn parse_target_number(text: &str) -> Result<[u8; 32]> {
    target_from_rpc_hex(text.trim())
}

#[derive(Debug, Clone)]
pub struct GrindConfig {
    pub start: u64,
    /// Nonces to search from `start`, at least 1.
    pub count: u64,
    /// Stop once the best id is at or below this raw target.
    pub stop_target: Option<[u8; 32]>,
    pub report_interval: Duration,
}

impl GrindConfig {
    pub fn check(&self) -> Result<()> {
        if self.count == 0 {
            bail!("the nonce count must be at least 1");
        }
        if self.start.checked_add(self.count - 1).is_none() {
            bail!(
                "start nonce {} plus count {} runs past the largest nonce",
                self.start,
                self.count
            );
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Progress {
    /// Nonces searched since the grind started.
    pub hashed: u64,
    /// The first nonce not yet searched, or None when the range is done.
    pub next: Option<u64>,
    /// Nonces left in the range.
    pub remaining: u64,
    /// Nonces per second since the previous report.
    pub rate: f64,
    pub best: Option<Best>,
}

/// Where a grind reports to.
pub trait GrindSink {
    /// A new lowest id, already re-hashed on the CPU. Must be durable when
    /// this returns.
    fn best(&mut self, best: &Best) -> Result<()>;
    fn progress(&mut self, progress: &Progress) -> Result<()>;
}

#[derive(Debug, Clone, PartialEq)]
pub struct GrindOutcome {
    pub best: Option<Best>,
    pub hashed: u64,
    /// The first nonce not searched, None when the whole range was.
    pub next: Option<u64>,
    pub reached_stop_target: bool,
    pub seconds: f64,
}

/// The lowest id in `count` nonces from `start` that is at or below `bound`,
/// exactly: when the searcher drops hits because its buffer filled, the
/// batch is searched again below the lowest hit it did report, until a pass
/// reports every hit.
pub fn lowest_in(
    searcher: &mut dyn NonceSearcher,
    work: &GenesisWork,
    start: u64,
    count: u64,
    bound: Option<[u8; 32]>,
) -> Result<Option<Best>> {
    let mut target = bound.unwrap_or([0xff; 32]);
    loop {
        let (hits, overflowed) = searcher.search_capped(&work.job(target), start, count)?;
        let lowest = hits
            .into_iter()
            .map(|nonce| Best {
                nonce,
                id: work.block_id(nonce),
            })
            .min_by(|a, b| a.id.iter().rev().cmp(b.id.iter().rev()));
        match lowest {
            None if overflowed => bail!("searcher dropped hits but reported none"),
            None => return Ok(None),
            Some(best) if !overflowed => return Ok(Some(best)),
            Some(best) => {
                if best.id == target {
                    // Every reported hit equals the target, so only one id
                    // value is left and it is the lowest.
                    return Ok(Some(best));
                }
                target = best.id;
            }
        }
    }
}

/// Search the configured range for the lowest id below `best` (a result
/// carried over from an earlier run). Full batches go to `searcher`; a tail
/// shorter than its batch goes to `tail` (the CPU searcher).
pub fn grind(
    searcher: &mut dyn NonceSearcher,
    tail: &mut dyn NonceSearcher,
    work: &GenesisWork,
    config: &GrindConfig,
    mut best: Option<Best>,
    sink: &mut dyn GrindSink,
) -> Result<GrindOutcome> {
    config.check()?;
    let batch = searcher.preferred_batch().max(1);
    let started = Instant::now();
    let mut report_at = Instant::now();
    let mut report_hashed = 0u64;
    let mut hashed = 0u64;
    let mut next = config.start;
    let mut remaining = config.count;
    let meets_stop = |best: &Option<Best>| match (best, &config.stop_target) {
        (Some(best), Some(stop)) => !id_lower(stop, &best.id),
        _ => false,
    };
    let mut reached_stop_target = meets_stop(&best);
    while remaining > 0 && !reached_stop_target {
        let (device, count): (&mut dyn NonceSearcher, u64) = if remaining >= batch {
            (&mut *searcher, batch)
        } else {
            (&mut *tail, remaining)
        };
        let found = lowest_in(device, work, next, count, best.map(|b| b.id))?;
        if let Some(found) = found {
            if best.is_none_or(|b| id_lower(&found.id, &b.id)) {
                // Independent CPU re-hash of the exact header reported.
                let header = work.job([0; 32]).with_nonce(found.nonce);
                let (_, id) = work_and_id(&header, &work.body_hash);
                if id != found.id {
                    bail!("nonce {} failed its CPU re-hash", found.nonce);
                }
                best = Some(found);
                sink.best(&found)?;
                reached_stop_target = meets_stop(&best);
            }
        }
        hashed += count;
        report_hashed += count;
        remaining -= count;
        next = next.wrapping_add(count);
        if report_at.elapsed() >= config.report_interval || remaining == 0 || reached_stop_target {
            let elapsed = report_at.elapsed().as_secs_f64().max(1e-9);
            sink.progress(&Progress {
                hashed,
                next: (remaining > 0).then_some(next),
                remaining,
                rate: report_hashed as f64 / elapsed,
                best,
            })?;
            report_at = Instant::now();
            report_hashed = 0;
        }
    }
    Ok(GrindOutcome {
        best,
        hashed,
        next: (remaining > 0).then_some(next),
        reached_stop_target,
        seconds: started.elapsed().as_secs_f64(),
    })
}

/// A raw target that about 16 to 32 of `count` random ids meet.
pub fn agreement_target(count: u64) -> [u8; 32] {
    // Keep the low 256 - k bits set, where 2^k is about count / 32.
    let k = (64 - (count.max(32) / 32).leading_zeros()) as usize;
    let mut target = [0u8; 32];
    for bit in 0..256 - k {
        target[bit / 8] |= 1 << (bit % 8);
    }
    target
}

/// Compare two searchers on `count` nonces from `start` of this header, at
/// a target a few of them meet. Run before a long grind: it catches a
/// device that hashes wrongly or misses hits.
pub fn check_agreement(
    device: &mut dyn NonceSearcher,
    reference: &mut dyn NonceSearcher,
    work: &GenesisWork,
    start: u64,
    count: u64,
) -> Result<usize> {
    let job = work.job(agreement_target(count));
    let start = start.min(u64::MAX - (count - 1));
    let (got, overflowed) = device.search_capped(&job, start, count)?;
    let want = reference.search(&job, start, count)?;
    if overflowed || got != want {
        bail!(
            "{} and {} disagree on {count} nonces from {start}: {} vs {} hits",
            device.name(),
            reference.name(),
            got.len(),
            want.len()
        );
    }
    if want.is_empty() {
        bail!("agreement check found no hits to compare");
    }
    Ok(want.len())
}

/// Results file and stdout. Lines: a heading naming the header and body
/// hash, then `nonce id` for every new best and `# next N remaining M`
/// at every progress report.
pub struct ResultsFile {
    path: PathBuf,
    file: File,
    initial_start: u64,
}

impl ResultsFile {
    /// Open `path` for appending and return the best result it holds for
    /// this work, re-hashing every recorded result. A file for other work, or
    /// one whose results do not hash to their ids, is refused.
    pub fn open(path: &Path, work: &GenesisWork, start: u64) -> Result<(Self, Option<Best>)> {
        let heading = work.results_heading();
        let mut best: Option<Best> = None;
        let exists = path.exists() && std::fs::metadata(path)?.len() > 0;
        if exists {
            let reader = BufReader::new(File::open(path)?);
            let mut lines = reader.lines();
            let first = lines.next().transpose()?.unwrap_or_default();
            if first.trim() != heading {
                bail!(
                    "{} holds results for other work; use another --results-file",
                    path.display()
                );
            }
            for (number, line) in lines.enumerate() {
                let line = line?;
                let line = line.trim();
                if line.is_empty() || line.starts_with('#') {
                    continue;
                }
                let mut parts = line.split_whitespace();
                let (Some(nonce), Some(id), None) = (parts.next(), parts.next(), parts.next())
                else {
                    bail!(
                        "{} line {}: expected `nonce id`",
                        path.display(),
                        number + 2
                    );
                };
                let nonce = parse_nonce(nonce)?;
                let found = Best {
                    nonce,
                    id: work.block_id(nonce),
                };
                if id_to_display_hex(&found.id) != id.to_ascii_lowercase() {
                    bail!(
                        "{} line {}: nonce {nonce} hashes to {}, not {id}",
                        path.display(),
                        number + 2,
                        id_to_display_hex(&found.id)
                    );
                }
                if best.is_none_or(|b| id_lower(&found.id, &b.id)) {
                    best = Some(found);
                }
            }
        }
        let mut file = OpenOptions::new().create(true).append(true).open(path)?;
        if !exists {
            writeln!(file, "{heading}")?;
            file.sync_all()?;
        }
        Ok((
            Self {
                path: path.to_path_buf(),
                file,
                initial_start: start,
            },
            best,
        ))
    }

    fn append(&mut self, line: &str) -> Result<()> {
        writeln!(self.file, "{line}")
            .and_then(|_| self.file.flush())
            .and_then(|_| self.file.sync_data())
            .wrap_err_with(|| format!("cannot write {}", self.path.display()))
    }

    pub fn note(&mut self, line: &str) -> Result<()> {
        self.append(&format!("# {line}"))
    }
}

impl GrindSink for ResultsFile {
    fn best(&mut self, best: &Best) -> Result<()> {
        self.append(&best.line())?;
        println!("{}", best.line());
        std::io::stdout().flush()?;
        Ok(())
    }

    fn progress(&mut self, progress: &Progress) -> Result<()> {
        let best = progress
            .best
            .map_or_else(|| "none".to_string(), |b| b.line());
        match progress.next {
            Some(next) => {
                self.note(&format!("next {next} remaining {}", progress.remaining))?;
                eprintln!(
                    "{:.2} MH/s, {} hashed, best {best}; resume with --start-nonce {next} --nonce-count {}",
                    progress.rate / 1e6,
                    progress.hashed,
                    progress.remaining
                );
            }
            None => {
                self.note(&format!(
                    "range from {} done, {} hashed",
                    self.initial_start, progress.hashed
                ))?;
                eprintln!(
                    "{:.2} MH/s, {} hashed, range done, best {best}",
                    progress.rate / 1e6,
                    progress.hashed
                );
            }
        }
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::v2_search::CpuSearcher;

    /// Mainnet genesis work printed by the preview.10 node at nonce zero.
    pub const MAINNET_HEADER: &str = concat!(
        "0000000000000000000000000000000000000000000000000000000000000000",
        "3008281af890296b00000000000000000000",
        "02000000f6010000000000000000000000000000",
        "119390bb19df0984475eadf13104e16aa09ae701c2ef6b6d6f75f13ae45d8ad7",
        "0903891305da0028aab09a31d523ca4fe6eff7c7615d68dea586c50e1c219a20"
    );
    pub const MAINNET_BODY: &str =
        "a6d5ba28d30dea216ffd1fbe5ef2a27b81fd9f99fb0255cd6c387a11647c9f28";
    pub const MAINNET_VECTORS: [(u64, &str); 4] = [
        (
            0,
            "76cebdb55d2c1e8f434fc61fa6a6b8e49638a21b463d054a48813dda4324d7e7",
        ),
        (
            1,
            "322235eed9aed1f1223a10ebad79076fad32045d72d2cb3229a910c5ad703a69",
        ),
        (
            0x0123_4567_89ab_cdef,
            "2742ad953d0c7cb5e16546706fe4f29059cb79a33852cd32786dae3d16f48bcb",
        ),
        (
            u64::MAX,
            "ffac38ac01620d50617071cdc63a2035c4260e70b4a68f5f118308f0215bda51",
        ),
    ];

    /// The testnet genesis header as the released node serves it
    /// (`getblockheader <genesis> false`), its chain id, nonce and id.
    pub const TESTNET_HEADER: &str = concat!(
        "0000000000000000000000000000000000000000000000000000000000000000",
        "0000051d003d1b6b00001455bb3500000000",
        "0200000021010000000000000000000000000000",
        "06460989ebdea0781a72c5babf6bfb93097c206e00ac5b17f6df0613cb2401da",
        "04a64ed0cdecc51ce0a7c1bab0d7ea66b6904d58efa3518b47cc8940050b12a1"
    );
    pub const TESTNET_CHAIN_ID: &str =
        "351f977dc036298ecd5e3fd985695a29ecf5e0f8ddf8a8b41007f4b51367f806";
    pub const TESTNET_NONCE: u64 = 901_469_460;
    pub const TESTNET_ID: &str = "00000003bcd153666757a5cfe795200bf7655bc6a97a8b42c05a27855a554150";

    pub fn mainnet_work() -> GenesisWork {
        GenesisWork::from_hex(MAINNET_HEADER, MAINNET_BODY).unwrap()
    }

    pub fn testnet_work() -> GenesisWork {
        let header: [u8; HEADER_LEN] = hex::decode(TESTNET_HEADER).unwrap().try_into().unwrap();
        let chain_id: [u8; 32] = hex::decode(TESTNET_CHAIN_ID).unwrap().try_into().unwrap();
        let job = SearchJob::new(header, &chain_id, [0; 32]);
        GenesisWork {
            header: job.with_nonce(0),
            body_hash: job.body_hash,
        }
    }

    #[derive(Default)]
    pub struct Recorder {
        pub bests: Vec<Best>,
        pub progress: Vec<Progress>,
    }

    impl GrindSink for Recorder {
        fn best(&mut self, best: &Best) -> Result<()> {
            self.bests.push(*best);
            Ok(())
        }
        fn progress(&mut self, progress: &Progress) -> Result<()> {
            self.progress.push(progress.clone());
            Ok(())
        }
    }

    /// A CPU searcher that, like the GPU, reports at most `cap` hits per
    /// batch and says when it dropped some; batches are `batch` nonces.
    pub struct Capped {
        pub inner: CpuSearcher,
        pub cap: usize,
        pub batch: u64,
        pub calls: usize,
    }

    impl NonceSearcher for Capped {
        fn name(&self) -> String {
            format!("capped CPU ({} hits)", self.cap)
        }
        fn preferred_batch(&self) -> u64 {
            self.batch
        }
        fn search(&mut self, job: &SearchJob, start: u64, count: u64) -> Result<Vec<u64>> {
            Ok(self.search_capped(job, start, count)?.0)
        }
        fn search_capped(
            &mut self,
            job: &SearchJob,
            start: u64,
            count: u64,
        ) -> Result<(Vec<u64>, bool)> {
            self.calls += 1;
            let mut hits = self.inner.search(job, start, count)?;
            let overflowed = hits.len() > self.cap;
            // Keep the highest nonces, not the best ids: the cap must not
            // happen to keep the answer.
            hits.reverse();
            hits.truncate(self.cap);
            Ok((hits, overflowed))
        }
    }

    fn brute_lowest(work: &GenesisWork, start: u64, count: u64) -> Best {
        (start..=start + (count - 1))
            .map(|nonce| Best {
                nonce,
                id: work.block_id(nonce),
            })
            .min_by(|a, b| a.id.iter().rev().cmp(b.id.iter().rev()))
            .unwrap()
    }

    #[test]
    fn cpu_reproduces_the_node_mainnet_vectors() {
        let work = mainnet_work();
        // The two symbolic transactions bring the block size to 502 bytes.
        assert_eq!(
            u64::from_le_bytes(work.header[54..62].try_into().unwrap()),
            502
        );
        for (nonce, id) in MAINNET_VECTORS {
            assert_eq!(
                id_to_display_hex(&work.block_id(nonce)),
                id,
                "nonce {nonce}"
            );
        }
    }

    #[test]
    fn testnet_header_gives_the_testnet_genesis_id() {
        let work = testnet_work();
        let id = work.block_id(TESTNET_NONCE);
        assert_eq!(id_to_display_hex(&id), TESTNET_ID);
        assert_eq!(
            Best {
                nonce: TESTNET_NONCE,
                id
            }
            .line(),
            format!("{TESTNET_NONCE} {TESTNET_ID}")
        );
    }

    /// The grind, run as the CLI runs it, finds the testnet genesis nonce as
    /// the lowest id in a range around it.
    #[test]
    fn grind_reproduces_the_testnet_genesis() {
        let work = testnet_work();
        let start = TESTNET_NONCE - 300_000;
        let config = GrindConfig {
            start,
            count: 600_001,
            stop_target: None,
            report_interval: Duration::from_secs(3600),
        };
        let mut device = CpuSearcher::new(0);
        let mut tail = CpuSearcher::new(0);
        let mut sink = Recorder::default();
        let outcome = grind(&mut device, &mut tail, &work, &config, None, &mut sink).unwrap();
        let best = outcome.best.unwrap();
        assert_eq!(best.line(), format!("{TESTNET_NONCE} {TESTNET_ID}"));
        assert_eq!(outcome.hashed, 600_001);
        assert_eq!(outcome.next, None);
        assert_eq!(sink.bests.last(), Some(&best));
        // Each reported best is lower than the one before it.
        for pair in sink.bests.windows(2) {
            assert!(id_lower(&pair[1].id, &pair[0].id));
        }
        assert_eq!(sink.progress.last().unwrap().next, None);
    }

    #[test]
    fn capped_hits_still_give_the_exact_lowest() {
        let work = mainnet_work();
        let mut capped = Capped {
            inner: CpuSearcher::new(2),
            cap: 3,
            batch: 4096,
            calls: 0,
        };
        let found = lowest_in(&mut capped, &work, 1000, 4096, None)
            .unwrap()
            .unwrap();
        assert_eq!(found, brute_lowest(&work, 1000, 4096));
        assert!(capped.calls > 1, "the cap must have forced a re-search");
    }

    #[test]
    fn grind_uses_the_tail_searcher_and_stops_at_the_target() {
        let work = mainnet_work();
        let mut device = Capped {
            inner: CpuSearcher::new(2),
            cap: 4,
            batch: 1000,
            calls: 0,
        };
        let mut tail = CpuSearcher::new(1);
        let config = GrindConfig {
            start: u64::MAX - 2499,
            count: 2500,
            stop_target: None,
            report_interval: Duration::ZERO,
        };
        let mut sink = Recorder::default();
        let outcome = grind(&mut device, &mut tail, &work, &config, None, &mut sink).unwrap();
        assert_eq!(
            outcome.best.unwrap(),
            brute_lowest(&work, u64::MAX - 2499, 2500)
        );
        assert_eq!(sink.progress.len(), 3);
        assert_eq!(sink.progress[0].next, Some(u64::MAX - 1499));
        assert_eq!(sink.progress[0].remaining, 1500);

        // A stop target the first batch's best meets ends the grind there.
        let first = brute_lowest(&work, 0, 1000);
        let config = GrindConfig {
            start: 0,
            count: 1_000_000,
            stop_target: Some(first.id),
            report_interval: Duration::from_secs(3600),
        };
        let mut sink = Recorder::default();
        let outcome = grind(&mut device, &mut tail, &work, &config, None, &mut sink).unwrap();
        assert!(outcome.reached_stop_target);
        assert_eq!(outcome.best, Some(first));
        assert_eq!(outcome.next, Some(1000));

        // A carried-over best that nothing in the range beats is kept and
        // not reported again.
        let config = GrindConfig {
            start: 1000,
            count: 2000,
            stop_target: None,
            report_interval: Duration::from_secs(3600),
        };
        let unbeatable = Best {
            nonce: 7,
            id: [0; 32],
        };
        let mut sink = Recorder::default();
        let outcome = grind(
            &mut device,
            &mut tail,
            &work,
            &config,
            Some(unbeatable),
            &mut sink,
        )
        .unwrap();
        assert_eq!(outcome.best, Some(unbeatable));
        assert!(sink.bests.is_empty());
    }

    #[test]
    fn results_file_round_trip_and_refusals() {
        let dir = std::env::temp_dir().join(format!("genesis-results-{}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("results.txt");
        let work = mainnet_work();
        let (mut file, best) = ResultsFile::open(&path, &work, 0).unwrap();
        assert_eq!(best, None);
        let a = Best {
            nonce: 1,
            id: work.block_id(1),
        };
        let b = Best {
            nonce: 0,
            id: work.block_id(0),
        };
        file.best(&a).unwrap();
        file.best(&b).unwrap();
        file.note("next 2 remaining 5").unwrap();
        drop(file);
        let (_, best) = ResultsFile::open(&path, &work, 2).unwrap();
        // Ids are displayed big-endian: nonce 1 starts with 8e, nonce 0 with 9c,
        // so nonce 1 is the best and its printed id sorts first.
        assert_eq!(best, Some(a));
        assert!(id_to_display_hex(&a.id) < id_to_display_hex(&b.id));

        // Other work is refused.
        let other = testnet_work();
        assert!(ResultsFile::open(&path, &other, 0).is_err());

        // A tampered id is refused.
        let text = std::fs::read_to_string(&path).unwrap();
        std::fs::write(
            &path,
            text.replace(&a.line(), &format!("1 {}", "00".repeat(32))),
        )
        .unwrap();
        assert!(ResultsFile::open(&path, &work, 0).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// "Lotus mainnet" chain id as the node derives it.
    const MAINNET_CHAIN_ID: &str =
        "36df495b8bf7cd48ed5a3edc73f94ecfc83ac88aa3132d25e2728695ba424aab";

    #[test]
    fn mainnet_body_hash_follows_from_the_chain_id() {
        let work = mainnet_work();
        let chain_id: [u8; 32] = hex::decode(MAINNET_CHAIN_ID).unwrap().try_into().unwrap();
        let (body, _, _) = crate::v2_header::hashes(&work.header, &chain_id).unwrap();
        assert_eq!(body, work.body_hash);
    }

    /// Both OpenCL kernels on the node's mainnet vectors: the digest kernel
    /// gives each vector's id, and the search kernel, with that id as the
    /// target, reports the vector's nonce among exactly the CPU's hits.
    #[test]
    #[ignore = "requires an installed OpenCL runtime and device"]
    fn gpu_reproduces_the_node_mainnet_vectors() {
        let work = mainnet_work();
        let chain_id: [u8; 32] = hex::decode(MAINNET_CHAIN_ID).unwrap().try_into().unwrap();
        let digests = crate::v2_gpu::V2GpuHasher::setup(0).unwrap();
        let mut gpu = crate::v2_gpu::V2GpuSearcher::setup(0, 4, 1).unwrap();
        let mut cpu = CpuSearcher::new(1);
        for (nonce, id) in MAINNET_VECTORS {
            let got = digests
                .hash_nonces(&work.header, &chain_id, &[0xff; 32], nonce, 1)
                .unwrap();
            assert_eq!(id_to_display_hex(&got[0].block_id), id, "nonce {nonce}");
            let target = target_from_rpc_hex(id).unwrap();
            let start = nonce.min(u64::MAX - 3);
            let job = work.job(target);
            let (hits, overflowed) = gpu.search_capped(&job, start, 4).unwrap();
            assert!(!overflowed);
            assert!(hits.contains(&nonce), "nonce {}", nonce);
            assert_eq!(hits, cpu.search(&job, start, 4).unwrap());
        }
        let mut cpu = CpuSearcher::new(0);
        let mut big = crate::v2_gpu::V2GpuSearcher::setup(0, 1 << 16, 16).unwrap();
        assert!(check_agreement(&mut big, &mut cpu, &work, 0, 1 << 20).unwrap() > 0);
    }

    /// The grind on the GPU, as the CLI runs it, finds the testnet genesis.
    #[test]
    #[ignore = "requires an installed OpenCL runtime and device"]
    fn gpu_grind_reproduces_the_testnet_genesis() {
        let work = testnet_work();
        let mut gpu = crate::v2_gpu::V2GpuSearcher::setup(0, 1 << 16, 4).unwrap();
        let mut tail = CpuSearcher::new(0);
        let config = GrindConfig {
            start: TESTNET_NONCE - 300_000,
            count: 600_001,
            stop_target: None,
            report_interval: Duration::from_secs(3600),
        };
        let mut sink = Recorder::default();
        let outcome = grind(&mut gpu, &mut tail, &work, &config, None, &mut sink).unwrap();
        assert_eq!(
            outcome.best.unwrap().line(),
            format!("{TESTNET_NONCE} {TESTNET_ID}")
        );
        assert_eq!(outcome.hashed, 600_001);
    }

    #[test]
    fn agreement_target_gives_a_few_hits() {
        for count in [1024u64, 4096, 1 << 16] {
            let target = agreement_target(count);
            let hits = (0..count)
                .filter(|n| crate::v2_header::meets_target(&mainnet_work().block_id(*n), &target))
                .count();
            assert!((4..=60).contains(&hits), "{}: {} hits", count, hits);
        }
        let mut a = CpuSearcher::new(1);
        let mut b = CpuSearcher::new(3);
        assert!(check_agreement(&mut a, &mut b, &mainnet_work(), u64::MAX, 4096).unwrap() > 0);
    }

    #[test]
    fn parses_nonces_and_targets() {
        assert_eq!(parse_nonce("901469460").unwrap(), 901_469_460);
        assert_eq!(parse_nonce("0x10").unwrap(), 16);
        assert_eq!(parse_nonce("18446744073709551615").unwrap(), u64::MAX);
        assert!(parse_nonce("18446744073709551616").is_err());
        assert!(parse_nonce("-1").is_err());
        let target =
            parse_target_number("0000000500000000000000000000000000000000000000000000000000000000")
                .unwrap();
        // The testnet genesis id meets its own target 0x1d050000.
        let testnet_id = target_from_rpc_hex(TESTNET_ID).unwrap();
        assert!(crate::v2_header::meets_target(&testnet_id, &target));
        assert_eq!(
            target,
            crate::v2_header::decode_compact(0x1d05_0000).unwrap()
        );
        assert!(GrindConfig {
            start: u64::MAX,
            count: 2,
            stop_target: None,
            report_interval: Duration::ZERO
        }
        .check()
        .is_err());
        assert!(GenesisWork::from_hex(&MAINNET_HEADER[2..], MAINNET_BODY).is_err());
    }
}
