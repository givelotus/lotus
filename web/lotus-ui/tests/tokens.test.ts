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
    expect(css).toContain("--lotus-accent-primary: #e85d99;");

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

describe("@givelotus/ui Lotus dark theme (Vase palette) and Rapture / Signet isolation", () => {
  const tokens = JSON.parse(readFileSync(resolve(rootDir, "tokens.json"), "utf8"));
  const css = readFileSync(resolve(rootDir, "tokens.css"), "utf8");

  function block(selector: string): string {
    const start = css.indexOf(selector);
    expect(start, `${selector} block must exist`).toBeGreaterThan(-1);
    return css.slice(start, css.indexOf("\n}", start));
  }

  it("promotes the Vase PWA dark palette into the Lotus dark theme only", () => {
    const dark = tokens.themes.dark;
    expect(dark.surface.bg).toBe("#0b0e14");
    expect(dark.surface.paper).toBe("#131822");
    expect(dark.surface.elevated).toBe("#181f2c");
    expect(dark.surface.subtle).toBe("#0d1118");
    expect(dark.accent.primary).toBe("#e85d99");
    expect(dark.accent.hover).toBe("#f472b6");
    expect(dark.semantic.success).toBe("#34d399".toUpperCase());
    expect(dark.semantic.danger).toBe("#f87171".toUpperCase());
    expect(tokens.typography.fontFamilyDark.sans).toMatch(/^"Brandon"/);
    expect(tokens.radii.pill).toBe("9999px");

    expect(UI_BRAND_PALETTES.lotus.dark.bg).toBe("#0b0e14");
    expect(UI_BRAND_PALETTES.lotus.dark.paper).toBe("#131822");
    expect(UI_BRAND_PALETTES.lotus.dark.primaryText).toBe("#f472b6");
    expect(createUiThemeVars("lotus", "dark")["--ui-accent"]).toBe("#e85d99");
    expect(createUiThemeVars("lotus", "light")["--ui-accent"]).toBe(UI_BRAND_PALETTES.lotus.accent);

    for (const selector of [
      '[data-ui-theme="lotus-dark"]',
      "[data-theme=\"dark\"],\n.ui-dark,\n.lotus-dark",
    ]) {
      expect(css).toContain(selector);
    }
    const lotusDark = block('.lotus-dark,\n[data-ui-theme="lotus-dark"]');
    expect(lotusDark).toContain("--ui-surface-bg: #0b0e14;");
    expect(lotusDark).toContain("--ui-surface-input: #0d1118;".replace("surface-input", "surface-subtle"));
    expect(lotusDark).toContain("--ui-accent-primary: #e85d99;");
    expect(lotusDark).toContain("--ui-font-sans: \"Brandon\"");
  });

  it("keeps Rapture and Signet Stone dark palettes and inherited slots frozen", () => {
    expect(UI_BRAND_PALETTES.rapture.dark).toEqual({
      bg: "#0B0F17",
      paper: "#151922",
      active: "#2B251C",
      ink: "#F6F0E5",
      onAccent: "#FFF7E9",
      primaryText: "#E8BC70",
      secondaryText: "#B6B4B6",
      accentText: "#E8BC70",
      headerBg: "#0B0F17",
      headerInk: "#F6F0E5",
    });
    expect(UI_BRAND_PALETTES.rapture.darkAccent).toBeUndefined();

    for (const id of ["rapture", ...SIGNET_STONE_IDS]) {
      const dark = block(`[data-theme="dark"][data-ui-theme="${id}"]`);
      // Slots the palette does not set itself are pinned to the legacy neutral dark values.
      expect(dark, `${id} dark pins legacy accent bg`).toContain("--ui-accent-bg: #2B193D;");
      expect(dark, `${id} dark pins legacy focus ring`).toContain("--lotus-focus-ring: 2px solid #38BDF8;");
      expect(dark, `${id} dark pins legacy Inter sans`).toContain('--ui-font-sans: "Inter"');
      expect(dark, `${id} dark must not receive the Vase accent`).not.toMatch(/#e85d99|#f472b6/i);
    }
  });
});
