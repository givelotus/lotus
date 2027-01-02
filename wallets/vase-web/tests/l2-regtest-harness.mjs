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
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { ChronikClient } from '@givelotus/chronik-client';
import {
  BCH_REGTEST,
  BTC_REGTEST,
  DOGE_TESTNET,
  decodeAddress,
  lockingScript,
} from '@givelotus/nakamoto';
import { startVite } from './vite-server.mjs';

export const DOGE_REGTEST = Object.freeze({
  ...DOGE_TESTNET,
  network: 'regtest',
  pubkeyHashVersion: 111,
  scriptHashVersion: 196,
  wifVersion: 239,
});

export const IMAGES = {
  bitcoin: process.env.BTC_IMAGE || 'lncm/bitcoind:v27.0',
  bitcoincash: process.env.BCH_IMAGE || 'zquestz/bitcoin-cash-node@sha256:f3109c7e75e5f15fd840b3fd21aa99e32f12d7753c3fefc93e19ed9e164e8d1e',
  ecash: process.env.XEC_IMAGE || 'bitcoinabc/bitcoin-abc:0.34.7',
  dogecoin: process.env.DOGE_IMAGE || 'blocknetdx/dogecoin:v1.14.6',
};

function resolveCommonRepoRoot() {
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd: dirname(new URL(import.meta.url).pathname),
      encoding: 'utf8',
      timeout: 5_000,
    }).trim();
    if (commonDir) return resolve(dirname(new URL(import.meta.url).pathname), commonDir, '..');
  } catch { /* ignore */ }
  return null;
}

const COMMON_REPO_ROOT = resolveCommonRepoRoot();
const LOTUSD_BIN = [
  process.env.LOTUS_REGTEST_BIN,
  process.env.LOTUS_V2_REGTEST_BIN,
  process.env.LOTUS_BIN,
  join(homedir(), 'lotus-mainnet-reward-node/bin/lotusd'),
  join(homedir(), '.agents/cache/lotus-qa/lotusd'),
  new URL('../../../daemon/.build/v2/src/lotusd', import.meta.url).pathname,
  COMMON_REPO_ROOT ? join(COMMON_REPO_ROOT, 'daemon/.build/v2/src/lotusd') : null,
].filter(Boolean).find((p) => existsSync(p)) || '';

export const freePort = () => new Promise((res, rej) => {
  const s = createNetServer();
  s.once('error', rej);
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => res(port));
  });
});

export function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

// ---------------------------------------------------------------------------
// Real regtest daemons: Lotus + BTC + BCH + eCash (native Chronik) + DOGE
// ---------------------------------------------------------------------------

export async function startRegtestLotusd() {
  assert.ok(LOTUSD_BIN && existsSync(LOTUSD_BIN), 'lotusd binary not found');
  const rpcPort = await freePort();
  const chronikPort = await freePort();
  const datadir = mkdtempSync(join(tmpdir(), 'l2-lotusd-'));
  const logFd = openSync(join(datadir, 'lotusd.log'), 'w');
  const proc = spawn(LOTUSD_BIN, [
    '-regtest', `-datadir=${datadir}`, '-server=1', '-listen=0', '-networkactive=0',
    '-disablewallet=1', '-gbtwithoutpeers=1', '-acceptnonstdtxn=0', '-chronik=1',
    `-chronikbind=127.0.0.1:${chronikPort}`, '-rpcbind=127.0.0.1', `-rpcport=${rpcPort}`, '-printtoconsole=1',
  ], { stdio: ['ignore', logFd, logFd] });
  closeSync(logFd);
  let closed = false;
  const exited = new Promise((r) => proc.once('close', () => { closed = true; r(); }));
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
    if (closed) throw new Error(`lotusd exited: ${readFileSync(join(datadir, 'lotusd.log'), 'utf8').slice(-800)}`);
    try { await rpc('getblockcount'); break; } catch { await delay(150); }
  }
  const chronikUrl = `http://127.0.0.1:${chronikPort}`;
  const rawChronik = new ChronikClient(chronikUrl);
  let status;
  for (let i = 0; i < 120; i += 1) {
    try { const s = await rawChronik.status(); if (s.ready && s.binding) { status = s; break; } } catch { /* wait */ }
    await delay(100);
  }
  assert.ok(status?.ready, 'lotusd chronik ready');
  const rpcGenesis = await rpc('getblockhash', [0]);
  const rpcOrder = status.binding.genesis === rpcGenesis ? 'native' : 'reverse-native';
  const chronik = new ChronikClient({ baseUrl: chronikUrl, coreHashOrder: rpcOrder });
  const waitChronik = async () => {
    await rpc('syncwithvalidationinterfacequeue');
    const tip = BigInt(await rpc('getblockcount'));
    for (let i = 0; i < 200; i += 1) {
      const s = await chronik.status();
      if (s.ready && s.indexedAnchor?.height === tip && s.authoritativeAnchor?.height === tip && s.feeRate?.height === tip) return;
      await delay(50);
    }
    throw new Error('lotus chronik lag');
  };
  return {
    rpc, chronik, chronikUrl, rpcOrder, binding: status.binding, waitChronik,
    async stop() {
      if (!closed && proc.pid) proc.kill('SIGTERM');
      const t = setTimeout(() => { if (!closed && proc.pid) proc.kill('SIGKILL'); }, 5000);
      await exited;
      clearTimeout(t);
      rmSync(datadir, { recursive: true, force: true });
    },
  };
}

export async function startDockerNode(tag, image, args, rpcPortInternal, extraPorts = []) {
  const rpcPort = await freePort();
  const mappedExtra = [];
  const dockerArgs = ['run', '-d', '--rm', '--name', `l2-regtest-${tag}-${process.pid}-${Date.now().toString(36)}`, '-p', `127.0.0.1:${rpcPort}:${rpcPortInternal}`];
  for (const p of extraPorts) {
    const hostPort = await freePort();
    dockerArgs.push('-p', `127.0.0.1:${hostPort}:${p}`);
    mappedExtra.push(hostPort);
  }
  const epIdx = args.indexOf('--entrypoint');
  let daemonArgs = args;
  if (epIdx >= 0) {
    dockerArgs.push('--entrypoint', args[epIdx + 1]);
    daemonArgs = [...args.slice(0, epIdx), ...args.slice(epIdx + 2)];
  }
  dockerArgs.push(image, ...daemonArgs, '-rpcuser=l2', '-rpcpassword=l2');
  const cid = execFileSync('docker', dockerArgs, { encoding: 'utf8', timeout: 90_000 }).trim();
  const auth = Buffer.from('l2:l2').toString('base64');
  const rpc = async (method, params = [], wallet = null) => {
    const url = wallet ? `http://127.0.0.1:${rpcPort}/wallet/${wallet}` : `http://127.0.0.1:${rpcPort}/`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json();
    if (body.error) {
      const e = new Error(`${tag} ${method}: ${body.error.message}`);
      e.rpcCode = body.error.code;
      throw e;
    }
    return body.result;
  };
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try { await rpc('getblockcount'); break; } catch { await delay(200); }
  }
  return {
    cid, rpcPort, extraPorts: mappedExtra, rpc,
    stop() {
      try { execFileSync('docker', ['rm', '-f', cid], { stdio: 'ignore', timeout: 15_000 }); } catch { /* ignore */ }
    },
  };
}

/**
 * Reorg-safe HTTP bridge speaking the exact production wire protocol for each chain
 * (`esplora` for BTC, `haskoin` for BCH, `blockcypher` for DOGE) directly backed
 * by the real regtest daemon's RPC (blocks + mempool + sendrawtransaction).
 */
export async function startChainBridge({ chain, descriptor, node, adapterKind, coinsPerUnit = 1e8, filterOut = null }) {
  const blockCache = new Map();
  const txCache = new Map();
  let cachedSnapKey = null;
  let cachedSnap = null;
  let snapPromise = null;

  async function getTxCached(txid) {
    if (txCache.has(txid)) return txCache.get(txid);
    const tx = await node.rpc('getrawtransaction', [txid, true]);
    if (tx?.confirmations > 0) txCache.set(txid, tx);
    return tx;
  }

  async function snapshot() {
    const [bestHash, mempoolIds] = await Promise.all([
      node.rpc('getbestblockhash'),
      node.rpc('getrawmempool'),
    ]);
    const key = `${bestHash}|${(mempoolIds ?? []).slice().sort().join(',')}`;
    if (cachedSnap && cachedSnapKey === key) return cachedSnap;
    if (snapPromise && snapPromise.key === key) return snapPromise.promise;
    const p = (async () => {
    const height = Number(await node.rpc('getblockcount'));
    const headers = [];
    const activeHashes = [];
    for (let h = 0; h <= height; h += 1) {
      const hash = await node.rpc('getblockhash', [h]);
      activeHashes.push(hash);
    }
    const utxos = new Map(); // `${txid}:${vout}` -> { txid, vout, valueSats, scriptHex, confirmed, blockHeight, confirmations, isCoinbase }
    const spends = new Map(); // `${prevTxid}:${prevVout}` -> { spendTxid, confirmed, blockHeight, confirmations, rawHex, tx }
    const txsById = new Map(); // txid -> { tx, confirmed, blockHeight, confirmations, rawHex }

    for (let h = 0; h <= height; h += 1) {
      const hash = activeHashes[h];
      let blk = blockCache.get(hash);
      if (!blk) {
        const rawBlk = await node.rpc('getblock', [hash, true]);
        const txs = [];
        for (const txid of rawBlk.tx ?? []) {
          if (h === 0) continue; // genesis coinbase not spendable / not in txindex
          try {
            txs.push(await getTxCached(txid));
          } catch { /* ignore genesis */ }
        }
        blk = { height: h, hash, time: Number(rawBlk.time), mediantime: Number(rawBlk.mediantime ?? rawBlk.time), txs };
        blockCache.set(hash, blk);
      }
      headers.push({ height: blk.height, hash: blk.hash, time: blk.time, mediantime: blk.mediantime });
      const confirmations = height - h + 1;
      for (const tx of blk.txs) {
        const isCoinbase = Boolean(tx.vin?.[0]?.coinbase);
        txsById.set(tx.txid, { tx, confirmed: true, blockHeight: h, confirmations, rawHex: tx.hex, isCoinbase });
        for (const vin of tx.vin ?? []) {
          if (vin.txid) {
            const k = `${vin.txid}:${vin.vout}`;
            utxos.delete(k);
            spends.set(k, { spendTxid: tx.txid, confirmed: true, blockHeight: h, confirmations, rawHex: tx.hex, tx });
          }
        }
        for (const out of tx.vout ?? []) {
          const val = BigInt(Math.round(Number(out.value) * coinsPerUnit));
          const scriptHex = String(out.scriptPubKey?.hex ?? '').toLowerCase();
          utxos.set(`${tx.txid}:${out.n}`, {
            txid: tx.txid, vout: out.n, valueSats: val, scriptHex, token: out.tokenData,
            confirmed: true, blockHeight: h, confirmations, isCoinbase,
          });
        }
      }
    }

    for (const txid of mempoolIds ?? []) {
      let tx;
      try { tx = await node.rpc('getrawtransaction', [txid, true]); } catch { continue; }
      txsById.set(tx.txid, { tx, confirmed: false, blockHeight: 0, confirmations: 0, rawHex: tx.hex, isCoinbase: false });
      for (const vin of tx.vin ?? []) {
        if (vin.txid) {
          const k = `${vin.txid}:${vin.vout}`;
          utxos.delete(k);
          spends.set(k, { spendTxid: tx.txid, confirmed: false, blockHeight: 0, confirmations: 0, rawHex: tx.hex, tx });
        }
      }
      for (const out of tx.vout ?? []) {
        const val = BigInt(Math.round(Number(out.value) * coinsPerUnit));
        const scriptHex = String(out.scriptPubKey?.hex ?? '').toLowerCase();
        utxos.set(`${tx.txid}:${out.n}`, {
          txid: tx.txid, vout: out.n, valueSats: val, scriptHex, token: out.tokenData,
          confirmed: false, blockHeight: 0, confirmations: 0, isCoinbase: false,
        });
      }
    }

    const res = { height, headers, utxos, spends, txsById };
    cachedSnapKey = key;
    cachedSnap = res;
    return res;
    })();
    snapPromise = { key, promise: p };
    try { return await p; } finally { if (snapPromise?.key === key) snapPromise = null; }
  }

  function addressToScriptHex(addr) {
    const dec = decodeAddress(addr, descriptor);
    if (!dec.ok) return null;
    const sc = lockingScript(dec.value.destination);
    return bytesToHex(sc);
  }

  function matchesScript(outHex, targetHex) {
    if (!targetHex) return false;
    if (outHex === targetHex) return true;
    // BCH CashToken prefix (0xef...) precedes the P2SH locking script
    if (chain === 'bitcoincash' && outHex.startsWith('ef') && outHex.endsWith(targetHex)) return true;
    return false;
  }

  const control = {
    failWithStatus: null, // every request
    failBroadcast: null, // only what sends a transaction
    lagBlocks: 0,
    hideAddress: null,
    utxoListLimit: Infinity, // real Esplora servers refuse the list of an address with more coins than this
    coinPageSize: Infinity, // Blockchair and BlockCypher give the coins of an address in pages
    historyPageSize: Infinity, // and give its history 25 transactions at a time
    requests: [], // `METHOD path` of every request
    requestsLeft: Infinity, // what the free plan of a public server allows until the next hour
  };
  const server = createHttpServer(async (req, res) => {
    try {
      if (control.failWithStatus) {
        res.writeHead(control.failWithStatus, { 'content-type': 'text/plain' });
        res.end(`Injected failure ${control.failWithStatus}`);
        return;
      }
      const u = new URL(req.url, 'http://127.0.0.1');
      // Strip adapter hint prefix (/api.haskoin.com or /api.blockcypher.com)
      const path = u.pathname.replace(/^\/api\.(?:haskoin|blockcypher|blockchair)\.com/, '') || '/';
      let bodyText = '';
      if (req.method === 'POST') {
        const chunks = [];
        for await (const ch of req) chunks.push(ch);
        bodyText = Buffer.concat(chunks).toString('utf8');
      }
      control.requests.push(`${req.method} ${path}`);
      if ((control.requestsLeft -= 1) < 0) {
        res.writeHead(429, { 'content-type': 'text/plain' });
        res.end('Limits reached.');
        return;
      }
      if (req.method === 'POST' && control.failBroadcast) {
        res.writeHead(control.failBroadcast, { 'content-type': 'text/plain' });
        res.end(`Injected broadcast failure ${control.failBroadcast}`);
        return;
      }
      const snap = await snapshot();
      const effectiveHeight = Math.max(0, snap.height - control.lagBlocks);

      const json = (obj, code = 200) => {
        res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
        res.end(JSON.stringify(obj));
      };
      const text = (str, code = 200) => {
        res.writeHead(code, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' });
        res.end(str);
      };

      // ---- ESPLORA (Bitcoin) ----
      if (adapterKind === 'esplora') {
        // A server that hides an address does not know the transactions that pay it either.
        const hidden = control.hideAddress && addressToScriptHex(control.hideAddress);
        const readTx = (id) => {
          const entry = snap.txsById.get(id.toLowerCase());
          return hidden && entry?.tx.vout.some((o) => matchesScript(String(o.scriptPubKey?.hex ?? '').toLowerCase(), hidden)) ? undefined : entry;
        };
        if (path === '/blocks/tip/height') return text(String(effectiveHeight));
        if (path === '/blocks/tip/hash') return text(snap.headers[effectiveHeight].hash);
        if (path === '/fee-estimates') return json({ '1': 2, '3': 2, '6': 1 });
        let m;
        if ((m = /^\/block\/([0-9a-fA-F]{64})$/.exec(path))) {
          const blk = snap.headers.find((h) => h.hash === m[1].toLowerCase());
          if (!blk || blk.height > effectiveHeight) return text('Block not found', 404);
          return json({
            id: blk.hash,
            height: blk.height,
            timestamp: blk.time,
            mediantime: blk.mediantime,
            previousblockhash: blk.height > 0 ? snap.headers[blk.height - 1].hash : undefined,
          });
        }
        if ((m = /^\/blocks\/(\d+)$/.exec(path))) {
          const h = Math.min(Number(m[1]), effectiveHeight);
          const out = [];
          for (let i = h; i >= Math.max(0, h - 9); i -= 1) {
            out.push({ id: snap.headers[i].hash, height: i, timestamp: snap.headers[i].time, mediantime: snap.headers[i].mediantime });
          }
          return json(out);
        }
        if ((m = /^\/address\/([^/]+)\/utxo$/.exec(path))) {
          const addr = decodeURIComponent(m[1]);
          if (control.hideAddress === addr) return json([]);
          const target = addressToScriptHex(addr);
          const list = [...snap.utxos.values()]
            .filter((x) => matchesScript(x.scriptHex, target) && (!filterOut || !filterOut(x)))
            .map((x) => ({ txid: x.txid, vout: x.vout, value: Number(x.valueSats), status: { confirmed: x.confirmed, block_height: x.confirmed ? x.blockHeight : undefined } }));
          if (list.length > control.utxoListLimit) return text(`Too many unspent transaction outputs (>${control.utxoListLimit}).`, 400);
          return json(list);
        }
        if ((m = /^\/address\/([^/]+)\/txs(?:\/chain(?:\/([0-9a-f]{64}))?)?$/.exec(path))) {
          const addr = decodeURIComponent(m[1]);
          if (control.hideAddress === addr) return json([]);
          const target = addressToScriptHex(addr);
          const list = [...snap.txsById.values()]
            .filter(({ tx }) => (tx.vout ?? []).some((o) => matchesScript(String(o.scriptPubKey?.hex ?? '').toLowerCase(), target)))
            .map(({ tx, confirmed, blockHeight }) => ({
              txid: tx.txid,
              vin: (tx.vin ?? []).map((v) => ({ txid: v.txid, vout: v.vout, is_coinbase: Boolean(v.coinbase) })),
              vout: (tx.vout ?? []).map((o) => ({ value: Math.round(Number(o.value) * coinsPerUnit), scriptpubkey: String(o.scriptPubKey?.hex ?? '').toLowerCase() })),
              status: { confirmed, block_height: confirmed ? blockHeight : undefined },
            }));
          if (control.historyPageSize === Infinity) return json(m[2] ? [] : list);
          const newestFirst = [...list].sort((a, b) => (b.status.block_height ?? Infinity) - (a.status.block_height ?? Infinity));
          const from = m[2] ? newestFirst.findIndex((tx) => tx.txid === m[2]) + 1 : 0;
          return json(newestFirst.slice(from, from + control.historyPageSize));
        }
        if ((m = /^\/tx\/([0-9a-fA-F]{64})\/hex$/.exec(path))) {
          const e = readTx(m[1]);
          return e ? text(e.rawHex) : text('Transaction not found', 404);
        }
        if ((m = /^\/tx\/([0-9a-fA-F]{64})\/status$/.exec(path))) {
          const e = readTx(m[1]);
          return e ? json({ confirmed: e.confirmed, block_height: e.confirmed ? e.blockHeight : undefined }) : text('not found', 404);
        }
        if ((m = /^\/tx\/([0-9a-fA-F]{64})\/outspend\/(\d+)$/.exec(path))) {
          const sp = readTx(m[1]) && snap.spends.get(`${m[1].toLowerCase()}:${m[2]}`); // an unknown one is not spent
          return json(sp ? { spent: true, txid: sp.spendTxid, status: { confirmed: sp.confirmed, block_height: sp.confirmed ? sp.blockHeight : undefined } } : { spent: false });
        }
        if ((m = /^\/tx\/([0-9a-fA-F]{64})\/outspends$/.exec(path))) {
          const e = readTx(m[1]);
          if (!e) return text('not found', 404);
          return json((e.tx.vout ?? []).map((o) => {
            const sp = snap.spends.get(`${m[1].toLowerCase()}:${o.n}`);
            return sp ? { spent: true, txid: sp.spendTxid, status: { confirmed: sp.confirmed, block_height: sp.confirmed ? sp.blockHeight : undefined } } : { spent: false };
          }));
        }
        if ((m = /^\/tx\/([0-9a-fA-F]{64})$/.exec(path))) {
          const e = readTx(m[1]);
          if (!e) return text('Transaction not found', 404);
          return json({
            txid: e.tx.txid,
            vin: (e.tx.vin ?? []).map((v) => ({ txid: v.txid, vout: v.vout, is_coinbase: Boolean(v.coinbase) })),
            vout: (e.tx.vout ?? []).map((o) => ({ value: Math.round(Number(o.value) * coinsPerUnit), scriptpubkey: String(o.scriptPubKey?.hex ?? '').toLowerCase() })),
            status: { confirmed: e.confirmed, block_height: e.confirmed ? e.blockHeight : undefined },
          });
        }
        if (path === '/tx' && req.method === 'POST') {
          try {
            const txid = await node.rpc('sendrawtransaction', [bodyText.trim()]);
            return text(txid);
          } catch (err) {
            return text(err.message, 400);
          }
        }
        return text('not found', 404);
      }

      // ---- HASKOIN (Bitcoin Cash) ----
      if (adapterKind === 'haskoin') {
        if (path === '/block/best') return json({ height: effectiveHeight, time: snap.headers[effectiveHeight].time });
        if (path === '/block/heights') {
          const hs = String(u.searchParams.get('heights') || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= effectiveHeight);
          return json(hs.map((h) => ({ height: h, time: snap.headers[h].time })));
        }
        let m;
        if ((m = /^\/address\/([^/]+)\/unspent$/.exec(path))) {
          const addr = decodeURIComponent(m[1]);
          const target = addressToScriptHex(addr);
          const offset = Number(u.searchParams.get('offset') ?? 0);
          const list = [...snap.utxos.values()]
            .filter((x) => matchesScript(x.scriptHex, target))
            .map((x) => ({ txid: x.txid, index: x.vout, pkscript: x.scriptHex, value: Number(x.valueSats), ...(x.token ? { token: x.token } : {}), block: x.confirmed ? { height: x.blockHeight } : { mempool: true } }));
          return json(list.slice(offset, offset + 200));
        }
        if ((m = /^\/address\/([^/]+)\/transactions\/full$/.exec(path))) {
          const addr = decodeURIComponent(m[1]);
          const target = addressToScriptHex(addr);
          const offset = Number(u.searchParams.get('offset') ?? 0);
          const list = [...snap.txsById.values()]
            .filter(({ tx }) => (tx.vout ?? []).some((o) => matchesScript(String(o.scriptPubKey?.hex ?? '').toLowerCase(), target)))
            .map(({ tx, confirmed, blockHeight }) => ({
              txid: tx.txid,
              block: confirmed ? { height: blockHeight } : { mempool: true },
              inputs: (tx.vin ?? []).map((v) => ({ txid: v.txid, output: v.vout, coinbase: Boolean(v.coinbase) })),
              outputs: (tx.vout ?? []).map((o) => {
                const sp = snap.spends.get(`${tx.txid}:${o.n}`);
                return { value: Math.round(Number(o.value) * coinsPerUnit), pkscript: String(o.scriptPubKey?.hex ?? '').toLowerCase(), spent: Boolean(sp), spender: sp ? { txid: sp.spendTxid } : undefined };
              }),
            }));
          return json(list.slice(offset, offset + 50));
        }
        if ((m = /^\/transaction\/([0-9a-fA-F]{64})\/raw$/.exec(path))) {
          const e = snap.txsById.get(m[1].toLowerCase());
          return e ? json({ result: e.rawHex }) : text('not found', 404);
        }
        if ((m = /^\/transaction\/([0-9a-fA-F]{64})$/.exec(path))) {
          const e = snap.txsById.get(m[1].toLowerCase());
          if (!e) return text('not found', 404);
          return json({
            txid: e.tx.txid,
            block: e.confirmed ? { height: e.blockHeight } : { mempool: true },
            inputs: (e.tx.vin ?? []).map((v) => ({ txid: v.txid, output: v.vout, coinbase: Boolean(v.coinbase) })),
            outputs: (e.tx.vout ?? []).map((o) => {
              const sp = snap.spends.get(`${e.tx.txid}:${o.n}`);
              return { value: Math.round(Number(o.value) * coinsPerUnit), pkscript: String(o.scriptPubKey?.hex ?? '').toLowerCase(), spent: Boolean(sp), spender: sp ? { txid: sp.spendTxid } : undefined };
            }),
          });
        }
        if (path === '/transactions' && req.method === 'POST') {
          try {
            const txid = await node.rpc('sendrawtransaction', [bodyText.trim()]);
            return json({ txid });
          } catch (err) {
            return text(err.message, 400);
          }
        }
        return text('not found', 404);
      }

      // ---- BLOCKCHAIR (Bitcoin Cash, Dogecoin): `limit` and `offset` for the newest coins and transactions ----
      if (adapterKind === 'blockchair') {
        const utc = (unix) => new Date(unix * 1000).toISOString().replace('T', ' ').slice(0, 19);
        const numbers = (name, fallback) => {
          const [first, second] = String(u.searchParams.get(name) ?? fallback).split(',').map(Number);
          return [first, second ?? first];
        };
        if (path === '/stats') return json({ data: { best_block_height: effectiveHeight, best_block_time: utc(snap.headers[effectiveHeight].time) } });
        let m;
        if ((m = /^\/dashboards\/block\/(\d+)$/.exec(path))) {
          const blk = snap.headers[Number(m[1])];
          return json({ data: { [m[1]]: { block: { time: utc(blk.time), median_time: utc(blk.mediantime) } } } });
        }
        if ((m = /^\/dashboards\/address\/([^/]+)$/.exec(path))) {
          const addr = decodeURIComponent(m[1]);
          const target = addressToScriptHex(addr);
          const [txLimit, utxoLimit] = numbers('limit', 100);
          const [txOffset, utxoOffset] = numbers('offset', 0);
          const newestFirst = (a, b) => (b.blockHeight || Infinity) - (a.blockHeight || Infinity);
          const coins = [...snap.utxos.values()].filter((x) => matchesScript(x.scriptHex, target)).sort(newestFirst);
          const txs = [...snap.txsById.values()]
            .filter(({ tx }) => (tx.vout ?? []).some((o) => matchesScript(String(o.scriptPubKey?.hex ?? '').toLowerCase(), target)))
            .sort(newestFirst);
          return json({ data: { [addr]: {
            address: { unspent_output_count: coins.length, transaction_count: txs.length },
            transactions: txs.slice(txOffset, txOffset + txLimit).map(({ tx }) => tx.txid),
            utxo: coins.slice(utxoOffset, utxoOffset + Math.min(utxoLimit, control.coinPageSize))
              .map((x) => ({ block_id: x.confirmed ? x.blockHeight : -1, transaction_hash: x.txid, index: x.vout, value: Number(x.valueSats) })),
          } } });
        }
        if ((m = /^\/dashboards\/transaction\/([0-9a-fA-F]{64})$/.exec(path))) {
          const e = snap.txsById.get(m[1].toLowerCase());
          if (!e) return json({ data: {} });
          return json({ data: { [e.tx.txid]: {
            transaction: { block_id: e.confirmed ? e.blockHeight : -1 },
            outputs: (e.tx.vout ?? []).map((o) => {
              const sp = snap.spends.get(`${e.tx.txid}:${o.n}`);
              return { value: Math.round(Number(o.value) * coinsPerUnit), script_hex: String(o.scriptPubKey?.hex ?? '').toLowerCase(), is_spent: Boolean(sp), spending_transaction_hash: sp?.spendTxid ?? null };
            }),
          } } });
        }
        if ((m = /^\/raw\/transaction\/([0-9a-fA-F]{64})$/.exec(path))) {
          const e = snap.txsById.get(m[1].toLowerCase());
          return json({ data: e ? { [e.tx.txid]: { raw_transaction: e.rawHex } } : {} });
        }
        if (path === '/push/transaction' && req.method === 'POST') {
          try {
            return json({ data: { transaction_hash: await node.rpc('sendrawtransaction', [JSON.parse(bodyText).data]) } });
          } catch (err) {
            return text(err.message, 400);
          }
        }
        return text('not found', 404);
      }

      // ---- BLOCKCYPHER (Dogecoin) ----
      if (adapterKind === 'blockcypher') {
        // Like the real one (checked on 2027-01-02): 20 outputs of a transaction, or up to 2,000 when asked.
        const outputPage = (outputs, limitName) => {
          const from = Number(u.searchParams.get('outstart') ?? 0);
          return { vout_sz: outputs.length, outputs: outputs.slice(from, from + Math.min(2000, Number(u.searchParams.get(limitName) ?? 20))) };
        };
        if (path === '/' || path === '') {
          return json({ height: effectiveHeight, time: new Date(snap.headers[effectiveHeight].time * 1000).toISOString() });
        }
        let m;
        if ((m = /^\/blocks\/(\d+)$/.exec(path))) {
          const h = Math.min(Number(m[1]), effectiveHeight);
          return json({ height: h, time: new Date(snap.headers[h].time * 1000).toISOString() });
        }
        if ((m = /^\/addrs\/([^/]+)\/full$/.exec(path))) {
          const addr = decodeURIComponent(m[1]);
          const target = addressToScriptHex(addr);
          const txs = [...snap.txsById.values()]
            .filter(({ tx }) => (tx.vout ?? []).some((o) => matchesScript(String(o.scriptPubKey?.hex ?? '').toLowerCase(), target)))
            .map(({ tx, confirmed, blockHeight, confirmations }) => ({
              hash: tx.txid,
              block_height: confirmed ? blockHeight : -1,
              confirmations,
              inputs: (tx.vin ?? []).map((v) => ({ prev_hash: v.txid, output_index: v.vout, script_type: v.coinbase ? 'empty' : 'pay-to-pubkey-hash' })),
              ...outputPage((tx.vout ?? []).map((o) => {
                const sp = snap.spends.get(`${tx.txid}:${o.n}`);
                return { value: Math.round(Number(o.value) * coinsPerUnit), script: String(o.scriptPubKey?.hex ?? '').toLowerCase(), spent_by: sp ? sp.spendTxid : undefined };
              }), 'txlimit'),
            }));
          // Like the real one (checked on 2027-01-01): the newest 50 at most, and `before` leaves out that height itself.
          const before = Number(u.searchParams.get('before') ?? Infinity);
          const heightOf = (tx) => (tx.block_height > 0 ? tx.block_height : Number.MAX_SAFE_INTEGER);
          const older = txs.filter((tx) => before === Infinity || heightOf(tx) < before).sort((a, b) => heightOf(b) - heightOf(a));
          const page = older.slice(0, Math.min(50, Number(u.searchParams.get('limit') ?? 10)));
          return json({ txs: page, ...(page.length < older.length ? { hasMore: true } : {}) });
        }
        if ((m = /^\/addrs\/([^/]+)$/.exec(path))) {
          const addr = decodeURIComponent(m[1]);
          const target = addressToScriptHex(addr);
          // Without `unspentOnly` also the spent coins, with the transaction that took each.
          const all = u.searchParams.get('unspentOnly') === 'true'
            ? [...snap.utxos.values()].filter((x) => matchesScript(x.scriptHex, target))
            : [...snap.txsById.values()].flatMap(({ tx, confirmed, blockHeight, confirmations }) => (tx.vout ?? [])
              .map((o) => ({ txid: tx.txid, vout: o.n, valueSats: Math.round(Number(o.value) * coinsPerUnit), scriptHex: String(o.scriptPubKey?.hex ?? '').toLowerCase(), confirmed, blockHeight, confirmations, spentBy: snap.spends.get(`${tx.txid}:${o.n}`)?.spendTxid }))
              .filter((x) => matchesScript(x.scriptHex, target)));
          const toRef = (x) => ({ tx_input_n: -1, spent: Boolean(x.spentBy), ...(x.spentBy ? { spent_by: x.spentBy } : {}), tx_hash: x.txid, tx_output_n: x.vout, value: Number(x.valueSats), block_height: x.confirmed ? x.blockHeight : -1, confirmations: x.confirmations, script: x.scriptHex });
          const before = Number(u.searchParams.get('before') ?? Infinity);
          const older = all.filter((x) => x.confirmed && x.blockHeight < before).sort((a, b) => b.blockHeight - a.blockHeight);
          const page = older.slice(0, Math.min(Number(u.searchParams.get('limit') ?? 200), control.coinPageSize));
          return json({ txrefs: page.map(toRef), unconfirmed_txrefs: before === Infinity ? all.filter((x) => !x.confirmed).map(toRef) : [], ...(page.length < older.length ? { hasMore: true } : {}) });
        }
        if ((m = /^\/txs\/([0-9a-fA-F]{64})$/.exec(path))) {
          const e = snap.txsById.get(m[1].toLowerCase());
          if (!e) return text('not found', 404);
          return json({
            hash: e.tx.txid,
            block_height: e.confirmed ? e.blockHeight : -1,
            confirmations: e.confirmations,
            hex: e.rawHex,
            inputs: (e.tx.vin ?? []).map((v) => ({ prev_hash: v.txid, output_index: v.vout, script_type: v.coinbase ? 'empty' : 'pay-to-pubkey-hash' })),
            ...outputPage((e.tx.vout ?? []).map((o) => {
              const sp = snap.spends.get(`${e.tx.txid}:${o.n}`);
              return { value: Math.round(Number(o.value) * coinsPerUnit), script: String(o.scriptPubKey?.hex ?? '').toLowerCase(), spent_by: sp ? sp.spendTxid : undefined };
            }), 'limit'),
          });
        }
        if (path === '/txs/push' && req.method === 'POST') {
          try {
            const parsed = JSON.parse(bodyText);
            const txid = await node.rpc('sendrawtransaction', [parsed.tx]);
            return json({ tx: { hash: txid } });
          } catch (err) {
            return text(err.message, 400);
          }
        }
        return text('not found', 404);
      }

      text('unsupported', 404);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(err?.message ?? String(err));
    }
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const suffix = adapterKind === 'esplora' ? '' : `/api.${adapterKind}.com`;
  return {
    url: `http://127.0.0.1:${port}${suffix}`,
    control,
    clearCache() { blockCache.clear(); txCache.clear(); cachedSnapKey = null; cachedSnap = null; },
    close: () => new Promise((r) => server.close(r)),
  };
}

/** The same transaction with the other valid S in its first signature. It has another id, and a miner can take it. */
export function withOtherSignature(tx) {
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const byte = (n) => n.toString(16).padStart(2, '0');
  const at = (from) => parseInt(tx.slice(from, from + 2), 16) * 2;
  const script = 8 + 2 + 72, der = script + 4; // version, count and coin; the length of the script and of its first push
  const r = tx.slice(der + 4, der + 8 + at(der + 6));
  const sAt = der + 4 + r.length;
  const pubkey = tx.slice(sAt + 4 + at(sAt + 2) + 2, script + 2 + at(script));
  const other = (N - BigInt(`0x${tx.slice(sAt + 4, sAt + 4 + at(sAt + 2))}`)).toString(16).padStart(64, '0');
  const numbers = `${r}022100${other}`; // the other S is always the high one
  const push = `30${byte(numbers.length / 2)}${numbers}01`;
  const unlock = `${byte(push.length / 2)}${push}${pubkey}`;
  return `${tx.slice(0, script)}${byte(unlock.length / 2)}${unlock}${tx.slice(script + 2 + at(script))}`;
}

// Helper: extract 32-byte secret matching H from a mined/mempool Lotus or foreign claim tx
export function extractSecretFromHex(rawHex, hashLockHex) {
  const bytes = hexToBytes(rawHex);
  const target = hexToBytes(hashLockHex.toLowerCase());
  for (let i = 0; i + 32 <= bytes.byteLength; i += 1) {
    const cand = bytes.subarray(i, i + 32);
    const h = sha256(cand);
    if (h.every((b, idx) => b === target[idx])) return bytesToHex(cand);
  }
  return null;
}

/** A second address of a real server, for a chain whose node speaks the protocol of Vase by itself (eCash). */
async function startProxy(port) {
  const server = createHttpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      const answer = await fetch(`http://127.0.0.1:${port}${req.url}`, {
        method: req.method, headers: { 'content-type': req.headers['content-type'] ?? 'application/x-protobuf' }, ...(req.method === 'POST' ? { body: Buffer.concat(chunks) } : {}),
      });
      res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/x-protobuf' });
      res.end(Buffer.from(await answer.arrayBuffer()));
    } catch (err) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(err?.message ?? String(err));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, control: {}, clearCache() {}, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

/**
 * Alice (a Vase user) and Mallory (the other side of her swaps) on a real lotusd and the real nodes of `chains`, each
 * behind two servers, as in production. eCash has three there: the third one here is a node of its own, which stands still
 * until `foreign.ecash.feed()` gives it the blocks of the other. `at(unix)` moves every clock; the computer's clock of Vase follows.
 */
export async function startSwapWorld({ chains = ['bitcoin'], baseTime = 1_800_000_000, loadExtra = [] } = {}) {
  const stops = [];
  const stop = async () => { for (const fn of stops.reverse()) await Promise.resolve().then(fn).catch(() => {}); };
  try {
    const lotus = await startRegtestLotusd();
    stops.push(() => lotus.stop());
    const KINDS = {
      bitcoin: { descriptor: BTC_REGTEST, servers: ['esplora', 'esplora'], unit: 1e8, wallet: 'miner', fund: 2, maturity: 115,
        args: ['-regtest', '-server', '-txindex=1', '-fallbackfee=0.0002', '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0'] },
      bitcoincash: { descriptor: BCH_REGTEST, servers: ['haskoin', 'blockchair'], unit: 1e8, wallet: 'miner', fund: 2, maturity: 115,
        args: ['--entrypoint', 'bitcoind', '-regtest', '-server', '-txindex=1', '-upgrade2027activationtime=4000000000', '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0'] },
      ecash: { servers: ['proxy', 'proxy'], unit: 100, wallet: 'miner', fund: 500_000, maturity: 115, ports: [18335], // 500,000 XEC
        args: ['--entrypoint', 'bitcoind', '-regtest', '-server', '-txindex=1', '-chronik=1', '-chronikbind=0.0.0.0:18335', '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0'] },
      dogecoin: { descriptor: DOGE_REGTEST, servers: ['blockcypher', 'blockchair'], unit: 1e8, wallet: undefined, fund: 500, maturity: 255,
        args: ['--entrypoint', '/usr/bin/dogecoind', '-daemon=0', '-regtest', '-server', '-txindex=1', '-rpcport=18443', '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0'] },
    };
    const foreign = {};
    const endpoints = {};
    for (const chain of chains) {
      const kind = KINDS[chain];
      const node = await startDockerNode(chain, IMAGES[chain], kind.args, 18443, kind.ports);
      stops.push(() => node.stop());
      const bridges = [];
      for (const adapterKind of kind.servers) {
        const bridge = adapterKind === 'proxy' ? await startProxy(node.extraPorts[0]) : await startChainBridge({ chain, descriptor: kind.descriptor, node, adapterKind, coinsPerUnit: kind.unit });
        stops.push(() => bridge.close());
        bridges.push(bridge);
      }
      await node.rpc('setmocktime', [baseTime]);
      if (kind.wallet) await node.rpc('createwallet', [kind.wallet]);
      const miner = await node.rpc('getnewaddress', [], kind.wallet);
      await node.rpc('generatetoaddress', [kind.maturity, miner], kind.wallet);
      foreign[chain] = {
        ...kind, node, bridges, miner,
        mine: (n = 1) => node.rpc('generatetoaddress', [n, miner], kind.wallet),
        /** Blocks that take nothing out of the mempool, as when they ask for a higher fee than what waits there. */
        mineEmpty: async (n = 1) => { for (let i = 0; i < n; i += 1) await node.rpc('generateblock', [miner, []], kind.wallet); },
      };
      endpoints[chain] = { regtest: bridges.map((bridge) => bridge.url) };
      if (chain === 'ecash') {
        const f = foreign.ecash;
        const third = await startDockerNode('ecash3', IMAGES.ecash, kind.args, 18443, kind.ports);
        stops.push(() => third.stop());
        await third.rpc('setmocktime', [baseTime]);
        endpoints.ecash.regtest.push(`http://127.0.0.1:${third.extraPorts[0]}`);
        const chronikHas = async (n) => { // the node indexes a block a moment after it has it
          const best = await n.rpc('getbestblockhash');
          for (let i = 0; i < 100; i += 1) {
            if ((await fetch(`http://127.0.0.1:${n.extraPorts[0]}/block/${best}`)).ok) return;
            await delay(50);
          }
          throw new Error('ecash chronik lag');
        };
        const { mine } = f;
        Object.assign(f, {
          third,
          mine: async (n = 1) => { await mine(n); await chronikHas(node); },
          mineOnly: async (rawTxs) => { await node.rpc('generateblock', [miner, rawTxs], kind.wallet); await chronikHas(node); },
          feed: async () => {
            const height = await node.rpc('getblockcount');
            const { time } = await node.rpc('getblockheader', [await node.rpc('getbestblockhash')]);
            await third.rpc('setmocktime', [time]); // a block from the future is refused
            for (let h = (await third.rpc('getblockcount')) + 1; h <= height; h += 1) {
              const refused = await third.rpc('submitblock', [await node.rpc('getblock', [await node.rpc('getblockhash', [h]), 0])]);
              if (refused) throw new Error(`the third ecash node refuses block ${h}: ${refused}`);
            }
            await chronikHas(third);
          },
        });
      }
    }

    const cacheDir = mkdtempSync(join(tmpdir(), 'vite-l2-world-'));
    stops.push(() => rmSync(cacheDir, { recursive: true, force: true }));
    const vite = await startVite({ cacheDir });
    stops.push(() => vite.close());
    const load = (path) => vite.ssrLoadModule(path);
    const M = {
      W: (await load('/src/lotus-wallet/wallet.ts')).LotusWallet,
      R: await load('/src/cross-chain-rpc.js'),
      S: await load('/src/cross-chain-swap.js'),
      U: await load('/src/cross-chain-utxo.js'),
      P: await load('/src/device-pairing.js'),
      O: await load('/src/open-swaps.js'),
      net: await load('/src/lotus-wallet/network.ts'),
      payChain: await load('/src/payment-chain.js'),
    };
    for (const [name, path] of loadExtra) M[name] = existsSync(fileURLToPath(new URL(`..${path}`, import.meta.url))) ? await load(path) : {}; // a Vase without this file has to fail the test, not the import

    await lotus.rpc('setmocktime', [baseTime]);
    const lotusMiner = M.net.lotusKeyhashDestination('regtest', M.net.lotusXOnlyKey(new Uint8Array(32).fill(0x99))).address;
    const mineLotus = async (n = 1, to = lotusMiner) => {
      await lotus.rpc('generatetoaddress', [n, to]);
      await lotus.waitChronik();
    };
    await mineLotus(1);
    const checkpoint = { height: 1, hash: await lotus.rpc('getblockhash', [1]) };
    const config = await lotus.rpc('getchainconfig');
    const lotusChain = M.payChain.capturedRegtestPaymentChain({
      profile: {
        signing_chain_id_hex: lotus.binding.chainId,
        genesis_chronik_hex: lotus.binding.genesis,
        chronik_index_profile_id: lotus.binding.profileId,
        rpc_genesis_byte_order: lotus.rpcOrder,
        caip2: `bip122:${(await lotus.rpc('getblockhash', [0])).slice(0, 32)}`,
        rpc_chain_kind: config.chain.kind,
      },
    });
    const openWallet = async (seed) => {
      let saved = '';
      const wallet = await M.W.createForPinnedRegtest({
        profile: { ...lotusChain, indexProfile: lotus.binding.profileId, rpcOrder: lotus.rpcOrder },
        chronikUrl: lotus.chronikUrl,
        checkpoint,
        seed,
        storeFor: () => ({ load: () => saved || undefined, save: (text) => { saved = text; } }),
      });
      await wallet.sync();
      return wallet;
    };
    const person = async (firstByte) => {
      const seed = Uint8Array.from({ length: 32 }, (_, i) => i + firstByte);
      const wallet = await openWallet(seed);
      const keys = Object.fromEntries(['lotus', 'bitcoin', 'bitcoincash', 'ecash', 'dogecoin'].map((chain) => [chain, M.S.deriveForeignSwapKey(seed, chain, 'default-account', 'regtest')]));
      return { seed, wallet, keys, pub: (chain) => (chain === 'lotus' ? keys.lotus.xOnlyPubkeyHex : keys[chain].publicKeyHex) };
    };
    const alice = await person(11);
    const mallory = await person(91);
    for (const { wallet } of [alice, mallory]) await mineLotus(4, wallet.localReceiveAddress().raw);
    await mineLotus(105);
    for (const { wallet } of [alice, mallory]) await wallet.sync();
    for (const chain of chains) {
      const f = foreign[chain];
      for (const { keys } of [alice, mallory]) await f.node.rpc('sendtoaddress', [keys[chain].address, f.fund], f.wallet);
      await f.mine(6);
    }

    let clock = baseTime;
    const world = {
      M, lotus, foreign, endpoints, alice, mallory, mineLotus, stop, checkpoint,
      approvals: [],
      now: () => clock * 1000,
      get clock() { return clock; },
      /** Only the computer's clock. */
      set clock(unix) { clock = unix; },
      /** Moves the computer's clock and the clock of every node, and mines so many blocks that their median time follows. */
      async at(unix, { blocks = 11, only = ['lotus', ...chains], empty = false } = {}) {
        clock = unix;
        for (const chain of only) {
          const rpc = chain === 'lotus' ? lotus.rpc : foreign[chain].node.rpc;
          await rpc('setmocktime', [unix]);
          if (chain === 'lotus') await mineLotus(blocks);
          else if (empty) await foreign[chain].mineEmpty(blocks);
          else await foreign[chain].mine(blocks);
        }
      },
      call: (method, params, { who = alice, storage, ...rest }) => M.R.handleCrossChainRpcRequest(
        { id: `r${Math.random().toString(36).slice(2)}`, method, params },
        { verifiedOrigin: 'https://padmaswap.example' },
        {
          getSeed: () => who.seed, getWallet: async () => who.wallet, network: 'regtest', storage, lotusChronik: lotus.chronik,
          endpoints, now: world.now, approve: async (details) => { world.approvals.push(details); return { approved: true }; }, ...rest,
        },
      ),
      /** What an open Vase does by itself once a minute. */
      check: (storage, rest = {}) => M.R.refundExpiredSwaps({
        seed: alice.seed, getWallet: async () => alice.wallet, network: 'regtest', storage, lotusChronik: lotus.chronik, endpoints, now: world.now, ...rest,
      }),
      /** Alice locks `amount` on `chain` for `theirAmount` of Mallory on `theirChain`, with the message of the page. */
      async aliceLocks({ storage, chain = 'lotus', amount = '5000000', theirChain = 'bitcoin', theirAmount = '200000', tB = clock + 24 * 3600, tA = clock + 48 * 3600, terms = {} }) {
        const prepared = await world.call('lotus_htlcPrepareSecret', { chain }, { storage });
        const lock = await world.call('lotus_htlcCreateLock', {
          terms: {
            swapId: prepared.result.swapId, chain, hashLockHex: prepared.result.hashLockHex, amountAtoms: amount,
            recipientPubkeyHex: mallory.pub(chain), refundTimeUnix: tA, responderChain: theirChain, responderRefundTimeUnix: tB,
            counterpartyAmountAtoms: theirAmount, counterpartySenderPubkeyHex: mallory.pub(theirChain), ...terms,
          },
        }, { storage });
        assert.ok(lock.result?.txid, `lock: ${JSON.stringify(lock.error)}`);
        if (chain === 'lotus') { await mineLotus(6); await alice.wallet.sync(); } else await foreign[chain].mine(6);
        return { ...lock.result, hash: prepared.result.hashLockHex, tA, tB, chain, theirChain, amount, theirAmount };
      },
      htlc: ({ chain, hash, refundTimeUnix, sender, recipient }) => (chain === 'lotus'
        ? M.U.compileLotusHtlcContract({ hashLockHex: hash, refundTimeUnix, senderPubkeyHex: sender.pub(chain), recipientPubkeyHex: recipient.pub(chain) })
        : M.U.deriveHtlcContract({ chain, network: 'regtest', hashLockHex: hash, refundTimeUnix, senderPubkeyHex: sender.pub(chain), recipientPubkeyHex: recipient.pub(chain) })),
      /** One transaction of the miner's wallet that pays every `values` to the same script. */
      async payMany(chain, contract, values) {
        const f = foreign[chain];
        const script = contract.lockingScriptHex;
        const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b.toString('hex'); };
        const count = values.length < 0xfd ? Buffer.from([values.length]).toString('hex') : `fd${Buffer.from([values.length & 0xff, values.length >> 8]).toString('hex')}`;
        const unsigned = `0200000000${count}${values.map((v) => `${u64(v)}${(script.length / 2).toString(16).padStart(2, '0')}${script}`).join('')}00000000`;
        const funded = await f.node.rpc('fundrawtransaction', [unsigned, ...(chain === 'bitcoin' ? [{ changePosition: values.length }, false] : [])], f.wallet);
        const signed = await f.node.rpc(chain === 'dogecoin' ? 'signrawtransaction' : 'signrawtransactionwithwallet', [funded.hex], f.wallet);
        return f.node.rpc('sendrawtransaction', [signed.hex], f.wallet);
      },
      /** The other device of Alice gets a copy of the swaps once, as with the QR code. */
      async pair(from, to) {
        const bundle = M.P.buildVaseStateBundleBytes({ checkpoint: checkpoint.hash, pendingSwaps: M.P.collectLocalWalletState(checkpoint.hash, from).pendingSwaps });
        await M.P.applyVasePairingBundleData(checkpoint.hash, alice.seed, M.P.parseVaseStateBundleBytes(bundle, checkpoint.hash), to);
      },
      async emptyBitcoinOfAlice() {
        const f = foreign.bitcoin;
        const key = alice.keys.bitcoin;
        const coins = (await f.node.rpc('scantxoutset', ['start', [`addr(${key.address})`]])).unspents.map((u) => ({ txid: u.txid, vout: u.vout, valueSats: String(Math.round(u.amount * 1e8)) }));
        if (coins.length === 0) return;
        const sum = coins.reduce((total, coin) => total + BigInt(coin.valueSats), 0n);
        const away = M.U.buildAndSignHtlcLockTx({
          chain: 'bitcoin', network: 'regtest', utxos: coins, htlcContract: M.U.p2pkhContractOf({ chain: 'bitcoin', network: 'regtest', address: mallory.keys.bitcoin.address }),
          amountSats: sum - 20_000n, senderSecretKey: key.secretKey, feeSats: 20_000n,
        });
        await f.node.rpc('sendrawtransaction', [away.rawTxHex]);
        await f.mine(1);
      },
      /** Alice locks BTC for XPI, and no block has it yet. */
      async lockBitcoin(storage, amount, rest = {}) {
        const tB = clock + 24 * 3600, tA = clock + 48 * 3600;
        const { result: prepared } = await world.call('lotus_htlcPrepareSecret', { chain: 'bitcoin' }, { storage });
        const lock = await world.call('lotus_htlcCreateLock', { terms: {
          swapId: prepared.swapId, chain: 'bitcoin', hashLockHex: prepared.hashLockHex, amountAtoms: amount, recipientPubkeyHex: mallory.pub('bitcoin'), refundTimeUnix: tA,
          responderChain: 'lotus', responderRefundTimeUnix: tB, counterpartyAmountAtoms: '5000000', counterpartySenderPubkeyHex: mallory.pub('lotus'),
        } }, { storage, ...rest });
        assert.ok(lock.result?.broadcasted, JSON.stringify(lock.error));
        return { ...lock.result, hash: prepared.hashLockHex, tA, tB, chain: 'bitcoin', theirChain: 'lotus', amount, theirAmount: '5000000' };
      },
      /** Mallory locks their side, `deep` enough. */
      async malloryLocks(swap, { deep = true } = {}) {
        const contract = world.htlc({ chain: swap.theirChain, hash: swap.hash, refundTimeUnix: swap.tB, sender: mallory, recipient: alice });
        if (swap.theirChain === 'lotus') {
          await mallory.wallet.sync();
          const { txid } = await mallory.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: BigInt(swap.theirAmount), root: contract.root }], broadcast: true });
          await mineLotus(deep ? 6 : 1);
          return { txid, vout: 0, contract, value: swap.theirAmount };
        }
        const txid = await world.payMany(swap.theirChain, contract, [swap.theirAmount]);
        const { vout } = await foreign[swap.theirChain].node.rpc('getrawtransaction', [txid, true]);
        if (deep) await foreign[swap.theirChain].mine(swap.theirChain === 'dogecoin' ? 40 : 6);
        return { txid, vout: vout.find((out) => out.scriptPubKey.hex === contract.lockingScriptHex).n, contract, value: swap.theirAmount };
      },
      /** Mallory takes their own foreign lock back, with this fee. */
      malloryRefunds: (swap, lock, feeSats = 30_000n) => M.U.buildAndSignHtlcRefundTx({
        chain: swap.theirChain, network: 'regtest', utxo: { txid: lock.txid, vout: lock.vout, valueSats: BigInt(lock.value) }, htlcScript: lock.contract.redeemScript,
        refundTimeUnix: swap.tB, senderSecretKey: mallory.keys[swap.theirChain].secretKey, destinationAddress: mallory.keys[swap.theirChain].address, feeSats,
      }),
      /** Mallory takes the XPI that Alice locked, with the secret, and mines it. */
      async malloryTakesXpi(swap, secret) {
        const contract = world.htlc({ chain: 'lotus', hash: swap.hash, refundTimeUnix: swap.tA, sender: alice, recipient: mallory });
        const status = await lotus.chronik.status();
        const key = mallory.keys.lotus;
        const [txid, vout] = swap.lockId.split(':');
        const taken = M.U.buildAndSignLotusHtlcSpendTx({
          artifact: contract.artifact, coin: { flags: 0, value: BigInt(swap.amount), branches: [contract.root], paths: [[0]] }, prevTxid: txid, prevIndex: Number(vout),
          methodName: 'claim', preimageHex: secret, secretKey: key.secretKey, destinationRoot: contract.root, chainId: status.binding.chainId, exactFeeAtoms: 500_000n,
          feeParameters: { relayAtomsPerKcu: 1n, floorAtomsPerKcu: 1n, dustLimitAtoms: BigInt(status.dustLimitAtoms) },
        });
        await lotus.chronik.broadcastTx(hexToBytes(taken.rawTxHex));
        await mineLotus(1);
        const output = await lotus.chronik.output(taken.txid, 0);
        assert.ok(output?.output?.creation?.height !== undefined, 'the XPI went to Mallory in a block');
        return taken.txid;
      },
      /** The secret of `hash` in what waits in the mempool of `chain`: what anybody can read there. */
      async secretInMempool(chain, hash) {
        const { node } = foreign[chain];
        for (const txid of await node.rpc('getrawmempool')) {
          const secret = extractSecretFromHex((await node.rpc('getrawtransaction', [txid, true])).hex, hash);
          if (secret) return { secret, txid };
        }
        return null;
      },
    };
    return world;
  } catch (err) {
    await stop();
    throw err;
  }
}
