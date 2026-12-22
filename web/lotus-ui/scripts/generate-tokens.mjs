#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const tokensPath = resolve(rootDir, "tokens.json");
const cssPath = resolve(rootDir, "tokens.css");

function kebab(str) {
  return str.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

const MULTI_BRAND_PALETTES = [
  {
    id: "rapture",
    selectors: ['[data-ui-brand="rapture"]', '[data-ui-theme="rapture"]', '[data-signet-theme="rapture"]'],
    comment: "Rapture Brand (Midnight, ivory, & warm gold)",
    primary: "#805612",
    secondary: "#505663",
    accent: "#D4A551",
    light: {
      bg: "#F6F0E5",
      paper: "#FFFBF3",
      active: "#EBDCC0",
      ink: "#201C15",
      onAccent: "#FFFFFF",
      primaryText: "#805612",
      secondaryText: "#505663",
      accentText: "#805612",
      headerBg: "#FFFBF3",
      headerInk: "#201C15",
    },
    dark: {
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
    },
  },
  {
    id: "carnelian",
    selectors: ['[data-ui-theme="carnelian"]', '[data-signet-theme="carnelian"]'],
    comment: "Signet Stone 1/7 — Carnelian (Warm Roman seal wax & terracotta amber)",
    primary: "#C8431E",
    secondary: "#9C2E14",
    accent: "#D97706",
    light: {
      bg: "#FAF6F3",
      paper: "#FFFFFF",
      active: "#F0E6E0",
      ink: "#1F1612",
      onAccent: "#FFFFFF",
      primaryText: "#A93515",
      secondaryText: "#9C2E14",
      accentText: "#92400E",
      headerBg: "#FFFFFF",
      headerInk: "#1F1612",
    },
    dark: {
      bg: "#130F0E",
      paper: "#1E1816",
      active: "#2A201C",
      ink: "#F4EDE8",
      onAccent: "#FFFFFF",
      primaryText: "#F07A5B",
      secondaryText: "#FDBA74",
      accentText: "#FBBF24",
      headerBg: "#130F0E",
      headerInk: "#F4EDE8",
    },
  },
  {
    id: "lapis",
    selectors: ['[data-ui-theme="lapis"]', '[data-signet-theme="lapis"]'],
    comment: "Signet Stone 2/7 — Lapis Lazuli (Deep celestial ultramarine & golden pyrite)",
    primary: "#2563EB",
    secondary: "#1D4ED8",
    accent: "#EAB308",
    light: {
      bg: "#F4F7FB",
      paper: "#FFFFFF",
      active: "#E2E8F0",
      ink: "#0F172A",
      onAccent: "#FFFFFF",
      primaryText: "#1D4ED8",
      secondaryText: "#1E40AF",
      accentText: "#854D0E",
      headerBg: "#FFFFFF",
      headerInk: "#0F172A",
    },
    dark: {
      bg: "#0B1120",
      paper: "#151F32",
      active: "#1E293B",
      ink: "#E2E8F0",
      onAccent: "#FFFFFF",
      primaryText: "#60A5FA",
      secondaryText: "#93C5FD",
      accentText: "#FACC15",
      headerBg: "#0B1120",
      headerInk: "#E2E8F0",
    },
  },
  {
    id: "bloodstone",
    selectors: ['[data-ui-theme="bloodstone"]', '[data-signet-theme="bloodstone"]'],
    comment: "Signet Stone 3/7 — Bloodstone (Jasper dark green & iron-oxide crimson)",
    primary: "#15803D",
    secondary: "#166534",
    accent: "#B91C1C",
    light: {
      bg: "#F3F8F4",
      paper: "#FFFFFF",
      active: "#E2EEE5",
      ink: "#102014",
      onAccent: "#FFFFFF",
      primaryText: "#166534",
      secondaryText: "#14532D",
      accentText: "#991B1B",
      headerBg: "#FFFFFF",
      headerInk: "#102014",
    },
    dark: {
      bg: "#09140C",
      paper: "#132217",
      active: "#182C1E",
      ink: "#E2ECE4",
      onAccent: "#FFFFFF",
      primaryText: "#4ADE80",
      secondaryText: "#86EFAC",
      accentText: "#F87171",
      headerBg: "#09140C",
      headerInk: "#E2ECE4",
    },
  },
  {
    id: "onyx",
    selectors: ['[data-ui-theme="onyx"]', '[data-signet-theme="onyx"]'],
    comment: "Signet Stone 4/7 — Onyx (High-contrast pitch black & polished silver)",
    primary: "#475569",
    secondary: "#334155",
    accent: "#94A3B8",
    light: {
      bg: "#F8FAFC",
      paper: "#FFFFFF",
      active: "#E2E8F0",
      ink: "#0F172A",
      onAccent: "#FFFFFF",
      primaryText: "#334155",
      secondaryText: "#1E293B",
      accentText: "#475569",
      headerBg: "#FFFFFF",
      headerInk: "#0F172A",
    },
    dark: {
      bg: "#0A0A0C",
      paper: "#16171B",
      active: "#1E2024",
      ink: "#F1F5F9",
      onAccent: "#0F172A",
      primaryText: "#CBD5E1",
      secondaryText: "#94A3B8",
      accentText: "#E2E8F0",
      headerBg: "#0A0A0C",
      headerInk: "#F1F5F9",
    },
  },
  {
    id: "sardonyx",
    selectors: ['[data-ui-theme="sardonyx"]', '[data-signet-theme="sardonyx"]'],
    comment: "Signet Stone 5/7 — Sardonyx (Banded cameo layers: mahogany & desert cream)",
    primary: "#B45309",
    secondary: "#78350F",
    accent: "#D97706",
    light: {
      bg: "#FAF6EE",
      paper: "#FFFFFF",
      active: "#F3E9D8",
      ink: "#241808",
      onAccent: "#FFFFFF",
      primaryText: "#92400E",
      secondaryText: "#78350F",
      accentText: "#92400E",
      headerBg: "#FFFFFF",
      headerInk: "#241808",
    },
    dark: {
      bg: "#130F0A",
      paper: "#201811",
      active: "#2A2015",
      ink: "#FEF3C7",
      onAccent: "#FFFFFF",
      primaryText: "#FBBF24",
      secondaryText: "#FCD34D",
      accentText: "#F59E0B",
      headerBg: "#130F0A",
      headerInk: "#FEF3C7",
    },
  },
  {
    id: "classic",
    selectors: ['[data-ui-theme="classic"]', '[data-signet-theme="classic"]'],
    comment: "Signet Stone 6/7 — Classic (Original Orchid Violet & Mint)",
    primary: "#7C3AED",
    secondary: "#6D28D9",
    accent: "#0D9488",
    light: {
      bg: "#F7F7FB",
      paper: "#FFFFFF",
      active: "#EBEBF5",
      ink: "#1A1A22",
      onAccent: "#FFFFFF",
      primaryText: "#6D28D9",
      secondaryText: "#5B21B6",
      accentText: "#0F766E",
      headerBg: "#FFFFFF",
      headerInk: "#1A1A22",
    },
    dark: {
      bg: "#121218",
      paper: "#242430",
      active: "#26262F",
      ink: "#ECECF2",
      onAccent: "#0F1115",
      primaryText: "#C4B5FD",
      secondaryText: "#DDD6FE",
      accentText: "#2DD4BF",
      headerBg: "#121218",
      headerInk: "#ECECF2",
    },
  },
];

function renderThemeVars(theme) {
  const lines = [];
  lines.push("  /* Neutral --ui-* Surfaces */");
  for (const [k, v] of Object.entries(theme.surface)) {
    lines.push(`  --ui-surface-${kebab(k)}: ${v};`);
  }
  lines.push("  --ui-bg: var(--ui-surface-bg);");
  lines.push("  --ui-surface: var(--ui-surface-paper);");
  lines.push("  --ui-surface-active: var(--ui-surface-muted);");

  lines.push("");
  lines.push("  /* Neutral --ui-* Ink & Text (AA contrast) */");
  for (const [k, v] of Object.entries(theme.ink)) {
    lines.push(`  --ui-ink-${kebab(k)}: ${v};`);
  }
  lines.push("  --ui-ink: var(--ui-ink-primary);");
  lines.push("  --ui-on-accent: var(--ui-ink-on-accent);");

  lines.push("");
  lines.push("  /* Neutral --ui-* Borders */");
  for (const [k, v] of Object.entries(theme.border)) {
    lines.push(`  --ui-border-${kebab(k)}: ${v};`);
  }
  lines.push("  --ui-border: var(--ui-border-default);");

  lines.push("");
  lines.push("  /* Neutral --ui-* Brand & Accent Slots */");
  for (const [k, v] of Object.entries(theme.accent)) {
    lines.push(`  --ui-accent-${kebab(k)}: ${v};`);
  }
  lines.push("  --ui-primary: var(--ui-accent-primary);");
  lines.push("  --ui-secondary: var(--ui-accent-hover);");
  lines.push("  --ui-accent: var(--ui-accent-primary);");
  lines.push("  --ui-primary-text: var(--ui-accent-text);");
  lines.push("  --ui-secondary-text: var(--ui-ink-secondary);");
  lines.push("  --ui-header-bg: var(--ui-surface-paper);");
  lines.push("  --ui-header-ink: var(--ui-ink-primary);");

  lines.push("");
  lines.push("  /* Neutral --ui-* Semantic Status Slots */");
  for (const [k, v] of Object.entries(theme.semantic)) {
    lines.push(`  --ui-${kebab(k)}: ${v};`);
  }
  lines.push("  --ui-positive: var(--ui-success);");
  lines.push("  --ui-negative: var(--ui-danger);");
  lines.push("  --ui-neutral-bg: var(--ui-surface-subtle);");
  lines.push("  --ui-neutral-text: var(--ui-ink-primary);");
  lines.push("  --ui-neutral-border: var(--ui-border-default);");

  lines.push("");
  lines.push("  /* Neutral --ui-* Focus, Shadows, & Tooltip */");
  lines.push(`  --ui-focus-color: ${theme.focus.color};`);
  lines.push(`  --ui-focus-ring: ${theme.focus.ring};`);
  lines.push(`  --ui-focus-offset: ${theme.focus.offset};`);
  for (const [k, v] of Object.entries(theme.shadow)) {
    lines.push(`  --ui-shadow-${kebab(k)}: ${v};`);
  }
  lines.push("  --ui-tooltip-bg: var(--ui-ink-primary);");
  lines.push("  --ui-tooltip-fg: var(--ui-surface-bg);");

  lines.push("");
  lines.push("  /* Canonical --lotus-* Domain Token Aliases */");
  for (const [k, v] of Object.entries(theme.surface)) {
    lines.push(`  --lotus-surface-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-bg: var(--lotus-surface-bg);");
  lines.push("  --lotus-surface: var(--lotus-surface-paper);");
  for (const [k, v] of Object.entries(theme.ink)) {
    lines.push(`  --lotus-ink-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-ink: var(--lotus-ink-primary);");
  lines.push("  --lotus-on-accent: var(--lotus-ink-on-accent);");
  for (const [k, v] of Object.entries(theme.border)) {
    lines.push(`  --lotus-border-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-border: var(--lotus-border-default);");
  for (const [k, v] of Object.entries(theme.accent)) {
    lines.push(`  --lotus-accent-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-accent: var(--lotus-accent-primary);");
  for (const [k, v] of Object.entries(theme.semantic)) {
    lines.push(`  --lotus-${kebab(k)}: ${v};`);
  }
  lines.push(`  --lotus-focus-color: ${theme.focus.color};`);
  lines.push(`  --lotus-focus-ring: ${theme.focus.ring};`);
  lines.push(`  --lotus-focus-offset: ${theme.focus.offset};`);
  for (const [k, v] of Object.entries(theme.shadow)) {
    lines.push(`  --lotus-shadow-${kebab(k)}: ${v};`);
  }

  return lines.join("\n");
}

/**
 * Pre-Vase neutral dark values. Rapture and the Signet Stone palettes inherit any
 * --ui-* / --lotus-* variable they do not set themselves from the generic dark
 * block, so their dark blocks pin these values to stay byte-for-byte identical in
 * computed style when the Lotus dark theme changes.
 */
const LEGACY_NEUTRAL_DARK = {
  surface: {
    bg: "#0F1115",
    paper: "#171A21",
    subtle: "#1C2029",
    muted: "#232834",
    elevated: "#1F2430",
    overlay: "rgba(5, 7, 10, 0.72)",
  },
  ink: { primary: "#F4F4F5", secondary: "#D4D4D8", muted: "#A1A1AA", onAccent: "#0F1115" },
  border: { default: "#2A2F3D", strong: "#41485C", subtle: "#1E222D" },
  accent: {
    primary: "#C084FC",
    hover: "#D8B4FE",
    text: "#D8B4FE",
    bg: "#2B193D",
    border: "#6B3899",
  },
  focus: { color: "#38BDF8", ring: "2px solid #38BDF8", offset: "2px" },
  shadow: {
    sm: "0 1px 2px rgba(0, 0, 0, 0.35)",
    md: "0 8px 24px rgba(0, 0, 0, 0.45)",
    lg: "0 20px 48px rgba(0, 0, 0, 0.60)",
  },
};

function renderFontVars(fontFamily) {
  const lines = [];
  for (const [k, v] of Object.entries(fontFamily)) {
    lines.push(`  --ui-font-${kebab(k)}: ${v};`);
    lines.push(`  --lotus-font-${kebab(k)}: ${v};`);
  }
  return lines;
}

function varName(line) {
  return line.trim().split(":")[0];
}

/**
 * Lines that restore the legacy neutral dark value for every variable that the
 * Lotus dark theme changed and the palette block does not set itself.
 */
function renderLegacyDarkPins(tokens, paletteBlock) {
  const set = new Set(paletteBlock.split("\n").map(varName));
  const legacyTheme = { ...tokens.themes.dark, ...LEGACY_NEUTRAL_DARK };
  const legacy = [
    ...renderThemeVars(legacyTheme).split("\n"),
    ...renderFontVars(tokens.typography.fontFamily),
  ].filter((l) => l.trim().startsWith("--"));
  const current = new Set([
    ...renderThemeVars(tokens.themes.dark).split("\n"),
    ...renderFontVars({ ...tokens.typography.fontFamily, ...tokens.typography.fontFamilyDark }),
  ]);
  return legacy.filter((l) => !current.has(l) && !set.has(varName(l))).join("\n");
}

function renderPaletteVars(palette, modeObj) {
  return [
    `  --ui-primary: ${palette.primary};`,
    `  --ui-secondary: ${palette.secondary};`,
    `  --ui-accent: ${palette.accent};`,
    `  --ui-accent-primary: ${palette.primary};`,
    `  --ui-accent-hover: ${palette.secondary};`,
    `  --ui-accent-text: ${modeObj.accentText};`,
    `  --ui-primary-text: ${modeObj.primaryText};`,
    `  --ui-secondary-text: ${modeObj.secondaryText};`,
    `  --ui-surface-bg: ${modeObj.bg};`,
    `  --ui-bg: ${modeObj.bg};`,
    `  --ui-surface-paper: ${modeObj.paper};`,
    `  --ui-surface-elevated: ${modeObj.paper};`,
    `  --ui-surface: ${modeObj.paper};`,
    `  --ui-surface-active: ${modeObj.active};`,
    `  --ui-surface-subtle: color-mix(in srgb, ${modeObj.bg} 92%, ${modeObj.ink} 8%);`,
    `  --ui-surface-muted: color-mix(in srgb, ${modeObj.bg} 82%, ${modeObj.ink} 18%);`,
    `  --ui-ink-primary: ${modeObj.ink};`,
    `  --ui-ink: ${modeObj.ink};`,
    `  --ui-ink-secondary: color-mix(in srgb, ${modeObj.ink} 76%, transparent);`,
    `  --ui-ink-muted: color-mix(in srgb, ${modeObj.ink} 64%, transparent);`,
    `  --ui-ink-on-accent: ${modeObj.onAccent};`,
    `  --ui-on-accent: ${modeObj.onAccent};`,
    `  --ui-border-default: color-mix(in srgb, ${modeObj.ink} 14%, transparent);`,
    `  --ui-border: var(--ui-border-default);`,
    `  --ui-border-strong: color-mix(in srgb, ${modeObj.ink} 28%, transparent);`,
    `  --ui-border-subtle: color-mix(in srgb, ${modeObj.ink} 8%, transparent);`,
    `  --ui-focus-color: ${modeObj.primaryText};`,
    `  --ui-focus-ring: 2px solid ${modeObj.primaryText};`,
    `  --ui-header-bg: ${modeObj.headerBg};`,
    `  --ui-header-ink: ${modeObj.headerInk};`,
    `  --ui-tooltip-bg: ${modeObj.ink};`,
    `  --ui-tooltip-fg: ${modeObj.bg};`,
  ].join("\n");
}

function generateCss(tokens) {
  const sections = [];
  sections.push(`/**
 * @givelotus/ui — Unified Neutral (--ui-*) & Multi-Brand Design Tokens (v${tokens.version})
 *
 * AUTO-GENERATED from tokens.json via scripts/generate-tokens.mjs.
 * Do not edit tokens.css directly; update tokens.json and run \`npm run tokens:generate\`.
 *
 * Includes AA Light & Dark Mode token slots for:
 *   - Lotus (default :root / [data-ui-brand="lotus"])
 *   - Rapture ([data-ui-brand="rapture"] / [data-signet-theme="rapture"])
 *   - Signet Stone 7-theme palette (carnelian, lapis, bloodstone, onyx, sardonyx, classic, brand)
 */`);

  const rootLines = [];
  rootLines.push("  color-scheme: light;");
  rootLines.push(renderThemeVars(tokens.themes.light));
  rootLines.push("");
  rootLines.push("  /* Typography */");
  for (const [k, v] of Object.entries(tokens.typography.fontFamily)) {
    rootLines.push(`  --ui-font-${kebab(k)}: ${v};`);
    rootLines.push(`  --lotus-font-${kebab(k)}: ${v};`);
  }
  for (const [k, v] of Object.entries(tokens.typography.scale)) {
    rootLines.push(`  --ui-text-${kebab(k)}: ${v};`);
    rootLines.push(`  --lotus-text-${kebab(k)}: ${v};`);
  }
  for (const [k, v] of Object.entries(tokens.typography.lineHeight)) {
    rootLines.push(`  --ui-leading-${kebab(k)}: ${v};`);
    rootLines.push(`  --lotus-leading-${kebab(k)}: ${v};`);
  }
  for (const [k, v] of Object.entries(tokens.typography.weight)) {
    rootLines.push(`  --ui-weight-${kebab(k)}: ${v};`);
    rootLines.push(`  --lotus-weight-${kebab(k)}: ${v};`);
  }

  rootLines.push("");
  rootLines.push("  /* Spacing */");
  for (const [k, v] of Object.entries(tokens.spacing)) {
    rootLines.push(`  --ui-space-${kebab(k)}: ${v};`);
    rootLines.push(`  --lotus-space-${kebab(k)}: ${v};`);
  }

  rootLines.push("");
  rootLines.push("  /* Radii */");
  for (const [k, v] of Object.entries(tokens.radii)) {
    rootLines.push(`  --ui-radius-${kebab(k)}: ${v};`);
    rootLines.push(`  --lotus-radius-${kebab(k)}: ${v};`);
  }

  rootLines.push("");
  rootLines.push("  /* Z-Index & Overlay Portal Layers */");
  for (const [k, v] of Object.entries(tokens.zIndex)) {
    rootLines.push(`  --ui-z-${kebab(k)}: ${v};`);
    rootLines.push(`  --lotus-z-${kebab(k)}: ${v};`);
  }
  rootLines.push("  --ui-z-dialog-overlay: 7000;");
  rootLines.push("  --ui-z-dialog-content: 7001;");
  rootLines.push("  --ui-z-select: 7100;");
  rootLines.push("  --ui-z-menu: 7100;");
  rootLines.push("  --ui-z-context-menu: 7100;");
  rootLines.push("  --ui-z-combobox: 7100;");
  rootLines.push("  --ui-z-toast-portal: 7200;");
  rootLines.push("  --ui-z-tooltip-portal: 7200;");

  rootLines.push("");
  rootLines.push("  /* Layout & Viewport Slots */");
  rootLines.push("  --ui-viewport-width: 100%;");
  rootLines.push("  --ui-viewport-height: 100dvh;");
  rootLines.push("  --ui-bottom-nav-offset: 0px;");

  sections.push(`:root,\n[data-ui-brand="lotus"],\n[data-ui-theme="lotus-light"] {\n${rootLines.join("\n")}\n}`);

  const darkFonts = renderFontVars({
    ...tokens.typography.fontFamily,
    ...tokens.typography.fontFamilyDark,
  }).join("\n");
  const darkVars = `  color-scheme: dark;\n${renderThemeVars(tokens.themes.dark)}\n\n  /* Typography (Lotus dark — Brandon) */\n${darkFonts}`;
  sections.push(
    `[data-theme="dark"],\n.ui-dark,\n.lotus-dark,\n[data-ui-theme="lotus-dark"],\nbody.body--dark {\n${darkVars}\n}`,
  );
  sections.push(
    `@media (prefers-color-scheme: dark) {\n  [data-theme="auto"] {\n${darkVars
      .split("\n")
      .map((line) => (line ? `  ${line}` : line))
      .join("\n")}\n  }\n}`,
  );

  for (const palette of MULTI_BRAND_PALETTES) {
    const lightSel = palette.selectors.join(",\n");
    sections.push(
      `/* ${palette.comment} — Light Mode */\n${lightSel} {\n${renderPaletteVars(
        palette,
        palette.light,
      )}\n}`,
    );

    const darkSelectors = palette.selectors.flatMap((sel) => [
      `[data-theme="dark"]${sel}`,
      `[data-theme="dark"] ${sel}`,
      `${sel}.ui-dark`,
      `${sel}.body--dark`,
      `.ui-dark ${sel}`,
      `body.body--dark${sel}`,
      `body.body--dark ${sel}`,
    ]);
    sections.push(
      `/* ${palette.comment} — Dark Mode */\n${darkSelectors.join(
        ",\n",
      )} {\n${(() => {
        const block = renderPaletteVars(palette, palette.dark);
        const pins = renderLegacyDarkPins(tokens, block);
        return pins ? `${block}\n${pins}` : block;
      })()}\n}`,
    );
  }

  sections.push(`/* Signet Stone 7/7 — Dynamic Brand Slot ([data-ui-theme="brand"] / [data-signet-theme="brand"]) */
[data-ui-theme="brand"],
[data-signet-theme="brand"] {
  --ui-primary: var(--ui-brand-primary, var(--ui-accent-primary));
  --ui-secondary: var(--ui-brand-secondary, var(--ui-accent-hover));
  --ui-accent: var(--ui-brand-accent, var(--ui-primary));
  --ui-primary-text: var(--ui-brand-primary-text, var(--ui-primary));
  --ui-secondary-text: var(--ui-brand-secondary-text, var(--ui-secondary));
  --ui-accent-text: var(--ui-brand-accent-text, var(--ui-accent));
  --ui-header-bg: var(--ui-brand-header-bg, var(--ui-surface-paper));
  --ui-header-ink: var(--ui-brand-header-ink, var(--ui-ink-primary));
}`);

  sections.push(`/* Shared framework-free utility classes */
.ui-theme,
.lotus-theme {
  background-color: var(--ui-bg);
  color: var(--ui-ink);
  font-family: var(--ui-font-sans);
  line-height: var(--ui-leading-normal);
  -webkit-font-smoothing: antialiased;
}

.ui-theme :focus-visible,
.ui-focus-ring:focus-visible,
.lotus-theme :focus-visible,
.lotus-focus-ring:focus-visible {
  outline: var(--ui-focus-ring);
  outline-offset: var(--ui-focus-offset);
}

.ui-tabular,
.lotus-tabular {
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.ui-sr-only,
.lotus-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (prefers-reduced-motion: reduce) {
  .ui-theme *,
  .ui-theme *::before,
  .ui-theme *::after,
  .lotus-theme *,
  .lotus-theme *::before,
  .lotus-theme *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
`);

  return sections.join("\n\n");
}

const tokens = JSON.parse(readFileSync(tokensPath, "utf8"));
const generated = generateCss(tokens);
const checkOnly = process.argv.includes("--check");

if (checkOnly) {
  let existing = "";
  try {
    existing = readFileSync(cssPath, "utf8");
  } catch {
    console.error("tokens.css does not exist. Run `npm run tokens:generate`.");
    process.exit(1);
  }
  if (existing !== generated) {
    console.error("tokens.css is out of sync with tokens.json. Run `npm run tokens:generate`.");
    process.exit(1);
  }
  console.log("tokens.css is in sync with tokens.json.");
} else {
  writeFileSync(cssPath, generated, "utf8");
  console.log(`Generated ${cssPath} from ${tokensPath}.`);
}
