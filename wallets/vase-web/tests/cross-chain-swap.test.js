import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startVite } from './vite-server.mjs';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  SWAP_LEDGER_STORAGE_KEY,
  assertSafeSwapTimelocks,
  deriveForeignSwapKey,
  listAllSwaps,
  listPendingSwaps,
  mergeSwapRecords,
  removePendingSwap,
} from '../src/cross-chain-swap.js';
import { saveParcel } from '../src/swap-parcel.js';
import { WALLET_STATE_DIRTY_EVENT } from '../src/state-sync-bus.js';
import { createSessionAllowanceStore, evaluateContractCallScope } from '../src/session-allowance.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

const seed = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const CHAINS = ['lotus', 'bitcoincash', 'bitcoin', 'ecash', 'dogecoin'];

test('foreign swap keys are deterministic and domain separated', () => {
  const pubs = new Set();
  for (const chain of CHAINS) {
    const k = deriveForeignSwapKey(seed, chain, 'swap-1');
    assert.match(k.publicKeyHex, /^0[23][0-9a-f]{64}$/);
    assert.equal(k.secretKey.byteLength, 32);
    assert.equal(k.publicKeyHex, deriveForeignSwapKey(seed, chain, 'swap-1').publicKeyHex);
    pubs.add(k.publicKeyHex);
    if (chain !== 'lotus') assert.ok(k.address, `${chain} address`);
  }
  assert.equal(pubs.size, CHAINS.length);
  assert.throws(() => deriveForeignSwapKey(seed, 'litecoin', 'x'));
  assert.throws(() => deriveForeignSwapKey(new Uint8Array(31), 'bitcoin', 'x'));
});

test('v2 swap parcels hold no secrets and foreign keys are recoverable from the seed', () => {
  const storage = memoryStorage();
  const hashLockHex = '11'.repeat(32);
  const preimageHex = '22'.repeat(32);
  const key = deriveForeignSwapKey(seed, 'bitcoincash', 'swap-r');
  saveParcel({
    v: 2,
    role: 'initiator',
    swapId: 'swap-r',
    hashLockHex,
    preimageHex,
    ownChain: 'lotus',
    theirChain: 'bitcoincash',
    lockTxid: 'aa'.repeat(32),
    lockInputs: [{ txid: 'bb'.repeat(32), vout: 0, valueAtoms: '1000000' }],
    refundTxs: [{ txid: 'cc'.repeat(32), rawTxHex: '0200', feeAtoms: '1000' }],
    claimTxs: [],
  }, { storage });
  assert.equal(listPendingSwaps({ storage }).length, 1);
  assert.ok(!storage.getItem(SWAP_LEDGER_STORAGE_KEY).includes(preimageHex), 'ledger holds no secrets');

  const wiped = memoryStorage();
  assert.equal(listPendingSwaps({ storage: wiped }).length, 0);
  assert.equal(deriveForeignSwapKey(seed, 'bitcoincash', 'swap-r').publicKeyHex, key.publicKeyHex);
});

test('pre-update swap records stay stored untouched and are ignored by pending list, merge, and remove', () => {
  const storage = memoryStorage();
  const preUpdate = { swapId: 'old-swap', foreignChain: 'bitcoin', state: 'responder_locked', lockTxid: 'ab'.repeat(32) };
  storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify({ 'old-swap': preUpdate }));
  assert.deepEqual(listPendingSwaps({ storage }), []);
  assert.equal(listAllSwaps({ storage }).length, 1);
  assert.equal(removePendingSwap('old-swap', { storage }), false);
  assert.deepEqual(JSON.parse(storage.getItem(SWAP_LEDGER_STORAGE_KEY))['old-swap'], preUpdate);
  const merged = mergeSwapRecords([{ ...preUpdate, state: 'claimed' }], { storage });
  assert.equal(merged, 0);
  assert.deepEqual(JSON.parse(storage.getItem(SWAP_LEDGER_STORAGE_KEY))['old-swap'], preUpdate);
});

test('timelock guard requires Unix timestamps and a 4h margin via SDK', () => {
  const base = 1_900_000_000;
  assert.equal(assertSafeSwapTimelocks(base + 14_400, base), true);
  assert.throws(() => assertSafeSwapTimelocks(base + 14_399, base), /UNSAFE_TIMELOCK|Unsafe swap timelock/i);
  assert.throws(() => assertSafeSwapTimelocks(499_999_999 + 14_400, 499_999_999), /Unix timestamp/i);
});

test('ledger mutations trigger the cloud-sync dirty bus', () => {
  const storage = memoryStorage();
  let dirty = 0;
  const prev = globalThis.window;
  globalThis.window = { dispatchEvent: (e) => { if (e.type === WALLET_STATE_DIRTY_EVENT) dirty += 1; return true; } };
  try {
    const hash = 'dd'.repeat(32);
    saveParcel({
      v: 2,
      role: 'initiator',
      swapId: 'd1',
      hashLockHex: hash,
      ownChain: 'lotus',
      theirChain: 'dogecoin',
      lockTxid: 'ee'.repeat(32),
      lockInputs: [],
      refundTxs: [],
      claimTxs: [],
    }, { storage });
    assert.equal(dirty, 1);
    mergeSwapRecords([{ v: 2, role: 'initiator', swapId: 'd1', hashLockHex: hash, ownChain: 'lotus', theirChain: 'dogecoin', secretShownAtMs: 1234 }], { storage });
    assert.equal(dirty, 2);
    assert.equal(removePendingSwap(hash, { storage }), true);
    assert.equal(dirty, 3);
    assert.equal(listPendingSwaps({ storage }).length, 0);
  } finally {
    globalThis.window = prev;
  }
});

const ROOT = 'aa'.repeat(32);
const OTHER = 'bb'.repeat(32);

test('contract scope rejects unauthorized roots, methods and oversized calls', () => {
  const scope = { allowedContractRoots: [ROOT], allowedMethods: ['swap'], maxPerCallAtoms: 100n };
  const call = { contractRoots: [ROOT], methodName: 'swap', spendAtoms: 50n };
  assert.equal(evaluateContractCallScope(scope, call).allowed, true);
  assert.equal(evaluateContractCallScope(scope, { ...call, contractRoots: [OTHER] }).reason, 'branch_root_not_allowed');
  assert.equal(evaluateContractCallScope(scope, { ...call, contractRoots: [ROOT, OTHER] }).allowed, false);
  assert.equal(evaluateContractCallScope(scope, { ...call, methodName: 'withdraw' }).reason, 'method_not_allowed');
  assert.equal(evaluateContractCallScope(scope, { ...call, spendAtoms: 101n }).reason, 'per_call_cap_exceeded');
  assert.equal(evaluateContractCallScope({ allowedMethods: ['swap'] }, call).reason, 'contract_scope_required');
});

test('session allowance store refuses contractCall auto-approval outside its scope', () => {
  const origin = 'https://dex.example';
  const store = createSessionAllowanceStore({ storage: null, now: () => 1_000 });
  store.grantAllowance(origin, {
    maxPerTxAtoms: 1_000_000n,
    maxTotalAtoms: 5_000_000n,
    allowedKinds: ['contractCall'],
    allowedContractRoots: [ROOT],
    allowedMethods: ['swap'],
    expiresAt: 100_000,
  }, 1_000);
  const base = {
    origin, kind: 'contractCall', netOutflowAtoms: 1000n, maxFeeAtoms: 100n,
    branchRoots: [ROOT], methodName: 'swap', walletChecksPassed: true, currentNow: 2_000,
  };
  assert.equal(store.checkAndConsumeAllowance({ ...base, branchRoots: [OTHER] }).reason, 'branch_root_not_allowed');
  assert.equal(store.checkAndConsumeAllowance({ ...base, methodName: 'drain' }).reason, 'method_not_allowed');
  assert.equal(store.checkAndConsumeAllowance({ ...base, netOutflowAtoms: 2_000_000n }).reason, 'per_tx_cap_exceeded');
  assert.equal(store.checkAndConsumeAllowance(base).allowed, true);
});

test('CheckoutApproval renders swap and prediction trade previews', async () => {
  const server = await startVite();
  try {
    const { default: CheckoutApproval } = await server.ssrLoadModule('/src/CheckoutApproval.vue');
    const render = (tradePreview) => renderToString(createSSRApp(CheckoutApproval, {
      kind: 'contractCall',
      origin: 'https://dex.example',
      amountAtoms: 0n,
      feeAtoms: 1000n,
      contractCall: {
        contractName: 'Market', methodName: 'trade', contractRoot: ROOT,
        xpiDeltaAtoms: -1000n, feeAtoms: 1000n, maxFeeAtoms: 2000n,
        walletChecks: { total: 0, passed: 0, checks: [] },
        tradePreview,
      },
    }));
    const swap = await render({
      kind: 'swap', route: 'cross-chain', verifiedToken: true,
      pay: { symbol: 'XPI', amountText: '100' },
      receive: { symbol: 'BCH', minAmountText: '0.0099' },
      lpFeeText: '0.3 XPI', networkFeeText: '0.01 XPI',
    });
    assert.match(swap, /Cross-Chain/);
    assert.match(swap, /You pay/);
    assert.match(swap, /min after slippage/);
    assert.match(swap, /0\.0099 BCH/);
    assert.match(swap, /Verified Token/);
    assert.match(swap, /StandardTransferRules/);
    assert.match(swap, /Liquidity provider fee/);

    const unverified = await render({
      kind: 'swap', route: 'amm',
      pay: { symbol: 'XPI', amountText: '1' }, receive: { symbol: 'T', minAmountText: '2' },
    });
    assert.doesNotMatch(unverified, /Verified Token/);
    assert.match(unverified, />AMM</);

    const pred = await render({
      kind: 'prediction', side: 'buy', outcome: 'YES', priceCents: 40,
      costText: '40 XPI', payoutText: '100 XPI', roiPercent: 150,
      resolutionDate: '2027-01-01', oracle: 'Lotus Oracle', refundDate: '2027-02-01',
    });
    assert.match(pred, /Buy YES @ 40¢/);
    assert.match(pred, /\(\+150%\)/);
    assert.match(pred, /Lotus Oracle/);
    assert.match(pred, /2027-02-01/);

    const plain = await render(undefined);
    assert.doesNotMatch(plain, /trade-preview/);
    assert.match(plain, /Approve contract transaction/);
    assert.match(plain, /<details[\s\S]*Market\.trade\(\)[\s\S]*<\/details>/);
  } finally {
    await server.close();
  }
});
