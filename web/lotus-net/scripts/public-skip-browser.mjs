import assert from 'node:assert/strict';
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs';
const origin = process.env.LOTUS_SITE_URL ?? 'https://lotus.net';
const modes = [true, false];
const routes = ['/', '/get-started/', '/learn/payment/', '/wallets/', '/community/', '/developers/explorer/', '/writing/the-need-for-ethical-money/'];
let seen = 0;
const errors = [];
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const javaScriptEnabled of modes) {
      const context = await browser.newContext({ viewport: { width: 320, height: 568 }, javaScriptEnabled });
      try {
        for (const route of routes) {
          const page = await context.newPage();
          await page.goto(origin + route, {waitUntil:'load'});
          if (javaScriptEnabled) {
            await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
          }
          const link = page.getByRole('link', {name:'Skip to content'});
          await link.focus();
          await page.keyboard.press('Enter');
          await page.waitForURL('**/#content');
          const main = page.locator('main#content');
          await page.waitForFunction(
            () => document.activeElement === document.getElementById("content"),
            null,
            { timeout: 2000 },
          ).catch(error => {
            if (error.name !== "TimeoutError") throw error;
          });
          const actual = await main.evaluate(el => document.activeElement === el);
          console.log(engine.name(), javaScriptEnabled, route, actual ? 'FOCUSED' : 'FOCUS NOT MOVED');
          seen++;
          if (!actual) errors.push([engine.name(), javaScriptEnabled, route].join(' '));
          await page.close();
        }
      } finally { await context.close(); }
    }
  } finally { await browser.close(); }
}
assert.equal(seen, 28);
assert.deepEqual(errors, [], 'Skip link must move actual keyboard focus to the main landmark');
