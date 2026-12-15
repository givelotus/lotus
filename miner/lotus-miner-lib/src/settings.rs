use std::io::Write;

use clap::{crate_description, crate_version, load_yaml, App};
use config::{Config, ConfigError, File};
use serde::Deserialize;

pub const DEFAULT_URL: &str = "http://127.0.0.1:10604";
pub const DEFAULT_USER: &str = "lotus";
pub const DEFAULT_PASSWORD: &str = "lotus";
pub const DEFAULT_RPC_POLL_INTERVAL: i64 = 3;
pub const FOLDER_DIR: &str = ".lotus-miner";
pub const DEFAULT_KERNEL_SIZE: i64 = 21;
pub const DEFAULT_GPU_INDEX: i64 = 0;

#[derive(Debug, Deserialize)]
pub struct ConfigSettings {
    #[serde(default)]
    pub chain: Chain,
    pub scrypt_work_size: u32,
    pub rpc_url: String,
    pub rpc_user: String,
    pub rpc_password: String,
    pub rpc_poll_interval: i64,
    pub mine_to_address: String,
    pub kernel_size: i64,
    pub gpu_index: i64,
    /// `v1` (160-byte SHA-256 header) or `v2` (134-byte BLAKE3 header).
    #[serde(default)]
    pub protocol: Protocol,
    #[serde(default)]
    pub v2: V2Settings,
    #[serde(default)]
    pub genesis: GenesisSettings,
}

/// Offline genesis grind; active when `header` is set. Nonces are kept as
/// text because they use the full unsigned 64-bit range.
#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct GenesisSettings {
    pub header: String,
    pub body_hash: String,
    pub start_nonce: String,
    pub nonce_count: String,
    pub results_file: String,
    pub stop_target: String,
}

/// Lotus V2 options; ignored unless `protocol = "v2"`.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct V2Settings {
    /// `pool` (getminingjob/submitminingshare) or `solo`
    /// (getrawunsolvedblock/submitblock).
    pub mode: String,
    /// Pool worker id; empty means `mine_to_address`.
    pub worker_id: String,
    /// `gpu` or `cpu`.
    pub device: String,
    pub cpu_threads: i64,
    /// OpenCL work items per batch and nonces per work item.
    pub global_size: i64,
    pub iters: i64,
    /// Stop after this many accepted blocks; 0 runs forever.
    pub max_blocks: i64,
    /// Seconds to benchmark the searcher instead of mining; 0 mines.
    pub bench_seconds: i64,
}

impl Default for V2Settings {
    fn default() -> Self {
        Self {
            mode: "pool".to_string(),
            worker_id: String::new(),
            device: "gpu".to_string(),
            cpu_threads: 0,
            global_size: 1 << 20,
            iters: 16,
            max_blocks: 0,
            bench_seconds: 0,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    #[default]
    V1,
    V2,
}

const DEFAULT_CONFIG_FILE_CONTENT: &str = r#"mine_to_address = ""
rpc_url = "http://127.0.0.1:10604"
rpc_poll_interval = 3
rpc_user = "lotus"
rpc_password = "lotus"
gpu_index = 0
kernel_size = 23
"#;

impl ConfigSettings {
    pub fn load(expect_mine_to_address: bool) -> Result<Self, ConfigError> {
        let mut s = Config::new();

        // Set defaults
        let yaml = load_yaml!("cli.yaml");
        let matches = App::from_yaml(yaml)
            .about(crate_description!())
            .author(env!("CARGO_PKG_AUTHORS"))
            .version(crate_version!())
            .get_matches();
        let home_dir = match dirs::home_dir() {
            Some(some) => some,
            None => return Err(ConfigError::Message("no home directory".to_string())),
        };
        s.set_default("chain", "lotus")?;
        s.set_default("scrypt_work_size", 1024)?;
        s.set_default("rpc_url", DEFAULT_URL)?;
        s.set_default("rpc_poll_interval", DEFAULT_RPC_POLL_INTERVAL)?;
        s.set_default("rpc_user", DEFAULT_USER)?;
        s.set_default("rpc_password", DEFAULT_PASSWORD)?;
        s.set_default("kernel_size", DEFAULT_KERNEL_SIZE)?;
        s.set_default("gpu_index", DEFAULT_GPU_INDEX)?;
        s.set_default("protocol", "v1")?;
        s.set_default("mine_to_address", "")?;

        // Load config from file
        let default_config = home_dir;
        let default_config_folder = default_config.join(FOLDER_DIR);
        let default_config_toml = default_config_folder.join("config.toml");
        let default_config = default_config_folder.join("config");
        let default_config_str = default_config.to_str().unwrap();
        let config_path = match matches.value_of("config") {
            Some(config_path) => config_path,
            None => {
                if !default_config_toml.exists() {
                    if let Err(err) = std::fs::create_dir_all(&default_config_folder) {
                        eprintln!(
                            "Error: Couldn't create default config folder {}: {}",
                            default_config_folder.to_string_lossy(),
                            err
                        );
                    }
                    match std::fs::File::create(&default_config_toml) {
                        Ok(mut file) => {
                            if let Err(err) = file.write_all(DEFAULT_CONFIG_FILE_CONTENT.as_bytes())
                            {
                                eprintln!(
                                    "Error: Couldn't write default config toml file {}: {}",
                                    default_config_toml.to_string_lossy(),
                                    err
                                );
                            }
                        }
                        Err(err) => {
                            eprintln!(
                                "Error: Couldn't create default config toml file {}: {}",
                                default_config_toml.to_string_lossy(),
                                err
                            );
                        }
                    };
                }
                default_config_str
            }
        };
        s.merge(File::with_name(config_path).required(false))?;

        if let Some(chain) = matches.value_of("chain") {
            s.set("chain", chain)?;
        }

        // Set bind address from cmd line
        if let Some(rpc_url) = matches.value_of("rpc_url") {
            s.set("rpc_url", rpc_url)?;
        }

        // Set the bitcoin network
        if let Some(rpc_poll_interval) = matches.value_of("rpc_poll_interval") {
            s.set(
                "rpc_poll_interval",
                rpc_poll_interval.parse::<i64>().unwrap(),
            )?;
        }

        // Set bind address from cmd line
        if let Some(rpc_password) = matches.value_of("rpc_password") {
            s.set("rpc_password", rpc_password)?;
        }

        // Set the bitcoin network
        if let Some(rpc_user) = matches.value_of("rpc_user") {
            s.set("rpc_user", rpc_user)?;
        }

        // Set the bitcoin network
        if let Some(mine_to_address) = matches.value_of("mine_to_address") {
            s.set("mine_to_address", mine_to_address)?;
        }
        // Set the bitcoin network
        if let Some(kernel_size) = matches.value_of("kernel_size") {
            s.set("kernel_size", kernel_size.parse::<i64>().unwrap())?;
        }

        // Set the GPU index
        if let Some(gpu_index) = matches.value_of("gpu_index") {
            s.set("gpu_index", gpu_index.parse::<i64>().unwrap())?;
        }

        if let Some(protocol) = matches.value_of("protocol") {
            s.set("protocol", protocol)?;
        }
        for (arg, key) in [
            ("v2_mode", "v2.mode"),
            ("worker_id", "v2.worker_id"),
            ("v2_device", "v2.device"),
        ] {
            if let Some(value) = matches.value_of(arg) {
                s.set(key, value)?;
            }
        }
        for (arg, key) in [
            ("cpu_threads", "v2.cpu_threads"),
            ("v2_global_size", "v2.global_size"),
            ("v2_iters", "v2.iters"),
            ("max_blocks", "v2.max_blocks"),
            ("bench", "v2.bench_seconds"),
        ] {
            if let Some(value) = matches.value_of(arg) {
                let value = value
                    .parse::<i64>()
                    .map_err(|_| ConfigError::Message(format!("--{arg} must be an integer")))?;
                s.set(key, value)?;
            }
        }

        for (arg, key) in [
            ("genesis_header", "genesis.header"),
            ("genesis_body_hash", "genesis.body_hash"),
            ("start_nonce", "genesis.start_nonce"),
            ("nonce_count", "genesis.nonce_count"),
            ("results_file", "genesis.results_file"),
            ("stop_target", "genesis.stop_target"),
        ] {
            if let Some(value) = matches.value_of(arg) {
                s.set(key, value)?;
            }
        }

        let benchmarking = matches
            .value_of("bench")
            .is_some_and(|seconds| seconds != "0");
        let config: Self = s.try_into()?;
        // Benchmarks and the genesis grind contact no node and pay no one.
        if expect_mine_to_address && !benchmarking && config.needs_mine_to_address() {
            return Err(ConfigError::Message(format!(
                "Must set mine_to_address config option. You can find it in {}.toml",
                std::fs::canonicalize(config_path)
                    .map(|path| path.to_string_lossy().to_string())
                    .unwrap_or_else(|_| config_path.to_string())
            )));
        }
        Ok(config)
    }

    /// Whether this run mines to an address that must be configured.
    pub fn needs_mine_to_address(&self) -> bool {
        self.mine_to_address.is_empty() && self.genesis.header.is_empty()
    }
}

/// Selects the header format and proof-of-work together; never inferred from RPC.
#[derive(Debug, Clone, Copy, Default, Deserialize, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Chain {
    #[default]
    Lotus,
    Dogecoin,
}
impl Chain {
    pub fn header_len(self) -> usize {
        match self {
            Self::Lotus => 160,
            Self::Dogecoin => 80,
        }
    }
}
