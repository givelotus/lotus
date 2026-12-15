mod app;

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

    let native_options = eframe::NativeOptions {
        viewport: eframe::egui::ViewportBuilder::default()
            .with_title("Lotus Miner")
            .with_inner_size([960.0, 620.0])
            .with_min_inner_size([720.0, 480.0]),
        ..Default::default()
    };

    eframe::run_native(
        "Lotus Miner",
        native_options,
        Box::new(move |cc| Ok(Box::new(app::MinerApp::new(cc, initial_config)))),
    )
}
