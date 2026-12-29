// Backup and restore against real regtest nodes. Runs for each binary given:
//   LOTUSD=/path/to/lotusd ECASHD=/path/to/ecashd npm run smoke -- backup.spec.mjs

import { test, expect } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startNode, freePort } from './regtest.mjs';
import { createDevServer } from '../../tools/devserver.mjs';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

for (const [chain, binary] of [['lotus', process.env.LOTUSD], ['ecash', process.env.ECASHD]]) {
  test.describe(chain, () => {
    test.skip(!binary, `set ${chain === 'lotus' ? 'LOTUSD' : 'ECASHD'} to run this test`);
    let node;
    let dev;
    let base;
    const at = (...parts) => join(node.datadir, ...parts);
    const names = () => readdirSync(at('regtest', 'wallets'), { recursive: true }).filter((f) => !/log\.\d+$|__db|-journal$/.test(f)).sort();

    test.beforeEach(async () => {
      node = await startNode(binary, { extraArgs: ['-networkactive=0', '-dbcache=50', '-par=1'] });
      for (const name of ['', 'second']) await node.rpc('createwallet', [name]);
      mkdirSync(at('safe'));
      dev = createDevServer({ root: SRC, rpcUrl: node.rpcUrl, auth: 'proxy', cookieFile: node.cookieFile });
      const port = await freePort();
      await new Promise((r) => dev.server.listen(port, '127.0.0.1', r));
      base = `http://127.0.0.1:${port}/wallet/`;
    });
    test.afterEach(async () => {
      dev?.server.closeAllConnections();
      dev?.server.close();
      await node?.stop();
      if (node) rmSync(node.datadir, { recursive: true, force: true });
    });

    const address = (wallet) => node.rpc('getnewaddress', [], wallet);
    const owns = async (wallet, addr) => (await node.rpc('getaddressinfo', [addr], wallet)).ismine;
    async function backUp(page, wallet, path) {
      await page.goto(`${base}#/wallets?w=${wallet}`);
      await expect(page.getByRole('heading', { name: /^Back up and encrypt/ })).toContainText(wallet || 'default');
      await page.getByLabel("Backup file on the node's computer").fill(path);
      await page.getByRole('button', { name: 'Back up wallet' }).click();
      const result = page.locator('form', { has: page.getByRole('heading', { name: 'Back up', exact: true }) }).getByRole('status').or(page.getByRole('alert'));
      await expect(result).toBeVisible();
      return result.innerText();
    }
    async function restore(page, name, path) {
      await page.getByLabel('Name for the restored wallet').fill(name);
      await page.getByLabel('Backup file to restore').fill(path);
      await page.getByRole('button', { name: 'Restore wallet' }).click();
    }

    test('two wallets backed up into one folder are two files, and both restore', async ({ page }) => {
      const mine = { '': await address(''), second: await address('second') };
      const saved = {};
      for (const wallet of ['', 'second']) {
        saved[wallet] = (await backUp(page, wallet, at('safe'))).replace('Backup saved: ', '').trim();
        expect(existsSync(saved[wallet])).toBe(true);
        expect(saved[wallet]).toMatch(new RegExp(`/safe/${chain}-regtest-${wallet || 'default'}-backup-\\d{4}-\\d\\d-\\d\\d-\\d{6}\\.dat$`));
      }
      expect(readdirSync(at('safe'))).toHaveLength(2);
      for (const wallet of ['', 'second']) {
        const name = `restored-${wallet || 'default'}`;
        await restore(page, name, saved[wallet]);
        await expect.poll(() => node.rpc('listwallets'), { timeout: 60_000 }).toContain(name);
        expect(await owns(name, mine[wallet])).toBe(true);
        expect(await owns(name, mine[wallet ? '' : 'second'])).toBe(false);
      }
    });

    test('the wallets folder, a wallet and an existing file are never written', async ({ page }) => {
      const mine = { '': await address(''), second: await address('second') };
      symlinkSync(at('regtest'), at('link'));
      writeFileSync(at('safe', 'taken.dat'), 'mine');
      const before = names();
      const wallets = at('regtest', 'wallets');
      for (const wallet of ['second', '']) {
        for (const path of [wallets, `${wallets}/`, join(wallets, 'new.dat'), join(wallets, 'second'), join(wallets, 'second', 'x.dat'), at('link', 'wallets'), at('link', 'wallets', 'second')]) {
          expect(await backUp(page, wallet, path), path).toContain('wallets folder');
        }
        expect(await backUp(page, wallet, at('safe', 'taken.dat'))).toContain('already exists');
      }
      expect(names()).toEqual(before);
      expect(readdirSync(at('safe'))).toEqual(['taken.dat']);
      await page.getByRole('button', { name: 'Use it' }).click();
      await page.getByRole('button', { name: 'Back up wallet' }).click();
      await expect(page.getByText(/^Backup saved: .*\/safe\/.*-default-backup-/)).toBeVisible();
      await node.restart();
      for (const wallet of ['', 'second']) {
        if (!(await node.rpc('listwallets')).includes(wallet)) await node.rpc('loadwallet', [wallet]);
        expect(await owns(wallet, mine[wallet]), `wallet "${wallet}" is still itself`).toBe(true);
      }
    });

    test('a failed restore leaves the wallet with that name alone', async ({ page }) => {
      mkdirSync(at('locked'));
      writeFileSync(at('locked', 'x.dat'), 'x');
      await page.goto(`${base}#/wallets?w=`);
      await expect(page.getByRole('heading', { name: 'Restore a backup' })).toBeVisible();
      await node.rpc('unloadwallet', ['second']);
      const before = names();
      chmodSync(at('locked'), 0);
      try {
        await restore(page, 'second', at('locked', 'x.dat'));
        await expect(page.getByRole('alert')).toContainText('already used');
        await restore(page, 'fresh', at('safe'));
        await expect(page.getByRole('alert')).toContainText('is a folder');
      } finally {
        chmodSync(at('locked'), 0o755);
      }
      expect(names()).toEqual(before);
    });
  });
}
