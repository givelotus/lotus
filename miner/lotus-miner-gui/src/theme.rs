use eframe::egui::{
    self, vec2, Color32, CornerRadius, FontId, Frame, Margin, RichText, Sense, Stroke, TextStyle,
    Visuals,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMode {
    #[default]
    Dark,
    Light,
}

/// Lotus color palette aligned with `web/lotus-ui/tokens.json` and the Lotus petal mark.
#[derive(Debug, Clone, Copy)]
pub struct LotusPalette {
    pub bg: Color32,
    pub sidebar_bg: Color32,
    pub surface: Color32,
    pub surface_subtle: Color32,
    pub surface_elevated: Color32,
    pub input_bg: Color32,
    pub console_bg: Color32,

    pub ink_primary: Color32,
    pub ink_secondary: Color32,
    pub ink_muted: Color32,
    pub ink_on_accent: Color32,

    pub border_default: Color32,
    pub border_subtle: Color32,
    pub border_strong: Color32,

    pub accent: Color32,
    pub accent_soft_bg: Color32,
    pub accent_border: Color32,
    pub orchid: Color32,

    pub chart_line: Color32,
    pub chart_fill_top: Color32,
    pub chart_fill_bottom: Color32,
    pub chart_avg_line: Color32,

    pub success: Color32,
    pub success_text: Color32,
    pub success_bg: Color32,
    pub success_border: Color32,

    pub warning: Color32,
    pub warning_text: Color32,
    pub warning_bg: Color32,
    pub warning_border: Color32,

    pub danger: Color32,
    pub danger_text: Color32,
    pub danger_bg: Color32,
    pub danger_border: Color32,

    pub info: Color32,
    pub info_text: Color32,
    pub info_bg: Color32,
    pub info_border: Color32,
}

impl LotusPalette {
    pub fn for_mode(mode: ThemeMode) -> Self {
        match mode {
            ThemeMode::Dark => Self::dark(),
            ThemeMode::Light => Self::light(),
        }
    }

    pub fn dark() -> Self {
        Self {
            bg: Color32::from_rgb(15, 17, 21),               // #0F1115
            sidebar_bg: Color32::from_rgb(20, 23, 30),       // #14171E
            surface: Color32::from_rgb(23, 26, 33),          // #171A21
            surface_subtle: Color32::from_rgb(28, 32, 41),   // #1C2029
            surface_elevated: Color32::from_rgb(35, 40, 52), // #232834
            input_bg: Color32::from_rgb(17, 20, 26),         // #11141A
            console_bg: Color32::from_rgb(12, 14, 18),       // #0C0E12

            ink_primary: Color32::from_rgb(244, 244, 245), // #F4F4F5
            ink_secondary: Color32::from_rgb(212, 212, 216), // #D4D4D8
            ink_muted: Color32::from_rgb(148, 152, 168),   // #9498A8
            ink_on_accent: Color32::WHITE,

            border_default: Color32::from_rgb(42, 47, 61), // #2A2F3D
            border_subtle: Color32::from_rgb(30, 34, 45),  // #1E222D
            border_strong: Color32::from_rgb(65, 72, 92),  // #41485C

            accent: Color32::from_rgb(236, 56, 138), // Lotus Magenta
            accent_soft_bg: Color32::from_rgb(46, 22, 44),
            accent_border: Color32::from_rgb(126, 42, 92),
            orchid: Color32::from_rgb(192, 132, 252), // #C084FC

            chart_line: Color32::from_rgb(255, 42, 133),
            chart_fill_top: Color32::from_rgba_unmultiplied(236, 56, 138, 72),
            chart_fill_bottom: Color32::from_rgba_unmultiplied(168, 85, 247, 4),
            chart_avg_line: Color32::from_rgba_unmultiplied(192, 132, 252, 140),

            success: Color32::from_rgb(52, 211, 153), // #34D399
            success_text: Color32::from_rgb(110, 231, 183), // #6EE7B7
            success_bg: Color32::from_rgb(17, 42, 34), // #112A22
            success_border: Color32::from_rgb(30, 77, 61), // #1E4D3D

            warning: Color32::from_rgb(245, 158, 11), // #F59E0B
            warning_text: Color32::from_rgb(251, 191, 36), // #FBBF24
            warning_bg: Color32::from_rgb(43, 33, 17), // #2B2111
            warning_border: Color32::from_rgb(102, 73, 18), // #664912

            danger: Color32::from_rgb(225, 65, 82),
            danger_text: Color32::from_rgb(252, 165, 165), // #FCA5A5
            danger_bg: Color32::from_rgb(46, 21, 24),      // #2E1518
            danger_border: Color32::from_rgb(127, 41, 48), // #7F2930

            info: Color32::from_rgb(56, 189, 248), // #38BDF8
            info_text: Color32::from_rgb(125, 211, 252), // #7DD3FC
            info_bg: Color32::from_rgb(15, 36, 51), // #0F2433
            info_border: Color32::from_rgb(30, 77, 107), // #1E4D6B
        }
    }

    pub fn light() -> Self {
        Self {
            bg: Color32::from_rgb(250, 249, 246),               // #FAF9F6
            sidebar_bg: Color32::from_rgb(245, 242, 248),       // #F5F2F8
            surface: Color32::WHITE,                            // #FFFFFF
            surface_subtle: Color32::from_rgb(246, 243, 248),   // #F6F3F8
            surface_elevated: Color32::from_rgb(239, 235, 242), // #EFEBF2
            input_bg: Color32::WHITE,
            console_bg: Color32::from_rgb(252, 251, 253),

            ink_primary: Color32::from_rgb(34, 28, 37), // #221C25
            ink_secondary: Color32::from_rgb(75, 66, 82), // #4B4252
            ink_muted: Color32::from_rgb(108, 98, 118), // #6C6276
            ink_on_accent: Color32::WHITE,

            border_default: Color32::from_rgb(221, 213, 224), // #DDD5E0
            border_subtle: Color32::from_rgb(234, 228, 237),  // #EAE4ED
            border_strong: Color32::from_rgb(190, 178, 196),  // #BEB2C4

            accent: Color32::from_rgb(107, 0, 128), // #6B0080 Lotus Plum
            accent_soft_bg: Color32::from_rgb(247, 238, 250), // #F7EEFA
            accent_border: Color32::from_rgb(217, 179, 227), // #D9B3E3
            orchid: Color32::from_rgb(147, 51, 234),

            chart_line: Color32::from_rgb(214, 31, 124),
            chart_fill_top: Color32::from_rgba_unmultiplied(214, 31, 124, 52),
            chart_fill_bottom: Color32::from_rgba_unmultiplied(107, 0, 128, 4),
            chart_avg_line: Color32::from_rgba_unmultiplied(107, 0, 128, 115),

            success: Color32::from_rgb(45, 106, 79), // #2D6A4F
            success_text: Color32::from_rgb(31, 81, 59), // #1F513B
            success_bg: Color32::from_rgb(234, 244, 239), // #EAF4EF
            success_border: Color32::from_rgb(183, 219, 201), // #B7DBC9

            warning: Color32::from_rgb(180, 83, 9), // #B45309
            warning_text: Color32::from_rgb(146, 64, 14), // #92400E
            warning_bg: Color32::from_rgb(254, 243, 199), // #FEF3C7
            warning_border: Color32::from_rgb(245, 158, 11), // #F59E0B

            danger: Color32::from_rgb(185, 28, 28), // #B91C1C
            danger_text: Color32::from_rgb(153, 27, 27), // #991B1B
            danger_bg: Color32::from_rgb(254, 226, 226), // #FEE2E2
            danger_border: Color32::from_rgb(252, 165, 165), // #FCA5A5

            info: Color32::from_rgb(23, 104, 161), // #1768A1
            info_text: Color32::from_rgb(17, 79, 124), // #114F7C
            info_bg: Color32::from_rgb(235, 245, 252), // #EBF5FC
            info_border: Color32::from_rgb(166, 209, 240), // #A6D1F0
        }
    }
}

pub fn apply_theme(ctx: &egui::Context, mode: ThemeMode) -> LotusPalette {
    let p = LotusPalette::for_mode(mode);
    let (egui_theme, preference) = match mode {
        ThemeMode::Dark => (egui::Theme::Dark, egui::ThemePreference::Dark),
        ThemeMode::Light => (egui::Theme::Light, egui::ThemePreference::Light),
    };
    ctx.set_theme(preference);

    let mut style = (*ctx.style_of(egui_theme)).clone();
    style.spacing.item_spacing = vec2(8.0, 8.0);
    style.spacing.button_padding = vec2(12.0, 6.0);
    style.spacing.interact_size = vec2(40.0, 28.0);
    style.spacing.combo_height = 220.0;
    style.spacing.window_margin = Margin::same(14);
    style.spacing.scroll.bar_width = 7.0;
    style.spacing.scroll.bar_inner_margin = 4.0;
    style.spacing.scroll.bar_outer_margin = 2.0;

    style
        .text_styles
        .insert(TextStyle::Heading, FontId::proportional(18.0));
    style
        .text_styles
        .insert(TextStyle::Body, FontId::proportional(13.0));
    style
        .text_styles
        .insert(TextStyle::Button, FontId::proportional(13.0));
    style
        .text_styles
        .insert(TextStyle::Small, FontId::proportional(11.0));
    style
        .text_styles
        .insert(TextStyle::Monospace, FontId::monospace(11.5));

    let mut visuals = match mode {
        ThemeMode::Dark => Visuals::dark(),
        ThemeMode::Light => Visuals::light(),
    };

    visuals.override_text_color = Some(p.ink_primary);
    visuals.panel_fill = p.bg;
    visuals.window_fill = p.surface;
    visuals.faint_bg_color = p.surface_subtle;
    visuals.extreme_bg_color = p.input_bg;
    visuals.code_bg_color = p.console_bg;
    visuals.window_stroke = Stroke::new(1.0_f32, p.border_default);
    visuals.window_corner_radius = CornerRadius::same(12);
    visuals.menu_corner_radius = CornerRadius::same(10);
    visuals.hyperlink_color = p.orchid;
    visuals.warn_fg_color = p.warning_text;
    visuals.error_fg_color = p.danger_text;

    visuals.selection.bg_fill = p.accent_soft_bg;
    visuals.selection.stroke = Stroke::new(1.0_f32, p.accent);
    visuals.slider_trailing_fill = true;

    let radius = CornerRadius::same(8);

    visuals.widgets.noninteractive.bg_fill = p.surface;
    visuals.widgets.noninteractive.weak_bg_fill = p.surface_subtle;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, p.border_default);
    visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, p.ink_secondary);
    visuals.widgets.noninteractive.corner_radius = radius;

    visuals.widgets.inactive.bg_fill = p.surface_subtle;
    visuals.widgets.inactive.weak_bg_fill = p.surface_subtle;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, p.border_default);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, p.ink_primary);
    visuals.widgets.inactive.corner_radius = radius;

    visuals.widgets.hovered.bg_fill = p.surface_elevated;
    visuals.widgets.hovered.weak_bg_fill = p.surface_elevated;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, p.border_strong);
    visuals.widgets.hovered.fg_stroke = Stroke::new(1.2_f32, p.ink_primary);
    visuals.widgets.hovered.corner_radius = radius;
    visuals.widgets.hovered.expansion = 0.0;

    visuals.widgets.active.bg_fill = p.accent_soft_bg;
    visuals.widgets.active.weak_bg_fill = p.accent_soft_bg;
    visuals.widgets.active.bg_stroke = Stroke::new(1.2_f32, p.accent);
    visuals.widgets.active.fg_stroke = Stroke::new(1.2_f32, p.ink_primary);
    visuals.widgets.active.corner_radius = radius;
    visuals.widgets.active.expansion = 0.0;

    visuals.widgets.open.bg_fill = p.surface_elevated;
    visuals.widgets.open.weak_bg_fill = p.surface_elevated;
    visuals.widgets.open.bg_stroke = Stroke::new(1.0_f32, p.accent_border);
    visuals.widgets.open.fg_stroke = Stroke::new(1.0_f32, p.ink_primary);
    visuals.widgets.open.corner_radius = radius;

    style.visuals = visuals;
    ctx.set_style_of(egui_theme, style);
    p
}

pub fn card_frame(p: &LotusPalette) -> Frame {
    Frame::new()
        .fill(p.surface)
        .stroke(Stroke::new(1.0_f32, p.border_default))
        .corner_radius(CornerRadius::same(12))
        .inner_margin(Margin::symmetric(16, 14))
}

pub fn section_label(ui: &mut egui::Ui, p: &LotusPalette, text: &str) {
    ui.label(
        RichText::new(text.to_uppercase())
            .size(10.5)
            .strong()
            .color(p.ink_muted),
    );
}

/// Renders a rounded status pill with a solid (and optionally pulsing) status dot.
pub fn status_pill(
    ui: &mut egui::Ui,
    label: &str,
    dot_color: Color32,
    bg: Color32,
    border: Color32,
    text_color: Color32,
    pulse_phase: Option<f32>,
) {
    Frame::new()
        .fill(bg)
        .stroke(Stroke::new(1.0_f32, border))
        .corner_radius(CornerRadius::same(20))
        .inner_margin(Margin::symmetric(10, 4))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                ui.spacing_mut().item_spacing.x = 7.0;
                let (dot_rect, _) = ui.allocate_exact_size(vec2(10.0, 10.0), Sense::hover());
                let painter = ui.painter();
                let center = dot_rect.center();
                if let Some(phase) = pulse_phase {
                    let halo_radius = 3.5 + phase * 3.0;
                    let halo_alpha = ((1.0 - phase) * 120.0).clamp(0.0, 255.0) as u8;
                    let halo_color = Color32::from_rgba_unmultiplied(
                        dot_color.r(),
                        dot_color.g(),
                        dot_color.b(),
                        halo_alpha,
                    );
                    painter.circle_filled(center, halo_radius, halo_color);
                }
                painter.circle_filled(center, 3.5, dot_color);
                ui.label(RichText::new(label).size(12.0).strong().color(text_color));
            });
        });
}

/// Renders a compact pill-track segmented control. Returns `true` if the value changed.
pub fn segmented_control<T: Copy + PartialEq>(
    ui: &mut egui::Ui,
    p: &LotusPalette,
    current: &mut T,
    options: &[(T, &str)],
    enabled: bool,
) -> bool {
    segmented_control_inner(ui, p, current, options, enabled, None)
}

/// Renders a full-width segmented control with equal-width segments.
pub fn segmented_control_full_width<T: Copy + PartialEq>(
    ui: &mut egui::Ui,
    p: &LotusPalette,
    current: &mut T,
    options: &[(T, &str)],
    enabled: bool,
    total_width: f32,
) -> bool {
    segmented_control_inner(ui, p, current, options, enabled, Some(total_width))
}

fn segmented_control_inner<T: Copy + PartialEq>(
    ui: &mut egui::Ui,
    p: &LotusPalette,
    current: &mut T,
    options: &[(T, &str)],
    enabled: bool,
    total_width: Option<f32>,
) -> bool {
    let mut changed = false;
    let gap = 3.0_f32;
    let inner_pad = 3.0_f32;
    let segment_width = total_width.map(|w| {
        let count = options.len().max(1) as f32;
        ((w - inner_pad * 2.0 - gap * (count - 1.0)) / count).max(40.0)
    });

    let reverse = ui.layout().main_dir() == egui::Direction::RightToLeft;

    Frame::new()
        .fill(p.input_bg)
        .stroke(Stroke::new(1.0_f32, p.border_default))
        .corner_radius(CornerRadius::same(8))
        .inner_margin(Margin::same(inner_pad as i8))
        .show(ui, |ui| {
            ui.add_enabled_ui(enabled, |ui| {
                ui.horizontal(|ui| {
                    ui.spacing_mut().item_spacing.x = gap;
                    let mut draw_option = |value: T, label: &str| {
                        let is_selected = *current == value;
                        let fill = if is_selected {
                            p.accent
                        } else {
                            Color32::TRANSPARENT
                        };
                        let text_color = if is_selected {
                            p.ink_on_accent
                        } else {
                            p.ink_secondary
                        };
                        let btn = egui::Button::new(
                            RichText::new(label).size(12.0).color(text_color).strong(),
                        )
                        .fill(fill)
                        .stroke(Stroke::NONE)
                        .corner_radius(CornerRadius::same(6));
                        let resp = match segment_width {
                            Some(w) => ui.add_sized(vec2(w, 24.0), btn),
                            None => ui.add(btn.min_size(vec2(0.0, 22.0))),
                        };
                        if resp.clicked() && !is_selected {
                            *current = value;
                            changed = true;
                        }
                    };
                    if reverse {
                        for &(value, label) in options.iter().rev() {
                            draw_option(value, label);
                        }
                    } else {
                        for &(value, label) in options {
                            draw_option(value, label);
                        }
                    }
                });
            });
        });
    changed
}

/// Formats a hashrate given in MH/s into a crisp `(value, unit)` pair.
pub fn format_hashrate(mh_s: f64) -> (String, &'static str) {
    if !mh_s.is_finite() || mh_s <= 0.0 {
        return ("0.00".to_string(), "MH/s");
    }
    if mh_s >= 1_000.0 {
        (format!("{:.2}", mh_s / 1_000.0), "GH/s")
    } else if mh_s >= 1.0 {
        (format!("{mh_s:.2}"), "MH/s")
    } else {
        (format!("{:.1}", mh_s * 1_000.0), "kH/s")
    }
}

/// Formats a hashrate given in MH/s as a compact single string (e.g. `1.33 GH/s`).
pub fn format_hashrate_inline(mh_s: f64) -> String {
    let (val, unit) = format_hashrate(mh_s);
    format!("{val} {unit}")
}

/// Formats an integer with ASCII thousands separators (e.g. `2937` -> `2,937`).
pub fn format_count(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (idx, ch) in s.chars().enumerate() {
        if idx > 0 && (s.len() - idx).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

/// Formats a session duration in seconds as `HH:MM:SS` or `MM:SS`.
pub fn format_uptime(secs: u64) -> String {
    let hours = secs / 3600;
    let mins = (secs % 3600) / 60;
    let rem_secs = secs % 60;
    if hours > 0 {
        format!("{hours:02}:{mins:02}:{rem_secs:02}")
    } else {
        format!("{mins:02}:{rem_secs:02}")
    }
}

/// Turns verbose OpenCL/wgpu backend strings into a concise hardware pill label.
pub fn summarize_device(backend: &str, raw_device: &str) -> String {
    let parts: Vec<&str> = raw_device
        .split('|')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    let name = parts.first().copied().unwrap_or(raw_device.trim());
    let cu_part = parts
        .iter()
        .find(|p| p.to_ascii_lowercase().contains("compute unit"))
        .and_then(|p| p.split_whitespace().next())
        .map(|n| format!("{n} CU"));
    let backend_pretty = match backend.to_ascii_lowercase().as_str() {
        "opencl" => "OpenCL",
        "wgpu" => "wgpu",
        "cpu" => "CPU",
        _ => backend,
    };
    match cu_part {
        Some(cu) => format!("{backend_pretty} · {name} · {cu}"),
        None => format!("{backend_pretty} · {name}"),
    }
}

/// Draws a faint horizontal dashed line across `[x0, x1]` at `y`.
pub fn draw_dashed_hline(
    painter: &egui::Painter,
    x0: f32,
    x1: f32,
    y: f32,
    dash_len: f32,
    gap_len: f32,
    stroke: Stroke,
) {
    let mut x = x0;
    while x < x1 {
        let end = (x + dash_len).min(x1);
        painter.line_segment([egui::pos2(x, y), egui::pos2(end, y)], stroke);
        x += dash_len + gap_len;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_hashrate_scales_units() {
        assert_eq!(format_hashrate(0.0), ("0.00".to_string(), "MH/s"));
        assert_eq!(format_hashrate(0.425), ("425.0".to_string(), "kH/s"));
        assert_eq!(format_hashrate(452.123), ("452.12".to_string(), "MH/s"));
        assert_eq!(format_hashrate(1331.66), ("1.33".to_string(), "GH/s"));
    }

    #[test]
    fn format_count_inserts_commas() {
        assert_eq!(format_count(0), "0");
        assert_eq!(format_count(999), "999");
        assert_eq!(format_count(2937), "2,937");
        assert_eq!(format_count(1_401_052), "1,401,052");
    }

    #[test]
    fn format_uptime_formats_mm_ss_and_hh_mm_ss() {
        assert_eq!(format_uptime(5), "00:05");
        assert_eq!(format_uptime(125), "02:05");
        assert_eq!(format_uptime(3661), "01:01:01");
    }

    #[test]
    fn summarize_device_condenses_opencl_string() {
        let raw = "Apple M5 Max | platform OpenCL 1.2 (Jul 11 2026 17:01:35) | 1.2 | driver 1.2 1.0 | 40 compute units | max clock 1000 MHz";
        assert_eq!(
            summarize_device("opencl", raw),
            "OpenCL · Apple M5 Max · 40 CU"
        );
        assert_eq!(summarize_device("cpu", "16 threads"), "CPU · 16 threads");
    }
}
