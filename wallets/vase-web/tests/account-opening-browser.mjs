// Isolated component regression: the actual LiveWallet mounts while an account
// opening action owns the busy flag. No network, funds, or real wallet material.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startVite } from './vite-server.mjs';
import { chromium } from 'playwright';

const syntheticWallet = {
  name: 'synthetic-wallet-opening-regression',
  enforce: 'pre',
  resolveId(id) {
    if (id === '/account-opening-entry.js') return '\0account-opening-entry';
    if (id === './live-wallet.js') return '\0synthetic-wallet';
  },
  load(id) {
    if (id === '\0account-opening-entry') return `
      import { createApp, h, ref } from 'vue';
      import LiveWallet from '/src/LiveWallet.vue';
      const busy = ref(true);
      window.opens=window.balances=window.histories=0;
      window.setExternalBusy = value => busy.value=value;
      createApp({render:()=>h(LiveWallet,{seed:new Uint8Array(32),externalBusy:busy.value})}).mount('#app');
    `;
    if (id !== '\0synthetic-wallet') return;
    return `
      import { mainnetPaymentChain } from '/src/payment-chain.js';
      export const paymentChain = mainnetPaymentChain();
      export async function openVaseWallet() {
        window.opens++;
        return {
          localReceiveAddress() { return { raw: 'wallet-address' }; },
          async balance() { window.balances++; return { confirmed: 0n, spendable: 0n }; },
          async getNativeTransfers() { window.histories++; return []; }
        };
      }
    `;
  },
  configureServer(server) {
    server.middlewares.use('/account-opening-regression', (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><main id="app"></main><script type="module" src="/account-opening-entry.js"></script>');
    });
  },
};
// The browser cannot load the wallet's CommonJS packages until Vite has bundled them. That goes
// in a folder of this test's own.
const cacheDir=await mkdtemp(join(tmpdir(),'vase-account-opening-'));
const server=await startVite({
  cacheDir,
  optimizeDeps:{noDiscovery:false,entries:['src/LiveWallet.vue']},
  plugins:[syntheticWallet],
  server:{ middlewareMode:false, host:'127.0.0.1', port:0 },
});
await server.listen();
const browser=await chromium.launch({executablePath:process.env.VASE_CHROMIUM_PATH||undefined});
try {
  const page=await browser.newPage();
  const {port}=server.httpServer.address();
  // The wallet asks its usual address for prices, where another test's server may be counting requests.
  await page.route(url=>url.port!==String(port),route=>route.abort());
  await page.goto(`http://127.0.0.1:${port}/account-opening-regression`);
  const receive=page.getByRole('button',{name:'Receive',exact:true});
  await receive.waitFor();
  assert.equal(await receive.isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.opens),0);
  await page.evaluate(()=>window.setExternalBusy(false));
  await page.waitForFunction(()=>window.histories===1);
  await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Receive').disabled);
  assert.equal(await page.evaluate(()=>window.opens),1);
  assert.equal(await page.evaluate(()=>window.balances),1);
  await page.evaluate(()=>window.setExternalBusy(true));
  await page.evaluate(()=>window.setExternalBusy(false));
  await page.waitForTimeout(100);
  assert.deepEqual(await page.evaluate(()=>[window.opens,window.balances,window.histories]),[1,1,1]);
  console.log('Deferred initial synchronization enables Receive exactly once.');
} finally {
  await browser.close();
  await server.close();
  await rm(cacheDir,{recursive:true,force:true});
}
