import assert from 'node:assert/strict';
import {chromium, webkit} from '../../../wallets/vase-web/node_modules/playwright/index.mjs';

assert.ok(process.env.LOTUS_EXPLORER_ORIGIN, 'Set LOTUS_EXPLORER_ORIGIN to the private pinned explorer.');
const origin = new URL(process.env.LOTUS_EXPLORER_ORIGIN);
assert.equal(origin.hostname, '127.0.0.1');
const status = await fetch(new URL('/v2/explorer/v1/status', origin)).then(response => response.json());
assert.equal(status.ready, true);
const tip = status.indexed_anchor;
const blockRoute = '#/blocks/' + tip.block_id;

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({viewport: {width: 320, height: 568}});
    const noOverflow = async () => assert.equal(await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth), true, 'Page fits at 320px with 200% text');
    await page.goto(origin.href);
    await page.getByText(/PRIVATE TESTNET.*TEST FUNDS ONLY/).waitFor();
    await page.getByRole('heading', {name: 'Latest blocks'}).waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await noOverflow();

    const block = page.getByRole('link', {name: 'Block ' + tip.height, exact: true});
    assert.equal(await block.getAttribute('href'), blockRoute);
    await block.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading', {name: 'Transactions', exact: true}).waitFor();
    assert.equal(new URL(page.url()).hash, blockRoute);
    await page.waitForFunction(() => document.activeElement === document.querySelector('#results h2'));

    await page.getByRole('link', {name: 'Skip to records'}).focus();
    await page.keyboard.press('Enter');
    assert.ok(await page.locator('#results').evaluate(element => element === document.activeElement));
    assert.equal(new URL(page.url()).hash, blockRoute, 'Skipping to records preserves the block link');

    await page.getByRole('link', {name: 'Branch inspector ↓'}).focus();
    await page.keyboard.press('Enter');
    const inspector = page.locator('#branch-form');
    assert.ok(await inspector.evaluate(element => element.open));
    assert.ok(await inspector.locator('summary').evaluate(element => element === document.activeElement));
    assert.equal(new URL(page.url()).hash, blockRoute, 'Opening the inspector preserves the block link');
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('#roots').evaluate(element => element === document.activeElement));
    await noOverflow();

    const transaction = page.locator('#results a[href^="#/transactions/by-id/"]').first();
    const txid = (await transaction.getAttribute('href')).split('/').at(-1);
    assert.match(txid, /^[0-9a-f]{64}$/);
    const paymentLookup = page.getByRole('textbox', {name: 'Find a payment'});
    await paymentLookup.fill('invalid');
    await paymentLookup.press('Enter');
    await page.getByText('Check the transaction ID. Copy it again from your wallet.').waitFor();
    assert.equal(await paymentLookup.getAttribute('aria-invalid'), 'true');
    await paymentLookup.fill(txid);
    await paymentLookup.press('Enter');
    await page.getByRole('heading', {name: 'Amounts in this transaction'}).waitFor();
    await page.getByText(/Network fee unavailable/).waitFor();
    assert.equal(new URL(page.url()).hash, '#/transactions/by-id/' + txid);
    await noOverflow();

    await page.getByText('Other search options', {exact: true}).click();
    await page.locator('#kind').selectOption('outpoint');
    const format = page.getByText('Enter the transaction ID, a colon, and the output number.');
    await format.waitFor();
    assert.equal(await page.locator('#query').getAttribute('aria-describedby'), 'query-format');
    await page.getByRole('textbox', {name: 'Find a transaction output'}).fill(txid + ':0');
    await page.getByRole('button', {name: 'Search', exact: true}).click();
    await page.getByRole('heading', {name: 'Historical output'}).waitFor();
    await page.locator('#results .flow-card').waitFor();
    assert.equal(new URL(page.url()).hash, '#/outputs/' + txid + '/0');
    await noOverflow();

    await page.goto(new URL('#branch-form', origin).href);
    await page.reload();
    await page.getByRole('heading', {name: 'Latest blocks'}).waitFor();
    assert.ok(await inspector.evaluate(element => element.open), 'A direct inspector link opens the panel');
    await page.goto(new URL('#results', origin).href);
    await page.reload();
    await page.getByRole('heading', {name: 'Latest blocks'}).waitFor();
    assert.ok(await page.locator('#results').evaluate(element => element === document.activeElement));
    console.log(engine.name() + ': pinned block and output, keyboard disclosure, skip link, deep links and 200% layout passed');
  } finally {
    await browser.close();
  }
}
