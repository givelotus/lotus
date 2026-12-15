use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use eframe::egui::{
    self, pos2, Color32, Pos2, Rect, RichText, ScrollArea, Shape, Stroke, TextEdit,
};
use lotus_miner_lib::{
    backend::{self, DevicePreference},
    chrono, settings,
    v2_mine::{self, V2MinerConfig, V2RunControl, V2Stats},
    v2_rpc, ConfigSettings, Log, LogEntry, LogSeverity, Miner,
};
use serde::{Deserialize, Serialize};
use tokio::runtime::Runtime;

const BENCHMARK_DURATION_SECS: u64 = 5;
const MAX_LOG_ENTRIES: usize = 2_000;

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
    #[serde(alias = "rpc_url")]
    pub pool_url: String,
    #[serde(alias = "rpc_poll_interval")]
    pub poll_interval: u64,
    pub global_size: usize,
    pub iters: u32,
    pub cpu_threads: usize,
}

impl Default for GuiSettings {
    fn default() -> Self {
        let defaults = settings::V2Settings::default();
        Self {
            backend: BackendChoice::Auto,
            gpu_index: settings::DEFAULT_GPU_INDEX.max(0) as usize,
            payout_address: String::new(),
            worker_label: String::new(),
            pool_url: settings::DEFAULT_POOL_URL.to_string(),
            poll_interval: settings::DEFAULT_RPC_POLL_INTERVAL.max(1) as u64,
            global_size: defaults.global_size.max(256) as usize,
            iters: defaults.iters.max(1) as u32,
            cpu_threads: defaults.cpu_threads.max(0) as usize,
        }
    }
}

impl GuiSettings {
    pub fn from_config(config: &ConfigSettings) -> Self {
        Self {
            backend: BackendChoice::from_config_str(&config.v2.device),
            gpu_index: config.gpu_index.max(0) as usize,
            payout_address: config.mine_to_address.clone(),
            worker_label: config.v2.worker_id.clone(),
            pool_url: config.effective_pool_url().to_string(),
            poll_interval: config.rpc_poll_interval.max(1) as u64,
            global_size: config.v2.global_size.max(256) as usize,
            iters: config.v2.iters.max(1) as u32,
            cpu_threads: config.v2.cpu_threads.max(0) as usize,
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
    fn label(self) -> &'static str {
        match self {
            Self::T10m => "10m",
            Self::T1h => "1h",
            Self::T1d => "1d",
            Self::Max => "Max",
        }
    }

    fn duration(self) -> Option<chrono::Duration> {
        match self {
            Self::T10m => Some(chrono::Duration::minutes(10)),
            Self::T1h => Some(chrono::Duration::hours(1)),
            Self::T1d => Some(chrono::Duration::days(1)),
            Self::Max => None,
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

    fn label(&self) -> &str {
        match self {
            Self::Idle => "Idle",
            Self::Starting => "Initializing backend...",
            Self::Connecting => "Connecting to pool...",
            Self::Mining => "Mining",
            Self::PoolUnreachable => "Pool unreachable (reconnecting...)",
            Self::Stopping => "Stopping...",
            Self::Benchmarking => "Benchmarking (5s)...",
            Self::Error(_) => "Error",
        }
    }

    fn color(&self) -> Color32 {
        match self {
            Self::Idle => Color32::GRAY,
            Self::Starting | Self::Connecting | Self::Benchmarking | Self::PoolUnreachable => {
                Color32::from_rgb(230, 175, 45)
            }
            Self::Mining => Color32::from_rgb(70, 190, 110),
            Self::Stopping => Color32::from_rgb(215, 140, 60),
            Self::Error(_) => Color32::from_rgb(220, 75, 75),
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

pub struct MinerApp {
    settings: GuiSettings,
    detected_opencl_devices: Vec<String>,
    rt: Runtime,
    log: Arc<Log>,
    logs: Vec<LogEntry>,
    status: Arc<Mutex<SharedStatus>>,
    active_control: Option<Arc<V2RunControl>>,
    hashrate_zoom: HashrateZoom,
    last_seen_jobs: u64,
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

        let detected_opencl_devices =
            std::panic::catch_unwind(Miner::list_device_names).unwrap_or_default();

        let log = Arc::new(Log::new());
        log.info(
            "Lotus Miner ready. Enter your payout address and click Start Mining or Benchmark.",
        );

        Self {
            settings,
            detected_opencl_devices,
            rt: Runtime::new().expect("failed to create tokio runtime"),
            log,
            logs: Vec::new(),
            status: Arc::new(Mutex::new(SharedStatus::default())),
            active_control: None,
            hashrate_zoom: HashrateZoom::default(),
            last_seen_jobs: 0,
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
    }

    fn start_mining(&mut self) {
        let worker_id = match v2_rpc::resolve_worker_id(
            &self.settings.payout_address,
            &self.settings.worker_label,
        ) {
            Ok(id) => id,
            Err(err) => {
                let msg = format!("Invalid payout address or worker label: {err}");
                self.log.error(&msg);
                self.status.lock().unwrap().state = WorkerState::Error(msg);
                return;
            }
        };

        let pool_url = match v2_rpc::normalize_pool_url(&self.settings.pool_url) {
            Ok(url) => url,
            Err(err) => {
                let msg = format!("Invalid pool URL: {err}");
                self.log.error(&msg);
                self.status.lock().unwrap().state = WorkerState::Error(msg);
                return;
            }
        };

        let control = Arc::new(V2RunControl::new());
        self.active_control = Some(Arc::clone(&control));
        self.last_seen_jobs = 0;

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
        if matches!(
            state,
            WorkerState::Connecting
                | WorkerState::Mining
                | WorkerState::PoolUnreachable
                | WorkerState::Stopping
        ) {
            if let Some(control) = &self.active_control {
                return control.snapshot();
            }
        }
        last_stats.clone()
    }

    fn render_hashrate_graph(&mut self, ui: &mut egui::Ui) {
        egui::Frame::group(ui.style()).show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.horizontal(|ui| {
                ui.label(RichText::new("Hashrate History").strong());
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    for zoom in [
                        HashrateZoom::Max,
                        HashrateZoom::T1d,
                        HashrateZoom::T1h,
                        HashrateZoom::T10m,
                    ] {
                        ui.selectable_value(&mut self.hashrate_zoom, zoom, zoom.label());
                    }
                });
            });

            ui.add_space(4.0);

            let graph_height = 120.0;
            let desired_size = egui::vec2(ui.available_width(), graph_height);
            let (_id, outer_rect) = ui.allocate_space(desired_size);
            let painter = ui.painter_at(outer_rect);

            let bg_color = ui.visuals().extreme_bg_color;
            let border_color = ui.visuals().widgets.noninteractive.bg_stroke.color;
            painter.rect(
                outer_rect,
                4.0,
                bg_color,
                Stroke::new(1.0_f32, border_color),
                egui::StrokeKind::Inside,
            );

            let plot_rect = outer_rect.shrink2(egui::vec2(8.0, 12.0));
            let now = chrono::Local::now();
            let window = self.hashrate_zoom.duration();
            let hashrates = self.log.hashrates();

            let mut points: Vec<(f64, f64)> = Vec::new();
            let mut max_age_ms = 0.0_f64;
            let mut max_mh_s = 0.0_f64;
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
                points.push((age_ms, mh_s));
                if age_ms > max_age_ms {
                    max_age_ms = age_ms;
                }
                if mh_s > max_mh_s {
                    max_mh_s = mh_s;
                }
            }

            if points.is_empty() {
                painter.text(
                    outer_rect.center(),
                    egui::Align2::CENTER_CENTER,
                    "Waiting for hashrate samples...",
                    egui::FontId::proportional(12.0),
                    ui.visuals().weak_text_color(),
                );
                return;
            }

            let y_max = (max_mh_s * 1.15).max(1.0);
            let grid_color = border_color.gamma_multiply(0.5);
            for frac in [0.0_f32, 0.5, 1.0] {
                let y = plot_rect.bottom() - frac * plot_rect.height();
                painter.line_segment(
                    [pos2(plot_rect.left(), y), pos2(plot_rect.right(), y)],
                    Stroke::new(1.0_f32, grid_color),
                );
            }

            let x_span_ms = match window {
                Some(limit) => (limit.num_milliseconds().max(1) as f64).max(max_age_ms),
                None => max_age_ms.max(1.0),
            };

            let map_point = |age_ms: f64, mh_s: f64| -> Pos2 {
                let x_norm = if points.len() == 1 {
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

            let screen_points: Vec<Pos2> = points
                .iter()
                .map(|&(age_ms, mh_s)| map_point(age_ms, mh_s))
                .collect();

            let line_color = Color32::from_rgb(235, 64, 150);
            if screen_points.len() == 1 {
                painter.circle_filled(screen_points[0], 3.5, line_color);
            } else {
                painter.add(Shape::line(screen_points, Stroke::new(2.0_f32, line_color)));
            }

            let label_font = egui::FontId::monospace(10.0);
            let label_color = ui.visuals().weak_text_color();
            painter.text(
                pos2(plot_rect.left() + 2.0, plot_rect.top() - 2.0),
                egui::Align2::LEFT_TOP,
                format!("{y_max:.0} MH/s"),
                label_font.clone(),
                label_color,
            );
            painter.text(
                pos2(plot_rect.left() + 2.0, plot_rect.bottom() + 2.0),
                egui::Align2::LEFT_BOTTOM,
                "0 MH/s",
                label_font,
                label_color,
            );
            let _ = Rect::NOTHING;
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

        if state.is_busy() {
            ctx.request_repaint_after(Duration::from_millis(200));
        }

        let live_stats = self.current_stats(&last_stats, &state);
        let is_busy = state.is_busy();
        let can_stop = matches!(
            state,
            WorkerState::Starting
                | WorkerState::Connecting
                | WorkerState::Mining
                | WorkerState::PoolUnreachable
        );

        egui::SidePanel::left("settings_panel")
            .resizable(true)
            .default_width(340.0)
            .min_width(280.0)
            .show(ctx, |ui| {
                ui.heading("Lotus Miner");
                ui.add_space(4.0);
                ui.separator();
                ui.add_space(6.0);

                ui.add_enabled_ui(!is_busy, |ui| {
                    egui::Grid::new("settings_grid")
                        .num_columns(2)
                        .spacing([12.0, 8.0])
                        .striped(false)
                        .show(ui, |ui| {
                            let active_network =
                                NetworkPreset::from_pool_url(&self.settings.pool_url);
                            ui.label("Network:");
                            ui.horizontal(|ui| {
                                if ui
                                    .selectable_label(
                                        active_network == NetworkPreset::Testnet,
                                        "Testnet",
                                    )
                                    .clicked()
                                {
                                    self.settings.pool_url = settings::TESTNET_POOL_URL.to_string();
                                }
                                if ui
                                    .selectable_label(
                                        active_network == NetworkPreset::Mainnet,
                                        "Mainnet",
                                    )
                                    .clicked()
                                {
                                    self.settings.pool_url = settings::MAINNET_POOL_URL.to_string();
                                }
                                let _ = ui.selectable_label(
                                    active_network == NetworkPreset::Custom,
                                    "Custom",
                                );
                            });
                            ui.end_row();

                            ui.label("Pool URL:");
                            ui.add(
                                TextEdit::singleline(&mut self.settings.pool_url)
                                    .hint_text("https://testnet.lotus.net or host:port")
                                    .desired_width(200.0),
                            );
                            ui.end_row();

                            ui.label("Payout Address:");
                            ui.add(
                                TextEdit::singleline(&mut self.settings.payout_address)
                                    .hint_text("xpi1...")
                                    .desired_width(200.0),
                            );
                            ui.end_row();

                            ui.label("Worker Label:");
                            ui.add(
                                TextEdit::singleline(&mut self.settings.worker_label)
                                    .hint_text("miner (optional)")
                                    .desired_width(200.0),
                            );
                            ui.end_row();

                            ui.label("Backend:");
                            egui::ComboBox::from_id_salt("backend_combo")
                                .selected_text(self.settings.backend.label())
                                .width(200.0)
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
                            ui.end_row();

                            ui.label("GPU Index:");
                            ui.add_enabled_ui(self.settings.backend != BackendChoice::Cpu, |ui| {
                                ui.horizontal(|ui| {
                                    ui.add(
                                        egui::DragValue::new(&mut self.settings.gpu_index)
                                            .range(0..=15),
                                    );
                                    if !self.detected_opencl_devices.is_empty() {
                                        let selected_label = self
                                            .detected_opencl_devices
                                            .get(self.settings.gpu_index)
                                            .map(String::as_str)
                                            .unwrap_or("Custom index");
                                        egui::ComboBox::from_id_salt("gpu_device_combo")
                                            .selected_text(selected_label)
                                            .width(155.0)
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
                                    }
                                });
                            });
                            ui.end_row();
                        });
                });

                ui.add_space(12.0);
                ui.separator();
                ui.add_space(8.0);

                ui.horizontal(|ui| {
                    if can_stop {
                        if ui
                            .add(
                                egui::Button::new(
                                    RichText::new("Stop Mining").color(Color32::WHITE).strong(),
                                )
                                .fill(Color32::from_rgb(185, 55, 55))
                                .min_size(egui::vec2(120.0, 32.0)),
                            )
                            .clicked()
                        {
                            self.stop_mining();
                        }
                    } else if ui
                        .add_enabled(
                            !is_busy,
                            egui::Button::new(
                                RichText::new("Start Mining").color(Color32::WHITE).strong(),
                            )
                            .fill(Color32::from_rgb(45, 145, 80))
                            .min_size(egui::vec2(120.0, 32.0)),
                        )
                        .clicked()
                    {
                        self.start_mining();
                    }

                    if ui
                        .add_enabled(
                            !is_busy,
                            egui::Button::new("Benchmark (5s)").min_size(egui::vec2(120.0, 32.0)),
                        )
                        .clicked()
                    {
                        self.start_benchmark();
                    }
                });

                if let WorkerState::Error(ref err) = state {
                    ui.add_space(8.0);
                    ui.colored_label(Color32::from_rgb(220, 75, 75), err);
                }
            });

        egui::CentralPanel::default().show(ctx, |ui| {
            egui::Frame::group(ui.style()).show(ui, |ui| {
                ui.set_width(ui.available_width());
                egui::Grid::new("status_grid")
                    .num_columns(2)
                    .spacing([16.0, 6.0])
                    .show(ui, |ui| {
                        ui.label(RichText::new("Status:").strong());
                        ui.colored_label(state.color(), RichText::new(state.label()).strong());
                        ui.end_row();

                        ui.label(RichText::new("Active Backend:").strong());
                        let device_text = match (&backend_label, &device_name) {
                            (Some(kind), Some(device)) => format!("{kind} — {device}"),
                            _ => "Not selected yet".to_string(),
                        };
                        ui.label(device_text);
                        ui.end_row();

                        ui.label(RichText::new("Hashrate:").strong());
                        let rate_text = if matches!(
                            state,
                            WorkerState::Connecting | WorkerState::PoolUnreachable
                        ) {
                            "— (waiting for pool)".to_string()
                        } else {
                            match measured_mh_s {
                                Some(rate) => format!("{rate:.2} MH/s"),
                                None => "—".to_string(),
                            }
                        };
                        ui.label(RichText::new(rate_text).heading());
                        ui.end_row();

                        ui.label(RichText::new("Accepted:").strong());
                        ui.label(format!(
                            "{} shares ({} rejected)  |  {} blocks",
                            live_stats.shares_accepted,
                            live_stats.shares_rejected,
                            live_stats.blocks
                        ));
                        ui.end_row();
                    });
            });

            ui.add_space(8.0);
            self.render_hashrate_graph(ui);
            ui.add_space(8.0);

            ui.horizontal(|ui| {
                ui.heading("Log Output");
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.button("Clear").clicked() {
                        self.logs.clear();
                    }
                    if ui.button("Copy Logs").clicked() {
                        let text = self
                            .logs
                            .iter()
                            .map(ToString::to_string)
                            .collect::<Vec<_>>()
                            .join("\n");
                        ctx.copy_text(text);
                    }
                });
            });

            ui.separator();

            ScrollArea::vertical()
                .auto_shrink([false, false])
                .stick_to_bottom(true)
                .show(ui, |ui| {
                    for entry in &self.logs {
                        let color = match entry.severity {
                            LogSeverity::Info => ui.visuals().text_color(),
                            LogSeverity::Warn => Color32::from_rgb(230, 175, 45),
                            LogSeverity::Error | LogSeverity::Bug => Color32::from_rgb(225, 85, 85),
                        };
                        ui.colored_label(color, RichText::new(entry.to_string()).monospace());
                    }
                });
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gui_settings_defaults_to_public_pool() {
        let defaults = GuiSettings::default();
        assert_eq!(defaults.pool_url, "https://testnet.lotus.net");
        assert_eq!(
            NetworkPreset::from_pool_url(&defaults.pool_url),
            NetworkPreset::Testnet
        );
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
    }

    #[test]
    fn gui_settings_roundtrip_json_and_legacy_alias() {
        let original = GuiSettings {
            backend: BackendChoice::Wgpu,
            gpu_index: 1,
            payout_address: "xpi1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq2q7t9v".to_string(),
            worker_label: "rig1".to_string(),
            pool_url: "192.168.1.50:11604".to_string(),
            poll_interval: 5,
            global_size: 1 << 18,
            iters: 8,
            cpu_threads: 4,
        };
        let encoded = serde_json::to_string(&original).unwrap();
        let decoded: GuiSettings = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded, original);

        // Older saved GUI settings used `rpc_url` / `rpc_poll_interval`.
        let legacy_json = r#"{"rpc_url":"http://127.0.0.1:11604","rpc_poll_interval":4}"#;
        let migrated: GuiSettings = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(migrated.pool_url, "http://127.0.0.1:11604");
        assert_eq!(migrated.poll_interval, 4);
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
}
