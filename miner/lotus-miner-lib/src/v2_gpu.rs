//! P04 GPU hashing: a digest-returning parity kernel and a mining search kernel.

use std::convert::TryInto;

use eyre::{bail, Result};
use ocl::{Buffer, Context, Device, Kernel, Platform, Program, Queue};

use crate::v2_header::{hashes, meets_target, HEADER_LEN, NONCE_OFFSET};
use crate::v2_search::{
    check_range, NonceSearcher, SearchJob, ID_LEN, ID_TAG, TEMPLATE_WORDS, WORK_LEN, WORK_TAG,
};

const MAX_BATCH: usize = 1_000_000;

fn validate_batch(header: &[u8], start_nonce: u64, count: usize) -> Result<()> {
    if count == 0 || count > MAX_BATCH {
        bail!("V2 GPU batch count must be between 1 and {MAX_BATCH}");
    }
    start_nonce
        .checked_add((count - 1) as u64)
        .ok_or_else(|| eyre::eyre!("V2 nonce range wraps u64"))?;
    if header.len() != HEADER_LEN {
        bail!("V2 header must be exactly {HEADER_LEN} bytes");
    }
    Ok(())
}

pub struct V2GpuHasher {
    queue: Queue,
    program: Program,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GpuNonceResult {
    pub nonce: u64,
    pub block_id: [u8; 32],
    pub meets_target: bool,
}

impl V2GpuHasher {
    pub fn setup(device_index: usize) -> Result<Self> {
        let mut index = 0;
        for platform in Platform::list() {
            for device in Device::list_all(platform)? {
                if index == device_index {
                    let context = Context::builder()
                        .platform(platform)
                        .devices(device)
                        .build()?;
                    let queue = Queue::new(&context, device, None)?;
                    let program = Program::builder()
                        .src(include_str!("../../kernels/lotus_v2.cl"))
                        .devices(device)
                        .build(&context)?;
                    return Ok(Self { queue, program });
                }
                index += 1;
            }
        }
        bail!("OpenCL device {device_index} not found")
    }

    pub fn hash_nonces(
        &self,
        header: &[u8],
        chain_id: &[u8; 32],
        target: &[u8; 32],
        start_nonce: u64,
        count: usize,
    ) -> Result<Vec<GpuNonceResult>> {
        validate_batch(header, start_nonce, count)?;
        let (body_hash, _, _) = hashes(header, chain_id)?;
        let mut work_template = WORK_TAG.to_vec();
        work_template.extend_from_slice(&header[32..NONCE_OFFSET]);
        work_template.extend_from_slice(&[0; 8]);
        work_template.extend_from_slice(&body_hash);
        let mut id_template = ID_TAG.to_vec();
        id_template.extend_from_slice(&header[..32]);
        id_template.extend_from_slice(&[0; 32]);
        debug_assert_eq!(work_template.len(), WORK_LEN);
        debug_assert_eq!(id_template.len(), ID_LEN);

        let work_buffer = Buffer::<u8>::builder()
            .queue(self.queue.clone())
            .len(work_template.len())
            .copy_host_slice(&work_template)
            .build()?;
        let id_buffer = Buffer::<u8>::builder()
            .queue(self.queue.clone())
            .len(id_template.len())
            .copy_host_slice(&id_template)
            .build()?;
        let target_buffer = Buffer::<u8>::builder()
            .queue(self.queue.clone())
            .len(32)
            .copy_host_slice(target)
            .build()?;
        let digest_buffer = Buffer::<u8>::builder()
            .queue(self.queue.clone())
            .len(count * 32)
            .build()?;
        let match_buffer = Buffer::<u32>::builder()
            .queue(self.queue.clone())
            .len(count)
            .build()?;
        let kernel = Kernel::builder()
            .program(&self.program)
            .name("hash_nonces")
            .queue(self.queue.clone())
            .global_work_size(count)
            .arg(&work_buffer)
            .arg(&id_buffer)
            .arg(&target_buffer)
            .arg(start_nonce)
            .arg(&digest_buffer)
            .arg(&match_buffer)
            .build()?;
        unsafe { kernel.enq()? };
        let mut digest_bytes = vec![0; count * 32];
        let mut matches = vec![0u32; count];
        digest_buffer.read(&mut digest_bytes).enq()?;
        match_buffer.read(&mut matches).enq()?;
        let mut results = Vec::with_capacity(count);
        for (i, gpu_match) in matches.into_iter().enumerate() {
            let block_id: [u8; 32] = digest_bytes[i * 32..(i + 1) * 32].try_into()?;
            let nonce = start_nonce + i as u64;
            if gpu_match > 1 {
                bail!("V2 GPU returned invalid match flag at nonce {nonce}");
            }
            let accepted = gpu_match == 1;
            if accepted {
                let mut candidate_header = header.to_vec();
                candidate_header[NONCE_OFFSET..NONCE_OFFSET + 8]
                    .copy_from_slice(&nonce.to_le_bytes());
                let cpu_id = hashes(&candidate_header, chain_id)?.2;
                if block_id != cpu_id || !meets_target(&cpu_id, target) {
                    bail!("V2 GPU candidate failed independent CPU verification at nonce {nonce}");
                }
            }
            results.push(GpuNonceResult {
                nonce,
                block_id,
                meets_target: accepted,
            });
        }
        Ok(results)
    }
}

fn find_device(device_index: usize) -> Result<(Platform, Device)> {
    let mut index = 0;
    for platform in Platform::list() {
        for device in Device::list_all(platform)? {
            if index == device_index {
                return Ok((platform, device));
            }
            index += 1;
        }
    }
    bail!("OpenCL device {device_index} not found")
}

/// Names of all OpenCL devices, in `gpu_index` order.
pub fn list_devices() -> Vec<String> {
    let mut names = Vec::new();
    for platform in Platform::list() {
        if let Ok(devices) = Device::list_all(platform) {
            for device in devices {
                names.push(device.name().unwrap_or_else(|_| "unknown".to_string()));
            }
        }
    }
    names
}

/// Vendor, version, driver, compute units and clock of an OpenCL device.
pub fn device_info(device_index: usize) -> Result<String> {
    use ocl::enums::{DeviceInfo, DeviceInfoResult};
    let (platform, device) = find_device(device_index)?;
    let info = |kind| {
        device
            .info(kind)
            .map(|r: DeviceInfoResult| r.to_string())
            .unwrap_or_else(|_| "?".to_string())
    };
    Ok(format!(
        "{} | platform {} | {} | driver {} | {} compute units | max clock {} MHz",
        device.name()?,
        platform.version().unwrap_or_default(),
        info(DeviceInfo::Version),
        info(DeviceInfo::DriverVersion),
        info(DeviceInfo::MaxComputeUnits),
        info(DeviceInfo::MaxClockFrequency),
    ))
}

const MAX_HITS: usize = 64;

/// Mining searcher using `kernels/lotus_v2_search.cl`. Only hit nonces are
/// read back, at most 64 per batch; each is re-verified on the CPU.
pub struct V2GpuSearcher {
    device_name: String,
    queue: Queue,
    kernel: Kernel,
    templates: Buffer<u32>,
    hit_count: Buffer<u32>,
    hits: Buffer<u64>,
    global_size: usize,
    iters: u32,
    loaded: Option<SearchJob>,
}

impl V2GpuSearcher {
    /// `global_size` work items each hash `iters` nonces per call.
    pub fn setup(device_index: usize, global_size: usize, iters: u32) -> Result<Self> {
        if global_size == 0 || iters == 0 {
            bail!("V2 GPU global size and iterations must be nonzero");
        }
        let (platform, device) = find_device(device_index)?;
        let context = Context::builder()
            .platform(platform)
            .devices(device)
            .build()?;
        let queue = Queue::new(&context, device, None)?;
        let program = Program::builder()
            .src(include_str!("../../kernels/lotus_v2_search.cl"))
            .devices(device)
            .build(&context)?;
        let templates = Buffer::<u32>::builder()
            .queue(queue.clone())
            .flags(ocl::flags::MEM_READ_ONLY)
            .len(TEMPLATE_WORDS)
            .build()?;
        let hit_count = Buffer::<u32>::builder()
            .queue(queue.clone())
            .len(1)
            .build()?;
        let hits = Buffer::<u64>::builder()
            .queue(queue.clone())
            .len(MAX_HITS)
            .build()?;
        let kernel = Kernel::builder()
            .program(&program)
            .name("search_nonces")
            .queue(queue.clone())
            .global_work_size(global_size)
            .arg(&templates)
            .arg(0u64)
            .arg(iters)
            .arg(&hit_count)
            .arg(&hits)
            .build()?;
        Ok(Self {
            device_name: device.name()?,
            queue,
            kernel,
            templates,
            hit_count,
            hits,
            global_size,
            iters,
            loaded: None,
        })
    }

    pub fn batch_size(&self) -> u64 {
        self.global_size as u64 * u64::from(self.iters)
    }
}

impl NonceSearcher for V2GpuSearcher {
    fn name(&self) -> String {
        format!(
            "OpenCL {} ({} items x {} nonces)",
            self.device_name, self.global_size, self.iters
        )
    }

    fn preferred_batch(&self) -> u64 {
        self.batch_size()
    }

    /// `count` must equal the kernel batch size; the scheduler always asks
    /// for `preferred_batch()`.
    fn search(&mut self, job: &SearchJob, start: u64, count: u64) -> Result<Vec<u64>> {
        Ok(self.search_capped(job, start, count)?.0)
    }

    fn search_capped(
        &mut self,
        job: &SearchJob,
        start: u64,
        count: u64,
    ) -> Result<(Vec<u64>, bool)> {
        check_range(start, count)?;
        if count != self.batch_size() {
            bail!("V2 GPU batch must be exactly {} nonces", self.batch_size());
        }
        if self.loaded.as_ref() != Some(job) {
            self.templates.write(&job.templates()[..]).enq()?;
            self.loaded = Some(job.clone());
        }
        self.hit_count.write(&[0u32][..]).enq()?;
        self.kernel.set_arg(1, start)?;
        unsafe { self.kernel.enq()? };
        let mut count_out = [0u32];
        self.hit_count.read(&mut count_out[..]).enq()?;
        // An easy target (regtest shares) can exceed the hit buffer; the
        // first MAX_HITS recorded hits are still valid and are returned,
        // and the caller is told that others were dropped.
        let overflowed = count_out[0] as usize > MAX_HITS;
        let found = (count_out[0] as usize).min(MAX_HITS);
        let mut hits = vec![0u64; found];
        if found > 0 {
            self.hits.read(&mut hits[..]).len(found).enq()?;
        }
        self.queue.finish()?;
        hits.sort_unstable();
        for nonce in &hits {
            if *nonce < start || *nonce - start >= count {
                bail!("V2 GPU reported nonce {nonce:#x} outside its batch");
            }
            job.verify(*nonce)
                .map_err(|err| eyre::eyre!("V2 GPU hit failed CPU verification: {err}"))?;
        }
        Ok((hits, overflowed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_overflow_and_bad_batch_before_opencl() {
        let header = [0u8; HEADER_LEN];
        assert!(validate_batch(&header, 0, 0).is_err());
        assert!(validate_batch(&header, 0, MAX_BATCH + 1).is_err());
        assert!(validate_batch(&header, u64::MAX, 2).is_err());
        assert!(validate_batch(&header, u64::MAX - 1, 2).is_ok());
        assert!(validate_batch(&header[..HEADER_LEN - 1], 0, 1).is_err());
    }

    #[test]
    #[ignore = "requires an installed OpenCL runtime and device"]
    fn gpu_cpu_parity_and_target_boundaries() {
        let gpu = V2GpuHasher::setup(0).unwrap();
        let chain_id: [u8; 32] = std::array::from_fn(|i| i as u8);
        let mut header = [0u8; HEADER_LEN];
        for (i, byte) in header.iter_mut().enumerate() {
            *byte = i as u8;
        }
        header[50..54].copy_from_slice(&2u32.to_le_bytes());
        let starts = [0u64, 255, 0xffff_ffff - 1, u64::MAX - 3];
        for &start in &starts {
            let all = gpu
                .hash_nonces(&header, &chain_id, &[0xff; 32], start, 4)
                .unwrap();
            for item in &all {
                header[NONCE_OFFSET..NONCE_OFFSET + 8].copy_from_slice(&item.nonce.to_le_bytes());
                assert_eq!(item.block_id, hashes(&header, &chain_id).unwrap().2);
                assert!(item.meets_target);
            }
            let boundary = all[1].block_id;
            let equal = gpu
                .hash_nonces(&header, &chain_id, &boundary, start + 1, 1)
                .unwrap();
            assert!(equal[0].meets_target);
            let zero = gpu
                .hash_nonces(&header, &chain_id, &[0; 32], start, 4)
                .unwrap();
            assert!(zero.iter().all(|item| !item.meets_target));
            let mut just_below = boundary;
            for byte in &mut just_below {
                if *byte != 0 {
                    *byte -= 1;
                    break;
                }
                *byte = 0xff;
            }
            let below = gpu
                .hash_nonces(&header, &chain_id, &just_below, start + 1, 1)
                .unwrap();
            assert!(!below[0].meets_target);
        }

        let vector_header = hex::decode(concat!(
            "202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f",
            "ffff001d0605040302010f0e0d0c0b0a0908020000008877665544332211",
            "00ffeeddccbbaa99404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f",
            "606162636465666768696a6b6c6d6e6f707172737475767778797a7b7c7d7e7f"
        ))
        .unwrap();
        let vector = gpu
            .hash_nonces(
                &vector_header,
                &chain_id,
                &[0xff; 32],
                0x0809_0a0b_0c0d_0e0f,
                2,
            )
            .unwrap();
        assert_eq!(
            hex::encode(vector[0].block_id),
            "b59c18dad28423fc49c5dc611fb690319a87c3c4fcfd3bf5b40779afa18d84a2"
        );
        assert_eq!(
            hex::encode(vector[1].block_id),
            "942943a3478d45e7f9efef7b912dfd2f91de1cd83ffcf056415777d912bd64d4"
        );
        let last = gpu
            .hash_nonces(&vector_header, &chain_id, &[0xff; 32], u64::MAX, 1)
            .unwrap();
        assert_eq!(
            hex::encode(last[0].block_id),
            "59c2741d12eb41daaaed721bee67bd0ddddc37e02f0820b77e02258bb56c2cb8"
        );
    }

    #[test]
    #[ignore = "requires an installed OpenCL runtime and device"]
    fn gpu_diverse_header_and_batch_corpus() {
        let gpu = V2GpuHasher::setup(0).unwrap();
        let base_header: [u8; HEADER_LEN] = std::array::from_fn(|i| (i as u8).wrapping_mul(17));
        let base_chain: [u8; 32] = std::array::from_fn(|i| (i as u8).wrapping_mul(13));
        let mut cases = Vec::new();
        cases.push((base_header, base_chain));
        let mut chain = base_chain;
        chain[31] ^= 0x80;
        cases.push((base_header, chain));
        for &offset in &[0, 32, 36, 50, 54, 62, 70, 102] {
            let mut header = base_header;
            header[offset] ^= 0x80;
            cases.push((header, base_chain));
        }

        let mut baseline = None;
        for (case_index, (header, chain_id)) in cases.into_iter().enumerate() {
            let count = [1, 2, 7, 16][case_index % 4];
            let start = if case_index % 2 == 0 {
                0xffff_ffffu64 - 3
            } else {
                u64::MAX - (count as u64 - 1)
            };
            let results = gpu
                .hash_nonces(&header, &chain_id, &[0xff; 32], start, count)
                .unwrap();
            for item in &results {
                let mut cpu_header = header;
                cpu_header[NONCE_OFFSET..NONCE_OFFSET + 8]
                    .copy_from_slice(&item.nonce.to_le_bytes());
                assert_eq!(item.block_id, hashes(&cpu_header, &chain_id).unwrap().2);
                assert!(item.meets_target);
            }
            let fixed_nonce_id = gpu
                .hash_nonces(&header, &chain_id, &[0xff; 32], 0, 1)
                .unwrap()[0]
                .block_id;
            if case_index == 0 {
                baseline = Some(fixed_nonce_id);
            } else {
                // Each case changes one independent header field or ChainID.
                assert_ne!(fixed_nonce_id, baseline.unwrap());
            }
            let selected = results[0].block_id;
            let equal = gpu
                .hash_nonces(&header, &chain_id, &selected, start, 1)
                .unwrap();
            assert!(equal[0].meets_target);
            let mut lower = selected;
            for byte in &mut lower {
                if *byte != 0 {
                    *byte -= 1;
                    break;
                }
                *byte = 0xff;
            }
            assert!(
                !gpu.hash_nonces(&header, &chain_id, &lower, start, 1)
                    .unwrap()[0]
                    .meets_target
            );
        }
    }

    #[test]
    #[ignore = "requires an installed OpenCL runtime and device"]
    fn search_kernel_finds_exactly_the_cpu_hits() {
        use crate::v2_search::tests::{sample_chain_id, sample_job};
        use crate::v2_search::CpuSearcher;
        let mut gpu = V2GpuSearcher::setup(0, 256, 4).unwrap();
        // About 1/64 of ids meet this target, so 1024 nonces give ~16 hits.
        let mut target = [0xff; 32];
        target[31] = 0x03;
        let mut job = sample_job(target);
        for &start in &[0u64, 0xffff_fe00, 0x00ff_ffff_ffff_ff00, u64::MAX - 1023] {
            let gpu_hits = gpu.search(&job, start, 1024).unwrap();
            let cpu_hits = CpuSearcher::new(2).search(&job, start, 1024).unwrap();
            assert_eq!(gpu_hits, cpu_hits, "start {start:#x}");
            assert!(!gpu_hits.is_empty());
        }
        // Inclusive boundary: the lowest id in the batch as the target gives
        // exactly that nonce, and one below it gives none.
        let best = (0..1024u64)
            .min_by(|a, b| {
                job.block_id(*a)
                    .iter()
                    .rev()
                    .cmp(job.block_id(*b).iter().rev())
            })
            .unwrap();
        let id = job.block_id(best);
        job.target = id;
        assert_eq!(gpu.search(&job, 0, 1024).unwrap(), vec![best]);
        let mut lower = id;
        for byte in &mut lower {
            if *byte != 0 {
                *byte -= 1;
                break;
            }
            *byte = 0xff;
        }
        job.target = lower;
        assert!(gpu.search(&job, 0, 1024).unwrap().is_empty());
        // Every header field feeds the search.
        job.target = target;
        let base = gpu.search(&job, 0, 1024).unwrap();
        for &offset in &[0, 32, 36, 50, 54, 62, 70, 102, 133] {
            let mut header = job.header;
            header[offset] ^= 0x40;
            let changed = SearchJob::new(header, &sample_chain_id(), job.target);
            assert_eq!(
                gpu.search(&changed, 0, 1024).unwrap(),
                CpuSearcher::new(2).search(&changed, 0, 1024).unwrap()
            );
            assert_ne!(gpu.search(&changed, 0, 1024).unwrap(), base);
        }
        assert!(gpu.search(&job, 0, 512).is_err());
        // Every nonce meets an all-ones target; the buffer caps the hits.
        job.target = [0xff; 32];
        let (capped, overflowed) = gpu.search_capped(&job, 0, 1024).unwrap();
        assert_eq!(capped.len(), MAX_HITS);
        assert!(overflowed);
        job.target = target;
        assert!(!gpu.search_capped(&job, 0, 1024).unwrap().1);
    }
}
