#!/usr/bin/env node
// Regenerates src/icons/*.png from the SVGs beside them, using the Playwright
// Chromium of the smoke tests. Run after changing an SVG; the PNGs are committed.

import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const dir = new URL('../src/icons/', import.meta.url);
// Maskable icons fill the square and keep the drawing in the 80% safe zone.
// The generic icon is a full square already; only its size is reduced.
const ICONS = [
  { svg: 'icon', background: '#1f6f5c' },
  { svg: 'lotus', background: '#faf9f6' },
  { svg: 'ecash', background: '#0074c2' },
];

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(svg, size, scale, background, file) {
  const src = `data:image/svg+xml;base64,${readFileSync(new URL(`${svg}.svg`, dir)).toString('base64')}`;
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<body style="margin:0;display:grid;place-items:center;height:100vh;background:${background}">
    <img src="${src}" style="width:${scale * 100}%;height:${scale * 100}%">`);
  await page.locator('img').evaluate((img) => img.decode());
  writeFileSync(new URL(file, dir), await page.screenshot({ omitBackground: true }));
  console.log(`wrote ${file}`);
}
for (const { svg, background } of ICONS) {
  const maskable = svg === 'icon' ? 'maskable-512.png' : `${svg}-maskable-512.png`;
  await render(svg, 192, 1, 'transparent', `${svg}-192.png`);
  await render(svg, 512, 1, 'transparent', `${svg}-512.png`);
  await render(svg, 512, 0.75, background, maskable);
}
await browser.close();
