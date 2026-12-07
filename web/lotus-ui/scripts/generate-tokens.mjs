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

function renderThemeVars(theme) {
  const lines = [];
  lines.push("  /* Surfaces */");
  for (const [k, v] of Object.entries(theme.surface)) {
    lines.push(`  --lotus-surface-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-bg: var(--lotus-surface-bg);");
  lines.push("  --lotus-surface: var(--lotus-surface-paper);");

  lines.push("");
  lines.push("  /* Ink & Text */");
  for (const [k, v] of Object.entries(theme.ink)) {
    lines.push(`  --lotus-ink-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-ink: var(--lotus-ink-primary);");
  lines.push("  --lotus-on-accent: var(--lotus-ink-on-accent);");

  lines.push("");
  lines.push("  /* Borders */");
  for (const [k, v] of Object.entries(theme.border)) {
    lines.push(`  --lotus-border-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-border: var(--lotus-border-default);");

  lines.push("");
  lines.push("  /* Brand Accent (Lotus Purple) */");
  for (const [k, v] of Object.entries(theme.accent)) {
    lines.push(`  --lotus-accent-${kebab(k)}: ${v};`);
  }
  lines.push("  --lotus-accent: var(--lotus-accent-primary);");

  lines.push("");
  lines.push("  /* Semantic Accents */");
  for (const [k, v] of Object.entries(theme.semantic)) {
    lines.push(`  --lotus-${kebab(k)}: ${v};`);
  }

  lines.push("");
  lines.push("  /* Focus Ring */");
  lines.push(`  --lotus-focus-color: ${theme.focus.color};`);
  lines.push(`  --lotus-focus-ring: ${theme.focus.ring};`);
  lines.push(`  --lotus-focus-offset: ${theme.focus.offset};`);

  lines.push("");
  lines.push("  /* Elevation Shadows */");
  for (const [k, v] of Object.entries(theme.shadow)) {
    lines.push(`  --lotus-shadow-${kebab(k)}: ${v};`);
  }

  return lines.join("\n");
}

function generateCss(tokens) {
  const sections = [];
  sections.push(`/**
 * @lotus/ui — Canonical Lotus Design Tokens (v${tokens.version})
 *
 * AUTO-GENERATED from tokens.json via scripts/generate-tokens.mjs.
 * Do not edit tokens.css directly; update tokens.json and run \`npm run tokens:generate\`.
 *
 * Supports light mode by default, dark mode via \`[data-theme="dark"]\` or \`.lotus-dark\`,
 * and automatic system dark mode via \`[data-theme="auto"]\`.
 */`);

  const rootLines = [];
  rootLines.push("  color-scheme: light;");
  rootLines.push(renderThemeVars(tokens.themes.light));
  rootLines.push("");
  rootLines.push("  /* Typography */");
  for (const [k, v] of Object.entries(tokens.typography.fontFamily)) {
    rootLines.push(`  --lotus-font-${kebab(k)}: ${v};`);
  }
  for (const [k, v] of Object.entries(tokens.typography.scale)) {
    rootLines.push(`  --lotus-text-${kebab(k)}: ${v};`);
  }
  for (const [k, v] of Object.entries(tokens.typography.lineHeight)) {
    rootLines.push(`  --lotus-leading-${kebab(k)}: ${v};`);
  }
  for (const [k, v] of Object.entries(tokens.typography.weight)) {
    rootLines.push(`  --lotus-weight-${kebab(k)}: ${v};`);
  }

  rootLines.push("");
  rootLines.push("  /* Spacing */");
  for (const [k, v] of Object.entries(tokens.spacing)) {
    rootLines.push(`  --lotus-space-${kebab(k)}: ${v};`);
  }

  rootLines.push("");
  rootLines.push("  /* Radii */");
  for (const [k, v] of Object.entries(tokens.radii)) {
    rootLines.push(`  --lotus-radius-${kebab(k)}: ${v};`);
  }

  rootLines.push("");
  rootLines.push("  /* Z-Index */");
  for (const [k, v] of Object.entries(tokens.zIndex)) {
    rootLines.push(`  --lotus-z-${kebab(k)}: ${v};`);
  }

  sections.push(`:root {\n${rootLines.join("\n")}\n}`);

  const darkVars = `  color-scheme: dark;\n${renderThemeVars(tokens.themes.dark)}`;
  sections.push(`[data-theme="dark"],\n.lotus-dark {\n${darkVars}\n}`);
  sections.push(`@media (prefers-color-scheme: dark) {\n  [data-theme="auto"] {\n${darkVars
    .split("\n")
    .map((line) => (line ? `  ${line}` : line))
    .join("\n")}\n  }\n}`);

  sections.push(`/* Shared utility classes */
.lotus-theme {
  background-color: var(--lotus-bg);
  color: var(--lotus-ink);
  font-family: var(--lotus-font-sans);
  line-height: var(--lotus-leading-normal);
  -webkit-font-smoothing: antialiased;
}

.lotus-theme :focus-visible,
.lotus-focus-ring:focus-visible {
  outline: var(--lotus-focus-ring);
  outline-offset: var(--lotus-focus-offset);
}

.lotus-tabular {
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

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
