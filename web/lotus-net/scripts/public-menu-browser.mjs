import assert from 'node:assert/strict';
import { chromium, webkit } from '../../../wallets/vase-web/node_modules/playwright/index.mjs';

const origin = process.env.LOTUS_SITE_URL ?? 'https://lotus.net';
const hosted = process.env.LOTUS_PERSONA_HOSTED_REVIEW === '1';
const expectedExplorer = process.env.LOTUS_PUBLIC_EXPLORER === '1';
const accountName = hosted ? 'Join' : 'Community';
const accountPath = hosted ? '/citizens/' : '/community/';
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: {width: 320, height: 568} });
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
      await menu.focus();
      await page.keyboard.press('Enter');
      const accountLink = nav.getByRole('link', {name: accountName, exact: true});
      await accountLink.waitFor();
      const explorer = nav.getByRole('link', {name: 'Explorer', exact: true});
      if (expectedExplorer) {
        assert.equal(await explorer.count(), 1, 'Expected a public Explorer link in the main menu');
        assert.equal(await explorer.getAttribute('href'), 'https://explorer.lotus.net/');
      } else {
        assert.equal(await explorer.count(), 0, 'Explorer must stay off the menu until its public endpoint is qualified');
      }
      assert.equal(await nav.getByRole('link', {name: 'Explorer status', exact: true}).count(), 0);
      await accountLink.focus();
      await page.keyboard.press('Escape');
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      assert.equal(await menu.evaluate(element => document.activeElement === element), true);
      await page.keyboard.press('Enter');
      await accountLink.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(url => url.pathname === accountPath);
      assert.equal(await menu.getAttribute('aria-expanded'), 'false');
      console.log(engine.name(), 'PASS delayed hydration, keyboard open, Escape focus return, ' + accountName + ' navigation, Explorer ' + (expectedExplorer ? 'direct' : 'off'));
    } finally { release(); await page.close(); }
  } finally { await browser.close(); }
}
