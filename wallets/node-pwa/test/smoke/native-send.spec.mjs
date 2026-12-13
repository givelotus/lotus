// Opt-in proof against an isolated launch-rule regtest node.
// LOTUSD=/path/to/copied/lotusd NODE_PWA_LAUNCH_SEND=1 npm run smoke -- native-send.spec.mjs
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startNode, freePort } from './regtest.mjs';
import { createDevServer } from '../../tools/devserver.mjs';
import { formatAmount, fromRpc } from '../../src/lib/amount.js';

const binary = process.env.LOTUSD;
const sourceRoot = fileURLToPath(new URL('../../src/', import.meta.url));

test.skip(process.env.NODE_PWA_LAUNCH_SEND !== '1' || !binary,
  'set NODE_PWA_LAUNCH_SEND=1 and LOTUSD to run the local launch payment proof');

test('the browser sends the reviewed native amount and fee under launch rules', async ({ page }) => {
  const chronikPort = await freePort();
  const node = await startNode(binary, {
    launchRules: true,
    extraArgs: [
      '-acceptnonstdtxn=0', '-networkactive=0', '-gbtwithoutpeers=1',
      '-chronik=1', `-chronikbind=127.0.0.1:${chronikPort}`,
    ],
  });
  let server;
  try {
    expect(await node.rpc('getconnectioncount')).toBe(0);
    const config = await node.rpc('getchainconfig');
    expect(config.wallet.native_sending).toMatchObject({ available: true, method: 'walletcreatefundednativepsbt' });
    const decimals = config.currency.rpcdecimals;
    const sender = 'launch-sender';
    const receiver = 'launch-receiver';
    await node.rpc('createwallet', [sender]);
    await node.rpc('createwallet', [receiver]);
    const miningAddress = await node.rpc('getnewaddress', ['mature funding', 'native'], sender);
    const recipient = await node.rpc('getnewaddress', ['recipient', 'native'], receiver);
    await node.rpc('generatetoaddress', [101, miningAddress]);
    const quote = await node.rpc('getfeerateinfo');

    const feeVectors = JSON.parse(readFileSync(new URL('../../../../tools/lotus-v2-reference/vectors/fee_vectors.json', import.meta.url), 'utf8'));
    expect(feeVectors.schema).toBe('lotus/fee-vectors/11');
    const shape = feeVectors.vectors.find((row) => row.name === 'keyhash-payment-1in-2out');
    const expected = feeVectors.fee_rule_vectors.find((row) =>
      row.coins_spent === shape.coins_spent && row.coins_created === shape.coins_created &&
      row.token_outputs === shape.token_outputs && row.transaction_cost_cu === String(shape.cost.transaction_cost_cu) &&
      row.rate_per_kcu === String(quote.indexed_feerate_per_kcu) &&
      row.floor_rate_per_kcu === String(quote.floor_feerate_per_kcu) &&
      row.dust_limit_atoms === String(quote.dust_limit));
    expect(expected, 'schema 11 has a row for the quoted rate, dust limit and payment shape').toBeDefined();
    const fee = BigInt(expected.fee_atoms);
    const amount = '4.567891';
    const atoms = fromRpc(amount, decimals);

    ({ server } = createDevServer({ root: sourceRoot, rpcUrl: node.rpcUrl, auth: 'proxy', cookieFile: node.cookieFile }));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    await page.goto(`http://127.0.0.1:${server.address().port}/wallet/#/send?w=${sender}`);
    await page.getByLabel('Pay to').fill(recipient);
    await expect(page.locator('.address-status')).toHaveText('✓ valid');
    await page.getByLabel(/^Amount/).fill(amount);
    await page.getByRole('button', { name: 'Review' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm payment' });
    await expect(dialog).toContainText(recipient);
    await expect(dialog).toContainText(`${amount} XPI`);
    await expect(page.getByTestId('fee-preview')).toHaveText(`${formatAmount(fee, decimals)} XPI`);
    expect(await node.rpc('getrawmempool')).toEqual([]);

    await page.getByTestId('confirm-send').click();
    const sent = page.getByTestId('sent-txid');
    await expect(sent).toHaveText(/^[0-9a-f]{64}$/);
    const txid = (await sent.textContent()).trim();
    const entry = await node.rpc('getmempoolentry', [txid]);
    expect(fromRpc(entry.fees.base, decimals)).toBe(fee);

    let mined;
    // A template can include the previous frozen layer while the payment reaches the newest layer.
    for (let attempt = 0; attempt < 2; attempt++) {
      const [blockHash] = await node.rpc('generatetoaddress', [1, miningAddress]);
      const block = await node.rpc('getblock', [blockHash]);
      if (block.tx.includes(txid)) {
        mined = { blockHash, block };
        break;
      }
    }
    expect(mined, 'the payment confirms within two blocks').toBeDefined();
    const { blockHash, block } = mined;
    const payment = await node.rpc('getrawtransaction', [txid, true, blockHash]);
    expect(payment.version).toBe(7);
    expect(payment.vin).toHaveLength(shape.coins_spent);
    expect(payment.vout).toHaveLength(shape.coins_created);
    expect(payment.size).toBe(shape.size_bytes);
    const received = await node.rpc('gettransaction', [txid], receiver);
    expect(received.confirmations).toBe(1);
    expect(fromRpc(received.amount, decimals)).toBe(atoms);
    const stats = await node.rpc('getblockstats', [blockHash, ['totalfee']]);
    expect(fromRpc(stats.totalfee, decimals)).toBe(fee);

    await sent.click();
    await expect(page.getByTestId('tx-detail')).toContainText('1 confirmation');
    console.log(`Browser confirmed ${atoms} atoms at height ${block.height} with a ${fee}-atom fee.`);
  } finally {
    try {
      if (server?.listening) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    } finally {
      await node.stop();
    }
  }
});
