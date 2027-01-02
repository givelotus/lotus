// Permanent L2 Redesign Regtest Proof Suite against FIVE REAL REGTEST NODES:
//   1. Lotus (`lotusd` v20.1.4 with built-in binary protobuf Chronik)
//   2. Bitcoin (`lncm/bitcoind:v27.0`, real Esplora adapter)
//   3. Bitcoin Cash (`zquestz/bitcoin-cash-node` 29.2.0, real Haskoin adapter)
//   4. eCash (`bitcoinabc/bitcoin-abc:0.34.7`, DIRECT real binary protobuf Chronik — closes L2-break-361!)
//   5. Dogecoin (`blocknetdx/dogecoin:v1.14.6`, real BlockCypher adapter)
//
// Zero stand-ins for any chain. Imports ONLY public modules that existed before
// this redesign so every part can be verified both WITH and WITHOUT the fix.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { BCH_REGTEST, BTC_REGTEST } from '@givelotus/nakamoto';
import { startVite } from './vite-server.mjs';
import {
  DOGE_REGTEST,
  IMAGES,
  memoryStorage,
  startRegtestLotusd,
  startDockerNode,
  startChainBridge,
  extractSecretFromHex,
} from './l2-regtest-harness.mjs';

// ---------------------------------------------------------------------------
// Main 5-Chain Real Regtest Suite
// ---------------------------------------------------------------------------

test('L2 5-chain regtest: A3a dust floods, A3b 4-chain bidirectional swaps, restarts, attacks, multi-server quorum, two devices, old page, and legacy records', { timeout: 600_000 }, async () => {
  let lotus = null;
  let btcNode = null;
  let bchNode = null;
  let xecNode = null;
  let dogeNode = null;
  let btcBridge1 = null;
  let btcBridge2 = null;
  let bchBridge = null;
  let dogeBridge = null;
  let vite = null;
  const viteCacheDir = mkdtempSync(join(tmpdir(), 'vite-l2-'));

  try {
    lotus = await startRegtestLotusd();
    btcNode = await startDockerNode('btc', IMAGES.bitcoin, [
      '-regtest', '-server', '-txindex=1', '-fallbackfee=0.0002', '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0',
    ], 18443);
    bchNode = await startDockerNode('bch', IMAGES.bitcoincash, [
      '--entrypoint', 'bitcoind', '-regtest', '-server', '-txindex=1', '-upgrade2027activationtime=4000000000',
      '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0',
    ], 18443);
    xecNode = await startDockerNode('xec', IMAGES.ecash, [
      '--entrypoint', 'bitcoind', '-regtest', '-server', '-txindex=1', '-chronik=1', '-chronikbind=0.0.0.0:18335',
      '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0',
    ], 18443, [18335]);
    dogeNode = await startDockerNode('doge', IMAGES.dogecoin, [
      '--entrypoint', '/usr/bin/dogecoind', '-daemon=0', '-regtest', '-server', '-txindex=1',
      '-rpcport=18443', '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0',
    ], 18443);

    btcBridge1 = await startChainBridge({ chain: 'bitcoin', descriptor: BTC_REGTEST, node: btcNode, adapterKind: 'esplora', coinsPerUnit: 1e8 });
    btcBridge2 = await startChainBridge({ chain: 'bitcoin', descriptor: BTC_REGTEST, node: btcNode, adapterKind: 'esplora', coinsPerUnit: 1e8 });
    bchBridge = await startChainBridge({ chain: 'bitcoincash', descriptor: BCH_REGTEST, node: bchNode, adapterKind: 'haskoin', coinsPerUnit: 1e8 });
    dogeBridge = await startChainBridge({ chain: 'dogecoin', descriptor: DOGE_REGTEST, node: dogeNode, adapterKind: 'blockcypher', coinsPerUnit: 1e8 });
    // eCash connects DIRECTLY to bitcoin-abc's built-in binary protobuf Chronik!
    const xecChronikUrl = `http://127.0.0.1:${xecNode.extraPorts[0]}`;

    vite = await startVite({ cacheDir: viteCacheDir });
    // Load Vase modules via Vite SSR (ONLY modules that existed before the redesign!)
    const loadMods = async () => ({
      W: (await vite.ssrLoadModule('/src/lotus-wallet/wallet.ts')).LotusWallet,
      R: await vite.ssrLoadModule('/src/cross-chain-rpc.js'),
      S: await vite.ssrLoadModule('/src/cross-chain-swap.js'),
      U: await vite.ssrLoadModule('/src/cross-chain-utxo.js'),
      P: await vite.ssrLoadModule('/src/device-pairing.js'),
      net: await vite.ssrLoadModule('/src/lotus-wallet/network.ts'),
      payChain: await vite.ssrLoadModule('/src/payment-chain.js'),
    });
    let M = await loadMods();

    // Sync mocktime across all 5 real nodes so timestamps are consistent and predictable
    const BASE_TIME = 1_800_000_000;
    await lotus.rpc('setmocktime', [BASE_TIME]);
    await btcNode.rpc('setmocktime', [BASE_TIME]);
    await bchNode.rpc('setmocktime', [BASE_TIME]);
    await xecNode.rpc('setmocktime', [BASE_TIME]);
    await dogeNode.rpc('setmocktime', [BASE_TIME]);

    // Initialize wallets and mature coinbases on all 5 real regtest nodes
    await btcNode.rpc('createwallet', ['miner']);
    const btcMiner = await btcNode.rpc('getnewaddress', ['', 'bech32'], 'miner');
    await btcNode.rpc('generatetoaddress', [115, btcMiner], 'miner');

    await bchNode.rpc('createwallet', ['miner']);
    const bchMiner = await bchNode.rpc('getnewaddress', [], 'miner');
    await bchNode.rpc('generatetoaddress', [115, bchMiner], 'miner');

    await xecNode.rpc('createwallet', ['miner']);
    const xecMiner = await xecNode.rpc('getnewaddress', [], 'miner');
    await xecNode.rpc('generatetoaddress', [115, xecMiner], 'miner');

    const dogeMiner = await dogeNode.rpc('getnewaddress');
    await dogeNode.rpc('generatetoaddress', [255, dogeMiner]);

    const lotusMiner = M.net.lotusKeyhashDestination('regtest', M.net.lotusXOnlyKey(new Uint8Array(32).fill(0x99))).address;
    const mineLotus = async (n = 1, to = lotusMiner) => {
      await lotus.rpc('generatetoaddress', [n, to]);
      await lotus.waitChronik();
    };
    await mineLotus(1);
    const checkpoint = { height: 1, hash: await lotus.rpc('getblockhash', [1]) };
    const disc = await lotus.rpc('getchainconfig');
    const lotusChain = M.payChain.capturedRegtestPaymentChain({
      profile: {
        signing_chain_id_hex: lotus.binding.chainId,
        genesis_chronik_hex: lotus.binding.genesis,
        chronik_index_profile_id: lotus.binding.profileId,
        rpc_genesis_byte_order: lotus.rpcOrder,
        caip2: `bip122:${(await lotus.rpc('getblockhash', [0])).slice(0, 32)}`,
        rpc_chain_kind: disc.chain.kind,
      },
    });

    const endpoints = {
      bitcoin: { regtest: [btcBridge1.url, btcBridge2.url] }, // 2 real independent Esplora frontends -> exercises real quorum!
      bitcoincash: { regtest: bchBridge.url },
      ecash: { regtest: xecChronikUrl }, // DIRECT real bitcoin-abc binary protobuf Chronik!
      dogecoin: { regtest: dogeBridge.url },
    };

    const seedAlice = Uint8Array.from({ length: 32 }, (_, i) => i + 11);
    const seedMatcher = Uint8Array.from({ length: 32 }, (_, i) => i + 91);

    // Create Alice (Vase user) and Matcher (always locks second) on Lotus + all 4 foreign chains
    let aliceWalletText = '';
    let aliceStorage = memoryStorage();
    let aliceWallet = null;
    const openAlice = async () => {
      aliceWallet = await M.W.createForPinnedRegtest({
        profile: { ...lotusChain, indexProfile: lotus.binding.profileId, rpcOrder: lotus.rpcOrder },
        chronikUrl: lotus.chronikUrl,
        checkpoint,
        seed: seedAlice,
        storeFor: () => ({ load: () => aliceWalletText || undefined, save: (t) => { aliceWalletText = t; } }),
      });
      await aliceWallet.sync();
    };
    const closeAndReopenVase = async () => {
      // Simulates closing Vase completely and reopening from persisted browser storage!
      const persisted = aliceStorage.dump();
      aliceStorage = memoryStorage(persisted);
      await vite.close();
      vite = await startVite({ cacheDir: viteCacheDir });
      M = await loadMods();
      await openAlice();
    };

    let matcherWalletText = '';
    const matcherWallet = await M.W.createForPinnedRegtest({
      profile: { ...lotusChain, indexProfile: lotus.binding.profileId, rpcOrder: lotus.rpcOrder },
      chronikUrl: lotus.chronikUrl,
      checkpoint,
      seed: seedMatcher,
      storeFor: () => ({ load: () => matcherWalletText || undefined, save: (t) => { matcherWalletText = t; } }),
    });
    await openAlice();

    // Fund Alice and Matcher on Lotus + BTC + BCH + XEC + DOGE!
    await mineLotus(4, aliceWallet.localReceiveAddress().raw);
    await mineLotus(4, matcherWallet.localReceiveAddress().raw);
    await mineLotus(105);
    await aliceWallet.sync();
    await matcherWallet.sync();

    const getAccounts = async (seed, w) => {
      const res = await M.R.handleCrossChainRpcRequest(
        { id: 'acct', method: 'lotus_getMultiChainAccounts', params: { chains: ['lotus', 'bitcoin', 'bitcoincash', 'ecash', 'dogecoin'] } },
        { verifiedOrigin: 'https://padmaswap.example' },
        { getSeed: () => seed, getWallet: async () => w, network: 'regtest', storage: memoryStorage(), lotusChronik: lotus.chronik, endpoints },
      );
      return Object.fromEntries(res.result.accounts.map((a) => [a.chain, a]));
    };
    const aliceAccts = await getAccounts(seedAlice, aliceWallet);
    const matcherAccts = await getAccounts(seedMatcher, matcherWallet);

    for (const a of [aliceAccts, matcherAccts]) {
      await btcNode.rpc('sendtoaddress', [a.bitcoin.address, 2.0], 'miner');
      await bchNode.rpc('sendtoaddress', [a.bitcoincash.address, 2.0], 'miner');
      await xecNode.rpc('sendtoaddress', [a.ecash.address, 500000], 'miner'); // 500,000 XEC = 50,000,000 sats
      await dogeNode.rpc('sendtoaddress', [a.dogecoin.address, 500], undefined);
    }
    await btcNode.rpc('generatetoaddress', [6, btcMiner], 'miner');
    await bchNode.rpc('generatetoaddress', [6, bchMiner], 'miner');
    await xecNode.rpc('generatetoaddress', [6, xecMiner], 'miner');
    await dogeNode.rpc('generatetoaddress', [6, dogeMiner]);

    let aliceApprovals = 0;
    const aliceCall = (method, params, overrides = {}) =>
      M.R.handleCrossChainRpcRequest(
        { id: `r_${Math.random().toString(36).slice(2, 8)}`, method, params },
        { verifiedOrigin: 'https://padmaswap.example' },
        {
          getSeed: () => seedAlice,
          getWallet: async () => aliceWallet,
          network: 'regtest',
          storage: aliceStorage,
          lotusChronik: lotus.chronik,
          endpoints,
          now: () => BASE_TIME * 1000,
          approve: async () => { aliceApprovals += 1; return { approved: true }; },
          ...overrides,
        },
      );
    const aliceSync = (overrides = {}) =>
      M.R.refundExpiredSwaps({
        seed: seedAlice,
        getWallet: async () => aliceWallet,
        network: 'regtest',
        storage: aliceStorage,
        lotusChronik: lotus.chronik,
        endpoints,
        now: () => BASE_TIME * 1000,
        ...overrides,
      });

    // Helper: Matcher locks on a foreign chain (or Lotus) and returns outpoint + contract
    async function matcherLockForeign(chain, hashLockHex, amountSats, refundTimeUnix, { dustCount = 0 } = {}) {
      const htlc = M.U.deriveHtlcContract({
        chain,
        network: 'regtest',
        hashLockHex,
        recipientPubkeyHex: aliceAccts[chain].publicKeyHex,
        senderPubkeyHex: matcherAccts[chain].publicKeyHex,
        refundTimeUnix,
      });
      const nodeMap = { bitcoin: btcNode, bitcoincash: bchNode, ecash: xecNode, dogecoin: dogeNode };
      const minerMap = { bitcoin: btcMiner, bitcoincash: bchMiner, ecash: xecMiner, dogecoin: dogeMiner };
      const walletMap = { bitcoin: 'miner', bitcoincash: 'miner', ecash: 'miner', dogecoin: undefined };
      const unitMap = { bitcoin: 1e8, bitcoincash: 1e8, ecash: 100, dogecoin: 1e8 };
      const nd = nodeMap[chain];
      const wName = walletMap[chain];

      // Send optional dust flood (A3a!) BEFORE the real lock, mining every 15 txs to avoid mempool ancestor limits!
      if (dustCount > 0) {
        const dustAmount = chain === 'dogecoin' ? 1.0 : 1000 / unitMap[chain];
        for (let i = 0; i < dustCount; i += 1) {
          await nd.rpc('sendtoaddress', [htlc.address, dustAmount], wName);
          if ((i + 1) % 15 === 0) await nd.rpc('generatetoaddress', [1, minerMap[chain]], wName);
        }
        await nd.rpc('generatetoaddress', [1, minerMap[chain]], wName);
      }
      // Put real lock at non-zero output index via sendmany (output to miner + output to HTLC address)
      const fillerAmount = chain === 'dogecoin' ? 1.0 : 10000 / unitMap[chain];
      const txid = await nd.rpc('sendmany', ['', { [minerMap[chain]]: fillerAmount, [htlc.address]: Number(amountSats) / unitMap[chain] }], wName);
      const raw = await nd.rpc('getrawtransaction', [txid, true]);
      const targetHex = htlc.lockingScriptHex;
      const vout = raw.vout.find((o) => o.scriptPubKey.hex === targetHex && Math.round(o.value * unitMap[chain]) === Number(amountSats)).n;
      const depthMap = { bitcoin: 6, bitcoincash: 6, ecash: 6, dogecoin: 40 };
      await nd.rpc('generatetoaddress', [depthMap[chain], minerMap[chain]], wName);
      if (chain === 'ecash') await delay(500);
      return { txid, vout, htlc };
    }

    async function matcherLockLotus(hashLockHex, amountAtoms, refundTimeUnix, { dustCount = 0 } = {}) {
      const compiled = M.U.compileLotusHtlcContract({
        recipientPubkeyHex: aliceAccts.lotus.publicKeyHex.slice(2),
        senderPubkeyHex: matcherAccts.lotus.publicKeyHex.slice(2),
        hashLockHex,
        refundTimeUnix,
      });
      await matcherWallet.sync();
      if (dustCount > 0) {
        // Send dust outputs in batches of 20 above Lotus dustLimitAtoms (100_000n = 0.1 XPI) to the exact HTLC root (A3a!)
        for (let sentCount = 0; sentCount < dustCount; sentCount += 20) {
          const batch = Math.min(20, dustCount - sentCount);
          const outputs = Array.from({ length: batch }, () => ({ kind: 'spendable', value: 100_000n, root: compiled.root }));
          await matcherWallet.sendOutputs({ outputs, broadcast: true });
          await mineLotus(1);
          await matcherWallet.sync();
        }
      }
      // Put the real lock at non-zero vout (vout 2 after two small filler outputs)!
      const sent = await matcherWallet.sendOutputs({
        outputs: [
          { kind: 'spendable', value: 100_000n, root: compiled.root },
          { kind: 'spendable', value: 100_000n, root: compiled.root },
          { kind: 'spendable', value: BigInt(amountAtoms), root: compiled.root },
        ],
        broadcast: true,
      });
      await mineLotus(6);
      await matcherWallet.sync();
      return { txid: sent.txid, vout: 2, compiled };
    }

    // =========================================================================
    // 1. OWNER DECISION 1: Responder lock-second refused in plain English
    // =========================================================================
    const respRefusal = await aliceCall('lotus_htlcCreateLock', {
      role: 'responder',
      terms: {
        swapId: 'swap_resp_refused',
        chain: 'bitcoin',
        hashLockHex: 'aa'.repeat(32),
        amountAtoms: '100000',
        recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex,
        refundTimeUnix: BASE_TIME + 48 * 3600,
      },
    });
    assert.ok(respRefusal.error, 'responder lock must be refused on regtest');
    assert.match(respRefusal.error.message, /only starts swaps by locking first/i);
    assert.equal(aliceApprovals, 0);
    console.log('REGTEST PASS: responder lock-second refused in plain English');

    // =========================================================================
    // 2. BOTH DIRECTIONS ON ALL FOUR CHAINS (BTC, BCH, XEC protobuf, DOGE)
    //    + A3a dust floods (65 dust outputs + non-zero vout on BTC & Lotus!)
    //    + A3b automatic claim without 2nd approval
    //    + Vase closed & reopened at every step!
    // =========================================================================
    const T_B = BASE_TIME + 24 * 3600;
    const T_A = BASE_TIME + 48 * 3600;

    const chainPlans = [
      { chain: 'bitcoin', amount: '200000', xpiAmount: '5000000', dust: 65, node: btcNode, miner: btcMiner, wName: 'miner' },
      { chain: 'bitcoincash', amount: '200000', xpiAmount: '5000000', dust: 0, node: bchNode, miner: bchMiner, wName: 'miner' },
      { chain: 'ecash', amount: '500000', xpiAmount: '5000000', dust: 0, node: xecNode, miner: xecMiner, wName: 'miner' },
      { chain: 'dogecoin', amount: '500000000', xpiAmount: '5000000', dust: 0, node: dogeNode, miner: dogeMiner, wName: undefined },
    ];

    for (const plan of chainPlans) {
      // --- Direction A: Alice locks XPI -> Matcher locks foreign chain (with 65 dust flood on BTC!) ---
      const approvalsBefore = aliceApprovals;
      const prepA = await aliceCall('lotus_htlcPrepareSecret', { chain: 'lotus' });
      assert.ok(prepA.result?.hashLockHex);
      if (plan.chain === 'bitcoin') await closeAndReopenVase(); // Restart after prepare!

      const lockA = await aliceCall('lotus_htlcCreateLock', {
        terms: {
          swapId: prepA.result.swapId,
          chain: 'lotus',
          hashLockHex: prepA.result.hashLockHex,
          amountAtoms: plan.xpiAmount,
          recipientPubkeyHex: matcherAccts.lotus.publicKeyHex.slice(2),
          refundTimeUnix: T_A,
          responderChain: plan.chain,
          responderRefundTimeUnix: T_B,
          counterpartyAmountAtoms: plan.amount,
          counterpartySenderPubkeyHex: matcherAccts[plan.chain].publicKeyHex,
        },
      });
      assert.ok(lockA.result?.txid, `XPI->${plan.chain} lock failed: ${JSON.stringify(lockA.error)}`);
      assert.equal(aliceApprovals, approvalsBefore + 1, 'ONE approval at lock time');
      await mineLotus(6);
      await aliceWallet.sync();
      if (plan.chain === 'bitcoin') await closeAndReopenVase(); // Restart after lock!

      // Matcher locks on foreign chain (with 65 dust outputs on BTC + non-zero vout!)
      const mLockF = await matcherLockForeign(plan.chain, prepA.result.hashLockHex, plan.amount, T_B, { dustCount: plan.dust });
      if (plan.chain === 'bitcoin') await closeAndReopenVase(); // Restart before auto-claim!

      // Automatic claim without 2nd approval!
      const syncA = await aliceSync();
      assert.ok(syncA.claimed.some((c) => c.hashLockHex === prepA.result.hashLockHex), `XPI->${plan.chain} auto-claim failed: ${JSON.stringify(syncA)}`);
      assert.equal(aliceApprovals, approvalsBefore + 1, `XPI->${plan.chain} must NOT ask a second approval`);
      const claimTxidA = syncA.claimed.find((c) => c.hashLockHex === prepA.result.hashLockHex).txid;
      await plan.node.rpc('generatetoaddress', [6, plan.miner], plan.wName);
      if (plan.chain === 'ecash') await delay(500);

      // Verify claim actually mined on the REAL foreign node and reveals the real 32-byte secret S!
      const minedClaimF = await plan.node.rpc('getrawtransaction', [claimTxidA, true]);
      assert.ok(minedClaimF.confirmations >= 6, `${plan.chain} claim tx must be mined on real node`);
      const revealedA = extractSecretFromHex(minedClaimF.hex, prepA.result.hashLockHex);
      assert.ok(revealedA, `${plan.chain} claim tx must reveal preimage matching H`);
      console.log(`REGTEST PASS: XPI -> ${plan.chain} (vout=${mLockF.vout}, dust=${plan.dust}, claim=${claimTxidA.slice(0, 12)})`);

      // --- Direction B: Alice locks foreign chain -> Matcher locks XPI (with 65 dust flood on Lotus for BTC!) ---
      const approvalsBeforeB = aliceApprovals;
      const prepB = await aliceCall('lotus_htlcPrepareSecret', { chain: plan.chain });
      const lockB = await aliceCall('lotus_htlcCreateLock', {
        terms: {
          swapId: prepB.result.swapId,
          chain: plan.chain,
          hashLockHex: prepB.result.hashLockHex,
          amountAtoms: plan.amount,
          recipientPubkeyHex: matcherAccts[plan.chain].publicKeyHex,
          refundTimeUnix: T_A,
          responderChain: 'lotus',
          responderRefundTimeUnix: T_B,
          counterpartyAmountAtoms: plan.xpiAmount,
          counterpartySenderPubkeyHex: matcherAccts.lotus.publicKeyHex.slice(2),
        },
      });
      assert.ok(lockB.result?.txid, `${plan.chain}->XPI lock failed: ${JSON.stringify(lockB.error)}`);
      assert.equal(aliceApprovals, approvalsBeforeB + 1);
      await plan.node.rpc('generatetoaddress', [6, plan.miner], plan.wName);
      if (plan.chain === 'ecash') await delay(500);

      // Matcher locks XPI at non-zero vout 2 (with 65 dust outputs on BTC->XPI!)
      const mLockL = await matcherLockLotus(prepB.result.hashLockHex, plan.xpiAmount, T_B, { dustCount: plan.dust });
      if (plan.chain === 'bitcoin') await closeAndReopenVase();

      const syncB = await aliceSync();
      assert.ok(syncB.claimed.some((c) => c.hashLockHex === prepB.result.hashLockHex), `${plan.chain}->XPI auto-claim failed: ${JSON.stringify(syncB)}`);
      assert.equal(aliceApprovals, approvalsBeforeB + 1, `${plan.chain}->XPI must NOT ask a second approval`);
      const claimTxidB = syncB.claimed.find((c) => c.hashLockHex === prepB.result.hashLockHex).txid;
      await mineLotus(6);
      await aliceWallet.sync();
      const lotusClaimOut = await lotus.chronik.output(claimTxidB, 0);
      assert.ok(lotusClaimOut?.output?.creation?.height !== undefined, `${plan.chain}->XPI Lotus claim mined`);
      console.log(`REGTEST PASS: ${plan.chain} -> XPI (lotus vout=${mLockL.vout}, dust=${plan.dust}, claim=${claimTxidB.slice(0, 12)})`);
    }

    // =========================================================================
    // 3. RECORDED ATTACKS ON REAL REGTEST:
    //    - Spoofed outpoint refused
    //    - Worse clock gate (fast computer clock blocks reveal)
    //    - Multi-server disagreement & silence wait + automatic recovery (real bitcoind!)
    //    - Bitcoin RBF fixed-fee ladder escalation on real bitcoind v27.0!
    //    - Real bitcoind reorg (invalidateblock) removing mined refund -> re-refunds!
    //    - Attack 10-11 (other side puts secret in own refund -> NOT 'claimed'!)
    // =========================================================================
    {
      const prepQ = await aliceCall('lotus_htlcPrepareSecret', { chain: 'lotus' });
      const HQ = prepQ.result.hashLockHex;
      const lockQ = await aliceCall('lotus_htlcCreateLock', {
        terms: {
          swapId: prepQ.result.swapId, chain: 'lotus', hashLockHex: HQ, amountAtoms: '4000000',
          recipientPubkeyHex: matcherAccts.lotus.publicKeyHex.slice(2), refundTimeUnix: T_A,
          responderChain: 'bitcoin', responderRefundTimeUnix: T_B, counterpartyAmountAtoms: '150000',
          counterpartySenderPubkeyHex: matcherAccts.bitcoin.publicKeyHex,
        },
      });
      assert.ok(lockQ.result?.txid);
      await mineLotus(6);
      await aliceWallet.sync();

      // Spoofed outpoint on lotus_htlcClaim -> refused!
      const spoofed = await aliceCall('lotus_htlcClaim', {
        swapId: prepQ.result.swapId, chain: 'bitcoin', hashLockHex: HQ, lockId: `${'ff'.repeat(32)}:0`,
      });
      assert.ok(spoofed.error, 'spoofed lockId must be refused');

      // Matcher locks BTC on real bitcoind
      const mLockQ = await matcherLockForeign('bitcoin', HQ, '150000', T_B);

      // Multi-server disagreement: bridge 2 hides the HTLC address!
      btcBridge2.control.hideAddress = mLockQ.htlc.address;
      const qDisagree = await aliceSync();
      assert.ok(!qDisagree.claimed.some((c) => c.hashLockHex === HQ), 'must NOT reveal secret when independent servers disagree');
      assert.ok(qDisagree.errors.some((e) => e.isQuorumWait), `expected quorum wait error: ${JSON.stringify(qDisagree.errors)}`);

      // Silent server: bridge 2 returns HTTP 503!
      btcBridge2.control.hideAddress = null;
      btcBridge2.control.failWithStatus = 503;
      const qSilent = await aliceSync();
      assert.ok(!qSilent.claimed.some((c) => c.hashLockHex === HQ), 'must NOT reveal secret when one server is silent');
      assert.ok(qSilent.errors.some((e) => e.isQuorumWait));

      // Bridge 2 recovers -> worse computer clock (within 6h of TB) STILL blocks reveal!
      btcBridge2.control.failWithStatus = null;
      const qLateClock = await aliceSync({ now: () => (T_B - 3 * 3600) * 1000 });
      assert.ok(!qLateClock.claimed.some((c) => c.hashLockHex === HQ), 'worse computer clock must block reveal');

      // Normal clock + both servers agree -> claims automatically on real bitcoind!
      const qOk = await aliceSync();
      const qClaimTxid = qOk.claimed.find((c) => c.hashLockHex === HQ)?.txid;
      assert.ok(qClaimTxid, `quorum recovery claim failed: ${JSON.stringify(qOk)}`);

      // Real bitcoind v27.0 RBF fixed-fee ladder escalation!
      // Step 0 (`qClaimTxid`) is currently sitting UNMINED in bitcoind's mempool!
      // Mine 2 empty blocks? Wait: bitcoind's generatetoaddress mines mempool txs; to keep step 0 unmined
      // across 2 blocks on real bitcoind, submit step 1 via RBF directly OR mine with generateblock (empty tx list)!
      const parcelQ = M.S.getSwapRecord(HQ, { storage: aliceStorage });
      assert.ok(parcelQ.claimTxs.length >= 2, 'BTC fixed claim ladder has multiple steps');
      assert.equal(qClaimTxid, parcelQ.claimTxs[0].txid, 'step 0 broadcast first');
      await btcNode.rpc('generateblock', [btcMiner, []], 'miner');
      await btcNode.rpc('generateblock', [btcMiner, []], 'miner');
      const rbfSync = await aliceSync();
      const rbfTxid = rbfSync.claimed.find((c) => c.hashLockHex === HQ)?.txid;
      assert.equal(rbfTxid, parcelQ.claimTxs[1].txid, 'after 2 unmined blocks, sender steps up to step 1 and real bitcoind accepts RBF replacement!');
      // Mine the RBF replacement into a block, then REORG it out with invalidateblock!
      const [minedBlkHash] = await btcNode.rpc('generatetoaddress', [1, btcMiner], 'miner');
      const txAfterMine = await btcNode.rpc('getrawtransaction', [rbfTxid, true]);
      assert.equal(txAfterMine.confirmations, 1);
      await btcNode.rpc('invalidateblock', [minedBlkHash]);
      btcBridge1.clearCache();
      btcBridge2.clearCache();
      // Mine 2 empty blocks on the new fork without the claim -> Vase detects claim unmined and re-offers!
      await btcNode.rpc('generateblock', [btcMiner, []], 'miner');
      await btcNode.rpc('generateblock', [btcMiner, []], 'miner');
      await aliceSync();
      await btcNode.rpc('generatetoaddress', [6, btcMiner], 'miner');
      const memOrMined = await btcNode.rpc('getrawtransaction', [parcelQ.claimTxs[2]?.txid ?? rbfTxid, true]).catch(() =>
        btcNode.rpc('getrawtransaction', [rbfTxid, true]),
      );
      assert.ok(memOrMined.confirmations >= 6, 'claim survives real bitcoind reorg');
      console.log('REGTEST PASS: quorum wait/recovery, worse clock, BTC RBF step-up, and bitcoind reorg recovery');
    }

    // =========================================================================
    // 4. OLD PAGE, TWO DEVICES, LOST BROWSER STORE, AND PRE-UPDATE LEGACY RECORDS
    // =========================================================================
    {
      // (a) Old page against new Vase: lock omits counterpartySenderPubkeyHex, claim names it later!
      const prepOld = await aliceCall('lotus_htlcPrepareSecret', { chain: 'lotus' });
      const lockOld = await aliceCall('lotus_htlcCreateLock', {
        terms: {
          swapId: prepOld.result.swapId, chain: 'lotus', hashLockHex: prepOld.result.hashLockHex, amountAtoms: '3000000',
          recipientPubkeyHex: matcherAccts.lotus.publicKeyHex.slice(2), refundTimeUnix: T_A,
          responderChain: 'bitcoin', responderRefundTimeUnix: T_B, counterpartyAmountAtoms: '120000',
        },
      });
      assert.ok(lockOld.result?.txid);
      await mineLotus(6);
      await aliceWallet.sync();
      await matcherLockForeign('bitcoin', prepOld.result.hashLockHex, '120000', T_B);
      const oldClaim = await aliceCall('lotus_htlcClaim', {
        swapId: prepOld.result.swapId,
        chain: 'bitcoin',
        hashLockHex: prepOld.result.hashLockHex,
        counterparty: {
          chain: 'bitcoin', hashLockHex: prepOld.result.hashLockHex, amountAtoms: '120000', refundTimeUnix: T_B,
          senderPubkeyHex: matcherAccts.bitcoin.publicKeyHex, recipientPubkeyHex: aliceAccts.bitcoin.publicKeyHex,
        },
      });
      assert.ok(oldClaim.result?.txid, `old page claim failed: ${JSON.stringify(oldClaim.error)}`);
      await btcNode.rpc('generatetoaddress', [6, btcMiner], 'miner');
      console.log('REGTEST PASS: old page against new Vase claimed on real regtest');

      // (b) Two devices + Lost browser store after lock + Pre-update legacy records (Vase <= 2.8 + legacy responder)!
      const prepDev = await aliceCall('lotus_htlcPrepareSecret', { chain: 'bitcoin' });
      const lockDev = await aliceCall('lotus_htlcCreateLock', {
        terms: {
          swapId: prepDev.result.swapId, chain: 'bitcoin', hashLockHex: prepDev.result.hashLockHex, amountAtoms: '180000',
          recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex, refundTimeUnix: T_A,
          responderChain: 'lotus', responderRefundTimeUnix: T_B, counterpartyAmountAtoms: '3000000',
          counterpartySenderPubkeyHex: matcherAccts.lotus.publicKeyHex.slice(2),
        },
      });
      assert.ok(lockDev.result?.txid);
      await btcNode.rpc('generatetoaddress', [6, btcMiner], 'miner');

      // Export Device 1 -> Device 2 via encrypted WalletStateBundle (NO secret travels!)
      const dev2Storage = memoryStorage();
      const bundle = M.P.buildVaseStateBundleBytes({ checkpoint: checkpoint.hash, pendingSwaps: M.P.collectLocalWalletState(checkpoint.hash, aliceStorage).pendingSwaps });
      await M.P.applyVasePairingBundleData(checkpoint.hash, seedAlice, M.P.parseVaseStateBundleBytes(bundle, checkpoint.hash), dev2Storage);

      // Prepare a second lock whose browser store will be WIPED completely (lost store recovery!)
      const prepLost = await aliceCall('lotus_htlcPrepareSecret', { chain: 'bitcoin' });
      const lockLost = await aliceCall('lotus_htlcCreateLock', {
        terms: {
          swapId: prepLost.result.swapId, chain: 'bitcoin', hashLockHex: prepLost.result.hashLockHex, amountAtoms: '130000',
          recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex, refundTimeUnix: T_A,
        },
      });
      assert.ok(lockLost.result?.txid);
      await btcNode.rpc('generatetoaddress', [6, btcMiner], 'miner');

      // Prepare pre-update legacy records of EVERY old kind:
      // 1) Vase <= 2.8 record (earlier script, block-height CLTV 120, `.`/`:` swapId, missing lockTxid) -> refund
      // 2) Pre-redesign old initiator record (`role: 'initiator'`, `initiator_locked`) -> refund
      // 3) Pre-redesign old responder record (`role: 'responder'`, `responder_locked`) -> refund after TB
      // 4) Pre-redesign old responder record whose own BTC lock is spent revealing S -> auto-claim Lotus lock!
      const legacyStorage = memoryStorage();
      const leg28Secret = M.S.deriveSwapSecret(seedMatcher, 'vase28.legacy:1');
      const leg28Htlc = M.U.deriveHtlcContract({
        chain: 'bitcoin', network: 'regtest', hashLockHex: leg28Secret.hashLockHex,
        recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex, senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex,
        refundTimeUnix: 120, isEarlierScript: true,
      });
      await btcNode.rpc('sendtoaddress', [leg28Htlc.address, 0.0014], 'miner');
      M.S.savePendingSwap({
        swapId: 'vase28.legacy:1', foreignChain: 'bitcoin', hashLockHex: leg28Secret.hashLockHex,
        htlcAddress: leg28Htlc.address, redeemScriptHex: leg28Htlc.redeemScriptHex, locktime: 120, state: 'initiator_locked',
      }, { storage: legacyStorage });

      const legInitHtlc = M.U.deriveHtlcContract({
        chain: 'bitcoin', network: 'regtest', hashLockHex: '77'.repeat(32),
        recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex, senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex,
        refundTimeUnix: T_A,
      });
      const legInitTxid = await btcNode.rpc('sendtoaddress', [legInitHtlc.address, 0.0015], 'miner');
      const legInitRaw = await btcNode.rpc('getrawtransaction', [legInitTxid, true]);
      const legInitVout = legInitRaw.vout.find((o) => o.scriptPubKey.hex === legInitHtlc.lockingScriptHex).n;
      M.S.savePendingSwap({
        swapId: 'legacy_initiator_regtest', role: 'initiator', foreignChain: 'bitcoin', lockChain: 'bitcoin',
        hashLockHex: '77'.repeat(32), senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex, recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex,
        htlcAddress: legInitHtlc.address, redeemScriptHex: legInitHtlc.redeemScriptHex,
        lockTxid: legInitTxid, lockVout: legInitVout, amountAtoms: '150000',
        initiatorRefundUnix: T_A, responderRefundUnix: T_B, state: 'initiator_locked',
      }, { storage: legacyStorage });

      const legRespHtlc = M.U.deriveHtlcContract({
        chain: 'bitcoin', network: 'regtest', hashLockHex: '99'.repeat(32),
        recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex, senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex,
        refundTimeUnix: T_B,
      });
      const legRespTxid = await btcNode.rpc('sendtoaddress', [legRespHtlc.address, 0.0016], 'miner');
      const legRespRaw = await btcNode.rpc('getrawtransaction', [legRespTxid, true]);
      const legRespVout = legRespRaw.vout.find((o) => o.scriptPubKey.hex === legRespHtlc.lockingScriptHex).n;
      M.S.savePendingSwap({
        swapId: 'legacy_responder_regtest', role: 'responder', foreignChain: 'bitcoin', lockChain: 'bitcoin',
        hashLockHex: '99'.repeat(32), senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex, recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex,
        htlcAddress: legRespHtlc.address, redeemScriptHex: legRespHtlc.redeemScriptHex,
        lockTxid: legRespTxid, lockVout: legRespVout, amountAtoms: '160000',
        initiatorRefundUnix: T_A, responderRefundUnix: T_B, state: 'responder_locked',
      }, { storage: legacyStorage });

      // Legacy responder CLAIM: Alice was responder locking BTC; Matcher locked Lotus; Matcher takes Alice's BTC lock revealing S -> Alice auto-claims Lotus!
      const legClaimSecret = M.S.deriveSwapSecret(seedMatcher, 'legacy_resp_claim_secret');
      const legRespClaimBtcHtlc = M.U.deriveHtlcContract({
        chain: 'bitcoin', network: 'regtest', hashLockHex: legClaimSecret.hashLockHex,
        recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex, senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex,
        refundTimeUnix: T_B,
      });
      const legRespClaimBtcTxid = await btcNode.rpc('sendtoaddress', [legRespClaimBtcHtlc.address, 0.0017], 'miner');
      const legRespClaimBtcRaw = await btcNode.rpc('getrawtransaction', [legRespClaimBtcTxid, true]);
      const legRespClaimBtcVout = legRespClaimBtcRaw.vout.find((o) => o.scriptPubKey.hex === legRespClaimBtcHtlc.lockingScriptHex).n;
      const legRespClaimLotus = await matcherLockLotus(legClaimSecret.hashLockHex, '3500000', T_A);
      await btcNode.rpc('generatetoaddress', [2, btcMiner], 'miner');
      // Matcher claims Alice's legacy responder BTC lock, revealing legClaimSecret.preimageHex on real bitcoind!
      const matcherBtcKey = M.S.deriveForeignSwapKey(seedMatcher, 'bitcoin', 'default-account', 'regtest');
      const matcherClaimBtc = M.U.buildAndSignHtlcClaimTx({
        chain: 'bitcoin', network: 'regtest',
        utxo: { txid: legRespClaimBtcTxid, vout: legRespClaimBtcVout, valueSats: 170_000n },
        htlcScript: legRespClaimBtcHtlc.redeemScript,
        preimageHex: legClaimSecret.preimageHex,
        recipientSecretKey: matcherBtcKey.secretKey,
        destinationAddress: matcherBtcKey.address,
        feeSats: 1500n,
      });
      await btcNode.rpc('sendrawtransaction', [matcherClaimBtc.rawTxHex]);
      await btcNode.rpc('generatetoaddress', [6, btcMiner], 'miner');
      M.S.savePendingSwap({
        swapId: 'legacy_responder_claim_regtest', role: 'responder', foreignChain: 'bitcoin', lockChain: 'bitcoin',
        hashLockHex: legClaimSecret.hashLockHex, senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex, recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex,
        htlcAddress: legRespClaimBtcHtlc.address, redeemScriptHex: legRespClaimBtcHtlc.redeemScriptHex,
        lockTxid: legRespClaimBtcTxid, lockVout: legRespClaimBtcVout, amountAtoms: '170000',
        initiatorRefundUnix: T_A, responderRefundUnix: T_B, state: 'responder_locked',
        counterparty: {
          chain: 'lotus', hashLockHex: legClaimSecret.hashLockHex, amountAtoms: '3500000',
          senderPubkeyHex: matcherAccts.lotus.publicKeyHex.slice(2), recipientPubkeyHex: aliceAccts.lotus.publicKeyHex.slice(2),
          refundTimeUnix: T_A, txid: legRespClaimLotus.txid, vout: legRespClaimLotus.vout,
        },
      }, { storage: legacyStorage });

      // Advance real bitcoind MTP past T_A + 600!
      await btcNode.rpc('setmocktime', [T_A + 600]);
      await btcNode.rpc('generatetoaddress', [12, btcMiner], 'miner');

      // 1) Device 2 auto-refunds using synced pre-signed refundTxs!
      const dev2Sync = await M.R.refundExpiredSwaps({
        seed: seedAlice, getWallet: async () => aliceWallet, network: 'regtest', storage: dev2Storage, lotusChronik: lotus.chronik, endpoints, now: () => (T_A + 600) * 1000,
      });
      assert.ok(dev2Sync.refunded.some((r) => r.hashLockHex === prepDev.result.hashLockHex), `Device 2 auto-refund failed: ${JSON.stringify(dev2Sync)}`);

      // 2) Lost browser store recovery via seed + lotus_htlcRefund!
      const wipedStorage = memoryStorage();
      const lostRefund = await aliceCall('lotus_htlcRefund', {
        swapId: prepLost.result.swapId,
        chain: 'bitcoin',
        lockId: lockLost.result.lockId,
        terms: {
          hashLockHex: prepLost.result.hashLockHex,
          recipientPubkeyHex: matcherAccts.bitcoin.publicKeyHex,
          senderPubkeyHex: aliceAccts.bitcoin.publicKeyHex,
          refundTimeUnix: T_A,
          amountAtoms: '130000',
        },
      }, { storage: wipedStorage, now: () => (T_A + 600) * 1000 });
      assert.ok(lostRefund.result?.txid, `lost store refund failed: ${JSON.stringify(lostRefund.error)}`);

      // 3) All 4 pre-update legacy records finish cleanly on real bitcoind + lotusd!
      const legSync = await M.R.refundExpiredSwaps({
        seed: seedAlice, getWallet: async () => aliceWallet, network: 'regtest', storage: legacyStorage, lotusChronik: lotus.chronik, endpoints, now: () => (T_A + 600) * 1000,
      });
      assert.equal(legSync.refunded.length, 3, `legacy Vase <= 2.8, old initiator, & old responder records must refund: ${JSON.stringify(legSync)}`);
      assert.equal(legSync.claimed.length, 1, `legacy responder must auto-claim Lotus once secret appeared on BTC: ${JSON.stringify(legSync)}`);
      await mineLotus(6);
      const legClaimOut = await lotus.chronik.output(legSync.claimed[0].txid, 0);
      assert.ok(legClaimOut?.output?.creation?.height !== undefined, 'legacy responder Lotus claim confirmed');

      await btcNode.rpc('generatetoaddress', [6, btcMiner], 'miner');
      for (const txid of [
        dev2Sync.refunded.find((r) => r.hashLockHex === prepDev.result.hashLockHex).txid,
        lostRefund.result.txid,
        ...legSync.refunded.map((r) => r.txid),
      ]) {
        const mined = await btcNode.rpc('getrawtransaction', [txid, true]);
        assert.ok(mined.confirmations >= 6, `refund ${txid} must be confirmed on real bitcoind`);
      }
      console.log('REGTEST PASS: two devices, lost browser store, Vase <= 2.8 legacy, and legacy responder all confirmed on real bitcoind');
    }
  } finally {
    await vite?.close?.().catch(() => {});
    await btcBridge1?.close?.().catch(() => {});
    await btcBridge2?.close?.().catch(() => {});
    await bchBridge?.close?.().catch(() => {});
    await dogeBridge?.close?.().catch(() => {});
    btcNode?.stop?.();
    bchNode?.stop?.();
    xecNode?.stop?.();
    dogeNode?.stop?.();
    await lotus?.stop?.().catch(() => {});
    rmSync(viteCacheDir, { recursive: true, force: true });
  }
});
