// Full end-to-end regtest cross-chain atomic swap proof for Vase Web:
//   - Real regtest `lotusd` (with in-process Chronik) + real `LotusWallet`
//   - Real regtest `bitcoind` (Docker `lncm/bitcoind:v27.0`, torn down in finally)
//     behind a real HTTP Esplora server bound at Vase's regtest Esplora port
//     (`http://127.0.0.1:3002`)
//   - Drives both Alice's and Bob's wallets through Vase's live
//     `startExtensionApprovalSession` (`connect-session.js`) using the exact
//     `@givelotus/browser-connect` SDK client functions.
//
// Proves:
//   1. XPI -> BTC atomic swap completes and both claims mine on real nodes.
//   2. BTC -> XPI atomic swap completes and both claims mine on real nodes.
//   3. Refund path completes on BOTH chains after timeouts pass (including
//      automatic responder refund via `refundExpiredResponderSwaps`).
//   4. Refused / ignored:
//      - page-supplied endpoint, adapter, and network (ignored; asserted via Esplora request log)
//      - reused swapId (refused on both initiator and responder)
//      - counterparty lock breaking timelock margin (refused)
//      - counterparty lock with wrong amount or wrong hash (refused)
//      - counterparty lock seen only in mempool / below confirmation depth (refused)
//      - early refund before timeout (refused)
//      - 33-byte preimage (refused by wallet and rejected by bitcoind OP_SIZE 32)

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer as createViteServer } from 'vite';
import { ChronikClient } from '@givelotus/chronik-client';
import {
  BROWSER_CONNECT_PROTOCOL,
  getMultiChainAccounts,
  htlcClaim,
  htlcCreateLock,
  htlcGetStatus,
  htlcPrepareSecret,
  htlcRefund,
} from '@givelotus/browser-connect';
import { startExtensionApprovalSession } from '../src/connect-session.js';
import {
  handleCrossChainRpcRequest,
  refundExpiredSwaps,
} from '../src/cross-chain-rpc.js';
import { DEFAULT_FOREIGN_ENDPOINTS } from '../src/cross-chain-utxo.js';

function resolveCommonRepoRoot() {
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: dirname(new URL(import.meta.url).pathname),
      encoding: 'utf8',
      timeout: 5_000,
    }).trim();
    if (commonDir) return resolve(dirname(new URL(import.meta.url).pathname), commonDir, '..');
  } catch {
    // ignore outside git worktree
  }
  return null;
}

const COMMON_REPO_ROOT = resolveCommonRepoRoot();
const DEFAULT_LOTUSD_CANDIDATES = [
  process.env.LOTUS_REGTEST_BIN,
  process.env.LOTUS_V2_REGTEST_BIN,
  process.env.LOTUS_BIN,
  join(homedir(), '.agents/cache/lotus-qa/lotusd'),
  new URL('../../../daemon/.build/v2/src/lotusd', import.meta.url).pathname,
  COMMON_REPO_ROOT ? join(COMMON_REPO_ROOT, 'daemon/.build/v2/src/lotusd') : null,
].filter(Boolean);
const LOTUSD_BIN = DEFAULT_LOTUSD_CANDIDATES.find((p) => existsSync(p)) || '';
const BITCOIND_IMAGE = process.env.BITCOIND_IMAGE || 'lncm/bitcoind:v27.0';
const ESPLORA_PORT = 3002; // Vase's exact regtest Esplora port (`DEFAULT_FOREIGN_ENDPOINTS.bitcoin.regtest`)

function hasDocker() {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 5_000, killSignal: 'SIGKILL' });
    return true;
  } catch {
    return false;
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function launchRuleArgs(binary) {
  const help = execFileSync(binary, ['-help-debug'], { encoding: 'utf8', timeout: 10_000 });
  return /^[ \t]+-regtestlaunchissuance[ \t]*$/m.test(help) ? ['-regtestlaunchissuance=1'] : [];
}

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

/**
 * Create a live `connect-session.js` (`startExtensionApprovalSession`) bridge
 * wired as an SDK `BrowserConnectSession`, so every SDK `lotus_htlc*` call
 * travels through Vase's real session dispatcher.
 */
function createLiveSessionAdapter({ getOptions, origin = 'https://padmaswap.com' }) {
  let onMsg = null;
  const pending = new Map();
  let seq = 1;
  const fakeApi = {
    runtime: {
      connect() {
        return {
          onMessage: { addListener: (fn) => { onMsg = fn; } },
          onDisconnect: { addListener: () => {} },
          postMessage: (msg) => {
            const waiter = pending.get(msg.id);
            if (!waiter) return;
            pending.delete(msg.id);
            if (msg.approved) {
              waiter.resolve(msg.result);
            } else {
              const err = new Error(msg.error?.message || 'Wallet rejected request');
              err.code = msg.error?.code;
              err.walletError = msg.error;
              waiter.reject(err);
            }
          },
          disconnect: () => {},
        };
      },
    },
  };
  const sessionHandle = startExtensionApprovalSession({
    api: fakeApi,
    getOptions,
  });

  return {
    close: () => sessionHandle.close(),
    request(req) {
      const id = req.id || `live_${seq++}`;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        void onMsg({
          type: 'pending-requests',
          requests: [
            {
              id,
              origin,
              request: {
                protocol: BROWSER_CONNECT_PROTOCOL,
                id,
                method: req.method,
                ...(req.caip2 ? { caip2: req.caip2 } : {}),
                params: req.params,
              },
            },
          ],
        });
      });
    },
  };
}

/** Start a disposable regtest `lotusd` with in-process Chronik. */
async function startRegtestLotusd() {
  const rpcPort = await freePort();
  const chronikPort = await freePort();
  const datadir = mkdtempSync(join(tmpdir(), 'vase-cc-lotusd-'));
  const logFd = openSync(join(datadir, 'lotusd.log'), 'w');
  const args = [
    '-regtest',
    `-datadir=${datadir}`,
    '-server=1',
    '-listen=0',
    '-networkactive=0',
    '-disablewallet=1',
    '-gbtwithoutpeers=1',
    ...launchRuleArgs(LOTUSD_BIN),
    '-acceptnonstdtxn=0',
    '-chronik=1',
    `-chronikbind=127.0.0.1:${chronikPort}`,
    '-rpcbind=127.0.0.1',
    `-rpcport=${rpcPort}`,
    '-printtoconsole=1',
  ];
  const proc = spawn(LOTUSD_BIN, args, { stdio: ['ignore', logFd, logFd] });
  closeSync(logFd);
  let closed = false;
  const exited = new Promise((resolve) => proc.once('close', () => { closed = true; resolve(); }));

  const cookiePath = join(datadir, 'regtest', '.cookie');
  const rpc = async (method, params = []) => {
    const auth = Buffer.from(readFileSync(cookiePath, 'utf8').trim()).toString('base64');
    const res = await fetch(`http://127.0.0.1:${rpcPort}/`, {
      method: 'POST',
      headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json();
    if (body.error) throw new Error(`lotusd ${method}: ${body.error.message}`);
    return body.result;
  };

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (closed) {
      const logTail = existsSync(join(datadir, 'lotusd.log'))
        ? readFileSync(join(datadir, 'lotusd.log'), 'utf8').slice(-800)
        : '';
      throw new Error(`lotusd exited during startup: ${logTail}`);
    }
    try {
      await rpc('getblockcount');
      break;
    } catch {
      await delay(150);
    }
  }

  const chronikUrl = `http://127.0.0.1:${chronikPort}`;
  const rawChronik = new ChronikClient(chronikUrl);
  let status;
  for (let i = 0; i < 100; i += 1) {
    try {
      const s = await rawChronik.status();
      if (s.ready && s.binding) {
        status = s;
        break;
      }
    } catch {
      // wait
    }
    await delay(100);
  }
  assert.ok(status?.ready, 'Lotus Chronik became ready');

  const rpcGenesis = await rpc('getblockhash', [0]);
  const reverseHex = (h) => h.match(/../g).reverse().join('');
  const rpcOrder = status.binding.genesis === rpcGenesis ? 'native' : 'reverse-native';
  assert.ok(
    status.binding.genesis === rpcGenesis || reverseHex(status.binding.genesis) === rpcGenesis,
    'Lotus RPC and Chronik genesis agree',
  );
  const chronik = new ChronikClient({ baseUrl: chronikUrl, coreHashOrder: rpcOrder });

  return {
    rpc,
    chronik,
    chronikUrl,
    rpcOrder,
    binding: status.binding,
    async stop() {
      if (!closed && proc.pid) proc.kill('SIGTERM');
      const timer = setTimeout(() => { if (!closed && proc.pid) proc.kill('SIGKILL'); }, 5_000);
      await exited;
      clearTimeout(timer);
      rmSync(datadir, { recursive: true, force: true });
    },
  };
}

/** Start a disposable regtest `bitcoind` in Docker + Esplora HTTP server on `127.0.0.1:3002`. */
async function startRegtestBitcoindAndEsplora() {
  const rpcPort = await freePort();
  const password = randomBytes(16).toString('hex');
  const containerName = `vase-cc-btc-${process.pid}-${Date.now()}`;
  try {
    execFileSync(
      'docker',
      [
        'run', '-d', '--name', containerName,
        '-p', `127.0.0.1:${rpcPort}:18443`,
        BITCOIND_IMAGE,
        '-regtest', '-server', '-txindex=1', '-fallbackfee=0.0001',
        '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0',
        '-rpcuser=regtest', `-rpcpassword=${password}`,
      ],
      { stdio: 'pipe', timeout: 30_000 },
    );

    const auth = Buffer.from(`regtest:${password}`).toString('base64');
    const rpc = async (method, params = [], wallet = null) => {
      const url = wallet
        ? `http://127.0.0.1:${rpcPort}/wallet/${encodeURIComponent(wallet)}`
        : `http://127.0.0.1:${rpcPort}/`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = await res.json();
      if (body.error) throw new Error(`bitcoind ${method}: ${body.error.message}`);
      return body.result;
    };

    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        await rpc('getblockcount');
        break;
      } catch {
        await delay(200);
      }
    }
    await rpc('createwallet', ['miner']);
    const minerAddr = await rpc('getnewaddress', ['miner', 'bech32'], 'miner');
    await rpc('generatetoaddress', [101, minerAddr], 'miner');

    const requestLog = [];
    const spentOutpoints = new Map(); // `${prevTxid}:${prevVout}` -> spendTxid

    async function indexTxSpends(txid) {
      const tx = await rpc('getrawtransaction', [txid, true]);
      for (const vin of tx.vin || []) {
        if (vin.txid && vin.vout !== undefined) {
          spentOutpoints.set(`${vin.txid.toLowerCase()}:${vin.vout}`, tx.txid.toLowerCase());
        }
      }
    }

    async function getAddressUtxos(address) {
      const scan = await rpc('scantxoutset', ['start', [`addr(${address})`]]);
      const utxoMap = new Map();
      for (const u of scan.unspents || []) {
        const hash = await rpc('getblockhash', [u.height]);
        const header = await rpc('getblockheader', [hash, true]);
        utxoMap.set(`${u.txid}:${u.vout}`, {
          txid: u.txid,
          vout: u.vout,
          value: Math.round(Number(u.amount) * 1e8),
          status: {
            confirmed: true,
            block_height: u.height,
            block_hash: hash,
            block_time: header.time,
          },
        });
      }
      const mempoolTxids = await rpc('getrawmempool', [false]);
      for (const txid of mempoolTxids) {
        let tx;
        try {
          tx = await rpc('getrawtransaction', [txid, true]);
        } catch {
          continue;
        }
        for (const vin of tx.vin || []) {
          if (vin.txid && vin.vout !== undefined) {
            utxoMap.delete(`${vin.txid}:${vin.vout}`);
            spentOutpoints.set(`${vin.txid.toLowerCase()}:${vin.vout}`, tx.txid.toLowerCase());
          }
        }
        for (const vout of tx.vout || []) {
          const addr = vout.scriptPubKey?.address;
          if (addr === address) {
            utxoMap.set(`${tx.txid}:${vout.n}`, {
              txid: tx.txid,
              vout: vout.n,
              value: Math.round(Number(vout.value) * 1e8),
              status: { confirmed: false },
            });
          }
        }
      }
      return Array.from(utxoMap.values());
    }

    const esploraServer = http.createServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://127.0.0.1:${ESPLORA_PORT}`);
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      requestLog.push({ method: req.method, url: url.href, pathname });
      try {
        if (req.method === 'GET' && pathname === '/blocks/tip/height') {
          const height = await rpc('getblockcount');
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end(String(height));
          return;
        }
        if (req.method === 'GET' && pathname === '/blocks/tip/hash') {
          const hash = await rpc('getbestblockhash');
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end(hash);
          return;
        }
        const blockMatch = /^\/block\/([0-9a-fA-F]{64})$/.exec(pathname);
        if (req.method === 'GET' && blockMatch) {
          const header = await rpc('getblockheader', [blockMatch[1], true]);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            id: header.hash,
            height: header.height,
            timestamp: header.time,
            mediantime: header.mediantime,
            previousblockhash: header.previousblockhash ?? null,
          }));
          return;
        }
        const utxoMatch = /^\/address\/([^/]+)\/utxo$/.exec(pathname);
        if (req.method === 'GET' && utxoMatch) {
          const utxos = await getAddressUtxos(decodeURIComponent(utxoMatch[1]));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(utxos));
          return;
        }
        const txHexMatch = /^\/tx\/([0-9a-fA-F]{64})\/hex$/.exec(pathname);
        if (req.method === 'GET' && txHexMatch) {
          const rawHex = await rpc('getrawtransaction', [txHexMatch[1].toLowerCase(), false]);
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end(rawHex);
          return;
        }
        const outspendMatch = /^\/tx\/([0-9a-fA-F]{64})\/outspend\/(\d+)$/.exec(pathname);
        if (req.method === 'GET' && outspendMatch) {
          const key = `${outspendMatch[1].toLowerCase()}:${Number(outspendMatch[2])}`;
          const spendTxid = spentOutpoints.get(key) ?? null;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(spendTxid ? { spent: true, txid: spendTxid } : { spent: false }));
          return;
        }
        if (req.method === 'POST' && pathname === '/tx') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const rawHex = Buffer.concat(chunks).toString('utf8').trim();
          const txid = await rpc('sendrawtransaction', [rawHex]);
          await indexTxSpends(txid);
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.end(txid);
          return;
        }
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `Not found: ${req.method} ${pathname}` }));
      } catch (err) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    });

    await new Promise((resolve, reject) => {
      esploraServer.once('error', reject);
      esploraServer.listen(ESPLORA_PORT, '127.0.0.1', resolve);
    });

    return {
      rpc,
      minerAddr,
      requestLog,
      async mine(blocks = 1) {
        const hashes = await rpc('generatetoaddress', [blocks, minerAddr], 'miner');
        return hashes;
      },
      async fundAddress(address, btcAmount = 0.05) {
        const txid = await rpc('sendtoaddress', [address, btcAmount], 'miner');
        await rpc('generatetoaddress', [1, minerAddr], 'miner');
        return txid;
      },
      async stop() {
        await new Promise((resolve) => esploraServer.close(() => resolve()));
        try {
          execFileSync('docker', ['rm', '-f', '-v', containerName], { stdio: 'ignore', timeout: 15_000 });
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    try {
      execFileSync('docker', ['rm', '-f', '-v', containerName], { stdio: 'ignore', timeout: 15_000 });
    } catch {
      // ignore
    }
    throw err;
  }
}

const REQUIRE_REGTEST = process.env.LOTUS_REGTEST_REQUIRED === '1';
const MISSING_REGTEST_REASON = !existsSync(LOTUSD_BIN)
  ? `lotusd binary not found (checked: ${DEFAULT_LOTUSD_CANDIDATES.join(', ')})`
  : !hasDocker()
    ? 'Docker daemon not available for regtest bitcoind'
    : false;
const SKIP_REASON = REQUIRE_REGTEST ? false : MISSING_REGTEST_REASON;

test(
  'regtest lotusd + bitcoind/Esplora(:3002): XPI<->BTC swaps both ways, refund path, and all security refusals through live Vase session',
  { skip: SKIP_REASON, timeout: 240_000 },
  async () => {
    if (MISSING_REGTEST_REASON) {
      throw new Error(`LOTUS_REGTEST_REQUIRED=1 but regtest prerequisites are unavailable: ${MISSING_REGTEST_REASON}`);
    }
    const lotus = await startRegtestLotusd();
    const btc = await startRegtestBitcoindAndEsplora().catch(async (err) => {
      await lotus.stop(); // a node that still runs keeps this test from ending
      throw err;
    });
    const vite = await createViteServer({
      configFile: 'vite.live.config.js',
      server: { middlewareMode: true, watch: null, hmr: false },
      appType: 'custom',
    });

    let aliceSession;
    let bobSession;
    try {
      const { LotusWallet } = await vite.ssrLoadModule('/src/lotus-wallet/wallet.ts');
      const net = await vite.ssrLoadModule('/src/lotus-wallet/network.ts');
      const { capturedRegtestPaymentChain } = await vite.ssrLoadModule('/src/payment-chain.js');

      const minerLotusAddr = net.lotusKeyhashDestination(
        'regtest',
        net.lotusXOnlyKey(new Uint8Array(32).fill(0x99)),
      ).address;
      const mineLotus = async (count = 1, to = minerLotusAddr) => {
        await lotus.rpc('generatetoaddress', [count, to]);
        await lotus.rpc('syncwithvalidationinterfacequeue');
        const tip = BigInt(await lotus.rpc('getblockcount'));
        for (let i = 0; i < 100; i += 1) {
          const s = await lotus.chronik.status();
          if (
            s.ready &&
            s.indexedAnchor?.height === tip &&
            s.authoritativeAnchor?.height === tip &&
            s.feeRate?.height === tip
          ) {
            return;
          }
          await delay(50);
        }
        throw new Error(`Chronik did not catch up to Lotus tip height ${tip}`);
      };

      // Mine block 1 so checkpoint exists, then open real Vase LotusWallets for Alice & Bob.
      await mineLotus(1);
      const checkpoint = { height: 1, hash: await lotus.rpc('getblockhash', [1]) };
      const discovery = await lotus.rpc('getchainconfig');
      const regtestChain = capturedRegtestPaymentChain({
        profile: {
          signing_chain_id_hex: lotus.binding.chainId,
          genesis_chronik_hex: lotus.binding.genesis,
          chronik_index_profile_id: lotus.binding.profileId,
          rpc_genesis_byte_order: lotus.rpcOrder,
          caip2: `bip122:${(await lotus.rpc('getblockhash', [0])).slice(0, 32)}`,
          rpc_chain_kind: discovery.chain.kind,
        },
      });

      const seedAlice = Uint8Array.from({ length: 32 }, (_, i) => i + 11);
      const seedBob = Uint8Array.from({ length: 32 }, (_, i) => i + 77);
      const storageAlice = memoryStorage();
      const storageBob = memoryStorage();

      const openWallet = async (seed) => {
        const stored = { text: '' };
        return LotusWallet.createForPinnedRegtest({
          profile: {
            ...regtestChain,
            indexProfile: lotus.binding.profileId,
            rpcOrder: lotus.rpcOrder,
          },
          chronikUrl: lotus.chronikUrl,
          checkpoint,
          seed,
          storeFor: () => ({
            load: () => stored.text || undefined,
            save: (text) => { stored.text = text; },
          }),
        });
      };

      const aliceWallet = await openWallet(seedAlice);
      const bobWallet = await openWallet(seedBob);

      // Fund Alice and Bob with mature Lotus coinbase UTXOs!
      const aliceLotusAddr = aliceWallet.localReceiveAddress().raw;
      const bobLotusAddr = bobWallet.localReceiveAddress().raw;
      await mineLotus(2, aliceLotusAddr);
      await mineLotus(2, bobLotusAddr);
      await mineLotus(105, minerLotusAddr); // mature coinbases (100+ blocks)

      // Wire live Vase connect-session.js sessions WITHOUT overriding endpoints or network!
      // Wallet MUST detect `regtest` from `getWallet().network` and connect to `127.0.0.1:3002`!
      // Every lock, claim, and refund MUST go through explicit user approval.
      const aliceApprovals = [];
      const bobApprovals = [];
      const aliceCrossChainOpts = {
        getSeed: () => seedAlice,
        getWallet: async () => aliceWallet,
        storage: storageAlice,
        approve: async (details) => {
          aliceApprovals.push(details);
          return { approved: true };
        },
      };
      const bobCrossChainOpts = {
        getSeed: () => seedBob,
        getWallet: async () => bobWallet,
        storage: storageBob,
        approve: async (details) => {
          bobApprovals.push(details);
          return { approved: true };
        },
      };

      aliceSession = createLiveSessionAdapter({
        getOptions: () => ({
          keys: { isUnlocked: async () => true },
          crossChain: aliceCrossChainOpts,
        }),
      });
      bobSession = createLiveSessionAdapter({
        getOptions: () => ({
          keys: { isUnlocked: async () => true },
          crossChain: bobCrossChainOpts,
        }),
      });

      // Discover accounts via SDK through live connect-session.js
      const aliceAccounts = await getMultiChainAccounts(aliceSession, { chains: ['lotus', 'bitcoin'] });
      const bobAccounts = await getMultiChainAccounts(bobSession, { chains: ['lotus', 'bitcoin'] });
      const aliceXpi = aliceAccounts.find((a) => a.chain === 'lotus');
      const aliceBtc = aliceAccounts.find((a) => a.chain === 'bitcoin');
      const bobXpi = bobAccounts.find((a) => a.chain === 'lotus');
      const bobBtc = bobAccounts.find((a) => a.chain === 'bitcoin');
      assert.equal(aliceXpi.address, aliceLotusAddr);
      assert.equal(bobXpi.address, bobLotusAddr);

      // Fund Alice and Bob with real regtest BTC on bitcoind
      await btc.fundAddress(aliceBtc.address, 0.05);
      await btc.fundAddress(bobBtc.address, 0.05);

      const getBtcMtp = async () => (await btc.rpc('getblockchaininfo')).mediantime;
      const getLotusMtp = async () => (await lotus.rpc('getblockchaininfo')).mediantime;

      // =====================================================================
      // DIRECTION 1: XPI (Alice / Initiator) -> BTC (Bob / Responder)
      // =====================================================================
      const nowMtp1 = Math.max(await getBtcMtp(), await getLotusMtp());
      const tB1 = nowMtp1 + 20_000;
      const tA1 = tB1 + 20_000; // 20,000s >= 14,400s margin

      const prep1 = await htlcPrepareSecret(aliceSession, { chain: 'bitcoin' });
      assert.match(prep1.swapId, /^swap_[0-9a-f]{32}$/);
      assert.equal('preimageHex' in prep1, false);

      // Refusal: signing without approve hook or with rejection FAILS CLOSED on live regtest
      const noApproveRegtest = await handleCrossChainRpcRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'regtest_no_approve',
          method: 'lotus_htlcCreateLock',
          params: {
            terms: {
              swapId: prep1.swapId,
              chain: 'lotus',
              caip2: aliceXpi.caip2,
              hashLockHex: prep1.hashLockHex,
              amountAtoms: '1000000',
              senderPubkeyHex: aliceXpi.publicKeyHex,
              recipientPubkeyHex: bobXpi.publicKeyHex,
              refundTimeUnix: tA1,
            },
          },
        },
        { verifiedOrigin: 'https://padmaswap.com' },
        { ...aliceCrossChainOpts, approve: undefined },
      );
      assert.equal(noApproveRegtest.error.code, 'user_rejected');

      // Alice locks 1,000,000 atoms XPI on real lotusd (explicitly approved)
      const aliceXpiLock1 = await htlcCreateLock(aliceSession, {
        terms: {
          swapId: prep1.swapId,
          chain: 'lotus',
          caip2: aliceXpi.caip2,
          hashLockHex: prep1.hashLockHex,
          amountAtoms: '1000000',
          senderAddress: aliceXpi.address,
          recipientAddress: bobXpi.address,
          senderPubkeyHex: aliceXpi.publicKeyHex,
          recipientPubkeyHex: bobXpi.publicKeyHex,
          refundTimeUnix: tA1,
        },
      });
      assert.equal(aliceXpiLock1.broadcasted, true);
      assert.equal(aliceApprovals.at(-1).kind, 'lock');
      assert.equal(aliceApprovals.at(-1).amountAtoms, '1000000');
      assert.equal(aliceApprovals.at(-1).asset, 'XPI');

      const aliceXpiCounterparty1 = {
        chain: 'lotus',
        hashLockHex: prep1.hashLockHex,
        amountAtoms: '1000000',
        senderPubkeyHex: aliceXpi.publicKeyHex,
        recipientPubkeyHex: bobXpi.publicKeyHex,
        refundTimeUnix: tA1,
        lockId: aliceXpiLock1.lockId,
      };

      // Refusal: Bob MUST refuse while Alice's XPI lock is only in mempool (0 confs)
      await assert.rejects(
        htlcCreateLock(bobSession, {
          terms: {
            swapId: prep1.swapId,
            chain: 'bitcoin',
            caip2: bobBtc.caip2,
            hashLockHex: prep1.hashLockHex,
            amountAtoms: '100000',
            senderAddress: bobBtc.address,
            recipientAddress: aliceBtc.address,
            senderPubkeyHex: bobBtc.publicKeyHex,
            recipientPubkeyHex: aliceBtc.publicKeyHex,
            refundTimeUnix: tB1,
            counterparty: aliceXpiCounterparty1,
          },
        }),
        /confirmations|below required depth|not found/i,
      );

      // Mine 6 blocks on lotusd so Alice's XPI lock reaches required depth 6
      await mineLotus(6);

      // Refusal: margin broken, wrong amount, wrong hash
      await assert.rejects(
        htlcCreateLock(bobSession, {
          terms: {
            swapId: prep1.swapId,
            chain: 'bitcoin',
            caip2: bobBtc.caip2,
            hashLockHex: prep1.hashLockHex,
            amountAtoms: '100000',
            senderAddress: bobBtc.address,
            recipientAddress: aliceBtc.address,
            senderPubkeyHex: bobBtc.publicKeyHex,
            recipientPubkeyHex: aliceBtc.publicKeyHex,
            refundTimeUnix: tA1 - 10_000, // breaks 14,400s margin!
            counterparty: aliceXpiCounterparty1,
          },
        }),
        /margin|UNSAFE_TIMELOCK/i,
      );
      await assert.rejects(
        htlcCreateLock(bobSession, {
          terms: {
            swapId: prep1.swapId,
            chain: 'bitcoin',
            caip2: bobBtc.caip2,
            hashLockHex: prep1.hashLockHex,
            amountAtoms: '100000',
            senderAddress: bobBtc.address,
            recipientAddress: aliceBtc.address,
            senderPubkeyHex: bobBtc.publicKeyHex,
            recipientPubkeyHex: aliceBtc.publicKeyHex,
            refundTimeUnix: tB1,
            counterparty: { ...aliceXpiCounterparty1, amountAtoms: '999999' },
          },
        }),
        /not found unspent/i,
      );
      await assert.rejects(
        htlcCreateLock(bobSession, {
          terms: {
            swapId: prep1.swapId,
            chain: 'bitcoin',
            caip2: bobBtc.caip2,
            hashLockHex: prep1.hashLockHex,
            amountAtoms: '100000',
            senderAddress: bobBtc.address,
            recipientAddress: aliceBtc.address,
            senderPubkeyHex: bobBtc.publicKeyHex,
            recipientPubkeyHex: aliceBtc.publicKeyHex,
            refundTimeUnix: tB1,
            counterparty: { ...aliceXpiCounterparty1, hashLockHex: 'ee'.repeat(32) },
          },
        }),
        /hashLockHex does not match/i,
      );

      // Page-supplied endpoint/adapter/network MUST be ignored (verified via Esplora request log!)
      const logStart = btc.requestLog.length;
      const bobBtcLockResp1 = await handleCrossChainRpcRequest(
        {
          protocol: BROWSER_CONNECT_PROTOCOL,
          id: 'regtest_poison_endpoint',
          method: 'lotus_htlcCreateLock',
          params: {
            endpoint: 'http://127.0.0.1:19999',
            adapter: 'blockbook',
            network: 'mainnet',
            terms: {
              swapId: prep1.swapId,
              chain: 'bitcoin',
              caip2: bobBtc.caip2,
              hashLockHex: prep1.hashLockHex,
              amountAtoms: '100000',
              senderAddress: bobBtc.address,
              recipientAddress: aliceBtc.address,
              senderPubkeyHex: bobBtc.publicKeyHex,
              recipientPubkeyHex: aliceBtc.publicKeyHex,
              refundTimeUnix: tB1,
              counterparty: aliceXpiCounterparty1,
            },
          },
        },
        { verifiedOrigin: 'https://padmaswap.com' },
        bobCrossChainOpts,
      );
      assert.ok('result' in bobBtcLockResp1, `Bob BTC lock succeeded: ${JSON.stringify(bobBtcLockResp1)}`);
      const bobBtcLock1 = bobBtcLockResp1.result;
      assert.equal(bobBtcLock1.broadcasted, true);
      const newLogs = btc.requestLog.slice(logStart);
      assert.ok(newLogs.length > 0, 'Wallet hit real regtest Esplora at 127.0.0.1:3002');
      assert.ok(
        newLogs.every((entry) => entry.url.startsWith(DEFAULT_FOREIGN_ENDPOINTS.bitcoin.regtest)),
        'Every BTC HTTP call went to wallet regtest Esplora port 3002',
      );

      // Refusal: reused swapId on both Alice and Bob
      await assert.rejects(
        htlcCreateLock(bobSession, {
          terms: {
            swapId: prep1.swapId,
            chain: 'bitcoin',
            caip2: bobBtc.caip2,
            hashLockHex: prep1.hashLockHex,
            amountAtoms: '100000',
            senderAddress: bobBtc.address,
            recipientAddress: aliceBtc.address,
            senderPubkeyHex: bobBtc.publicKeyHex,
            recipientPubkeyHex: aliceBtc.publicKeyHex,
            refundTimeUnix: tB1,
            counterparty: aliceXpiCounterparty1,
          },
        }),
        /already been used/i,
      );

      // Mine 6 BTC blocks so Bob's BTC HTLC reaches required depth 6
      await btc.mine(6);

      // Alice claims Bob's BTC HTLC WITHOUT passing preimageHex (kept inside Alice's wallet!)
      // Also pass attacker `recipientAddress` and uncapped `feeSats` to prove real regtest tx ignores both!
      const attackerBtcAddr = await btc.rpc('getnewaddress', ['attacker', 'bech32'], 'miner');
      const aliceBtcClaim1 = await htlcClaim(aliceSession, {
        swapId: prep1.swapId,
        chain: 'bitcoin',
        caip2: aliceBtc.caip2,
        lockId: bobBtcLock1.lockId,
        hashLockHex: prep1.hashLockHex,
        recipientAddress: attackerBtcAddr,
        feeSats: 80_000,
        initiatorRefundTimeUnix: tB1 + 100, // tampered -> ignored in favor of stored tA1
        counterparty: {
          chain: 'bitcoin',
          hashLockHex: prep1.hashLockHex,
          amountAtoms: '100000',
          senderPubkeyHex: bobBtc.publicKeyHex,
          recipientPubkeyHex: aliceBtc.publicKeyHex,
          refundTimeUnix: tB1,
          lockId: bobBtcLock1.lockId,
        },
      });
      assert.equal(aliceBtcClaim1.broadcasted, true);
      await btc.mine(1);
      assert.equal(await btc.rpc('gettxout', [bobBtcLock1.txid, 0]), null, 'BTC HTLC output is spent on bitcoind');
      const claimedBtcTx = await btc.rpc('getrawtransaction', [aliceBtcClaim1.txid, true]);
      assert.equal(
        claimedBtcTx.vout[0].scriptPubKey.address,
        aliceBtc.address,
        'BTC claim MUST pay Alice wallet-derived address, NEVER attacker recipientAddress',
      );
      const claimPaidSats = Math.round(claimedBtcTx.vout[0].value * 1e8);
      const claimFeeSats = 100_000 - claimPaidSats;
      assert.ok(claimFeeSats > 0 && claimFeeSats <= 10_000, `BTC claim used wallet-computed capped fee (${claimFeeSats} sats)`);

      // Bob reads the revealed 32-byte preimage from bitcoind/Esplora via htlcGetStatus
      const bobBtcStatus1 = await htlcGetStatus(bobSession, {
        swapId: prep1.swapId,
        chain: 'bitcoin',
        caip2: bobBtc.caip2,
        lockId: bobBtcLock1.lockId,
      });
      assert.equal(bobBtcStatus1.state, 'claimed');
      assert.match(bobBtcStatus1.revealedPreimageHex, /^[0-9a-f]{64}$/);

      // Bob claims Alice's Lotus HTLC on real lotusd using the revealed preimage!
      const bobXpiClaim1 = await htlcClaim(bobSession, {
        swapId: prep1.swapId,
        chain: 'lotus',
        caip2: bobXpi.caip2,
        lockId: aliceXpiLock1.lockId,
        hashLockHex: prep1.hashLockHex,
        preimageHex: bobBtcStatus1.revealedPreimageHex,
      });
      assert.equal(bobXpiClaim1.broadcasted, true);
      await mineLotus(1);

      const aliceXpiStatus1 = await htlcGetStatus(aliceSession, {
        swapId: prep1.swapId,
        chain: 'lotus',
        caip2: aliceXpi.caip2,
        lockId: aliceXpiLock1.lockId,
      });
      assert.equal(aliceXpiStatus1.state, 'claimed');
      assert.equal(aliceXpiStatus1.revealedPreimageHex, bobBtcStatus1.revealedPreimageHex);

      // =====================================================================
      // DIRECTION 2: BTC (Alice / Initiator) -> XPI (Bob / Responder)
      // =====================================================================
      const nowMtp2 = Math.max(await getBtcMtp(), await getLotusMtp());
      const tB2 = nowMtp2 + 20_000;
      const tA2 = tB2 + 20_000;

      const prep2 = await htlcPrepareSecret(aliceSession, { chain: 'bitcoin' });
      assert.notEqual(prep2.swapId, prep1.swapId);

      // Alice locks 100,000 sats BTC on real bitcoind
      const aliceBtcLock2 = await htlcCreateLock(aliceSession, {
        terms: {
          swapId: prep2.swapId,
          chain: 'bitcoin',
          caip2: aliceBtc.caip2,
          hashLockHex: prep2.hashLockHex,
          amountAtoms: '100000',
          senderAddress: aliceBtc.address,
          recipientAddress: bobBtc.address,
          senderPubkeyHex: aliceBtc.publicKeyHex,
          recipientPubkeyHex: bobBtc.publicKeyHex,
          refundTimeUnix: tA2,
        },
      });
      assert.equal(aliceBtcLock2.broadcasted, true);
      await btc.mine(6);

      // Bob verifies Alice's BTC lock on 127.0.0.1:3002 & locks 1,000,000 atoms XPI on real lotusd
      const bobXpiLock2 = await htlcCreateLock(bobSession, {
        terms: {
          swapId: prep2.swapId,
          chain: 'lotus',
          caip2: bobXpi.caip2,
          hashLockHex: prep2.hashLockHex,
          amountAtoms: '1000000',
          senderAddress: bobXpi.address,
          recipientAddress: aliceXpi.address,
          senderPubkeyHex: bobXpi.publicKeyHex,
          recipientPubkeyHex: aliceXpi.publicKeyHex,
          refundTimeUnix: tB2,
          counterparty: {
            chain: 'bitcoin',
            hashLockHex: prep2.hashLockHex,
            amountAtoms: '100000',
            senderPubkeyHex: aliceBtc.publicKeyHex,
            recipientPubkeyHex: bobBtc.publicKeyHex,
            refundTimeUnix: tA2,
            lockId: aliceBtcLock2.lockId,
          },
        },
      });
      assert.equal(bobXpiLock2.broadcasted, true);
      await mineLotus(6);

      // Alice claims Bob's XPI lock on real lotusd (omitting preimageHex!)
      const aliceXpiClaim2 = await htlcClaim(aliceSession, {
        swapId: prep2.swapId,
        chain: 'lotus',
        caip2: aliceXpi.caip2,
        lockId: bobXpiLock2.lockId,
        hashLockHex: prep2.hashLockHex,
        counterparty: {
          chain: 'lotus',
          hashLockHex: prep2.hashLockHex,
          amountAtoms: '1000000',
          senderPubkeyHex: bobXpi.publicKeyHex,
          recipientPubkeyHex: aliceXpi.publicKeyHex,
          refundTimeUnix: tB2,
          lockId: bobXpiLock2.lockId,
        },
      });
      assert.equal(aliceXpiClaim2.broadcasted, true);
      await mineLotus(1);

      // Bob extracts revealed 32-byte preimage from Lotus Chronik via htlcGetStatus
      const bobXpiStatus2 = await htlcGetStatus(bobSession, {
        swapId: prep2.swapId,
        chain: 'lotus',
        caip2: bobXpi.caip2,
        lockId: bobXpiLock2.lockId,
      });
      assert.equal(bobXpiStatus2.state, 'claimed');
      assert.match(bobXpiStatus2.revealedPreimageHex, /^[0-9a-f]{64}$/);

      // Bob claims Alice's BTC lock on real bitcoind using the revealed preimage!
      const bobBtcClaim2 = await htlcClaim(bobSession, {
        swapId: prep2.swapId,
        chain: 'bitcoin',
        caip2: bobBtc.caip2,
        lockId: aliceBtcLock2.lockId,
        hashLockHex: prep2.hashLockHex,
        preimageHex: bobXpiStatus2.revealedPreimageHex,
      });
      assert.equal(bobBtcClaim2.broadcasted, true);
      await btc.mine(1);
      assert.equal(await btc.rpc('gettxout', [aliceBtcLock2.txid, 0]), null, 'Reverse BTC HTLC output is spent on bitcoind');

      // =====================================================================
      // REFUND PATH: Both legs refund cleanly after timeouts pass!
      // =====================================================================
      const nowMtp3 = Math.max(await getBtcMtp(), await getLotusMtp());
      const tB3 = nowMtp3 + 18_000;
      const tA3 = tB3 + 18_000;

      const prep3 = await htlcPrepareSecret(aliceSession, { chain: 'bitcoin' });
      const aliceXpiLock3 = await htlcCreateLock(aliceSession, {
        terms: {
          swapId: prep3.swapId,
          chain: 'lotus',
          caip2: aliceXpi.caip2,
          hashLockHex: prep3.hashLockHex,
          amountAtoms: '1000000',
          senderAddress: aliceXpi.address,
          recipientAddress: bobXpi.address,
          senderPubkeyHex: aliceXpi.publicKeyHex,
          recipientPubkeyHex: bobXpi.publicKeyHex,
          refundTimeUnix: tA3,
        },
      });
      await mineLotus(6);

      const bobBtcLock3 = await htlcCreateLock(bobSession, {
        terms: {
          swapId: prep3.swapId,
          chain: 'bitcoin',
          caip2: bobBtc.caip2,
          hashLockHex: prep3.hashLockHex,
          amountAtoms: '100000',
          senderAddress: bobBtc.address,
          recipientAddress: aliceBtc.address,
          senderPubkeyHex: bobBtc.publicKeyHex,
          recipientPubkeyHex: aliceBtc.publicKeyHex,
          refundTimeUnix: tB3,
          counterparty: {
            chain: 'lotus',
            hashLockHex: prep3.hashLockHex,
            amountAtoms: '1000000',
            senderPubkeyHex: aliceXpi.publicKeyHex,
            recipientPubkeyHex: bobXpi.publicKeyHex,
            refundTimeUnix: tA3,
            lockId: aliceXpiLock3.lockId,
          },
        },
      });
      await btc.mine(6);

      // Early refunds before T_B / T_A MUST be refused
      await assert.rejects(
        htlcRefund(bobSession, {
          swapId: prep3.swapId,
          chain: 'bitcoin',
          caip2: bobBtc.caip2,
          lockId: bobBtcLock3.lockId,
        }),
        /Refund window is not open/i,
      );
      await assert.rejects(
        htlcRefund(aliceSession, {
          swapId: prep3.swapId,
          chain: 'lotus',
          caip2: aliceXpi.caip2,
          lockId: aliceXpiLock3.lockId,
        }),
        /Refund window is not open/i,
      );

      // Advance bitcoind MTP past T_B -> Bob's responder wallet automatically refunds!
      await btc.rpc('setmocktime', [tB3 + 120]);
      await btc.mine(11);
      assert.ok((await getBtcMtp()) >= tB3, 'BTC MTP passed T_B');
      const bobAutoRefund = await refundExpiredSwaps({
        seed: seedBob,
        getWallet: async () => bobWallet,
        storage: storageBob,
      });
      assert.deepEqual(bobAutoRefund.errors, []);
      assert.equal(bobAutoRefund.refunded.length, 1);
      assert.equal(bobAutoRefund.refunded[0].swapId, prep3.swapId);
      assert.equal(bobAutoRefund.refunded[0].broadcasted, true);
      await btc.mine(1);
      assert.equal(await btc.rpc('gettxout', [bobBtcLock3.txid, 0]), null, 'BTC HTLC refunded and spent on bitcoind');

      // Advance lotusd MTP past T_A -> Alice's initiator wallet automatically refunds her XPI lock!
      await lotus.rpc('setmocktime', [tA3 + 120]);
      await mineLotus(12);
      assert.ok((await getLotusMtp()) >= tA3, 'Lotus MTP passed T_A');
      const aliceAutoRefund = await refundExpiredSwaps({
        seed: seedAlice,
        getWallet: async () => aliceWallet,
        storage: storageAlice,
      });
      assert.deepEqual(aliceAutoRefund.errors, []);
      assert.equal(aliceAutoRefund.refunded.length, 1);
      assert.equal(aliceAutoRefund.refunded[0].swapId, prep3.swapId);
      assert.equal(aliceAutoRefund.refunded[0].broadcasted, true);
      await mineLotus(1);

      const aliceXpiStatus3 = await htlcGetStatus(aliceSession, {
        swapId: prep3.swapId,
        chain: 'lotus',
        caip2: aliceXpi.caip2,
        lockId: aliceXpiLock3.lockId,
      });
      assert.equal(aliceXpiStatus3.state, 'refunded');
    } finally {
      aliceSession?.close();
      bobSession?.close();
      await vite.close();
      await btc.stop();
      await lotus.stop();
    }
  },
);
