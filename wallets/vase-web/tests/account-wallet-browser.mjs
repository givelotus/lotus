// Real browser Web Crypto/localStorage acceptance for the envelope only.
// Synthetic export-key/PRF material; no account service, WebAuthn device,
// real wallet data or spend authority is exercised.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { startVite } from './vite-server.mjs';

const blank = '/disposable-wallet-crypto';
const server = await startVite({
  plugins: [{
    name: 'disposable-wallet-crypto-page',
    configureServer: ({ middlewares }) => {
      middlewares.use(blank, (_request, response) => {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><title>Disposable wallet crypto fixture</title>');
      });
    },
  }],
  server: { middlewareMode: false, host: '127.0.0.1', port: 0 },
});
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}${blank}`;
try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({ headless: true });
    try {
      const first = await browser.newContext();
      const firstPage = await first.newPage();
      await firstPage.goto(url);
      const receipt = await firstPage.evaluate(async () => {
        const codec = await import('/src/account-wallet-envelope.js');
        const local = await import('/src/account-wallet-local.js');
        const seed = new Uint8Array(32).fill(42);
        const network = { AccountID: '11111111-1111-4111-8111-111111111111', ProfileID: 'lotus-devnet',
          ChainID: '11'.repeat(32), Genesis: '22'.repeat(32), Checkpoint: '33'.repeat(32) };
        const scope = { ...network, WalletID: await codec.deriveAccountWalletId(network, seed) };
        const opaque = { kind: 'opaque-export', credentialId: '22222222-2222-4222-8222-222222222222',
          keyEpoch: 1, secret: new Uint8Array(64).fill(25) };
        const prf = { kind: 'webauthn-prf', credentialId: '33333333-3333-4333-8333-333333333333',
          keyEpoch: 1, secret: new Uint8Array(32).fill(66) };
        const envelope = await codec.createWalletEnvelope(scope, seed, opaque);
        const unlocked = await local.saveAccountWallet(scope, envelope, opaque);
        const both = await codec.enrollWalletWrap(scope, envelope, unlocked, prf);
        const saved = await local.saveAccountWallet(scope, both, prf, {
          expected: local.inspectAccountWallet(scope.Checkpoint), revision: 1,
          passkeyCredentials: [{ credentialId: prf.credentialId, publicCredentialId: 'c3ludGhldGlj' }],
        });
        const ok = saved.seed.every(byte => byte === 42);
        for (const clear of [seed, unlocked.seed, unlocked.dek, opaque.secret, prf.secret, saved.seed, saved.dek]) clear.fill(0);
        // The receipt is exactly the ciphertext/scope and revision; no secret
        // value or plaintext fingerprint is transferred between contexts.
        return { ok, scope, envelope: both, revision: 1 };
      });
      assert.equal(receipt.ok, true);
      const second = await browser.newContext();
      const secondPage = await second.newPage();
      await secondPage.goto(url);
      const restored = await secondPage.evaluate(async ({ scope, envelope, revision }) => {
        const codec = await import('/src/account-wallet-envelope.js');
        const local = await import('/src/account-wallet-local.js');
        const empty = local.inspectAccountWallet(scope.Checkpoint) === null;
        const opaque = { kind: 'opaque-export', credentialId: '22222222-2222-4222-8222-222222222222',
          keyEpoch: 1, secret: new Uint8Array(64).fill(25) };
        const prf = { kind: 'webauthn-prf', credentialId: '44444444-4444-4444-8444-444444444444',
          keyEpoch: 1, secret: new Uint8Array(32).fill(77) };
        const unlocked = await local.saveAccountWallet(scope, envelope, opaque, { revision });
        const both = await codec.enrollWalletWrap(scope, envelope, unlocked, prf);
        const saved = await local.saveAccountWallet(scope, both, prf, {
          expected: local.inspectAccountWallet(scope.Checkpoint), revision, synced: false,
          passkeyCredentials: [{ credentialId: prf.credentialId, publicCredentialId: 'c2Vjb25k' }],
        });
        const opened = await codec.unlockWalletEnvelope(scope, local.inspectAccountWallet(scope.Checkpoint).envelope, prf);
        const ok = opened.seed.every(byte => byte === 42) && saved.seed.every(byte => byte === 42);
        for (const clear of [unlocked.seed, unlocked.dek, opaque.secret, prf.secret,
          saved.seed, saved.dek, opened.seed, opened.dek]) clear.fill(0);
        return { empty, ok };
      }, receipt);
      assert.deepEqual(restored, { empty: true, ok: true });
      console.log(engine.name(), 'encrypted envelope restored across isolated browser contexts and independently unlocked');
      await second.close();
      await first.close();
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
