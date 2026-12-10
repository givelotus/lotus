import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SIGNET_STONE_IDS,
  SIGNET_THEME_IDS,
  UI_BRAND_PALETTES,
  UI_BRAND_THEME_IDS,
  createUiThemeVars,
} from "../src/index";

const rootDir = resolve(__dirname, "..");

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return [r, g, b];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("@givelotus/ui multi-brand --ui-* design tokens", () => {
  const tokens = JSON.parse(readFileSync(resolve(rootDir, "tokens.json"), "utf8"));
  const css = readFileSync(resolve(rootDir, "tokens.css"), "utf8");
  const primitivesCss = readFileSync(resolve(rootDir, "primitives.css"), "utf8");

  it("declares canonical Lotus brand and XPI currency without v2 prefixes", () => {
    expect(tokens.brand).toBe("Lotus");
    expect(tokens.currency).toBe("XPI");
    expect(JSON.stringify(tokens)).not.toMatch(/\bv2\b/i);
  });

  it("provides matching light and dark theme token keys", () => {
    const lightKeys = Object.keys(tokens.themes.light).sort();
    const darkKeys = Object.keys(tokens.themes.dark).sort();
    expect(lightKeys).toEqual(darkKeys);

    for (const group of lightKeys) {
      expect(Object.keys(tokens.themes.light[group]).sort()).toEqual(
        Object.keys(tokens.themes.dark[group]).sort(),
      );
    }
  });

  it("generates neutral --ui-* variables, --lotus-* aliases, .ui-sr-only, and multi-brand slots", () => {
    expect(css).toContain(":root,");
    expect(css).toContain('[data-ui-brand="lotus"]');
    expect(css).toContain('[data-ui-brand="rapture"]');
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('[data-theme="auto"]');
    expect(css).toContain("--ui-primary: var(--ui-accent-primary);");
    expect(css).toContain("--ui-focus-ring:");
    expect(css).toContain("--ui-radius-pill: 9999px;");
    expect(css).toContain("--ui-z-dialog-overlay: 7000;");
    expect(css).toContain("--ui-z-dialog-content: 7001;");
    expect(css).toContain("--ui-z-select: 7100;");
    expect(css).toContain("--ui-z-toast-portal: 7200;");
    expect(css).toContain(".ui-sr-only");
    expect(css).toContain("--lotus-accent-primary: #6B0080;");
    expect(css).toContain("--lotus-accent-primary: #C084FC;");

    // All 7 Signet Stone themes (6 stones + dynamic brand slot)
    expect(SIGNET_STONE_IDS).toHaveLength(6);
    expect(SIGNET_THEME_IDS).toHaveLength(7);
    expect(UI_BRAND_THEME_IDS).toEqual([
      "lotus",
      "rapture",
      "carnelian",
      "lapis",
      "bloodstone",
      "onyx",
      "sardonyx",
      "classic",
      "brand",
    ]);

    for (const themeId of SIGNET_THEME_IDS) {
      expect(css).toContain(`[data-ui-theme="${themeId}"]`);
      expect(css).toContain(`[data-signet-theme="${themeId}"]`);
    }

    expect(primitivesCss).toContain("@media (prefers-reduced-motion: reduce)");
  });

  it("meets WCAG AA (>= 4.5:1) contrast for primary ink and primaryText across Lotus, Rapture, and all 6 Signet stones in Light and Dark modes", () => {
    for (const [id, palette] of Object.entries(UI_BRAND_PALETTES)) {
      for (const mode of ["light", "dark"] as const) {
        const colors = palette[mode];
        expect(
          contrastRatio(colors.ink, colors.bg),
          `${id} (${mode}) ink vs bg must meet WCAG AA`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(colors.ink, colors.paper),
          `${id} (${mode}) ink vs paper must meet WCAG AA`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(colors.primaryText, colors.paper),
          `${id} (${mode}) primaryText vs paper must meet WCAG AA`,
        ).toBeGreaterThanOrEqual(4.5);
      }

      const lightVars = createUiThemeVars(palette.id, "light");
      const darkVars = createUiThemeVars(palette.id, "dark");
      expect(lightVars["--ui-bg"]).toBe(palette.light.bg);
      expect(darkVars["--ui-bg"]).toBe(palette.dark.bg);
    }
  });
});
