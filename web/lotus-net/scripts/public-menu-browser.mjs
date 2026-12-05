import assert from 'node:assert/strict';
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs';

const origin = process.env.LOTUS_SITE_URL ?? 'https://lotus.net';
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: {width: 1024, height: 768} });
    await page.goto(origin + '/');
    assert.equal(await page.getByRole('button', {name: 'Menu', exact: true}).isVisible(), false);
    assert.equal(await page.getByRole('navigation', {name: 'Main'}).isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.setViewportSize({width: 320, height: 568});
    let release;
    const loading = new Promise(resolve => { release = resolve; });
    await page.route(/\/_nuxt\/[^?]+\.js(?:\?|$)/, async route => {
      await loading;
      await route.continue();
    });
    try {
      await page.goto(origin + '/', {waitUntil: 'commit'});
      const menu = page.getByRole('button', {name: 'Menu', exact: true});
      const nav = page.getByRole('navigation', {name: 'Main'});
      await menu.waitFor();
      const disabled = await menu.isDisabled();
      if (!disabled) {
        await menu.focus();
        await page.keyboard.press('Enter');
        console.log(engine.name(), 'Visible enabled Menu accepted focus but Enter left it collapsed:', await menu.getAttribute('aria-expanded'));
      }
      assert.equal(disabled, true, 'Menu should indicate that it is waiting while the script is withheld');
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      release();
      await menu.and(page.locator(':enabled')).waitFor();
      await menu.click();
      assert.equal(await nav.evaluate(element => getComputedStyle(element).position), 'fixed');
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), 'hidden');
      const scroll = await page.evaluate(() => window.scrollY);
      await page.mouse.move(5, 250);
      await page.mouse.wheel(0, 600);
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => window.scrollY), scroll);
      await page.keyboard.press('Escape');
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      await menu.click();
      await nav.waitFor();
      await page.setViewportSize({width: 1024, height: 768});
      await page.getByRole('navigation', {name: 'Main'}).waitFor();
      await page.waitForFunction(() => document.querySelector('.menu-toggle').getAttribute('aria-expanded') === 'false');
      await page.setViewportSize({width: 320, height: 568});
      await nav.waitFor({state: 'hidden'});
      await menu.focus();
      await page.keyboard.press('Enter');
      const community = nav.getByRole('link', {name: 'Community', exact: true});
      await community.waitFor();
      await community.focus();
      await page.keyboard.press('Escape');
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      assert.equal(await menu.evaluate(element => document.activeElement === element), true);
      await page.keyboard.press('Enter');
      await community.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL('**/community/');
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      console.log(engine.name(), 'PASS delayed hydration, keyboard open, Escape focus return, Community navigation');
    } finally { release(); await page.close(); }
  } finally { await browser.close(); }
}
