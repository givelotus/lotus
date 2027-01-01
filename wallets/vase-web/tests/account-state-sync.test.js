import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';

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
  const server = await startVite();
  try {
    const syncMod = await server.ssrLoadModule('/src/account-state-sync.js');
    const envMod = await server.ssrLoadModule('/src/account-wallet-envelope.js');
    const localMod = await server.ssrLoadModule('/src/account-wallet-local.js');
    const contactsMod = await server.ssrLoadModule('/src/contacts.js');
    const notesMod = await server.ssrLoadModule('/src/notes.js');
    const giftsMod = await server.ssrLoadModule('/src/pending-gifts-store.js');
    const netMod = await server.ssrLoadModule('/src/account-backup-network.js');
    await fn({ syncMod, envMod, localMod, contactsMod, notesMod, giftsMod, netMod });
  } finally {
    await server.close();
  }
}

test('StateCiphertext sync pushes contacts, notes, and pending gift labels and restores them on a fresh device', async () => {
  await withVite(async ({ syncMod, envMod, localMod, contactsMod, notesMod, giftsMod, netMod }) => {
    const storeA = installMemoryLocalStorage();
    const checkpoint = 'aa'.repeat(32);
    const chainId = '35'.repeat(32);
    const accountId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const sessionId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
    const credential = {
      kind: 'opaque-export',
      credentialId: '11111111-1111-4111-a111-111111111111',
      keyEpoch: 1,
      secret: new Uint8Array(64).fill(7),
    };
    const auth = {
      accountId,
      sessionId,
      credentialId: credential.credentialId,
      keyEpoch: 1,
      credentialEpoch: 1,
    };
    const chain = {
      ProfileID: 'lotus-testnet',
      ChainID: chainId,
      Genesis: netMod.anyChain,
      Checkpoint: netMod.anyChain,
    };
    const seed = new Uint8Array(32).fill(42);
    const binding = { AccountID: accountId, ...chain };
    const scope = { ...binding, WalletID: await envMod.deriveAccountWalletId(binding, seed) };
    const initialEnvelope = await envMod.createWalletEnvelope(scope, seed, credential);

    let remoteRecord = {
      scope,
      revision: 1,
      credentialEpoch: 1,
      deleted: false,
      envelope: initialEnvelope,
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const path = String(url);
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'PUT' && path.includes('/api/v1/backups/')) {
        const body = JSON.parse(init.body);
        if (body.expectedRevision !== remoteRecord.revision) {
          return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
        }
        remoteRecord = {
          scope,
          revision: remoteRecord.revision + 1,
          credentialEpoch: 1,
          deleted: false,
          envelope: body.envelope,
        };
        return Response.json(remoteRecord);
      }
      if (method === 'GET' && path.includes('/api/v1/backups/')) {
        return Response.json(remoteRecord);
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

      // Device A: save initial synced account wallet, add contact, note, and pending gift.
      const unlockedA = await localMod.saveAccountWallet(scope, initialEnvelope, credential, {
        slot: checkpoint,
        expected: null,
        revision: 1,
        synced: true,
      });

      const graceAddr = 'txpi1q9x30z7rz52c97jwc2j79w76y7l3ny54nlvd4ew';
      const giftTxid = '12'.repeat(32);
      contactsMod.saveContact(checkpoint, graceAddr, 'Grace');
      notesMod.savePaymentNote(checkpoint, giftTxid, 'Dinner split');
      giftsMod.savePendingGift(checkpoint, {
        id: `${giftTxid}:0`,
        txid: giftTxid,
        vout: 0,
        network: 'testnet',
        giftAtoms: '500000000000',
        claimPubkeyHex: 'ab'.repeat(32),
        refundPubkeyHex: 'cd'.repeat(32),
        refundHeight: '5611',
        refundIndex: 0,
        note: 'Enjoy some Lotus!',
        recipientLabel: 'Grace',
        status: 'pending',
      });

      const pushed = await syncMod.syncAccountStateToCloud({
        auth,
        authority,
        chain,
        checkpoint,
        seed: unlockedA.seed,
        dek: unlockedA.dek,
      });
      assert.equal(pushed.synced, true);
      assert.equal(pushed.revision, 2);
      assert.ok(remoteRecord.envelope.StateCiphertext, 'remote envelope should carry encrypted StateCiphertext');
      unlockedA.seed.fill(0);
      unlockedA.dek.fill(0);

      // Device B: fresh storage, save revision 1 locally, pull revision 2 from cloud.
      storeA.clear();
      const unlockedB = await localMod.saveAccountWallet(scope, initialEnvelope, credential, {
        slot: checkpoint,
        expected: null,
        revision: 1,
        synced: true,
      });
      assert.equal(giftsMod.listPendingGifts(checkpoint).length, 0);

      const pulled = await syncMod.pullAccountStateFromCloud({
        auth,
        authority,
        chain,
        checkpoint,
        seed: unlockedB.seed,
        credential,
      });
      assert.equal(pulled.pulled, true);
      assert.equal(pulled.revision, 2);

      // Verify Grace contact, payment note, and pending gift metadata are all restored!
      assert.equal(contactsMod.getContactLabel(checkpoint, graceAddr), 'Grace');
      assert.equal(notesMod.getPaymentNote(checkpoint, giftTxid), 'Dinner split');
      const restoredGifts = giftsMod.listPendingGifts(checkpoint);
      assert.equal(restoredGifts.length, 1);
      assert.equal(restoredGifts[0].recipientLabel, 'Grace');
      assert.equal(restoredGifts[0].note, 'Enjoy some Lotus!');
      assert.equal(restoredGifts[0].refundHeight, '5611');

      // Conflict check: if server advances to revision 3 behind our back, push skips safely without clobbering.
      remoteRecord = { ...remoteRecord, revision: 3 };
      const conflictRes = await syncMod.syncAccountStateToCloud({
        auth,
        authority,
        chain,
        checkpoint,
        seed: unlockedB.seed,
        dek: unlockedB.dek,
      });
      assert.deepEqual(conflictRes, { skipped: true, reason: 'conflict' });
      unlockedB.seed.fill(0);
      unlockedB.dek.fill(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test('ensureInitialAccountBackup auto-uploads rev 0, respects deleted flag, and never overwrites a mismatched local seed', async () => {
  await withVite(async ({ syncMod, envMod, localMod, contactsMod, netMod }) => {
    installMemoryLocalStorage();
    const checkpoint = 'cc'.repeat(32);
    const chainId = '35'.repeat(32);
    const accountId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const sessionId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
    const credential = {
      kind: 'opaque-export',
      credentialId: '11111111-1111-4111-a111-111111111111',
      keyEpoch: 1,
      secret: new Uint8Array(64).fill(9),
    };
    const auth = { accountId, sessionId, credentialId: credential.credentialId, keyEpoch: 1, credentialEpoch: 1 };
    const chain = { ProfileID: 'lotus-testnet', ChainID: chainId, Genesis: netMod.anyChain, Checkpoint: netMod.anyChain };
    const seed = new Uint8Array(32).fill(55);
    const binding = { AccountID: accountId, ...chain };
    const scope = { ...binding, WalletID: await envMod.deriveAccountWalletId(binding, seed) };
    const initialEnvelope = await envMod.createWalletEnvelope(scope, seed, credential);

    let remoteRecord = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const path = String(url);
      const method = (init.method || 'GET').toUpperCase();
      if (method === 'GET' && path.endsWith('/api/v1/backup-profiles')) {
        return Response.json({ profiles: [chain] });
      }
      if (method === 'PUT' && path.includes('/api/v1/backups/')) {
        const body = JSON.parse(init.body);
        const currentRev = remoteRecord?.revision ?? 0;
        if (body.expectedRevision !== currentRev) {
          return new Response(JSON.stringify({ error: 'conflict' }), { status: 409 });
        }
        remoteRecord = { scope, revision: currentRev + 1, credentialEpoch: 1, deleted: false, envelope: body.envelope };
        return Response.json(remoteRecord);
      }
      if (method === 'GET' && path.includes('/api/v1/backups/')) {
        if (!remoteRecord) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
        return Response.json(remoteRecord);
      }
      throw new Error(`Unexpected fetch ${method} ${path}`);
    };

    try {
      const authority = {
        account: async () => auth,
        assertion: async () => ({ ...auth, token: 'test-assertion-token', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
      };

      // 1. Unsynced local wallet (revision 0) auto-uploads to rev 1 and embeds local contacts.
      const unlocked = await localMod.saveAccountWallet(scope, initialEnvelope, credential, {
        slot: checkpoint,
        expected: null,
        revision: 0,
        synced: false,
      });
      const bobAddr = 'txpi1q9x30z7rz52c97jwc2j79w76y7l3ny54nlvd4ew';
      contactsMod.saveContact(checkpoint, bobAddr, 'Bob');

      const uploaded = await syncMod.ensureInitialAccountBackup({
        auth,
        authority,
        chain,
        checkpoint,
        seed: unlocked.seed,
        dek: unlocked.dek,
        credential,
      });
      assert.equal(uploaded.synced, true);
      assert.equal(uploaded.revision, 1);
      assert.equal(localMod.inspectAccountWallet(checkpoint).revision, 1);

      // 2. Explicitly deleted local record must NOT be silently re-uploaded.
      const current = localMod.inspectAccountWallet(checkpoint);
      const deletedUnlock = await localMod.saveAccountWallet(scope, current.envelope, credential, {
        slot: checkpoint,
        expected: current,
        revision: 2,
        synced: true,
        deleted: true,
      });
      const skipped = await syncMod.ensureInitialAccountBackup({
        auth,
        authority,
        chain,
        checkpoint,
        seed: deletedUnlock.seed,
        dek: deletedUnlock.dek,
        credential,
      });
      assert.deepEqual(skipped, { skipped: true, reason: 'deleted' });

      // 3. pullAccountStateFromCloud must refuse a remote envelope whose decrypted seed differs from the local seed.
      installMemoryLocalStorage();
      const restoredLocal = await localMod.saveAccountWallet(scope, initialEnvelope, credential, {
        slot: checkpoint,
        expected: null,
        revision: 1,
        synced: true,
        deleted: false,
      });
      const otherSeed = new Uint8Array(32).fill(99);
      remoteRecord = { scope, revision: 2, credentialEpoch: 1, deleted: false, envelope: initialEnvelope };

      const mismatch = await syncMod.pullAccountStateFromCloud({
        auth,
        authority,
        chain,
        checkpoint,
        seed: otherSeed,
        credential,
      });
      assert.deepEqual(mismatch, { skipped: true, reason: 'seed-mismatch' });
      assert.equal(localMod.inspectAccountWallet(checkpoint).revision, 1, 'local wallet must never be overwritten on seed mismatch');

      unlocked.seed.fill(0);
      unlocked.dek.fill(0);
      deletedUnlock.seed.fill(0);
      deletedUnlock.dek.fill(0);
      restoredLocal.seed.fill(0);
      restoredLocal.dek.fill(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test('autoLinkAccountWalletAddress links empty address, respects existing manual address unless forced, and rejects network mismatch', async () => {
  await withVite(async ({ syncMod }) => {
    const calls = [];
    let currentAddress = null;
    const scope = 'test-scope-token';
    const fakeFetch = async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      calls.push({ method, url, body: init.body ? JSON.parse(init.body) : null });
      if (method === 'GET') {
        return Response.json({ email: 'alice@example.test', address: currentAddress, scope });
      }
      if (method === 'PUT') {
        const body = JSON.parse(init.body);
        assert.equal(body.scope, scope);
        currentAddress = body.address;
        return Response.json({ email: 'alice@example.test', address: currentAddress, scope: 'next-scope' });
      }
      return new Response('{}', { status: 405 });
    };

    const mainAddr1 = 'xpi1q9x30z7rz52c97jwc2j79w76y7l3ny54nlvd4ew';
    const mainAddr2 = 'xpi1q00000000000000000000000000000000000000';

    // Network/prefix mismatch skips without network call.
    const bad = await syncMod.autoLinkAccountWalletAddress({ network: 'mainnet', address: 'txpi1q9x3', fetchImpl: fakeFetch });
    assert.deepEqual(bad, { skipped: true, reason: 'network-mismatch' });
    assert.equal(calls.length, 0);

    // Empty Citizens address gets auto-linked.
    const linked = await syncMod.autoLinkAccountWalletAddress({ network: 'mainnet', address: mainAddr1, fetchImpl: fakeFetch });
    assert.deepEqual(linked, { linked: true, address: mainAddr1 });
    assert.equal(currentAddress, mainAddr1);

    // Existing Citizens address is NOT overwritten when force is false.
    const preserved = await syncMod.autoLinkAccountWalletAddress({ network: 'mainnet', address: mainAddr2, force: false, fetchImpl: fakeFetch });
    assert.deepEqual(preserved, { skipped: true, reason: 'already-set', address: mainAddr1 });
    assert.equal(currentAddress, mainAddr1);

    // Explicit Default receive wallet choice (force: true) updates Citizens address.
    const updated = await syncMod.autoLinkAccountWalletAddress({ network: 'mainnet', address: mainAddr2, force: true, fetchImpl: fakeFetch });
    assert.deepEqual(updated, { linked: true, address: mainAddr2 });
    assert.equal(currentAddress, mainAddr2);
  });
});
