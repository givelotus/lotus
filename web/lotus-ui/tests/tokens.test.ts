import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const rootDir = resolve(__dirname, "..");

describe("@lotus/ui design tokens", () => {
  const tokens = JSON.parse(readFileSync(resolve(rootDir, "tokens.json"), "utf8"));
  const css = readFileSync(resolve(rootDir, "tokens.css"), "utf8");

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

  it("generates CSS variables for light, dark, and auto themes", () => {
    expect(css).toContain(":root {");
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('[data-theme="auto"]');
    expect(css).toContain("--lotus-accent-primary: #6B0080;");
    expect(css).toContain("--lotus-accent-primary: #C084FC;");
    expect(css).toContain("--lotus-focus-ring:");
    expect(css).toContain("--lotus-radius-pill: 9999px;");
  });
});
