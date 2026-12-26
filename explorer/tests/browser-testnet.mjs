import assert from 'node:assert/strict';
import {chromium, webkit} from '../../wallets/vase-web/node_modules/playwright/index.mjs';

assert.ok(process.env.LOTUS_EXPLORER_ORIGIN, 'Set LOTUS_EXPLORER_ORIGIN to the private pinned explorer.');
const origin = new URL(process.env.LOTUS_EXPLORER_ORIGIN);
assert.equal(origin.hostname, '127.0.0.1');
const status = await fetch(new URL('/api/v1/explorer/status', origin)).then(response => response.json());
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
    const returnLink = page.getByRole('link', {name: 'Back to Lotus.net'});
    assert.ok(await returnLink.isVisible());
    assert.equal(await returnLink.getAttribute('href'), 'https://lotus.net/');
    await page.getByText(/(?:PRIVATE )?TESTNET · LOTUS$/).waitFor();
    await page.getByRole('heading', {name: 'Latest blocks'}).waitFor();
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await noOverflow();

    await page.getByRole('heading', {name: 'Network overview'}).waitFor();
    const assets = page.getByRole('link', {name: 'Assets', exact: true});
    await assets.click();
    const assetsHeading = page.getByRole('heading', {name: 'Native assets'});
    await assetsHeading.waitFor();
    assert.equal(await assetsHeading.evaluate(el => el.matches(':focus-visible')), false);
    await page.getByRole('link', {name: 'Transactions', exact: true}).click();
    await page.getByRole('heading', {name: 'Recent transactions'}).waitFor();
    assert.ok(await page.locator('#results a[href^="#/transactions/by-id/"]').first().isVisible());
    await page.getByRole('link', {name: 'Mining cost', exact: true}).click();
    await page.getByRole('heading', {name: 'Mining electricity cost'}).waitFor();
    assert.equal(await page.locator('#branch-form').isVisible(), false);
    assert.equal(await page.getByLabel('Your electricity rate (USD per kWh)').inputValue(), '0.1817');
    await page.getByRole('link', {name: 'Network', exact: true}).click();
    await page.getByRole('heading', {name: 'Network overview'}).waitFor();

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

    const transaction = page.locator('#results a[href^="#/transactions/by-id/"]').first();
    const txid = (await transaction.getAttribute('href')).split('/').at(-1);
    assert.match(txid, /^[0-9a-f]{64}$/);
    await page.getByRole('link', {name: 'Branch inspector', exact: true}).focus();
    await page.keyboard.press('Enter');
    const inspector = page.locator('#branch-form');
    await inspector.waitFor();
    const inspectorHeading = inspector.getByRole('heading');
    await page.waitForFunction(() => document.activeElement === document.querySelector('#branch-form-heading'));
    assert.ok(await inspectorHeading.isVisible());
    assert.equal(new URL(page.url()).hash, '#/branches');
    await page.keyboard.press('Tab');
    assert.ok(await page.locator('#roots').evaluate(element => element === document.activeElement));
    await noOverflow();

    const paymentLookup = page.getByRole('searchbox', {name: 'Search Explorer'});
    await paymentLookup.fill('invalid');
    await paymentLookup.press('Enter');
    await page.locator('#query-error').waitFor();
    assert.equal(await paymentLookup.getAttribute('aria-invalid'), 'true');
    await paymentLookup.fill(txid);
    await paymentLookup.press('Enter');
    await page.getByRole('heading', {name: 'Outputs', exact: true}).waitFor();
    await page.locator('[data-testid="tx-hero"] .fact', {hasText: 'Block'}).first().waitFor();
    assert.equal(new URL(page.url()).hash, '#/transactions/by-id/' + txid);
    await noOverflow();

    await page.locator('#kind').selectOption('outpoint');
    assert.equal(await page.locator('#query-format').textContent(), 'Enter the transaction ID, a colon, and the output number.');
    assert.equal(await page.locator('#query').getAttribute('aria-describedby'), 'query-format');
    await page.getByRole('searchbox', {name: 'Find a transaction output'}).fill(txid + ':0');
    await page.getByRole('button', {name: 'Search', exact: true}).click();
    await page.getByRole('heading', {name: 'Output', exact: true}).waitFor();
    await page.locator('#results .flow-card').waitFor();
    assert.equal(new URL(page.url()).hash, '#/outputs/' + txid + '/0');
    await noOverflow();

    await page.goto(new URL('#branch-form', origin).href);
    await page.reload();
    await inspector.waitFor();
    assert.equal(new URL(page.url()).hash, '#/branches', 'Legacy inspector links resolve to the new page');
    await page.goto(new URL('#results', origin).href);
    await page.reload();
    await page.getByRole('heading', {name: 'Latest blocks'}).waitFor();
    assert.ok(await page.locator('#results').evaluate(element => element === document.activeElement));
    console.log(engine.name() + ': pinned block and output, keyboard disclosure, skip link, deep links and 200% layout passed');
  } finally {
    await browser.close();
  }
}
