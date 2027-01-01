import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { startVite } from './vite-server.mjs';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { compileStandardContract } from '@givelotus/compiler/std';
import {
  BCH_MAINNET,
  BTC_MAINNET,
  BTC_REGTEST,
  DOGE_MAINNET,
  XEC_MAINNET,
  decodeAddress,
  lockingScript,
  parseTransaction,
  serializeTransaction,
  transactionId,
} from '@givelotus/nakamoto';
import { openVasePage } from './open-swaps-page.mjs';
import {
  BROWSER_CONNECT_PROTOCOL,
  CROSS_CHAIN_RPC_METHODS as SDK_CROSS_CHAIN_RPC_METHODS,
  buildBitcoinFamilyHtlcScript,
  computeSwapDeadlines,
  isSwapStepOpen,
  getMultiChainAccounts,
  htlcClaim,
  htlcCreateLock,
  htlcGetStatus,
  htlcPrepareSecret,
  htlcRefund,
} from '@givelotus/browser-connect';
import {
  SWAP_LEDGER_STORAGE_KEY,
  deriveForeignSwapKey,
  deriveSwapSecret,
  getSwapRecord,
  mergeSwapRecords,
  listAllSwaps,
  listPendingSwaps,
  savePendingSwap,
  updateSwapState,
} from '../src/cross-chain-swap.js';
import {
  DEFAULT_FOREIGN_ENDPOINTS,
  buildAndSignHtlcClaimTx,
  buildAndSignHtlcLockTx,
  buildAndSignHtlcRefundTx,
  compileLotusHtlcContract,
  computeForeignHtlcFee,
  createForeignChainClient,
  deriveHtlcContract,
  extractPreimageFromTx,
  inspectLotusHtlcLock,
  resolveForeignChain,
  watchLotusHtlcSpend,
} from '../src/cross-chain-utxo.js';
import {
  CROSS_CHAIN_RPC_METHODS,
  CROSS_CHAIN_UNSUPPORTED_CODE,
  CROSS_CHAIN_UNSUPPORTED_ERROR,
  handleCrossChainRpcRequest,
  isCrossChainRpcMethod,
  refundExpiredResponderSwaps,
} from '../src/cross-chain-rpc.js';
import {
  SUPPORTED_METHODS as EXTENSION_SUPPORTED_METHODS,
  canAttemptSilentFulfill,
  createBackgroundController,
  validateBrowserConnectRequest,
} from '../extension/background.js';
import {
  applyVasePairingBundleData,
  buildVaseStateBundleBytes,
  collectLocalWalletState,
  parseVaseStateBundleBytes,
} from '../src/device-pairing.js';
import {
  startExtensionApprovalSession,
  startOpenerAuthSession,
} from '../src/connect-session.js';

const HTLC_VECTORS = JSON.parse(
  readFileSync(
    new URL('../../../sdk/typescript/browser-connect/vectors/htlc.json', import.meta.url),
    'utf8',
  ),
);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

/** Wrap `handleCrossChainRpcRequest` as an SDK-compatible `BrowserConnectSession`. */
function makeSdkSession(rpcOpts, origin = 'https://padmaswap.com') {
  return {
    async request(req) {
      const response = await handleCrossChainRpcRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: req.id ?? 'sdk_req',
          method: req.method,
          ...(req.caip2 ? { caip2: req.caip2 } : {}),
          params: req.params,
        },
        { verifiedOrigin: origin },
        rpcOpts,
      );
      if ('error' in response) {
        const err = new Error(response.error.message || 'Wallet RPC error');
        err.code = response.error.code;
        err.walletError = response.error;
        throw err;
      }
      return response.result;
    },
  };
}

const seedAlice = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const seedBob = Uint8Array.from({ length: 32 }, (_, i) => i + 101);
const T_B = 1_900_000_000;
const T_A = 1_900_086_400; // 24h after T_B (well above 4h minimum margin)
const MTP_SAFE = T_B - 20_000; // well before responderLock (T_B - 8400) and initiatorClaim (T_B - 4200)
const DUMMY_TXID = '11'.repeat(32);
/** The txid that a Bitcoin server answers for a raw transaction. */
const txidOf = (rawHex) =>
  bytesToHex(Uint8Array.from(transactionId(parseTransaction(hexToBytes(rawHex), BTC_REGTEST).value, BTC_REGTEST).value).reverse());

test('Vase HTLC script bytes equal SDK vectors and no local HTLC script builder exists in src', () => {
  for (const vec of HTLC_VECTORS.bitcoinFamilyScripts) {
    const sdkBytes = buildBitcoinFamilyHtlcScript(vec);
    const btc = deriveHtlcContract({
      chain: 'bitcoin',
      network: 'mainnet',
      hashLockHex: vec.hashLockHex,
      recipientPubkeyHex: vec.recipientPubkeyHex,
      senderPubkeyHex: vec.senderPubkeyHex,
      refundTimeUnix: vec.refundTimeUnix,
    });
    assert.equal(btc.redeemScriptHex, vec.scriptHex, `${vec.name}: matches vector scriptHex`);
    assert.equal(btc.redeemScriptHex, bytesToHex(sdkBytes), `${vec.name}: matches SDK builder`);
    assert.equal(btc.redeemScriptHex.slice(0, 10), '6382012088', 'starts with OP_IF OP_SIZE 32 OP_EQUALVERIFY');
    assert.equal(btc.kind, 'p2wsh');
    assert.match(btc.address, /^bc1q[0-9a-z]{58}$/);
    assert.equal(btc.lockingScriptHex, `0020${btc.scriptHashHex}`);

    const bch = deriveHtlcContract({
      chain: 'bitcoincash',
      network: 'mainnet',
      hashLockHex: vec.hashLockHex,
      recipientPubkeyHex: vec.recipientPubkeyHex,
      senderPubkeyHex: vec.senderPubkeyHex,
      refundTimeUnix: vec.refundTimeUnix,
    });
    assert.equal(bch.redeemScriptHex, vec.scriptHex);
    assert.equal(bch.kind, 'p2sh');
    assert.match(bch.address, /^bitcoincash:p[0-9a-z]+$/);

    const xec = deriveHtlcContract({
      chain: 'ecash',
      network: 'mainnet',
      hashLockHex: vec.hashLockHex,
      recipientPubkeyHex: vec.recipientPubkeyHex,
      senderPubkeyHex: vec.senderPubkeyHex,
      refundTimeUnix: vec.refundTimeUnix,
    });
    assert.equal(xec.redeemScriptHex, vec.scriptHex);
    assert.match(xec.address, /^ecash:p[0-9a-z]+$/);

    const doge = deriveHtlcContract({
      chain: 'dogecoin',
      network: 'mainnet',
      hashLockHex: vec.hashLockHex,
      recipientPubkeyHex: vec.recipientPubkeyHex,
      senderPubkeyHex: vec.senderPubkeyHex,
      refundTimeUnix: vec.refundTimeUnix,
    });
    assert.equal(doge.redeemScriptHex, vec.scriptHex);
    assert.match(doge.address, /^[9A][1-9A-HJ-NP-Za-km-z]{33}$/);
  }

  // Assert no local HTLC script builder or duplicate Lotus HTLC source remains in cross-chain-utxo.js
  const utxoSrc = readFileSync(new URL('../src/cross-chain-utxo.js', import.meta.url), 'utf8');
  assert.doesNotMatch(utxoSrc, /\bbuildHtlcRedeemScript\b/);
  assert.doesNotMatch(utxoSrc, /\bOP_CHECKLOCKTIMEVERIFY\b/);
  assert.doesNotMatch(utxoSrc, /\bOP_SHA256\b/);
  assert.doesNotMatch(utxoSrc, /\bLOTUS_HTLC_CONTRACT_SOURCE\b/);
  assert.doesNotMatch(utxoSrc, /\bcontract\s+HTLC\b/);

  // Assert compileLotusHtlcContract matches canonical tools/lotus-compiler/std/custody/htlc.lotus root
  const aliceXpi = deriveForeignSwapKey(seedAlice, 'lotus', 'canonical_htlc_check', 'regtest');
  const bobXpi = deriveForeignSwapKey(seedBob, 'lotus', 'canonical_htlc_check', 'regtest');
  const hashLockHex = '42'.repeat(32);
  const compiled = compileLotusHtlcContract({
    recipientPubkeyHex: bobXpi.publicKeyHex,
    senderPubkeyHex: aliceXpi.publicKeyHex,
    hashLockHex,
    refundTimeUnix: T_B,
  });
  const stdCompiled = compileStandardContract('std/custody/htlc', {
    recipient: bobXpi.xOnlyPubkeyHex,
    refund_key: aliceXpi.xOnlyPubkeyHex,
    secret_hash: hashLockHex,
    refund_time: BigInt(T_B),
  });
  assert.equal(stdCompiled.warnings.length, 0);
  assert.equal(compiled.root, stdCompiled.artifact.policy.root);
});

test('CROSS_CHAIN_RPC_METHODS match @givelotus/browser-connect exact method names', () => {
  assert.deepEqual([...CROSS_CHAIN_RPC_METHODS].sort(), Object.values(SDK_CROSS_CHAIN_RPC_METHODS).sort());
  for (const name of Object.values(SDK_CROSS_CHAIN_RPC_METHODS)) {
    assert.equal(isCrossChainRpcMethod(name), true);
  }
  // Old non-SDK method names are rejected
  for (const stale of ['lotus_adaptorPrepare', 'lotus_adaptorCreateLock', 'lotus_adaptorSign', 'lotus_adaptorRefund']) {
    assert.equal(isCrossChainRpcMethod(stale), false);
  }
});

test('headless HTLC lock, claim, refund signing and preimage extraction across BTC, BCH, XEC, DOGE', async () => {
  const cases = [
    { chain: 'bitcoin', descriptor: BTC_MAINNET, amountSats: 100_000n, feeSats: 1_500n },
    { chain: 'bitcoincash', descriptor: BCH_MAINNET, amountSats: 100_000n, feeSats: 1_000n },
    { chain: 'ecash', descriptor: XEC_MAINNET, amountSats: 100_000n, feeSats: 1_000n },
    { chain: 'dogecoin', descriptor: DOGE_MAINNET, amountSats: 500_000_000n, feeSats: 10_000_000n },
  ];

  for (const c of cases) {
    const swapId = `swap_sign_${c.chain}`;
    const secret = deriveSwapSecret(seedAlice, swapId);
    const alice = deriveForeignSwapKey(seedAlice, c.chain, swapId);
    const bob = deriveForeignSwapKey(seedBob, c.chain, swapId);

    const htlc = deriveHtlcContract({
      chain: c.chain,
      hashLockHex: secret.hashLockHex,
      recipientPubkeyHex: bob.publicKeyHex,
      senderPubkeyHex: alice.publicKeyHex,
      refundTimeUnix: T_B,
    });

    const lockTx = buildAndSignHtlcLockTx({
      chain: c.chain,
      utxos: [{ txid: DUMMY_TXID, vout: 0, valueSats: c.amountSats + c.feeSats + 50_000_000n }],
      htlcContract: htlc,
      amountSats: c.amountSats,
      senderSecretKey: alice.secretKey,
      changeAddress: alice.address,
      feeSats: c.feeSats,
    });
    assert.match(lockTx.txid, /^[0-9a-f]{64}$/);
    const parsedLock = parseTransaction(hexToBytes(lockTx.rawTxHex), c.descriptor);
    assert.equal(parsedLock.ok, true, `${c.chain} lock tx parses cleanly`);
    assert.equal(parsedLock.value.outputs[0].value, c.amountSats);
    assert.equal(bytesToHex(parsedLock.value.outputs[0].scriptPubKey), htlc.lockingScriptHex);

    const claimTx = buildAndSignHtlcClaimTx({
      chain: c.chain,
      utxo: { txid: lockTx.txid, vout: 0, valueSats: c.amountSats },
      htlcScript: htlc.redeemScript,
      preimageHex: secret.preimageHex,
      recipientSecretKey: bob.secretKey,
      destinationAddress: bob.address,
      feeSats: c.feeSats,
    });
    assert.match(claimTx.txid, /^[0-9a-f]{64}$/);
    const parsedClaim = parseTransaction(hexToBytes(claimTx.rawTxHex), c.descriptor);
    assert.equal(parsedClaim.ok, true, `${c.chain} claim tx parses cleanly`);
    if (c.chain === 'bitcoin') {
      assert.equal(parsedClaim.value.inputs[0].witness?.length, 4);
      assert.equal(bytesToHex(parsedClaim.value.inputs[0].witness[1]), secret.preimageHex);
    } else {
      assert.ok(parsedClaim.value.inputs[0].scriptSig.byteLength > 100);
    }

    const extracted = extractPreimageFromTx({
      chain: c.chain,
      rawTxHex: claimTx.rawTxHex,
      expectedHashLockHex: secret.hashLockHex,
    });
    assert.equal(extracted, secret.preimageHex, `${c.chain} preimage extracted from claim tx`);

    const refundTx = buildAndSignHtlcRefundTx({
      chain: c.chain,
      utxo: { txid: lockTx.txid, vout: 0, valueSats: c.amountSats },
      htlcScript: htlc.redeemScript,
      refundTimeUnix: T_B,
      senderSecretKey: alice.secretKey,
      destinationAddress: alice.address,
      feeSats: c.feeSats,
    });
    assert.match(refundTx.txid, /^[0-9a-f]{64}$/);
    const parsedRefund = parseTransaction(hexToBytes(refundTx.rawTxHex), c.descriptor);
    assert.equal(parsedRefund.ok, true, `${c.chain} refund tx parses cleanly`);
    assert.equal(parsedRefund.value.locktime, T_B);
    assert.equal(parsedRefund.value.inputs[0].sequence, 0xfffffffd, 'every node lets us raise the fee of a refund that waits');
    const fee = computeForeignHtlcFee({ chain: c.chain, txKind: 'claim' });
    assert.ok(fee.feeSats > 0n && fee.feeSats <= resolveForeignChain(c.chain).maxFeeSats);

    // A wrong fee page costs at most the highest fee of the chain. When the chain itself asks more, the coin is at stake.
    const value = c.amountSats * 1_000n;
    const high = { chain: c.chain, txKind: 'claim', spentValueSats: value, feeRateSatPerVbyte: 10n ** 12n };
    assert.ok(computeForeignHtlcFee(high).feeSats <= resolveForeignChain(c.chain).maxFeeSats);
    assert.equal(computeForeignHtlcFee({ ...high, most: 'half' }).feeSats, value / 2n);
    const { feeSats } = computeForeignHtlcFee({ ...high, most: 'all' });
    assert.equal(value - feeSats, resolveForeignChain(c.chain).dustSats);
    const claim = (paid) => buildAndSignHtlcClaimTx({
      chain: c.chain,
      utxo: { txid: lockTx.txid, vout: 0, valueSats: value },
      htlcScript: htlc.redeemScript,
      preimageHex: secret.preimageHex,
      recipientSecretKey: bob.secretKey,
      destinationAddress: bob.address,
      feeSats: paid,
    });
    const { value: sent } = parseTransaction(hexToBytes(claim(feeSats).rawTxHex), c.descriptor);
    assert.equal(sent.outputs[0].value, resolveForeignChain(c.chain).dustSats);
    assert.equal(sent.inputs[0].sequence, 0xfffffffd, 'every node lets us raise the fee of a claim that waits');
    assert.throws(() => claim(feeSats + 1n), /below dust/);

    // The smallest lock whose coins the user can still get: its fee is that of the real size, and one sat less is too few.
    const { foreignMoveCost } = await import('../src/cross-chain-utxo.js');
    const { dustSats, minFeeRateSatPerVbyte } = resolveForeignChain(c.chain);
    for (const [txKind, build] of [['claim', buildAndSignHtlcClaimTx], ['refund', buildAndSignHtlcRefundTx]]) {
      const least = computeForeignHtlcFee({ chain: c.chain, txKind, spentValueSats: 0 }).feeSats;
      const spend = (valueSats) => build({
        chain: c.chain, utxo: { txid: lockTx.txid, vout: 0, valueSats }, htlcScript: htlc.redeemScript, preimageHex: secret.preimageHex, refundTimeUnix: T_B,
        recipientSecretKey: bob.secretKey, senderSecretKey: alice.secretKey, destinationAddress: bob.address,
      }).rawTxHex;
      const raw = spend(least + dustSats);
      const { value: tx } = parseTransaction(hexToBytes(raw), c.descriptor);
      const bare = serializeTransaction({ ...tx, inputs: tx.inputs.map((input) => ({ ...input, witness: undefined })) }, c.descriptor).value.length;
      const vbytes = BigInt(Math.ceil((3 * bare + raw.length / 2) / 4));
      assert.ok(least >= vbytes * minFeeRateSatPerVbyte, `A3b smallest lock: a ${c.chain} ${txKind} has ${vbytes} vB, and its lowest fee is only ${least}`);
      assert.ok(least <= (vbytes + 4n) * minFeeRateSatPerVbyte, `A3b smallest lock: a ${c.chain} ${txKind} has only ${vbytes} vB, and its lowest fee is ${least}`);
      assert.throws(() => spend(least + dustSats - 1n), /too few to move/);
      const cost = (amountSats) => foreignMoveCost({ chain: c.chain, network: 'mainnet', txKind, amountSats, feeRateSatPerVbyte: minFeeRateSatPerVbyte });
      assert.equal(cost(least + dustSats).never, false);
      assert.equal(cost(least + dustSats - 1n).never, true);
      assert.equal(cost(100_000_000n).isDear, false);
    }
  }
});

test('A3a: a refund knows the size of all that it comes after and that is in no block, on every kind of server', async () => {
  for (const [chain, isBroken] of [['bitcoin'], ['bitcoincash'], ['dogecoin'], ['bitcoin', true]]) {
    const { secret, htlc, bob } = ((id) => {
      const secret = deriveSwapSecret(seedAlice, id);
      const bob = deriveForeignSwapKey(seedBob, chain, id);
      const alice = deriveForeignSwapKey(seedAlice, chain, id);
      return { secret, bob, htlc: deriveHtlcContract({ chain, hashLockHex: secret.hashLockHex, recipientPubkeyHex: bob.publicKeyHex, senderPubkeyHex: alice.publicKeyHex, refundTimeUnix: 1_900_000_000 }) };
    })('waits_1');
    const value = 1_000_000_000n;
    const mined = 'ee'.repeat(32);
    const parent = buildAndSignHtlcClaimTx({
      chain, utxo: { txid: mined, vout: 0, valueSats: value }, htlcScript: htlc.redeemScript, preimageHex: secret.preimageHex,
      recipientSecretKey: bob.secretKey, destinationAddress: bob.address,
    });
    const lock = buildAndSignHtlcLockTx({
      chain, utxos: [{ txid: parent.txid, vout: 0, valueSats: BigInt(parent.outputValueSats) }], htlcContract: htlc,
      amountSats: 500_000_000n, senderSecretKey: bob.secretKey,
    });
    const waiting = { [parent.txid]: parent.rawTxHex, [lock.txid]: lock.rawTxHex };
    const client = createForeignChainClient({ chain, endpoint: 'https://server.example', fetchImpl: async (url) => {
      const txid = /[0-9a-f]{64}/.exec(url)[0];
      if (isBroken && txid === parent.txid) return new Response('down', { status: 503 });
      if (txid === mined) return Response.json({ status: { confirmed: true }, block: { height: 5 }, confirmations: 3 });
      if (url.endsWith('/hex')) return new Response(waiting[txid]);
      return Response.json(url.includes('/raw-tx/') ? { rawTx: waiting[txid] } : { txid, hex: waiting[txid], status: { confirmed: false } });
    } });
    // A miner counts the signatures of a Bitcoin claim for a quarter. The other 85 bytes count in full.
    const bytesOf = (tx) => tx.rawTxHex.length / 2;
    const parentSize = chain === 'bitcoin' ? Math.ceil((3 * 85 + bytesOf(parent)) / 4) : bytesOf(parent);
    assert.equal(await client.waitingVbytes(lock.txid), bytesOf(lock) + (isBroken ? 0 : parentSize), `${chain} ${isBroken ? 'broken' : ''}`);
    assert.equal(await client.waitingVbytes(mined), 0);

    const alone = computeForeignHtlcFee({ chain, txKind: 'refund', spentValueSats: value });
    const both = computeForeignHtlcFee({ chain, txKind: 'refund', spentValueSats: value, waitingVbytes: 100 });
    assert.equal(both.feeSats - alone.feeSats, 100n * alone.feeRateSatPerVbyte);
    assert.ok(computeForeignHtlcFee({ chain, txKind: 'refund', spentValueSats: value, waitingVbytes: 1e6 }).feeSats <= alone.maxFeeSats);
  }
});

test('A3a: coins that a server refuses to list, or lists only in part, come from the address history, on every kind of server', async () => {
  const [big, spent, hidden, spender, listed] = ['a1', 'a2', 'a3', 'a4', 'a5'].map((byte) => byte.repeat(32));
  for (const chain of ['bitcoin', 'bitcoincash', 'ecash', 'dogecoin']) {
    const { address } = deriveForeignSwapKey(seedAlice, chain, 'default-account');
    const script = bytesToHex(lockingScript(decodeAddress(address, resolveForeignChain(chain).descriptor).value.destination));
    const value = 1_000_000_000;
    const history = [
      { txid: spender, spends: spent, pays: '6a' },
      ...[big, spent, hidden, listed].map((txid) => ({ txid, spends: 'ff'.repeat(32), pays: script })),
    ];
    const answerFor = (tx) => {
      const isHidden = tx.txid === hidden; // spent by a transaction that the history does not show
      if (chain === 'bitcoin') return { txid: tx.txid, vin: [{ txid: tx.spends, vout: 0 }], vout: [{ value, scriptpubkey: tx.pays }], status: { confirmed: true, block_height: 5 } };
      if (chain === 'dogecoin') return { txid: tx.txid, vin: [{ txid: tx.spends }], vout: [{ value: String(value), hex: tx.pays, ...(isHidden ? { spentTxId: spender } : {}) }], blockHeight: 5, confirmations: 3 };
      return { txid: tx.txid, inputs: [{ prevOut: { txid: tx.spends, outIdx: 0 } }], outputs: [{ sats: String(value), outputScript: tx.pays, ...(isHidden ? { spentBy: { txid: spender } } : {}) }], block: { height: 5 } };
    };
    for (const isRefused of [true, false]) {
      const client = createForeignChainClient({ chain, endpoint: 'https://server.example', fetchImpl: async (url) => {
        const { pathname } = new URL(url);
        if (/utxos?(\/|$)/.test(pathname)) return isRefused ? new Response('too many', { status: 400 }) : Response.json([{ txid: listed, vout: 0, value: 600, sats: 600, status: { confirmed: true } }]);
        const outspend = /tx\/([0-9a-f]{64})\/outspend/.exec(pathname);
        if (outspend) return Response.json(outspend[1] === hidden ? { spent: true, txid: spender, status: { confirmed: false } } : { spent: false });
        const tx = /tx\/([0-9a-f]{64})$/.exec(pathname);
        if (tx) return Response.json(answerFor(history.find(({ txid }) => txid === tx[1])));
        if (/\/txs\/chain\//.test(pathname)) return Response.json([]);
        const txs = history.map(answerFor);
        return Response.json(chain === 'bitcoin' ? txs : chain === 'dogecoin' ? { transactions: txs, totalPages: 1 } : { txs, numPages: 1 });
      } });
      const coins = await client.getFundingUtxos(address, 1_500_000_000n);
      const expected = isRefused ? [big, listed] : [listed, big];
      assert.deepEqual(coins.map((coin) => coin.txid).sort(), expected.sort(), `A3a many coins on ${chain}: the coins of the user are not found`);
      assert.ok(coins.every((coin) => coin.confirmed && coin.vout === 0));
    }
  }
});

test('A3a: a lock saves what it needs that is in no block, also when a server tells only a part of it', async () => {
  const { readWaitingParents } = await import('../src/cross-chain-utxo.js');
  const id = (byte) => byte.repeat(32);
  const inputs = { [id('a1')]: [`${id('b1')}:1`, `${id('b2')}:0`], [id('b1')]: [`${id('c1')}:7`] };
  const read = async ({ txid }) => {
    if (txid === id('b2')) throw new Error('503');
    return inputs[txid] ?? null; // c1 is mined
  };
  assert.deepEqual(await readWaitingParents([`${id('a1')}:0`, `${id('a1')}:1`], read), {
    [id('a1')]: `${id('b1')}:1 ${id('b2')}:0`,
    [id('b1')]: `${id('c1')}:7`,
  });
  assert.deepEqual(await readWaitingParents([], read), {});
});

test('injectable foreign-chain HTTP adapters cover BTC Esplora, BCH/XEC Chronik, and DOGE Blockbook with tip MTP and confirmations', async () => {
  const secret = deriveSwapSecret(seedAlice, 'watch_1');
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'watch_1');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'watch_1');
  const btcHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    refundTimeUnix: T_B,
  });
  const btcClaim = buildAndSignHtlcClaimTx({
    chain: 'bitcoin',
    utxo: { txid: DUMMY_TXID, vout: 0, valueSats: 50_000n },
    htlcScript: btcHtlc.redeemScript,
    preimageHex: secret.preimageHex,
    recipientSecretKey: bobBtc.secretKey,
    destinationAddress: bobBtc.address,
    feeSats: 1_000n,
  });

  // 1. Bitcoin (Esplora)
  const btcClient = createForeignChainClient({
    chain: 'bitcoin',
    endpoint: 'https://mock-mempool.local/api',
    fetchImpl: async (url, init = {}) => {
      if (url.endsWith('/blocks/tip/hash')) {
        return new Response('aa'.repeat(32), { status: 200 });
      }
      if (url.endsWith(`/block/${'aa'.repeat(32)}`)) {
        return Response.json({ height: 850005, timestamp: MTP_SAFE + 600, mediantime: MTP_SAFE });
      }
      if (url.endsWith(`/address/${encodeURIComponent(btcHtlc.address)}/utxo`)) {
        return Response.json([{ txid: DUMMY_TXID, vout: 0, value: 50_000, status: { confirmed: true, block_height: 850000 } }]);
      }
      if (url.endsWith('/tx') && init.method === 'POST') {
        return new Response(btcClaim.txid, { status: 200 });
      }
      if (url.endsWith(`/tx/${DUMMY_TXID}/outspend/0`)) {
        return Response.json({ spent: true, txid: btcClaim.txid });
      }
      if (url.endsWith(`/tx/${btcClaim.txid}/hex`)) {
        return new Response(btcClaim.rawTxHex, { status: 200 });
      }
      throw new Error(`Unexpected BTC fetch: ${url}`);
    },
  });

  const btcLock = await btcClient.watchHtlcLock({ address: btcHtlc.address, expectedAmountSats: 50_000n });
  assert.equal(btcLock.funded, true);
  assert.equal(btcLock.utxo.valueSats, '50000');
  assert.equal(btcLock.utxo.confirmations, 6);
  assert.equal(btcLock.medianTimePast, MTP_SAFE);
  const btcBcast = await btcClient.broadcastTx(btcClaim.rawTxHex);
  assert.equal(btcBcast.txid, btcClaim.txid);
  const btcSpend = await btcClient.watchHtlcSpend({
    txid: DUMMY_TXID,
    vout: 0,
    expectedHashLockHex: secret.hashLockHex,
  });
  assert.equal(btcSpend.spent, true);
  assert.equal(btcSpend.spendTxid, btcClaim.txid);
  assert.equal(btcSpend.preimageHex, secret.preimageHex);

  // 2. Bitcoin Cash (Chronik REST)
  const bchHtlc = deriveHtlcContract({
    chain: 'bitcoincash',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    refundTimeUnix: T_B,
  });
  const bchClient = createForeignChainClient({
    chain: 'bitcoincash',
    endpoint: 'https://mock-chronik-bch.local',
    fetchImpl: async (url, init = {}) => {
      if (url.includes(`/script/p2sh/${bchHtlc.scriptHashHex}/utxos`)) {
        return Response.json({ utxos: [{ outpoint: { txid: DUMMY_TXID, outIdx: 1 }, sats: '75000', blockHeight: 900000 }] });
      }
      if (url.endsWith('/broadcast-tx') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.equal(body.rawTx, 'deadbeef');
        return Response.json({ txid: '22'.repeat(32) });
      }
      throw new Error(`Unexpected BCH fetch: ${url}`);
    },
  });
  const bchUtxos = await bchClient.getUtxos(bchHtlc.address);
  assert.equal(bchUtxos.length, 1);
  assert.equal(bchUtxos[0].vout, 1);
  assert.equal((await bchClient.broadcastTx('deadbeef')).txid, '22'.repeat(32));

  // 3. Dogecoin (Blockbook REST)
  const dogeHtlc = deriveHtlcContract({
    chain: 'dogecoin',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    refundTimeUnix: T_B,
  });
  const dogeClient = createForeignChainClient({
    chain: 'dogecoin',
    endpoint: 'https://mock-doge.local',
    fetchImpl: async (url, init = {}) => {
      if (url.endsWith(`/api/v2/utxo/${encodeURIComponent(dogeHtlc.address)}`)) {
        return Response.json([{ txid: DUMMY_TXID, vout: 0, value: '250000000', confirmations: 40 }]);
      }
      if (url.endsWith('/api/v2/sendtx/') && init.method === 'POST') {
        return Response.json({ result: '33'.repeat(32) });
      }
      throw new Error(`Unexpected DOGE fetch: ${url}`);
    },
  });
  const dogeUtxos = await dogeClient.getUtxos(dogeHtlc.address);
  assert.equal(dogeUtxos.length, 1);
  assert.equal(dogeUtxos[0].confirmed, true);
  assert.equal(dogeUtxos[0].confirmations, 40);
  assert.equal((await dogeClient.broadcastTx('cafebabe')).txid, '33'.repeat(32));
});

test('hardened browser-connect/1 cross-chain RPC ignores page endpoint/network, refuses reused swapId, verifies counterparty lock/depth/margin/deadlines, and keeps preimage inside wallet', async () => {
  const storageAlice = memoryStorage();
  const storageBob = memoryStorage();
  const origin = 'https://padmaswap.com';
  const requestLog = [];

  const aliceBtcAcct = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bobBtcAcct = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  const aliceXpiAcct = deriveForeignSwapKey(seedAlice, 'lotus', 'default-account', 'regtest');
  const bobXpiAcct = deriveForeignSwapKey(seedBob, 'lotus', 'default-account', 'regtest');

  // Simulated chain state (wallet connects ONLY to DEFAULT_FOREIGN_ENDPOINTS.bitcoin.regtest = http://127.0.0.1:3002)
  let btcTipHeight = 200;
  let btcMtp = MTP_SAFE;
  let lotusTipHeight = 300;
  let lotusMtp = MTP_SAFE;
  const btcUtxosByAddr = new Map([
    [bobBtcAcct.address, [{ txid: DUMMY_TXID, vout: 0, value: 500_000, status: { confirmed: true, block_height: 150 } }]],
  ]);
  const btcBroadcasts = new Map();
  const lotusLocksByRoot = new Map();

  const fetchImpl = async (url, init = {}) => {
    requestLog.push({ method: init.method || 'GET', url });
    // MUST ONLY ever talk to the wallet's own regtest Esplora port!
    assert.ok(
      url.startsWith(DEFAULT_FOREIGN_ENDPOINTS.bitcoin.regtest),
      `Unexpected request outside wallet profile: ${url}`,
    );
    if (url.endsWith('/blocks/tip/hash')) {
      return new Response('cc'.repeat(32), { status: 200 });
    }
    if (url.endsWith(`/block/${'cc'.repeat(32)}`)) {
      return Response.json({ height: btcTipHeight, timestamp: btcMtp + 600, mediantime: btcMtp });
    }
    if (url.endsWith('/fee-estimates')) {
      return Response.json({ 1: 5, 3: 4, 6: 3 });
    }
    const utxoMatch = /\/address\/([^/]+)\/utxo$/.exec(url);
    if (utxoMatch) {
      const addr = decodeURIComponent(utxoMatch[1]);
      return Response.json(btcUtxosByAddr.get(addr) ?? []);
    }
    if (url.endsWith('/tx') && init.method === 'POST') {
      const txid = txidOf(init.body);
      btcBroadcasts.set(txid, init.body);
      return new Response(txid, { status: 200 });
    }
    if (url.endsWith('/hex')) {
      return new Response(btcBroadcasts.get(url.split('/').at(-2)), { status: 200 });
    }
    const outspendMatch = /\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(url);
    if (outspendMatch) {
      return Response.json({ spent: false });
    }
    throw new Error(`Unexpected Esplora request: ${url}`);
  };

  const makeLotusHandler = () => ({
    async getTipInfo() {
      return { height: lotusTipHeight, medianTimePast: lotusMtp };
    },
    async createLock({ compiled, terms }) {
      const txid = '55'.repeat(32);
      lotusLocksByRoot.set(compiled.root, {
        txid,
        vout: 0,
        valueAtoms: BigInt(terms.amountAtoms),
        height: lotusTipHeight - 5, // 6 confirmations
        confirmations: 6,
        finalized: false,
        coin: { flags: 0, value: BigInt(terms.amountAtoms), branches: [compiled.root], paths: [[0]] },
      });
      return { txid, vout: 0, lockId: `${txid}:0`, broadcasted: true };
    },
    async inspectLock({ root, expectedAmountAtoms }) {
      const utxo = lotusLocksByRoot.get(root);
      if (!utxo) return { found: false, utxo: null, tipHeight: lotusTipHeight, medianTimePast: lotusMtp };
      if (expectedAmountAtoms !== undefined && utxo.valueAtoms !== expectedAmountAtoms) {
        return { found: false, utxo: null, tipHeight: lotusTipHeight, medianTimePast: lotusMtp };
      }
      return { found: true, utxo, tipHeight: lotusTipHeight, medianTimePast: lotusMtp };
    },
    async claim() {
      return { txid: '66'.repeat(32), broadcasted: true };
    },
    async refund() {
      return { txid: '77'.repeat(32), broadcasted: true };
    },
  });

  const aliceApprovals = [];
  const bobApprovals = [];
  const aliceOpts = {
    getSeed: () => seedAlice,
    network: 'regtest',
    storage: storageAlice,
    fetchImpl,
    lotusHtlcHandler: makeLotusHandler(),
    approve: async (details) => {
      aliceApprovals.push(details);
      return { approved: true };
    },
  };
  const bobOpts = {
    getSeed: () => seedBob,
    network: 'regtest',
    storage: storageBob,
    fetchImpl,
    lotusHtlcHandler: makeLotusHandler(),
    approve: async (details) => {
      bobApprovals.push(details);
      return { approved: true };
    },
  };

  const aliceSession = makeSdkSession(aliceOpts, origin);
  const bobSession = makeSdkSession(bobOpts, origin);

  // 1. EVM/Solana returns CROSS_CHAIN_UNSUPPORTED (-32601)
  const evmErr = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_evm',
      method: 'lotus_htlcCreateLock',
      params: { terms: { swapId: 'sw_evm', chain: 'evm', hashLockHex: 'aa'.repeat(32), amountAtoms: '100', refundTimeUnix: T_B } },
    },
    { verifiedOrigin: origin },
    aliceOpts,
  );
  assert.equal(evmErr.error.code, CROSS_CHAIN_UNSUPPORTED_ERROR);
  assert.equal(evmErr.error.rpcCode, CROSS_CHAIN_UNSUPPORTED_CODE);

  // 2. SDK getMultiChainAccounts returns MultiChainAccount[] using wallet's regtest profile
  const aliceAccounts = await getMultiChainAccounts(aliceSession, { chains: ['lotus', 'bitcoin'] });
  assert.equal(aliceAccounts.length, 2);
  assert.equal(aliceAccounts.find((a) => a.chain === 'bitcoin').publicKeyHex, aliceBtcAcct.publicKeyHex);
  assert.equal(aliceAccounts.find((a) => a.chain === 'bitcoin').address, aliceBtcAcct.address);
  assert.equal(aliceAccounts.find((a) => a.chain === 'lotus').publicKeyHex, aliceXpiAcct.publicKeyHex);

  const bobAccounts = await getMultiChainAccounts(bobSession, { chains: ['lotus', 'bitcoin'] });
  assert.equal(bobAccounts.find((a) => a.chain === 'bitcoin').publicKeyHex, bobBtcAcct.publicKeyHex);
  assert.equal(bobAccounts.find((a) => a.chain === 'lotus').publicKeyHex, bobXpiAcct.publicKeyHex);

  // 3. Page supplying swapId to lotus_htlcPrepareSecret is REFUSED
  const pageSwapIdErr = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_page_id',
      method: 'lotus_htlcPrepareSecret',
      params: { swapId: 'attacker_chosen_id', chain: 'bitcoin' },
    },
    { verifiedOrigin: origin },
    aliceOpts,
  );
  assert.equal(pageSwapIdErr.error.code, 'invalid_request');

  // 4. SDK htlcPrepareSecret: wallet picks swapId, preimage NEVER leaves wallet
  const prep = await htlcPrepareSecret(aliceSession, { chain: 'bitcoin' });
  assert.match(prep.swapId, /^swap_[0-9a-f]{32}$/);
  assert.match(prep.hashLockHex, /^[0-9a-f]{64}$/);
  assert.equal(prep.algorithm, 'sha256');
  assert.equal('preimageHex' in prep, false);
  assert.equal('preimage' in prep, false);
  const swapId = prep.swapId;
  const hashLockHex = prep.hashLockHex;

  // 5a. Signing WITHOUT an explicit approve hook or when rejected FAILS CLOSED
  const noApproveRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_no_approve',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId,
          chain: 'lotus',
          caip2: aliceAccounts.find((a) => a.chain === 'lotus').caip2,
          hashLockHex,
          amountAtoms: '1000000',
          senderPubkeyHex: aliceXpiAcct.publicKeyHex,
          recipientPubkeyHex: bobXpiAcct.publicKeyHex,
          refundTimeUnix: T_A,
        },
      },
    },
    { verifiedOrigin: origin },
    { ...aliceOpts, approve: undefined },
  );
  assert.equal(noApproveRes.error.code, 'user_rejected');

  const rejectedRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_rejected',
      method: 'lotus_htlcCreateLock',
      params: {
        terms: {
          swapId,
          chain: 'lotus',
          caip2: aliceAccounts.find((a) => a.chain === 'lotus').caip2,
          hashLockHex,
          amountAtoms: '1000000',
          senderPubkeyHex: aliceXpiAcct.publicKeyHex,
          recipientPubkeyHex: bobXpiAcct.publicKeyHex,
          refundTimeUnix: T_A,
        },
      },
    },
    { verifiedOrigin: origin },
    { ...aliceOpts, approve: async () => ({ approved: false }) },
  );
  assert.equal(rejectedRes.error.code, 'user_rejected');
  assert.equal(lotusLocksByRoot.size, 0, 'Zero locks created when user did not approve');

  // 5. Alice locks XPI on Lotus (explicitly approved)
  const aliceLock = await htlcCreateLock(aliceSession, {
    terms: {
      swapId,
      chain: 'lotus',
      caip2: aliceAccounts.find((a) => a.chain === 'lotus').caip2,
      hashLockHex,
      amountAtoms: '1000000',
      senderAddress: aliceAccounts.find((a) => a.chain === 'lotus').address,
      recipientAddress: bobAccounts.find((a) => a.chain === 'lotus').address,
      senderPubkeyHex: aliceXpiAcct.publicKeyHex,
      recipientPubkeyHex: bobXpiAcct.publicKeyHex,
      refundTimeUnix: T_A,
    },
  });
  assert.equal(aliceLock.broadcasted, true);
  assert.equal(aliceLock.lockId, `${'55'.repeat(32)}:0`);
  assert.equal(aliceApprovals.at(-1).kind, 'lock');
  assert.equal(aliceApprovals.at(-1).asset, 'XPI');
  assert.equal(aliceApprovals.at(-1).amountAtoms, '1000000');
  assert.equal(aliceApprovals.at(-1).refundTimeUnix, T_A);

  // 6. Reused swapId on Alice is REFUSED
  await assert.rejects(
    htlcCreateLock(aliceSession, {
      terms: {
        swapId,
        chain: 'lotus',
        caip2: aliceAccounts.find((a) => a.chain === 'lotus').caip2,
        hashLockHex,
        amountAtoms: '1000000',
        senderAddress: aliceAccounts.find((a) => a.chain === 'lotus').address,
        recipientAddress: bobAccounts.find((a) => a.chain === 'lotus').address,
        senderPubkeyHex: aliceXpiAcct.publicKeyHex,
        recipientPubkeyHex: bobXpiAcct.publicKeyHex,
        refundTimeUnix: T_A,
      },
    }),
    /already been used/i,
  );

  // 7. Bob REFUSES counterparty lock with unsafe timelock margin (T_A - T_B < 14400)
  const baseCounterparty = {
    chain: 'lotus',
    hashLockHex,
    amountAtoms: '1000000',
    senderPubkeyHex: aliceXpiAcct.publicKeyHex,
    recipientPubkeyHex: bobXpiAcct.publicKeyHex,
    refundTimeUnix: T_A,
    lockId: aliceLock.lockId,
  };
  await assert.rejects(
    htlcCreateLock(bobSession, {
      terms: {
        swapId,
        chain: 'bitcoin',
        caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
        hashLockHex,
        amountAtoms: '100000',
        senderAddress: bobBtcAcct.address,
        recipientAddress: aliceBtcAcct.address,
        senderPubkeyHex: bobBtcAcct.publicKeyHex,
        recipientPubkeyHex: aliceBtcAcct.publicKeyHex,
        refundTimeUnix: T_A - 10_000, // breaks 14400s margin!
        counterparty: baseCounterparty,
      },
    }),
    /margin|UNSAFE_TIMELOCK/i,
  );

  // 8. Bob REFUSES counterparty lock with wrong amount
  await assert.rejects(
    htlcCreateLock(bobSession, {
      terms: {
        swapId,
        chain: 'bitcoin',
        caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
        hashLockHex,
        amountAtoms: '100000',
        senderAddress: bobBtcAcct.address,
        recipientAddress: aliceBtcAcct.address,
        senderPubkeyHex: bobBtcAcct.publicKeyHex,
        recipientPubkeyHex: aliceBtcAcct.publicKeyHex,
        refundTimeUnix: T_B,
        counterparty: { ...baseCounterparty, amountAtoms: '9999999' },
      },
    }),
    /not found unspent/i,
  );

  // 9. Bob REFUSES counterparty lock with wrong hash
  await assert.rejects(
    htlcCreateLock(bobSession, {
      terms: {
        swapId,
        chain: 'bitcoin',
        caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
        hashLockHex,
        amountAtoms: '100000',
        senderAddress: bobBtcAcct.address,
        recipientAddress: aliceBtcAcct.address,
        senderPubkeyHex: bobBtcAcct.publicKeyHex,
        recipientPubkeyHex: aliceBtcAcct.publicKeyHex,
        refundTimeUnix: T_B,
        counterparty: { ...baseCounterparty, hashLockHex: 'ff'.repeat(32) },
      },
    }),
    /hashLockHex does not match/i,
  );

  // 10. Bob IGNORES page-supplied endpoint, adapter, network, AND uncapped feeSats!
  requestLog.length = 0;
  const bobLockRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_bob_lock_poison',
      method: 'lotus_htlcCreateLock',
      params: {
        endpoint: 'http://evil-attacker.invalid:9999',
        adapter: 'blockbook',
        network: 'mainnet',
        feeSats: 350_000, // page tries to burn 350,000 sats as fee -> MUST be ignored!
        terms: {
          swapId,
          chain: 'bitcoin',
          caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
          hashLockHex,
          amountAtoms: '100000',
          senderAddress: bobBtcAcct.address,
          recipientAddress: aliceBtcAcct.address,
          senderPubkeyHex: bobBtcAcct.publicKeyHex,
          recipientPubkeyHex: aliceBtcAcct.publicKeyHex,
          refundTimeUnix: T_B,
          endpoint: 'http://evil-attacker-2.invalid:9999',
          network: 'mainnet',
          counterparty: baseCounterparty,
        },
      },
    },
    { verifiedOrigin: origin },
    bobOpts,
  );
  assert.ok('result' in bobLockRes, `Bob lock succeeded: ${JSON.stringify(bobLockRes)}`);
  assert.equal(bobLockRes.result.broadcasted, true);
  assert.equal(bobApprovals.at(-1).kind, 'lock');
  assert.equal(bobApprovals.at(-1).counterparty.verified, true);
  assert.equal(bobApprovals.at(-1).counterparty.amountAtoms, '1000000');
  assert.equal(bobApprovals.at(-1).counterparty.hashLockHex, hashLockHex);
  assert.equal(bobApprovals.at(-1).initiatorRefundTimeUnix, T_A);
  assert.equal(bobApprovals.at(-1).responderRefundTimeUnix, T_B);
  const bobLockRaw = btcBroadcasts.get(bobLockRes.result.txid);
  const bobLockParsed = parseTransaction(hexToBytes(bobLockRaw), BTC_REGTEST);
  assert.equal(bobLockParsed.ok, true);
  const bobLockTotalOut = bobLockParsed.value.outputs.reduce((sum, o) => sum + o.value, 0n);
  const bobLockPaidFee = 500_000n - bobLockTotalOut;
  assert.ok(
    bobLockPaidFee > 0n && bobLockPaidFee <= 10_000n,
    `Expected wallet-computed capped fee, got ${bobLockPaidFee}`,
  );
  assert.ok(requestLog.length > 0);
  assert.ok(
    requestLog.every((r) => r.url.startsWith(DEFAULT_FOREIGN_ENDPOINTS.bitcoin.regtest)),
    'Every request went to wallet regtest Esplora, NEVER to page-supplied endpoint',
  );
  assert.ok(
    requestLog.every((r) => !r.url.includes('evil-attacker')),
    'Zero requests to page-supplied evil endpoint',
  );

  // 11. Reused swapId on Bob is REFUSED
  await assert.rejects(
    htlcCreateLock(bobSession, {
      terms: {
        swapId,
        chain: 'bitcoin',
        caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
        hashLockHex,
        amountAtoms: '100000',
        senderAddress: bobBtcAcct.address,
        recipientAddress: aliceBtcAcct.address,
        senderPubkeyHex: bobBtcAcct.publicKeyHex,
        recipientPubkeyHex: aliceBtcAcct.publicKeyHex,
        refundTimeUnix: T_B,
        counterparty: baseCounterparty,
      },
    }),
    /already been used/i,
  );

  // Put Bob's BTC HTLC output into simulated chain at 0 confs (mempool only) -> Alice MUST REFUSE to claim!
  const bobBtcHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex,
    recipientPubkeyHex: aliceBtcAcct.publicKeyHex,
    senderPubkeyHex: bobBtcAcct.publicKeyHex,
    refundTimeUnix: T_B,
  });
  btcUtxosByAddr.set(bobBtcHtlc.address, [
    { txid: bobLockRes.result.txid, vout: 0, value: 100_000, status: { confirmed: false } },
  ]);

  const bobLockCounterparty = {
    chain: 'bitcoin',
    hashLockHex,
    amountAtoms: '100000',
    senderPubkeyHex: bobBtcAcct.publicKeyHex,
    recipientPubkeyHex: aliceBtcAcct.publicKeyHex,
    refundTimeUnix: T_B,
    lockId: bobLockRes.result.lockId,
  };

  await assert.rejects(
    htlcClaim(aliceSession, {
      swapId,
      chain: 'bitcoin',
      caip2: aliceAccounts.find((a) => a.chain === 'bitcoin').caip2,
      lockId: bobLockRes.result.lockId,
      hashLockHex,
      counterparty: bobLockCounterparty,
    }),
    /confirmations|below required depth/i,
  );

  // Confirm Bob's BTC HTLC to 6 confirmations, but move MTP past initiatorClaim deadline -> Alice MUST REFUSE!
  btcUtxosByAddr.set(bobBtcHtlc.address, [
    { txid: bobLockRes.result.txid, vout: 0, value: 100_000, status: { confirmed: true, block_height: btcTipHeight - 5 } },
  ]);
  const deadlines = computeSwapDeadlines({
    initiatorChain: 'lotus',
    responderChain: 'bitcoin',
    initiatorRefundTimeUnix: T_A,
    responderRefundTimeUnix: T_B,
  });
  btcMtp = deadlines.initiatorClaim.closesAt; // at deadline -> closed!
  await assert.rejects(
    htlcClaim(aliceSession, {
      swapId,
      chain: 'bitcoin',
      caip2: aliceAccounts.find((a) => a.chain === 'bitcoin').caip2,
      lockId: bobLockRes.result.lockId,
      hashLockHex,
      counterparty: bobLockCounterparty,
    }),
    /window is not open/i,
  );

  // Restore MTP inside claim window -> Alice claims Bob's BTC lock WITHOUT passing preimageHex!
  // Also poison `recipientAddress`, `feeSats`, and `initiatorRefundTimeUnix` to prove ALL THREE are ignored!
  btcMtp = MTP_SAFE;
  const attackerBtc = deriveForeignSwapKey(Uint8Array.from({ length: 32 }, (_, i) => i + 200), 'bitcoin', 'attacker', 'regtest');
  const aliceClaimRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_alice_claim_poison',
      method: 'lotus_htlcClaim',
      params: {
        swapId,
        chain: 'bitcoin',
        caip2: aliceAccounts.find((a) => a.chain === 'bitcoin').caip2,
        lockId: bobLockRes.result.lockId,
        hashLockHex,
        recipientAddress: attackerBtc.address, // MUST be ignored!
        feeSats: 90_000, // MUST be ignored!
        initiatorRefundTimeUnix: T_B + 100, // tampered unsafe margin -> MUST be ignored in favor of stored T_A!
        counterparty: bobLockCounterparty,
      },
    },
    { verifiedOrigin: origin },
    aliceOpts,
  );
  assert.ok('result' in aliceClaimRes, `Alice claim succeeded using stored T_A: ${JSON.stringify(aliceClaimRes)}`);
  const aliceClaim = aliceClaimRes.result;
  assert.equal(aliceClaim.broadcasted, true);
  assert.equal('preimageHex' in aliceClaim, false);

  // Verify claim output scriptPubKey pays ONLY Alice's wallet-derived BTC address & wallet-computed capped fee!
  const aliceClaimRaw = btcBroadcasts.get(aliceClaim.txid);
  const aliceClaimParsed = parseTransaction(hexToBytes(aliceClaimRaw), BTC_REGTEST);
  assert.equal(aliceClaimParsed.ok, true);
  const expectedAliceScriptHex = bytesToHex(lockingScript(decodeAddress(aliceBtcAcct.address, BTC_REGTEST).value.destination));
  const attackerScriptHex = bytesToHex(lockingScript(decodeAddress(attackerBtc.address, BTC_REGTEST).value.destination));
  assert.equal(bytesToHex(aliceClaimParsed.value.outputs[0].scriptPubKey), expectedAliceScriptHex);
  assert.notEqual(bytesToHex(aliceClaimParsed.value.outputs[0].scriptPubKey), attackerScriptHex);
  const aliceClaimFee = 100_000n - aliceClaimParsed.value.outputs[0].value;
  assert.ok(aliceClaimFee > 0n && aliceClaimFee <= 10_000n, `Wallet-computed claim fee ${aliceClaimFee}`);

  // Early refund before T_B is REFUSED by Bob
  await assert.rejects(
    htlcRefund(bobSession, {
      swapId,
      chain: 'bitcoin',
      caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
      lockId: bobLockRes.result.lockId,
    }),
    /Refund window is not open/i,
  );

  // Once MTP >= T_B, Bob's refund succeeds, ignores attacker `refundAddress` & `feeSats`, and requires approval
  btcMtp = T_B;
  const bobRefundNoApprove = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_bob_refund_no_approve',
      method: 'lotus_htlcRefund',
      params: {
        swapId,
        chain: 'bitcoin',
        caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
        lockId: bobLockRes.result.lockId,
      },
    },
    { verifiedOrigin: origin },
    { ...bobOpts, approve: undefined },
  );
  assert.equal(bobRefundNoApprove.error.code, 'user_rejected');

  const bobRefundRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_bob_refund_poison',
      method: 'lotus_htlcRefund',
      params: {
        swapId,
        chain: 'bitcoin',
        caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
        lockId: bobLockRes.result.lockId,
        refundAddress: attackerBtc.address, // MUST be ignored!
        feeSats: 90_000, // MUST be ignored!
        broadcast: true,
      },
    },
    { verifiedOrigin: origin },
    bobOpts,
  );
  assert.ok('result' in bobRefundRes, `Bob refund succeeded: ${JSON.stringify(bobRefundRes)}`);
  const bobRefund = bobRefundRes.result;
  assert.equal(bobRefund.broadcasted, true);
  assert.equal(bobRefund.refundedAtUnix, T_B);
  const bobRefundRaw = btcBroadcasts.get(bobRefund.txid);
  const bobRefundParsed = parseTransaction(hexToBytes(bobRefundRaw), BTC_REGTEST);
  assert.equal(bobRefundParsed.ok, true);
  const expectedBobScriptHex = bytesToHex(lockingScript(decodeAddress(bobBtcAcct.address, BTC_REGTEST).value.destination));
  assert.equal(bytesToHex(bobRefundParsed.value.outputs[0].scriptPubKey), expectedBobScriptHex);
  assert.notEqual(bytesToHex(bobRefundParsed.value.outputs[0].scriptPubKey), attackerScriptHex);
  const bobRefundFee = 100_000n - bobRefundParsed.value.outputs[0].value;
  assert.ok(bobRefundFee > 0n && bobRefundFee <= 10_000n, `Wallet-computed refund fee ${bobRefundFee}`);

  // Also test refundExpiredResponderSwaps auto-refunds an expired responder_locked swap directly
  updateSwapState(swapId, 'responder_locked', {}, { storage: storageBob });
  const autoRefunded = await refundExpiredResponderSwaps({
    seed: seedBob,
    network: 'regtest',
    storage: storageBob,
    fetchImpl,
  });
  assert.equal(autoRefunded.length, 1);
  assert.equal(autoRefunded[0].swapId, swapId);
  assert.equal(autoRefunded[0].broadcasted, true);

  // Status query returns SDK HtlcStatusResult shape
  const status = await htlcGetStatus(bobSession, {
    swapId,
    chain: 'bitcoin',
    caip2: bobAccounts.find((a) => a.chain === 'bitcoin').caip2,
    lockId: bobLockRes.result.lockId,
  });
  assert.equal(status.state, 'expired');
  assert.equal(status.confirmations, 6);

  // Locked wallet rejects cleanly
  const lockedRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_locked',
      method: 'lotus_getMultiChainAccounts',
      params: {},
    },
    { verifiedOrigin: origin },
    { ...aliceOpts, getSeed: () => null },
  );
  assert.equal(lockedRes.error.code, 'wallet_locked');
});

test('startOpenerAuthSession & startExtensionApprovalSession advertise and route exact SDK lotus_htlc* methods', async () => {
  const storage = memoryStorage();
  const origin = 'https://padmaswap.com';
  let listener = null;
  const openerMessages = [];
  const fakeWin = {
    opener: { closed: false, postMessage: (msg, target) => openerMessages.push({ msg, target }) },
    location: { hash: `#origin=${encodeURIComponent(origin)}` },
    addEventListener: (type, fn) => { if (type === 'message') listener = fn; },
    removeEventListener: () => { listener = null; },
  };
  fakeWin.top = fakeWin;

  const sent = [];
  const fakePort = {
    onmessage: null,
    onmessageerror: null,
    start() {},
    close() {},
    postMessage(msg) { sent.push(msg); },
  };

  const session = startOpenerAuthSession({
    win: fakeWin,
    getOptions: () => ({
      keys: { isUnlocked: async () => true },
      crossChain: {
        getSeed: () => seedAlice,
        network: 'regtest',
        storage,
      },
    }),
  });

  try {
    assert.equal(openerMessages.length, 1);
    assert.equal(openerMessages[0].msg.type, 'wallet-ready');
    assert.equal(openerMessages[0].target, origin);

    listener({
      isTrusted: true,
      origin,
      source: fakeWin.opener,
      data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' },
      ports: [fakePort],
    });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'handshake-ack');
    for (const method of Object.values(SDK_CROSS_CHAIN_RPC_METHODS)) {
      assert.ok(sent[0].methods.includes(method), `handshakeAck advertises ${method}`);
    }

    // Call lotus_htlcPrepareSecret over live MessagePort (wallet picks swapId, no preimage returned)
    await fakePort.onmessage({
      isTrusted: true,
      data: {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'port_req_1',
        method: 'lotus_htlcPrepareSecret',
        params: { chain: 'bitcoin' },
      },
    });

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(sent.length, 2);
    assert.equal(sent[1].id, 'port_req_1');
    assert.match(sent[1].result.swapId, /^swap_[0-9a-f]{32}$/);
    assert.match(sent[1].result.hashLockHex, /^[0-9a-f]{64}$/);
    assert.equal(sent[1].result.algorithm, 'sha256');
    assert.equal('preimageHex' in sent[1].result, false);
  } finally {
    session.close();
  }

  // Extension approval session also routes SDK cross-chain methods cleanly
  const extPosted = [];
  let extListener = null;
  const fakeExtApi = {
    runtime: {
      connect() {
        return {
          onMessage: { addListener: (fn) => { extListener = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: (msg) => { extPosted.push(msg); },
          disconnect: () => {},
        };
      },
    },
  };
  const extSession = startExtensionApprovalSession({
    api: fakeExtApi,
    getOptions: () => ({
      keys: { isUnlocked: async () => true },
      crossChain: {
        getSeed: () => seedAlice,
        network: 'regtest',
        storage,
      },
    }),
  });
  try {
    await extListener({
      type: 'pending-requests',
      requests: [
        {
          id: 'ext_req_1',
          origin,
          request: {
            protocol: BROWSER_CONNECT_PROTOCOL,
            id: 'ext_req_1',
            method: 'lotus_htlcPrepareSecret',
            params: { chain: 'bitcoin' },
          },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(extPosted.length, 1);
    assert.equal(extPosted[0].approved, true);
    assert.match(extPosted[0].result.swapId, /^swap_[0-9a-f]{32}$/);
    assert.equal('preimageHex' in extPosted[0].result, false);
  } finally {
    extSession.close();
  }
});

test('StateCiphertext bundle round-trips pending swaps without secrets and preserves backward compatibility', async () => {
  const checkpoint = 'aa'.repeat(32);
  const storageA = memoryStorage();
  const secret = deriveSwapSecret(seedAlice, 'sync_swap_1');

  savePendingSwap(
    {
      swapId: 'sync_swap_1',
      foreignChain: 'bitcoin',
      network: 'mainnet',
      protocol: 'htlc',
      hashLockHex: secret.hashLockHex,
      preimageHex: secret.preimageHex, // MUST be stripped!
      htlcAddress: 'bc1qexamplehtlc',
      locktime: T_B,
      evmRecipientAddress: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
      state: 'initiator_locked',
    },
    { storage: storageA, now: () => 10_000 },
  );

  assert.ok(!storageA.getItem(SWAP_LEDGER_STORAGE_KEY).includes(secret.preimageHex));

  const localStateA = collectLocalWalletState(checkpoint, storageA);
  assert.equal(localStateA.pendingSwaps.length, 1);

  const bundleBytes = buildVaseStateBundleBytes({
    checkpoint,
    contactRecords: localStateA.contactRecords,
    txNotes: localStateA.txNotes,
    pendingGifts: localStateA.pendingGifts,
    pendingSwaps: localStateA.pendingSwaps,
    blockedSenders: localStateA.blockedSenders,
    preferences: localStateA.preferences,
  });

  assert.ok(!new TextDecoder().decode(bundleBytes).includes(secret.preimageHex));

  const storageB = memoryStorage();
  const parsed = parseVaseStateBundleBytes(bundleBytes, checkpoint);
  assert.equal(parsed.pendingSwaps.length, 1);
  assert.equal(parsed.pendingSwaps[0].swapId, 'sync_swap_1');
  assert.equal(parsed.pendingSwaps[0].evmRecipientAddress, '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd');

  const applied = await applyVasePairingBundleData(checkpoint, seedAlice, parsed, storageB);
  assert.equal(applied.pendingSwapsImported, 1);

  const restored = listPendingSwaps({ storage: storageB });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].hashLockHex, secret.hashLockHex);
  assert.equal(restored[0].state, 'initiator_locked');

  updateSwapState('sync_swap_1', 'claimed', { claimTxid: '55'.repeat(32) }, { storage: storageB, now: () => 20_000 });
  const reapplied = await applyVasePairingBundleData(checkpoint, seedAlice, parsed, storageB);
  assert.equal(reapplied.pendingSwapsImported ?? 0, 0);
  assert.equal(listAllSwaps({ storage: storageB })[0].state, 'claimed');

  const legacyBytes = buildVaseStateBundleBytes({
    checkpoint,
    contactRecords: [],
    txNotes: [],
    pendingGifts: [],
    pendingSwaps: [],
  });
  const parsedLegacy = parseVaseStateBundleBytes(legacyBytes, checkpoint);
  assert.deepEqual(parsedLegacy.pendingSwaps, []);
});

test('A3b: the copy of the swaps in the account keeps the other side\'s lock, the newest open swaps, and never erases what this browser knows', async () => {
  const checkpoint = 'aa'.repeat(32);
  const counterparty = {
    chain: 'lotus', hashLockHex: 'ab'.repeat(32), amountAtoms: '1000000', refundTimeUnix: T_A,
    senderPubkeyHex: `02${'11'.repeat(32)}`, recipientPubkeyHex: `02${'22'.repeat(32)}`, txid: '33'.repeat(32), vout: 0,
  };
  const storage = memoryStorage();
  // Far more than fits, and a page can add "created" ones at will.
  const swap = (i, state) => ({
    swapId: `swap_${i}`, role: 'responder', foreignChain: 'bitcoin', state, createdAtMs: i, updatedAtMs: i,
    counterparty: { ...counterparty, preimageHex: '55'.repeat(32) }, htlcAddress: 'x'.repeat(300),
  });
  const ledger = { swap_0: swap(0, 'responder_locked') };
  for (let i = 1; i < 1_000; i += 1) ledger[`swap_${i}`] = swap(i, i % 2 ? 'claimed' : 'created');
  storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(ledger));

  const bytes = buildVaseStateBundleBytes({ checkpoint, ...collectLocalWalletState(checkpoint, storage), walletName: '€'.repeat(64) });
  assert.ok(bytes.byteLength <= 256 * 1024 - 16, 'the copy fits in the encrypted envelope');
  assert.ok(!new TextDecoder().decode(bytes).includes('55'.repeat(32)), 'no secret in the copy');
  const parsed = parseVaseStateBundleBytes(bytes, checkpoint);
  assert.equal(parsed.walletName, '€'.repeat(64));
  assert.equal(parsed.pendingSwaps[0].swapId, 'swap_0', 'A3b copy: the swap with locked money comes first');
  assert.equal(parsed.pendingSwaps[1].swapId, 'swap_999', 'A3b copy: the newest swap is missing');
  assert.ok(parsed.pendingSwaps.length > 200, `${parsed.pendingSwaps.length} swaps`);
  assert.deepEqual(parsed.pendingSwaps[0].counterparty, counterparty);

  // An older Vase on another device sends the swap back without the other side's lock.
  const { counterparty: _dropped, ...older } = parsed.pendingSwaps[0];
  await applyVasePairingBundleData(checkpoint, seedAlice, { ...parsed, pendingSwaps: [{ ...older, updatedAtMs: 5 }] }, storage);
  const kept = getSwapRecord('swap_0', { storage });
  assert.equal(kept.updatedAtMs, 5);
  assert.equal(kept.counterparty?.txid, counterparty.txid, 'A3b older copy: the terms of the other side\'s lock were erased');
});

test('A3a: a swap with a lock never goes back to "created", whatever clock the copy was made with', () => {
  const storage = memoryStorage();
  savePendingSwap({ swapId: 'locked', role: 'initiator', foreignChain: 'bitcoin', lockTxid: 'cd'.repeat(32), state: 'initiator_locked' }, { storage, now: () => 1_000 });
  mergeSwapRecords([{ swapId: 'locked', foreignChain: 'bitcoin', state: 'created', updatedAtMs: 5_000 }], { storage });
  assert.equal(getSwapRecord('locked', { storage }).state, 'initiator_locked', 'A3a clock ahead: Vase forgot the lock');
  mergeSwapRecords([{ swapId: 'locked', foreignChain: 'bitcoin', state: 'refunded', updatedAtMs: 6_000 }], { storage });
  assert.equal(getSwapRecord('locked', { storage }).state, 'refunded', 'news from another device still counts');
});

test('A3b: a swap reaches the account although the approval window closes at once', async () => {
  // Runs the real session of the window and the real sync code of WalletAccess.vue; only the account server is a stub.
  const src = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const from = src.indexOf('function clearSessionAccountSync(');
  const flush = src.indexOf('async function flushAccountStateSync(');
  const code = `${src.slice(from, src.indexOf('\nlet lastCloudReconcileAt', from))}\n${src.slice(flush, src.indexOf('\nconst localPwCurrent', flush))}`;
  let copies = 0;
  let open = [{ state: 'responder_locked' }];
  const env = {
    seed: { value: seedAlice }, unlockedAccountSession: { value: {} }, clearUnlockedAccountSession() {}, inspectMode() {}, walletNameVersion: { value: 0 },
    SWAP_LEDGER_STORAGE_KEY, listPendingSwaps: () => open, swapLedgerVersion: { value: 0 },
    loadAccountStateSync: async () => ({
      syncAccountStateToCloud: async () => { await new Promise((r) => setTimeout(r, 120)); copies += 1; return { synced: true }; },
    }),
  };
  const page = () => new Function(...Object.keys(env), `let stateSyncTimer = null, stateSyncInFlight = false, stateSyncQueued = false;
    let sessionAccountSync = { dek: new Uint8Array(32) };\n${code}
    return { schedule: scheduleAccountStateSync, close: clearSessionAccountSync,
      beforeClose: ${/beforeClose: (\w+),/.exec(src)?.[1]}, onStorage: ${/addEventListener\('storage', (onLedger\w+)\)/.exec(src)?.[1]} };`)(...Object.values(env));

  const approval = page();
  const origin = 'https://padmaswap.com';
  let listener;
  const win = {
    opener: { closed: false, postMessage() {} }, location: { hash: `#origin=${encodeURIComponent(origin)}` },
    addEventListener: (type, fn) => { if (type === 'message') listener = fn; }, removeEventListener() {},
  };
  win.top = win;
  const port = { start() {}, close() {}, postMessage() {} };
  const closed = new Promise((resolve) => {
    startOpenerAuthSession({
      win,
      getOptions: () => ({ keys: { isUnlocked: async () => true }, crossChain: { getSeed: () => seedAlice, network: 'regtest', storage: memoryStorage() } }),
      beforeClose: approval.beforeClose,
      onClose: () => { approval.close(); resolve(); }, // window.close() locks the page, which drops the timer
    });
  });
  listener({ isTrusted: true, origin, source: win.opener, data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' }, ports: [port] });
  approval.schedule(); // the ledger changed
  await port.onmessage({ isTrusted: true, data: { protocol: BROWSER_CONNECT_PROTOCOL, id: 'r1', method: 'lotus_htlcPrepareSecret', params: { chain: 'bitcoin' } } });
  await closed;
  await new Promise((r) => setTimeout(r, 1_800));
  assert.equal(copies, 1, `A3b window closed: expected 1 copy of the swap in the account, got ${copies}`);

  // The Vase page that stays open sends what a window of a browser extension could not.
  const main = page();
  main.onStorage({ key: 'something else' });
  main.onStorage({ key: SWAP_LEDGER_STORAGE_KEY });
  await new Promise((r) => setTimeout(r, 1_800));
  assert.equal(copies, 2, 'the open Vase page sends the swap');
  open = [{ state: 'created' }];
  main.onStorage({ key: SWAP_LEDGER_STORAGE_KEY });
  await new Promise((r) => setTimeout(r, 1_800));
  assert.equal(copies, 2, 'nothing is locked');
  assert.match(src, /\.finally\(sendOpenSwaps\)/, 'and so does the next time the wallet is opened');
  assert.equal(src.match(/await sendPendingAccountState\(\);/g)?.length, 2, 'both ways to switch wallets send it before they leave');
});

test('A3b: Vase shows which wallet to open, next to a failure of its own', async () => {
  const vase = openVasePage({
    seed: seedAlice, lotusWallet: Promise.resolve({}), listAllSwaps: () => [{ swapId: 'a', state: 'responder_locked', foreignChain: 'bitcoin' }],
    rpc: { refundExpiredSwaps: async () => ({ refunded: [], errors: [
      { swapId: 'a', chain: 'bitcoin', action: 'claim', message: 'server down' },
      { swapId: 'b', chain: 'bitcoin', action: 'open', message: 'Open your wallet "Savings".' },
    ] }) },
  });
  await vase.minutes(2);
  assert.equal(vase.problem(), 'Open your wallet "Savings". Auto-claim failed for bitcoin swap (server down). Retrying on next sync.', 'A3b shown: the wallet to open');
});

test('WalletAccess wires CrossChainApproval modal', async () => {
  const accessSrc = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  assert.match(accessSrc, /crossChain:\s*\{[\s\S]*?approve:\s*requestCrossChainApproval/);
  assert.match(accessSrc, /<CrossChainApproval\b/);

  const server = await startVite();
  try {
    const { default: CrossChainApproval } = await server.ssrLoadModule('/src/CrossChainApproval.vue');
    const openVaseNotice = async (role) => /data-testid="cross-chain-open-vase"[^>]*>([\s\S]*?)<\/p>/.exec(await renderToString(
      createSSRApp(CrossChainApproval, {
        origin: 'https://padmaswap.com', kind: 'lock', role, chain: 'bitcoin', asset: 'BTC', amountAtoms: '100000',
        amountFormatted: '0.001 BTC', refundTimeUnix: T_B, initiatorRefundTimeUnix: T_A, responderRefundTimeUnix: T_B,
        counterparty: { verified: true, chain: 'lotus', asset: 'XPI', amountFormatted: '1 XPI' },
      }),
    ))?.[1].replace(/<[^>]+>/g, '');
    const notice = await openVaseNotice('responder');
    assert.match(notice ?? '', /takes your 1 XPI for you, but only while Vase is open and unlocked/, 'A3b approval: the user must be told to open Vase');
    assert.match(notice, /with this same wallet and on this same network/, 'A3b approval: the user must be told which wallet to open');
    assert.match(notice, /leave it open until it no longer shows this swap/, 'A3b approval: opening Vase once is not enough');
    assert.match(notice, /locks itself.*on a phone cannot.*in another browser can, but only if you are signed in/s, 'A3b approval: the user must be told where Vase knows the swap');
    const year = (unix) => new Date(unix * 1000).getUTCFullYear();
    assert.ok(notice.includes(String(year(T_B))) && notice.includes(String(year(T_A))), notice);
    assert.equal(await openVaseNotice('initiator'), undefined);
    const html = await renderToString(
      createSSRApp(CrossChainApproval, {
        origin: 'https://padmaswap.com',
        network: 'mainnet',
        kind: 'lock',
        role: 'responder',
        swapId: 'swap_1234',
        chain: 'bitcoin',
        asset: 'BTC',
        amountAtoms: '100000',
        amountFormatted: '0.001 BTC',
        feeAtoms: '1200',
        feeFormatted: '0.000012 BTC',
        hashLockHex: 'ab'.repeat(32),
        refundTimeUnix: T_B,
        initiatorRefundTimeUnix: T_A,
        responderRefundTimeUnix: T_B,
        lockDestination: 'bc1qexamplehtlc',
        recipientPubkeyHex: '02' + '11'.repeat(32),
        counterparty: {
          verified: true,
          chain: 'lotus',
          asset: 'XPI',
          amountAtoms: '1000000',
          amountFormatted: '1 XPI',
          hashLockHex: 'ab'.repeat(32),
          refundTimeUnix: T_A,
          confirmations: 6,
        },
      }),
    );
    assert.match(html, /Approve BTC Responder Lock/);
    assert.match(html, /0\.001 BTC/);
    assert.match(html, /1 XPI/);
    assert.match(html, /Verified on-chain \(6 conf\)/);
    assert.match(html, new RegExp('ab'.repeat(32)));
    assert.match(html, new RegExp(String(T_B)));
    assert.match(html, new RegExp(String(T_A)));
    assert.match(html, /data-testid="cross-chain-approve"/);
    assert.match(html, /data-testid="cross-chain-reject"/);
  } finally {
    await server.close();
  }
});

test('B3: refundExpiredSwaps auto-refunds initiator_locked AND responder_locked swaps, uses configured endpoints, and surfaces errors', async () => {
  const rpcMod = await import('../src/cross-chain-rpc.js');
  assert.equal(typeof rpcMod.refundExpiredSwaps, 'function', 'refundExpiredSwaps must be exported');

  const storage = memoryStorage();
  const customEndpoint = 'http://127.0.0.1:49999/custom-esplora';
  const requestedUrls = [];
  const broadcasts = new Map();

  const initSwapId = 'swap_b3_initiator_only';
  const respSwapId = 'swap_b3_responder_only';
  const failingSwapId = 'swap_b3_failing_endpoint';

  const aliceInitKey = deriveForeignSwapKey(seedAlice, 'bitcoin', initSwapId, 'regtest');
  const bobInitCounterparty = deriveForeignSwapKey(seedBob, 'bitcoin', initSwapId, 'regtest');
  const initSecret = deriveSwapSecret(seedAlice, initSwapId);
  const initHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: initSecret.hashLockHex,
    recipientPubkeyHex: bobInitCounterparty.publicKeyHex,
    senderPubkeyHex: aliceInitKey.publicKeyHex,
    refundTimeUnix: T_A,
  });

  const aliceRespKey = deriveForeignSwapKey(seedAlice, 'bitcoin', respSwapId, 'regtest');
  const bobRespCounterparty = deriveForeignSwapKey(seedBob, 'bitcoin', respSwapId, 'regtest');
  const respSecret = deriveSwapSecret(seedBob, respSwapId);
  const respHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: respSecret.hashLockHex,
    recipientPubkeyHex: bobRespCounterparty.publicKeyHex,
    senderPubkeyHex: aliceRespKey.publicKeyHex,
    refundTimeUnix: T_B,
  });

  const aliceFailKey = deriveForeignSwapKey(seedAlice, 'bitcoin', failingSwapId, 'regtest');
  const bobFailCounterparty = deriveForeignSwapKey(seedBob, 'bitcoin', failingSwapId, 'regtest');
  const failSecret = deriveSwapSecret(seedAlice, failingSwapId);
  const failHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: failSecret.hashLockHex,
    recipientPubkeyHex: bobFailCounterparty.publicKeyHex,
    senderPubkeyHex: aliceFailKey.publicKeyHex,
    refundTimeUnix: T_A,
  });

  // Initiator locked first, counterparty NEVER locked (no responderRefundUnix stored!)
  savePendingSwap(
    {
      swapId: initSwapId,
      role: 'initiator',
      foreignChain: 'bitcoin',
      lockChain: 'bitcoin',
      initiatorChain: 'bitcoin',
      responderChain: 'lotus',
      network: 'regtest',
      protocol: 'htlc',
      hashLockHex: initSecret.hashLockHex,
      amountAtoms: '100000',
      senderPubkeyHex: aliceInitKey.publicKeyHex,
      recipientPubkeyHex: bobInitCounterparty.publicKeyHex,
      htlcAddress: initHtlc.address,
      redeemScriptHex: initHtlc.redeemScriptHex,
      locktime: T_A,
      initiatorRefundUnix: T_A,
      lockTxid: 'a1'.repeat(32),
      lockVout: 0,
      lockId: `${'a1'.repeat(32)}:0`,
      state: 'initiator_locked',
    },
    { storage },
  );

  // Responder locked
  savePendingSwap(
    {
      swapId: respSwapId,
      role: 'responder',
      foreignChain: 'bitcoin',
      lockChain: 'bitcoin',
      initiatorChain: 'lotus',
      responderChain: 'bitcoin',
      network: 'regtest',
      protocol: 'htlc',
      hashLockHex: respSecret.hashLockHex,
      amountAtoms: '100000',
      senderPubkeyHex: aliceRespKey.publicKeyHex,
      recipientPubkeyHex: bobRespCounterparty.publicKeyHex,
      htlcAddress: respHtlc.address,
      redeemScriptHex: respHtlc.redeemScriptHex,
      locktime: T_B,
      initiatorRefundUnix: T_A,
      responderRefundUnix: T_B,
      lockTxid: 'b2'.repeat(32),
      lockVout: 0,
      lockId: `${'b2'.repeat(32)}:0`,
      state: 'responder_locked',
    },
    { storage },
  );

  // Another expired initiator swap whose Esplora UTXO lookup fails with 503
  savePendingSwap(
    {
      swapId: failingSwapId,
      role: 'initiator',
      foreignChain: 'bitcoin',
      lockChain: 'bitcoin',
      initiatorChain: 'bitcoin',
      responderChain: 'lotus',
      network: 'regtest',
      protocol: 'htlc',
      hashLockHex: failSecret.hashLockHex,
      amountAtoms: '100000',
      senderPubkeyHex: aliceFailKey.publicKeyHex,
      recipientPubkeyHex: bobFailCounterparty.publicKeyHex,
      htlcAddress: failHtlc.address,
      redeemScriptHex: failHtlc.redeemScriptHex,
      locktime: T_A,
      initiatorRefundUnix: T_A,
      lockTxid: 'c3'.repeat(32),
      lockVout: 0,
      lockId: `${'c3'.repeat(32)}:0`,
      state: 'initiator_locked',
    },
    { storage },
  );

  const spentOutpoints = new Map();
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    requestedUrls.push(u);
    if (u.endsWith('/blocks/tip/height')) return new Response('200', { status: 200 });
    if (u.endsWith('/blocks/tip/hash')) return new Response('99'.repeat(32), { status: 200 });
    if (u.includes(`/block/${'99'.repeat(32)}`)) {
      return new Response(JSON.stringify({ height: 200, mediantime: T_A + 600, timestamp: T_A + 600 }), { status: 200 });
    }
    if (u.endsWith('/blocks')) {
      return new Response(JSON.stringify([{ height: 200, mediantime: T_A + 600, timestamp: T_A + 600 }]), { status: 200 });
    }
    if (u.endsWith('/fee-estimates')) return new Response(JSON.stringify({ 2: 2 }), { status: 200 });
    if (u.includes(`/address/${initHtlc.address}/utxo`)) {
      const utxos = spentOutpoints.has(`${'a1'.repeat(32)}:0`)
        ? []
        : [{ txid: 'a1'.repeat(32), vout: 0, value: 100_000, status: { confirmed: true, block_height: 190 } }];
      return new Response(JSON.stringify(utxos), { status: 200 });
    }
    if (u.includes(`/address/${respHtlc.address}/utxo`)) {
      const utxos = spentOutpoints.has(`${'b2'.repeat(32)}:0`)
        ? []
        : [{ txid: 'b2'.repeat(32), vout: 0, value: 100_000, status: { confirmed: true, block_height: 190 } }];
      return new Response(JSON.stringify(utxos), { status: 200 });
    }
    if (u.includes(`/address/${failHtlc.address}/utxo`)) {
      return new Response('upstream esplora unavailable', { status: 503 });
    }
    if (u.endsWith(`/tx/${'a1'.repeat(32)}`)) {
      return new Response(
        JSON.stringify({
          txid: 'a1'.repeat(32),
          vout: [{ value: 100_000, scriptpubkey: initHtlc.lockingScriptHex, scriptpubkey_address: initHtlc.address }],
          status: { confirmed: true, block_height: 190 },
        }),
        { status: 200 },
      );
    }
    if (u.endsWith(`/tx/${'b2'.repeat(32)}`)) {
      return new Response(
        JSON.stringify({
          txid: 'b2'.repeat(32),
          vout: [{ value: 100_000, scriptpubkey: respHtlc.lockingScriptHex, scriptpubkey_address: respHtlc.address }],
          status: { confirmed: true, block_height: 190 },
        }),
        { status: 200 },
      );
    }
    const outspendMatch = /\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(u);
    if (outspendMatch) {
      const spendTxid = spentOutpoints.get(`${outspendMatch[1]}:${outspendMatch[2]}`);
      return new Response(JSON.stringify(spendTxid ? { spent: true, txid: spendTxid } : { spent: false }), { status: 200 });
    }
    if (u.endsWith('/tx') && init.method === 'POST') {
      const rawHex = String(init.body);
      const parsed = parseTransaction(hexToBytes(rawHex), BTC_REGTEST);
      assert.equal(parsed.ok, true);
      const txid = txidOf(rawHex);
      broadcasts.set(txid, rawHex);
      for (const inp of parsed.value.inputs) {
        const prevTxid = bytesToHex(Uint8Array.from(inp.prevout.txid).reverse());
        spentOutpoints.set(`${prevTxid}:${inp.prevout.vout}`, txid);
      }
      return new Response(txid, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const reportedErrors = [];
  const result = await rpcMod.refundExpiredSwaps({
    seed: seedAlice,
    network: 'regtest',
    storage,
    endpoints: { bitcoin: { regtest: customEndpoint } },
    fetchImpl,
    onError: (entry) => reportedErrors.push(entry),
  });

  // Both initiator_locked and responder_locked swaps refunded!
  assert.equal(result.refunded.length, 2, `Expected 2 refunded swaps, got ${JSON.stringify(result)}`);
  assert.deepEqual(
    result.refunded.map((r) => r.swapId).sort(),
    [initSwapId, respSwapId].sort(),
  );
  assert.ok(result.refunded.every((r) => r.broadcasted === true));

  // Configured custom endpoint was used (NOT DEFAULT_FOREIGN_ENDPOINTS)
  assert.ok(requestedUrls.length > 0);
  assert.ok(
    requestedUrls.every((u) => u.startsWith(customEndpoint)),
    `All requests must use configured endpoint ${customEndpoint}, saw: ${requestedUrls.join(', ')}`,
  );

  // Failing swap error was surfaced (NEVER swallowed), and failing swap stays pending for retry
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].swapId, failingSwapId);
  assert.equal(result.errors[0].role, 'initiator');
  assert.match(result.errors[0].message, /503|HTTP/i);
  assert.equal(reportedErrors.length, 1);
  assert.equal(getSwapRecord(failingSwapId, { storage }).state, 'initiator_locked');
  // Both refunds are sent, and stay open swaps until they are in a block.
  for (const [swapId, state] of [[initSwapId, 'initiator_locked'], [respSwapId, 'responder_locked']]) {
    const record = getSwapRecord(swapId, { storage });
    assert.equal(record.state, state);
    assert.equal(record.pendingRefundTxid, result.refunded.find((r) => r.swapId === swapId).txid);
  }
});

test('A3b: right after the unlock, on every page and before any server answers, Vase says that a swap is open and checks it', async () => {
  const swap = { swapId: 'a', role: 'responder', state: 'counterparty_claimed', lockChain: 'dogecoin', foreignChain: 'dogecoin', counterparty: { chain: 'bitcoin' }, responderRefundUnix: T_B, initiatorRefundUnix: T_A };
  const vase = openVasePage({
    seed: seedAlice, lotusWallet: new Promise(() => {}), listAllSwaps: () => [swap, { ...swap, swapId: 'b', lockChain: 'lotus' }], lockMinutes: 15,
    rpc: { refundExpiredSwaps: async () => ({ refunded: [], errors: [] }) },
  });
  assert.match(vase.notice(), /2 open swaps/, 'A3b after the unlock: Vase says nothing about the open swaps');
  assert.match(vase.notice(), /locks itself after 15 minutes/, 'A3b auto-lock: nothing says that Vase stops by itself');
  await vase.minutes(3);
  assert.ok(vase.checks.length >= 3, `A3b wallet refresh stalled: expected a swap check each minute, got ${vase.checks.length} in 3 minutes`);

  // Next to every page, so also next to the question of a site.
  const access = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const notices = access.indexOf('<OpenSwaps v-if="seed && checkpoint"');
  assert.ok(notices > 0 && notices < access.indexOf('<main v-if='), 'A3b question of a site: it takes the check of the swap away');

  const server = await startVite();
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    const storage = memoryStorage();
    storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify({ a: swap }));
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
    const { default: OpenSwaps } = await server.ssrLoadModule('/src/OpenSwaps.vue');
    assert.match(await renderToString(createSSRApp(OpenSwaps, { seed: seedAlice, checkpoint: 'ab' })), /open-swap-notice[^>]*>You have an open swap\./);
  } finally {
    if (before) Object.defineProperty(globalThis, 'localStorage', before);
    else delete globalThis.localStorage;
    await server.close();
  }
});

test('A3b: a window that a site opened does not close itself while a claim or refund is not in a block', async () => {
  const access = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const from = access.indexOf('onClose: (info) => {');
  const onClose = access.slice(from + 'onClose: '.length, access.indexOf('\n    },\n', from) + 6);
  const { swapNeedsVaseNow } = await import('../src/open-swaps.js');
  const closes = (swaps, isOpenerFlow) => {
    let closed = false;
    const close = () => { closed = true; };
    const env = {
      connectSession: null, props: {}, accountUnsupportedMessage: { value: '' }, isAuthFlow: { value: true }, isOpenerConnectFlow: { value: isOpenerFlow },
      connectOriginInfo: { value: null }, location: { hostname: '' }, connectCompleted: {}, lastConnectDecision: '', safeReturnOrigin: () => '',
      attemptReturnToOpener: close, window: { close }, listAllSwaps: () => swaps, swapNeedsVaseNow,
    };
    new Function(...Object.keys(env), `(${onClose})({});`)(...Object.values(env));
    return closed;
  };
  const swap = { swapId: 'a', role: 'initiator', state: 'initiator_locked', initiatorRefundUnix: 4_000_000_000 };
  for (const isOpenerFlow of [true, false]) {
    assert.equal(closes([{ ...swap, pendingClaimTxid: 'ab'.repeat(32) }], isOpenerFlow), false, 'A3b window of a site: it closed itself with our claim not in a block');
    assert.equal(closes([swap], isOpenerFlow), true, 'nothing is due yet');
    assert.equal(closes([], isOpenerFlow), true);
  }
});

test('A3b: the automatic sync gives up on a Lotus server that never answers', async () => {
  const { refundExpiredSwaps } = await import('../src/cross-chain-rpc.js');
  const storage = memoryStorage();
  savePendingSwap({ swapId: 'stalled', role: 'responder', foreignChain: 'bitcoin', lockChain: 'lotus', lotusHtlcRoot: 'ab'.repeat(32), lockTxid: 'cd'.repeat(32), lockVout: 0, locktime: T_B, hashLockHex: 'ef'.repeat(32), amountAtoms: '1000', state: 'responder_locked' }, { storage });
  const realFetch = globalThis.fetch;
  const keepAlive = setInterval(() => {}, 1_000);
  globalThis.fetch = (_url, { signal } = {}) =>
    new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
  try {
    const result = await Promise.race([
      refundExpiredSwaps({
        seed: seedAlice, storage, network: 'regtest', requestTimeoutMs: 50,
        getWallet: async () => ({ indexer: { paymentCodeApi: { base: 'http://lotus.invalid' } } }),
      }),
      new Promise((resolve) => setTimeout(resolve, 5_000, null)),
    ]);
    assert.ok(result, 'A3b stalled Lotus server: the sync never ended');
    assert.equal(result.errors[0]?.swapId, 'stalled');
    assert.equal(getSwapRecord('stalled', { storage }).state, 'responder_locked');
  } finally {
    globalThis.fetch = realFetch;
    clearInterval(keepAlive);
  }
});

test('B3: OpenSwaps.vue auto-refund covers initiator_locked & responder_locked, passes endpoints, and surfaces errors without silent catch {}', () => {
  const liveSrc = readFileSync(new URL('../src/OpenSwaps.vue', import.meta.url), 'utf8');
  assert.match(liveSrc, /initiator_locked/);
  assert.match(liveSrc, /responder_locked/);
  assert.match(liveSrc, /refundExpiredSwaps/);
  assert.match(liveSrc, /endpoints:/);
  assert.match(liveSrc, /crossChainRefundError/);
  // Must NOT silently swallow errors in checkExpiredCrossChainSwaps
  const fnMatch = liveSrc.match(/async function checkExpiredCrossChainSwaps[\s\S]*async function checkSwapsOfPair[\s\S]*?\n\}/);
  assert.ok(fnMatch, 'checkExpiredCrossChainSwaps function must exist in OpenSwaps.vue');
  assert.doesNotMatch(fnMatch[0], /\}\s*catch\s*\{/, 'checkExpiredCrossChainSwaps must not use silent catch {}');
  assert.match(fnMatch[0], /console\.error/);
});

test('B3: Vite configs share ONE std-sources plugin module (no duplicate virtual-module plugin)', () => {
  const viteSrc = readFileSync(new URL('../vite.config.js', import.meta.url), 'utf8');
  const liveViteSrc = readFileSync(new URL('../vite.live.config.js', import.meta.url), 'utf8');
  const pluginPath = new URL('../scripts/vite-std-sources-plugin.mjs', import.meta.url);
  const pluginSrc = readFileSync(pluginPath, 'utf8');

  assert.match(pluginSrc, /export function lotusStdSourcesPlugin/);
  assert.match(pluginSrc, /std\/custody\/htlc\.lotus/);
  assert.match(viteSrc, /lotusStdSourcesPlugin/);
  assert.match(liveViteSrc, /lotusStdSourcesPlugin/);
  assert.doesNotMatch(viteSrc, /name:\s*'lotus-compiler-std-sources'/);
  assert.doesNotMatch(liveViteSrc, /name:\s*'lotus-compiler-std-sources'/);
  assert.doesNotMatch(viteSrc, /htlc\.lotus/);
  assert.doesNotMatch(liveViteSrc, /htlc\.lotus/);
});

test('B3: responder claim uses stored responder timelock and refuses page-supplied fallback when responder record exists', async () => {
  const storage = memoryStorage();
  const origin = 'https://padmaswap.com';
  const swapId = 'swap_b3_resp_timelock';
  const secret = deriveSwapSecret(seedAlice, swapId);
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', swapId, 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', swapId, 'regtest');
  const aliceHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    refundTimeUnix: T_A,
  });

  // Store a responder record with stored responderRefundUnix = T_B
  savePendingSwap(
    {
      swapId,
      role: 'responder',
      foreignChain: 'bitcoin',
      lockChain: 'lotus',
      initiatorChain: 'bitcoin',
      responderChain: 'lotus',
      network: 'regtest',
      protocol: 'htlc',
      hashLockHex: secret.hashLockHex,
      locktime: T_B,
      initiatorRefundUnix: T_A,
      responderRefundUnix: T_B,
      state: 'responder_locked',
    },
    { storage },
  );

  const claimMtp = T_B - 7_200;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/blocks/tip/height')) return new Response('200', { status: 200 });
    if (u.endsWith('/blocks/tip/hash')) return new Response('88'.repeat(32), { status: 200 });
    if (u.includes(`/block/${'88'.repeat(32)}`)) {
      return new Response(JSON.stringify({ height: 200, mediantime: claimMtp, timestamp: claimMtp }), { status: 200 });
    }
    if (u.endsWith('/blocks')) {
      return new Response(JSON.stringify([{ height: 200, mediantime: claimMtp, timestamp: claimMtp }]), { status: 200 });
    }
    if (u.endsWith('/fee-estimates')) return new Response(JSON.stringify({ 2: 2 }), { status: 200 });
    if (u.includes(`/address/${aliceHtlc.address}/utxo`)) {
      return new Response(
        JSON.stringify([{ txid: 'd4'.repeat(32), vout: 0, value: 100_000, status: { confirmed: true, block_height: 190 } }]),
        { status: 200 },
      );
    }
    if (u.endsWith('/tx') && init.method === 'POST') {
      const parsed = parseTransaction(hexToBytes(String(init.body)), BTC_REGTEST);
      assert.equal(parsed.ok, true);
      return new Response(bytesToHex(sha256(hexToBytes(String(init.body)))), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  // Even if the page passes a bogus responderRefundTimeUnix (T_A - 60, breaking the 4h margin),
  // Bob's stored responderRefundUnix (T_B) is used, so the claim succeeds!
  const claimRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_b3_resp_claim',
      method: 'lotus_htlcClaim',
      params: {
        swapId,
        chain: 'bitcoin',
        hashLockHex: secret.hashLockHex,
        preimageHex: secret.preimageHex,
        responderRefundTimeUnix: T_A - 60, // forged by page!
        counterparty: {
          chain: 'bitcoin',
          hashLockHex: secret.hashLockHex,
          amountAtoms: '100000',
          senderPubkeyHex: aliceBtc.publicKeyHex,
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: T_A,
          lockId: `${'d4'.repeat(32)}:0`,
        },
        broadcast: true,
      },
    },
    { verifiedOrigin: origin },
    {
      getSeed: () => seedBob,
      network: 'regtest',
      storage,
      fetchImpl,
      approve: async () => ({ approved: true }),
    },
  );
  assert.ok('result' in claimRes, `Responder claim with stored timelock should succeed: ${JSON.stringify(claimRes)}`);

  // If a stored responder record exists WITHOUT a stored timelock, it MUST NOT fall back to page-supplied params.responderRefundTimeUnix
  const corruptSwapId = 'swap_b3_resp_corrupt';
  savePendingSwap(
    {
      swapId: corruptSwapId,
      role: 'responder',
      foreignChain: 'bitcoin',
      lockChain: 'lotus',
      initiatorChain: 'bitcoin',
      responderChain: 'lotus',
      network: 'regtest',
      protocol: 'htlc',
      hashLockHex: secret.hashLockHex,
      state: 'responder_locked',
    },
    { storage },
  );
  const corruptRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req_b3_resp_corrupt',
      method: 'lotus_htlcClaim',
      params: {
        swapId: corruptSwapId,
        chain: 'bitcoin',
        hashLockHex: secret.hashLockHex,
        preimageHex: secret.preimageHex,
        responderRefundTimeUnix: T_B, // page tries to inject timelock for an existing responder record
        counterparty: {
          chain: 'bitcoin',
          hashLockHex: secret.hashLockHex,
          amountAtoms: '100000',
          senderPubkeyHex: aliceBtc.publicKeyHex,
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: T_A,
          lockId: `${'d4'.repeat(32)}:0`,
        },
        broadcast: false,
      },
    },
    { verifiedOrigin: origin },
    {
      getSeed: () => seedBob,
      network: 'regtest',
      storage,
      fetchImpl,
      approve: async () => ({ approved: true }),
    },
  );
  assert.ok('error' in corruptRes, 'Must refuse page-supplied responderRefundTimeUnix when stored responder record lacks timelock');
});

test('A4-Vase: CrossChainApproval.vue displays refund date in plain English before locking', () => {
  const approvalSrc = readFileSync(new URL('../src/CrossChainApproval.vue', import.meta.url), 'utf8');
  assert.match(approvalSrc, /data-testid="cross-chain-refund-date-plain"/);
  assert.match(approvalSrc, /formatPlainEnglishDate/);
  assert.match(approvalSrc, /formatPlainEnglishDurationFromNow/);
  assert.match(approvalSrc, /stays locked until/);
});

test('extension background SUPPORTED_METHODS & validateBrowserConnectRequest accept all cross-chain methods and reject invalid params/unknown methods', () => {
  const coreCrossChainMethods = [
    'lotus_getMultiChainAccounts',
    'lotus_htlcPrepareSecret',
    'lotus_htlcCreateLock',
    'lotus_htlcClaim',
    'lotus_htlcRefund',
    'lotus_htlcGetStatus',
  ];
  for (const method of coreCrossChainMethods) {
    assert.ok(
      EXTENSION_SUPPORTED_METHODS.includes(method),
      `SUPPORTED_METHODS must include ${method}`,
    );
    const validated = validateBrowserConnectRequest({
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: `req-${method}`,
      method,
      params: { chain: 'bitcoin' },
    });
    assert.equal(validated.protocol, BROWSER_CONNECT_PROTOCOL);
    assert.equal(validated.id, `req-${method}`);
    assert.equal(validated.method, method);
    assert.deepEqual(validated.params, { chain: 'bitcoin' });

    // Never routed to silent offscreen fulfillment — must require interactive approval.
    assert.equal(
      canAttemptSilentFulfill(validated, 'https://padmaswap.example', {}, Date.now()),
      false,
    );
  }

  // Omitted params and 1-element array params normalize cleanly; optional caip2 is validated.
  const omittedParams = validateBrowserConnectRequest({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'req-omitted',
    method: 'lotus_getMultiChainAccounts',
  });
  assert.deepEqual(omittedParams.params, {});

  const arrayParams = validateBrowserConnectRequest({
    protocol: BROWSER_CONNECT_PROTOCOL,
    id: 'req-array',
    method: 'lotus_htlcGetStatus',
    caip2: 'lotus:regtest',
    params: [{ swapId: 'sw_1' }],
  });
  assert.equal(arrayParams.caip2, 'lotus:regtest');
  assert.deepEqual(arrayParams.params, { swapId: 'sw_1' });

  // Invalid params shapes, invalid caip2, unexpected envelope fields, and unknown methods are rejected.
  for (const badParams of [null, 'bad', 42, true, ['not-an-object'], [{}, {}]]) {
    assert.throws(
      () =>
        validateBrowserConnectRequest({
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'req-bad-params',
          method: 'lotus_htlcCreateLock',
          params: badParams,
        }),
      (err) => err?.code === 'invalid_request',
    );
  }
  assert.throws(
    () =>
      validateBrowserConnectRequest({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'req-bad-caip2',
        method: 'lotus_getMultiChainAccounts',
        caip2: 'not-a-caip2',
        params: {},
      }),
    (err) => err?.code === 'invalid_request',
  );
  assert.throws(
    () =>
      validateBrowserConnectRequest({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'req-extra-field',
        method: 'lotus_htlcPrepareSecret',
        params: {},
        extraEvilField: true,
      }),
    (err) => err?.code === 'invalid_request',
  );
  assert.throws(
    () =>
      validateBrowserConnectRequest({
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'req-unknown',
        method: 'lotus_nonExistentCrossChainMethod',
        params: {},
      }),
    (err) => err?.code === 'unsupported_method',
  );
});

test('extension background controller routes cross-chain RPC interactively and ignores hostile params.network in approval window URL', async () => {
  const listeners = { onConnect: null };
  const createdWindows = [];
  const makePort = (name, sender) => {
    const msgListeners = [];
    const discListeners = [];
    const sent = [];
    return {
      name,
      sender,
      sent,
      disconnected: false,
      onMessage: { addListener: (fn) => msgListeners.push(fn) },
      onDisconnect: { addListener: (fn) => discListeners.push(fn) },
      postMessage: (m) => sent.push(m),
      disconnect() {
        this.disconnected = true;
        for (const fn of discListeners) fn();
      },
      emit(m) {
        for (const fn of msgListeners) fn(m);
      },
    };
  };

  const api = {
    runtime: {
      id: 'ext-test-id',
      getURL: (p) => `chrome-extension://ext-test-id/${p}`,
      onConnect: { addListener: (fn) => { listeners.onConnect = fn; } },
      onMessage: { addListener: () => {} },
    },
    windows: {
      create: async (opts) => {
        createdWindows.push(opts);
        return { id: 77, tabs: [{ id: 88, windowId: 77 }] };
      },
      remove: async () => {},
      onRemoved: { addListener: () => {} },
    },
    tabs: {
      onRemoved: { addListener: () => {} },
      onReplaced: { addListener: () => {} },
      onUpdated: { addListener: () => {} },
    },
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
  };

  const controller = createBackgroundController(api);
  await controller.restored;

  const pagePort = makePort('vase-browser-connect', {
    id: 'ext-test-id',
    origin: 'https://padmaswap.example',
    frameId: 0,
    tab: { id: 10 },
  });
  listeners.onConnect(pagePort);
  await new Promise((r) => setTimeout(r, 0));

  pagePort.emit({
    type: 'handshake-init',
    protocol: BROWSER_CONNECT_PROTOCOL,
    origin: 'https://padmaswap.example',
    isTopFrame: true,
  });
  assert.equal(pagePort.sent[0]?.type, 'handshake-ack');
  assert.ok(pagePort.sent[0].methods.includes('lotus_getMultiChainAccounts'));
  assert.ok(pagePort.sent[0].methods.includes('lotus_htlcCreateLock'));

  pagePort.emit({
    type: 'request',
    request: {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'cc-1',
      method: 'lotus_getMultiChainAccounts',
      params: { chains: ['lotus', 'bitcoin'], network: 'mainnet' },
    },
  });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(createdWindows.length, 1);
  assert.equal(
    createdWindows[0].url,
    'chrome-extension://ext-test-id/index.html?extMode=approval',
    'hostile params.network must not inject #chains= into the extension approval window URL',
  );
  const pending = controller.getPendingRequests();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].request.method, 'lotus_getMultiChainAccounts');
  assert.equal(pending[0].origin, 'https://padmaswap.example');

  const approvalPort = makePort('vase-approval', {
    id: 'ext-test-id',
    frameId: 0,
    tab: { id: 88, windowId: 77 },
  });
  listeners.onConnect(approvalPort);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(approvalPort.sent[0]?.type, 'pending-requests');
  assert.equal(approvalPort.sent[0].requests[0].request.method, 'lotus_getMultiChainAccounts');

  approvalPort.emit({
    id: 'cc-1',
    approved: true,
    result: { accounts: [{ chain: 'lotus', address: 'lotusR123' }] },
  });
  await new Promise((r) => setTimeout(r, 0));

  const reply = pagePort.sent.find((m) => m.id === 'cc-1');
  assert.deepEqual(reply?.result, { accounts: [{ chain: 'lotus', address: 'lotusR123' }] });
});

test('A3a unit: Lotus HTLC inspection & spend watcher use direct outpoint lookup and paginate every Chronik page (including stale-snapshot retry)', async () => {
  const root = 'ab'.repeat(32);
  const lockTxid = 'cd'.repeat(32);
  const spendTxid = 'ef'.repeat(32);
  const dustSpendTxid = '12'.repeat(32);
  const secret = deriveSwapSecret(seedAlice, 'swap_a3a_unit_pagination');
  const ZERO_TOKEN = '00'.repeat(32);
  const mkRec = (txid, outIdx, value, extra = {}) => ({
    txid,
    outIdx,
    flags: 0,
    value,
    hasToken: false,
    tokenId: ZERO_TOKEN,
    hasState: false,
    isBurn: false,
    branches: [root],
    paths: [[0]],
    creation: { height: 100n, txIndex: 0, txid, txhash: txid, blockId: '99'.repeat(32) },
    ...extra,
  });

  // 1. Direct chronik.output(txid, vout) lookup succeeds without paging branchUtxos.
  let branchCalls = 0;
  const directChronik = {
    status: async () => ({ indexedAnchor: { height: 110n } }),
    blocks: async () => [{ timestamp: MTP_SAFE }],
    block: async () => ({ blockInfo: { isFinal: true, timestamp: MTP_SAFE } }),
    output: async (txid, vout) => {
      assert.equal(txid, lockTxid);
      assert.equal(vout, 2);
      return { output: mkRec(lockTxid, 2, 1_000_000n) };
    },
    branchUtxos: async () => {
      branchCalls += 1;
      return { items: [], unconfirmedItems: [], exhausted: true, nextCursor: '' };
    },
  };
  const directRes = await inspectLotusHtlcLock({
    chronik: directChronik,
    root,
    expectedAmountAtoms: 1_000_000n,
    txid: lockTxid,
    vout: 2,
  });
  assert.equal(directRes.found, true);
  assert.equal(directRes.utxo.txid, lockTxid);
  assert.equal(directRes.utxo.vout, 2);
  assert.equal(branchCalls, 0);

  // 2. Multi-page pagination with stale-snapshot retry finds lock on page 3 (past 100 dust outputs).
  let staleThrownOnce = false;
  const pages = [
    Array.from({ length: 50 }, (_, i) => ({ record: mkRec('01'.repeat(32), i, 20_000n) })),
    Array.from({ length: 50 }, (_, i) => ({ record: mkRec('02'.repeat(32), i, 20_000n) })),
    [{ record: mkRec(lockTxid, 0, 1_000_000n) }],
  ];
  const pagedChronik = {
    status: async () => ({ indexedAnchor: { height: 110n } }),
    blocks: async () => [{ timestamp: MTP_SAFE }],
    block: async () => ({ blockInfo: { isFinal: false, timestamp: MTP_SAFE } }),
    branchUtxos: async (query, opts) => {
      if (!query.cursor) {
        return {
          snapshotToken: staleThrownOnce ? 'snap-2' : 'snap-1',
          items: pages[0],
          unconfirmedItems: [],
          exhausted: false,
          nextCursor: 'c1',
        };
      }
      if (query.cursor === 'c1') {
        if (!staleThrownOnce) {
          staleThrownOnce = true;
          const err = new Error('Confirmed index snapshot expired');
          err.status = 409;
          err.code = 'stale_snapshot';
          throw err;
        }
        assert.equal(opts?.snapshotToken, 'snap-2');
        return {
          snapshotToken: 'snap-2',
          items: pages[1],
          unconfirmedItems: [],
          exhausted: false,
          nextCursor: 'c2',
        };
      }
      assert.equal(query.cursor, 'c2');
      return {
        snapshotToken: 'snap-2',
        items: pages[2],
        unconfirmedItems: [],
        exhausted: true,
        nextCursor: '',
      };
    },
  };
  const pagedRes = await inspectLotusHtlcLock({
    chronik: pagedChronik,
    root,
    expectedAmountAtoms: 1_000_000n,
  });
  assert.equal(pagedRes.found, true);
  assert.equal(pagedRes.utxo.txid, lockTxid);
  assert.equal(staleThrownOnce, true);

  // Strangers can send coins to the address of a lock, so that reading it takes longer than the time to a block.
  // Each new block starts the reading again. Only a node that shows no new block stops it.
  const interrupted = (blocks, snapshotOf) => {
    const chronik = { ...pagedChronik, readings: 0 };
    chronik.branchUtxos = async ({ cursor }) => {
      if (!cursor) chronik.readings += 1;
      else if (chronik.readings <= blocks) throw Object.assign(new Error('Confirmed index snapshot expired'), { status: 409, code: 'stale_snapshot' });
      return {
        snapshotToken: snapshotOf(chronik.readings),
        items: cursor ? pages[2] : pages[0],
        unconfirmedItems: [],
        exhausted: Boolean(cursor),
        nextCursor: cursor ? '' : 'c1',
      };
    };
    return chronik;
  };
  const found = await inspectLotusHtlcLock({
    chronik: interrupted(9, (reading) => `snap-${reading}`),
    root,
    expectedAmountAtoms: 1_000_000n,
  }).catch((error) => assert.fail(`new blocks stop the check of a lock: ${error.message}`));
  assert.equal(found.utxo?.txid, lockTxid, 'new blocks do not hide a lock');
  const stuck = interrupted(Infinity, () => 'snap-1');
  await assert.rejects(inspectLotusHtlcLock({ chronik: stuck, root, expectedAmountAtoms: 1_000_000n }), /snapshot expired/);
  assert.equal(stuck.readings, 5);

  // 3. watchLotusHtlcSpend paginates all pages and skips a spent dust output to find the real claim preimage.
  const preimageWire = bytesToHex(new Uint8Array([0x01, 0x20, ...hexToBytes(secret.preimageHex), 0x00]));
  const spendChronik = {
    branchOutputs: async (query) => {
      if (!query.cursor) {
        return {
          snapshotToken: 's1',
          items: [
            { record: mkRec('01'.repeat(32), 0, 20_000n, { spend: { transaction: { txid: dustSpendTxid } } }) },
          ],
          unconfirmedItems: [],
          exhausted: false,
          nextCursor: 'p2',
        };
      }
      return {
        snapshotToken: 's1',
        items: [
          { record: mkRec(lockTxid, 0, 1_000_000n, { spend: { transaction: { txid: spendTxid } } }) },
        ],
        unconfirmedItems: [],
        exhausted: true,
        nextCursor: '',
      };
    },
    rawTx: async (id) => {
      if (id === dustSpendTxid) return { rawTx: '00'.repeat(40) };
      if (id === spendTxid) return { rawTx: preimageWire };
      throw new Error('404 not found');
    },
  };
  const spendRes = await watchLotusHtlcSpend({
    chronik: spendChronik,
    root,
    expectedHashLockHex: secret.hashLockHex,
  });
  assert.equal(spendRes.spent, true);
  assert.equal(spendRes.confirmed, true);
  assert.equal(spendRes.spendTxid, spendTxid);
  assert.equal(spendRes.preimageHex, secret.preimageHex);
});

test('A3a unit: foreign-chain direct txid:vout lookup works past capped /utxo and rejects wrong locking script; lock funding picks largest UTXOs ahead of dust', async () => {
  const secret = deriveSwapSecret(seedAlice, 'swap_a3a_btc_direct');
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'swap_a3a_btc_direct', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'swap_a3a_btc_direct', 'regtest');
  const htlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    refundTimeUnix: T_A,
  });
  const lockTxid = '55'.repeat(32);
  const wrongTxid = '66'.repeat(32);
  const otherScriptHex = bytesToHex(lockingScript(decodeAddress(aliceBtc.address, BTC_REGTEST).value.destination));

  const client = createForeignChainClient({
    chain: 'bitcoin',
    network: 'regtest',
    endpoint: 'https://mock-esplora.local/api',
    fetchImpl: async (url) => {
      if (url.endsWith('/blocks/tip/hash')) return new Response('aa'.repeat(32), { status: 200 });
      if (url.endsWith(`/block/${'aa'.repeat(32)}`)) {
        return Response.json({ height: 500, timestamp: MTP_SAFE, mediantime: MTP_SAFE });
      }
      if (url.endsWith(`/tx/${lockTxid}`)) {
        return Response.json({
          txid: lockTxid,
          vout: [{ value: 100_000, scriptpubkey: htlc.lockingScriptHex, scriptpubkey_address: htlc.address }],
          status: { confirmed: true, block_height: 495 },
        });
      }
      if (url.endsWith(`/tx/${wrongTxid}`)) {
        return Response.json({
          txid: wrongTxid,
          vout: [{ value: 100_000, scriptpubkey: otherScriptHex, scriptpubkey_address: aliceBtc.address }],
          status: { confirmed: true, block_height: 495 },
        });
      }
      if (url.includes('/outspend/')) return Response.json({ spent: false });
      if (url.includes('/utxo')) return Response.json([]); // simulates capped /utxo missing the lock
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const found = await client.watchHtlcLock({
    address: htlc.address,
    expectedAmountSats: 100_000n,
    txid: lockTxid,
    vout: 0,
  });
  assert.equal(found.funded, true);
  assert.equal(found.utxo.txid, lockTxid);
  assert.equal(found.utxo.confirmations, 6);

  const rejected = await client.watchHtlcLock({
    address: htlc.address,
    expectedAmountSats: 100_000n,
    txid: wrongTxid,
    vout: 0,
  });
  assert.equal(rejected.funded, false);

  // Funding selection skips 60 leading dust UTXOs and picks the large UTXO first.
  const dustInputs = Array.from({ length: 60 }, (_, i) => ({
    txid: '11'.repeat(32),
    vout: i,
    valueSats: 600n,
    confirmed: true,
  }));
  const largeUtxo = { txid: '77'.repeat(32), vout: 0, valueSats: 500_000n, confirmed: true };
  const lockTx = buildAndSignHtlcLockTx({
    chain: 'bitcoin',
    network: 'regtest',
    utxos: [...dustInputs, largeUtxo],
    htlcContract: htlc,
    amountSats: 100_000n,
    senderSecretKey: aliceBtc.secretKey,
    changeAddress: aliceBtc.address,
    feeRateSatPerVbyte: 2n,
  });
  const parsed = parseTransaction(hexToBytes(lockTx.rawTxHex), BTC_REGTEST);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.value.inputs.length, 1, 'selected single large UTXO instead of 60 dust inputs');
});

test('A3b unit: OpenSwaps.vue watches counterparty_claimed swaps and handles auto-claim results & errors', () => {
  const liveSrc = readFileSync(new URL('../src/OpenSwaps.vue', import.meta.url), 'utf8');
  assert.match(liveSrc, /counterparty_claimed/);
  assert.match(liveSrc, /Auto-claim/);
});

test('A3a/A3b unit: watchLotusHtlcSpend and foreign watchHtlcSpend reject spoofed outpoints and report spendTxRead=false on 503', async () => {
  const root = 'ab'.repeat(32);
  const otherRoot = 'cd'.repeat(32);
  const lockTxid = '11'.repeat(32);
  const otherTxid = '22'.repeat(32);
  const dustTxid = '33'.repeat(32);
  const spendTxid = '44'.repeat(32);
  const secret = deriveSwapSecret(seedAlice, 'swap_unit_spoof_and_503');
  const ZERO_TOKEN = '00'.repeat(32);

  const mkRec = (txid, outIdx, value, branchRoot, extra = {}) => ({
    txid,
    outIdx,
    flags: 0,
    value,
    hasToken: false,
    tokenId: ZERO_TOKEN,
    hasState: false,
    isBurn: false,
    branches: [branchRoot],
    paths: [[0]],
    creation: { height: 100n, txIndex: 0, txid, txhash: txid, blockId: '99'.repeat(32) },
    ...extra,
  });

  // 1. Lotus: direct lookup rejects unrelated coin (wrong root) AND dust coin (wrong value).
  const lotusChronik = {
    output: async (txid) => {
      if (txid === otherTxid) {
        return { output: mkRec(otherTxid, 0, 1_000_000n, otherRoot, { spend: { transaction: { txid: spendTxid } } }) };
      }
      if (txid === dustTxid) {
        return { output: mkRec(dustTxid, 0, 20_000n, root, { spend: { transaction: { txid: spendTxid } } }) };
      }
      if (txid === lockTxid) {
        return { output: mkRec(lockTxid, 0, 1_000_000n, root, { spend: { transaction: { txid: spendTxid } } }) };
      }
      return { output: null };
    },
    branchOutputs: async () => ({ items: [], unconfirmedItems: [], exhausted: true, nextCursor: '' }),
    rawTx: async () => {
      const err = new Error('503 Service Unavailable');
      err.status = 503;
      throw err;
    },
  };

  const wrongRootRes = await watchLotusHtlcSpend({
    chronik: lotusChronik,
    root,
    txid: otherTxid,
    vout: 0,
    expectedHashLockHex: secret.hashLockHex,
  });
  assert.equal(wrongRootRes.spent, false);

  const wrongAmountRes = await watchLotusHtlcSpend({
    chronik: lotusChronik,
    root,
    txid: dustTxid,
    vout: 0,
    expectedHashLockHex: secret.hashLockHex,
    expectedAmountAtoms: 1_000_000n,
  });
  assert.equal(wrongAmountRes.spent, false);

  // 2. Lotus: transient 503 on rawTx yields spent=true, preimageHex=null, spendTxRead=false.
  const flakyLotusRes = await watchLotusHtlcSpend({
    chronik: lotusChronik,
    root,
    txid: lockTxid,
    vout: 0,
    expectedHashLockHex: secret.hashLockHex,
    expectedAmountAtoms: 1_000_000n,
  });
  assert.equal(flakyLotusRes.spent, true);
  assert.equal(flakyLotusRes.preimageHex, null);
  assert.equal(flakyLotusRes.spendTxRead, false);

  // 3. Bitcoin Esplora: watchHtlcSpend rejects unrelated address / wrong amount and returns spendTxRead=false on 503.
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'swap_unit_spoof_btc', 'regtest');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'swap_unit_spoof_btc', 'regtest');
  const htlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    refundTimeUnix: T_A,
  });
  const otherScriptHex = bytesToHex(lockingScript(decodeAddress(aliceBtc.address, BTC_REGTEST).value.destination));

  const btcClient = createForeignChainClient({
    chain: 'bitcoin',
    network: 'regtest',
    endpoint: 'https://mock-esplora.local/api',
    fetchImpl: async (url) => {
      if (url.endsWith(`/tx/${otherTxid}/outspend/0`)) {
        return Response.json({ spent: true, txid: spendTxid, status: { confirmed: true } });
      }
      if (url.endsWith(`/tx/${otherTxid}`)) {
        return Response.json({
          txid: otherTxid,
          vout: [{ value: 100_000, scriptpubkey: otherScriptHex, scriptpubkey_address: aliceBtc.address }],
          status: { confirmed: true, block_height: 400 },
        });
      }
      if (url.endsWith(`/tx/${dustTxid}/outspend/0`)) {
        return Response.json({ spent: true, txid: spendTxid, status: { confirmed: true } });
      }
      if (url.endsWith(`/tx/${dustTxid}`)) {
        return Response.json({
          txid: dustTxid,
          vout: [{ value: 1_000, scriptpubkey: htlc.lockingScriptHex, scriptpubkey_address: htlc.address }],
          status: { confirmed: true, block_height: 400 },
        });
      }
      if (url.endsWith(`/tx/${lockTxid}/outspend/0`)) {
        return Response.json({ spent: true, txid: spendTxid, status: { confirmed: true } });
      }
      if (url.endsWith(`/tx/${lockTxid}`)) {
        return Response.json({
          txid: lockTxid,
          vout: [{ value: 100_000, scriptpubkey: htlc.lockingScriptHex, scriptpubkey_address: htlc.address }],
          status: { confirmed: true, block_height: 400 },
        });
      }
      if (url.endsWith(`/tx/${spendTxid}/hex`)) {
        return new Response('503 upstream', { status: 503 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const spoofBtcAddr = await btcClient.watchHtlcSpend({
    txid: otherTxid,
    vout: 0,
    address: htlc.address,
    expectedAmountSats: 100_000n,
    expectedHashLockHex: secret.hashLockHex,
  });
  assert.equal(spoofBtcAddr.spent, false);

  const spoofBtcAmt = await btcClient.watchHtlcSpend({
    txid: dustTxid,
    vout: 0,
    address: htlc.address,
    expectedAmountSats: 100_000n,
    expectedHashLockHex: secret.hashLockHex,
  });
  assert.equal(spoofBtcAmt.spent, false);

  const flakyBtc = await btcClient.watchHtlcSpend({
    txid: lockTxid,
    vout: 0,
    address: htlc.address,
    expectedAmountSats: 100_000n,
    expectedHashLockHex: secret.hashLockHex,
  });
  assert.equal(flakyBtc.spent, true);
  assert.equal(flakyBtc.preimageHex, null);
  assert.equal(flakyBtc.spendTxRead, false);

  // 4. inspectLotusHtlcLock without amount or txid hint picks largest output over 20,000-atom dust.
  const dustVsLockChronik = {
    status: async () => ({ indexedAnchor: { height: 110n } }),
    blocks: async () => [{ timestamp: MTP_SAFE }],
    block: async () => ({ blockInfo: { isFinal: false, timestamp: MTP_SAFE } }),
    branchUtxos: async () => ({
      snapshotToken: 's1',
      items: [
        { record: mkRec(dustTxid, 0, 20_000n, root) },
        { record: mkRec(lockTxid, 0, 1_000_000n, root) },
      ],
      unconfirmedItems: [],
      exhausted: true,
      nextCursor: '',
    }),
  };
  const largest = await inspectLotusHtlcLock({ chronik: dustVsLockChronik, root });
  assert.equal(largest.found, true);
  assert.equal(largest.utxo.txid, lockTxid);
  assert.equal(largest.utxo.valueAtoms, 1_000_000n);
});

test('A3a: a lock under another txid is found on every page of the address history, on every kind of server', async () => {
  const secret = deriveSwapSecret(seedAlice, 'swap-a3a-history');
  const [recipient, sender] = [seedBob, seedAlice].map((seed) => deriveForeignSwapKey(seed, 'bitcoin', 'default-account', 'mainnet').publicKeyHex);
  const lockTxid = '7a'.repeat(32);
  const savedTxid = '7b'.repeat(32);
  const spendTxid = '7c'.repeat(32);
  const dust = (i) => i.toString(16).padStart(64, '0');
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  for (const [chain, adapter] of [['bitcoin', 'esplora'], ['ecash', 'chronik'], ['dogecoin', 'blockbook']]) {
    const htlc = deriveHtlcContract({ chain, network: 'mainnet', hashLockHex: secret.hashLockHex, recipientPubkeyHex: recipient, senderPubkeyHex: sender, refundTimeUnix: T_A });
    const script = htlc.lockingScriptHex;
    // 60 transactions of dust are newer than the lock.
    const history = [...Array.from({ length: 60 }, (_, i) => [dust(i + 1), 1_000]), [lockTxid, 5_000_000]];
    const raw = `00${secret.preimageHex}00`;
    const entry = ([txid, value]) => adapter === 'chronik'
      ? { txid, block: { height: 9 }, outputs: [{ outputScript: script, sats: value, ...(txid === lockTxid ? { spentBy: { txid: spendTxid } } : {}) }] }
      : { txid, hex: raw, confirmations: 3, status: { confirmed: true }, vout: [{ value, scriptpubkey: script, hex: script, addresses: [], ...(txid === lockTxid ? { spent: true, spentTxId: spendTxid } : {}) }] };
    const pages = [];
    const client = createForeignChainClient({
      chain,
      network: 'mainnet',
      endpoint: 'http://server.example',
      fetchImpl: async (input) => {
        const url = new URL(input);
        const { pathname: path, searchParams } = url;
        if (path === `/tx/${savedTxid}/outspend/0`) return json({ spent: false });
        if (path === `/tx/${lockTxid}/outspend/0`) return json({ spent: true, txid: spendTxid, status: { confirmed: true } });
        if (path === `/tx/${spendTxid}/hex`) return new Response(raw);
        const tx = /\/tx\/([0-9a-f]{64})$/.exec(path)?.[1];
        if (tx === lockTxid) return json(entry(history.at(-1)));
        if (adapter === 'chronik' && path === `/raw-tx/${spendTxid}`) return json({ rawTx: raw }); // Chronik's /tx has no raw bytes
        if (tx === spendTxid) return json({ txid: tx, ...(adapter === 'chronik' ? {} : { hex: raw }), confirmations: 1, block: { height: 10 } });
        if (tx) return json({ error: `Transaction '${tx}' not found` }, adapter === 'blockbook' ? 400 : 404);
        pages.push(path + url.search);
        const size = 25;
        const after = /\/txs\/chain\/([0-9a-f]{64})$/.exec(path)?.[1];
        const from = adapter === 'esplora'
          ? (after ? history.findIndex(([id]) => id === after) + 1 : 0)
          : size * (Number(searchParams.get('page')) - (adapter === 'blockbook' ? 1 : 0));
        const list = history.slice(from, from + size).map(entry);
        if (adapter === 'esplora') return json(list);
        return json(adapter === 'chronik' ? { txs: list, numPages: 3 } : { transactions: list, totalPages: 3 });
      },
    });
    const spend = await client.watchHtlcSpend({ txid: savedTxid, vout: 0, address: htlc.address, expectedAmountSats: 5_000_000n, expectedHashLockHex: secret.hashLockHex });
    assert.equal(spend.preimageHex, secret.preimageHex, `A3a ${adapter} history: expected the secret, got ${JSON.stringify(spend)}`);
    assert.equal(spend.spendTxid, spendTxid);
    assert.ok(pages.length >= 3, `${adapter}: ${pages.join(' ')}`);
  }
});

test('A3b: every kind of server says how deep a refund is in the chain', async () => {
  const txid = '7d'.repeat(32);
  for (const [chain, adapter] of [['bitcoin', 'esplora'], ['ecash', 'chronik'], ['dogecoin', 'blockbook']]) {
    let mined = { status: { confirmed: true, block_height: 8 }, block: { height: 8 }, blockHeight: 8, confirmations: 3 };
    const client = createForeignChainClient({ chain, network: 'mainnet', endpoint: 'http://server.example', fetchImpl: async (input) => {
      const { pathname } = new URL(input);
      if (pathname.endsWith(`/tx/${txid}`)) return Response.json({ txid, ...mined });
      if (pathname === '/blocks/tip/hash') return new Response('00');
      return Response.json({ height: 10, mediantime: 9, tipHeight: 10, medianTime: 9, blockbook: { bestHeight: 10 } });
    } });
    assert.equal(await client.confirmationsOf(txid), 3, adapter);
    mined = { status: { confirmed: false }, blockHeight: -1, confirmations: 0 };
    assert.equal(await client.confirmationsOf(txid), 0, `${adapter}: it waits`);
  }
});

test('A3a: 50 payments that wait never hide the mined transactions of an address', async () => {
  const { address } = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'mainnet');
  const script = Buffer.from(lockingScript(decodeAddress(address, BTC_MAINNET).value.destination)).toString('hex');
  const entry = (id, confirmed) => ({ txid: id.toString(16).padStart(64, '0'), vin: [], vout: [{ value: 9_000, scriptpubkey: script }], status: { confirmed, block_height: confirmed ? 9 : undefined } });
  const waiting = Array.from({ length: 97 }, (_, i) => entry(i + 1, false));
  const mined = Array.from({ length: 60 }, (_, i) => entry(i + 1_001, true));
  for (const count of [0, 10, 50, 97]) {
    // As https://mempool.space/api answers: the first page has 50 transactions, those that wait first.
    const client = createForeignChainClient({ chain: 'bitcoin', endpoint: 'https://server.example', fetchImpl: async (url) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith('/utxo')) return new Response('too many', { status: 400 });
      if (/outspend/.test(pathname)) return Response.json({ spent: false });
      const [, chain, after] = /\/txs(\/chain)?(?:\/([0-9a-f]{64}))?$/.exec(pathname);
      const from = mined.findIndex(({ txid }) => txid === after) + 1;
      return Response.json(chain ? mined.slice(from, from + 25) : [...waiting.slice(0, count), ...mined].slice(0, 50));
    } });
    const coins = await client.getFundingUtxos(address, 1_000_000_000n);
    assert.equal(coins.filter((coin) => coin.confirmed).length, 60, `A3a ${count} waiting payments: a mined coin is hidden`);
  }
});

test('A3a: a Lotus lock under another txid than the saved one is found by its root and amount', async () => {
  const secret = deriveSwapSecret(seedAlice, 'swap-a3a-lotus-txid');
  const root = 'ab'.repeat(32);
  const lockTxid = '8a'.repeat(32);
  const savedTxid = '8b'.repeat(32);
  const spendTxid = '8c'.repeat(32);
  const record = (extra = {}) => ({
    txid: lockTxid, outIdx: 0, value: 1_000_000n, flags: 0, hasToken: false, tokenId: '00'.repeat(32), hasState: false,
    isBurn: false, branches: [root], paths: [[0]], creation: { height: 100n }, ...extra,
  });
  const chronik = (rec) => {
    const page = async () => ({ snapshotToken: 's', items: [{ record: rec }], unconfirmedItems: [], exhausted: true, nextCursor: '' });
    return {
      status: async () => ({ indexedAnchor: { height: 110n } }),
      blocks: async () => [{ timestamp: MTP_SAFE }],
      block: async () => ({ blockInfo: { isFinal: true, timestamp: MTP_SAFE } }),
      output: async () => { throw Object.assign(new Error('404: not found'), { status: 404 }); },
      branchUtxos: page,
      branchOutputs: page,
      rawTx: async () => ({ rawTx: `00${secret.preimageHex}00` }),
    };
  };
  const ask = { root, txid: savedTxid, vout: 0, expectedAmountAtoms: 1_000_000n };
  const found = await inspectLotusHtlcLock({ chronik: chronik(record()), ...ask });
  assert.equal(found.utxo?.txid, lockTxid, 'A3a Lotus: expected the lock at the same root');
  const none = await inspectLotusHtlcLock({ chronik: chronik(record({ value: 999_999n })), ...ask });
  assert.equal(none.found, false, 'a coin of another amount is not the lock');
  const spend = await watchLotusHtlcSpend({ chronik: chronik(record({ spend: { txid: spendTxid } })), ...ask, expectedHashLockHex: secret.hashLockHex });
  assert.equal(spend.preimageHex, secret.preimageHex);
});

test('A3b: a refund of the other side with the secret in it is a refund on every kind of server', async () => {
  const lockTxid = '3a'.repeat(32);
  const spendTxid = '4b'.repeat(32);
  const secret = deriveSwapSecret(seedAlice, 'swap_refund_with_secret');
  const lockTimeHex = Buffer.from(Uint32Array.of(T_B).buffer).toString('hex'); // little-endian, at the end of the transaction
  for (const [chain, adapter] of [['bitcoin', 'esplora'], ['ecash', 'chronik'], ['dogecoin', 'blockbook']]) {
    const { address, lockingScriptHex } = deriveHtlcContract({
      chain, hashLockHex: secret.hashLockHex, refundTimeUnix: T_B,
      recipientPubkeyHex: deriveForeignSwapKey(seedAlice, chain, 'a').publicKeyHex, senderPubkeyHex: deriveForeignSwapKey(seedBob, chain, 'b').publicKeyHex,
    });
    // One input, and one output that carries the secret.
    const rawTx = `0200000001${'00'.repeat(36)}00feffffff010000000000000000226a20${secret.preimageHex}${lockTimeHex}`;
    const client = createForeignChainClient({
      chain, adapter, endpoint: 'http://server.example',
      fetchImpl: async (url) => {
        const { pathname } = new URL(url);
        const body = pathname.endsWith('/hex') ? rawTx
          : pathname.startsWith('/raw-tx/') ? { rawTx }
            : pathname.includes('/outspend/') ? { spent: true, txid: spendTxid, status: { confirmed: true } }
              : pathname.includes(spendTxid) ? { txid: spendTxid, hex: rawTx, confirmations: 1, block: { height: 5 }, vout: [], outputs: [] }
                : { txid: lockTxid, vout: [{ value: 5000, scriptpubkey: lockingScriptHex, hex: lockingScriptHex, spent: true, spentTxId: spendTxid }], ...(adapter === 'chronik' ? { outputs: [{ sats: '5000', outputScript: lockingScriptHex, spentBy: { txid: spendTxid } }] } : {}) };
        return { ok: true, status: 200, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), json: async () => body };
      },
    });
    const lock = { txid: lockTxid, vout: 0, address, expectedAmountSats: 5000n, expectedHashLockHex: secret.hashLockHex };
    const theirs = await client.watchHtlcSpend({ ...lock, theirRefundTimeUnix: T_B });
    assert.equal(theirs.preimageHex, null, `A3b refund with the secret (${adapter}): it counts as our claim`);
    assert.deepEqual([theirs.spent, theirs.confirmed, theirs.spendTxRead], [true, true, true]);
    // A claim has no lock time from their refund time on, and in a spend of our own lock the secret always counts.
    assert.equal((await client.watchHtlcSpend({ ...lock, theirRefundTimeUnix: T_B + 1 })).preimageHex, secret.preimageHex);
    assert.equal((await client.watchHtlcSpend(lock)).preimageHex, secret.preimageHex);
  }
});

test('A3b: who started a swap is told to claim on the site, because Vase does not do it', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const at = (unix) => new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const early = { now: () => (T_B - 3600) * 1000 };
  const started = { swapId: 'a', role: 'initiator', state: 'initiator_locked', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A };
  // The user who started the swap has to claim on the site; Vase cannot know the lock of the other side.
  const untilTb = openSwapNotice([started], early);
  assert.ok(untilTb.includes(`claim them on the site where you started the swap, before ${at(T_B)} UTC`) && !/Vase finishes/.test(untilTb), `A3b who started it is told that Vase does it: ${untilTb}`);
  assert.doesNotMatch(openSwapNotice([started], { now: () => (T_B + 60) * 1000 }), /on the site/);
});

test('A3b: until the time that Vase names, it takes the claim of who started the swap', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  for (const responderChain of ['bitcoin', 'dogecoin', 'lotus']) {
    const initiatorChain = responderChain === 'lotus' ? 'bitcoin' : 'lotus';
    const swap = { swapId: 'a', role: 'initiator', state: 'initiator_locked', lockChain: initiatorChain, initiatorChain, responderChain, initiatorRefundUnix: T_A, responderRefundUnix: T_B };
    const notice = openSwapNotice([swap], { now: () => (T_B - 86_400) * 1000 });
    const named = Date.parse(`${/started the swap, before (.*?) UTC/.exec(notice)[1].replace(' ', 'T')}Z`) / 1000;
    const { initiatorClaim } = computeSwapDeadlines({ initiatorChain, responderChain, initiatorRefundTimeUnix: T_A, responderRefundTimeUnix: T_B });
    // The clock of a chain is never ahead of the clock on the wall.
    assert.ok(isSwapStepOpen(initiatorClaim, named - 1), `A3b ${responderChain}: Vase says to claim before ${named} and refuses it from ${initiatorClaim.closesAt} on`);
    assert.ok(initiatorClaim.closesAt - named < 60);
  }
});

test('A3b: when the site did not say until when, Vase names no time to claim before', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const early = { now: () => (T_B - 86_400) * 1000 };
  const silent = { swapId: 'a', role: 'initiator', state: 'initiator_locked', lockChain: 'lotus', initiatorChain: 'lotus', responderChain: 'bitcoin', initiatorRefundUnix: T_A };
  const known = { ...silent, swapId: 'b', responderRefundUnix: T_B };
  // Our own refund time (T_A) is after the time from which the other side can take their coins back.
  for (const swaps of [[silent], [known, silent], [{ ...silent, initiatorChain: undefined, responderChain: undefined }]]) {
    const notice = openSwapNotice(swaps, early);
    assert.ok(/claim them on the site .* as soon as you can: the site did not tell Vase until when/.test(notice) && !/, before \d/.test(notice), `A3b no time from the site: ${notice}`);
  }
  assert.match(openSwapNotice([known], early), /claim them on the site where you started the swap, before \d/);
});

test('A3b: who answered a swap is told to keep Vase open while the claim or the refund is still to come, whatever a server says', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const early = { now: () => (T_B - 3600) * 1000 };
  // A server of our own lock that is behind: the lock looks unspent, but Vase saw the secret.
  const seen = {
    swapId: 'a', role: 'responder', state: 'responder_locked', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A,
    publicPreimageHex: 'ab'.repeat(32), counterparty: { chain: 'lotus', refundTimeUnix: T_A },
  };
  assert.match(openSwapNotice([seen], early), /Keep it open until/, 'A3b secret seen: Vase has to claim now, and says that later is early enough');
  // Their refund is in a block, and our own lock is still there: the coins of the user wait for our refund.
  const back = { ...seen, counterpartyRefundTxid: 'cd'.repeat(32) };
  assert.match(openSwapNotice([back], early), /You have an open swap/, 'A3b our lock is still there: the refund of the user needs Vase, and Vase says nothing');
  assert.equal(openSwapNotice([{ ...back, state: 'counterparty_claimed' }], early), '', 'both are gone: nothing is left to do');
});

test('A3b: a clock that is put back never stops the reading of the account copy, nor the session of the extension', () => {
  // Without the copy this device does not know a swap that another one locked; without the session Vase locks itself.
  const access = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const DAY_MS = 86_400_000;
  const skips = new Function('force', 'cloudReconcileInFlight', 'now', 'lastCloudReconcileAt', `return ${/if \((!force && .*)\) return null;/.exec(access)[1]};`);
  assert.equal(skips(false, false, 5 * DAY_MS, 5 * DAY_MS - 1_000), true);
  assert.equal(skips(false, false, 4 * DAY_MS, 5 * DAY_MS), false, 'A3b clock put back a day: the account copy is not read for a day');
  const touches = new Function('isExtensionOrigin', 'currentMs', 'lastExtensionSessionTouchMs', 'EXTENSION_SESSION_TOUCH_THROTTLE_MS', `return ${/if \((isExtensionOrigin && .*)\) \{\n\s*lastExtensionSessionTouchMs = currentMs/.exec(access)[1]};`);
  assert.equal(touches(true, 5 * DAY_MS, 5 * DAY_MS - 1, 1_000), false);
  assert.equal(touches(true, 4 * DAY_MS, 5 * DAY_MS, 1_000), true, 'A3b clock put back a day: the session of the extension ends');
});

test('A3b: with several open swaps Vase names a time that is right for all of them', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const at = (unix) => new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const HOUR = 3600;
  const swap = (from, to, more) => ({ swapId: `${from}`, role: 'responder', state: 'responder_locked', lockChain: 'bitcoin', responderRefundUnix: from, initiatorRefundUnix: to, ...more });
  const long = swap(T_B, T_B + 96 * HOUR);
  const short = swap(T_B + 6 * HOUR, T_B + 12 * HOUR);
  const early = { now: () => (T_B - HOUR) * 1000 };
  for (const swaps of [[long, short], [short, long]]) {
    assert.ok(openSwapNotice(swaps, early).includes(`between ${at(T_B)} UTC and ${at(T_B + 12 * HOUR)} UTC`), `A3b several swaps: ${openSwapNotice(swaps, early)}`);
    assert.ok(openSwapNotice(swaps, { ...early, locked: true }).includes(`After ${at(T_B + 12 * HOUR)} UTC the other side`));
  }
  // One is due now, and the time of the other one ends first.
  assert.ok(openSwapNotice([long, short], { now: () => (T_B + HOUR) * 1000 }).includes(`After ${at(T_B + 12 * HOUR)} UTC the other side`));
  // A swap of the user's own start has no such end; one whose end is over says nothing about the others.
  const own = swap(0, 0, { role: 'initiator', state: 'initiator_locked', initiatorRefundUnix: T_B - 2 * HOUR, responderRefundUnix: T_B - 24 * HOUR });
  const over = swap(T_B - 48 * HOUR, T_B - 24 * HOUR);
  for (const swaps of [[own, short], [over, short]]) assert.ok(openSwapNotice(swaps, early).includes(`After ${at(T_B + 12 * HOUR)} UTC the other side`), openSwapNotice(swaps, early));
  assert.ok(openSwapNotice([over], early).includes(`After ${at(T_B - 24 * HOUR)} UTC the other side`));
});

test('A3b: Vase says that our coins are still locked when the other side took theirs back', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const at = (unix) => new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const early = { now: () => (T_B - 3600) * 1000 };
  const started = { swapId: 'a', role: 'initiator', state: 'initiator_locked', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A };
  // The other side took their coins back: ours still wait for the refund.
  assert.match(openSwapNotice([{ ...started, counterpartyRefundTxid: 'ab'.repeat(32), pendingClaimTxid: 'cd'.repeat(32), counterparty: { chain: 'bitcoin', refundTimeUnix: T_B } }], early),
    new RegExp(`Open and unlock it after ${at(T_A)} UTC`), 'A3b refunded by them: nothing says that our coins are still locked');
  assert.equal(openSwapNotice([{ ...started, role: 'responder', state: 'counterparty_claimed', counterpartyRefundTxid: 'ab'.repeat(32) }], early), '');
});

test('A3b: the lock screen and the approval of a claim say that an open swap needs Vase', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const access = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const prompt = /const openSwapPrompt = computed\((.*)\);\n/.exec(access)?.[1];
  assert.ok(prompt && /v-if="\(mode === 'unlock' \|\| mode === 'account-unlock'\) && openSwapPrompt"/.test(access), 'A3b lock screen: nothing says that a swap is open');
  const swap = { swapId: 'a', role: 'responder', state: 'responder_locked', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A };
  const lockScreen = (swaps, seed) => new Function('swapLedgerVersion', 'seed', 'openSwapNotice', 'listAllSwaps', `return (${prompt})();`)({ value: 0 }, { value: seed }, openSwapNotice, () => swaps);
  assert.match(lockScreen([{ ...swap, state: 'counterparty_claimed' }]), /open swap.*Unlock Vase now/);
  assert.equal(lockScreen([{ ...swap, state: 'counterparty_claimed' }], seedAlice), '');
  assert.equal(lockScreen([{ ...swap, state: 'claimed' }, { ...swap, state: 'created' }]), '');

  const at = (unix) => new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const early = { now: () => (T_B - 3600) * 1000 };
  assert.ok(openSwapNotice([swap], early).includes(`between ${at(T_B)} UTC and ${at(T_A)} UTC`), openSwapNotice([swap], early));
  assert.match(openSwapNotice([{ ...swap, role: 'initiator', state: 'initiator_locked' }], early), new RegExp(`after ${at(T_A)} UTC, and keep it open`));
  // The swap that needs Vase now comes before one that can wait.
  const claim = { ...swap, role: 'initiator', state: 'initiator_locked', pendingClaimTxid: 'ab'.repeat(32), counterparty: { chain: 'lotus', refundTimeUnix: T_B } };
  const both = openSwapNotice([swap, claim], early);
  assert.ok(/2 open swaps/.test(both) && /Keep it open until/.test(both) && both.includes(`After ${at(T_B)} UTC the other side`), both);

  const server = await startVite();
  try {
    const { default: CrossChainApproval } = await server.ssrLoadModule('/src/CrossChainApproval.vue');
    const html = await renderToString(createSSRApp(CrossChainApproval, {
      origin: 'https://padmaswap.com', kind: 'claim', role: 'initiator', chain: 'bitcoin', asset: 'BTC', amountAtoms: '100000',
      amountFormatted: '0.001 BTC', refundTimeUnix: T_B, initiatorRefundTimeUnix: T_A, responderRefundTimeUnix: T_B,
    }));
    assert.match(html, /cross-chain-claim-keep-open/, 'A3b claim approval: the user must be told to keep Vase open');
    const lockUntil = (coinSafeUntilUnix) => renderToString(createSSRApp(CrossChainApproval, {
      origin: 'https://padmaswap.com', kind: 'lock', role: 'initiator', chain: 'lotus', asset: 'XPI', amountAtoms: '1000000',
      amountFormatted: '1 XPI', refundTimeUnix: T_A, coinSafeUntilUnix,
    }));
    assert.match(await lockUntil(T_B), /You can lose these coins.*is safe in this lock only until about.*After that anyone can take it/s, 'A3b long lock: the approval must say that the coins expire');
    assert.doesNotMatch(await lockUntil(null), /You can lose these coins/);
  } finally {
    await server.close();
  }
});

test('A3b: the approval of a lock says when its coins, or those of the other side, are too few to reach the user', async () => {
  const server = await startVite();
  try {
    const { default: CrossChainApproval } = await server.ssrLoadModule('/src/CrossChainApproval.vue');
    const lock = async (refundCost, claimCost, more = {}) => (await renderToString(createSSRApp(CrossChainApproval, {
      origin: 'https://padmaswap.com', kind: 'lock', role: 'responder', chain: 'lotus', asset: 'XPI', amountAtoms: '100000000', amountFormatted: '100 XPI',
      refundTimeUnix: T_B, initiatorRefundTimeUnix: T_A, responderRefundTimeUnix: T_B, refundCost,
      counterparty: { verified: true, chain: 'bitcoin', asset: 'BTC', amountFormatted: '0.000006 BTC', claimCost },
      ...more,
    }))).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const cost = { feeFormatted: '0.0000975 BTC', never: false, isDear: false };
    const fine = await lock(cost, cost);
    assert.match(fine, /Network fee to get them, now 0\.0000975 BTC/, 'A3b approval: what the claim costs');
    assert.match(fine, /Vase takes your 0\.000006 BTC for you/);
    assert.doesNotMatch(fine, /too little|little or nothing|only once/);
    const twice = /You locked 1 XPI with the same secret already.*can take that and your 100 XPI, and you may be paid only once/;
    assert.match(await lock(cost, cost, { alreadyLocked: '1 XPI' }), twice, 'A3b approval: the lock of the other side already pays for another swap');
    assert.match(await lock(cost, cost, { alreadyLocked: '1 XPI', role: 'initiator', counterparty: null }), twice, 'A3b approval: the user who starts a swap locked coins for the same secret already');
    const slow = /You can lose these coins: XPI blocks are slow, and the clock of that chain is about 2 days behind the clock of BTC\. The other side can get their 0\.000006 BTC back before you can take back your 100 XPI, and then take yours too/;
    assert.match(await lock(cost, cost, { clockLagSeconds: 2 * 86_400 }), slow, 'A3b approval: the chain of the user is two days behind the other one');
    assert.doesNotMatch(fine, /blocks are slow/);
    for (const more of [{}, { role: 'initiator', counterparty: null }]) {
      assert.match(await lock(cost, cost, { alreadyLocked: '1 XPI', ...more }), /you may be paid only once.*took it back only now, wait an hour/, 'A3b approval: a refund of one block still counts as a lock');
    }
    const never = await lock({ ...cost, never: true }, { ...cost, never: true, isDear: true });
    assert.match(never, /You will not get these coins: 0\.000006 BTC is too little.*can take your 100 XPI, and you get nothing/, 'A3b approval: the coins of the other side never reach the user');
    assert.match(never, /You cannot take these coins back: 100 XPI is too little.*stay in the lock for ever/, 'A3a approval: the coins of the user never come back');
    assert.doesNotMatch(never, /Vase takes your/);
    const dear = await lock({ ...cost, isDear: true }, { ...cost, isDear: true });
    assert.match(dear, /To get these coins costs 0\.0000975 BTC.*you get little or nothing for your 100 XPI/, 'A3b approval: the claim costs more than the coins');
    assert.match(dear, /To take these coins back costs 0\.0000975 BTC/);
    assert.match(readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8'), /:refund-cost="connectCrossChainApproval\.refundCost \?\? null"/);
    assert.match(readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8'), /:already-locked="connectCrossChainApproval\.alreadyLocked \|\| ''"/, 'A3b approval: WalletAccess drops the warning');
    assert.match(readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8'), /:clock-lag-seconds="connectCrossChainApproval\.clockLagSeconds \?\? null"/, 'A3b approval: WalletAccess drops the warning about a slow chain');
  } finally {
    await server.close();
  }
});

test('A3b: the approval says that Vase can raise the fee of a claim or refund later', async () => {
  const server = await startVite();
  try {
    const { default: CrossChainApproval } = await server.ssrLoadModule('/src/CrossChainApproval.vue');
    for (const kind of ['lock', 'claim', 'refund']) {
      const html = await renderToString(createSSRApp(CrossChainApproval, {
        origin: 'https://padmaswap.com', kind, role: 'initiator', chain: 'bitcoin', asset: 'BTC', amountAtoms: '5000000',
        amountFormatted: '0.05 BTC', feeAtoms: '975', feeFormatted: '0.00000975 BTC', refundTimeUnix: T_B,
      }));
      assert.doesNotMatch(html, /capped/, `A3b approval of a ${kind}: the fee has no fixed limit, and Vase says that it has one`);
      assert.match(html, /raises the fee of yours without asking again: up to half of the coins, and more when the other side tries to take them, or can do that within a day/);
    }
  } finally {
    await server.close();
  }
});
