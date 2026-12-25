use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use eframe::egui::{
    self, pos2, vec2, Align2, Color32, ColorImage, CornerRadius, FontId, Frame, Margin, Mesh, Pos2,
    RichText, ScrollArea, Sense, Shape, Stroke, StrokeKind, TextEdit, TextureHandle,
    TextureOptions,
};
use lotus_miner_lib::{
    backend::{self, DevicePreference},
    chrono, settings,
    v2_mine::{self, V2MinerConfig, V2RunControl, V2Stats},
    v2_rpc, ConfigSettings, Log, LogEntry, LogSeverity, Miner,
};
use serde::{Deserialize, Serialize};
use tokio::runtime::Runtime;

use crate::theme::{self, LotusPalette, ThemeMode};

const BENCHMARK_DURATION_SECS: u64 = 5;
const MAX_LOG_ENTRIES: usize = 2_000;
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const MIN_INTENSITY: u32 = 12;
const MAX_INTENSITY: u32 = 24;

pub fn intensity_from_global_size(global_size: usize) -> u32 {
    global_size
        .max(1usize << MIN_INTENSITY)
        .ilog2()
        .clamp(MIN_INTENSITY, MAX_INTENSITY)
}

pub fn global_size_from_intensity(intensity: u32) -> usize {
    1usize << intensity.clamp(MIN_INTENSITY, MAX_INTENSITY)
}

fn format_compact_nonces(count: u64) -> String {
    if count >= 1_000_000_000 {
        format!("{:.1}B", count as f64 / 1e9)
    } else if count >= 1_000_000 {
        format!("{:.1}M", count as f64 / 1e6)
    } else if count >= 1_000 {
        format!("{:.0}K", count as f64 / 1e3)
    } else {
        count.to_string()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkPreset {
    Testnet,
    Mainnet,
    Custom,
}

impl NetworkPreset {
    pub fn from_pool_url(url: &str) -> Self {
        let normalized = url.trim().trim_end_matches('/').to_ascii_lowercase();
        if normalized == settings::TESTNET_POOL_URL || normalized == "testnet.lotus.net" {
            Self::Testnet
        } else if normalized == settings::MAINNET_POOL_URL || normalized == "mainnet.lotus.net" {
            Self::Mainnet
        } else {
            Self::Custom
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum BackendChoice {
    #[default]
    Auto,
    OpenCl,
    Wgpu,
    Cpu,
}

impl BackendChoice {
    fn from_config_str(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "opencl" | "gpu" => Self::OpenCl,
            "wgpu" => Self::Wgpu,
            "cpu" => Self::Cpu,
            _ => Self::Auto,
        }
    }

    fn as_preference(self) -> DevicePreference {
        match self {
            Self::Auto => DevicePreference::Auto,
            Self::OpenCl => DevicePreference::OpenCl,
            Self::Wgpu => DevicePreference::Wgpu,
            Self::Cpu => DevicePreference::Cpu,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Auto => "Auto (OpenCL -> wgpu -> CPU)",
            Self::OpenCl => "OpenCL",
            Self::Wgpu => "wgpu",
            Self::Cpu => "CPU",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct GuiSettings {
    pub backend: BackendChoice,
    pub gpu_index: usize,
    pub payout_address: String,
    pub worker_label: String,
    /// Optional text for the coinbase of a block the pool finds on our jobs.
    pub message: String,
    #[serde(alias = "rpc_url")]
    pub pool_url: String,
    #[serde(alias = "rpc_poll_interval")]
    pub poll_interval: u64,
    pub global_size: usize,
    pub iters: u32,
    pub cpu_threads: usize,
    pub theme: ThemeMode,
}

impl Default for GuiSettings {
    fn default() -> Self {
        let defaults = settings::V2Settings::default();
        Self {
            backend: BackendChoice::Auto,
            gpu_index: settings::DEFAULT_GPU_INDEX.max(0) as usize,
            payout_address: String::new(),
            worker_label: String::new(),
            message: String::new(),
            pool_url: settings::DEFAULT_POOL_URL.to_string(),
            poll_interval: settings::DEFAULT_RPC_POLL_INTERVAL.max(1) as u64,
            global_size: defaults.global_size.max(256) as usize,
            iters: defaults.iters.max(1) as u32,
            cpu_threads: defaults.cpu_threads.max(0) as usize,
            theme: ThemeMode::default(),
        }
    }
}

impl GuiSettings {
    /// The pool URL and worker name to mine with, or the message to show
    /// instead of starting. Nothing is sent to the pool before this passes.
    pub fn pool_target(&self) -> Result<(String, String), String> {
        let pool_url = v2_rpc::normalize_pool_url(&self.pool_url)
            .map_err(|err| format!("Invalid pool URL: {err}"))?;
        let worker_id =
            v2_rpc::resolve_worker_id(&self.payout_address, &self.worker_label, &pool_url)
                .map_err(|err| err.to_string())?;
        Ok((pool_url, worker_id))
    }

    pub fn from_config(config: &ConfigSettings) -> Self {
        Self {
            backend: BackendChoice::from_config_str(&config.v2.device),
            gpu_index: config.gpu_index.max(0) as usize,
            payout_address: config.mine_to_address.clone(),
            worker_label: config.v2.worker_id.clone(),
            message: config.v2.message.clone(),
            pool_url: config.effective_pool_url().to_string(),
            poll_interval: config.rpc_poll_interval.max(1) as u64,
            global_size: config.v2.global_size.max(256) as usize,
            iters: config.v2.iters.max(1) as u32,
            cpu_threads: config.v2.cpu_threads.max(0) as usize,
            theme: ThemeMode::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum HashrateZoom {
    #[default]
    T10m,
    T1h,
    T1d,
    Max,
}

impl HashrateZoom {
    fn duration(self) -> Option<chrono::Duration> {
        match self {
            Self::T10m => Some(chrono::Duration::minutes(10)),
            Self::T1h => Some(chrono::Duration::hours(1)),
            Self::T1d => Some(chrono::Duration::days(1)),
            Self::Max => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum LogFilter {
    #[default]
    All,
    WarnPlus,
    ErrorsOnly,
}

impl LogFilter {
    fn matches(self, severity: LogSeverity) -> bool {
        match self {
            Self::All => true,
            Self::WarnPlus => matches!(
                severity,
                LogSeverity::Warn | LogSeverity::Error | LogSeverity::Bug
            ),
            Self::ErrorsOnly => matches!(severity, LogSeverity::Error | LogSeverity::Bug),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
enum WorkerState {
    #[default]
    Idle,
    Starting,
    Connecting,
    Mining,
    PoolUnreachable,
    Stopping,
    Benchmarking,
    Error(String),
}

impl WorkerState {
    fn is_busy(&self) -> bool {
        matches!(
            self,
            Self::Starting
                | Self::Connecting
                | Self::Mining
                | Self::PoolUnreachable
                | Self::Stopping
                | Self::Benchmarking
        )
    }

    fn is_pulsing(&self) -> bool {
        matches!(
            self,
            Self::Starting
                | Self::Connecting
                | Self::Mining
                | Self::PoolUnreachable
                | Self::Benchmarking
        )
    }

    fn label(&self) -> &str {
        match self {
            Self::Idle => "Idle",
            Self::Starting => "Initializing...",
            Self::Connecting => "Connecting...",
            Self::Mining => "Mining",
            Self::PoolUnreachable => "Reconnecting...",
            Self::Stopping => "Stopping...",
            Self::Benchmarking => "Benchmarking...",
            Self::Error(_) => "Error",
        }
    }

    fn pill_colors(&self, p: &LotusPalette) -> (Color32, Color32, Color32, Color32) {
        match self {
            Self::Idle => (
                p.ink_muted,
                p.surface_subtle,
                p.border_default,
                p.ink_secondary,
            ),
            Self::Mining => (p.success, p.success_bg, p.success_border, p.success_text),
            Self::Benchmarking => (p.info, p.info_bg, p.info_border, p.info_text),
            Self::Starting | Self::Connecting | Self::PoolUnreachable | Self::Stopping => {
                (p.warning, p.warning_bg, p.warning_border, p.warning_text)
            }
            Self::Error(_) => (p.danger, p.danger_bg, p.danger_border, p.danger_text),
        }
    }
}

#[derive(Debug, Default)]
struct SharedStatus {
    state: WorkerState,
    backend_label: Option<String>,
    device_name: Option<String>,
    measured_mh_s: Option<f64>,
    last_stats: V2Stats,
}

struct WindowSample {
    age_ms: f64,
    mh_s: f64,
    timestamp: chrono::DateTime<chrono::Local>,
}

struct ChartWindowStats {
    samples: Vec<WindowSample>,
    max_age_ms: f64,
    max_mh_s: f64,
    avg_mh_s: f64,
}

pub struct MinerApp {
    settings: GuiSettings,
    detected_opencl_devices: Vec<String>,
    rt: Runtime,
    log: Arc<Log>,
    logs: Vec<LogEntry>,
    status: Arc<Mutex<SharedStatus>>,
    active_control: Option<Arc<V2RunControl>>,
    hashrate_zoom: HashrateZoom,
    log_filter: LogFilter,
    last_seen_jobs: u64,
    logo_texture: Option<TextureHandle>,
    applied_theme: Option<ThemeMode>,
    palette: LotusPalette,
    mining_started_at: Option<Instant>,
    copied_logs_until: Option<Instant>,
    pending_restart: bool,
    session_stats_offset: V2Stats,
}

impl MinerApp {
    pub fn new(cc: &eframe::CreationContext<'_>, initial_config: Option<ConfigSettings>) -> Self {
        let mut settings = initial_config
            .as_ref()
            .map(GuiSettings::from_config)
            .unwrap_or_default();

        if let Some(storage) = cc.storage {
            if let Some(saved) = eframe::get_value::<GuiSettings>(storage, eframe::APP_KEY) {
                settings = saved;
            }
        }
        if settings.pool_url.trim().is_empty() {
            settings.pool_url = settings::DEFAULT_POOL_URL.to_string();
        }

        let palette = theme::apply_theme(&cc.egui_ctx, settings.theme);

        let logo_texture = eframe::icon_data::from_png_bytes(include_bytes!("../assets/icon.png"))
            .ok()
            .map(|icon| {
                let image = ColorImage::from_rgba_unmultiplied(
                    [icon.width as usize, icon.height as usize],
                    &icon.rgba,
                );
                cc.egui_ctx
                    .load_texture("lotus_miner_logo", image, TextureOptions::LINEAR)
            });

        let detected_opencl_devices =
            std::panic::catch_unwind(Miner::list_device_names).unwrap_or_default();

        let log = Arc::new(Log::new());
        log.info(
            "Lotus Miner ready. Enter your payout address and click Start Mining or Benchmark.",
        );

        let applied_theme = Some(settings.theme);

        Self {
            settings,
            detected_opencl_devices,
            rt: Runtime::new().expect("failed to create tokio runtime"),
            log,
            logs: Vec::new(),
            status: Arc::new(Mutex::new(SharedStatus::default())),
            active_control: None,
            hashrate_zoom: HashrateZoom::default(),
            log_filter: LogFilter::default(),
            last_seen_jobs: 0,
            logo_texture,
            applied_theme,
            palette,
            mining_started_at: None,
            copied_logs_until: None,
            pending_restart: false,
            session_stats_offset: V2Stats::default(),
        }
    }

    fn drain_logs(&mut self) {
        let mut fresh = self.log.get_logs_and_clear();
        let saw_pool_error = fresh.iter().any(|entry| {
            let msg = entry.to_string();
            (entry.severity == LogSeverity::Error && msg.contains("cannot get a mining job"))
                || (entry.severity == LogSeverity::Warn && msg.contains("pool rate limited"))
        });
        if !fresh.is_empty() {
            self.logs.append(&mut fresh);
            if self.logs.len() > MAX_LOG_ENTRIES {
                let overflow = self.logs.len() - MAX_LOG_ENTRIES;
                self.logs.drain(..overflow);
            }
        }
        let current_jobs = self
            .active_control
            .as_ref()
            .map(|c| c.snapshot().jobs)
            .unwrap_or(0);
        let got_new_job = current_jobs > self.last_seen_jobs;
        if got_new_job {
            self.last_seen_jobs = current_jobs;
        }
        let latest_hashrate = self
            .log
            .hashrates()
            .last()
            .map(|entry| entry.hashrate / 1e6);
        let mut should_restart = false;
        {
            let mut status = self.status.lock().unwrap();
            if matches!(
                status.state,
                WorkerState::Connecting | WorkerState::Mining | WorkerState::PoolUnreachable
            ) {
                if got_new_job {
                    status.state = WorkerState::Mining;
                } else if saw_pool_error {
                    status.state = WorkerState::PoolUnreachable;
                }
                if matches!(status.state, WorkerState::Mining) {
                    if let Some(mh_s) = latest_hashrate {
                        status.measured_mh_s = Some(mh_s);
                    }
                }
            }
            if matches!(status.state, WorkerState::Idle) && self.pending_restart {
                self.session_stats_offset.hashes = self
                    .session_stats_offset
                    .hashes
                    .saturating_add(status.last_stats.hashes);
                self.session_stats_offset.jobs = self
                    .session_stats_offset
                    .jobs
                    .saturating_add(status.last_stats.jobs);
                self.session_stats_offset.shares_accepted = self
                    .session_stats_offset
                    .shares_accepted
                    .saturating_add(status.last_stats.shares_accepted);
                self.session_stats_offset.shares_rejected = self
                    .session_stats_offset
                    .shares_rejected
                    .saturating_add(status.last_stats.shares_rejected);
                self.session_stats_offset.blocks = self
                    .session_stats_offset
                    .blocks
                    .saturating_add(status.last_stats.blocks);
                self.pending_restart = false;
                should_restart = true;
            } else if matches!(status.state, WorkerState::Idle | WorkerState::Error(_)) {
                self.pending_restart = false;
                self.mining_started_at = None;
            }
        }
        if should_restart {
            self.start_mining_internal(true);
        }
    }

    fn start_mining(&mut self) {
        self.start_mining_internal(false);
    }

    fn start_mining_internal(&mut self, preserve_session: bool) {
        let (pool_url, worker_id) = match self.settings.pool_target() {
            Ok(target) => target,
            Err(msg) => {
                self.log.error(&msg);
                self.status.lock().unwrap().state = WorkerState::Error(msg);
                return;
            }
        };

        let control = Arc::new(V2RunControl::new());
        self.active_control = Some(Arc::clone(&control));
        self.last_seen_jobs = 0;
        self.pending_restart = false;
        if !preserve_session {
            self.session_stats_offset = V2Stats::default();
            self.mining_started_at = Some(Instant::now());
        } else if self.mining_started_at.is_none() {
            self.mining_started_at = Some(Instant::now());
        }

        {
            let mut status = self.status.lock().unwrap();
            status.state = WorkerState::Starting;
            status.last_stats = V2Stats::default();
        }

        let settings = self.settings.clone();
        let log = Arc::clone(&self.log);
        let status = Arc::clone(&self.status);

        log.info(format!(
            "Starting mining to {pool_url} as {worker_id} with backend={} (GPU index {})...",
            settings.backend.label(),
            settings.gpu_index
        ));

        self.rt.spawn(async move {
            let pref = settings.backend.as_preference();
            let gpu_index = settings.gpu_index;
            let global_size = settings.global_size.max(256);
            let iters = settings.iters.max(1);
            let cpu_threads = settings.cpu_threads;

            let selected = match tokio::task::spawn_blocking(move || {
                backend::select_searcher(pref, gpu_index, global_size, iters, cpu_threads)
            })
            .await
            {
                Ok(Ok(selected)) => selected,
                Ok(Err(err)) => {
                    let msg = format!("Backend initialization failed: {err:#}");
                    log.error(&msg);
                    status.lock().unwrap().state = WorkerState::Error(msg);
                    return;
                }
                Err(err) => {
                    let msg = format!("Backend task failed: {err}");
                    log.error(&msg);
                    status.lock().unwrap().state = WorkerState::Error(msg);
                    return;
                }
            };

            let startup_mh_s = selected.measured_rate_hps / 1e6;
            log.info(format!(
                "Selected backend: {} ({}) — startup probe {:.2} MH/s",
                selected.kind.label(),
                selected.device_label,
                startup_mh_s
            ));

            {
                let mut st = status.lock().unwrap();
                st.backend_label = Some(selected.kind.label().to_string());
                st.device_name = Some(selected.device_label.clone());
                st.measured_mh_s = Some(startup_mh_s);
                if control.is_stopped() {
                    st.state = WorkerState::Idle;
                    log.info("Mining stopped before loop started.");
                    return;
                }
                st.state = WorkerState::Connecting;
            }

            let miner_config = V2MinerConfig {
                pool_url,
                worker_id,
                message: settings.message.clone(),
                poll_interval: Duration::from_secs(settings.poll_interval.max(1)),
                max_blocks: None,
                max_shares_per_batch: 8,
                report_interval: Duration::from_secs(5),
            };

            match v2_mine::run_cancellable(
                miner_config,
                selected.searcher,
                &log,
                Arc::clone(&control),
            )
            .await
            {
                Ok(final_stats) => {
                    log.info(format!(
                        "Mining stopped ({} blocks, {} shares accepted, {} rejected, {} jobs).",
                        final_stats.blocks,
                        final_stats.shares_accepted,
                        final_stats.shares_rejected,
                        final_stats.jobs
                    ));
                    let mut st = status.lock().unwrap();
                    st.last_stats = final_stats;
                    st.state = WorkerState::Idle;
                }
                Err(err) => {
                    let msg = format!("Mining error: {err:#}");
                    log.error(&msg);
                    let mut st = status.lock().unwrap();
                    st.last_stats = control.snapshot();
                    st.state = WorkerState::Error(msg);
                }
            }
        });
    }

    fn stop_mining(&mut self) {
        self.pending_restart = false;
        if let Some(control) = &self.active_control {
            control.request_stop();
            let mut status = self.status.lock().unwrap();
            if matches!(
                status.state,
                WorkerState::Starting
                    | WorkerState::Connecting
                    | WorkerState::Mining
                    | WorkerState::PoolUnreachable
            ) {
                status.state = WorkerState::Stopping;
            }
            self.log.info("Stop requested...");
        }
    }

    fn request_live_tuning_restart(&mut self, reason: &str) {
        if let Some(control) = &self.active_control {
            self.pending_restart = true;
            control.request_stop();
            let mut status = self.status.lock().unwrap();
            if matches!(
                status.state,
                WorkerState::Starting
                    | WorkerState::Connecting
                    | WorkerState::Mining
                    | WorkerState::PoolUnreachable
            ) {
                status.state = WorkerState::Stopping;
            }
            self.log.info(format!("{reason} — applying..."));
        }
    }

    fn start_benchmark(&mut self) {
        {
            let mut status = self.status.lock().unwrap();
            status.state = WorkerState::Benchmarking;
        }

        let settings = self.settings.clone();
        let log = Arc::clone(&self.log);
        let status = Arc::clone(&self.status);

        log.info(format!(
            "Running {BENCHMARK_DURATION_SECS}-second benchmark with backend={} (GPU index {})...",
            settings.backend.label(),
            settings.gpu_index
        ));

        self.rt.spawn(async move {
            let pref = settings.backend.as_preference();
            let gpu_index = settings.gpu_index;
            let global_size = settings.global_size.max(256);
            let iters = settings.iters.max(1);
            let cpu_threads = settings.cpu_threads;

            let result = tokio::task::spawn_blocking(move || {
                let mut selected =
                    backend::select_searcher(pref, gpu_index, global_size, iters, cpu_threads)?;
                let kind = selected.kind.label().to_string();
                let device = selected.device_label.clone();
                let bench = v2_mine::bench(
                    selected.searcher.as_mut(),
                    Duration::from_secs(BENCHMARK_DURATION_SECS),
                )?;
                Ok::<_, eyre::Report>((kind, device, bench))
            })
            .await;

            match result {
                Ok(Ok((kind, device, bench))) => {
                    let mh_s = bench.rate() / 1e6;
                    log.report_hashrate(bench.rate());
                    log.info(format!(
                        "Benchmark complete on {kind} ({device}): {} nonces in {:.2}s ({} batches) = {:.2} MH/s",
                        bench.hashes, bench.seconds, bench.batches, mh_s
                    ));
                    let mut st = status.lock().unwrap();
                    st.backend_label = Some(kind);
                    st.device_name = Some(device);
                    st.measured_mh_s = Some(mh_s);
                    st.state = WorkerState::Idle;
                }
                Ok(Err(err)) => {
                    let msg = format!("Benchmark failed: {err:#}");
                    log.error(&msg);
                    status.lock().unwrap().state = WorkerState::Error(msg);
                }
                Err(err) => {
                    let msg = format!("Benchmark task failed: {err}");
                    log.error(&msg);
                    status.lock().unwrap().state = WorkerState::Error(msg);
                }
            }
        });
    }

    fn current_stats(&self, last_stats: &V2Stats, state: &WorkerState) -> V2Stats {
        let base = if matches!(
            state,
            WorkerState::Connecting
                | WorkerState::Mining
                | WorkerState::PoolUnreachable
                | WorkerState::Stopping
        ) {
            if let Some(control) = &self.active_control {
                control.snapshot()
            } else {
                last_stats.clone()
            }
        } else {
            last_stats.clone()
        };
        V2Stats {
            hashes: base.hashes.saturating_add(self.session_stats_offset.hashes),
            jobs: base.jobs.saturating_add(self.session_stats_offset.jobs),
            shares_accepted: base
                .shares_accepted
                .saturating_add(self.session_stats_offset.shares_accepted),
            shares_rejected: base
                .shares_rejected
                .saturating_add(self.session_stats_offset.shares_rejected),
            blocks: base.blocks.saturating_add(self.session_stats_offset.blocks),
        }
    }

    fn collect_chart_window(&self) -> ChartWindowStats {
        let now = chrono::Local::now();
        let window = self.hashrate_zoom.duration();
        let hashrates = self.log.hashrates();

        let mut samples = Vec::new();
        let mut max_age_ms = 0.0_f64;
        let mut max_mh_s = 0.0_f64;
        let mut sum_mh_s = 0.0_f64;

        for entry in hashrates.iter() {
            let age = now.signed_duration_since(entry.timestamp);
            if age < chrono::Duration::zero() {
                continue;
            }
            if let Some(limit) = window {
                if age > limit {
                    continue;
                }
            }
            let age_ms = age.num_milliseconds().max(0) as f64;
            let mh_s = (entry.hashrate / 1e6).max(0.0);
            samples.push(WindowSample {
                age_ms,
                mh_s,
                timestamp: entry.timestamp,
            });
            if age_ms > max_age_ms {
                max_age_ms = age_ms;
            }
            if mh_s > max_mh_s {
                max_mh_s = mh_s;
            }
            sum_mh_s += mh_s;
        }

        let avg_mh_s = if samples.is_empty() {
            0.0
        } else {
            sum_mh_s / (samples.len() as f64)
        };

        ChartWindowStats {
            samples,
            max_age_ms,
            max_mh_s,
            avg_mh_s,
        }
    }

    fn render_sidebar(
        &mut self,
        ctx: &egui::Context,
        state: &WorkerState,
        is_busy: bool,
        can_stop: bool,
    ) {
        let p = self.palette;
        let panel_frame = Frame::new()
            .fill(p.sidebar_bg)
            .inner_margin(Margin::symmetric(16, 12));

        egui::SidePanel::left("settings_panel")
            .resizable(true)
            .default_width(324.0)
            .min_width(276.0)
            .max_width(600.0)
            .frame(panel_frame)
            .show(ctx, |ui| {
                // Brand header with embedded Lotus icon + theme toggle
                ui.horizontal(|ui| {
                    if let Some(tex) = &self.logo_texture {
                        ui.add(
                            egui::Image::new((tex.id(), vec2(34.0, 34.0)))
                                .corner_radius(CornerRadius::same(8)),
                        );
                    }
                    ui.vertical(|ui| {
                        ui.spacing_mut().item_spacing.y = 1.0;
                        ui.label(
                            RichText::new("Lotus Miner")
                                .size(17.0)
                                .strong()
                                .color(p.ink_primary),
                        );
                        ui.label(
                            RichText::new("XPI Proof-of-Work")
                                .size(11.0)
                                .color(p.ink_muted),
                        );
                    });
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        theme::segmented_control(
                            ui,
                            &p,
                            &mut self.settings.theme,
                            &[(ThemeMode::Dark, "Dark"), (ThemeMode::Light, "Light")],
                            true,
                        );
                    });
                });

                ui.add_space(6.0);
                ui.separator();
                ui.add_space(4.0);

                // Configuration form + action buttons inside a vertical scroll area
                ScrollArea::vertical()
                    .id_salt("sidebar_scroll")
                    .auto_shrink([false, false])
                    .show(ui, |ui| {
                        ui.spacing_mut().item_spacing.y = 4.0;
                        let content_width = (ui.available_width() - 2.0).max(200.0);
                        ui.set_max_width(content_width);
                        let field_width = content_width;
                        ui.add_enabled_ui(!is_busy, |ui| {
                            theme::section_label(ui, &p, "Network");
                            let mut active_network =
                                NetworkPreset::from_pool_url(&self.settings.pool_url);
                            if theme::segmented_control_full_width(
                                ui,
                                &p,
                                &mut active_network,
                                &[
                                    (NetworkPreset::Mainnet, "Mainnet"),
                                    (NetworkPreset::Testnet, "Testnet"),
                                    (NetworkPreset::Custom, "Custom"),
                                ],
                                !is_busy,
                                field_width,
                            ) {
                                match active_network {
                                    NetworkPreset::Testnet => {
                                        self.settings.pool_url =
                                            settings::TESTNET_POOL_URL.to_string();
                                    }
                                    NetworkPreset::Mainnet => {
                                        self.settings.pool_url =
                                            settings::MAINNET_POOL_URL.to_string();
                                    }
                                    NetworkPreset::Custom => {}
                                }
                            }

                            ui.add_space(5.0);
                            theme::section_label(ui, &p, "Pool URL");
                            ui.add_sized(
                                vec2(field_width, 26.0),
                                TextEdit::singleline(&mut self.settings.pool_url)
                                    .hint_text("https://mainnet.lotus.net or host:port")
                                    .margin(Margin::symmetric(8, 4)),
                            );

                            ui.add_space(5.0);
                            theme::section_label(ui, &p, "Payout Address");
                            ui.add_sized(
                                vec2(field_width, 26.0),
                                TextEdit::singleline(&mut self.settings.payout_address)
                                    .hint_text("xpi1...")
                                    .font(egui::TextStyle::Monospace)
                                    .margin(Margin::symmetric(8, 4)),
                            );

                            ui.add_space(5.0);
                            theme::section_label(ui, &p, "Worker Label");
                            ui.add_sized(
                                vec2(field_width, 26.0),
                                TextEdit::singleline(&mut self.settings.worker_label)
                                    .hint_text("miner (optional)")
                                    .margin(Margin::symmetric(8, 4)),
                            );

                            ui.add_space(5.0);
                            theme::section_label(ui, &p, "Block Message");
                            ui.add_sized(
                                vec2(field_width, 26.0),
                                TextEdit::singleline(&mut self.settings.message)
                                    .hint_text("Written in a block you find (optional)")
                                    .margin(Margin::symmetric(8, 4)),
                            );
                            let message_bytes = self.settings.message.len();
                            if message_bytes > 0 {
                                ui.horizontal(|ui| {
                                    ui.label(format!(
                                        "{message_bytes} / {} bytes",
                                        v2_rpc::MAX_MESSAGE_BYTES
                                    ));
                                    if let Some(warning) =
                                        v2_rpc::shortened_warning(&self.settings.message)
                                    {
                                        ui.colored_label(p.warning, "⚠").on_hover_text(warning);
                                    }
                                });
                            }

                            ui.add_space(5.0);
                            theme::section_label(ui, &p, "Compute Backend");
                            egui::ComboBox::from_id_salt("backend_combo")
                                .selected_text(self.settings.backend.label())
                                .width(field_width)
                                .show_ui(ui, |ui| {
                                    for choice in [
                                        BackendChoice::Auto,
                                        BackendChoice::OpenCl,
                                        BackendChoice::Wgpu,
                                        BackendChoice::Cpu,
                                    ] {
                                        ui.selectable_value(
                                            &mut self.settings.backend,
                                            choice,
                                            choice.label(),
                                        );
                                    }
                                });

                            if self.settings.backend != BackendChoice::Cpu {
                                ui.add_space(5.0);
                                theme::section_label(ui, &p, "GPU Device");
                                ui.horizontal(|ui| {
                                    ui.add(
                                        egui::DragValue::new(&mut self.settings.gpu_index)
                                            .prefix("#")
                                            .range(0..=15),
                                    );
                                    if !self.detected_opencl_devices.is_empty() {
                                        let selected_label = self
                                            .detected_opencl_devices
                                            .get(self.settings.gpu_index)
                                            .map(String::as_str)
                                            .unwrap_or("Custom index");
                                        let combo_w = (ui.available_width()).max(120.0);
                                        egui::ComboBox::from_id_salt("gpu_device_combo")
                                            .selected_text(selected_label)
                                            .width(combo_w)
                                            .show_ui(ui, |ui| {
                                                for (idx, name) in
                                                    self.detected_opencl_devices.iter().enumerate()
                                                {
                                                    ui.selectable_value(
                                                        &mut self.settings.gpu_index,
                                                        idx,
                                                        format!("{idx}: {name}"),
                                                    );
                                                }
                                            });
                                    } else {
                                        ui.label(
                                            RichText::new("Auto-detected on start")
                                                .size(12.0)
                                                .color(p.ink_muted),
                                        );
                                    }
                                });
                            }
                        });

                        // Intensity / CPU Threads stays editable while mining and hot-applies on release
                        let can_tune_live = !is_busy || can_stop;
                        ui.add_space(5.0);
                        ui.add_enabled_ui(can_tune_live, |ui| {
                            if self.settings.backend == BackendChoice::Cpu {
                                ui.horizontal(|ui| {
                                    theme::section_label(ui, &p, "CPU Threads");
                                    ui.with_layout(
                                        egui::Layout::right_to_left(egui::Align::Center),
                                        |ui| {
                                            let label = if self.settings.cpu_threads == 0 {
                                                "Auto (all cores)".to_string()
                                            } else {
                                                format!("{} threads", self.settings.cpu_threads)
                                            };
                                            ui.label(
                                                RichText::new(label)
                                                    .size(11.0)
                                                    .monospace()
                                                    .color(p.ink_muted),
                                            );
                                        },
                                    );
                                });
                                let max_threads = std::thread::available_parallelism()
                                    .map(|n| n.get())
                                    .unwrap_or(64)
                                    .max(1);
                                ui.spacing_mut().slider_width = (field_width - 68.0).max(120.0);
                                let resp = ui
                                    .add(
                                        egui::Slider::new(
                                            &mut self.settings.cpu_threads,
                                            0..=max_threads,
                                        )
                                        .clamping(egui::SliderClamping::Always),
                                    )
                                    .on_hover_text(
                                        "0 uses all available CPU cores (adjustable while mining)",
                                    );
                                let committed =
                                    resp.drag_stopped() || (resp.changed() && !resp.dragged());
                                if committed && can_stop {
                                    let threads = self.settings.cpu_threads;
                                    self.request_live_tuning_restart(&format!(
                                        "CPU threads changed to {}",
                                        if threads == 0 {
                                            "auto".to_string()
                                        } else {
                                            threads.to_string()
                                        }
                                    ));
                                }
                            } else {
                                let mut intensity =
                                    intensity_from_global_size(self.settings.global_size);
                                let batch_nonces = (self.settings.global_size as u64)
                                    .saturating_mul(u64::from(self.settings.iters.max(1)));
                                ui.horizontal(|ui| {
                                    theme::section_label(ui, &p, "Intensity");
                                    ui.with_layout(
                                        egui::Layout::right_to_left(egui::Align::Center),
                                        |ui| {
                                            ui.label(
                                                RichText::new(format!(
                                                    "{} nonces/batch",
                                                    format_compact_nonces(batch_nonces)
                                                ))
                                                .size(11.0)
                                                .monospace()
                                                .color(p.ink_muted),
                                            );
                                        },
                                    );
                                });
                                ui.spacing_mut().slider_width = (field_width - 56.0).max(120.0);
                                let slider_resp = ui
                                    .add(
                                        egui::Slider::new(
                                            &mut intensity,
                                            MIN_INTENSITY..=MAX_INTENSITY,
                                        )
                                        .step_by(1.0),
                                    )
                                    .on_hover_text(
                                        "GPU work size (2^intensity work items per kernel launch). Can be adjusted live while mining.",
                                    );
                                if slider_resp.changed() {
                                    self.settings.global_size =
                                        global_size_from_intensity(intensity);
                                }
                                let committed = slider_resp.drag_stopped()
                                    || (slider_resp.changed() && !slider_resp.dragged());
                                if committed && can_stop {
                                    let new_batch = (self.settings.global_size as u64)
                                        .saturating_mul(u64::from(self.settings.iters.max(1)));
                                    self.request_live_tuning_restart(&format!(
                                        "Intensity changed to {intensity} ({} nonces/batch)",
                                        format_compact_nonces(new_batch)
                                    ));
                                }
                            }
                        });

                        ui.add_enabled_ui(!is_busy, |ui| {
                            ui.add_space(4.0);
                            egui::CollapsingHeader::new(
                                RichText::new("Advanced Tuning")
                                    .size(12.0)
                                    .color(p.ink_secondary),
                            )
                            .default_open(false)
                            .show(ui, |ui| {
                                ui.add_space(4.0);
                                if self.settings.backend != BackendChoice::Cpu {
                                    ui.horizontal(|ui| {
                                        ui.label(
                                            RichText::new("Iters / work item")
                                                .size(12.0)
                                                .color(p.ink_secondary),
                                        );
                                        ui.with_layout(
                                            egui::Layout::right_to_left(egui::Align::Center),
                                            |ui| {
                                                ui.add(
                                                    egui::DragValue::new(&mut self.settings.iters)
                                                        .range(1..=256),
                                                );
                                            },
                                        );
                                    });
                                }
                                if self.settings.backend == BackendChoice::Auto {
                                    ui.horizontal(|ui| {
                                        ui.label(
                                            RichText::new("CPU fallback threads")
                                                .size(12.0)
                                                .color(p.ink_secondary),
                                        );
                                        ui.with_layout(
                                            egui::Layout::right_to_left(egui::Align::Center),
                                            |ui| {
                                                ui.add(
                                                    egui::DragValue::new(
                                                        &mut self.settings.cpu_threads,
                                                    )
                                                    .range(0..=256),
                                                )
                                                .on_hover_text("0 = all cores");
                                            },
                                        );
                                    });
                                }
                                ui.horizontal(|ui| {
                                    ui.label(
                                        RichText::new("Poll interval (s)")
                                            .size(12.0)
                                            .color(p.ink_secondary),
                                    );
                                    ui.with_layout(
                                        egui::Layout::right_to_left(egui::Align::Center),
                                        |ui| {
                                            ui.add(
                                                egui::DragValue::new(
                                                    &mut self.settings.poll_interval,
                                                )
                                                .range(1..=60),
                                            );
                                        },
                                    );
                                });
                            });
                        });

                        ui.add_space(6.0);
                        ui.separator();
                        ui.add_space(6.0);

                        // Action buttons side-by-side so everything fits without scrolling
                        let gap = 8.0_f32;
                        let primary_w = ((field_width - gap) * 0.56).max(110.0);
                        let bench_w = (field_width - gap - primary_w).max(96.0);
                        ui.horizontal(|ui| {
                            ui.spacing_mut().item_spacing.x = gap;
                            if can_stop {
                                let stop_btn = egui::Button::new(
                                    RichText::new("Stop Mining")
                                        .size(13.5)
                                        .color(Color32::WHITE)
                                        .strong(),
                                )
                                .fill(p.danger)
                                .stroke(Stroke::NONE)
                                .corner_radius(CornerRadius::same(9));
                                if ui.add_sized(vec2(primary_w, 34.0), stop_btn).clicked() {
                                    self.stop_mining();
                                }
                            } else {
                                let start_btn = egui::Button::new(
                                    RichText::new("Start Mining")
                                        .size(13.5)
                                        .color(p.ink_on_accent)
                                        .strong(),
                                )
                                .fill(p.accent)
                                .stroke(Stroke::NONE)
                                .corner_radius(CornerRadius::same(9));
                                if ui
                                    .add_enabled_ui(!is_busy, |ui| {
                                        ui.add_sized(vec2(primary_w, 34.0), start_btn)
                                    })
                                    .inner
                                    .clicked()
                                {
                                    self.start_mining();
                                }
                            }

                            let bench_btn = egui::Button::new(
                                RichText::new(format!("Benchmark ({BENCHMARK_DURATION_SECS}s)"))
                                    .size(12.5)
                                    .color(p.ink_primary),
                            )
                            .fill(p.surface)
                            .stroke(Stroke::new(1.0_f32, p.border_default))
                            .corner_radius(CornerRadius::same(9));
                            if ui
                                .add_enabled_ui(!is_busy, |ui| {
                                    ui.add_sized(vec2(bench_w, 34.0), bench_btn)
                                })
                                .inner
                                .clicked()
                            {
                                self.start_benchmark();
                            }
                        });

                        if let WorkerState::Error(ref err) = state {
                            ui.add_space(12.0);
                            Frame::new()
                                .fill(p.danger_bg)
                                .stroke(Stroke::new(1.0_f32, p.danger_border))
                                .corner_radius(CornerRadius::same(8))
                                .inner_margin(Margin::symmetric(10, 8))
                                .show(ui, |ui| {
                                    ui.set_width(ui.available_width());
                                    ui.label(RichText::new(err).size(12.0).color(p.danger_text));
                                });
                        }

                        ui.add_space(8.0);
                        ui.horizontal(|ui| {
                            ui.label(
                                RichText::new(format!("v{APP_VERSION}"))
                                    .size(11.0)
                                    .monospace()
                                    .color(p.ink_muted),
                            );
                            if let Some(started) = self.mining_started_at {
                                ui.with_layout(
                                    egui::Layout::right_to_left(egui::Align::Center),
                                    |ui| {
                                        ui.label(
                                            RichText::new(format!(
                                                "Uptime {}",
                                                theme::format_uptime(started.elapsed().as_secs())
                                            ))
                                            .size(11.0)
                                            .monospace()
                                            .color(p.ink_muted),
                                        );
                                    },
                                );
                            }
                        });
                    });
            });
    }

    fn render_top_status_bar(
        &self,
        ui: &mut egui::Ui,
        state: &WorkerState,
        backend_label: Option<&str>,
        device_name: Option<&str>,
        pulse_phase: Option<f32>,
    ) {
        let p = self.palette;
        ui.horizontal(|ui| {
            let (dot, bg, border, text_color) = state.pill_colors(&p);
            theme::status_pill(ui, state.label(), dot, bg, border, text_color, pulse_phase);

            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                let (summary, full_detail) = match (backend_label, device_name) {
                    (Some(kind), Some(device)) => (
                        theme::summarize_device(kind, device),
                        Some(format!("{kind} — {device}")),
                    ),
                    _ => ("No backend active yet".to_string(), None),
                };

                let pill = Frame::new()
                    .fill(p.surface)
                    .stroke(Stroke::new(1.0_f32, p.border_default))
                    .corner_radius(CornerRadius::same(20))
                    .inner_margin(Margin::symmetric(12, 4))
                    .show(ui, |ui| {
                        ui.label(RichText::new(summary).size(12.0).color(p.ink_secondary));
                    })
                    .response;

                if let Some(detail) = full_detail {
                    pill.on_hover_text(detail);
                }
            });
        });
    }

    fn render_kpi_cards(
        &self,
        ui: &mut egui::Ui,
        state: &WorkerState,
        measured_mh_s: Option<f64>,
        live_stats: &V2Stats,
        chart_stats: &ChartWindowStats,
    ) {
        let p = self.palette;
        let card_height = 92.0;

        ui.scope(|ui| {
            ui.spacing_mut().item_spacing.x = 12.0;
            ui.columns_const(|[col0, col1, col2]| {
                // Card 1: Hero Hashrate
                theme::card_frame(&p).show(col0, |ui| {
                    ui.set_min_height(card_height - 28.0);
                    ui.set_width(ui.available_width());
                    theme::section_label(ui, &p, "Hashrate");
                    ui.add_space(4.0);

                    let waiting_pool = matches!(
                        state,
                        WorkerState::Connecting | WorkerState::PoolUnreachable
                    );
                    ui.horizontal_wrapped(|ui| {
                        ui.spacing_mut().item_spacing.x = 5.0;
                        if waiting_pool {
                            ui.label(RichText::new("—").size(25.0).strong().color(p.ink_muted));
                        } else if let Some(rate) = measured_mh_s {
                            let (val, unit) = theme::format_hashrate(rate);
                            ui.label(RichText::new(val).size(25.0).strong().color(p.ink_primary));
                            ui.label(RichText::new(unit).size(13.0).strong().color(p.accent));
                        } else {
                            ui.label(RichText::new("—").size(25.0).strong().color(p.ink_muted));
                        }
                    });

                    ui.add_space(2.0);
                    let sub = if waiting_pool {
                        "Waiting for pool job...".to_string()
                    } else if !chart_stats.samples.is_empty() {
                        format!(
                            "Avg {} · Peak {}",
                            theme::format_hashrate_inline(chart_stats.avg_mh_s),
                            theme::format_hashrate_inline(chart_stats.max_mh_s)
                        )
                    } else {
                        "Ready to mine".to_string()
                    };
                    ui.label(RichText::new(sub).size(11.5).color(p.ink_muted));
                });

                // Card 2: Accepted Shares
                theme::card_frame(&p).show(col1, |ui| {
                    ui.set_min_height(card_height - 28.0);
                    ui.set_width(ui.available_width());
                    theme::section_label(ui, &p, "Accepted Shares");
                    ui.add_space(4.0);

                    let total_shares = live_stats.shares_accepted + live_stats.shares_rejected;
                    ui.horizontal(|ui| {
                        ui.label(
                            RichText::new(theme::format_count(live_stats.shares_accepted))
                                .size(25.0)
                                .strong()
                                .color(p.ink_primary),
                        );
                        if total_shares > 0 {
                            let pct =
                                (live_stats.shares_accepted as f64 / total_shares as f64) * 100.0;
                            let (bg, border, fg) = if pct >= 95.0 {
                                (p.success_bg, p.success_border, p.success_text)
                            } else {
                                (p.warning_bg, p.warning_border, p.warning_text)
                            };
                            Frame::new()
                                .fill(bg)
                                .stroke(Stroke::new(1.0_f32, border))
                                .corner_radius(CornerRadius::same(10))
                                .inner_margin(Margin::symmetric(6, 2))
                                .show(ui, |ui| {
                                    ui.label(
                                        RichText::new(format!("{pct:.1}%"))
                                            .size(11.0)
                                            .strong()
                                            .color(fg),
                                    );
                                });
                        }
                    });

                    ui.add_space(2.0);
                    let rej_text = if live_stats.shares_rejected > 0 {
                        format!(
                            "{} rejected",
                            theme::format_count(live_stats.shares_rejected)
                        )
                    } else if total_shares > 0 {
                        "0 rejected".to_string()
                    } else {
                        "No shares submitted yet".to_string()
                    };
                    ui.label(RichText::new(rej_text).size(11.5).color(p.ink_muted));
                });

                // Card 3: Blocks Found
                theme::card_frame(&p).show(col2, |ui| {
                    ui.set_min_height(card_height - 28.0);
                    ui.set_width(ui.available_width());
                    theme::section_label(ui, &p, "Blocks Found");
                    ui.add_space(4.0);

                    let block_color = if live_stats.blocks > 0 {
                        p.orchid
                    } else {
                        p.ink_primary
                    };
                    ui.label(
                        RichText::new(theme::format_count(live_stats.blocks))
                            .size(25.0)
                            .strong()
                            .color(block_color),
                    );

                    ui.add_space(2.0);
                    let jobs_text = if live_stats.jobs > 0 {
                        format!("{} pool jobs", theme::format_count(live_stats.jobs))
                    } else {
                        "Awaiting first block".to_string()
                    };
                    ui.label(RichText::new(jobs_text).size(11.5).color(p.ink_muted));
                });
            });
        });
    }

    fn render_hashrate_graph(
        &mut self,
        ui: &mut egui::Ui,
        chart_stats: &ChartWindowStats,
        pulse_phase: Option<f32>,
    ) {
        let p = self.palette;
        theme::card_frame(&p).show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("Hashrate History")
                        .size(14.0)
                        .strong()
                        .color(p.ink_primary),
                );
                if !chart_stats.samples.is_empty() {
                    ui.label(
                        RichText::new(format!(
                            "·  {} samples",
                            theme::format_count(chart_stats.samples.len() as u64)
                        ))
                        .size(12.0)
                        .color(p.ink_muted),
                    );
                }
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    theme::segmented_control(
                        ui,
                        &p,
                        &mut self.hashrate_zoom,
                        &[
                            (HashrateZoom::T10m, "10m"),
                            (HashrateZoom::T1h, "1h"),
                            (HashrateZoom::T1d, "1d"),
                            (HashrateZoom::Max, "Max"),
                        ],
                        true,
                    );
                });
            });

            ui.add_space(8.0);

            let graph_height = 148.0;
            let desired_size = vec2(ui.available_width(), graph_height);
            let (outer_rect, response) = ui.allocate_exact_size(desired_size, Sense::hover());
            let painter = ui.painter_at(outer_rect);

            painter.rect(
                outer_rect,
                CornerRadius::same(8),
                p.console_bg,
                Stroke::new(1.0_f32, p.border_subtle),
                StrokeKind::Inside,
            );

            let plot_rect = egui::Rect::from_min_max(
                pos2(outer_rect.left() + 12.0, outer_rect.top() + 16.0),
                pos2(outer_rect.right() - 12.0, outer_rect.bottom() - 16.0),
            );

            if chart_stats.samples.is_empty() {
                painter.text(
                    outer_rect.center(),
                    Align2::CENTER_CENTER,
                    "Waiting for hashrate samples...",
                    FontId::proportional(12.5),
                    p.ink_muted,
                );
                return;
            }

            let y_max = (chart_stats.max_mh_s * 1.15).max(1.0);
            let grid_stroke = Stroke::new(1.0_f32, p.border_subtle);
            let label_font = FontId::monospace(10.0);

            for (frac, value) in [(0.0_f32, 0.0), (0.5, y_max * 0.5), (1.0, y_max)] {
                let y = plot_rect.bottom() - frac * plot_rect.height();
                painter.line_segment(
                    [pos2(plot_rect.left(), y), pos2(plot_rect.right(), y)],
                    grid_stroke,
                );
                let label = if value <= 0.0 {
                    "0".to_string()
                } else {
                    theme::format_hashrate_inline(value)
                };
                painter.text(
                    pos2(plot_rect.left() + 4.0, y - 2.0),
                    Align2::LEFT_BOTTOM,
                    label,
                    label_font.clone(),
                    p.ink_muted,
                );
            }

            // Average dashed reference line (label pill drawn on top of curve below)
            let avg_y_opt = if chart_stats.samples.len() > 1 && chart_stats.avg_mh_s > 0.0 {
                let avg_norm = (chart_stats.avg_mh_s / y_max).clamp(0.0, 1.0) as f32;
                let avg_y = plot_rect.bottom() - avg_norm * plot_rect.height();
                theme::draw_dashed_hline(
                    &painter,
                    plot_rect.left(),
                    plot_rect.right(),
                    avg_y,
                    5.0,
                    4.0,
                    Stroke::new(1.0_f32, p.chart_avg_line),
                );
                Some(avg_y)
            } else {
                None
            };

            let window = self.hashrate_zoom.duration();
            let x_span_ms = match window {
                Some(limit) => (limit.num_milliseconds().max(1) as f64).max(chart_stats.max_age_ms),
                None => chart_stats.max_age_ms.max(1.0),
            };

            let map_point = |age_ms: f64, mh_s: f64| -> Pos2 {
                let x_norm = if chart_stats.samples.len() == 1 {
                    1.0
                } else {
                    (1.0 - (age_ms / x_span_ms)).clamp(0.0, 1.0)
                };
                let y_norm = (mh_s / y_max).clamp(0.0, 1.0);
                pos2(
                    plot_rect.left() + (x_norm as f32) * plot_rect.width(),
                    plot_rect.bottom() - (y_norm as f32) * plot_rect.height(),
                )
            };

            let screen_points: Vec<Pos2> = chart_stats
                .samples
                .iter()
                .map(|s| map_point(s.age_ms, s.mh_s))
                .collect();

            // Smooth vertical gradient area fill under the curve
            if screen_points.len() >= 2 {
                let mut mesh = Mesh::default();
                let baseline_y = plot_rect.bottom();
                for pair in screen_points.windows(2) {
                    let p0 = pair[0];
                    let p1 = pair[1];
                    let b0 = pos2(p0.x, baseline_y);
                    let b1 = pos2(p1.x, baseline_y);
                    let base_idx = mesh.vertices.len() as u32;
                    mesh.colored_vertex(p0, p.chart_fill_top);
                    mesh.colored_vertex(p1, p.chart_fill_top);
                    mesh.colored_vertex(b1, p.chart_fill_bottom);
                    mesh.colored_vertex(b0, p.chart_fill_bottom);
                    mesh.add_triangle(base_idx, base_idx + 1, base_idx + 2);
                    mesh.add_triangle(base_idx, base_idx + 2, base_idx + 3);
                }
                painter.add(Shape::mesh(mesh));

                // Subtle soft glow + crisp foreground stroke
                let glow_color = Color32::from_rgba_unmultiplied(
                    p.chart_line.r(),
                    p.chart_line.g(),
                    p.chart_line.b(),
                    48,
                );
                painter.add(Shape::line(
                    screen_points.clone(),
                    Stroke::new(5.5_f32, glow_color),
                ));
                painter.add(Shape::line(
                    screen_points.clone(),
                    Stroke::new(2.0_f32, p.chart_line),
                ));
            }

            // Live endpoint dot
            if let Some(&last_pt) = screen_points.last() {
                if let Some(phase) = pulse_phase {
                    let halo_r = 4.0 + phase * 4.5;
                    let halo_alpha = ((1.0 - phase) * 130.0).clamp(0.0, 255.0) as u8;
                    painter.circle_filled(
                        last_pt,
                        halo_r,
                        Color32::from_rgba_unmultiplied(
                            p.chart_line.r(),
                            p.chart_line.g(),
                            p.chart_line.b(),
                            halo_alpha,
                        ),
                    );
                }
                painter.circle_filled(last_pt, 3.5, p.chart_line);
                painter.circle_stroke(last_pt, 3.5, Stroke::new(1.2_f32, p.console_bg));
            }

            if let Some(avg_y) = avg_y_opt {
                let avg_label = format!(
                    "avg {}",
                    theme::format_hashrate_inline(chart_stats.avg_mh_s)
                );
                let avg_galley = painter.layout_no_wrap(avg_label, label_font, p.chart_avg_line);
                let pad = vec2(5.0, 1.5);
                let box_size = avg_galley.size() + pad * 2.0;
                let pill_rect = egui::Rect::from_min_size(
                    pos2(
                        plot_rect.right() - box_size.x - 2.0,
                        (avg_y - box_size.y - 2.0).max(plot_rect.top()),
                    ),
                    box_size,
                );
                painter.rect_filled(
                    pill_rect,
                    CornerRadius::same(4),
                    Color32::from_rgba_unmultiplied(
                        p.console_bg.r(),
                        p.console_bg.g(),
                        p.console_bg.b(),
                        220,
                    ),
                );
                painter.galley(pill_rect.min + pad, avg_galley, p.chart_avg_line);
            }

            // Interactive hover crosshair & tooltip
            if let Some(pointer_pos) = response.hover_pos() {
                if outer_rect.contains(pointer_pos) {
                    if let Some((best_idx, &best_pt)) =
                        screen_points.iter().enumerate().min_by(|(_, a), (_, b)| {
                            (a.x - pointer_pos.x)
                                .abs()
                                .total_cmp(&(b.x - pointer_pos.x).abs())
                        })
                    {
                        let sample = &chart_stats.samples[best_idx];
                        painter.line_segment(
                            [
                                pos2(best_pt.x, plot_rect.top()),
                                pos2(best_pt.x, plot_rect.bottom()),
                            ],
                            Stroke::new(1.0_f32, p.border_strong),
                        );
                        painter.circle_filled(best_pt, 5.0, p.chart_line);
                        painter.circle_stroke(best_pt, 5.0, Stroke::new(1.5_f32, p.ink_primary));

                        let tip_text = format!(
                            "{}  ·  {}",
                            theme::format_hashrate_inline(sample.mh_s),
                            sample.timestamp.format("%H:%M:%S")
                        );
                        let galley = painter.layout_no_wrap(
                            tip_text,
                            FontId::monospace(11.0),
                            p.ink_primary,
                        );
                        let pad = vec2(8.0, 4.0);
                        let box_size = galley.size() + pad * 2.0;
                        let desired_x = (best_pt.x - box_size.x * 0.5).clamp(
                            outer_rect.left() + 6.0,
                            outer_rect.right() - box_size.x - 6.0,
                        );
                        let desired_y = (best_pt.y - box_size.y - 10.0).max(outer_rect.top() + 4.0);
                        let tip_rect =
                            egui::Rect::from_min_size(pos2(desired_x, desired_y), box_size);

                        painter.rect(
                            tip_rect,
                            CornerRadius::same(6),
                            p.surface_elevated,
                            Stroke::new(1.0_f32, p.border_strong),
                            StrokeKind::Inside,
                        );
                        painter.galley(tip_rect.min + pad, galley, p.ink_primary);
                    }
                }
            }
        });
    }

    fn render_log_console(&mut self, ctx: &egui::Context, ui: &mut egui::Ui) {
        let p = self.palette;
        let total_count = self.logs.len();
        let filtered_count = self
            .logs
            .iter()
            .filter(|e| self.log_filter.matches(e.severity))
            .count();

        let copied_active = self
            .copied_logs_until
            .map(|until| Instant::now() < until)
            .unwrap_or(false);
        if copied_active {
            ctx.request_repaint_after(Duration::from_millis(200));
        }

        theme::card_frame(&p).show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.set_min_height(ui.available_height());

            ui.horizontal(|ui| {
                ui.label(
                    RichText::new("Activity Log")
                        .size(14.0)
                        .strong()
                        .color(p.ink_primary),
                );
                let count_label = if self.log_filter == LogFilter::All {
                    theme::format_count(total_count as u64)
                } else {
                    format!(
                        "{} / {}",
                        theme::format_count(filtered_count as u64),
                        theme::format_count(total_count as u64)
                    )
                };
                Frame::new()
                    .fill(p.surface_subtle)
                    .stroke(Stroke::new(1.0_f32, p.border_subtle))
                    .corner_radius(CornerRadius::same(10))
                    .inner_margin(Margin::symmetric(7, 1))
                    .show(ui, |ui| {
                        ui.label(
                            RichText::new(count_label)
                                .size(11.0)
                                .monospace()
                                .color(p.ink_muted),
                        );
                    });

                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    let clear_btn =
                        egui::Button::new(RichText::new("Clear").size(12.0).color(p.ink_secondary))
                            .fill(p.surface_subtle)
                            .stroke(Stroke::new(1.0_f32, p.border_default))
                            .corner_radius(CornerRadius::same(7))
                            .min_size(vec2(52.0, 26.0));
                    if ui.add(clear_btn).clicked() {
                        self.logs.clear();
                    }

                    let copy_label = if copied_active {
                        "Copied!"
                    } else {
                        "Copy Logs"
                    };
                    let copy_color = if copied_active {
                        p.success_text
                    } else {
                        p.ink_secondary
                    };
                    let copy_btn =
                        egui::Button::new(RichText::new(copy_label).size(12.0).color(copy_color))
                            .fill(p.surface_subtle)
                            .stroke(Stroke::new(1.0_f32, p.border_default))
                            .corner_radius(CornerRadius::same(7))
                            .min_size(vec2(76.0, 26.0));
                    if ui.add(copy_btn).clicked() {
                        let text = self
                            .logs
                            .iter()
                            .filter(|e| self.log_filter.matches(e.severity))
                            .map(ToString::to_string)
                            .collect::<Vec<_>>()
                            .join("\n");
                        ctx.copy_text(text);
                        self.copied_logs_until = Some(Instant::now() + Duration::from_millis(1800));
                    }

                    ui.add_space(4.0);
                    theme::segmented_control(
                        ui,
                        &p,
                        &mut self.log_filter,
                        &[
                            (LogFilter::All, "All"),
                            (LogFilter::WarnPlus, "Warn+"),
                            (LogFilter::ErrorsOnly, "Errors"),
                        ],
                        true,
                    );
                });
            });

            ui.add_space(8.0);

            Frame::new()
                .fill(p.console_bg)
                .stroke(Stroke::new(1.0_f32, p.border_subtle))
                .corner_radius(CornerRadius::same(8))
                .inner_margin(Margin::symmetric(10, 8))
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.set_min_height(ui.available_height());

                    if filtered_count == 0 {
                        ui.label(
                            RichText::new("No matching log entries.")
                                .size(12.0)
                                .color(p.ink_muted),
                        );
                        return;
                    }

                    let filtered: Vec<&LogEntry> = self
                        .logs
                        .iter()
                        .filter(|e| self.log_filter.matches(e.severity))
                        .collect();

                    ui.spacing_mut().item_spacing.y = 3.0;
                    let row_height = ui.text_style_height(&egui::TextStyle::Monospace).max(15.0);
                    ScrollArea::vertical()
                        .id_salt("activity_log_scroll")
                        .auto_shrink([false, false])
                        .stick_to_bottom(true)
                        .show_rows(ui, row_height, filtered.len(), |ui, row_range| {
                            let row_width = ui.available_width();
                            for entry in &filtered[row_range] {
                                let (badge_text, badge_fg, badge_bg, msg_color) =
                                    match entry.severity {
                                        LogSeverity::Info => {
                                            (" INFO ", p.info_text, p.info_bg, p.ink_secondary)
                                        }
                                        LogSeverity::Warn => {
                                            (" WARN ", p.warning_text, p.warning_bg, p.warning_text)
                                        }
                                        LogSeverity::Error | LogSeverity::Bug => {
                                            (" ERR  ", p.danger_text, p.danger_bg, p.danger_text)
                                        }
                                    };
                                let mut job = egui::text::LayoutJob::default();
                                job.append(
                                    &format!("{} ", entry.timestamp.format("%H:%M:%S")),
                                    0.0,
                                    egui::TextFormat {
                                        font_id: FontId::monospace(11.0),
                                        color: p.ink_muted,
                                        ..Default::default()
                                    },
                                );
                                job.append(
                                    badge_text,
                                    0.0,
                                    egui::TextFormat {
                                        font_id: FontId::monospace(10.0),
                                        color: badge_fg,
                                        background: badge_bg,
                                        ..Default::default()
                                    },
                                );
                                job.append(
                                    &format!("  {}", entry.msg),
                                    0.0,
                                    egui::TextFormat {
                                        font_id: FontId::monospace(11.5),
                                        color: msg_color,
                                        ..Default::default()
                                    },
                                );
                                ui.allocate_ui_with_layout(
                                    vec2(row_width, row_height),
                                    egui::Layout::left_to_right(egui::Align::Center),
                                    |ui| {
                                        let resp = ui.add(egui::Label::new(job).truncate());
                                        if resp.hovered() {
                                            resp.on_hover_text(&entry.msg);
                                        }
                                    },
                                );
                            }
                        });
                });
        });
    }
}

impl eframe::App for MinerApp {
    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        eframe::set_value(storage, eframe::APP_KEY, &self.settings);
    }

    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        if let Some(control) = &self.active_control {
            control.request_stop();
        }
    }

    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        if self.applied_theme != Some(self.settings.theme) {
            self.palette = theme::apply_theme(ctx, self.settings.theme);
            self.applied_theme = Some(self.settings.theme);
        }

        self.drain_logs();

        let (state, backend_label, device_name, measured_mh_s, last_stats) = {
            let st = self.status.lock().unwrap();
            (
                st.state.clone(),
                st.backend_label.clone(),
                st.device_name.clone(),
                st.measured_mh_s,
                st.last_stats.clone(),
            )
        };

        let pulse_phase = if state.is_pulsing() {
            ctx.request_repaint_after(Duration::from_millis(80));
            let t = ctx.input(|i| i.time);
            Some(((t * 0.75) % 1.0) as f32)
        } else if state.is_busy() {
            ctx.request_repaint_after(Duration::from_millis(200));
            None
        } else {
            None
        };

        let live_stats = self.current_stats(&last_stats, &state);
        let is_busy = state.is_busy();
        let can_stop = matches!(
            state,
            WorkerState::Starting
                | WorkerState::Connecting
                | WorkerState::Mining
                | WorkerState::PoolUnreachable
        );

        self.render_sidebar(ctx, &state, is_busy, can_stop);

        let p = self.palette;
        let central_frame = Frame::new()
            .fill(p.bg)
            .inner_margin(Margin::symmetric(18, 16));

        egui::CentralPanel::default()
            .frame(central_frame)
            .show(ctx, |ui| {
                self.render_top_status_bar(
                    ui,
                    &state,
                    backend_label.as_deref(),
                    device_name.as_deref(),
                    pulse_phase,
                );
                ui.add_space(12.0);

                let chart_stats = self.collect_chart_window();
                self.render_kpi_cards(ui, &state, measured_mh_s, &live_stats, &chart_stats);
                ui.add_space(12.0);

                self.render_hashrate_graph(ui, &chart_stats, pulse_phase);
                ui.add_space(12.0);

                self.render_log_console(ctx, ui);
            });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gui_settings_defaults_to_public_pool() {
        let defaults = GuiSettings::default();
        assert_eq!(defaults.pool_url, "https://mainnet.lotus.net");
        assert_eq!(
            NetworkPreset::from_pool_url(&defaults.pool_url),
            NetworkPreset::Mainnet
        );
        assert_eq!(
            NetworkPreset::from_pool_url("https://testnet.lotus.net"),
            NetworkPreset::Testnet
        );
        // A saved pool is kept; only a form that never had one gets the default.
        let saved: GuiSettings =
            serde_json::from_str(r#"{"pool_url":"https://testnet.lotus.net"}"#).unwrap();
        assert_eq!(saved.pool_url, settings::TESTNET_POOL_URL);
        let unset: GuiSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(unset.pool_url, settings::MAINNET_POOL_URL);
        assert_eq!(
            NetworkPreset::from_pool_url("https://mainnet.lotus.net/"),
            NetworkPreset::Mainnet
        );
        assert_eq!(
            NetworkPreset::from_pool_url("mainnet.lotus.net"),
            NetworkPreset::Mainnet
        );
        assert_eq!(
            NetworkPreset::from_pool_url("http://127.0.0.1:11604"),
            NetworkPreset::Custom
        );
        assert_eq!(defaults.backend, BackendChoice::Auto);
        assert!(defaults.worker_label.is_empty());
        assert!(defaults.message.is_empty());
        assert_eq!(defaults.theme, ThemeMode::Dark);
    }

    #[test]
    fn gui_settings_roundtrip_json_and_legacy_alias() {
        let original = GuiSettings {
            backend: BackendChoice::Wgpu,
            gpu_index: 1,
            payout_address: "xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2q7t9v".to_string(),
            worker_label: "rig1".to_string(),
            message: "Let there be light.".to_string(),
            pool_url: "192.168.1.50:11604".to_string(),
            poll_interval: 5,
            global_size: 1 << 18,
            iters: 8,
            cpu_threads: 4,
            theme: ThemeMode::Light,
        };
        let encoded = serde_json::to_string(&original).unwrap();
        let decoded: GuiSettings = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, original);

        // Older saved GUI settings used `rpc_url` / `rpc_poll_interval` and had no `theme`.
        let legacy_json = r#"{"rpc_url":"http://127.0.0.1:11604","rpc_poll_interval":4}"#;
        let migrated: GuiSettings = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(migrated.pool_url, "http://127.0.0.1:11604");
        assert_eq!(migrated.poll_interval, 4);
        assert_eq!(migrated.theme, ThemeMode::Dark);
    }

    #[test]
    fn a_message_of_any_length_starts() {
        let address = "xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx";
        let form = |message: String| GuiSettings {
            payout_address: address.to_string(),
            pool_url: settings::MAINNET_POOL_URL.to_string(),
            message,
            ..GuiSettings::default()
        };
        for message in ["🌱".repeat(256), format!("{}x", "🌱".repeat(256))] {
            assert!(form(message).pool_target().is_ok());
        }
    }

    #[test]
    fn start_is_refused_for_an_address_the_pool_cannot_pay() {
        // The address specification's mainnet example and the SDK's mainnet payment-code vector.
        let address = "xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx";
        let code = "xpi1z8mt7mxmvp0nj05kt3xk8xrsny895y30hdshwzdl0zpvjsennsmserml7lq05w8wu30xyydvfnhrjtuej0yp8l4zlf49dswkmv6kw2ucndwj2vw3";
        let form = |payout_address: &str, pool_url: &str| GuiSettings {
            payout_address: payout_address.to_string(),
            pool_url: pool_url.to_string(),
            ..GuiSettings::default()
        };

        assert_eq!(
            form(address, settings::MAINNET_POOL_URL).pool_target(),
            Ok((
                settings::MAINNET_POOL_URL.to_string(),
                format!("{address}.miner")
            ))
        );
        assert_eq!(
            form(code, settings::MAINNET_POOL_URL).pool_target(),
            Err("This is a payment code, not a payout address. Use your wallet's receive address; it starts with xpi1p.".to_string())
        );
        // The form's default network is testnet; a mainnet address does not start there.
        assert_eq!(
            form(address, settings::TESTNET_POOL_URL).pool_target(),
            Err(
                "This is a mainnet address; testnet payout addresses start with txpi1p."
                    .to_string()
            )
        );
        assert_eq!(
            form("", settings::MAINNET_POOL_URL).pool_target(),
            Err("payout address must not be empty".to_string())
        );
        assert!(form(address, "ftp://pool")
            .pool_target()
            .unwrap_err()
            .starts_with("Invalid pool URL: "));
    }

    #[test]
    fn backend_choice_maps_all_preferences() {
        assert_eq!(BackendChoice::from_config_str("auto"), BackendChoice::Auto);
        assert_eq!(
            BackendChoice::from_config_str("opencl"),
            BackendChoice::OpenCl
        );
        assert_eq!(BackendChoice::from_config_str("gpu"), BackendChoice::OpenCl);
        assert_eq!(BackendChoice::from_config_str("wgpu"), BackendChoice::Wgpu);
        assert_eq!(BackendChoice::from_config_str("cpu"), BackendChoice::Cpu);
        assert_eq!(BackendChoice::Auto.as_preference(), DevicePreference::Auto);
        assert_eq!(
            BackendChoice::OpenCl.as_preference(),
            DevicePreference::OpenCl
        );
        assert_eq!(BackendChoice::Wgpu.as_preference(), DevicePreference::Wgpu);
        assert_eq!(BackendChoice::Cpu.as_preference(), DevicePreference::Cpu);
    }

    #[test]
    fn intensity_maps_to_power_of_two_global_size() {
        assert_eq!(intensity_from_global_size(1 << 20), 20);
        assert_eq!(global_size_from_intensity(20), 1 << 20);
        assert_eq!(intensity_from_global_size(256), MIN_INTENSITY);
        assert_eq!(intensity_from_global_size(1 << 30), MAX_INTENSITY);
        assert_eq!(global_size_from_intensity(16), 1 << 16);
    }
}
