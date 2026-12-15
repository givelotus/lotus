//! Experimental `wgpu` (WebGPU in Rust) backend for the Lotus search kernel.
//!
//! Directly reuses `wallets/node-pwa/src/mining/blake3.wgsl` (the `search`
//! compute entry point) behind the existing [`NonceSearcher`] trait and
//! `--v2-device wgpu` selector, leaving OpenCL (`--v2-device gpu`) untouched.

use std::convert::TryInto;

use eyre::{bail, eyre, Result};
use wgpu::util::DeviceExt;

use crate::v2_search::{check_range, NonceSearcher, SearchJob, ID_LEN, WORK_LEN};

const SHADER_SOURCE: &str = include_str!("../../../wallets/node-pwa/src/mining/blake3.wgsl");

const WORKGROUP_SIZE: u32 = 64;
const MAX_GROUPS_X: u32 = 65535;
const WORK_NONCE_OFFSET: u32 = 28;
const ID_WORK_OFFSET: u32 = 46;
const MAX_HITS: usize = 4096;
/// `SearchOutput`: 8 words `firstDigest` + 1 word `hitCount` + `MAX_HITS` offset words.
const SEARCH_OUTPUT_WORDS: usize = 8 + 1 + MAX_HITS;
const SEARCH_OUTPUT_BYTES: u64 = (SEARCH_OUTPUT_WORDS * 4) as u64;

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
    preimages_buf: wgpu::Buffer,
    params_buf: wgpu::Buffer,
    search_output_buf: wgpu::Buffer,
    readback_buf: wgpu::Buffer,
    adapter_name: String,
    preferred_batch: u64,
    zero_header: [u8; 36],
}

impl WgpuSearcher {
    pub fn setup(gpu_index: usize, preferred_batch: u64) -> Result<Self> {
        let instance = wgpu::Instance::default();
        let adapters: Vec<_> = instance.enumerate_adapters(wgpu::Backends::all());
        if adapters.is_empty() {
            bail!("no wgpu GPU adapters found");
        }
        let adapter = adapters
            .into_iter()
            .nth(gpu_index)
            .ok_or_else(|| eyre!("wgpu gpu_index {gpu_index} out of range"))?;
        let info = adapter.get_info();
        let adapter_name = format!("wgpu {} ({:?})", info.name, info.backend);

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
        let params_buf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("params"),
            contents: &[0u8; 12 * 4],
            usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_DST,
        });
        let search_output_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("search-output"),
            size: SEARCH_OUTPUT_BYTES,
            usage: wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC,
            mapped_at_creation: false,
        });
        let readback_buf = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("search-readback"),
            size: SEARCH_OUTPUT_BYTES,
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let bind_group_layout = pipeline.get_bind_group_layout(0);
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("lotus-search-bg"),
            layout: &bind_group_layout,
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

        let batch = preferred_batch.clamp(WORKGROUP_SIZE as u64, u32::MAX as u64);
        Ok(Self {
            device,
            queue,
            pipeline,
            bind_group,
            preimages_buf,
            params_buf,
            search_output_buf,
            readback_buf,
            adapter_name,
            preferred_batch: batch,
            zero_header: [0u8; 36],
        })
    }

    fn dispatch_chunk(
        &mut self,
        job: &SearchJob,
        start: u64,
        count: u32,
    ) -> Result<(Vec<u64>, bool)> {
        let templates = job.templates();
        let mut preimages = [0u32; 68];
        preimages[0] = WORK_NONCE_OFFSET;
        preimages[1] = WORK_LEN as u32;
        preimages[2] = ID_WORK_OFFSET;
        preimages[3] = ID_LEN as u32;
        preimages[4..68].copy_from_slice(&templates[..64]);

        let mut params = [0u32; 12];
        params[0] = start as u32;
        params[1] = count;
        params[2] = (start >> 32) as u32;
        params[3] = 0;
        params[4..12].copy_from_slice(&templates[64..72]);

        self.queue
            .write_buffer(&self.preimages_buf, 0, &u32_slice_as_bytes(&preimages));
        self.queue
            .write_buffer(&self.params_buf, 0, &u32_slice_as_bytes(&params));
        // Clear firstDigest + hitCount (first 9 u32 words = 36 bytes).
        self.queue
            .write_buffer(&self.search_output_buf, 0, &self.zero_header);

        let total_groups = count.div_ceil(WORKGROUP_SIZE);
        let groups_x = total_groups.min(MAX_GROUPS_X);
        let groups_y = total_groups.div_ceil(groups_x);

        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("lotus-search-enc"),
            });
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("lotus-search-pass"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.bind_group, &[]);
            pass.dispatch_workgroups(groups_x, groups_y, 1);
        }
        encoder.copy_buffer_to_buffer(
            &self.search_output_buf,
            0,
            &self.readback_buf,
            0,
            SEARCH_OUTPUT_BYTES,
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
        let hit_count = u32::from_le_bytes(data[32..36].try_into().unwrap()) as usize;
        let capped = hit_count > MAX_HITS;
        let stored = hit_count.min(MAX_HITS);
        let mut hits = Vec::with_capacity(stored);
        for i in 0..stored {
            let base = 36 + i * 4;
            let offset = u32::from_le_bytes(data[base..base + 4].try_into().unwrap()) as u64;
            let nonce = start + offset;
            job.verify(nonce)?;
            hits.push(nonce);
        }
        drop(data);
        self.readback_buf.unmap();
        Ok((hits, capped))
    }
}

impl NonceSearcher for WgpuSearcher {
    fn name(&self) -> String {
        self.adapter_name.clone()
    }

    fn preferred_batch(&self) -> u64 {
        self.preferred_batch
    }

    fn search(&mut self, job: &SearchJob, start: u64, count: u64) -> Result<Vec<u64>> {
        let (hits, capped) = self.search_capped(job, start, count)?;
        if capped {
            bail!("wgpu hit buffer overflowed ({MAX_HITS} hits); retry with smaller batch");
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
        let mut all_hits = Vec::new();
        let mut any_capped = false;
        let mut done = 0u64;
        // Max nonces per 2D dispatch is MAX_GROUPS_X * MAX_GROUPS_X * 64, capped to u32::MAX.
        let max_chunk = (1u64 << 26).min(u32::MAX as u64);
        while done < count {
            let chunk = (count - done).min(max_chunk) as u32;
            let (hits, capped) = self.dispatch_chunk(job, start + done, chunk)?;
            all_hits.extend(hits);
            any_capped |= capped;
            done += chunk as u64;
        }
        Ok((all_hits, any_capped))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v2_header::HEADER_LEN;
    use crate::v2_search::CpuSearcher;

    #[test]
    #[ignore = "requires a wgpu-capable GPU adapter"]
    fn wgpu_search_matches_cpu_hits() {
        let mut header = [0u8; HEADER_LEN];
        for (i, b) in header.iter_mut().enumerate() {
            *b = (i as u8).wrapping_mul(37).wrapping_add(11);
        }
        let chain_id = [0x55u8; 32];
        // ~1 in 256 hit rate so 4096 nonces yields ~16 hits.
        let mut target = [0xffu8; 32];
        target[31] = 0x00;
        let job = SearchJob::new(header, &chain_id, target);

        let mut cpu = CpuSearcher::new(0);
        let mut gpu = WgpuSearcher::setup(0, 4096).expect("wgpu setup");
        let start = (1u64 << 32) - 512; // cross u32 carry boundary
        let mut cpu_hits = cpu.search(&job, start, 4096).unwrap();
        let mut gpu_hits = gpu.search(&job, start, 4096).unwrap();
        cpu_hits.sort_unstable();
        gpu_hits.sort_unstable();
        assert!(!cpu_hits.is_empty(), "expected at least one hit");
        assert_eq!(gpu_hits, cpu_hits);
    }
}
