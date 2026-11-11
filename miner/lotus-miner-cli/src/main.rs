use std::{convert::TryFrom, sync::Arc, time::Duration};

use lotus_miner_lib::{
    settings::{Chain, Protocol},
    v2_gpu::V2GpuSearcher,
    v2_mine::{self, V2MinerConfig, V2Mode},
    v2_search::{CpuSearcher, NonceSearcher},
    ConfigSettings, Log, Server,
};

fn v2_searcher(
    config: &ConfigSettings,
) -> Result<Box<dyn NonceSearcher>, Box<dyn std::error::Error>> {
    let v2 = &config.v2;
    Ok(match v2.device.as_str() {
        "cpu" => Box::new(CpuSearcher::new(v2.cpu_threads.max(0) as usize)),
        "gpu" => Box::new(V2GpuSearcher::setup(
            config.gpu_index as usize,
            usize::try_from(v2.global_size)?,
            u32::try_from(v2.iters)?,
        )?),
        other => return Err(format!("unknown V2 device {other:?} (gpu or cpu)").into()),
    })
}

async fn run_v2(config: ConfigSettings) -> Result<(), Box<dyn std::error::Error>> {
    if config.chain != Chain::Lotus {
        return Err("--protocol v2 requires --chain lotus".into());
    }
    let mut searcher = v2_searcher(&config)?;
    if config.v2.bench_seconds > 0 {
        if config.v2.device == "gpu" {
            println!(
                "V2 bench device: {}",
                lotus_miner_lib::v2_gpu::device_info(config.gpu_index as usize)?
            );
        }
        let result = tokio::task::spawn_blocking(move || {
            v2_mine::bench(
                searcher.as_mut(),
                Duration::from_secs(config.v2.bench_seconds as u64),
            )
        })
        .await??;
        println!(
            "V2 bench: {} hashed {} nonces in {:.3} s over {} batches = {:.2} MH/s",
            result.searcher,
            result.hashes,
            result.seconds,
            result.batches,
            result.rate() / 1e6
        );
        return Ok(());
    }
    let mode = match config.v2.mode.as_str() {
        "pool" => V2Mode::Pool {
            worker_id: if config.v2.worker_id.is_empty() {
                config.mine_to_address.clone()
            } else {
                config.v2.worker_id.clone()
            },
        },
        "solo" => V2Mode::Solo {
            address: config.mine_to_address.clone(),
        },
        other => return Err(format!("unknown V2 mode {other:?} (pool or solo)").into()),
    };
    let v2_config = V2MinerConfig {
        rpc_url: config.rpc_url.clone(),
        rpc_user: config.rpc_user.clone(),
        rpc_password: config.rpc_password.clone(),
        mode,
        poll_interval: Duration::from_secs(config.rpc_poll_interval.max(1) as u64),
        max_blocks: (config.v2.max_blocks > 0).then_some(config.v2.max_blocks as u64),
        max_shares_per_batch: 8,
        report_interval: Duration::from_secs(10),
    };
    let log = Log::new();
    let stats = v2_mine::run(v2_config, searcher, &log).await?;
    println!(
        "V2 mining stopped: {} blocks, {} shares accepted, {} rejected, {} jobs, {} hashes",
        stats.blocks, stats.shares_accepted, stats.shares_rejected, stats.jobs, stats.hashes
    );
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config: ConfigSettings = ConfigSettings::load(true)?;
    if config.protocol == Protocol::V2 {
        return run_v2(config).await;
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
