use std::{convert::TryFrom, path::Path, sync::Arc, time::Duration};

use lotus_miner_lib::{
    backend::{self, BackendKind, DevicePreference, SelectedSearcher},
    genesis::{self, GenesisWork, GrindConfig, ResultsFile},
    settings::{Chain, Protocol},
    v2_gpu::V2GpuSearcher,
    v2_mine::{self, V2MinerConfig},
    v2_rpc,
    v2_search::CpuSearcher,
    ConfigSettings, Log, Server,
};

fn select_v2_searcher(
    config: &ConfigSettings,
) -> Result<SelectedSearcher, Box<dyn std::error::Error>> {
    let v2 = &config.v2;
    let pref = DevicePreference::parse(&v2.device)?;
    Ok(backend::select_searcher(
        pref,
        config.gpu_index as usize,
        usize::try_from(v2.global_size)?,
        u32::try_from(v2.iters)?,
        v2.cpu_threads.max(0) as usize,
    )?)
}

/// Offline genesis grind: no node, no previous block. See `genesis.rs`.
fn run_genesis(config: ConfigSettings) -> Result<(), Box<dyn std::error::Error>> {
    let settings = &config.genesis;
    let work = GenesisWork::from_hex(&settings.header, &settings.body_hash)?;
    let start = if settings.start_nonce.is_empty() {
        0
    } else {
        genesis::parse_nonce(&settings.start_nonce)?
    };
    let count = if settings.nonce_count.is_empty() {
        // The rest of the nonce space (all but the last nonce from 0).
        (u64::MAX - start).saturating_add(1)
    } else {
        genesis::parse_nonce(&settings.nonce_count)?
    };
    let stop_target = if settings.stop_target.is_empty() {
        None
    } else {
        Some(genesis::parse_target_number(&settings.stop_target)?)
    };
    let grind_config = GrindConfig {
        start,
        count,
        stop_target,
        report_interval: Duration::from_secs(10),
    };
    grind_config.check()?;
    let cpu_threads = config.v2.cpu_threads.max(0) as usize;
    let mut reference = CpuSearcher::new(cpu_threads);
    let mut selected = select_v2_searcher(&config)?;
    let results_path = if settings.results_file.is_empty() {
        match selected.kind {
            BackendKind::OpenCl => format!("genesis-gpu{}.txt", config.gpu_index),
            BackendKind::Wgpu => format!("genesis-wgpu{}.txt", config.gpu_index),
            BackendKind::Cpu => "genesis-cpu.txt".to_string(),
        }
    } else {
        settings.results_file.clone()
    };
    let (mut results, best) = ResultsFile::open(Path::new(&results_path), &work, start)?;
    eprintln!(
        "genesis grind: nonces {start}..={} ({count}), results in {results_path}",
        start + (count - 1)
    );
    if let Some(best) = best {
        eprintln!("best so far from {results_path}: {}", best.line());
    }
    if selected.kind == BackendKind::OpenCl {
        eprintln!(
            "device: {}",
            lotus_miner_lib::v2_gpu::device_info(config.gpu_index as usize)?
        );
        // The kernel against the CPU on this header, before any long run:
        // a small launch, then one full batch of the configured size.
        let mut small = V2GpuSearcher::setup(config.gpu_index as usize, 256, 4)?;
        let hits = genesis::check_agreement(&mut small, &mut reference, &work, start, 1024)?;
        let batch = selected.searcher.preferred_batch();
        let full = genesis::check_agreement(
            selected.searcher.as_mut(),
            &mut reference,
            &work,
            start,
            batch,
        )?;
        eprintln!(
            "GPU and CPU agree on this header: {hits} hits in 1024 nonces, {full} in {batch}"
        );
    } else if selected.kind == BackendKind::Wgpu {
        let hits = genesis::check_agreement(
            selected.searcher.as_mut(),
            &mut reference,
            &work,
            start,
            1024,
        )?;
        eprintln!("wgpu and CPU agree on this header: {hits} hits in 1024 nonces");
    }
    eprintln!("searching with {}", selected.searcher.name());
    results.note(&format!(
        "start {start} count {count} on {}",
        selected.searcher.name()
    ))?;
    let outcome = genesis::grind(
        selected.searcher.as_mut(),
        &mut reference,
        &work,
        &grind_config,
        best,
        &mut results,
    )?;
    eprintln!(
        "genesis grind stopped: {} nonces in {:.1} s = {:.2} MH/s; {}; best {}",
        outcome.hashed,
        outcome.seconds,
        outcome.hashed as f64 / outcome.seconds.max(1e-9) / 1e6,
        match (outcome.reached_stop_target, outcome.next) {
            (true, _) => "stop target reached".to_string(),
            (false, None) => "range done".to_string(),
            (false, Some(next)) => format!("next nonce {next}"),
        },
        outcome
            .best
            .map_or_else(|| "none".to_string(), |best| best.line())
    );
    Ok(())
}

/// The pool URL and worker name of a mining run, or why it cannot start.
fn pool_target(config: &ConfigSettings) -> Result<(String, String), Box<dyn std::error::Error>> {
    if config.v2.mode != "pool" {
        return Err(format!(
            "unsupported mining mode {:?}; Lotus mining uses the HTTP pool API (set --network testnet|mainnet or --pool-url to https://testnet.lotus.net, https://mainnet.lotus.net, or your node's pool address)",
            config.v2.mode
        )
        .into());
    }
    let pool_url = v2_rpc::normalize_pool_url(config.effective_pool_url())?;
    let worker_id =
        v2_rpc::resolve_worker_id(&config.mine_to_address, &config.v2.worker_id, &pool_url)?;
    Ok((pool_url, worker_id))
}

async fn run_lotus_pool(config: ConfigSettings) -> Result<(), Box<dyn std::error::Error>> {
    if config.chain != Chain::Lotus && config.v2.bench_seconds <= 0 {
        return Err("Lotus pool mining requires --chain lotus".into());
    }
    // Settle where to mine and whom to pay before any device or network is touched.
    let target = if config.v2.bench_seconds > 0 {
        None
    } else {
        Some(pool_target(&config)?)
    };
    let selected = select_v2_searcher(&config)?;
    let mut searcher = selected.searcher;
    let Some((pool_url, worker_id)) = target else {
        let result = tokio::task::spawn_blocking(move || {
            v2_mine::bench(
                searcher.as_mut(),
                Duration::from_secs(config.v2.bench_seconds as u64),
            )
        })
        .await??;
        println!(
            "Bench: {} hashed {} nonces in {:.3} s over {} batches = {:.2} MH/s",
            result.searcher,
            result.hashes,
            result.seconds,
            result.batches,
            result.rate() / 1e6
        );
        return Ok(());
    };
    let miner_config = V2MinerConfig {
        pool_url,
        worker_id,
        message: config.v2.message.clone(),
        poll_interval: Duration::from_secs(config.rpc_poll_interval.max(1) as u64),
        max_blocks: (config.v2.max_blocks > 0).then_some(config.v2.max_blocks as u64),
        max_shares_per_batch: 8,
        report_interval: Duration::from_secs(10),
    };
    let log = Log::new();
    let stats = v2_mine::run(miner_config, searcher, &log).await?;
    println!(
        "Mining stopped: {} blocks, {} shares accepted, {} rejected, {} jobs, {} hashes",
        stats.blocks, stats.shares_accepted, stats.shares_rejected, stats.jobs, stats.hashes
    );
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config: ConfigSettings = ConfigSettings::load(true)?;
    if !config.genesis.header.is_empty() && config.v2.bench_seconds <= 0 {
        return tokio::task::spawn_blocking(move || {
            run_genesis(config).map_err(|err| err.to_string())
        })
        .await?
        .map_err(Into::into);
    }
    // A benchmark always measures the current Lotus header's hasher.
    // Default Lotus runs always use the HTTP pool path; Dogecoin and explicit
    // legacy (`--protocol v1`) runs use the legacy RPC Server.
    if config.v2.bench_seconds > 0
        || (config.chain == Chain::Lotus && config.protocol == Protocol::V2)
    {
        return run_lotus_pool(config).await;
    }
    let report_hashrate_interval = Duration::from_secs(10);
    let server = Arc::new(Server::from_config(config, report_hashrate_interval));
    tokio::spawn({
        let server = Arc::clone(&server);
        async move {
            loop {
                tokio::time::sleep(report_hashrate_interval).await;
                if let Some(hashrate) = server.log().hashrates().last() {
                    println!("{}", hashrate);
                }
            }
        }
    });
    server.run().await?;

    Ok(())
}
