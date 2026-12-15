import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'vite';
import { encrypt } from '@metamask/browser-passworder';
import { bytesToHex } from '@noble/hashes/utils';

function installMemoryLocalStorage() {
  const store = new Map();
  globalThis.localStorage = {
    get length() { return store.size; },
    key(index) { return [...store.keys()][index] ?? null; },
    getItem(key) { return store.has(key) ? store.get(key) : null; },
    setItem(key, value) { store.set(key, String(value)); },
    removeItem(key) { store.delete(key); },
    clear() { store.clear(); },
  };
  return store;
}

async function withVite(fn) {
  const server = await createServer({
    configFile: 'vite.live.config.js',
    server: { middlewareMode: true, watch: null, hmr: false },
    appType: 'custom',
  });
  try {
    const vaultMod = await server.ssrLoadModule('/src/vault.js');
    const flowMod = await server.ssrLoadModule('/src/account-wallet-flow.js');
    const envMod = await server.ssrLoadModule('/src/account-wallet-envelope.js');
    const netMod = await server.ssrLoadModule('/src/account-backup-network.js');
    await fn({ vaultMod, flowMod, envMod, netMod, server });
  } finally {
    await server.close();
  }
}

test('local-only wallet created on testnet unlocks seamlessly on mainnet with the same password and master seed', async () => {
  await withVite(async ({ vaultMod }) => {
    installMemoryLocalStorage();
    const testnetCheckpoint = 'aa'.repeat(32);
    const mainnetCheckpoint = 'bb'.repeat(32);
    const password = 'correct horse battery staple';

    assert.equal(vaultMod.vaultStatus(testnetCheckpoint), 'create');
    const testnetSeed = await vaultMod.openVault(testnetCheckpoint, password, 'create');
    assert.equal(testnetSeed.length, 32);

    // Mainnet launches with a brand-new block-1 checkpoint: vaultStatus reports 'unlock',
    // and the user's existing password opens the exact same master seed.
    assert.equal(vaultMod.vaultStatus(mainnetCheckpoint), 'unlock');
    const mainnetSeed = await vaultMod.openVault(mainnetCheckpoint, password, 'unlock');
    assert.equal(bytesToHex(mainnetSeed), bytesToHex(testnetSeed));

    testnetSeed.fill(0);
    mainnetSeed.fill(0);
  });
});

test('legacy per-checkpoint testnet local vault upgrades seamlessly to unified vault on mainnet unlock', async () => {
  await withVite(async ({ vaultMod }) => {
    const store = installMemoryLocalStorage();
    const testnetCheckpoint = 'cc'.repeat(32);
    const mainnetCheckpoint = 'dd'.repeat(32);
    const password = 'legacy-testnet-password-1234';
    const originalSeed = new Uint8Array(32).fill(7);

    const legacySealed = await encrypt(password, {
      format: 'vase-regtest-key-backup/1',
      checkpoint: testnetCheckpoint,
      seed: bytesToHex(originalSeed),
    });
    store.set(`vase-vault:1:${testnetCheckpoint}`, legacySealed);

    assert.equal(vaultMod.vaultStatus(mainnetCheckpoint), 'unlock');
    const unlockedOnMainnet = await vaultMod.openVault(mainnetCheckpoint, password, 'unlock');
    assert.equal(bytesToHex(unlockedOnMainnet), bytesToHex(originalSeed));
    assert.ok(store.has('vase-vault:wallet:1'));

    unlockedOnMainnet.fill(0);
  });
});

test('Lotus Account with existing testnet backup seamlessly reuses master seed on mainnet launch', async () => {
  await withVite(async ({ flowMod, envMod, netMod, server }) => {
    installMemoryLocalStorage();
    const testnetChainId = '35'.repeat(32);
    const mainnetChainId = '77'.repeat(32);
    const mainnetCheckpoint = 'ee'.repeat(32);
    const accountId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const sessionId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
    const credential = {
      kind: 'opaque-export',
      credentialId: '11111111-1111-4111-a111-111111111111',
      keyEpoch: 1,
      secret: new Uint8Array(64).fill(9),
    };
    const auth = {
      accountId,
      sessionId,
      credentialId: credential.credentialId,
      keyEpoch: credential.keyEpoch,
      credentialEpoch: 1,
    };

    const masterSeed = new Uint8Array(32).fill(42);
    const testnetChain = {
      ProfileID: 'lotus-testnet',
      ChainID: testnetChainId,
      Genesis: netMod.anyChain,
      Checkpoint: netMod.anyChain,
    };
    const mainnetChain = {
      ProfileID: 'lotus-mainnet',
      ChainID: mainnetChainId,
      Genesis: netMod.anyChain,
      Checkpoint: netMod.anyChain,
    };
    const testnetBinding = {
      AccountID: accountId,
      ...testnetChain,
    };
    const testnetScope = {
      ...testnetBinding,
      WalletID: await envMod.deriveAccountWalletId(testnetBinding, masterSeed),
    };
    const testnetEnvelope = await envMod.createWalletEnvelope(testnetScope, masterSeed, credential);
    let storedMainnet = null;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const path = String(url);
      const method = (init.method || 'GET').toUpperCase();
      if (path.endsWith('/api/v1/backup-profiles')) {
        return Response.json({ profiles: [testnetChain, mainnetChain] });
      }
      if (method === 'PUT' && path.includes('/api/v1/backups/')) {
        const body = JSON.parse(init.body);
        storedMainnet = {
          scope: body.scope,
          revision: 1,
          credentialEpoch: 1,
          deleted: false,
          envelope: body.envelope,
        };
        return Response.json(storedMainnet);
      }
      if (method === 'GET' && path.includes('/api/v1/backups/')) {
        return Response.json({
          scope: testnetScope,
          revision: 1,
          credentialEpoch: 1,
          deleted: false,
          envelope: testnetEnvelope,
        });
      }
      if (path.endsWith('/api/v1/backups')) {
        return Response.json({
          backups: [{ scope: testnetScope, revision: 1, credentialEpoch: 1, deleted: false }],
        });
      }
      throw new Error(`Unexpected fetch ${method} ${path}`);
    };

    try {
      const authority = {
        account: async () => auth,
        assertion: async () => ({
          ...auth,
          token: 'test-assertion-token',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      };

      const localMod = await server.ssrLoadModule('/src/account-wallet-local.js');
      const opened = await flowMod.openAccountWallet({
        action: 'create',
        auth,
        credential,
        authority,
        chain: mainnetChain,
        checkpoint: mainnetCheckpoint,
        ensureCurrent: () => {},
      });
      const saved = localMod.inspectAccountWallet(mainnetCheckpoint);
      assert.ok(saved, 'mainnet account wallet record should be saved locally');
      assert.equal(saved.scope.ProfileID, 'lotus-mainnet');
      assert.equal(saved.scope.ChainID, mainnetChainId);
      assert.notEqual(saved.scope.WalletID, testnetScope.WalletID);
      assert.equal(bytesToHex(opened.seed), bytesToHex(masterSeed));
      opened.seed.fill(0);
      opened.dek?.fill?.(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test('selectActiveNetwork updates choice in memory without reloading when multiple networks are offered', async () => {
  await withVite(async ({ server }) => {
    const store = installMemoryLocalStorage();
    const networksMod = await server.ssrLoadModule('/src/networks.js');
    const choices = [networksMod.knownNetworks.mainnet, networksMod.knownNetworks.testnet];
    assert.equal(networksMod.showNetworkChoice(choices), true);
    assert.equal(networksMod.showNetworkChoice([networksMod.knownNetworks.testnet]), false);

    networksMod.storeNetworkChoice(choices, 'mainnet');
    assert.equal(networksMod.selectNetwork(choices, networksMod.storedNetworkChoice()).id, 'mainnet');

    networksMod.storeNetworkChoice(choices, 'testnet');
    assert.equal(networksMod.selectNetwork(choices, networksMod.storedNetworkChoice()).id, 'testnet');
    assert.ok(store.size > 0);
  });
});
