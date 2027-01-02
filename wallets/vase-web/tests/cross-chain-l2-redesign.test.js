// Comprehensive unit & integration tests for the L2 cross-chain swap redesign.
//
// Imports ONLY public entrypoints that existed before this redesign so that
// every proof test runs cleanly both WITH and WITHOUT the fix (failing on real
// behavioral assertions rather than missing modules when reverted to base).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { CoreProto } from '@givelotus/chronik-client';
import {
  BTC_REGTEST,
  encodeAddress,
  lockingScript,
  parseTransaction,
  serializeTransaction,
  transactionId,
} from '@givelotus/nakamoto';
import { startVite } from './vite-server.mjs';
import { openVasePage } from './open-swaps-page.mjs';
import {
  SWAP_LEDGER_STORAGE_KEY,
  deriveForeignSwapKey,
  listAllSwaps,
} from '../src/cross-chain-swap.js';
import {
  DEFAULT_FOREIGN_ENDPOINTS,
  buildAndSignHtlcRefundTx,
  createForeignChainClient,
  deriveHtlcContract,
} from '../src/cross-chain-utxo.js';
import {
  handleCrossChainRpcRequest,
  refundExpiredSwaps,
} from '../src/cross-chain-rpc.js';
import * as foreignEndpointsMod from '../src/foreign-endpoints.js';
import { openSwapNotice } from '../src/open-swaps.js';
import {
  applyVasePairingBundleData,
  buildVaseStateBundleBytes,
  collectLocalWalletState,
  parseVaseStateBundleBytes,
} from '../src/device-pairing.js';

function memoryStorage({ failWrite = false } = {}) {
  const map = new Map();
  let blocked = failWrite;
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (blocked) throw new Error('QuotaExceededError: storage full');
      map.set(k, String(v));
    },
    removeItem: (k) => { map.delete(k); },
    setBlocked: (v) => { blocked = Boolean(v); },
    rawMap: () => map,
  };
}

const seedAlice = Uint8Array.from({ length: 32 }, (_, i) => i + 11);
const seedBob = Uint8Array.from({ length: 32 }, (_, i) => i + 77);
const ORIGIN = 'https://padmaswap.example';

function makeDummyTxHex({ inputTxid = '11'.repeat(32), inputVout = 0, outputs = [], locktime = 0 } = {}) {
  const txObj = {
    version: 2,
    inputs: [{ prevout: { txid: hexToBytes(inputTxid).reverse(), vout: inputVout }, scriptSig: new Uint8Array([0x01, 0x01]), sequence: 0xfffffffd, witness: [] }],
    outputs: outputs.map((o) => ({ value: o.value, scriptPubKey: o.script ?? o.scriptPubKey })),
    locktime,
  };
  const ser = serializeTransaction(txObj, BTC_REGTEST);
  if (!ser.ok) throw new Error(`serializeTransaction failed: ${ser.reason}`);
  const idRes = transactionId(txObj, BTC_REGTEST);
  return { rawHex: bytesToHex(ser.value), txid: idRes.ok ? bytesToHex(Uint8Array.from([...idRes.value].reverse())) : '' };
}

function makeFakeForeignServer({ chain = 'bitcoin', network = 'regtest', tipHeight = 300, medianTimePast = 1_800_000_000 } = {}) {
  const state = {
    tipHeight,
    medianTimePast,
    utxosByAddress: new Map(), // addr -> [{ txid, vout, valueSats, confirmed, confirmations }]
    txs: new Map(), // txid -> { rawHex, confirmed, blockHeight, spends: Map<`${txid}:${vout}`, txid> }
    spentOutpoints: new Map(), // `${txid}:${vout}` -> spendTxid
    broadcasts: [],
    broadcastHandler: null,
    feeRateRequests: 0,
  };

  function addUtxo(address, utxo, rawHex = null) {
    const list = state.utxosByAddress.get(address) ?? [];
    list.push(utxo);
    state.utxosByAddress.set(address, list);
    if (rawHex) {
      state.txs.set(utxo.txid, { rawHex, confirmed: utxo.confirmed !== false, blockHeight: utxo.confirmed !== false ? state.tipHeight - (utxo.confirmations ?? 1) + 1 : null });
    }
  }

  function recordTx(rawHex, { confirmed = false, blockHeight = null } = {}) {
    const bytes = hexToBytes(rawHex);
    const parsedRes = parseTransaction(bytes, BTC_REGTEST);
    const parsed = parsedRes.ok ? parsedRes.value : { inputs: [] };
    const idRes = parsedRes.ok ? transactionId(parsed, BTC_REGTEST) : { ok: false };
    const txid = idRes.ok ? bytesToHex(Uint8Array.from([...idRes.value].reverse())) : '';
    state.txs.set(txid, { rawHex, confirmed, blockHeight });
    for (const inp of parsed.inputs) {
      const prevTxid = bytesToHex(Uint8Array.from([...inp.prevout.txid].reverse()));
      const key = `${prevTxid}:${inp.prevout.vout}`;
      state.spentOutpoints.set(key, txid);
      for (const [addr, list] of state.utxosByAddress.entries()) {
        state.utxosByAddress.set(addr, list.filter((u) => !(u.txid === prevTxid && u.vout === inp.prevout.vout)));
      }
    }
    return txid;
  }

  const client = {
    chain,
    network,
    adapter: 'esplora',
    baseUrl: 'http://fake.local',
    getTipInfo: async () => ({ height: state.tipHeight, medianTimePast: state.medianTimePast }),
    getFeeRate: async () => {
      state.feeRateRequests += 1;
      return 2n;
    },
    getFundingUtxos: async (address) => state.utxosByAddress.get(address) ?? [],
    withToken: async (u) => u,
    readTx: async (txid) => ({ raw: hexToBytes(state.txs.get(txid)?.isCoinbase ? `0100000001${'00'.repeat(35)}` : '01'.repeat(40)), tx: { outputs: [] } }),
    blocksUntilSpendable: async (txid, confs) => {
      const entry = state.txs.get(txid);
      if (entry?.isCoinbase && confs < 100) return 100 - confs;
      return 0;
    },
    getTxConfirmations: async (txid) => {
      const entry = state.txs.get(txid);
      if (!entry) return { known: false, confirmed: false, confirmations: 0 };
      const confs = entry.confirmed && entry.blockHeight ? Math.max(1, state.tipHeight - entry.blockHeight + 1) : 0;
      return { known: true, confirmed: Boolean(entry.confirmed), confirmations: confs };
    },
    findCoinSpend: async ({ txid, vout }) => {
      const spendTxid = state.spentOutpoints.get(`${txid}:${vout}`);
      if (!spendTxid) return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, lockVout: 0 };
      const entry = state.txs.get(spendTxid);
      const confs = entry?.confirmed && entry?.blockHeight ? Math.max(1, state.tipHeight - entry.blockHeight + 1) : 0;
      return { spent: true, confirmed: Boolean(entry?.confirmed), confirmations: confs, spendTxid, lockVout: 0 };
    },
    watchHtlcLock: async ({ address, expectedAmountSats, txid = null, vout = null, includeTipInfo = false, isGood = null }) => {
      const expected = expectedAmountSats !== undefined ? BigInt(expectedAmountSats) : null;
      const all = (state.utxosByAddress.get(address) ?? []).filter((u) => {
        if (expected !== null && BigInt(u.valueSats) !== expected) return false;
        if (txid && (u.txid !== txid || (vout !== null && u.vout !== vout))) return false;
        return true;
      });
      let picked = null;
      let pickedGood = false;
      if (isGood) {
        for (const u of all) {
          if (await isGood(u)) { picked = u; pickedGood = true; break; }
        }
      }
      if (!picked && all.length > 0) picked = all[0];
      return {
        funded: Boolean(picked),
        utxo: picked,
        utxos: all,
        isGood: pickedGood,
        ...(includeTipInfo ? { tipHeight: state.tipHeight, medianTimePast: state.medianTimePast } : {}),
      };
    },
    watchOutpointSpend: async ({ txid, vout = 0, expectedHashLockHex = null }) => {
      const spendTxid = state.spentOutpoints.get(`${txid}:${vout}`);
      if (!spendTxid) return { spent: false, confirmed: false, confirmations: 0, spendTxid: null, preimageHex: null, spendTxRead: false };
      const entry = state.txs.get(spendTxid);
      let preimageHex = null;
      if (entry?.rawHex && expectedHashLockHex) {
        const parsedRes = parseTransaction(hexToBytes(entry.rawHex), BTC_REGTEST);
        const parsed = parsedRes.ok ? parsedRes.value : { inputs: [] };
        const target = expectedHashLockHex.toLowerCase();
        for (const inp of parsed.inputs) {
          for (const item of inp.witness ?? []) {
            if (item.byteLength === 32 && bytesToHex(sha256(item)) === target) preimageHex = bytesToHex(item);
          }
          // Also scan scriptSig pushes for P2SH chains
          const ss = inp.scriptSig;
          for (let i = 0; i + 33 <= ss.byteLength; i += 1) {
            if (ss[i] === 0x20) {
              const cand = ss.subarray(i + 1, i + 33);
              if (bytesToHex(sha256(cand)) === target) preimageHex = bytesToHex(cand);
            }
          }
        }
      }
      const confs = entry?.confirmed && entry?.blockHeight ? Math.max(1, state.tipHeight - entry.blockHeight + 1) : 0;
      return { spent: true, confirmed: Boolean(entry?.confirmed), confirmations: confs, spendTxid, preimageHex, spendTxRead: Boolean(entry?.rawHex) };
    },
    watchHtlcSpend: async (args) => client.watchOutpointSpend(args),
    broadcastTx: async (rawTxHex, opts) => {
      state.broadcasts.push({ rawTxHex, opts });
      if (state.broadcastHandler) return state.broadcastHandler(rawTxHex, opts);
      const txid = recordTx(rawTxHex, { confirmed: false });
      return { txid };
    },
  };

  return { state, client, addUtxo, recordTx };
}

test('L2 policy: three unconfirmed numbers live in one named place and responder lock-second is refused in plain English', async () => {
  const storage = memoryStorage();
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  let approvalCalled = 0;

  // 1. Explicit responder role is refused immediately in plain English.
  const res1 = await handleCrossChainRpcRequest(
    {
      id: 'resp-1',
      method: 'lotus_htlcCreateLock',
      params: {
        role: 'responder',
        terms: {
          swapId: 'swap_resp_1',
          chain: 'bitcoin',
          hashLockHex: 'aa'.repeat(32),
          amountAtoms: '100000',
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: 1_800_100_000,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    {
      getSeed: async () => seedAlice,
      network: 'regtest',
      storage,
      approve: async () => { approvalCalled += 1; return { approved: true }; },
    },
  );
  assert.ok(res1.error, 'responder lock must be refused');
  assert.match(res1.error.message, /only starts swaps by locking first/i);
  assert.equal(approvalCalled, 0, 'approval must never be shown for responder lock');

  // 2. Passing another party's counterparty lock with an external hash is also refused.
  const res2 = await handleCrossChainRpcRequest(
    {
      id: 'resp-2',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: 'swap_resp_2',
          chain: 'bitcoin',
          hashLockHex: 'bb'.repeat(32),
          amountAtoms: '100000',
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: 1_800_100_000,
        },
        counterparty: {
          chain: 'lotus',
          hashLockHex: 'bb'.repeat(32),
          amountAtoms: '5000000',
          senderPubkeyHex: bobBtc.publicKeyHex,
          recipientPubkeyHex: aliceBtc.publicKeyHex,
          refundTimeUnix: 1_800_200_000,
          lockId: `${'cc'.repeat(32)}:0`,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    {
      getSeed: async () => seedAlice,
      network: 'regtest',
      storage,
      approve: async () => { approvalCalled += 1; return { approved: true }; },
    },
  );
  assert.ok(res2.error, 'locking second against counterparty lock must be refused');
  assert.match(res2.error.message, /only starts swaps by locking first/i);
  assert.equal(approvalCalled, 0);

  // 3. The three unconfirmed policy numbers live in one named place with owner-confirmation comments.
  const policySrc = readFileSync(new URL('../src/swap-policy.js', import.meta.url), 'utf8');
  assert.match(policySrc, /UNCONFIRMED_SWAP_POLICY/);
  assert.match(policySrc, /WAITING FOR OWNER CONFIRMATION/);
  assert.match(policySrc, /24 \* 3600/);
  assert.match(policySrc, /6 \* 3600/);
  assert.match(policySrc, /2187n/);
  assert.match(policySrc, /100n/);
});

test('L2 unused secret list: one hash = one lock, read-back before broadcast, lost storage refused', async () => {
  const storage = memoryStorage();
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  const bobXpi = deriveForeignSwapKey(seedBob, 'lotus', 'default-account', 'regtest');
  const fake = makeFakeForeignServer({ chain: 'bitcoin', network: 'regtest', tipHeight: 300, medianTimePast: 1_800_000_000 });
  const fundingTx = makeDummyTxHex({ outputs: [{ value: 500_000n, script: lockingScript({ kind: 'p2pkh', hash: hexToBytes(aliceBtc.pubkeyHashHex) }) }] });
  fake.addUtxo(aliceBtc.address, { txid: fundingTx.txid, vout: 0, valueSats: '500000', confirmed: true, confirmations: 10 }, fundingTx.rawHex);

  const opts = (st = storage) => ({
    getSeed: async () => seedAlice,
    network: 'regtest',
    storage: st,
    endpoints: { bitcoin: { regtest: 'http://fake.local' } },
    createClient: () => fake.client,
    approve: async () => ({ approved: true }),
  });

  // 1. Prepare secret -> stored sealed in unused list, NOT in swap ledger.
  const prep = await handleCrossChainRpcRequest(
    { id: 'p1', method: 'lotus_htlcPrepareSecret', params: { chain: 'bitcoin' } },
    { verifiedOrigin: ORIGIN },
    opts(),
  );
  assert.ok(prep.result?.hashLockHex, 'prepare returns hashLockHex');
  assert.equal(listAllSwaps({ storage }).length, 0, 'prepare must not write to swap ledger');
  assert.ok(storage.getItem('vase.crossChainUnusedSecrets.v1')?.includes(prep.result.hashLockHex));

  // 2. Lost browser storage before lock -> refused cleanly.
  const emptyStorage = memoryStorage();
  const lostRes = await handleCrossChainRpcRequest(
    {
      id: 'l-lost',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: prep.result.swapId,
          chain: 'bitcoin',
          hashLockHex: prep.result.hashLockHex,
          amountAtoms: '200000',
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: 1_800_200_000,
          responderChain: 'lotus',
          responderRefundTimeUnix: 1_800_100_000,
          counterpartyAmountAtoms: '10000000',
          counterpartySenderPubkeyHex: bobXpi.xOnlyPubkeyHex,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    opts(emptyStorage),
  );
  assert.ok(lostRes.error);
  assert.match(lostRes.error.message, /unused list/i);
  assert.equal(fake.state.broadcasts.length, 0);

  // 3. Full storage at lock time -> aborts BEFORE broadcasting LOCK!
  const fullStorage = memoryStorage();
  fullStorage.setItem('vase.crossChainUnusedSecrets.v1', storage.getItem('vase.crossChainUnusedSecrets.v1'));
  let writes = 0;
  const flakyStorage = {
    getItem: (k) => fullStorage.getItem(k),
    setItem: (k, v) => {
      writes += 1;
      // Allow removing from unused list (write 1) and active secret (write 2), fail saving parcel (write 3)!
      if (k === SWAP_LEDGER_STORAGE_KEY) throw new Error('QuotaExceededError');
      fullStorage.setItem(k, v);
    },
    removeItem: (k) => fullStorage.removeItem(k),
  };
  const fullRes = await handleCrossChainRpcRequest(
    {
      id: 'l-full',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: prep.result.swapId,
          chain: 'bitcoin',
          hashLockHex: prep.result.hashLockHex,
          amountAtoms: '200000',
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: 1_800_200_000,
          responderChain: 'lotus',
          responderRefundTimeUnix: 1_800_100_000,
          counterpartyAmountAtoms: '10000000',
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    opts(flakyStorage),
  );
  assert.ok(fullRes.error, 'full storage must abort lock');
  assert.ok(writes >= 1);
  assert.equal(fake.state.broadcasts.length, 0, 'LOCK must NEVER be broadcast when parcel save fails');

  // 4. Successful lock signs LOCK + fixed-fee REFUND ladder, saves parcel, broadcasts LOCK, and rejects duplicate lock on same hash!
  let seenApproval = null;
  const lockRes = await handleCrossChainRpcRequest(
    {
      id: 'l-ok',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: prep.result.swapId,
          chain: 'bitcoin',
          hashLockHex: prep.result.hashLockHex,
          amountAtoms: '200000',
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: 1_800_200_000,
          responderChain: 'bitcoincash',
          responderRefundTimeUnix: 1_800_100_000,
          counterpartyAmountAtoms: '1000000',
          counterpartySenderPubkeyHex: bobBtc.publicKeyHex,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    {
      ...opts(),
      approve: async (details) => { seenApproval = details; return { approved: true }; },
    },
  );
  assert.ok(lockRes.result?.txid, `lock must succeed: ${JSON.stringify(lockRes.error)}`);
  assert.equal(fake.state.broadcasts.length, 1);
  assert.equal(seenApproval.openVaseBeforeUnix, 1_800_100_000 - 6 * 3600);
  assert.ok(seenApproval.normallyGetsFormatted.includes('BCH'));
  assert.ok(seenApproval.leastGetsFormatted.includes('BCH'));

  const saved = listAllSwaps({ storage })[0];
  assert.equal(saved.v, 2);
  assert.equal(saved.hashLockHex, prep.result.hashLockHex);
  assert.ok(saved.refundTxs.length >= 2, 'pre-signed fixed-fee refund ladder must be saved with lock');
  assert.ok(saved.lockInputs.length >= 1, 'lockInputs saved so own lock is found by coin it spends');
  assert.ok(!JSON.stringify(saved).includes('preimage'), 'parcel must never contain secret');

  // Reusing the same hash is refused.
  const dupRes = await handleCrossChainRpcRequest(
    {
      id: 'l-dup',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: 'swap_dup',
          chain: 'bitcoin',
          hashLockHex: prep.result.hashLockHex,
          amountAtoms: '200000',
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: 1_800_200_000,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    opts(),
  );
  assert.ok(dupRes.error);
  assert.match(dupRes.error.message, /already been used/i);
});

test('L2 A3a+A3b: hidden lock among 120 dust outputs, live reveal gate (worse clock + depth), automatic claim without second approval, and attack 10-11', async () => {
  const storage = memoryStorage();
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  const aliceBch = deriveForeignSwapKey(seedAlice, 'bitcoincash', 'default-account', 'regtest');
  const bobBch = deriveForeignSwapKey(seedBob, 'bitcoincash', 'default-account', 'regtest');

  const T_NOW = 1_800_000_000;
  const T_B = T_NOW + 24 * 3600;
  const T_A = T_NOW + 48 * 3600;

  const btcServer = makeFakeForeignServer({ chain: 'bitcoin', network: 'regtest', tipHeight: 300, medianTimePast: T_NOW });
  const bchServer = makeFakeForeignServer({ chain: 'bitcoincash', network: 'regtest', tipHeight: 400, medianTimePast: T_NOW });

  const fundingTx = makeDummyTxHex({ outputs: [{ value: 500_000n, script: lockingScript({ kind: 'p2pkh', hash: hexToBytes(aliceBtc.pubkeyHashHex) }) }] });
  btcServer.addUtxo(aliceBtc.address, { txid: fundingTx.txid, vout: 0, valueSats: '500000', confirmed: true, confirmations: 10 }, fundingTx.rawHex);

  const clients = { bitcoin: btcServer.client, bitcoincash: bchServer.client };
  let approvals = 0;
  const rpcOpts = {
    getSeed: async () => seedAlice,
    network: 'regtest',
    storage,
    endpoints: { bitcoin: { regtest: 'http://btc.local' }, bitcoincash: { regtest: 'http://bch.local' } },
    createClient: ({ chain }) => clients[chain],
    approve: async () => { approvals += 1; return { approved: true }; },
    now: () => T_NOW * 1000,
  };

  // Alice prepares & locks BTC first (approving expected BCH terms upfront -> ONE approval total).
  const prep = await handleCrossChainRpcRequest({ id: 'p', method: 'lotus_htlcPrepareSecret', params: { chain: 'bitcoin' } }, { verifiedOrigin: ORIGIN }, rpcOpts);
  const H = prep.result.hashLockHex;
  const lock = await handleCrossChainRpcRequest(
    {
      id: 'l',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: prep.result.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          amountAtoms: '200000',
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: T_A,
          responderChain: 'bitcoincash',
          responderRefundTimeUnix: T_B,
          counterpartyAmountAtoms: '1000000',
          counterpartySenderPubkeyHex: bobBch.publicKeyHex,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    rpcOpts,
  );
  assert.ok(lock.result?.txid);
  assert.equal(approvals, 1, 'user approves ONCE at lock time');

  // Stranger floods BCH HTLC address with 120 dust outputs; Bob's real lock sits at output index 7!
  const bchHtlc = deriveHtlcContract({
    chain: 'bitcoincash',
    network: 'regtest',
    hashLockHex: H,
    recipientPubkeyHex: aliceBch.publicKeyHex,
    senderPubkeyHex: bobBch.publicKeyHex,
    refundTimeUnix: T_B,
  });
  for (let i = 0; i < 120; i += 1) {
    bchServer.addUtxo(bchHtlc.address, { txid: i.toString(16).padStart(64, '0'), vout: 0, valueSats: '546', confirmed: true, confirmations: 20 });
  }
  const realBchLockTxid = 'ab'.repeat(32);
  const realBchUtxo = { txid: realBchLockTxid, vout: 7, valueSats: '1000000', confirmed: true, confirmations: 2 };
  bchServer.addUtxo(bchHtlc.address, realBchUtxo);

  // Gate check 1: below required BCH depth (2 < 6) -> NO claim yet!
  const syncTooShallow = await refundExpiredSwaps({
    seed: seedAlice, storage, network: 'regtest', endpoints: rpcOpts.endpoints, createClient: rpcOpts.createClient, now: () => T_NOW * 1000,
  });
  assert.equal(syncTooShallow.claimed.length, 0, 'gate must refuse shallow lock');
  assert.equal(bchServer.state.broadcasts.length, 0);

  // Gate check 2: deep enough (6 confs), BUT computer clock is within 6h of TB -> worse clock blocks reveal!
  realBchUtxo.confirmations = 6;
  const syncFastPc = await refundExpiredSwaps({
    seed: seedAlice, storage, network: 'regtest', endpoints: rpcOpts.endpoints, createClient: rpcOpts.createClient, now: () => (T_B - 5 * 3600) * 1000,
  });
  assert.equal(syncFastPc.claimed.length, 0, 'worse clock (fast computer clock) must block reveal within 6h of TB');

  // Gate check 3: computer clock is early, BUT chain MTP is within 6h of TB -> worse clock blocks reveal!
  bchServer.state.medianTimePast = T_B - 4 * 3600;
  const syncLateChain = await refundExpiredSwaps({
    seed: seedAlice, storage, network: 'regtest', endpoints: rpcOpts.endpoints, createClient: rpcOpts.createClient, now: () => T_NOW * 1000,
  });
  assert.equal(syncLateChain.claimed.length, 0, 'worse clock (chain MTP) must block reveal within 6h of TB');

  // Gate check 4: both clocks leave >= 6h and depth is met -> AUTOMATIC CLAIM with ZERO second approval!
  bchServer.state.medianTimePast = T_NOW + 600;
  const syncAuto = await refundExpiredSwaps({
    seed: seedAlice, storage, network: 'regtest', endpoints: rpcOpts.endpoints, createClient: rpcOpts.createClient, now: () => (T_NOW + 600) * 1000,
  });
  assert.equal(syncAuto.claimed.length, 1, 'auto-claim must fire automatically');
  assert.equal(approvals, 1, 'auto-claim must NEVER ask a second approval');
  assert.equal(bchServer.state.broadcasts.length, 1);

  const parcelAfter = listAllSwaps({ storage })[0];
  assert.equal(parcelAfter.theirLockOutpoint.txid, realBchLockTxid);
  assert.equal(parcelAfter.theirLockOutpoint.vout, 7, 'found hidden lock at vout 7 among 120 dust outputs');
  assert.equal(parcelAfter.claimTxs.length, 2, 'BCH fixed claim ladder has 2 steps [10x, 100x]');
  assert.equal(bchServer.state.feeRateRequests, 0, 'claim uses fixed steps and NEVER queries a fee server');

  // Attack 10-11: Bob puts Alice's secret into HIS OWN refund of the BCH lock (a txid Vase did NOT sign).
  // lotus_htlcGetStatus MUST NOT report 'claimed' for a txid Vase did not sign!
  const bchClaimTx = parseTransaction(hexToBytes(parcelAfter.claimTxs[0].rawTxHex), BTC_REGTEST);
  const fakeBobRefund = buildAndSignHtlcRefundTx({
    chain: 'bitcoincash',
    network: 'regtest',
    utxo: { txid: realBchLockTxid, vout: 7, valueSats: 1_000_000n },
    htlcScript: bchHtlc.redeemScript,
    refundTimeUnix: T_B,
    senderSecretKey: bobBch.secretKey,
    destinationAddress: bobBch.address,
    feeSats: 5000n,
  });
  bchServer.recordTx(fakeBobRefund.rawTxHex, { confirmed: true, blockHeight: 405 });
  // Status checks their lock -> spent by Bob's txid (NOT in parcel.claimTxs) -> 'refunded', NEVER 'claimed'!
  const stRes = await handleCrossChainRpcRequest(
    { id: 'st', method: 'lotus_htlcGetStatus', params: { swapId: prep.result.swapId, chain: 'bitcoincash' } },
    { verifiedOrigin: ORIGIN },
    rpcOpts,
  );
  assert.equal(stRes.result.state, 'refunded', 'a spend whose txid Vase did not sign must NEVER report claimed');
  assert.notEqual(stRes.result.claimTxid, fakeBobRefund.txid);
  assert.ok(bchClaimTx.ok && bchClaimTx.value.inputs.length === 1);
});

test('L2 Bug 361: eCash Chronik client speaks binary application/x-protobuf via @givelotus/chronik-client codecs (never JSON)', async () => {
  const seenRequests = [];
  const fakeTxidBytes = hexToBytes('11'.repeat(32)).reverse();
  const htlc = deriveHtlcContract({
    chain: 'ecash',
    network: 'mainnet',
    hashLockHex: '22'.repeat(32),
    recipientPubkeyHex: deriveForeignSwapKey(seedAlice, 'ecash', 'default-account', 'mainnet').publicKeyHex,
    senderPubkeyHex: deriveForeignSwapKey(seedBob, 'ecash', 'default-account', 'mainnet').publicKeyHex,
    refundTimeUnix: 1_800_100_000,
  });

  const pbFetch = async (url, init = {}) => {
    const u = String(url);
    seenRequests.push({ url: u, method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    const pbResponse = (bytes) => new Response(bytes, { status: 200, headers: { 'content-type': 'application/x-protobuf' } });

    if (u.endsWith('/blockchain-info')) {
      return pbResponse(CoreProto.BlockchainInfo.encode({ tipHash: new Uint8Array(32), tipHeight: 982497 }).finish());
    }
    if (/\/block\/\d+$/.test(u)) {
      const h = Number(u.split('/').pop());
      return pbResponse(CoreProto.Block.encode({
        blockInfo: { hash: new Uint8Array(32), prevHash: new Uint8Array(32), height: h, nBits: 0, timestamp: 1_800_000_000n + BigInt(h), isFinal: true, blockSize: 0n, numTxs: 1n, numInputs: 1n, numOutputs: 1n, sumInputSats: 0n, sumCoinbaseOutputSats: 0n, sumNormalOutputSats: 0n, sumBurnedSats: 0n },
      }).finish());
    }
    if (u.includes('/script/p2sh/') && u.endsWith('/utxos')) {
      return pbResponse(CoreProto.ScriptUtxos.encode({
        script: new Uint8Array(23),
        utxos: [{
          outpoint: { txid: fakeTxidBytes, outIdx: 3 },
          blockHeight: 982490,
          isCoinbase: false,
          sats: 123456n,
          isFinal: true,
          plugins: {},
          isLegacy: false,
          txStatus: 0,
        }],
      }).finish());
    }
    if (u.endsWith('/broadcast-tx')) {
      assert.equal(init.headers?.['Content-Type'], 'application/x-protobuf', 'broadcast-tx MUST send application/x-protobuf, NOT JSON');
      const decodedReq = CoreProto.BroadcastTxRequest.decode(new Uint8Array(init.body));
      assert.equal(decodedReq.skipTokenChecks, true);
      assert.ok(decodedReq.rawTx.byteLength > 0);
      return pbResponse(CoreProto.BroadcastTxResponse.encode({ txid: fakeTxidBytes }).finish());
    }
    return new Response('not found', { status: 404 });
  };

  const client = createForeignChainClient({ chain: 'ecash', network: 'mainnet', endpoint: 'https://chronik.e.cash', fetchImpl: pbFetch });
  const tip = await client.getTipInfo();
  assert.equal(tip.height, 982497);
  assert.ok(tip.medianTimePast > 1_800_000_000);

  const lock = await client.watchHtlcLock({ address: htlc.address, expectedAmountSats: 123456n, includeTipInfo: true });
  assert.equal(lock.funded, true);
  assert.equal(lock.utxo.txid, '11'.repeat(32));
  assert.equal(lock.utxo.vout, 3);
  assert.equal(lock.utxo.confirmations, 8);

  const bcast = await client.broadcastTx('02000000000000000000', { mayBurnToken: true });
  assert.equal(bcast.txid, '11'.repeat(32));
  assert.ok(seenRequests.some((r) => r.url.endsWith('/broadcast-tx') && r.headers['Content-Type'] === 'application/x-protobuf'));
});

test('L2 Owner Decision 3: >= 2 independent public servers per chain, quorum wait on disagreement/silence, and retry on recovery', async () => {
  // 1. Every launch chain has >= 2 independent public HTTPS servers with distinct hosts.
  const endpointLists = foreignEndpointsMod.DEFAULT_FOREIGN_ENDPOINT_LISTS;
  assert.ok(endpointLists && typeof endpointLists === 'object', 'DEFAULT_FOREIGN_ENDPOINT_LISTS must be defined with >= 2 public servers per chain');
  for (const chain of ['bitcoin', 'bitcoincash', 'ecash', 'dogecoin']) {
    const list = endpointLists[chain]?.mainnet;
    assert.ok(Array.isArray(list) && list.length >= 2, `${chain} mainnet must have >= 2 independent public servers`);
    const hosts = new Set(list.map((u) => new URL(u).hostname));
    assert.equal(hosts.size, list.length, `${chain} servers must have distinct hosts`);
    assert.equal(typeof DEFAULT_FOREIGN_ENDPOINTS[chain].mainnet, 'string');
    assert.deepEqual(foreignEndpointsMod.foreignEndpoints(undefined, chain, 'mainnet'), list);
  }

  // 2. Quorum wait when two servers disagree or one is silent; retries cleanly once they agree!
  const storage = memoryStorage();
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  const aliceBch = deriveForeignSwapKey(seedAlice, 'bitcoincash', 'default-account', 'regtest');
  const bobBch = deriveForeignSwapKey(seedBob, 'bitcoincash', 'default-account', 'regtest');
  const T_NOW = 1_800_000_000;
  const T_B = T_NOW + 24 * 3600;
  const T_A = T_NOW + 48 * 3600;

  const btcA = makeFakeForeignServer({ chain: 'bitcoin', network: 'regtest', tipHeight: 300, medianTimePast: T_NOW });
  const btcB = makeFakeForeignServer({ chain: 'bitcoin', network: 'regtest', tipHeight: 300, medianTimePast: T_NOW });
  const bchA = makeFakeForeignServer({ chain: 'bitcoincash', network: 'regtest', tipHeight: 400, medianTimePast: T_NOW });
  const bchB = makeFakeForeignServer({ chain: 'bitcoincash', network: 'regtest', tipHeight: 400, medianTimePast: T_NOW });

  const fundingTx = makeDummyTxHex({ outputs: [{ value: 500_000n, script: lockingScript({ kind: 'p2pkh', hash: hexToBytes(aliceBtc.pubkeyHashHex) }) }] });
  btcA.addUtxo(aliceBtc.address, { txid: fundingTx.txid, vout: 0, valueSats: '500000', confirmed: true, confirmations: 10 }, fundingTx.rawHex);
  btcB.addUtxo(aliceBtc.address, { txid: fundingTx.txid, vout: 0, valueSats: '500000', confirmed: true, confirmations: 10 }, fundingTx.rawHex);

  const serverMap = {
    'http://btc-a.local': btcA.client,
    'http://btc-b.local': btcB.client,
    'http://bch-a.local': bchA.client,
    'http://bch-b.local': bchB.client,
  };
  const endpoints = {
    bitcoin: { regtest: ['http://btc-a.local', 'http://btc-b.local'] },
    bitcoincash: { regtest: ['http://bch-a.local', 'http://bch-b.local'] },
  };
  const createClient = ({ endpoint }) => serverMap[endpoint];
  const rpcOpts = { getSeed: async () => seedAlice, network: 'regtest', storage, endpoints, createClient, approve: async () => ({ approved: true }), now: () => T_NOW * 1000 };

  const prep = await handleCrossChainRpcRequest({ id: 'qp', method: 'lotus_htlcPrepareSecret', params: { chain: 'bitcoin' } }, { verifiedOrigin: ORIGIN }, rpcOpts);
  const H = prep.result.hashLockHex;
  const lock = await handleCrossChainRpcRequest(
    {
      id: 'ql',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: prep.result.swapId, chain: 'bitcoin', hashLockHex: H, amountAtoms: '200000',
          recipientPubkeyHex: bobBtc.publicKeyHex, refundTimeUnix: T_A,
          responderChain: 'bitcoincash', responderRefundTimeUnix: T_B, counterpartyAmountAtoms: '1000000',
          counterpartySenderPubkeyHex: bobBch.publicKeyHex,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    rpcOpts,
  );
  assert.ok(lock.result?.txid);

  // Only server A sees Bob's BCH lock (server B does NOT -> servers disagree!).
  const bchHtlc = deriveHtlcContract({ chain: 'bitcoincash', network: 'regtest', hashLockHex: H, recipientPubkeyHex: aliceBch.publicKeyHex, senderPubkeyHex: bobBch.publicKeyHex, refundTimeUnix: T_B });
  const bchUtxo = { txid: 'de'.repeat(32), vout: 0, valueSats: '1000000', confirmed: true, confirmations: 8 };
  bchA.addUtxo(bchHtlc.address, bchUtxo);

  const disagree = await refundExpiredSwaps({ seed: seedAlice, storage, network: 'regtest', endpoints, createClient, now: () => T_NOW * 1000 });
  assert.equal(disagree.claimed.length, 0, 'disagreeing servers must NEVER trigger secret reveal');
  assert.ok(disagree.errors.some((e) => e.isQuorumWait && /disagree|Waiting for independent/i.test(e.message)), `expected quorum wait notice, got ${JSON.stringify(disagree.errors)}`);

  // Now server B catches up and agrees -> retry succeeds automatically without refusing anyone for good!
  bchB.addUtxo(bchHtlc.address, bchUtxo);
  const agreed = await refundExpiredSwaps({ seed: seedAlice, storage, network: 'regtest', endpoints, createClient, now: () => T_NOW * 1000 });
  assert.equal(agreed.claimed.length, 1, 'once independent servers agree, auto-claim succeeds immediately');

  // Verify OpenSwaps.vue surfaces the quorum wait notice cleanly.
  const page = openVasePage({
    seed: seedAlice,
    listAllSwaps: () => listAllSwaps({ storage }),
    rpc: { refundExpiredSwaps: async () => ({ refunded: [], claimed: [], errors: disagree.errors }) },
  });
  await page.minutes(1);
  assert.match(page.problem(), /Waiting for independent bitcoincash servers/i);
});

test('L2 two devices, old page compatibility, and pre-update swaps left stored untouched', async () => {
  const storage1 = memoryStorage();
  const storage2 = memoryStorage();
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  const aliceBch = deriveForeignSwapKey(seedAlice, 'bitcoincash', 'default-account', 'regtest');
  const bobBch = deriveForeignSwapKey(seedBob, 'bitcoincash', 'default-account', 'regtest');
  const T_NOW = 1_800_000_000;
  const T_B = T_NOW + 24 * 3600;
  const T_A = T_NOW + 48 * 3600;

  const btc = makeFakeForeignServer({ chain: 'bitcoin', network: 'regtest', tipHeight: 300, medianTimePast: T_NOW });
  const bch = makeFakeForeignServer({ chain: 'bitcoincash', network: 'regtest', tipHeight: 400, medianTimePast: T_NOW });
  const clients = { bitcoin: btc.client, bitcoincash: bch.client };
  const endpoints = { bitcoin: { regtest: 'http://btc.local' }, bitcoincash: { regtest: 'http://bch.local' } };
  const createClient = ({ chain }) => clients[chain];

  const fundingTx = makeDummyTxHex({ outputs: [{ value: 500_000n, script: lockingScript({ kind: 'p2pkh', hash: hexToBytes(aliceBtc.pubkeyHashHex) }) }] });
  btc.addUtxo(aliceBtc.address, { txid: fundingTx.txid, vout: 0, valueSats: '500000', confirmed: true, confirmations: 10 }, fundingTx.rawHex);

  // 1. Old page flow: lotus_htlcCreateLock omits counterpartySenderPubkeyHex, then lotus_htlcClaim names counterparty later.
  let oldApprovals = 0;
  const oldOpts = { getSeed: async () => seedAlice, network: 'regtest', storage: storage1, endpoints, createClient, approve: async () => { oldApprovals += 1; return { approved: true }; }, now: () => T_NOW * 1000 };
  const prep = await handleCrossChainRpcRequest({ id: 'op', method: 'lotus_htlcPrepareSecret', params: { chain: 'bitcoin' } }, { verifiedOrigin: ORIGIN }, oldOpts);
  const H = prep.result.hashLockHex;
  const lock = await handleCrossChainRpcRequest(
    {
      id: 'ol',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: prep.result.swapId, chain: 'bitcoin', hashLockHex: H, amountAtoms: '200000',
          recipientPubkeyHex: bobBtc.publicKeyHex, refundTimeUnix: T_A,
          responderChain: 'bitcoincash', responderRefundTimeUnix: T_B, counterpartyAmountAtoms: '1000000',
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    oldOpts,
  );
  assert.ok(lock.result?.txid);
  assert.equal(oldApprovals, 1);

  // Sync Device 1 -> Device 2 via encrypted WalletStateBundle (NO secret travels in bundle!).
  const checkpoint = 'aa'.repeat(32);
  const localState = collectLocalWalletState(checkpoint, storage1);
  const bundle = buildVaseStateBundleBytes({ checkpoint, pendingSwaps: localState.pendingSwaps });
  const parsed = parseVaseStateBundleBytes(bundle, checkpoint);
  assert.equal(parsed.pendingSwaps.length, 1);
  assert.equal(parsed.pendingSwaps[0].v, 2);
  assert.ok(parsed.pendingSwaps[0].refundTxs.length >= 2, 'pre-signed refundTxs travel in account copy');
  assert.ok(!JSON.stringify(parsed.pendingSwaps).includes('preimage'), 'no secrets travel in account copy');
  await applyVasePairingBundleData(checkpoint, seedAlice, parsed, storage2);

  // Old page calls lotus_htlcClaim with mismatched amount -> REFUSED!
  const bchHtlc = deriveHtlcContract({ chain: 'bitcoincash', network: 'regtest', hashLockHex: H, recipientPubkeyHex: aliceBch.publicKeyHex, senderPubkeyHex: bobBch.publicKeyHex, refundTimeUnix: T_B });
  bch.addUtxo(bchHtlc.address, { txid: 'ef'.repeat(32), vout: 2, valueSats: '1000000', confirmed: true, confirmations: 8 });

  const badClaim = await handleCrossChainRpcRequest(
    {
      id: 'oc-bad',
      method: 'lotus_htlcClaim',
      params: {
        swapId: prep.result.swapId,
        chain: 'bitcoincash',
        hashLockHex: H,
        counterparty: {
          chain: 'bitcoincash', hashLockHex: H, amountAtoms: '500000', refundTimeUnix: T_B,
          senderPubkeyHex: bobBch.publicKeyHex, recipientPubkeyHex: aliceBch.publicKeyHex,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    oldOpts,
  );
  assert.ok(badClaim.error, 'old page mismatched amount must be refused');

  // Old page calls lotus_htlcClaim with exact matching counterparty -> asks approval once, runs gate before & after, claims!
  const okClaim = await handleCrossChainRpcRequest(
    {
      id: 'oc-ok',
      method: 'lotus_htlcClaim',
      params: {
        swapId: prep.result.swapId,
        chain: 'bitcoincash',
        hashLockHex: H,
        counterparty: {
          chain: 'bitcoincash', hashLockHex: H, amountAtoms: '1000000', refundTimeUnix: T_B,
          senderPubkeyHex: bobBch.publicKeyHex, recipientPubkeyHex: aliceBch.publicKeyHex,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    oldOpts,
  );
  assert.ok(okClaim.result?.txid, `old page claim must succeed: ${JSON.stringify(okClaim.error)}`);
  assert.equal(oldApprovals, 2, 'old page approves once at lock and once when counterparty pubkey is first named');

  // Device 2 (which NEVER had the local secret) auto-refunds after TA using the synced pre-signed refundTxs!
  btc.state.medianTimePast = T_A + 60;
  btc.state.tipHeight = 350;
  const dev2Refund = await refundExpiredSwaps({
    seed: seedAlice, storage: storage2, network: 'regtest', endpoints, createClient, now: () => (T_A + 60) * 1000,
  });
  assert.equal(dev2Refund.refunded.length, 1, 'Device 2 refunds using synced pre-signed refund ladder');

  // 2. Owner's decision (2027-01-02): pre-update swaps from older Vase (<= 2.8 and 2.8.11 responder)
  // are left stored untouched, NOT finished/claimed/refunded/synced, refused by RPC, and shown with one plain line!
  const legacyStorage = memoryStorage();
  const preUpdateRecords = {
    'legacy.swap:28': {
      swapId: 'legacy.swap:28',
      foreignChain: 'bitcoin',
      hashLockHex: '77'.repeat(32),
      htlcAddress: 'bcrt1qexamplelegacy28',
      redeemScriptHex: '630068',
      locktime: 250,
      state: 'initiator_locked',
    },
    legacy_responder_1: {
      swapId: 'legacy_responder_1',
      role: 'responder',
      foreignChain: 'bitcoincash',
      lockChain: 'bitcoincash',
      hashLockHex: '88'.repeat(32),
      senderPubkeyHex: aliceBch.publicKeyHex,
      recipientPubkeyHex: bobBch.publicKeyHex,
      htlcAddress: 'bchreg:pexamplelegacyresp',
      redeemScriptHex: '630068',
      lockTxid: '89'.repeat(32),
      lockVout: 0,
      amountAtoms: '250000',
      initiatorRefundUnix: T_A,
      responderRefundUnix: T_NOW - 600,
      state: 'responder_locked',
    },
  };
  const rawLegacyJson = JSON.stringify(preUpdateRecords);
  legacyStorage.setItem(SWAP_LEDGER_STORAGE_KEY, rawLegacyJson);

  const legSync = await refundExpiredSwaps({
    seed: seedAlice, storage: legacyStorage, network: 'regtest', endpoints, createClient, now: () => (T_A + 60) * 1000,
  });
  assert.equal(legSync.refunded.length, 0, 'pre-update swaps must NOT be auto-refunded');
  assert.equal(legSync.claimed.length, 0, 'pre-update swaps must NOT be auto-claimed');
  assert.equal(legacyStorage.getItem(SWAP_LEDGER_STORAGE_KEY), rawLegacyJson, 'pre-update records stay stored untouched');
  assert.deepEqual(collectLocalWalletState(checkpoint, legacyStorage).pendingSwaps, [], 'pre-update records are not synced to another device');

  const preUpdateLine = openSwapNotice(listAllSwaps({ storage: legacyStorage }), { now: () => T_NOW * 1000, storage: legacyStorage });
  assert.match(preUpdateLine, /started in an older version of Vase/i, 'shows the one plain line for pre-update records');
  assert.match(preUpdateLine, /does not finish|recover your coins by hand/i);
  assert.doesNotMatch(preUpdateLine, /finishing it automatically|finished/i);

  const legOpts = { ...oldOpts, storage: legacyStorage };
  const legClaim = await handleCrossChainRpcRequest(
    { id: 'leg-c', method: 'lotus_htlcClaim', params: { swapId: 'legacy_responder_1', chain: 'bitcoincash', hashLockHex: '88'.repeat(32) } },
    { verifiedOrigin: ORIGIN },
    legOpts,
  );
  assert.ok(legClaim.error && /older version of Vase/i.test(legClaim.error.message), `pre-update claim refused cleanly: ${JSON.stringify(legClaim)}`);
  const legRefund = await handleCrossChainRpcRequest(
    { id: 'leg-r', method: 'lotus_htlcRefund', params: { swapId: 'legacy.swap:28', chain: 'bitcoin', hashLockHex: '77'.repeat(32) } },
    { verifiedOrigin: ORIGIN },
    legOpts,
  );
  assert.ok(legRefund.error && /older version of Vase/i.test(legRefund.error.message), `pre-update refund refused cleanly: ${JSON.stringify(legRefund)}`);
  const legStatus = await handleCrossChainRpcRequest(
    { id: 'leg-s', method: 'lotus_htlcGetStatus', params: { swapId: 'legacy_responder_1', chain: 'bitcoincash', hashLockHex: '88'.repeat(32) } },
    { verifiedOrigin: ORIGIN },
    legOpts,
  );
  assert.ok(legStatus.error && /older version of Vase/i.test(legStatus.error.message), `pre-update status refused cleanly: ${JSON.stringify(legStatus)}`);
});

test('L2 approval & notice UI: shows normal gets, least gets, open-before deadline, and close-too-long plain English wording', async () => {
  const T_NOW = 1_800_000_000;
  const T_B = T_NOW + 24 * 3600;
  const T_A = T_NOW + 48 * 3600;
  const openBefore = T_B - 6 * 3600;

  const notice = openSwapNotice(
    [{ v: 2, role: 'initiator', hashLockHex: 'aa'.repeat(32), ownChain: 'lotus', theirChain: 'bitcoin', ownRefundUnix: T_A, theirRefundUnix: T_B, theirTerms: {}, claimTxs: [] }],
    { now: () => T_NOW * 1000 },
  );
  assert.match(notice, /Open Vase again before/i);
  assert.match(notice, /get your own coins back.*instead of the swap/i);

  const walletAccessSrc = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  assert.match(walletAccessSrc, /:open-vase-before-unix=/);
  assert.match(walletAccessSrc, /:normally-gets-formatted=/);
  assert.match(walletAccessSrc, /:least-gets-formatted=/);
  assert.match(walletAccessSrc, /:is-paid-by-waiting-swap=/);
  assert.doesNotMatch(walletAccessSrc, /:already-locked=/, 'removed already-locked prop must stay gone');
  assert.doesNotMatch(walletAccessSrc, /:clock-lag-seconds=/, 'removed clock-lag-seconds prop must stay gone');

  const server = await startVite();
  try {
    const { default: CrossChainApproval } = await server.ssrLoadModule('/src/CrossChainApproval.vue');
    const html = await renderToString(
      createSSRApp(CrossChainApproval, {
        origin: ORIGIN,
        kind: 'lock',
        role: 'initiator',
        chain: 'lotus',
        asset: 'XPI',
        amountAtoms: '10000000',
        amountFormatted: '10 XPI',
        refundTimeUnix: T_A,
        openVaseBeforeUnix: openBefore,
        normallyGetsFormatted: '0.00999568 BTC',
        leastGetsFormatted: '0.00685072 BTC',
        refundNormallyGetsFormatted: '9.99 XPI',
        refundLeastGetsFormatted: '9.9 XPI',
        isPaidByWaitingSwap: true,
        destinationAddress: encodeAddress({ kind: 'p2pkh', hash: new Uint8Array(20) }, BTC_REGTEST, 'base58check').value,
        ownPayoutAddress: 'xpi1qtest',
        counterparty: { chain: 'bitcoin', asset: 'BTC', amountFormatted: '0.01 BTC', claimCost: { never: false, belowMinRelay: false } },
      }),
    );
    assert.match(html, /You normally get/);
    assert.match(html, /If Vase has to raise the network fee of that one, this swap never starts/);
    assert.match(html, /0\.00999568 BTC/);
    assert.match(html, /Least you can get/);
    assert.match(html, /0\.00685072 BTC/);
    assert.match(html, /Open Vase again before/);
    assert.match(html, /leave Vase closed too long.*get your own 10 XPI back instead of the swap/s);
    assert.match(html, /2,187 sat\/vB on Bitcoin or 100x normal fee/);
  } finally {
    await server.close();
  }
});

test('L2 sender fee escalation, Dogecoin lock txid malleability, Device 2 unconditional public-secret claim, and Haskoin/Blockchair/BlockCypher adapters', async () => {
  const storage1 = memoryStorage();
  const storage2 = memoryStorage();
  const aliceDoge = deriveForeignSwapKey(seedAlice, 'dogecoin', 'default-account', 'regtest');
  const bobDoge = deriveForeignSwapKey(seedBob, 'dogecoin', 'default-account', 'regtest');
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  const T_NOW = 1_800_000_000;
  const T_B = T_NOW + 24 * 3600;
  const T_A = T_NOW + 48 * 3600;

  const doge = makeFakeForeignServer({ chain: 'dogecoin', network: 'regtest', tipHeight: 500, medianTimePast: T_NOW });
  const btc = makeFakeForeignServer({ chain: 'bitcoin', network: 'regtest', tipHeight: 300, medianTimePast: T_NOW });
  const clients = { dogecoin: doge.client, bitcoin: btc.client };
  const endpoints = { dogecoin: { regtest: 'http://doge.local' }, bitcoin: { regtest: 'http://btc.local' } };
  const createClient = ({ chain }) => clients[chain];

  // Fund Alice on Dogecoin with 50 DOGE (5_000_000_000 koinu).
  const fundingTx = makeDummyTxHex({ outputs: [{ value: 5_000_000_000n, script: lockingScript({ kind: 'p2pkh', hash: hexToBytes(aliceDoge.pubkeyHashHex) }) }] });
  doge.addUtxo(aliceDoge.address, { txid: fundingTx.txid, vout: 0, valueSats: '5000000000', confirmed: true, confirmations: 10 }, fundingTx.rawHex);

  const opts = { getSeed: async () => seedAlice, network: 'regtest', storage: storage1, endpoints, createClient, approve: async () => ({ approved: true }), now: () => T_NOW * 1000 };
  const prep = await handleCrossChainRpcRequest({ id: 'dp', method: 'lotus_htlcPrepareSecret', params: { chain: 'dogecoin' } }, { verifiedOrigin: ORIGIN }, opts);
  const H = prep.result.hashLockHex;
  const lock = await handleCrossChainRpcRequest(
    {
      id: 'dl',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId: prep.result.swapId, chain: 'dogecoin', hashLockHex: H, amountAtoms: '1000000000',
          recipientPubkeyHex: bobDoge.publicKeyHex, refundTimeUnix: T_A,
          responderChain: 'bitcoin', responderRefundTimeUnix: T_B, counterpartyAmountAtoms: '200000',
          counterpartySenderPubkeyHex: bobBtc.publicKeyHex,
        },
      },
    },
    { verifiedOrigin: ORIGIN },
    opts,
  );
  assert.ok(lock.result?.txid);

  // Simulate Dogecoin legacy txid malleability: funding coin is spent by a DIFFERENT txid than lock.result.txid!
  const malleatedTxid = 'fe'.repeat(32);
  doge.state.spentOutpoints.set(`${fundingTx.txid}:0`, malleatedTxid);
  doge.state.txs.set(malleatedTxid, { rawHex: doge.state.broadcasts[0].rawTxHex, confirmed: true, blockHeight: 501 });

  // Sync to Device 2 before secret is revealed (Device 2 has NO active secret!).
  const checkpoint = 'bb'.repeat(32);
  const bundle = buildVaseStateBundleBytes({ checkpoint, pendingSwaps: collectLocalWalletState(checkpoint, storage1).pendingSwaps });
  await applyVasePairingBundleData(checkpoint, seedAlice, parseVaseStateBundleBytes(bundle, checkpoint), storage2);

  // Advance DOGE past TA -> Device 1 finds own lock via lockInputs[0] -> detects malleatedTxid -> re-signs refund ladder -> broadcasts refund spending malleatedTxid!
  doge.state.medianTimePast = T_A + 60;
  doge.state.tipHeight = 510;
  doge.state.broadcasts.length = 0;
  const refundSync = await refundExpiredSwaps({ seed: seedAlice, storage: storage1, network: 'regtest', endpoints, createClient, now: () => (T_A + 60) * 1000 });
  assert.equal(refundSync.refunded.length, 1, 'malleated Dogecoin lock must still be found via lockInputs[0] and refunded');
  const updatedParcel = listAllSwaps({ storage: storage1 })[0];
  assert.equal(updatedParcel.actualLockTxid, malleatedTxid);
  const refundedTxParsed = parseTransaction(hexToBytes(doge.state.broadcasts[0].rawTxHex), BTC_REGTEST);
  assert.equal(bytesToHex(Uint8Array.from([...refundedTxParsed.value.inputs[0].prevout.txid].reverse())), malleatedTxid);

  // Now test Device 2 unconditional public-secret claim + BTC 2-block fee ladder step-up!
  // Suppose Bob claimed the malleated DOGE lock revealing S (put S inside a spend tx of malleatedTxid:0),
  // AND Bob's BTC lock has 0 confirmations AND we are PAST TB - 6h!
  // Because S is already public on chain, Device 2 MUST claim unconditionally (never hold back!)
  // AND climb the fixed BTC fee ladder after 2 unmined blocks!
  const activeSecretBox = storage1.getItem('vase.crossChainActiveSecrets.v1');
  assert.ok(activeSecretBox);
  // Extract S by signing a real BTC claim on Device 1 (at T_NOW) only to get the 32-byte S? Even simpler:
  // use a fresh swap where we observe S from Device 1's claim tx and replay it onto malleatedTxid:0!
  const btcHtlc = deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: aliceBtc.publicKeyHex, senderPubkeyHex: bobBtc.publicKeyHex, refundTimeUnix: T_B });
  const btcLockUtxo = { txid: 'bc'.repeat(32), vout: 0, valueSats: '200000', confirmed: true, confirmations: 6 };
  btc.addUtxo(btcHtlc.address, btcLockUtxo);
  const d1ClaimSync = await refundExpiredSwaps({ seed: seedAlice, storage: storage1, network: 'regtest', endpoints, createClient, now: () => T_NOW * 1000 });
  assert.equal(d1ClaimSync.claimed.length, 1);
  const d1ClaimHex = btc.state.broadcasts[0].rawTxHex;
  // Reset BTC server to unconfirmed 0-conf lock + past TB - 6h, and put d1ClaimHex (containing S!) as spend of DOGE malleatedTxid:0!
  btc.state.txs.clear();
  btc.state.spentOutpoints.clear();
  btc.state.broadcasts.length = 0;
  btc.state.utxosByAddress.set(btcHtlc.address, [{ txid: 'bc'.repeat(32), vout: 0, valueSats: '200000', confirmed: false, confirmations: 0 }]);
  btc.state.medianTimePast = T_B - 60; // ONLY 60 seconds before TB!
  doge.state.txs.set('cd'.repeat(32), { rawHex: d1ClaimHex, confirmed: false, blockHeight: null });
  doge.state.spentOutpoints.set(`${malleatedTxid}:0`, 'cd'.repeat(32));

  // Make BTC node accept step 0 into mempool, refuse step 0 as already known at tip+1, and accept step 1 at tip+2!
  const offeredTxids = new Set(); // the waiting step is sent again on every check, and only a new one counts
  btc.state.broadcastHandler = async (rawHex) => {
    const parsed = parseTransaction(hexToBytes(rawHex), BTC_REGTEST).value;
    const tid = bytesToHex(Uint8Array.from([...transactionId(parsed, BTC_REGTEST).value].reverse()));
    offeredTxids.add(tid);
    btc.state.txs.set(tid, { rawHex, confirmed: false, blockHeight: null });
    return { txid: tid };
  };

  // Device 2 (NO local secret!) observes S on DOGE, claims BTC unconditionally at 0 confs & T_B - 60!
  const d2Tick0 = await refundExpiredSwaps({ seed: seedAlice, storage: storage2, network: 'regtest', endpoints, createClient, now: () => (T_B - 60) * 1000 });
  assert.equal(d2Tick0.claimed.length, 1, 'Device 2 must claim unconditionally when secret is public on chain');
  assert.equal(offeredTxids.size, 1, 'offers lowest fee step (step 0) first');

  // After 1 block unmined: step 0 is already waiting -> does NOT step up yet!
  btc.state.tipHeight = 301;
  await refundExpiredSwaps({ seed: seedAlice, storage: storage2, network: 'regtest', endpoints, createClient, now: () => (T_B - 50) * 1000 });
  assert.equal(offeredTxids.size, 1, 'must wait 2 blocks before stepping up fee');

  // After 2 blocks unmined: steps up to step 1 (higher fixed BTC fee rate)!
  btc.state.tipHeight = 302;
  await refundExpiredSwaps({ seed: seedAlice, storage: storage2, network: 'regtest', endpoints, createClient, now: () => (T_B - 40) * 1000 });
  assert.equal(offeredTxids.size, 2, 'must step up to next fixed fee step after 2 unmined blocks');
  

  // Verify Haskoin (BCH), Blockchair (BCH/DOGE), and BlockCypher (DOGE) adapter parsing!
  const haskoinClient = createForeignChainClient({
    chain: 'bitcoincash',
    network: 'mainnet',
    endpoint: 'https://api.haskoin.com/bch',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes('/block/best')) return new Response(JSON.stringify({ height: 984305, time: 1_800_000_000 }), { status: 200 });
      if (u.includes('/block/heights?')) return new Response(JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ height: 984305 - i, time: 1_800_000_000 - i * 600 }))), { status: 200 });
      if (u.endsWith('/transactions')) return new Response(JSON.stringify({ txid: 'aa'.repeat(32) }), { status: 200 });
      return new Response('[]', { status: 200 });
    },
  });
  const hTip = await haskoinClient.getTipInfo();
  assert.equal(hTip.height, 984305);
  assert.equal(hTip.medianTimePast, 1_800_000_000 - 5 * 600);
  assert.equal((await haskoinClient.broadcastTx('02000000')).txid, 'aa'.repeat(32));

  const blockchairClient = createForeignChainClient({
    chain: 'dogecoin',
    network: 'mainnet',
    endpoint: 'https://api.blockchair.com/dogecoin',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith('/stats')) return new Response(JSON.stringify({ data: { best_block_height: 6523215, best_block_time: '2027-01-01 00:00:00' } }), { status: 200 });
      if (u.includes('/dashboards/block/')) return new Response(JSON.stringify({ data: { 6523215: { block: { median_time: '2027-01-01 00:00:00', time: '2027-01-01 00:00:00' } } } }), { status: 200 });
      if (u.endsWith('/push/transaction')) return new Response(JSON.stringify({ data: { transaction_hash: 'bb'.repeat(32) } }), { status: 200 });
      return new Response(JSON.stringify({ data: {} }), { status: 200 });
    },
  });
  const bcTip = await blockchairClient.getTipInfo();
  assert.equal(bcTip.height, 6523215);
  assert.ok(bcTip.medianTimePast > 1_790_000_000);
  assert.equal((await blockchairClient.broadcastTx('02000000')).txid, 'bb'.repeat(32));

  const blockcypherClient = createForeignChainClient({
    chain: 'dogecoin',
    network: 'mainnet',
    endpoint: 'https://api.blockcypher.com/v1/doge/main',
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith('/v1/doge/main')) return new Response(JSON.stringify({ height: 6523215, time: '2027-01-01T00:00:00Z' }), { status: 200 });
      if (u.includes('/blocks/')) return new Response(JSON.stringify({ height: 6523215, time: '2027-01-01T00:00:00Z' }), { status: 200 });
      if (u.endsWith('/txs/push')) return new Response(JSON.stringify({ tx: { hash: 'cc'.repeat(32) } }), { status: 200 });
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });
  const bcyTip = await blockcypherClient.getTipInfo();
  assert.equal(bcyTip.height, 6523215);
  assert.equal((await blockcypherClient.broadcastTx('02000000')).txid, 'cc'.repeat(32));
});

test('L2 A3a: what became of the coins of a lock costs one list and one question for each coin that is not in it', async () => {
  const { findLockSpend } = await import('../src/swap-sender.js'); // the other tests here also run on the code from before this file
  const coins = Array.from({ length: 150 }, (_, vout) => ({ txid: 'ab'.repeat(32), vout, valueAtoms: String(vout === 70 ? 9_000 : 1_000) }));
  const look = async ({ spent = null, list }) => {
    const asked = [];
    const readSpend = async ({ vout }) => { asked.push(vout); return { spent: vout === spent, lockVout: vout === spent ? null : 0 }; };
    return { ...await findLockSpend(coins, readSpend, list), asked };
  };
  const allBut = (vout) => async () => new Set(coins.filter((coin) => coin.vout !== vout).map((coin) => `${coin.txid}:${coin.vout}`));

  const unsent = await look({ list: allBut(null) });
  assert.deepEqual(unsent.asked, [70], 'only the largest coin, which a lock that never came is taken back with');
  assert.equal(unsent.free.length, 150);
  const lost = await look({ spent: 120, list: allBut(120) });
  assert.deepEqual([lost.asked, lost.spend.spent, lost.free], [[70, 120], true, [coins[120]]], 'another payment of the user took a coin: the lock can never come');
  const noList = await look({ list: async () => { throw new Error('too many coins'); } });
  assert.ok(noList.asked.length <= 11, `${noList.asked.length} questions in one look`);
  assert.equal(noList.free[0].vout, 70);
});
