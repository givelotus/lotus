import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  BCH_MAINNET,
  BTC_MAINNET,
  DOGE_MAINNET,
  XEC_MAINNET,
  parseTransaction,
} from '@givelotus/nakamoto';
import {
  BROWSER_CONNECT_PROTOCOL,
} from '@givelotus/browser-connect/wallet';
import {
  SWAP_LEDGER_STORAGE_KEY,
  deriveForeignSwapKey,
  deriveSwapSecret,
  listAllSwaps,
  listPendingSwaps,
  savePendingSwap,
  updateSwapState,
} from '../src/cross-chain-swap.js';
import {
  buildAndSignHtlcClaimTx,
  buildAndSignHtlcLockTx,
  buildAndSignHtlcRefundTx,
  buildHtlcRedeemScript,
  createForeignChainClient,
  deriveHtlcContract,
  extractPreimageFromTx,
} from '../src/cross-chain-utxo.js';
import {
  CROSS_CHAIN_RPC_METHODS,
  CROSS_CHAIN_UNSUPPORTED_CODE,
  CROSS_CHAIN_UNSUPPORTED_ERROR,
  handleCrossChainRpcRequest,
} from '../src/cross-chain-rpc.js';
import {
  applyVasePairingBundleData,
  buildVaseStateBundleBytes,
  collectLocalWalletState,
  parseVaseStateBundleBytes,
} from '../src/device-pairing.js';
import { startOpenerAuthSession } from '../src/connect-session.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    clear: () => { map.clear(); },
  };
}

const seedAlice = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const seedBob = Uint8Array.from({ length: 32 }, (_, i) => i + 101);
const LOCKTIME = 1_800_000_000;
const DUMMY_TXID = '11'.repeat(32);

test('HTLC redeem script matches canonical single-SHA256 layout and derives P2WSH/P2SH addresses', () => {
  const preimage = new Uint8Array(32).fill(0xaa);
  const hashLockHex = bytesToHex(sha256(preimage));
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'htlc-vec-1');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'htlc-vec-1');

  const script = buildHtlcRedeemScript({
    hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
  });

  // Verify exact opcode structure:
  // OP_IF(0x63) OP_SHA256(0xa8) PUSH32(0x20) <32B H> OP_EQUALVERIFY(0x88)
  // PUSH33(0x21) <33B recipient> OP_CHECKSIG(0xac) OP_ELSE(0x67)
  // <push locktime> OP_CHECKLOCKTIMEVERIFY(0xb1) OP_DROP(0x75)
  // PUSH33(0x21) <33B sender> OP_CHECKSIG(0xac) OP_ENDIF(0x68)
  assert.equal(script[0], 0x63); // OP_IF
  assert.equal(script[1], 0xa8); // OP_SHA256
  assert.equal(script[2], 0x20); // push 32 bytes
  assert.equal(bytesToHex(script.subarray(3, 35)), hashLockHex);
  assert.equal(script[35], 0x88); // OP_EQUALVERIFY
  assert.equal(script[36], 0x21); // push 33 bytes
  assert.equal(bytesToHex(script.subarray(37, 70)), bobBtc.publicKeyHex);
  assert.equal(script[70], 0xac); // OP_CHECKSIG
  assert.equal(script[71], 0x67); // OP_ELSE
  assert.equal(script[script.length - 1], 0x68); // OP_ENDIF
  assert.equal(script[script.length - 2], 0xac); // OP_CHECKSIG

  const btc = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'mainnet',
    hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
  });
  assert.equal(btc.kind, 'p2wsh');
  assert.match(btc.address, /^bc1q[0-9a-z]{58}$/);
  assert.equal(btc.lockingScriptHex, `0020${btc.scriptHashHex}`);

  const btcTest = deriveHtlcContract({
    chain: 'bitcoin',
    network: 'testnet',
    hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
  });
  assert.match(btcTest.address, /^tb1q[0-9a-z]{58}$/);

  const bch = deriveHtlcContract({
    chain: 'bitcoincash',
    network: 'mainnet',
    hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
  });
  assert.equal(bch.kind, 'p2sh');
  assert.match(bch.address, /^bitcoincash:p[0-9a-z]+$/);
  assert.equal(bch.lockingScriptHex, `a914${bch.scriptHashHex}87`);

  const xec = deriveHtlcContract({
    chain: 'ecash',
    network: 'mainnet',
    hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
  });
  assert.equal(xec.kind, 'p2sh');
  assert.match(xec.address, /^ecash:p[0-9a-z]+$/);

  const doge = deriveHtlcContract({
    chain: 'dogecoin',
    network: 'mainnet',
    hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
  });
  assert.equal(doge.kind, 'p2sh');
  assert.match(doge.address, /^[9A][1-9A-HJ-NP-Za-km-z]{33}$/);
});

test('headless HTLC lock, claim, refund signing and preimage extraction across BTC, BCH, XEC, DOGE', () => {
  const cases = [
    { chain: 'bitcoin', descriptor: BTC_MAINNET, amountSats: 100_000n, feeSats: 1_500n },
    { chain: 'bitcoincash', descriptor: BCH_MAINNET, amountSats: 100_000n, feeSats: 1_000n },
    { chain: 'ecash', descriptor: XEC_MAINNET, amountSats: 100_000n, feeSats: 1_000n },
    { chain: 'dogecoin', descriptor: DOGE_MAINNET, amountSats: 500_000_000n, feeSats: 10_000_000n },
  ];

  for (const c of cases) {
    const swapId = `swap-sign-${c.chain}`;
    const secret = deriveSwapSecret(seedAlice, swapId);
    const alice = deriveForeignSwapKey(seedAlice, c.chain, swapId);
    const bob = deriveForeignSwapKey(seedBob, c.chain, swapId);

    const htlc = deriveHtlcContract({
      chain: c.chain,
      hashLockHex: secret.hashLockHex,
      recipientPubkeyHex: bob.publicKeyHex,
      senderPubkeyHex: alice.publicKeyHex,
      locktime: LOCKTIME,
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
      locktime: LOCKTIME,
      senderSecretKey: alice.secretKey,
      destinationAddress: alice.address,
      feeSats: c.feeSats,
    });
    assert.match(refundTx.txid, /^[0-9a-f]{64}$/);
    const parsedRefund = parseTransaction(hexToBytes(refundTx.rawTxHex), c.descriptor);
    assert.equal(parsedRefund.ok, true, `${c.chain} refund tx parses cleanly`);
    assert.equal(parsedRefund.value.locktime, LOCKTIME);
    assert.equal(parsedRefund.value.inputs[0].sequence, 0xfffffffe);
  }
});

test('injectable foreign-chain HTTP adapters cover BTC Esplora, BCH/XEC Chronik, and DOGE Blockbook offline', async () => {
  const secret = deriveSwapSecret(seedAlice, 'watch-1');
  const aliceBtc = deriveForeignSwapKey(seedAlice, 'bitcoin', 'watch-1');
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'watch-1');
  const btcHtlc = deriveHtlcContract({
    chain: 'bitcoin',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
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

  // 1. Bitcoin (Esplora / mempool.space)
  const btcCalls = [];
  const btcClient = createForeignChainClient({
    chain: 'bitcoin',
    endpoint: 'https://mock-mempool.local/api',
    fetchImpl: async (url, init = {}) => {
      btcCalls.push(`${init.method || 'GET'} ${url}`);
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

  const btcLock = await btcClient.watchHtlcLock({ address: btcHtlc.address, minAmountSats: 40_000n });
  assert.equal(btcLock.funded, true);
  assert.equal(btcLock.utxo.valueSats, '50000');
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
  assert.equal(btcCalls.length, 4);

  // 2. Bitcoin Cash (Chronik REST)
  const bchHtlc = deriveHtlcContract({
    chain: 'bitcoincash',
    hashLockHex: secret.hashLockHex,
    recipientPubkeyHex: bobBtc.publicKeyHex,
    senderPubkeyHex: aliceBtc.publicKeyHex,
    locktime: LOCKTIME,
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
    locktime: LOCKTIME,
  });
  const dogeClient = createForeignChainClient({
    chain: 'dogecoin',
    endpoint: 'https://mock-doge.local',
    fetchImpl: async (url, init = {}) => {
      if (url.endsWith(`/api/v2/utxo/${encodeURIComponent(dogeHtlc.address)}`)) {
        return Response.json([{ txid: DUMMY_TXID, vout: 0, value: '250000000', confirmations: 3 }]);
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
  assert.equal((await dogeClient.broadcastTx('cafebabe')).txid, '33'.repeat(32));
});

test('browser-connect/1 cross-chain RPC handles UTXO swaps and returns CROSS_CHAIN_UNSUPPORTED (-32601) for EVM/Solana with 0-ETH passthrough', async () => {
  const storage = memoryStorage();
  const origin = 'https://padmaswap.lotus.net';
  const evmZeroEthRecipient = '0x1234567890abcdef1234567890abcdef12345678';
  const bobBtc = deriveForeignSwapKey(seedBob, 'bitcoin', 'rpc-swap-1');

  const broadcasted = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith('/tx') && init.method === 'POST') {
      broadcasted.push(init.body);
      return new Response('44'.repeat(32), { status: 200 });
    }
    if (url.includes('/address/') && url.endsWith('/utxo')) {
      return Response.json([{ txid: DUMMY_TXID, vout: 0, value: 200_000, status: { confirmed: true } }]);
    }
    if (url.includes('/outspend/')) {
      return Response.json({ spent: false });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const rpcOpts = {
    getSeed: () => seedAlice,
    getWallet: async () => ({ localReceiveAddress: () => ({ raw: 'xpi1qexamplelotusaddr' }) }),
    storage,
    fetchImpl,
  };

  // 1. Pure EVM request -> CROSS_CHAIN_UNSUPPORTED (-32601) + 0-ETH recipient passthrough
  const evmErr = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-evm-1',
      method: 'lotus_htlcCreateLock',
      params: {
        swapId: 'rpc-evm-1',
        chain: 'evm',
        evmRecipientAddress: evmZeroEthRecipient,
      },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(evmErr.error.code, CROSS_CHAIN_UNSUPPORTED_ERROR);
  assert.equal(evmErr.error.rpcCode, CROSS_CHAIN_UNSUPPORTED_CODE);
  assert.equal(evmErr.error.fallbackWallet, 'metamask');
  assert.equal(evmErr.error.evmRecipientAddress, evmZeroEthRecipient);

  // 2. Pure Solana request -> CROSS_CHAIN_UNSUPPORTED (-32601) + Phantom fallback
  const solErr = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-sol-1',
      method: 'lotus_adaptorPrepare',
      params: { swapId: 'rpc-sol-1', chain: 'solana' },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(solErr.error.code, CROSS_CHAIN_UNSUPPORTED_ERROR);
  assert.equal(solErr.error.rpcCode, -32601);
  assert.equal(solErr.error.fallbackWallet, 'phantom');

  // 3. Multi-chain accounts with mixed UTXO + EVM + 0-ETH recipient passthrough
  const acctRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-accts',
      method: 'lotus_getMultiChainAccounts',
      params: {
        swapId: 'rpc-swap-1',
        chains: ['lotus', 'bitcoin', 'bitcoincash', 'evm'],
        evmRecipientAddress: evmZeroEthRecipient,
      },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(acctRes.result.accounts.lotus.address, 'xpi1qexamplelotusaddr');
  assert.ok(acctRes.result.accounts.bitcoin.address);
  assert.ok(acctRes.result.accounts.bitcoincash.address);
  assert.equal(acctRes.result.evmRecipientAddress, evmZeroEthRecipient);
  assert.equal(acctRes.result.unsupportedChains[0].code, CROSS_CHAIN_UNSUPPORTED_ERROR);
  assert.equal(acctRes.result.unsupportedChains[0].rpcCode, -32601);

  // 4. Prepare HTLC secret for 2-hop BTC -> XPI -> USDC (0-ETH EVM recipient)
  const prepRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-prep',
      method: 'lotus_htlcPrepareSecret',
      params: {
        swapId: 'rpc-swap-1',
        foreignChain: 'bitcoin',
        counterpartyPubkeyHex: bobBtc.publicKeyHex,
        locktime: LOCKTIME,
        initiatorRefundUnix: LOCKTIME,
        responderRefundUnix: LOCKTIME - 20_000,
        secondHopChain: 'evm',
        evmRecipientAddress: evmZeroEthRecipient,
      },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.match(prepRes.result.hashLockHex, /^[0-9a-f]{64}$/);
  assert.equal(prepRes.result.htlc.kind, 'p2wsh');
  assert.equal(prepRes.result.evmRecipientAddress, evmZeroEthRecipient);
  assert.equal(listPendingSwaps({ storage }).length, 1);

  // 5. Create & broadcast BTC HTLC lock
  const lockRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-lock',
      method: 'lotus_htlcCreateLock',
      params: {
        swapId: 'rpc-swap-1',
        chain: 'bitcoin',
        recipientPubkeyHex: bobBtc.publicKeyHex,
        locktime: LOCKTIME,
        amountSats: 100_000,
        feeSats: 1_500,
        evmRecipientAddress: evmZeroEthRecipient,
      },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(lockRes.result.broadcasted, true);
  assert.equal(lockRes.result.txid, '44'.repeat(32));
  assert.equal(broadcasted.length, 1);

  // 6. Status check watches on-chain lock
  const statusRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-status',
      method: 'lotus_htlcGetStatus',
      params: { swapId: 'rpc-swap-1' },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(statusRes.result.swap.state, 'initiator_locked');
  assert.equal(statusRes.result.onChain.lock.funded, true);

  // 7. Claim & Refund via RPC
  const claimRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-claim',
      method: 'lotus_htlcClaim',
      params: {
        swapId: 'rpc-swap-1',
        chain: 'bitcoin',
        utxo: { txid: '44'.repeat(32), vout: 0, valueSats: 100_000 },
        feeSats: 1_500,
      },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(claimRes.result.broadcasted, true);
  assert.equal(listAllSwaps({ storage }).find((s) => s.swapId === 'rpc-swap-1').state, 'claimed');

  const refundRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-refund',
      method: 'lotus_htlcRefund',
      params: {
        swapId: 'rpc-swap-1',
        chain: 'bitcoin',
        utxo: { txid: '44'.repeat(32), vout: 0, valueSats: 100_000 },
        locktime: LOCKTIME,
        feeSats: 1_500,
        broadcast: false,
      },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(refundRes.result.broadcasted, false);
  assert.equal(refundRes.result.locktime, LOCKTIME);

  // 8. Adaptor swap prepare + status
  const adaptorPrep = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-adaptor',
      method: 'lotus_adaptorPrepare',
      params: { swapId: 'rpc-adaptor-1', chain: 'bitcoin' },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.match(adaptorPrep.result.adaptorPointHex, /^0[23][0-9a-f]{64}$/);

  const adaptorStatus = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-adaptor-status',
      method: 'lotus_adaptorGetStatus',
      params: { swapId: 'rpc-adaptor-1' },
    },
    { verifiedOrigin: origin },
    rpcOpts,
  );
  assert.equal(adaptorStatus.result.swap.protocol, 'adaptor');

  // 9. Locked wallet rejects cleanly
  const lockedRes = await handleCrossChainRpcRequest(
    {
      protocol: BROWSER_CONNECT_PROTOCOL,
      id: 'req-locked',
      method: 'lotus_getMultiChainAccounts',
      params: {},
    },
    { verifiedOrigin: origin },
    { ...rpcOpts, getSeed: () => null },
  );
  assert.equal(lockedRes.error.code, 'wallet_locked');
});

test('startOpenerAuthSession advertises and routes cross-chain RPCs over browser-connect/1 MessagePort', async () => {
  const storage = memoryStorage();
  const origin = 'https://padmaswap.lotus.net';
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
        storage,
      },
    }),
  });

  try {
    assert.equal(openerMessages.length, 1);
    assert.equal(openerMessages[0].msg.type, 'wallet-ready');
    assert.equal(openerMessages[0].target, origin);

    // Trigger browser-connect/1 opener handshake
    listener({
      isTrusted: true,
      origin,
      source: fakeWin.opener,
      data: { protocol: BROWSER_CONNECT_PROTOCOL, type: 'handshake-init' },
      ports: [fakePort],
    });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, 'handshake-ack');
    for (const method of CROSS_CHAIN_RPC_METHODS) {
      assert.ok(sent[0].methods.includes(method), `handshakeAck advertises ${method}`);
    }

    // Send a cross-chain RPC over the port
    await fakePort.onmessage({
      isTrusted: true,
      data: {
        protocol: BROWSER_CONNECT_PROTOCOL,
        id: 'port-req-1',
        method: 'lotus_htlcPrepareSecret',
        params: { swapId: 'port-swap-1', foreignChain: 'bitcoincash' },
      },
    });

    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.length, 2);
    assert.equal(sent[1].id, 'port-req-1');
    assert.match(sent[1].result.hashLockHex, /^[0-9a-f]{64}$/);
  } finally {
    session.close();
  }
});

test('StateCiphertext bundle round-trips pending swaps without secrets and preserves backward compatibility', async () => {
  const checkpoint = 'aa'.repeat(32);
  const storageA = memoryStorage();
  const secret = deriveSwapSecret(seedAlice, 'sync-swap-1');

  // Device A saves an in-flight 2-hop swap (including a defensively-stripped preimageHex attempt)
  savePendingSwap(
    {
      swapId: 'sync-swap-1',
      foreignChain: 'bitcoin',
      network: 'mainnet',
      protocol: 'htlc',
      hashLockHex: secret.hashLockHex,
      preimageHex: secret.preimageHex, // MUST be stripped!
      htlcAddress: 'bc1qexamplehtlc',
      locktime: LOCKTIME,
      evmRecipientAddress: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
      state: 'initiator_locked',
    },
    { storage: storageA, now: () => 10_000 },
  );

  // Verify ledger itself never stored the preimage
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

  // Verify raw serialized protobuf bytes contain zero preimage bytes
  assert.ok(!new TextDecoder().decode(bundleBytes).includes(secret.preimageHex));

  // Device B (fresh storage) restores from StateCiphertext bytes
  const storageB = memoryStorage();
  const parsed = parseVaseStateBundleBytes(bundleBytes, checkpoint);
  assert.equal(parsed.pendingSwaps.length, 1);
  assert.equal(parsed.pendingSwaps[0].swapId, 'sync-swap-1');
  assert.equal(parsed.pendingSwaps[0].evmRecipientAddress, '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd');

  const applied = await applyVasePairingBundleData(checkpoint, seedAlice, parsed, storageB);
  assert.equal(applied.pendingSwapsImported, 1);

  const restored = listPendingSwaps({ storage: storageB });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].hashLockHex, secret.hashLockHex);
  assert.equal(restored[0].state, 'initiator_locked');

  // LWW guard: newer local update on Device B is never clobbered by older cloud bundle
  updateSwapState('sync-swap-1', 'claimed', { claimTxid: '55'.repeat(32) }, { storage: storageB, now: () => 20_000 });
  const reapplied = await applyVasePairingBundleData(checkpoint, seedAlice, parsed, storageB);
  assert.equal(reapplied.pendingSwapsImported ?? 0, 0);
  assert.equal(listAllSwaps({ storage: storageB })[0].state, 'claimed');

  // Backward compatibility: older bundle without field 12 decodes cleanly with pendingSwaps: []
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
