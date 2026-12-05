// Release gate: exercise the actual embedded wallet, not the dev server.
import { test, expect } from '@playwright/test';
import { rmSync } from 'node:fs';
import { startNode } from './regtest.mjs';

const binary = process.env.LOTUSD;
test.skip(!binary || !process.env.NODE_PWA_REQUIRE_EMBEDDED,
  'set LOTUSD and NODE_PWA_REQUIRE_EMBEDDED=1 for the release gate');

test('embedded RPC wallet creates, funds and sends a regtest payment', async ({ page }) => {
  const node = await startNode(binary);
  try {
    expect(await node.rpc('getblockcount')).toBe(0);
    const launch = await node.rpc('getwalletpwaurl');
    expect(launch.pwa_version).toBeTruthy();
    const url = new URL(launch.url);
    expect(url.origin).toBe(new URL(node.rpcUrl).origin);
    expect(url.pathname).toBe('/wallet/');
    expect(url.hash).toMatch(/^#\/login\/[0-9a-f]{64}$/);
    await page.goto(launch.url);
    await expect(page.getByTestId('no-wallet')).toBeVisible();
    await page.getByRole('link', { name: 'Create or open a wallet' }).click();
    await page.getByLabel('Wallet name').fill('release-proof');
    await page.getByRole('button', { name: 'Create wallet' }).click();
    await expect(page.getByTestId('wallet-picker')).toHaveText(/release-proof/);
    expect(page.url()).not.toContain(url.hash.slice(8));
    await page.getByRole('link', { name: 'Receive', exact: true }).click();
    await page.getByLabel('Label (optional)', { exact: true }).fill('mining');
    await page.getByRole('button', { name: 'Create payment request' }).click();
    const mining = (await page.getByTestId('request-address').textContent()).trim();
    expect(mining).toMatch(/^rxpi1p/);
    await page.getByRole('button', { name: 'Close' }).click();
    await node.rpc('generatetoaddress', [101, mining]);
    expect(await node.rpc('getbalance', [], 'release-proof')).toBeGreaterThan(0);
    const dest = await node.rpc('getnewaddress', ['payment', 'native'], 'release-proof');
    await page.getByRole('link', { name: 'Send', exact: true }).click();
    await page.getByLabel('Pay to').fill(dest);
    await expect(page.locator('.address-status')).toHaveText('✓ valid');
    await page.getByLabel(/^Amount/).fill('1');
    await page.getByRole('button', { name: 'Review' }).click();
    await expect(page.getByRole('dialog', { name: 'Confirm payment' })).toBeVisible();
    await page.getByTestId('confirm-send').click();
    const txid = (await page.getByTestId('sent-txid').textContent()).trim();
    expect(txid).toMatch(/^[0-9a-f]{64}$/);
    const tx = await node.rpc('gettransaction', [txid], 'release-proof');
    expect(tx.details.some((d) => d.address === dest)).toBe(true);
    await node.rpc('generatetoaddress', [1, mining]);
    expect((await node.rpc('gettransaction', [txid], 'release-proof')).confirmations).toBeGreaterThan(0);
  } finally {
    await node.stop();
    rmSync(node.datadir, { recursive: true, force: true });
  }
});
