//! Production `wgpu` (WebGPU in Rust: Vulkan, DirectX 12, Metal) backend for
//! the Lotus search kernel.
//!
//! Uses `miner/kernels/lotus_v2_search.wgsl` (which adapts `compress()` from
//! `wallets/node-pwa/src/mining/blake3.wgsl` into the same batched `iters`
//! loop shape as `miner/kernels/lotus_v2_search.cl`). Every hit reported by
//! the GPU is re-hashed and verified on the CPU before being returned.

use std::convert::TryInto;

use eyre::{bail, eyre, Result};
use wgpu::util::DeviceExt;

use crate::v2_search::{check_range, NonceSearcher, SearchJob, TEMPLATE_WORDS};

const SHADER_SOURCE: &str = include_str!("../../kernels/lotus_v2_search.wgsl");

const WORKGROUP_SIZE: u32 = 64;
const MAX_GROUPS_X: u32 = 65535;
pub const WGPU_MAX_HITS: usize = 64;
/// `HitOutput`: 1 word `hit_count` + 64 `hits_lo` + 64 `hits_hi`.
const HIT_OUTPUT_WORDS: usize = 1 + WGPU_MAX_HITS + WGPU_MAX_HITS;
const HIT_OUTPUT_BYTES: u64 = (HIT_OUTPUT_WORDS * 4) as u64;

fn u32_slice_as_bytes(words: &[u32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(words.len() * 4);
    for &w in words {
        bytes.extend_from_slice(&w.to_le_bytes());
    }
    bytes
}

pub struct WgpuSearcher {
    device: wgpu::Device,
    queue: wgpu::Queue,
    pipeline: wgpu::ComputePipeline,
    bind_group: wgpu::BindGroup,
    templates_buf: wgpu::Buffer,
    params_buf: wgpu::Buffer,
    hit_out_buf: wgpu::Buffer,
    readback_buf: wgpu::Buffer,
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
            label: Some("lotus-v2-search-wgsl"),
            source: wgpu::ShaderSource::Wgsl(SHADER_SOURCE.into()),
        });

        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("lotus-v2-search-pipeline"),
            layout: None,
            module: &shader,
            entry_point: Some("search_nonces"),
            compilation_options: Default::default(),
            cache: None,
        });

        let templates_buf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("templates"),
            contents: &[0u8; TEMPLATE_WORDS * 4],
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
        });
        let params_buf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("params"),
            contents: &[0u8; 8 * 4],
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });
        let hit_out_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("hit-out"),
            size: HIT_OUTPUT_BYTES,
            usage: wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let readback_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("hit-readback"),
            size: HIT_OUTPUT_BYTES,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let bind_group_layout = pipeline.get_bind_group_layout(0);
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("lotus-v2-search-bg"),
            layout: &bind_group_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: templates_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: params_buf.as_entire_binding(),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: hit_out_buf.as_entire_binding(),
                },
            ],
        });

        Ok(Self {
            device,
            queue,
            pipeline,
            bind_group,
            templates_buf,
            params_buf,
            hit_out_buf,
            readback_buf,
            adapter_name,
            global_size,
            iters,
        })
    }

    pub fn device_name(&self) -> &str {
        &self.adapter_name
    }

    fn dispatch_exact(
        &mut self,
        job: &SearchJob,
        start: u64,
        stride: u32,
        iters: u32,
    ) -> Result<(Vec<u64>, bool)> {
        let templates = job.templates();
        let total = (stride as u64) * (iters as u64);
        let params: [u32; 8] = [
            start as u32,
            (start >> 32) as u32,
            iters,
            stride,
            total as u32,
            (total >> 32) as u32,
            0,
            0,
        ];

        self.queue
            .write_buffer(&self.templates_buf, 0, &u32_slice_as_bytes(&templates));
        self.queue
            .write_buffer(&self.params_buf, 0, &u32_slice_as_bytes(&params));
        // Clear hit_count (first 4 bytes).
        self.queue.write_buffer(&self.hit_out_buf, 0, &[0u8; 4]);

        let total_groups = stride.div_ceil(WORKGROUP_SIZE);
        let groups_x = total_groups.min(MAX_GROUPS_X);
        let groups_y = total_groups.div_ceil(groups_x);

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("lotus-v2-search-enc"),
            });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("lotus-v2-search-pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.bind_group, &[]);
            pass.dispatch_workgroups(groups_x, groups_y, 1);
        }
        encoder.copy_buffer_to_buffer(
            &self.hit_out_buf,
            0,
            &self.readback_buf,
            0,
            HIT_OUTPUT_BYTES,
        );
        self.queue.submit(Some(encoder.finish()));

        let slice = self.readback_buf.slice(..);
        let (tx, rx) = std::sync::mpsc::channel();
        slice.map_async(wgpu::MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        self.device.poll(wgpu::Maintain::Wait);
        rx.recv()
            .map_err(|e| eyre!("wgpu readback channel failed: {e}"))?
            .map_err(|e| eyre!("wgpu buffer map failed: {e}"))?;

        let data = slice.get_mapped_range();
        let hit_count = u32::from_le_bytes(data[0..4].try_into().unwrap()) as usize;
        let capped = hit_count > WGPU_MAX_HITS;
        let stored = hit_count.min(WGPU_MAX_HITS);
        let mut hits = Vec::with_capacity(stored);
        let lo_base = 4;
        let hi_base = 4 + WGPU_MAX_HITS * 4;
        for i in 0..stored {
            let lo = u32::from_le_bytes(
                data[lo_base + i * 4..lo_base + i * 4 + 4]
                    .try_into()
                    .unwrap(),
            );
            let hi = u32::from_le_bytes(
                data[hi_base + i * 4..hi_base + i * 4 + 4]
                    .try_into()
                    .unwrap(),
            );
            let nonce = (lo as u64) | ((hi as u64) << 32);
            job.verify(nonce)?;
            hits.push(nonce);
        }
        drop(data);
        self.readback_buf.unmap();
        hits.sort_unstable();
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
        (self.global_size as u64) * (self.iters as u64)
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
        let full_batch = self.preferred_batch();
        if count == full_batch {
            return self.dispatch_exact(job, start, self.global_size as u32, self.iters);
        }
        // Support arbitrary counts (e.g. self-checks, genesis tail ranges, tests).
        let mut all_hits = Vec::new();
        let mut any_capped = false;
        let mut done = 0u64;
        while done < count {
            let rem = count - done;
            if rem >= full_batch {
                let (hits, capped) =
                    self.dispatch_exact(job, start + done, self.global_size as u32, self.iters)?;
                all_hits.extend(hits);
                any_capped |= capped;
                done += full_batch;
            } else {
                let chunk = rem.min(u32::MAX as u64) as u32;
                let (hits, capped) = self.dispatch_exact(job, start + done, chunk, 1)?;
                all_hits.extend(hits);
                any_capped |= capped;
                done += chunk as u64;
            }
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
