mod app;
mod theme;

use lotus_miner_lib::ConfigSettings;

fn main() -> eframe::Result {
    // Parse CLI flags (--help / --version exit here before opening the window)
    // and load initial defaults from ~/.lotus-miner/config.toml if present.
    let initial_config = match ConfigSettings::load(false) {
        Ok(cfg) => Some(cfg),
        Err(err) => {
            eprintln!("Failed to load config, falling back to defaults: {err}");
            None
        }
    };

    let mut viewport = eframe::egui::ViewportBuilder::default()
        .with_title("Lotus Miner")
        .with_inner_size([1080.0, 720.0])
        .with_min_inner_size([780.0, 560.0]);
    if let Ok(icon) = eframe::icon_data::from_png_bytes(include_bytes!("../assets/icon.png")) {
        viewport = viewport.with_icon(icon);
    }

    let native_options = eframe::NativeOptions {
        viewport,
        ..Default::default()
    };

    eframe::run_native(
        "Lotus Miner",
        native_options,
        Box::new(move |cc| Ok(Box::new(app::MinerApp::new(cc, initial_config)))),
    )
}
