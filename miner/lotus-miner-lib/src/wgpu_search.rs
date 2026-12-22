//! Production `wgpu` (WebGPU in Rust: Vulkan, DirectX 12, Metal) backend for
//! the Lotus search kernel.
//!
//! Directly shares `wallets/node-pwa/src/mining/blake3.wgsl` (the `search`
//! compute entry point with unrolled 7-round BLAKE3, batched `iters` loop, and
//! direct `u32` word splicing) and uses double-buffered command submission to
//! hide GPU->CPU readback latency. Every hit is re-verified on the CPU.

use std::convert::TryInto;

use eyre::{bail, eyre, Result};
use wgpu::util::DeviceExt;

use crate::v2_search::{check_range, NonceSearcher, SearchJob, ID_LEN, WORK_LEN};

const SHADER_SOURCE: &str = include_str!("../../../wallets/node-pwa/src/mining/blake3.wgsl");

const WORKGROUP_SIZE: u32 = 64;
const MAX_GROUPS_X: u32 = 65535;
const WORK_NONCE_OFFSET: u32 = 28;
const ID_WORK_OFFSET: u32 = 46;
pub const WGPU_MAX_HITS: usize = 64;
/// `SearchOutput`: 8 words `firstDigest` + 1 word `hitCount` + `WGPU_MAX_HITS` offset words.
const SEARCH_OUTPUT_WORDS: usize = 8 + 1 + WGPU_MAX_HITS;
const SEARCH_OUTPUT_BYTES: u64 = (SEARCH_OUTPUT_WORDS * 4) as u64;

const NUM_SLOTS: usize = 3;
const PREFERRED_CHUNKS: u64 = 4;

fn write_u32s_le<const N: usize, const B: usize>(words: &[u32; N]) -> [u8; B] {
    let mut bytes = [0u8; B];
    for (i, &w) in words.iter().enumerate() {
        bytes[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
    }
    bytes
}

struct DispatchSlot {
    bind_group: wgpu::BindGroup,
    params_buf: wgpu::Buffer,
    search_output_buf: wgpu::Buffer,
    readback_buf: wgpu::Buffer,
}

impl DispatchSlot {
    fn new(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        preimages_buf: &wgpu::Buffer,
        idx: usize,
    ) -> Self {
        let params_buf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some(&format!("params-{idx}")),
            contents: &[0u8; 12 * 4],
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
        });
        let search_output_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some(&format!("search-output-{idx}")),
            size: SEARCH_OUTPUT_BYTES,
            usage: wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let readback_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some(&format!("search-readback-{idx}")),
            size: SEARCH_OUTPUT_BYTES,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some(&format!("lotus-search-bg-{idx}")),
            layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: preimages_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: params_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 3,
                    resource: search_output_buf.as_entire_binding(),
                },
            ],
        });
        Self {
            bind_group,
            params_buf,
            search_output_buf,
            readback_buf,
        }
    }
}

pub struct WgpuSearcher {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pipeline: wgpu::ComputePipeline,
    preimages_buf: wgpu::Buffer,
    last_preimages: Option<[u32; 64]>,
    slots: [DispatchSlot; NUM_SLOTS],
    adapter_name: String,
    global_size: usize,
    iters: u32,
}

impl WgpuSearcher {
    pub fn setup(gpu_index: usize, global_size: usize, iters: u32) -> Result<Self> {
        if global_size == 0 || iters == 0 {
            bail!("wgpu global_size and iters must be non-zero");
        }
        if global_size > u32::MAX as usize {
            bail!("wgpu global_size exceeds u32::MAX");
        }
        let instance = wgpu::Instance::default();
        let adapters: Vec<_> = instance
            .enumerate_adapters(wgpu::Backends::all())
            .into_iter()
            .filter(|a| a.get_info().device_type != wgpu::DeviceType::Cpu)
            .collect();
        if adapters.is_empty() {
            bail!("no wgpu hardware GPU adapters found");
        }
        let adapter = adapters
            .into_iter()
            .nth(gpu_index)
            .ok_or_else(|| eyre!("wgpu gpu_index {gpu_index} out of range"))?;
        let info = adapter.get_info();
        let adapter_name = format!("{} ({:?})", info.name, info.backend);

        let (device, queue) = pollster::block_on(adapter.request_device(
            &wgpu::DeviceDescriptor {
                label: Some("lotus-miner-wgpu"),
                required_features: wgpu::Features::empty(),
                required_limits:
                    wgpu::Limits::downlevel_defaults().using_resolution(adapter.limits()),
                memory_hints: wgpu::MemoryHints::Performance,
            },
            None,
        ))
        .map_err(|e| eyre!("wgpu request_device failed: {e}"))?;

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("lotus-blake3-wgsl"),
            source: wgpu::ShaderSource::Wgsl(SHADER_SOURCE.into()),
        });

        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("lotus-blake3-search"),
            layout: None,
            module: &shader,
            entry_point: Some("search"),
            compilation_options: Default::default(),
            cache: None,
        });

        let preimages_buf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("preimages"),
            contents: &[0u8; 68 * 4],
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
        });

        let layout = pipeline.get_bind_group_layout(0);
        let slots = std::array::from_fn(|i| DispatchSlot::new(&device, &layout, &preimages_buf, i));

        Ok(Self {
            device,
            queue,
            pipeline,
            preimages_buf,
            last_preimages: None,
            slots,
            adapter_name,
            global_size,
            iters,
        })
    }

    pub fn device_name(&self) -> &str {
        &self.adapter_name
    }

    fn upload_preimages(&mut self, templates: &[u32; 72]) {
        let key: [u32; 64] = templates[..64].try_into().unwrap();
        if self.last_preimages.as_ref() == Some(&key) {
            return;
        }
        let mut preimages = [0u32; 68];
        preimages[0] = WORK_NONCE_OFFSET;
        preimages[1] = WORK_LEN as u32;
        preimages[2] = ID_WORK_OFFSET;
        preimages[3] = ID_LEN as u32;
        preimages[4..68].copy_from_slice(&key);
        let bytes: [u8; 68 * 4] = write_u32s_le(&preimages);
        self.queue.write_buffer(&self.preimages_buf, 0, &bytes);
        self.last_preimages = Some(key);
    }

    fn submit_slot(
        &self,
        slot_idx: usize,
        templates: &[u32; 72],
        start: u64,
        count: u32,
        iters: u32,
    ) -> wgpu::SubmissionIndex {
        let slot = &self.slots[slot_idx];
        let mut params = [0u32; 12];
        params[0] = start as u32;
        params[1] = count;
        params[2] = (start >> 32) as u32;
        params[3] = iters;
        params[4..12].copy_from_slice(&templates[64..72]);

        let param_bytes: [u8; 12 * 4] = write_u32s_le(&params);
        self.queue.write_buffer(&slot.params_buf, 0, &param_bytes);

        let lanes = count.div_ceil(iters.max(1));
        let total_groups = lanes.div_ceil(WORKGROUP_SIZE);
        let groups_x = total_groups.min(MAX_GROUPS_X);
        let groups_y = total_groups.div_ceil(groups_x);

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("lotus-search-enc"),
            });
        // Clear firstDigest + hitCount (first 9 u32 words = 36 bytes) on the GPU.
        encoder.clear_buffer(&slot.search_output_buf, 0, Some(36));
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("lotus-search-pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &slot.bind_group, &[]);
            pass.dispatch_workgroups(groups_x, groups_y, 1);
        }
        encoder.copy_buffer_to_buffer(
            &slot.search_output_buf,
            0,
            &slot.readback_buf,
            0,
            SEARCH_OUTPUT_BYTES,
        );
        self.queue.submit(Some(encoder.finish()))
    }

    fn readback_slot(
        &self,
        slot_idx: usize,
        submission_idx: wgpu::SubmissionIndex,
        job: &SearchJob,
        start: u64,
    ) -> Result<(Vec<u64>, bool)> {
        let slot = &self.slots[slot_idx];
        let slice = slot.readback_buf.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.device
            .poll(wgpu::Maintain::WaitForSubmissionIndex(submission_idx));
        rx.recv()
            .map_err(|e| eyre!("wgpu readback channel failed: {e}"))?
            .map_err(|e| eyre!("wgpu buffer map failed: {e}"))?;

        let data = slice.get_mapped_range();
        let hit_count = u32::from_le_bytes(data[32..36].try_into().unwrap()) as usize;
        let capped = hit_count > WGPU_MAX_HITS;
        let stored = hit_count.min(WGPU_MAX_HITS);
        let mut hits = Vec::with_capacity(stored);
        for i in 0..stored {
            let base = 36 + i * 4;
            let offset = u32::from_le_bytes(data[base..base + 4].try_into().unwrap()) as u64;
            let nonce = start + offset;
            job.verify(nonce)?;
            hits.push(nonce);
        }
        drop(data);
        slot.readback_buf.unmap();
        Ok((hits, capped))
    }
}

impl NonceSearcher for WgpuSearcher {
    fn name(&self) -> String {
        format!(
            "wgpu {} ({} items x {} nonces)",
            self.adapter_name, self.global_size, self.iters
        )
    }

    fn preferred_batch(&self) -> u64 {
        (self.global_size as u64)
            .saturating_mul(self.iters as u64)
            .saturating_mul(PREFERRED_CHUNKS)
    }

    fn search(&mut self, job: &SearchJob, start: u64, count: u64) -> Result<Vec<u64>> {
        let (hits, capped) = self.search_capped(job, start, count)?;
        if capped {
            bail!("wgpu hit buffer overflowed ({WGPU_MAX_HITS} hits); retry with smaller batch");
        }
        Ok(hits)
    }

    fn search_capped(
        &mut self,
        job: &SearchJob,
        start: u64,
        count: u64,
    ) -> Result<(Vec<u64>, bool)> {
        check_range(start, count)?;
        let templates = job.templates();
        self.upload_preimages(&templates);

        // Split large batches into pipelined chunks across NUM_SLOTS buffers so
        // the GPU always has queued work while the CPU maps and verifies earlier chunks.
        let chunk_target =
            ((self.global_size as u64) * (self.iters as u64)).clamp(1 << 20, u32::MAX as u64);
        let mut all_hits = Vec::new();
        let mut any_capped = false;
        let mut inflight = std::collections::VecDeque::with_capacity(NUM_SLOTS);
        let mut done = 0u64;
        let mut chunk_idx = 0usize;

        while done < count {
            let chunk_len = (count - done).min(chunk_target) as u32;
            let chunk_start = start + done;
            let slot_idx = chunk_idx % NUM_SLOTS;
            let iters = if chunk_len >= 1024 { self.iters } else { 1 };
            let sub = self.submit_slot(slot_idx, &templates, chunk_start, chunk_len, iters);
            inflight.push_back((slot_idx, sub, chunk_start));
            if inflight.len() == NUM_SLOTS {
                let (prev_slot, prev_sub, prev_start) = inflight.pop_front().unwrap();
                let (hits, capped) = self.readback_slot(prev_slot, prev_sub, job, prev_start)?;
                all_hits.extend(hits);
                any_capped |= capped;
            }
            done += chunk_len as u64;
            chunk_idx += 1;
        }
        while let Some((prev_slot, prev_sub, prev_start)) = inflight.pop_front() {
            let (hits, capped) = self.readback_slot(prev_slot, prev_sub, job, prev_start)?;
            all_hits.extend(hits);
            any_capped |= capped;
        }

        all_hits.sort_unstable();
        Ok((all_hits, any_capped))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2_header::{hashes, HEADER_LEN, NONCE_OFFSET};
    use crate::v2_search::CpuSearcher;

    #[test]
    #[ignore = "requires a wgpu-capable hardware GPU adapter"]
    fn wgpu_search_kernel_finds_exactly_the_cpu_hits() {
        let chain_id: [u8; 32] = std::array::from_fn(|i| (i as u8).wrapping_mul(13));
        let mut header = [0u8; HEADER_LEN];
        for (i, byte) in header.iter_mut().enumerate() {
            *byte = (i as u8).wrapping_mul(17);
        }
        let mut target = [0xffu8; 32];
        target[31] = 0x03;
        let mut job = SearchJob::new(header, &chain_id, target);
        let mut gpu = WgpuSearcher::setup(0, 256, 4).unwrap();

        for &start in &[0u64, 0xffff_fe00, 0x00ff_ffff_ffff_ff00, u64::MAX - 1023] {
            let gpu_hits = gpu.search(&job, start, 1024).unwrap();
            let cpu_hits = CpuSearcher::new(2).search(&job, start, 1024).unwrap();
            assert_eq!(gpu_hits, cpu_hits, "start {start:#x}");
            assert!(!gpu_hits.is_empty());
        }

        // Inclusive target boundary: lowest id in batch matches; one below does not.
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
            let mut h = job.header;
            h[offset] ^= 0x40;
            let changed = SearchJob::new(h, &chain_id, job.target);
            assert_eq!(
                gpu.search(&changed, 0, 1024).unwrap(),
                CpuSearcher::new(2).search(&changed, 0, 1024).unwrap()
            );
            assert_ne!(gpu.search(&changed, 0, 1024).unwrap(), base);
        }

        // All-ones target overflows the 64-hit buffer and sets capped=true.
        job.target = [0xff; 32];
        let (capped, overflowed) = gpu.search_capped(&job, 0, 1024).unwrap();
        assert_eq!(capped.len(), WGPU_MAX_HITS);
        assert!(overflowed);
        job.target = target;
        assert!(!gpu.search_capped(&job, 0, 1024).unwrap().1);
    }

    #[test]
    #[ignore = "requires a wgpu-capable hardware GPU adapter"]
    fn wgpu_diverse_header_and_batch_corpus() {
        let mut gpu = WgpuSearcher::setup(0, 64, 1).unwrap();
        let base_header: [u8; HEADER_LEN] = std::array::from_fn(|i| (i as u8).wrapping_mul(17));
        let base_chain: [u8; 32] = std::array::from_fn(|i| (i as u8).wrapping_mul(13));
        let mut cases = vec![(base_header, base_chain)];
        let mut chain = base_chain;
        chain[31] ^= 0x80;
        cases.push((base_header, chain));
        for &offset in &[0, 32, 36, 50, 54, 62, 70, 102] {
            let mut h = base_header;
            h[offset] ^= 0x80;
            cases.push((h, base_chain));
        }
        for (case_index, (header, chain_id)) in cases.into_iter().enumerate() {
            let count = [1u64, 2, 7, 16][case_index % 4];
            let start = if case_index % 2 == 0 {
                0xffff_ffffu64 - 3
            } else {
                u64::MAX - (count - 1)
            };
            let job = SearchJob::new(header, &chain_id, [0xff; 32]);
            let hits = gpu.search(&job, start, count).unwrap();
            assert_eq!(hits.len(), count as usize);
            for (idx, &nonce) in hits.iter().enumerate() {
                assert_eq!(nonce, start + idx as u64);
                let mut cpu_header = header;
                cpu_header[NONCE_OFFSET..NONCE_OFFSET + 8].copy_from_slice(&nonce.to_le_bytes());
                assert_eq!(
                    job.block_id(nonce),
                    hashes(&cpu_header, &chain_id).unwrap().2
                );
            }
        }
    }
}
