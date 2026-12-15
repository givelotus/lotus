//! P04 nonce search over a fixed header template, on CPU or GPU.
//!
//! BodyHash is computed once per template. Each nonce then costs two tagged
//! BLAKE3 hashes (WorkHash and BlockID, four compressions). Every hit a
//! searcher reports is re-hashed here on the CPU before it is returned.

use std::convert::TryInto;

use eyre::{bail, Result};

use crate::v2_header::{hashes, meets_target, work_and_id, HEADER_LEN, NONCE_OFFSET};

/// `WORK_LABEL` and `ID_LABEL` with their 00 separator.
pub const WORK_TAG: &[u8] = b"Lotus/header/work\0";
pub const ID_TAG: &[u8] = b"Lotus/blockid\0";
/// Work preimage: tag (18) | bits, time (10) | nonce (8) | BodyHash (32).
pub const WORK_LEN: usize = 68;
/// BlockID preimage: tag (14) | parent id (32) | WorkHash (32).
pub const ID_LEN: usize = 78;
const WORK_NONCE_OFFSET: usize = WORK_TAG.len() + 10;
const ID_WORK_OFFSET: usize = ID_TAG.len() + 32;
/// 16 words per BLAKE3 block, four blocks, then eight target words.
pub const TEMPLATE_WORDS: usize = 72;

/// One header to search: everything but the nonce is fixed.
///
/// `body_hash` is BodyHash(chain id, header bytes 50..134), computed once;
/// build a new job with [`SearchJob::new`] when those header bytes change.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchJob {
    pub header: [u8; HEADER_LEN],
    pub body_hash: [u8; 32],
    /// Raw little-endian target bytes, compared inclusively.
    pub target: [u8; 32],
}

impl SearchJob {
    pub fn new(header: [u8; HEADER_LEN], chain_id: &[u8; 32], target: [u8; 32]) -> Self {
        let (body_hash, _, _) = hashes(&header, chain_id).unwrap();
        Self {
            header,
            body_hash,
            target,
        }
    }

    pub fn with_nonce(&self, nonce: u64) -> [u8; HEADER_LEN] {
        let mut header = self.header;
        header[NONCE_OFFSET..NONCE_OFFSET + 8].copy_from_slice(&nonce.to_le_bytes());
        header
    }

    pub fn block_id(&self, nonce: u64) -> [u8; 32] {
        work_and_id(&self.with_nonce(nonce), &self.body_hash).1
    }

    /// BLAKE3 message words for both preimages with nonce and WorkHash bytes
    /// zeroed, followed by the target as eight little-endian words.
    pub fn templates(&self) -> [u32; TEMPLATE_WORDS] {
        let body_hash = self.body_hash;
        let mut work = [0u8; 128];
        work[..WORK_TAG.len()].copy_from_slice(WORK_TAG);
        work[WORK_TAG.len()..WORK_NONCE_OFFSET].copy_from_slice(&self.header[32..NONCE_OFFSET]);
        work[WORK_NONCE_OFFSET + 8..WORK_LEN].copy_from_slice(&body_hash);
        let mut id = [0u8; 128];
        id[..ID_TAG.len()].copy_from_slice(ID_TAG);
        id[ID_TAG.len()..ID_WORK_OFFSET].copy_from_slice(&self.header[..32]);
        let mut out = [0u32; TEMPLATE_WORDS];
        for i in 0..32 {
            out[i] = u32::from_le_bytes(work[i * 4..i * 4 + 4].try_into().unwrap());
            out[32 + i] = u32::from_le_bytes(id[i * 4..i * 4 + 4].try_into().unwrap());
        }
        for i in 0..8 {
            out[64 + i] = u32::from_le_bytes(self.target[i * 4..i * 4 + 4].try_into().unwrap());
        }
        out
    }

    /// Recompute a reported hit on the CPU; fail if it does not meet target.
    pub fn verify(&self, nonce: u64) -> Result<[u8; 32]> {
        let id = self.block_id(nonce);
        if !meets_target(&id, &self.target) {
            bail!("nonce {nonce:#018x} does not meet the job target on CPU recheck");
        }
        Ok(id)
    }
}

/// Searches `count` consecutive nonces from `start` and returns those that
/// meet the job target, each already re-verified on the CPU.
pub trait NonceSearcher: Send {
    fn name(&self) -> String;
    /// A batch size that keeps one call near a few hundred milliseconds.
    fn preferred_batch(&self) -> u64;
    fn search(&mut self, job: &SearchJob, start: u64, count: u64) -> Result<Vec<u64>>;

    /// [`NonceSearcher::search`], also saying whether the device found more
    /// hits than it could report (a GPU keeps a fixed number per batch).
    /// When it did, the returned hits are only some of them, in no
    /// particular order of id.
    fn search_capped(
        &mut self,
        job: &SearchJob,
        start: u64,
        count: u64,
    ) -> Result<(Vec<u64>, bool)> {
        Ok((self.search(job, start, count)?, false))
    }
}

pub fn check_range(start: u64, count: u64) -> Result<()> {
    if count == 0 {
        bail!("empty nonce batch");
    }
    if start.checked_add(count - 1).is_none() {
        bail!("nonce batch wraps u64");
    }
    Ok(())
}

/// Portable CPU searcher using the `blake3` crate on every core.
pub struct CpuSearcher {
    threads: usize,
}

impl CpuSearcher {
    pub fn new(threads: usize) -> Self {
        let threads = if threads == 0 {
            std::thread::available_parallelism().map_or(1, |n| n.get())
        } else {
            threads
        };
        Self { threads }
    }
}

fn cpu_scan(job: &SearchJob, body_hash: &[u8; 32], start: u64, count: u64) -> Vec<u64> {
    let mut work = [0u8; 50];
    work[..18].copy_from_slice(&job.header[32..50]);
    work[18..].copy_from_slice(body_hash);
    let mut id = [0u8; 64];
    id[..32].copy_from_slice(&job.header[..32]);
    let mut hits = Vec::new();
    for nonce in start..=start + (count - 1) {
        work[10..18].copy_from_slice(&nonce.to_le_bytes());
        let mut hasher = blake3::Hasher::new();
        hasher.update(WORK_TAG);
        hasher.update(&work);
        id[32..].copy_from_slice(hasher.finalize().as_bytes());
        let mut hasher = blake3::Hasher::new();
        hasher.update(ID_TAG);
        hasher.update(&id);
        if meets_target(hasher.finalize().as_bytes(), &job.target) {
            hits.push(nonce);
        }
    }
    hits
}

impl NonceSearcher for CpuSearcher {
    fn name(&self) -> String {
        format!("CPU ({} threads)", self.threads)
    }

    fn preferred_batch(&self) -> u64 {
        // About 1.5M hashes/s per core with the portable crate.
        self.threads as u64 * (1 << 18)
    }

    fn search(&mut self, job: &SearchJob, start: u64, count: u64) -> Result<Vec<u64>> {
        check_range(start, count)?;
        let body_hash = job.body_hash;
        let per = count.div_ceil(self.threads as u64);
        let mut hits: Vec<u64> = std::thread::scope(|scope| {
            let handles: Vec<_> = (0..self.threads as u64)
                .filter_map(|t| {
                    let offset = t * per;
                    if offset >= count {
                        return None;
                    }
                    let n = per.min(count - offset);
                    let body_hash = &body_hash;
                    Some(scope.spawn(move || cpu_scan(job, body_hash, start + offset, n)))
                })
                .collect();
            handles
                .into_iter()
                .flat_map(|h| h.join().unwrap())
                .collect()
        });
        hits.sort_unstable();
        for nonce in &hits {
            job.verify(*nonce)?;
        }
        Ok(hits)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub fn sample_job(target: [u8; 32]) -> SearchJob {
        let mut header: [u8; HEADER_LEN] = std::array::from_fn(|i| (i as u8).wrapping_mul(29));
        header[50..54].copy_from_slice(&2u32.to_le_bytes());
        SearchJob::new(header, &sample_chain_id(), target)
    }

    pub fn sample_chain_id() -> [u8; 32] {
        std::array::from_fn(|i| i as u8 ^ 0x5a)
    }

    #[test]
    fn templates_reproduce_preimages() {
        let job = sample_job([0xff; 32]);
        let words = job.templates();
        let bytes: Vec<u8> = words.iter().flat_map(|w| w.to_le_bytes()).collect();
        let (body, work_hash, _) = hashes(&job.header, &sample_chain_id()).unwrap();
        // Work block bytes with the nonce re-inserted equal the tagged preimage.
        let mut work = bytes[..WORK_LEN].to_vec();
        work[WORK_NONCE_OFFSET..WORK_NONCE_OFFSET + 8]
            .copy_from_slice(&job.header[NONCE_OFFSET..NONCE_OFFSET + 8]);
        let mut expected = WORK_TAG.to_vec();
        expected.extend_from_slice(&job.header[32..50]);
        expected.extend_from_slice(&body);
        assert_eq!(work, expected);
        assert!(bytes[WORK_LEN..128].iter().all(|b| *b == 0));
        let mut id = bytes[128..128 + ID_LEN].to_vec();
        id[ID_WORK_OFFSET..].copy_from_slice(&work_hash);
        let mut expected = ID_TAG.to_vec();
        expected.extend_from_slice(&job.header[..32]);
        expected.extend_from_slice(&work_hash);
        assert_eq!(id, expected);
        assert_eq!(&bytes[256..288], &job.target);
    }

    #[test]
    fn cpu_search_matches_reference_hash() {
        // Target that roughly 1/16 of ids meet.
        let mut target = [0xff; 32];
        target[31] = 0x0f;
        let job = sample_job(target);
        let start = 0xffff_fff0u64;
        let hits = CpuSearcher::new(3).search(&job, start, 64).unwrap();
        let expected: Vec<u64> = (start..start + 64)
            .filter(|n| meets_target(&job.block_id(*n), &target))
            .collect();
        assert_eq!(hits, expected);
        assert!(!hits.is_empty());
        assert!(CpuSearcher::new(1).search(&job, u64::MAX, 2).is_err());
    }
}
