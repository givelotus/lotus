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
import { CoreProto } from '@givelotus/chronik-client';
import { swapPair } from '../src/open-swaps.js';
import { openVasePage } from './open-swaps-page.mjs';
import {
  BROWSER_CONNECT_PROTOCOL,
  CROSS_CHAIN_RPC_METHODS as SDK_CROSS_CHAIN_RPC_METHODS,
  buildBitcoinFamilyHtlcScript,
  getMultiChainAccounts,
  htlcCreateLock,
  htlcPrepareSecret,
} from '@givelotus/browser-connect';
import {
  SWAP_LEDGER_STORAGE_KEY,
  deriveForeignSwapKey,
  getSwapRecord,
  mergeSwapRecords,
  listAllSwaps,
  listPendingSwaps,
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
import { FOREIGN_TX_SPECS, computeFixedForeignFeeSteps } from '../src/swap-policy.js';
import * as swapSender from '../src/swap-sender.js';
import {
  CROSS_CHAIN_RPC_METHODS,
  CROSS_CHAIN_UNSUPPORTED_CODE,
  CROSS_CHAIN_UNSUPPORTED_ERROR,
  handleCrossChainRpcRequest,
  isCrossChainRpcMethod,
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

const txidBytes = (txid) => hexToBytes(txid).reverse();

/** What a Chronik server sends for this path: binary, like every real one, from the JSON that a test writes down. */
function chronikAnswer(path, json) {
  const make = (type, value) => ({ ...CoreProto[type].decode(new Uint8Array(0)), ...value });
  const coin = (txid, outIdx) => make('OutPoint', { txid: txidBytes(txid), outIdx });
  const tx = ({ txid, block, inputs = [], outputs = [] }) => make('Tx', {
    txid: txidBytes(txid),
    block: block ? make('BlockMetadata', { height: block.height }) : undefined,
    inputs: inputs.map(({ prevOut }) => make('TxInput', { prevOut: coin(prevOut.txid, prevOut.outIdx) })),
    outputs: outputs.map(({ sats, outputScript, spentBy }) => make('TxOutput', {
      sats: BigInt(sats), outputScript: hexToBytes(outputScript), spentBy: spentBy ? make('SpentBy', { txid: txidBytes(spentBy.txid) }) : undefined,
    })),
  });
  const [type, value] =
    path.endsWith('/history') ? ['TxHistoryPage', { txs: json.txs.map(tx), numPages: json.numPages, numTxs: json.txs.length }]
      : path.endsWith('/utxos') ? ['ScriptUtxos', { utxos: json.utxos.map((u) => make('ScriptUtxo', { outpoint: coin(u.outpoint.txid, u.outpoint.outIdx), sats: BigInt(u.sats), blockHeight: u.blockHeight })) }]
        : path.startsWith('/raw-tx/') ? ['RawTx', { rawTx: hexToBytes(json.rawTx) }]
          : path.startsWith('/tx/') ? ['Tx', tx(json)]
            : path === '/broadcast-tx' ? ['BroadcastTxResponse', { txid: txidBytes(json.txid) }]
              : path === '/blockchain-info' ? ['BlockchainInfo', { tipHeight: json.tipHeight }]
                : ['Block', { blockInfo: make('BlockInfo', { timestamp: BigInt(json.medianTime ?? 0) }) }];
  return new Response(CoreProto[type].encode(make(type, value)).finish());
}

const seedAlice = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const seedBob = Uint8Array.from({ length: 32 }, (_, i) => i + 101);
const T_B = 1_900_000_000;
const T_A = 1_900_086_400; // 24h after T_B (well above 4h minimum margin)
const MTP_SAFE = T_B - 20_000; // well before responderLock (T_B - 8400) and initiatorClaim (T_B - 4200)
const DUMMY_TXID = '11'.repeat(32);
/** Test-only deterministic secret/hash pair for pure HTLC crypto & adapter fixtures. */
function makeTestSecret(seed, label) {
  const preimage = sha256(new Uint8Array([...seed, ...new TextEncoder().encode(`:${label}`)]));
  return { preimageHex: bytesToHex(preimage), hashLockHex: bytesToHex(sha256(preimage)) };
}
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
    const secret = makeTestSecret(seedAlice, swapId);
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

    // A wrong fee page costs at most the highest fee of the chain.
    const value = c.amountSats * 1_000n;
    const high = { chain: c.chain, txKind: 'claim', spentValueSats: value, feeRateSatPerVbyte: 10n ** 12n };
    assert.ok(computeForeignHtlcFee(high).feeSats <= resolveForeignChain(c.chain).maxFeeSats);
    const feeSats = value - resolveForeignChain(c.chain).dustSats;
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

    // Every fixed fee step is for the real size: a step that is too small for it is one that no node takes.
    const spec = FOREIGN_TX_SPECS[c.chain];
    for (const [txKind, build, size] of [['claim', buildAndSignHtlcClaimTx, spec.claimVbytes], ['refund', buildAndSignHtlcRefundTx, spec.refundVbytes]]) {
      const raw = build({
        chain: c.chain, utxo: { txid: lockTx.txid, vout: 0, valueSats: value }, htlcScript: htlc.redeemScript, preimageHex: secret.preimageHex, refundTimeUnix: T_B,
        recipientSecretKey: bob.secretKey, senderSecretKey: alice.secretKey, destinationAddress: bob.address, feeSats: c.feeSats,
      }).rawTxHex;
      const { value: tx } = parseTransaction(hexToBytes(raw), c.descriptor);
      const bare = serializeTransaction({ ...tx, inputs: tx.inputs.map((input) => ({ ...input, witness: undefined })) }, c.descriptor).value.length;
      const vbytes = BigInt(Math.ceil((3 * bare + raw.length / 2) / 4));
      assert.ok(size >= vbytes && size <= vbytes + 4n, `a ${c.chain} ${txKind} has ${vbytes} vB, and its fee is for ${size}`);
      // The smallest lock that Vase does not call lost, and one sat less.
      const least = size * spec.minRelaySatPerByte + spec.dustSats;
      const steps = (coinValueSats) => computeFixedForeignFeeSteps({ chain: c.chain, txKind, coinValueSats });
      assert.equal(steps(least).never, false);
      assert.equal(steps(least - 1n).never, true);
      const { steps: all } = steps(value);
      assert.ok(all.length >= 2 && all.every(({ feeAtoms }) => feeAtoms <= value / 2n));
    }
  }
});

test('A3a: coins that a server refuses to list, or lists only in part, come from the address history, on every kind of server', async () => {
  const [big, spent, hidden, spender, listed] = ['a1', 'a2', 'a3', 'a4', 'a5'].map((byte) => byte.repeat(32));
  for (const [chain, adapter] of [['bitcoin', 'esplora'], ['dogecoin', 'blockbook']]) { // Chronik lists every coin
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
      return { txid: tx.txid, vin: [{ txid: tx.spends }], vout: [{ value: String(value), hex: tx.pays, ...(isHidden ? { spentTxId: spender } : {}) }], blockHeight: 5, confirmations: 3 };
    };
    for (const isRefused of [true, false]) {
      const client = createForeignChainClient({ chain, adapter, endpoint: 'https://server.example', fetchImpl: async (url) => {
        const { pathname } = new URL(url);
        if (/utxos?(\/|$)/.test(pathname)) return isRefused ? new Response('too many', { status: 400 }) : Response.json([{ txid: listed, vout: 0, value: 600, sats: 600, status: { confirmed: true } }]);
        const outspend = /tx\/([0-9a-f]{64})\/outspend/.exec(pathname);
        if (outspend) return Response.json(outspend[1] === hidden ? { spent: true, txid: spender, status: { confirmed: false } } : { spent: false });
        const tx = /tx\/([0-9a-f]{64})$/.exec(pathname);
        if (tx) return Response.json(answerFor(history.find(({ txid }) => txid === tx[1])));
        if (/\/txs\/chain\//.test(pathname)) return Response.json([]);
        const txs = history.map(answerFor);
        return Response.json(chain === 'bitcoin' ? txs : { transactions: txs, totalPages: 1 });
      } });
      const coins = await client.getFundingUtxos(address, 1_500_000_000n);
      const expected = isRefused ? [big, listed] : [listed, big];
      assert.deepEqual(coins.map((coin) => coin.txid).sort(), expected.sort(), `A3a many coins on ${chain}: the coins of the user are not found`);
      assert.ok(coins.every((coin) => coin.confirmed && coin.vout === 0));
    }
  }
});

test('injectable foreign-chain HTTP adapters cover BTC Esplora, BCH/XEC Chronik, and DOGE Blockbook with tip MTP and confirmations', async () => {
  const secret = makeTestSecret(seedAlice, 'watch_1');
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
    adapter: 'chronik',
    fetchImpl: async (url, init = {}) => {
      if (url.includes(`/script/p2sh/${bchHtlc.scriptHashHex}/utxos`)) {
        return chronikAnswer('/utxos', { utxos: [{ outpoint: { txid: DUMMY_TXID, outIdx: 1 }, sats: '75000', blockHeight: 900000 }] });
      }
      if (url.endsWith('/broadcast-tx') && init.method === 'POST') {
        assert.equal(bytesToHex(CoreProto.BroadcastTxRequest.decode(init.body).rawTx), 'deadbeef');
        return chronikAnswer('/broadcast-tx', { txid: '22'.repeat(32) });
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
    adapter: 'blockbook',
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

test('a lock and a refund ignore every server, network, fee and address that the page names, and nothing is sent without the approval', async () => {
  const storage = memoryStorage();
  const origin = 'https://padmaswap.com';
  const alice = deriveForeignSwapKey(seedAlice, 'bitcoin', 'default-account', 'regtest');
  const bob = deriveForeignSwapKey(seedBob, 'bitcoin', 'default-account', 'regtest');
  const attacker = deriveForeignSwapKey(Uint8Array.from({ length: 32 }, (_, i) => i + 200), 'bitcoin', 'attacker', 'regtest');
  const scriptOf = (address) => bytesToHex(lockingScript(decodeAddress(address, BTC_REGTEST).value.destination));
  const server = DEFAULT_FOREIGN_ENDPOINTS.bitcoin.regtest;
  const asked = [];
  const sent = new Map();
  let mtp = MTP_SAFE;
  const fetchImpl = async (url, init = {}) => {
    asked.push(url);
    const path = url.slice(server.length);
    if (path === '/blocks/tip/hash') return new Response('cc'.repeat(32));
    if (path.startsWith('/block/')) return Response.json({ height: 200, timestamp: mtp + 600, mediantime: mtp });
    if (path === '/fee-estimates') return Response.json({ 1: 5, 3: 4, 6: 3 });
    if (path === '/tx' && init.method === 'POST') {
      const txid = txidOf(init.body);
      sent.set(txid, init.body);
      return new Response(txid);
    }
    if (/\/outspend\//.test(path)) return Response.json({ spent: false });
    if (path === `/address/${alice.address}/utxo`) {
      return Response.json([{ txid: DUMMY_TXID, vout: 0, value: 500_000, status: { confirmed: true, block_height: 150 } }]);
    }
    const txid = /^\/tx\/([0-9a-f]{64})$/.exec(path)?.[1];
    if (sent.has(txid)) {
      const { outputs } = parseTransaction(hexToBytes(sent.get(txid)), BTC_REGTEST).value;
      return Response.json({ txid, vout: outputs.map((o) => ({ value: Number(o.value), scriptpubkey: bytesToHex(o.scriptPubKey) })), status: { confirmed: true, block_height: 190 } });
    }
    return new Response('not found', { status: 404 });
  };
  const approvals = [];
  const opts = {
    getSeed: () => seedAlice, network: 'regtest', storage, fetchImpl, now: () => mtp * 1000,
    approve: async (details) => { approvals.push(details); return { approved: true }; },
  };
  const call = (method, params, more = {}) =>
    handleCrossChainRpcRequest({ protocol: BROWSER_CONNECT_PROTOCOL, id: 'r', method, params }, { verifiedOrigin: origin }, { ...opts, ...more });
  const session = makeSdkSession(opts, origin);

  const accounts = await getMultiChainAccounts(session, { chains: ['lotus', 'bitcoin'] });
  assert.equal(accounts.find((a) => a.chain === 'bitcoin').publicKeyHex, alice.publicKeyHex);
  assert.equal(accounts.find((a) => a.chain === 'bitcoin').address, alice.address);
  const evm = await call('lotus_htlcCreateLock', { terms: { swapId: 'sw_evm', chain: 'evm', hashLockHex: 'aa'.repeat(32), amountAtoms: '100', refundTimeUnix: T_B } });
  assert.deepEqual([evm.error.code, evm.error.rpcCode], [CROSS_CHAIN_UNSUPPORTED_ERROR, CROSS_CHAIN_UNSUPPORTED_CODE]);
  assert.equal((await call('lotus_htlcPrepareSecret', { swapId: 'chosen_by_the_page', chain: 'bitcoin' })).error.code, 'invalid_request');

  const prep = await htlcPrepareSecret(session, { chain: 'bitcoin' });
  assert.match(prep.swapId, /^swap_[0-9a-f]{32}$/);
  assert.equal('preimageHex' in prep || 'preimage' in prep, false);
  const poison = { endpoint: 'http://evil-attacker.invalid:9999', adapter: 'blockbook', network: 'mainnet', feeSats: 350_000 };
  const terms = {
    swapId: prep.swapId, chain: 'bitcoin', hashLockHex: prep.hashLockHex, amountAtoms: '100000', refundTimeUnix: T_A,
    senderPubkeyHex: alice.publicKeyHex, recipientPubkeyHex: bob.publicKeyHex,
    responderChain: 'bitcoincash', responderRefundTimeUnix: T_B, counterpartyAmountAtoms: '1000000', counterpartySenderPubkeyHex: bob.publicKeyHex,
  };
  for (const approve of [undefined, async () => ({ approved: false })]) {
    assert.equal((await call('lotus_htlcCreateLock', { terms }, { approve })).error.code, 'user_rejected');
  }
  assert.equal(sent.size, 0, 'nothing is sent when the user did not approve');

  const lock = await call('lotus_htlcCreateLock', { ...poison, terms: { ...terms, ...poison } });
  assert.ok('result' in lock, JSON.stringify(lock));
  assert.equal(lock.result.claimBeforeUnix, T_B - 6 * 3600, 'the page learns until when Vase claims');
  assert.deepEqual([approvals[0].kind, approvals[0].amountAtoms, approvals[0].refundTimeUnix], ['lock', '100000', T_A]);
  const paid = (txid, inputSats) => {
    const { outputs } = parseTransaction(hexToBytes(sent.get(txid)), BTC_REGTEST).value;
    return { fee: inputSats - outputs.reduce((sum, o) => sum + o.value, 0n), scripts: outputs.map((o) => bytesToHex(o.scriptPubKey)) };
  };
  const { fee } = paid(lock.result.txid, 500_000n);
  assert.ok(fee > 0n && fee <= 10_000n, `the fee is that of the wallet, got ${fee}`);
  const asks = approvals.length;
  const again = { ...terms, senderAddress: alice.address, recipientAddress: bob.address };
  assert.equal((await htlcCreateLock(session, { terms: again })).lockId, lock.result.lockId, 'who asks again gets the same lock');
  assert.deepEqual([approvals.length, sent.size], [asks, 1], 'and nothing is asked or sent for it');
  await assert.rejects(htlcCreateLock(session, { terms: { ...again, amountAtoms: '100001' } }), /already been used/i);

  const refundParams = { swapId: prep.swapId, chain: 'bitcoin', lockId: lock.result.lockId, refundAddress: attacker.address, ...poison };
  assert.ok((await call('lotus_htlcRefund', refundParams)).error, 'a refund before its time is refused');
  assert.equal(sent.size, 1);
  mtp = T_A + 60;
  const refund = await call('lotus_htlcRefund', refundParams);
  assert.ok('result' in refund, JSON.stringify(refund));
  const back = paid(refund.result.txid, 100_000n);
  assert.deepEqual(back.scripts, [scriptOf(alice.address)], 'a refund pays only the wallet of the user');
  assert.ok(back.fee > 0n && back.fee <= 10_000n, `the fee is that of the wallet, got ${back.fee}`);

  assert.ok(asked.every((url) => url.startsWith(server)), `a server of the page was asked: ${asked.filter((url) => !url.startsWith(server))}`);
  assert.equal((await call('lotus_getMultiChainAccounts', {}, { getSeed: () => null })).error.code, 'wallet_locked');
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
  const secret = makeTestSecret(seedAlice, 'sync_swap_1');

  mergeSwapRecords(
    [{
      v: 2,
      role: 'initiator',
      swapId: 'sync_swap_1',
      hashLockHex: secret.hashLockHex,
      preimageHex: secret.preimageHex, // MUST be stripped!
      network: 'mainnet',
      ownChain: 'bitcoin',
      theirChain: 'lotus',
      ownLockAddress: 'bc1qexamplehtlc',
      ownRefundUnix: T_A,
      theirRefundUnix: T_B,
      lockTxid: '12'.repeat(32),
      lockInputs: [],
      refundTxs: [],
      claimTxs: [],
      createdAtMs: 10_000,
      evmRecipientAddress: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
    }],
    { storage: storageA },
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
  assert.equal(restored[0].ownChain, 'bitcoin');

  mergeSwapRecords([{ ...restored[0], settledAtMs: 20_000 }], { storage: storageB });
  await applyVasePairingBundleData(checkpoint, seedAlice, parsed, storageB);
  assert.equal(listAllSwaps({ storage: storageB })[0].settledAtMs, 20_000);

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
  const hash0 = 'ab'.repeat(32);
  const counterparty = {
    chain: 'lotus', hashLockHex: hash0, amountAtoms: '1000000', refundTimeUnix: T_B,
    senderPubkeyHex: `02${'11'.repeat(32)}`, recipientPubkeyHex: `02${'22'.repeat(32)}`, txid: '33'.repeat(32), vout: 0,
  };
  const storage = memoryStorage();
  const swap = (i, settledAtMs) => {
    const hash = i === 0 ? hash0 : i.toString(16).padStart(64, '0');
    return {
      v: 2, role: 'initiator', swapId: `swap_${i}`, hashLockHex: hash, ownChain: 'bitcoin', theirChain: 'lotus',
      ownRefundUnix: T_A, theirRefundUnix: T_B, lockTxid: '44'.repeat(32), createdAtMs: i + 1,
      theirTerms: { ...counterparty, hashLockHex: hash, preimageHex: '55'.repeat(32) },
      theirLocks: [{ ...counterparty, hashLockHex: hash, preimageHex: '55'.repeat(32) }],
      ownLockAddress: 'x'.repeat(300),
      ...(settledAtMs ? { settledAtMs } : {}),
    };
  };
  const ledger = { [hash0]: swap(0, null) };
  for (let i = 1; i < 1_000; i += 1) {
    const row = swap(i, i + 10);
    ledger[row.hashLockHex] = row;
  }
  storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify(ledger));

  const bytes = buildVaseStateBundleBytes({ checkpoint, ...collectLocalWalletState(checkpoint, storage), walletName: '€'.repeat(64) });
  assert.ok(bytes.byteLength <= 256 * 1024 - 16, 'the copy fits in the encrypted envelope');
  assert.ok(!new TextDecoder().decode(bytes).includes('55'.repeat(32)), 'no secret in the copy');
  const parsed = parseVaseStateBundleBytes(bytes, checkpoint);
  assert.equal(parsed.walletName, '€'.repeat(64));
  assert.equal(parsed.pendingSwaps[0].swapId, 'swap_0', 'A3b copy: the swap with locked money comes first');
  assert.equal(parsed.pendingSwaps[1].swapId, 'swap_999', 'A3b copy: the newest swap is missing');
  assert.ok(parsed.pendingSwaps.length > 100, `${parsed.pendingSwaps.length} swaps`);
  assert.deepEqual(parsed.pendingSwaps[0].theirLocks[0], counterparty);

  // An older Vase on another device sends the swap back without the other side's lock.
  const { theirTerms: _t, theirLocks: _l, ...older } = parsed.pendingSwaps[0];
  await applyVasePairingBundleData(checkpoint, seedAlice, { ...parsed, pendingSwaps: [{ ...older, ownLockSeenAtMs: 5 }] }, storage);
  const kept = getSwapRecord(hash0, { storage });
  assert.equal(kept.ownLockSeenAtMs, 5);
  assert.equal(kept.theirLocks?.[0]?.txid, counterparty.txid, 'A3b older copy: the terms of the other side\'s lock were erased');
});

test('A3a: when two device copies meet, every lock and waiting claim stays and "finished" never wins over an open lock', () => {
  const storage = memoryStorage();
  const hash = 'ab'.repeat(32);
  const base = {
    v: 2, role: 'initiator', swapId: 'two_locks', hashLockHex: hash,
    ownChain: 'lotus', theirChain: 'bitcoin', ownRefundUnix: T_A, theirRefundUnix: T_B,
    lockTxid: 'cd'.repeat(32), createdAtMs: 1_000, refundTxs: [],
  };
  const lockA = { chain: 'bitcoin', hashLockHex: hash, amountAtoms: '200000', refundTimeUnix: T_B, senderPubkeyHex: `02${'11'.repeat(32)}`, recipientPubkeyHex: `02${'22'.repeat(32)}`, txid: 'aa'.repeat(32), vout: 0 };
  const lockB = { ...lockA, amountAtoms: '3000', txid: 'bb'.repeat(32) };
  mergeSwapRecords([{
    ...base,
    theirTerms: lockA,
    theirLockOutpoint: { txid: lockA.txid, vout: 0 },
    theirLocks: [lockA],
    claimTxs: [{ txid: '1a'.repeat(32), rawTxHex: '0200', feeAtoms: '300', lockTxid: lockA.txid, lockVout: 0 }],
    secretShownAtMs: 1_500,
    secretLeftAtMs: 1_400,
  }], { storage });
  // Another device knows only lock B and calls the swap settled/claimDeep without knowing lock A or secretLeftAtMs.
  mergeSwapRecords([{
    ...base,
    theirTerms: lockB,
    theirLockOutpoint: { txid: lockB.txid, vout: 0 },
    theirLocks: [{ ...lockB, spentDeepAtMs: 1_900, claimedDeep: true }],
    claimTxs: [{ txid: '1b'.repeat(32), rawTxHex: '0201', feeAtoms: '300', lockTxid: lockB.txid, lockVout: 0 }],
    claimDeepAtMs: 1_900,
    settledAtMs: 2_000,
    secretShownAtMs: null,
    secretLeftAtMs: null,
  }], { storage });
  const merged = getSwapRecord(hash, { storage });
  assert.deepEqual(merged.theirLocks.map((l) => l.txid).sort(), [lockA.txid, lockB.txid], 'A3a merge: joining copies forgot one of the locks');
  assert.equal(merged.secretShownAtMs, 1_500, 'A3a merge: offline copy undid secretShownAtMs');
  assert.equal(merged.secretLeftAtMs, 1_400, 'A3a merge: offline copy undid secretLeftAtMs');
  assert.equal(merged.settledAtMs, null, 'A3a merge: "finished" from one copy won over an open lock in the other');
  assert.equal(merged.claimDeepAtMs, null, 'A3a merge: "claim deep" from one copy won over a waiting claim in the other');
});

test('A3b: a swap reaches the account although the approval window closes at once', async () => {
  // Runs the real session of the window and the real sync code of WalletAccess.vue; only the account server is a stub.
  const src = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const from = src.indexOf('function clearSessionAccountSync(');
  const flush = src.indexOf('async function flushAccountStateSync(');
  const code = `${src.slice(from, src.indexOf('\nlet lastCloudReconcileAt', from))}\n${src.slice(flush, src.indexOf('\nconst localPwCurrent', flush))}`;
  let copies = 0;
  let open = [{ v: 2, hashLockHex: 'aa'.repeat(32), ownChain: 'bitcoin', theirChain: 'lotus' }];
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
  open = [];
  main.onStorage({ key: SWAP_LEDGER_STORAGE_KEY });
  await new Promise((r) => setTimeout(r, 1_800));
  assert.equal(copies, 2, 'nothing is locked');
  assert.match(src, /\.finally\(sendOpenSwaps\)/, 'and so does the next time the wallet is opened');
  assert.equal(src.match(/await sendPendingAccountState\(\);/g)?.length, 2, 'both ways to switch wallets send it before they leave');
});

test('A3b: Vase shows which wallet to open, next to a failure of its own', async () => {
  const vase = openVasePage({
    seed: seedAlice, lotusWallet: Promise.resolve({}),
    listAllSwaps: () => [{ v: 2, role: 'initiator', swapId: 'a', hashLockHex: 'aa'.repeat(32), lockTxid: 'cd'.repeat(32), ownChain: 'bitcoin', theirChain: 'lotus', ownRefundUnix: T_A, theirRefundUnix: T_B }],
    rpc: { refundExpiredSwaps: async () => ({ refunded: [], errors: [
      { swapId: 'a', chain: 'bitcoin', action: 'claim', message: 'server down' },
      { swapId: 'b', chain: 'bitcoin', action: 'open', message: 'Open your wallet "Savings".' },
    ] }) },
  });
  await vase.minutes(2);
  assert.equal(vase.problem(), 'Open your wallet "Savings". Auto-claim waiting for bitcoin swap (server down). Vase will try again automatically.', 'A3b shown: the wallet to open');
});

test('WalletAccess wires CrossChainApproval modal', async () => {
  const accessSrc = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  assert.match(accessSrc, /crossChain:\s*\{[\s\S]*?approve:\s*requestCrossChainApproval/);
  assert.match(accessSrc, /<CrossChainApproval\b/);
  // What the approval warns about has to reach it.
  for (const prop of ['refund-cost', 'is-too-short', 'claims-by-itself', 'coin-safe-until-unix', 'open-vase-before-unix']) {
    assert.match(accessSrc, new RegExp(`:${prop}="connectCrossChainApproval\\.`), `WalletAccess drops ${prop}`);
  }
});

test('B3: refundExpiredSwaps auto-refunds expired v2 parcels, uses configured endpoints, surfaces errors, and leaves pre-update records untouched', async () => {
  const rpcMod = await import('../src/cross-chain-rpc.js');
  assert.equal(typeof rpcMod.refundExpiredSwaps, 'function', 'refundExpiredSwaps must be exported');

  const storage = memoryStorage();
  const customEndpoint = 'http://127.0.0.1:49999/custom-esplora';
  const requestedUrls = [];
  const broadcasts = new Map();

  const initSwapId = 'swap_b3_initiator_only';
  const failingSwapId = 'swap_b3_failing_endpoint';

  const aliceInitKey = deriveForeignSwapKey(seedAlice, 'bitcoin', initSwapId, 'regtest');
  const bobInitCounterparty = deriveForeignSwapKey(seedBob, 'bitcoin', initSwapId, 'regtest');
  const initSecret = makeTestSecret(seedAlice, initSwapId);
  const initHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: initSecret.hashLockHex,
    recipientPubkeyHex: bobInitCounterparty.publicKeyHex,
    senderPubkeyHex: aliceInitKey.publicKeyHex,
    refundTimeUnix: T_A,
  });
  const initRefund = buildAndSignHtlcRefundTx({
    chain: 'bitcoin',
    network: 'regtest',
    utxo: { txid: 'a1'.repeat(32), vout: 0, valueSats: 100_000n },
    htlcScript: initHtlc.redeemScript,
    refundTimeUnix: T_A,
    senderSecretKey: aliceInitKey.secretKey,
    destinationAddress: aliceInitKey.address,
    feeSats: 1_000n,
  });

  const aliceFailKey = deriveForeignSwapKey(seedAlice, 'bitcoin', failingSwapId, 'regtest');
  const bobFailCounterparty = deriveForeignSwapKey(seedBob, 'bitcoin', failingSwapId, 'regtest');
  const failSecret = makeTestSecret(seedAlice, failingSwapId);
  const failHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'regtest',
    hashLockHex: failSecret.hashLockHex,
    recipientPubkeyHex: bobFailCounterparty.publicKeyHex,
    senderPubkeyHex: aliceFailKey.publicKeyHex,
    refundTimeUnix: T_A,
  });
  const failRefund = buildAndSignHtlcRefundTx({
    chain: 'bitcoin',
    network: 'regtest',
    utxo: { txid: 'c3'.repeat(32), vout: 0, valueSats: 100_000n },
    htlcScript: failHtlc.redeemScript,
    refundTimeUnix: T_A,
    senderSecretKey: aliceFailKey.secretKey,
    destinationAddress: aliceFailKey.address,
    feeSats: 1_000n,
  });

  const preUpdateRecord = {
    swapId: 'swap_b3_pre_update',
    role: 'responder',
    foreignChain: 'bitcoin',
    lockChain: 'bitcoin',
    network: 'regtest',
    hashLockHex: 'b2'.repeat(32),
    lockTxid: 'b2'.repeat(32),
    lockVout: 0,
    amountAtoms: '100000',
    initiatorRefundUnix: T_A,
    responderRefundUnix: T_B,
    state: 'responder_locked',
  };
  storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify({ [preUpdateRecord.swapId]: preUpdateRecord }));

  mergeSwapRecords(
    [
      {
        v: 2,
        role: 'initiator',
        swapId: initSwapId,
        hashLockHex: initSecret.hashLockHex,
        network: 'regtest',
        createdAtMs: 1_000,
        ownChain: 'bitcoin',
        theirChain: 'lotus',
        ownAmountAtoms: '100000',
        ownRefundUnix: T_A,
        ownSenderPubkeyHex: aliceInitKey.publicKeyHex,
        ownRecipientPubkeyHex: bobInitCounterparty.publicKeyHex,
        ownLockAddress: initHtlc.address,
        ownPayoutAddress: aliceInitKey.address,
        lockTxid: 'a1'.repeat(32),
        lockVout: 0,
        lockInputs: [],
        refundTxs: [{ txid: initRefund.txid, rawTxHex: initRefund.rawTxHex, feeAtoms: '1000', lockTxid: 'a1'.repeat(32) }],
        claimTxs: [],
      },
      {
        v: 2,
        role: 'initiator',
        swapId: failingSwapId,
        hashLockHex: failSecret.hashLockHex,
        network: 'regtest',
        createdAtMs: 2_000,
        ownChain: 'bitcoin',
        theirChain: 'lotus',
        ownAmountAtoms: '100000',
        ownRefundUnix: T_A,
        ownSenderPubkeyHex: aliceFailKey.publicKeyHex,
        ownRecipientPubkeyHex: bobFailCounterparty.publicKeyHex,
        ownLockAddress: failHtlc.address,
        ownPayoutAddress: aliceFailKey.address,
        lockTxid: 'c3'.repeat(32),
        lockVout: 0,
        lockInputs: [],
        refundTxs: [{ txid: failRefund.txid, rawTxHex: failRefund.rawTxHex, feeAtoms: '1000', lockTxid: 'c3'.repeat(32) }],
        claimTxs: [],
      },
    ],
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
    if (u.includes(`/address/${initHtlc.address}/utxo`)) {
      const utxos = spentOutpoints.has(`${'a1'.repeat(32)}:0`)
        ? []
        : [{ txid: 'a1'.repeat(32), vout: 0, value: 100_000, status: { confirmed: true, block_height: 190 } }];
      return new Response(JSON.stringify(utxos), { status: 200 });
    }
    if (u.includes(`/address/${failHtlc.address}/`) || u.includes(`/tx/${'c3'.repeat(32)}`)) {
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
    const outspendMatch = /\/tx\/([0-9a-f]{64})\/outspend\/(\d+)$/.exec(u);
    if (outspendMatch) {
      const spendTxid = spentOutpoints.get(`${outspendMatch[1]}:${outspendMatch[2]}`);
      return new Response(JSON.stringify(spendTxid ? { spent: true, txid: spendTxid } : { spent: false }), { status: 200 });
    }
    if (u.endsWith('/tx') && init.method === 'POST') {
      const rawHex = String(init.body);
      if (rawHex === failRefund.rawTxHex) return new Response('upstream esplora unavailable', { status: 503 });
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

  const result = await rpcMod.refundExpiredSwaps({
    seed: seedAlice,
    network: 'regtest',
    storage,
    endpoints: { bitcoin: { regtest: customEndpoint } },
    fetchImpl,
  });

  assert.equal(result.refunded.length, 1, `Expected 1 refunded v2 parcel, got ${JSON.stringify(result)}`);
  assert.equal(result.refunded[0].swapId, initSwapId);
  assert.ok(broadcasts.has(result.refunded[0].txid));

  // Configured custom endpoint was used (NOT DEFAULT_FOREIGN_ENDPOINTS)
  assert.ok(requestedUrls.length > 0);
  assert.ok(
    requestedUrls.every((u) => u.startsWith(customEndpoint)),
    `All requests must use configured endpoint ${customEndpoint}, saw: ${requestedUrls.join(', ')}`,
  );

  // Failing swap error was surfaced (NEVER swallowed), and failing swap stays pending for retry
  assert.ok(result.errors.some((e) => e.swapId === failingSwapId && /503|HTTP/i.test(e.message)));
  assert.equal(getSwapRecord(failSecret.hashLockHex, { storage }).settledAtMs, null);
  assert.notEqual(swapPair(getSwapRecord(initSecret.hashLockHex, { storage })), '', 'the next check looks at it again');
  // Pre-update record was skipped and left stored untouched.
  assert.deepEqual(JSON.parse(storage.getItem(SWAP_LEDGER_STORAGE_KEY))[preUpdateRecord.swapId], preUpdateRecord);
});

test('A3b: right after the unlock, on every page and before any server answers, Vase says that a swap is open and checks it', async () => {
  const swap = { v: 2, role: 'initiator', swapId: 'a', hashLockHex: 'aa'.repeat(32), lockTxid: 'cd'.repeat(32), ownChain: 'dogecoin', theirChain: 'bitcoin', ownRefundUnix: T_A, theirRefundUnix: T_B, secretShownAtMs: 1 };
  const vase = openVasePage({
    seed: seedAlice, lotusWallet: new Promise(() => {}), listAllSwaps: () => [swap, { ...swap, swapId: 'b', hashLockHex: 'bb'.repeat(32), ownChain: 'lotus' }], lockMinutes: 15,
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
    storage.setItem(SWAP_LEDGER_STORAGE_KEY, JSON.stringify({ [swap.hashLockHex]: swap }));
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
  const swap = { v: 2, role: 'initiator', swapId: 'a', hashLockHex: 'aa'.repeat(32), lockTxid: 'cd'.repeat(32), ownChain: 'bitcoin', theirChain: 'lotus', ownRefundUnix: 4_000_000_000, theirRefundUnix: 3_999_900_000 };
  for (const isOpenerFlow of [true, false]) {
    assert.equal(closes([{ ...swap, secretShownAtMs: 1 }], isOpenerFlow), false, 'A3b window of a site: it closed itself with our claim not in a block');
    assert.equal(closes([{ ...swap, claimDeepAtMs: 1 }], isOpenerFlow), true, 'nothing is due yet');
    assert.equal(closes([], isOpenerFlow), true);
  }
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
  const secret = makeTestSecret(seedAlice, 'swap_a3a_unit_pagination');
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
  const secret = makeTestSecret(seedAlice, 'swap_a3a_btc_direct');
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

test('A3b unit: pre-update swaps are not checked, and v2 parcels include every lock chain in swapPair', () => {
  for (const state of ['initiator_locked', 'responder_locked', 'counterparty_claimed', 'claimed', 'refunded']) {
    const old = { swapId: 'a', state, lockChain: 'dogecoin', counterparty: { chain: 'bitcoin' }, lockTxid: 'cd'.repeat(32) };
    assert.equal(swapPair(old), '', `${state}: pre-update record is not checked`);
  }
  const v2 = {
    v: 2, role: 'initiator', swapId: 'b', hashLockHex: 'aa'.repeat(32),
    ownChain: 'dogecoin', theirChain: 'bitcoin', lockTxid: 'cd'.repeat(32),
    theirLocks: [{ chain: 'bitcoin', txid: '11'.repeat(32), vout: 0 }, { chain: 'lotus', txid: '22'.repeat(32), vout: 0 }],
  };
  assert.equal(swapPair(v2), 'bitcoin|dogecoin|lotus', 'swapPair includes every counterparty lock chain');
  assert.equal(swapPair({ ...v2, settledAtMs: 5 }), '', 'settled v2 parcel is not checked');
});

test('A3a/A3b unit: watchLotusHtlcSpend and foreign watchHtlcSpend reject spoofed outpoints and report spendTxRead=false on 503', async () => {
  const root = 'ab'.repeat(32);
  const otherRoot = 'cd'.repeat(32);
  const lockTxid = '11'.repeat(32);
  const otherTxid = '22'.repeat(32);
  const dustTxid = '33'.repeat(32);
  const spendTxid = '44'.repeat(32);
  const secret = makeTestSecret(seedAlice, 'swap_unit_spoof_and_503');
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
  const secret = makeTestSecret(seedAlice, 'swap-a3a-history');
  const [recipient, sender] = [seedBob, seedAlice].map((seed) => deriveForeignSwapKey(seed, 'bitcoin', 'default-account', 'mainnet').publicKeyHex);
  const lockTxid = '7a'.repeat(32);
  const savedTxid = '7b'.repeat(32);
  const spendTxid = '7c'.repeat(32);
  const dust = (i) => i.toString(16).padStart(64, '0');
  const plain = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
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
      adapter,
      pace: null,
      endpoint: 'http://server.example',
      fetchImpl: async (input) => {
        const json = (value, status = 200) => (adapter === 'chronik' && status === 200 ? chronikAnswer(new URL(input).pathname, value) : plain(value, status));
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
    const client = createForeignChainClient({ chain, adapter, network: 'mainnet', pace: null, endpoint: 'http://server.example', fetchImpl: async (input) => {
      const { pathname } = new URL(input);
      if (adapter === 'chronik') return chronikAnswer(pathname, { txid, ...mined, tipHeight: 10, medianTime: 9 });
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
  const secret = makeTestSecret(seedAlice, 'swap-a3a-lotus-txid');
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
  const secret = makeTestSecret(seedAlice, 'swap_refund_with_secret');
  const lockTimeHex = Buffer.from(Uint32Array.of(T_B).buffer).toString('hex'); // little-endian, at the end of the transaction
  for (const [chain, adapter] of [['bitcoin', 'esplora'], ['ecash', 'chronik'], ['dogecoin', 'blockbook']]) {
    const { address, lockingScriptHex } = deriveHtlcContract({
      chain, hashLockHex: secret.hashLockHex, refundTimeUnix: T_B,
      recipientPubkeyHex: deriveForeignSwapKey(seedAlice, chain, 'a').publicKeyHex, senderPubkeyHex: deriveForeignSwapKey(seedBob, chain, 'b').publicKeyHex,
    });
    // One input, and one output that carries the secret.
    const rawTx = `0200000001${'00'.repeat(36)}00feffffff010000000000000000226a20${secret.preimageHex}${lockTimeHex}`;
    const client = createForeignChainClient({
      chain, adapter, pace: null, endpoint: 'http://server.example',
      fetchImpl: async (url) => {
        const { pathname } = new URL(url);
        const body = pathname.endsWith('/hex') ? rawTx
          : pathname.startsWith('/raw-tx/') ? { rawTx }
            : pathname.includes('/outspend/') ? { spent: true, txid: spendTxid, status: { confirmed: true } }
              : pathname.includes(spendTxid) ? { txid: spendTxid, hex: rawTx, confirmations: 1, block: { height: 5 }, vout: [], outputs: [] }
                : { txid: lockTxid, vout: [{ value: 5000, scriptpubkey: lockingScriptHex, hex: lockingScriptHex, spent: true, spentTxId: spendTxid }], ...(adapter === 'chronik' ? { outputs: [{ sats: '5000', outputScript: lockingScriptHex, spentBy: { txid: spendTxid } }] } : {}) };
        if (adapter === 'chronik') return chronikAnswer(pathname, { ...body, tipHeight: 5 });
        return { ok: true, status: 200, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), json: async () => body };
      },
    });
    const lock = { txid: lockTxid, vout: 0, address, expectedAmountSats: 5000n, expectedHashLockHex: secret.hashLockHex };
    const theirs = await client.watchHtlcSpend(lock);
    assert.deepEqual([theirs.spent, theirs.confirmed, theirs.spendTxRead], [true, true, true]);
    assert.equal(theirs.preimageHex, secret.preimageHex, 'the secret is public all the same');
    assert.equal(swapSender.isClaimSpend(theirs), false, `A3b refund with the secret (${adapter}): it counts as our claim`);
    assert.equal(swapSender.isClaimSpend({ ...theirs, spendLocktime: 0 }), true, 'a claim has no lock time');
  }
});

test('A3b: swaps from an older version of Vase show one plain line, never look finished, and never ask to finish automatically', async () => {
  const { openSwapNotice, swapNeedsVaseNow } = await import('../src/open-swaps.js');
  const early = { now: () => (T_B - 3600) * 1000 };
  for (const old of [
    { swapId: 'a', lockTxid: 'cd'.repeat(32), role: 'initiator', state: 'initiator_locked', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A },
    { swapId: 'b', lockTxid: 'cd'.repeat(32), role: 'responder', state: 'responder_locked', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A },
    { swapId: 'c', lockTxid: 'cd'.repeat(32), role: 'responder', state: 'claimed', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A },
    { swapId: 'd', lockTxid: 'cd'.repeat(32), role: 'initiator', state: 'refunded', lockChain: 'bitcoin', responderRefundUnix: T_B, initiatorRefundUnix: T_A },
    { swapId: 'legacy.28:1', foreignChain: 'bitcoin', htlcAddress: 'bc1qold', locktime: 250 },
  ]) {
    const line = openSwapNotice([old], early);
    assert.match(line, /started in an older version of Vase/i, `expected one plain line for ${old.swapId}, got: ${line}`);
    assert.match(line, /does not finish|recover your coins by hand/i, line);
    assert.doesNotMatch(line, /finishing it automatically|Keep it open|finished/i, line);
    assert.equal(swapNeedsVaseNow([old], early), false);
  }
  const two = openSwapNotice([
    { swapId: 'a', lockTxid: 'cd'.repeat(32), state: 'initiator_locked' },
    { swapId: 'b', lockTxid: 'ef'.repeat(32), state: 'responder_locked' },
  ], early);
  assert.match(two, /2 swaps started in an older version of Vase/i);
  assert.equal(openSwapNotice([{ swapId: 'empty', state: 'created' }], early), '', 'empty pre-lock created entry shows nothing');
  assert.equal(openSwapNotice([{ swapId: 'bad', state: 'failed' }], early), '', 'failed entry shows nothing');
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

test('A3b: with several open swaps Vase names the earliest deadline and keeps Vase open when a claim waits', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const at = (unix) => new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const HOUR = 3600;
  const parcel = (id, tB, tA, more = {}) => ({
    v: 2, role: 'initiator', swapId: id, hashLockHex: id.padStart(64, 'a'),
    ownChain: 'lotus', theirChain: 'bitcoin', lockTxid: 'cd'.repeat(32),
    ownRefundUnix: tA, theirRefundUnix: tB, theirTerms: { chain: 'bitcoin', amountAtoms: '200000', refundTimeUnix: tB },
    ...more,
  });
  const long = parcel('1', T_B + 12 * HOUR, T_A + 12 * HOUR);
  const short = parcel('2', T_B, T_A);
  const early = { now: () => (T_B - 12 * HOUR) * 1000 };
  for (const swaps of [[long, short], [short, long]]) {
    const notice = openSwapNotice(swaps, early);
    assert.ok(notice.includes('2 open swaps') && notice.includes(`before ${at(T_B - 6 * HOUR)} UTC`), `A3b several swaps: ${notice}`);
  }
  const claiming = parcel('3', T_B, T_A, { secretShownAtMs: 1 });
  const both = openSwapNotice([long, claiming], early);
  assert.ok(/2 open swaps/.test(both) && /Vase is finishing it automatically\. Keep it open until/.test(both), both);
});

test('A3b: Vase says that our coins are still locked when the other side took theirs back', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const at = (unix) => new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const early = { now: () => (T_B - 3600) * 1000 };
  const swap = {
    v: 2, role: 'initiator', swapId: 'a', hashLockHex: 'aa'.repeat(32),
    ownChain: 'lotus', theirChain: 'bitcoin', lockTxid: 'cd'.repeat(32), ownLockSeenAtMs: 1,
    ownRefundUnix: T_A, theirRefundUnix: T_B, secretShownAtMs: 1,
    theirLocks: [{ chain: 'bitcoin', txid: '11'.repeat(32), vout: 0, spentDeepAtMs: 100, claimedDeep: false }],
  };
  // The other side took their coins back deeply: ours still wait for our refund.
  assert.match(openSwapNotice([swap], early),
    new RegExp(`Open Vase after ${at(T_A)} UTC`), 'A3b refunded by them: nothing says that our coins are still locked');
});

test('A3b: the lock screen says that an open swap needs Vase', async () => {
  const { openSwapNotice } = await import('../src/open-swaps.js');
  const access = readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  const prompt = /const openSwapPrompt = computed\((.*)\);\n/.exec(access)?.[1];
  assert.ok(prompt && /v-if="\(mode === 'unlock' \|\| mode === 'account-unlock'\) && openSwapPrompt"/.test(access), 'A3b lock screen: nothing says that a swap is open');
  const swap = {
    v: 2, role: 'initiator', swapId: 'a', hashLockHex: 'aa'.repeat(32), lockTxid: 'cd'.repeat(32),
    ownChain: 'lotus', theirChain: 'bitcoin', ownRefundUnix: T_A, theirRefundUnix: T_B, theirTerms: { chain: 'bitcoin' },
  };
  const lockScreen = (swaps, seed) => new Function('swapLedgerVersion', 'seed', 'openSwapNotice', 'listAllSwaps', `return (${prompt})();`)({ value: 0 }, { value: seed }, openSwapNotice, () => swaps);
  assert.match(lockScreen([{ ...swap, secretShownAtMs: 1 }]), /open swap.*Unlock Vase now/);
  assert.equal(lockScreen([{ ...swap, secretShownAtMs: 1 }], seedAlice), '');
  assert.equal(lockScreen([{ ...swap, settledAtMs: 1 }]), '');
});

test('A3b: the approval of a lock says what can go wrong with it', async () => {
  const server = await startVite();
  try {
    const { default: CrossChainApproval } = await server.ssrLoadModule('/src/CrossChainApproval.vue');
    const lock = async (more = {}) => (await renderToString(createSSRApp(CrossChainApproval, {
      origin: 'https://padmaswap.com', kind: 'lock', role: 'initiator', chain: 'lotus', asset: 'XPI', amountAtoms: '100000000', amountFormatted: '100 XPI',
      refundTimeUnix: T_A, openVaseBeforeUnix: T_B - 6 * 3600, responderRefundTimeUnix: T_B, refundCost: { never: false, belowMinRelay: false },
      counterparty: { chain: 'bitcoin', asset: 'BTC', amountFormatted: '0.000006 BTC', claimCost: { never: false, belowMinRelay: false } },
      ...more,
    }))).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const fine = await lock();
    assert.match(fine, /before March 17, 2030 at 11:46 AM UTC so Vase can claim your coins automatically/);
    assert.match(fine, /you get your own 100 XPI back instead of the swap/);
    assert.doesNotMatch(fine, /cannot|not enough time|expires|very small|Go back to this site/);
    const counterparty = { chain: 'bitcoin', asset: 'BTC', amountFormatted: '0.000006 BTC', claimCost: { never: true } };
    assert.match(await lock({ counterparty }), /cannot claim these coins: 0\.000006 BTC is too small/, 'A3b approval: the coins of the other side never reach the user');
    assert.match(await lock({ refundCost: { never: true } }), /cannot get these coins back on refund: 100 XPI is too small/, 'A3a approval: the coins of the user never come back');
    assert.match(await lock({ coinSafeUntilUnix: T_B }), /coin expires around March 17, 2030/, 'A3b long lock: the approval must say that the coins expire');
    assert.match(await lock({ isTooShort: true }), /not enough time for this swap.*only get your own 100 XPI back/, 'A3b approval: the swap cannot finish in time');
    assert.match(await lock({ claimsByItself: false }), /Go back to this site before.*did not give Vase what it needs/, 'A3b approval: Vase cannot claim by itself');
  } finally {
    await server.close();
  }
});

