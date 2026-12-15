//! Backend selection with automatic OpenCL -> wgpu -> CPU fallback, start-up
//! self-check against the CPU reference implementation, and startup rate probe.

use std::{
    path::Path,
    time::{Duration, Instant},
};

use eyre::{bail, Result};

use crate::{
    v2_gpu::{self, V2GpuSearcher},
    v2_header::HEADER_LEN,
    v2_search::{CpuSearcher, NonceSearcher, SearchJob},
    wgpu_search::WgpuSearcher,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DevicePreference {
    Auto,
    OpenCl,
    Wgpu,
    Cpu,
}

impl DevicePreference {
    pub fn parse(value: &str) -> Result<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "" | "auto" => Ok(Self::Auto),
            "opencl" | "gpu" => Ok(Self::OpenCl),
            "wgpu" => Ok(Self::Wgpu),
            "cpu" => Ok(Self::Cpu),
            other => bail!("unknown device {other:?} (expected auto, opencl, wgpu, or cpu)"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackendKind {
    OpenCl,
    Wgpu,
    Cpu,
}

impl BackendKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::OpenCl => "opencl",
            Self::Wgpu => "wgpu",
            Self::Cpu => "cpu",
        }
    }
}

pub struct SelectedSearcher {
    pub kind: BackendKind,
    pub device_label: String,
    pub measured_rate_hps: f64,
    pub searcher: Box<dyn NonceSearcher>,
}

/// Deterministic known header + target (~1/64 hit rate) crossing the u32 carry
/// boundary, used for the start-up self-check on every backend.
fn self_check_job() -> (SearchJob, u64, u64) {
    let mut header = [0u8; HEADER_LEN];
    for (i, b) in header.iter_mut().enumerate() {
        *b = (i as u8).wrapping_mul(17);
    }
    let chain_id: [u8; 32] = std::array::from_fn(|i| (i as u8).wrapping_mul(13));
    let mut target = [0xffu8; 32];
    target[31] = 0x03;
    let job = SearchJob::new(header, &chain_id, target);
    (job, 0xffff_fe00, 1024)
}

/// Run the start-up self-check comparing `searcher` against the CPU reference
/// on a known header and known nonce window.
pub fn run_self_check(searcher: &mut dyn NonceSearcher) -> Result<()> {
    let (job, start, count) = self_check_job();
    let expected = CpuSearcher::new(2).search(&job, start, count)?;
    if expected.is_empty() {
        bail!("internal error: self-check reference produced no hits");
    }
    let mut got = searcher.search(&job, start, count)?;
    got.sort_unstable();
    if got != expected {
        bail!(
            "self-check mismatch on {}: got {} hits, expected {}",
            searcher.name(),
            got.len(),
            expected.len()
        );
    }
    Ok(())
}

/// Measure a quick startup hash rate (one batch or ~150 ms) with an impossible
/// target so the miner can report its chosen backend and measured rate at start.
fn measure_startup_rate(searcher: &mut dyn NonceSearcher) -> Result<f64> {
    let header = [0x42u8; HEADER_LEN];
    let chain_id = [0x24u8; 32];
    let job = SearchJob::new(header, &chain_id, [0u8; 32]);
    let batch = searcher.preferred_batch().max(1);
    let min_time = Duration::from_millis(120);
    let started = Instant::now();
    let mut hashed = 0u64;
    let mut nonce = 0u64;
    loop {
        let _ = searcher.search(&job, nonce, batch)?;
        hashed = hashed.saturating_add(batch);
        nonce = nonce.wrapping_add(batch);
        let elapsed = started.elapsed();
        if elapsed >= min_time || hashed >= batch.saturating_mul(8) {
            return Ok(hashed as f64 / elapsed.as_secs_f64().max(1e-6));
        }
    }
}

fn check_opencl_env_override() -> Result<()> {
    if let Ok(path) = std::env::var("LOTUS_OPENCL_LIBRARY") {
        let trimmed = path.trim();
        if trimmed.is_empty() || !Path::new(trimmed).is_file() {
            bail!("OpenCL library not found at LOTUS_OPENCL_LIBRARY={trimmed:?}");
        }
    }
    Ok(())
}

fn try_opencl(gpu_index: usize, global_size: usize, iters: u32) -> Result<SelectedSearcher> {
    check_opencl_env_override()?;
    let res = std::panic::catch_unwind(|| -> Result<SelectedSearcher> {
        let device_label = v2_gpu::device_info(gpu_index)?;
        // Self-check with a small 256x4 = 1024-nonce OpenCL searcher (matching
        // V2GpuSearcher's exact-batch contract) before allocating the full batch.
        let mut checker = V2GpuSearcher::setup(gpu_index, 256, 4)?;
        run_self_check(&mut checker)?;
        let mut searcher = V2GpuSearcher::setup(gpu_index, global_size, iters)?;
        let rate = measure_startup_rate(&mut searcher)?;
        Ok(SelectedSearcher {
            kind: BackendKind::OpenCl,
            device_label,
            measured_rate_hps: rate,
            searcher: Box::new(searcher),
        })
    });
    match res {
        Ok(inner) => inner,
        Err(_) => bail!("OpenCL runtime panicked during initialization"),
    }
}

fn try_wgpu(gpu_index: usize, global_size: usize, iters: u32) -> Result<SelectedSearcher> {
    let res = std::panic::catch_unwind(|| -> Result<SelectedSearcher> {
        let mut searcher = WgpuSearcher::setup(gpu_index, global_size, iters)?;
        let device_label = searcher.device_name().to_string();
        run_self_check(&mut searcher)?;
        let rate = measure_startup_rate(&mut searcher)?;
        Ok(SelectedSearcher {
            kind: BackendKind::Wgpu,
            device_label,
            measured_rate_hps: rate,
            searcher: Box::new(searcher),
        })
    });
    match res {
        Ok(inner) => inner,
        Err(_) => bail!("wgpu runtime panicked during initialization"),
    }
}

fn try_cpu(cpu_threads: usize) -> Result<SelectedSearcher> {
    let mut searcher = CpuSearcher::new(cpu_threads);
    let device_label = searcher.name();
    run_self_check(&mut searcher)?;
    let rate = measure_startup_rate(&mut searcher)?;
    Ok(SelectedSearcher {
        kind: BackendKind::Cpu,
        device_label,
        measured_rate_hps: rate,
        searcher: Box::new(searcher),
    })
}

/// Select and self-check the mining backend according to `pref`.
///
/// - `Auto`: OpenCL -> wgpu -> CPU, logging one plain line on each fallback.
/// - Forced (`OpenCl`, `Wgpu`, `Cpu`): fails with an error if that backend
///   cannot be used (never silently falls back).
pub fn select_searcher(
    pref: DevicePreference,
    gpu_index: usize,
    global_size: usize,
    iters: u32,
    cpu_threads: usize,
) -> Result<SelectedSearcher> {
    let selected = match pref {
        DevicePreference::OpenCl => try_opencl(gpu_index, global_size, iters)?,
        DevicePreference::Wgpu => try_wgpu(gpu_index, global_size, iters)?,
        DevicePreference::Cpu => try_cpu(cpu_threads)?,
        DevicePreference::Auto => match try_opencl(gpu_index, global_size, iters) {
            Ok(s) => s,
            Err(ocl_err) => {
                eprintln!("OpenCL unavailable ({ocl_err}); trying wgpu...");
                match try_wgpu(gpu_index, global_size, iters) {
                    Ok(s) => s,
                    Err(wgpu_err) => {
                        eprintln!(
                            "wgpu unavailable ({wgpu_err}); falling back to CPU (far slower than GPU)."
                        );
                        try_cpu(cpu_threads)?
                    }
                }
            }
        },
    };
    eprintln!(
        "Chose backend: {} ({}) — self-check passed, measured {:.2} MH/s",
        selected.kind.label(),
        selected.device_label,
        selected.measured_rate_hps / 1e6
    );
    Ok(selected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_preference_parses_all_values() {
        assert_eq!(
            DevicePreference::parse("auto").unwrap(),
            DevicePreference::Auto
        );
        assert_eq!(DevicePreference::parse("").unwrap(), DevicePreference::Auto);
        assert_eq!(
            DevicePreference::parse("opencl").unwrap(),
            DevicePreference::OpenCl
        );
        assert_eq!(
            DevicePreference::parse("gpu").unwrap(),
            DevicePreference::OpenCl
        );
        assert_eq!(
            DevicePreference::parse("wgpu").unwrap(),
            DevicePreference::Wgpu
        );
        assert_eq!(
            DevicePreference::parse("cpu").unwrap(),
            DevicePreference::Cpu
        );
        assert!(DevicePreference::parse("cuda").is_err());
    }

    #[test]
    fn cpu_self_check_passes() {
        let mut cpu = CpuSearcher::new(2);
        run_self_check(&mut cpu).unwrap();
    }

    #[test]
    fn forced_opencl_failure_falls_back_in_auto_mode_and_errors_when_forced() {
        // Point OpenCL at a missing library to verify both behaviors:
        // 1. Forced OpenCL returns an error (no fallback).
        // 2. Auto mode skips OpenCL and succeeds on wgpu or CPU.
        std::env::set_var("LOTUS_OPENCL_LIBRARY", "/nonexistent/libOpenCL.so.999");
        let forced = select_searcher(DevicePreference::OpenCl, 0, 256, 4, 2);
        let auto = select_searcher(DevicePreference::Auto, 0, 256, 4, 2);
        std::env::remove_var("LOTUS_OPENCL_LIBRARY");

        assert!(
            forced.is_err(),
            "forced opencl must error when library is missing"
        );
        let selected = auto.expect("auto mode must fall back to wgpu or cpu");
        assert_ne!(selected.kind, BackendKind::OpenCl);
        assert!(selected.measured_rate_hps > 0.0);
    }
}
