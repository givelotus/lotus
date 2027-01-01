// Permanent regtest security tests for Lotus #958 cross-chain swaps (A3a, A3b):
//   - A3a: 60+ small dust outputs mined before an HTLC lock must never hide the
//          lock or its spend/preimage on Lotus or Bitcoin (direct txid:vout
//          lookup + full pagination across all pages).
//   - A3b: Once the initiator claims the responder's lock and reveals the
//          preimage on chain, the responder's wallet automatically claims the
//          saved counterparty lock in both directions (XPI<->BTC) without
//          needing the page, and keeps a separate state (`counterparty_claimed`)
//          until its own claim transaction is actually mined on chain.
//
// Runs against real regtest `lotusd` (with Chronik) and real regtest `bitcoind`
// (Docker `lncm/bitcoind:v27.0`) behind an ephemeral-port Esplora HTTP server.
// The tests of coins with a CashToken need a real Bitcoin Cash node (Docker `zquestz/bitcoin-cash-node`).

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startVite } from './vite-server.mjs';
import { ChronikClient } from '@givelotus/chronik-client';
import { BROWSER_CONNECT_PROTOCOL } from '@givelotus/browser-connect';
import { finalizeTransactionCall, prepareTransactionCall } from '@givelotus/compiler/transaction-runtime';
import {
  BCH_REGTEST, BTC_REGTEST, DOGE_TESTNET, SIGHASH_ALL, SIGHASH_FORKID, decodeAddress, encodeAddress, internalHashFromBytes, lockingScript,
  privateKeyFromSecretBytes, serializeTransaction, sighash, signEcdsa,
} from '@givelotus/nakamoto';
import { LOTUS_NO_LOCK, LOTUS_SEQUENCE_FINAL, encodeLotusRawAddress, encodeLotusTransaction } from '@givelotus/nakamoto/lotus';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { MAX_NATIVE_BRANCH_BODY_BYTES, validBranchQuery } from '../scripts/branch-query.mjs';
import { createLiveGateway } from '../scripts/live-server.mjs';
import { retryNativeIndexRead } from '../scripts/loopback-node-fetch.mjs';
import { withoutAnySignal } from './older-browser.mjs';
import { openVasePage } from './open-swaps-page.mjs';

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
const LOTUSD_CANDIDATES = [
  process.env.LOTUS_REGTEST_BIN,
  process.env.LOTUS_V2_REGTEST_BIN,
  process.env.LOTUS_BIN,
  join(homedir(), 'lotus-mainnet-reward-node/bin/lotusd'),
  join(homedir(), '.agents/cache/lotus-qa/lotusd'),
  new URL('../../../daemon/.build/v2/src/lotusd', import.meta.url).pathname,
  COMMON_REPO_ROOT ? join(COMMON_REPO_ROOT, 'daemon/.build/v2/src/lotusd') : null,
].filter(Boolean);
const LOTUSD_BIN = LOTUSD_CANDIDATES.find((p) => existsSync(p)) || '';
const BITCOIND_IMAGE = process.env.BITCOIND_IMAGE || 'lncm/bitcoind:v27.0';
const BCHN_IMAGE = process.env.BCHN_IMAGE || 'zquestz/bitcoin-cash-node:29.2.0@sha256:f3109c7e75e5f15fd840b3fd21aa99e32f12d7753c3fefc93e19ed9e164e8d1e';

function freePort() {
  return new Promise((res, rej) => {
    const srv = createNetServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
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

const J = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
const errOf = (r) => (r?.error ? `REFUSED ${r.error.message}` : 'ACCEPTED');

async function startRegtestLotusd(lotusArgs = []) {
  assert.ok(
    LOTUSD_BIN && existsSync(LOTUSD_BIN),
    `lotusd binary not found (checked: ${LOTUSD_CANDIDATES.join(', ')})`,
  );
  const rpcPort = await freePort();
  const chronikPort = await freePort();
  const datadir = mkdtempSync(join(tmpdir(), 'vase-l2-lotusd-'));
  const logFd = openSync(join(datadir, 'lotusd.log'), 'w');
  const proc = spawn(
    LOTUSD_BIN,
    [
      '-regtest',
      `-datadir=${datadir}`,
      '-server=1',
      '-listen=0',
      '-networkactive=0',
      '-disablewallet=1',
      '-gbtwithoutpeers=1',
      ...launchRuleArgs(LOTUSD_BIN),
      '-acceptnonstdtxn=0',
      ...lotusArgs,
      '-chronik=1',
      `-chronikbind=127.0.0.1:${chronikPort}`,
      '-rpcbind=127.0.0.1',
      `-rpcport=${rpcPort}`,
      '-printtoconsole=1',
    ],
    { stdio: ['ignore', logFd, logFd] },
  );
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
    if (closed) {
      throw new Error(`lotusd exited: ${readFileSync(join(datadir, 'lotusd.log'), 'utf8').slice(-800)}`);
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
  assert.ok(status?.ready, 'Lotus Chronik ready');

  const rpcGenesis = await rpc('getblockhash', [0]);
  const rpcOrder = status.binding.genesis === rpcGenesis ? 'native' : 'reverse-native';
  const chronik = new ChronikClient({ baseUrl: chronikUrl, coreHashOrder: rpcOrder });

  return {
    rpc,
    chronik,
    chronikUrl,
    rpcOrder,
    binding: status.binding,
    async stop() {
      if (!closed && proc.pid) proc.kill('SIGTERM');
      const t = setTimeout(() => { if (!closed && proc.pid) proc.kill('SIGKILL'); }, 5_000);
      await exited;
      clearTimeout(t);
      rmSync(datadir, { recursive: true, force: true });
    },
  };
}

/** All transactions that pay or spend `script`, newest first, as an address index lists them. */
async function scriptHistory(rpc, script) {
  const tip = await rpc('getblockcount');
  const own = new Set();
  const found = [];
  const take = (tx) => {
    const pays = tx.vout.filter((o) => o.scriptPubKey.hex === script);
    for (const o of pays) own.add(`${tx.txid}:${o.n}`);
    if (pays.length > 0 || tx.vin.some((i) => own.has(`${i.txid}:${i.vout}`))) found.unshift(tx);
  };
  for (let height = 102; height <= tip; height += 1) {
    const block = await rpc('getblock', [await rpc('getblockhash', [height]), 2]);
    for (const tx of block.tx) take({ ...tx, blockhash: block.hash, confirmations: block.confirmations });
  }
  for (const txid of await rpc('getrawmempool')) take(await rpc('getrawtransaction', [txid, true]));
  return found;
}

async function startRegtestBitcoindAndEsplora(feeArgs = ['-fallbackfee=0.0001']) {
  const rpcPort = await freePort();
  const password = randomBytes(16).toString('hex');
  const containerName = `vase-l2-btc-${process.pid}-${Date.now()}-${randomBytes(3).toString('hex')}`;
  try {
    execFileSync(
      'docker',
      [
        'run', '-d', '--name', containerName,
        '-p', `127.0.0.1:${rpcPort}:18443`,
        BITCOIND_IMAGE,
        '-regtest', '-server', '-txindex=1', ...feeArgs,
        '-rpcworkqueue=256', // the fake server asks for 25 transactions at once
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

    const spentOutpoints = new Map(); // `${prevTxid}:${prevVout}` -> spendTxid
    const state = { maxAddressUtxos: null, failTxHexForTxid: null };

    async function indexTxSpends(txid) {
      const tx = await rpc('getrawtransaction', [txid, true]);
      for (const vin of tx.vin || []) {
        if (vin.txid && vin.vout !== undefined) {
          spentOutpoints.set(`${vin.txid.toLowerCase()}:${vin.vout}`, tx.txid.toLowerCase());
        }
      }
    }

    async function indexBlockSpends(blockHash) {
      const blk = await rpc('getblock', [blockHash, 2]);
      for (const tx of blk.tx || []) {
        for (const vin of tx.vin || []) {
          if (vin.txid && vin.vout !== undefined) {
            spentOutpoints.set(`${vin.txid.toLowerCase()}:${vin.vout}`, tx.txid.toLowerCase());
          }
        }
      }
    }

    // bitcoind still knows a transaction that a reorg replaced; an Esplora server does not.
    async function knownTx(txid) {
      const tx = await rpc('getrawtransaction', [txid, true]);
      if (!(tx.confirmations > 0) && !(await rpc('getrawmempool')).includes(tx.txid)) throw new Error('replaced');
      return tx;
    }

    async function txStatusFor(tx) {
      if (tx.confirmations > 0) {
        const header = await rpc('getblockheader', [tx.blockhash, true]);
        return {
          confirmed: true,
          block_height: header.height,
          block_hash: header.hash,
          block_time: header.time,
        };
      }
      return { confirmed: false };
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
      // Sort oldest-first (lowest block_height, then txid, then vout) just like indexed scans.
      const list = Array.from(utxoMap.values()).sort((a, b) => {
        const ah = a.status.confirmed ? a.status.block_height : Number.MAX_SAFE_INTEGER;
        const bh = b.status.confirmed ? b.status.block_height : Number.MAX_SAFE_INTEGER;
        if (ah !== bh) return ah - bh;
        if (a.txid !== b.txid) return a.txid.localeCompare(b.txid);
        return a.vout - b.vout;
      });
      if (state.newestAddressUtxos) return list.reverse().slice(0, state.newestAddressUtxos);
      if (Number.isInteger(state.maxAddressUtxos) && state.maxAddressUtxos > 0) {
        return list.slice(0, state.maxAddressUtxos);
      }
      return list;
    }

    const esploraServer = http.createServer(async (req, res) => {
      const port = esploraServer.address()?.port ?? 0;
      const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      res.setHeader('access-control-allow-origin', '*'); // as the public servers do; none of them needs a preflight
      try {
        const failure = state.failing?.(req.method, pathname);
        if (failure) {
          res.writeHead(failure);
          res.end('failing');
          return;
        }
        if (req.method === 'GET' && pathname === '/fee-estimates' && state.feeRate) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ 3: state.feeRate }));
          return;
        }
        // As mempool.space does: 50 transactions, those that wait first. `/chain` has the mined ones, 25 on a page.
        const historyMatch = /^\/address\/([^/]+)\/txs(\/chain)?(?:\/([0-9a-f]{64}))?$/.exec(pathname);
        if (req.method === 'GET' && historyMatch) {
          const { scriptPubKey } = await rpc('validateaddress', [decodeURIComponent(historyMatch[1])]);
          const all = await scriptHistory(rpc, scriptPubKey);
          const mined = all.filter((t) => t.confirmations > 0);
          const from = mined.findIndex((t) => t.txid === historyMatch[3]) + 1;
          const list = historyMatch[2] ? mined.slice(from, from + 25) : [...all.filter((t) => !mined.includes(t)), ...mined].slice(0, 50);
          const page = await Promise.all(list.map(async (tx) => ({
            txid: tx.txid,
            vin: tx.vin.map(({ txid, vout }) => ({ txid, vout })),
            vout: tx.vout.map((o) => ({ value: Math.round(o.value * 1e8), scriptpubkey: o.scriptPubKey.hex })),
            status: await txStatusFor(tx),
          })));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify(page));
          return;
        }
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
        const txJsonMatch = /^\/tx\/([0-9a-fA-F]{64})$/.exec(pathname);
        if (req.method === 'GET' && txJsonMatch) {
          let tx;
          try {
            tx = await knownTx(txJsonMatch[1].toLowerCase());
          } catch {
            res.writeHead(404, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Transaction not found' }));
            return;
          }
          const status = await txStatusFor(tx);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            txid: tx.txid,
            vout: (tx.vout || []).map((o) => ({
              value: Math.round(Number(o.value) * 1e8),
              scriptpubkey: o.scriptPubKey?.hex ?? '',
              scriptpubkey_address: o.scriptPubKey?.address ?? null,
            })),
            status,
          }));
          return;
        }
        const txHexMatch = /^\/tx\/([0-9a-fA-F]{64})\/hex$/.exec(pathname);
        if (req.method === 'GET' && txHexMatch) {
          const requestedTxid = txHexMatch[1].toLowerCase();
          if (state.failTxHexForTxid && requestedTxid === state.failTxHexForTxid) {
            state.failTxHexForTxid = null;
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'transient esplora 503' }));
            return;
          }
          const known = await knownTx(requestedTxid).catch(() => null);
          res.writeHead(known ? 200 : 404, { 'content-type': 'text/plain' });
          res.end(known?.hex ?? 'Transaction not found');
          return;
        }
        const outspendMatch = /^\/tx\/([0-9a-fA-F]{64})\/outspend\/(\d+)$/.exec(pathname);
        if (req.method === 'GET' && outspendMatch) {
          const txid = outspendMatch[1].toLowerCase();
          const vout = Number(outspendMatch[2]);
          const key = `${txid}:${vout}`;
          // Refresh mempool spends so spends broadcast via raw RPC are visible too.
          const mempoolTxids = await rpc('getrawmempool', [false]);
          for (const mtxid of mempoolTxids) {
            try { await indexTxSpends(mtxid); } catch { /* ignore */ }
          }
          const spendTxid = spentOutpoints.get(key) ?? null;
          if (!spendTxid) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ spent: false }));
            return;
          }
          let status = { confirmed: false };
          try {
            status = await txStatusFor(await knownTx(spendTxid));
          } catch {
            // evicted from the mempool, or a reorg replaced it
            spentOutpoints.delete(key);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ spent: false }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ spent: true, txid: spendTxid, status }));
          return;
        }
        if (req.method === 'POST' && pathname === '/tx') {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const rawHex = Buffer.concat(chunks).toString('utf8').trim();
          let { txid } = await rpc('decoderawtransaction', [rawHex]);
          state.lastTx = rawHex;
          if (state.dropNextTx) {
            state.dropNextTx = false; // accepted, but it never gets into a block
          } else {
            await rpc('sendrawtransaction', [rawHex]);
            await indexTxSpends(txid);
          }
          if (state.answerTxid) {
            txid = state.answerTxid;
            state.answerTxid = null;
          }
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
      esploraServer.listen(0, '127.0.0.1', resolve);
    });
    const esploraPort = esploraServer.address().port;

    return {
      rpc,
      minerAddr,
      esploraPort,
      esploraUrl: `http://127.0.0.1:${esploraPort}`,
      state,
      async mine(blocks = 1) {
        const hashes = await rpc('generatetoaddress', [blocks, minerAddr], 'miner');
        for (const h of hashes) {
          await indexBlockSpends(h);
        }
        return hashes;
      },
      /** One block with exactly these raw transactions, whatever the mempool holds. */
      async mineOnly(rawTxs) {
        const { hash } = await rpc('generateblock', [minerAddr, rawTxs], 'miner');
        await indexBlockSpends(hash);
      },
      async fundAddress(address, btcAmount = 0.05) {
        const txid = await rpc('sendtoaddress', [address, btcAmount], 'miner');
        await this.mine(1);
        return txid;
      },
      async dustAddress(address, count = 60, btcEach = 0.00001) {
        // Send `count` distinct small outputs paying `address` in batches of 15
        // (staying under bitcoind's 25-descendant mempool chain limit).
        let firstOutpoint = null;
        for (let i = 0; i < count; i += 1) {
          const txid = await rpc('sendtoaddress', [address, btcEach], 'miner');
          if (!firstOutpoint) {
            const tx = await rpc('getrawtransaction', [txid, true]);
            const vout = tx.vout.find((o) => o.scriptPubKey?.address === address)?.n ?? 0;
            firstOutpoint = { txid, vout };
          }
          if ((i + 1) % 15 === 0 || i + 1 === count) {
            await this.mine(1);
          }
        }
        return firstOutpoint;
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

async function createSwapTestEnv({ feeArgs, lotusArgs } = {}) {
  const lotus = await startRegtestLotusd(lotusArgs);
  let btc;
  let vite;
  let viteCacheDir;
  const stopAll = async () => {
    await vite?.close().catch(() => {});
    if (viteCacheDir) rmSync(viteCacheDir, { recursive: true, force: true });
    await btc?.stop().catch(() => {});
    await lotus.stop().catch(() => {});
  };
  try {
    btc = await startRegtestBitcoindAndEsplora(feeArgs);
    viteCacheDir = mkdtempSync(join(tmpdir(), 'vite-l2-'));
    vite = await startVite({ cacheDir: viteCacheDir });
    const { LotusWallet } = await vite.ssrLoadModule('/src/lotus-wallet/wallet.ts');
    const net = await vite.ssrLoadModule('/src/lotus-wallet/network.ts');
    const { capturedRegtestPaymentChain } = await vite.ssrLoadModule('/src/payment-chain.js');
    const R = await vite.ssrLoadModule('/src/cross-chain-rpc.js');
    const S = await vite.ssrLoadModule('/src/cross-chain-swap.js');
    const U = await vite.ssrLoadModule('/src/cross-chain-utxo.js');
    const D = await vite.ssrLoadModule('/src/device-pairing.js');

    const miner = net.lotusKeyhashDestination('regtest', net.lotusXOnlyKey(new Uint8Array(32).fill(0x99))).address;
    const mineL = async (n = 1, to = miner) => {
      const hs = await lotus.rpc('generatetoaddress', [n, to]);
      await lotus.rpc('syncwithvalidationinterfacequeue');
      const tip = BigInt(await lotus.rpc('getblockcount'));
      for (let i = 0; i < 400; i += 1) {
        const s = await lotus.chronik.status();
        if (
          s.ready &&
          s.indexedAnchor?.height === tip &&
          s.authoritativeAnchor?.height === tip &&
          s.feeRate?.height === tip
        ) {
          return hs;
        }
        await delay(25);
      }
      throw new Error('chronik lag');
    };
    const node = (h) => (lotus.rpcOrder === 'native' ? h : h.match(/../g).reverse().join(''));
    const lUnspent = async (txid, n = 0) => Boolean(await lotus.rpc('gettxout', [node(txid), n, false]));
    const lMined = async (txid) => {
      const [h] = await mineL(1);
      return (await lotus.rpc('getblock', [h, 1])).tx.some((t) => (t.txid ?? t) === node(txid));
    };
    const bMined = async (txid) => {
      const [h] = await btc.mine(1);
      return (await btc.rpc('getblock', [h, 1])).tx.includes(txid);
    };
    const bUnspent = async (txid, n = 0) => Boolean(await btc.rpc('gettxout', [txid, n, false]));
    const lMtp = async () => (await lotus.rpc('getblockchaininfo')).mediantime;
    const bMtp = async () => (await btc.rpc('getblockchaininfo')).mediantime;
    const now = async () => Math.max(await lMtp(), await bMtp());
    const warp = async (t) => {
      await lotus.rpc('setmocktime', [t + 1]);
      for (let i = 0; i < 20 && (await lMtp()) < t; i += 1) await mineL(1);
      await btc.rpc('setmocktime', [t + 1]);
      for (let i = 0; i < 20 && (await bMtp()) < t; i += 1) await btc.mine(1);
      assert.ok((await lMtp()) >= t && (await bMtp()) >= t, 'warp both chains past target MTP');
    };

    await mineL(1);
    const checkpoint = { height: 1, hash: await lotus.rpc('getblockhash', [1]) };
    const disc = await lotus.rpc('getchainconfig');
    const chain = capturedRegtestPaymentChain({
      profile: {
        signing_chain_id_hex: lotus.binding.chainId,
        genesis_chronik_hex: lotus.binding.genesis,
        chronik_index_profile_id: lotus.binding.profileId,
        rpc_genesis_byte_order: lotus.rpcOrder,
        caip2: `bip122:${(await lotus.rpc('getblockhash', [0])).slice(0, 32)}`,
        rpc_chain_kind: disc.chain.kind,
      },
    });
    const EP = { bitcoin: { regtest: btc.esploraUrl } };

    const handleX = (req, p, over) =>
      R.handleCrossChainRpcRequest(
        req,
        { verifiedOrigin: 'https://swap.example' },
        {
          ...p.common(),
          getSeed: () => p.seed,
          approve: async (d) => { p.approvals.push(d); return { approved: true }; },
          ...over,
        },
      );

    const person = async (n, name) => {
      const st = { text: '' };
      const p = {
        name,
        seed: Uint8Array.from({ length: 32 }, (_, i) => i + n),
        storage: memoryStorage(),
        approvals: [],
      };
      p.openWallet = (doFetch = fetch, chronikUrl = lotus.chronikUrl) => LotusWallet.createForPinnedRegtest({
        profile: { ...chain, indexProfile: lotus.binding.profileId, rpcOrder: lotus.rpcOrder },
        chronikUrl,
        checkpoint,
        seed: p.seed,
        fetch: doFetch,
        storeFor: () => ({
          load: () => st.text || undefined,
          save: (t) => { st.text = t; },
        }),
      });
      p.wallet = await p.openWallet();
      p.common = () => ({
        getWallet: async () => p.wallet,
        storage: p.storage,
        endpoints: EP,
        network: 'regtest',
        lotusChronik: lotus.chronik,
      });
      p.call = (method, params, over = {}) =>
        handleX(
          { protocol: BROWSER_CONNECT_PROTOCOL, id: 'x' + randomBytes(4).toString('hex'), method, params },
          p,
          over,
        );
      p.auto = () => R.refundExpiredSwaps({ seed: p.seed, ...p.common() });
      p.rec = (id) => S.getSwapRecord(id, { storage: p.storage });
      const a = (await p.call('lotus_getMultiChainAccounts', { chains: ['lotus', 'bitcoin'] })).result.accounts;
      p.xpi = a.find((x) => x.chain === 'lotus').publicKeyHex;
      p.btc = a.find((x) => x.chain === 'bitcoin').publicKeyHex;
      p.btcAddr = a.find((x) => x.chain === 'bitcoin').address;
      await mineL(6, p.wallet.localReceiveAddress().raw);
      for (let i = 0; i < 6; i += 1) await btc.fundAddress(p.btcAddr, 0.01);
      return p;
    };

    const A = await person(11, 'attacker');
    const V = await person(101, 'victim');
    // Dedicated attacker funding key for deterministic dust-txid grinding
    // (Chronik branch postings are ordered lexicographically by native txid || out_idx).
    const dustSecret = new Uint8Array(32).fill(0x42);
    const dustDest = net.lotusKeyhashDestination('regtest', net.lotusXOnlyKey(dustSecret));
    const dustCodec = net.bindLotusPaymentCodec(chain);
    await mineL(6, dustDest.address);
    await mineL(105);
    await A.wallet.sync();
    await V.wallet.sync();

    const key = (p, c) => S.deriveForeignSwapKey(p.seed, c, 'default-account', 'regtest');
    const secretOf = (p, id) => S.deriveSwapSecret(p.seed, id);
    const attackerDestRoot = net.lotusKeyhashDestination(
      'regtest',
      net.lotusXOnlyKey(new Uint8Array(32).fill(0x77)),
    ).root;
    const rawLotusSpend = async (p, terms, txid, value, methodName, preimageHex, send = (wire) => lotus.chronik.broadcastTx(wire)) => {
      const c = U.compileLotusHtlcContract({
        recipientPubkeyHex: terms.recipientPubkeyHex,
        senderPubkeyHex: terms.senderPubkeyHex,
        hashLockHex: terms.hashLockHex,
        refundTimeUnix: terms.refundTimeUnix,
      });
      const st = await lotus.chronik.status();
      const s = U.buildAndSignLotusHtlcSpendTx({
        artifact: c.artifact,
        coin: { flags: 0, value: BigInt(value), branches: [c.root], paths: [[0]] },
        prevTxid: txid,
        prevIndex: 0,
        methodName,
        preimageHex,
        refundTimeUnix: terms.refundTimeUnix,
        secretKey: key(p, 'lotus').secretKey,
        destinationRoot: attackerDestRoot,
        chainId: st.binding.chainId,
        feeParameters: {
          relayAtomsPerKcu: st.feeRate.atomsPerKcu,
          floorAtomsPerKcu: st.feeRate.floorAtomsPerKcu,
          dustLimitAtoms: st.dustLimitAtoms,
        },
      });
      await send(s.wire);
      return s.txid;
    };

    const dustLotus = async (_p, root, n = 105, maxTxidHex = '08' + 'f'.repeat(62)) => {
      // Pick an unspent funding coin owned by dustDest and grind a dust tx whose
      // native txid sorts strictly before `maxTxidHex` so all `n` outputs precede
      // the victim's lock in Chronik's `(txid, out_idx)` branch posting index.
      const page = await lotus.chronik.branchUtxos({ anyBranch: [dustDest.root], pageSize: 100 });
      const coinRec = (page.items ?? [])
        .map((i) => i.record)
        .find((r) => r && !r.spend && BigInt(r.value) >= BigInt(n) * 20_000n + 2_000_000n);
      assert.ok(coinRec, 'attacker has a mature funding coin for dust');
      const coinVal = BigInt(coinRec.value);
      const feeBase = 1_000_000n;
      const targetUpper = maxTxidHex.toLowerCase();
      let chosen = null;
      for (let nonce = 0; nonce < 4096; nonce += 1) {
        const dustOutputs = Array.from({ length: n }, () => ({ kind: 'spendable', value: 20_000n, root }));
        const changeVal = coinVal - BigInt(n) * 20_000n - feeBase - BigInt(nonce);
        const signed = dustCodec.signTransaction({
          inputs: [{ txid: coinRec.txid, outIdx: Number(coinRec.outIdx), value: coinVal, secret: dustSecret }],
          outputs: [...dustOutputs, { kind: 'spendable', value: changeVal, root: dustDest.root }],
        });
        if (signed.txid < targetUpper) {
          chosen = signed;
          break;
        }
      }
      assert.ok(chosen, `found dust txid < ${targetUpper.slice(0, 12)}`);
      await lotus.chronik.broadcastTx(chosen.raw);
      const mined = await lMined(chosen.txid);
      assert.equal(mined, true, `mined ${n} Lotus dust outputs at ${root}`);
      return chosen.txid;
    };

    const ensureLotusHiddenOffFirstPage = async (root, lockTxid) => {
      const check = async () => {
        const p100 = await lotus.chronik.branchUtxos({ anyBranch: [root], pageSize: 100 });
        return !p100.items.some((i) => i.record.txid === lockTxid);
      };
      if (!(await check())) {
        await dustLotus(A, root, 105, lockTxid);
      }
      const p50 = await lotus.chronik.branchUtxos({ anyBranch: [root], pageSize: 50 });
      assert.equal(
        p50.items.some((i) => i.record.txid === lockTxid),
        false,
        'precondition: dust outputs push the lock off page 1 (50 items)',
      );
      assert.equal(p50.exhausted, false, 'precondition: branchUtxos page 1 (50 items) is not exhausted');
      const p100 = await lotus.chronik.branchUtxos({ anyBranch: [root], pageSize: 100 });
      assert.equal(
        p100.items.some((i) => i.record.txid === lockTxid),
        false,
        'precondition: dust outputs push the lock off page 1 (100 items)',
      );
      assert.equal(p100.exhausted, false, 'precondition: branchUtxos page 1 (100 items) is not exhausted');
    };

    const prep = async (p, c) => (await p.call('lotus_htlcPrepareSecret', { chain: c })).result;
    const lockT = (id, c, H, amt, T, rcpt) => ({
      terms: {
        swapId: id,
        chain: c,
        hashLockHex: H,
        amountAtoms: String(amt),
        refundTimeUnix: T,
        recipientPubkeyHex: rcpt,
      },
    });
    const cp = (c, H, amt, T, from, to, lockId) => ({
      chain: c,
      hashLockHex: H,
      amountAtoms: String(amt),
      refundTimeUnix: T,
      senderPubkeyHex: from,
      recipientPubkeyHex: to,
      lockId,
    });

    return {
      lotus,
      btc,
      A,
      V,
      R,
      S,
      U,
      D,
      EP,
      mineL,
      miner,
      lUnspent,
      lMined,
      bMined,
      bUnspent,
      now,
      warp,
      key,
      secretOf,
      rawLotusSpend,
      dustLotus,
      dust: { codec: dustCodec, dest: dustDest, secret: dustSecret },
      ensureLotusHiddenOffFirstPage,
      prep,
      lockT,
      cp,
      stopAll,
    };
  } catch (err) {
    await stopAll();
    throw err;
  }
}

// Dogecoin over regtest bitcoind: legacy P2PKH and P2SH transactions follow the same consensus rules on
// both, only the address prefix differs. The server answers like Blockbook does by default: a spent
// output says `spent: true`, and names the spender only with `?spending=true` or an extended index.
const scriptOf = (addr) => {
  const d = decodeAddress(addr, DOGE_TESTNET);
  if (!d.ok) throw new Error('bad doge addr ' + addr);
  return Buffer.from(lockingScript(d.value.destination)).toString('hex');
};
async function startBlockbook(btc, { extendedIndex = false } = {}) {
  const spends = new Map();
  const idx = async () => {
    const tip = await btc.rpc('getblockcount');
    for (let h = (idx.h ?? 0) + 1; h <= tip; h += 1) {
      const b = await btc.rpc('getblock', [await btc.rpc('getblockhash', [h]), 2]);
      for (const tx of b.tx) for (const i of tx.vin) if (i.txid) spends.set(`${i.txid}:${i.vout}`, tx.txid);
      idx.h = h;
    }
    for (const id of await btc.rpc('getrawmempool')) {
      const tx = await btc.rpc('getrawtransaction', [id, true]);
      for (const i of tx.vin) if (i.txid) spends.set(`${i.txid}:${i.vout}`, tx.txid);
    }
  };
  const log = [];
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    log.push(`${req.method} ${req.url}`);
    const out = (c, v) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)); };
    try {
      const p = u.pathname.replace(/\/+$/, '');
      let m;
      if (p === '/api/v2') return out(200, { blockbook: { bestHeight: await btc.rpc('getblockcount') } });
      if ((m = /^\/api\/v2\/block\/(\d+)$/.exec(p))) {
        const h = await btc.rpc('getblockheader', [await btc.rpc('getblockhash', [Number(m[1])])]);
        return out(200, { height: h.height, hash: h.hash, time: h.time });
      }
      if ((m = /^\/api\/v2\/utxo\/(.+)$/.exec(p))) {
        const tip = await btc.rpc('getblockcount');
        const s = await btc.rpc('scantxoutset', ['start', [`raw(${scriptOf(m[1])})`]]);
        return out(200, s.unspents.map((x) => ({ txid: x.txid, vout: x.vout, value: String(Math.round(x.amount * 1e8)), height: x.height, confirmations: tip - x.height + 1 })));
      }
      if ((m = /^\/api\/v2\/tx\/([0-9a-f]{64})$/.exec(p))) {
        await idx();
        const tx = await btc.rpc('getrawtransaction', [m[1], true]).catch(() => null);
        if (!tx) return out(400, { error: `Transaction '${m[1]}' not found` });
        const names = extendedIndex || u.searchParams.get('spending') === 'true';
        const ht = tx.blockhash ? (await btc.rpc('getblockheader', [tx.blockhash])).height : -1;
        return out(200, { txid: tx.txid, hex: tx.hex, blockHeight: ht, confirmations: tx.confirmations ?? 0,
          vout: tx.vout.map((o) => { const sp = spends.get(`${tx.txid}:${o.n}`);
            return { value: String(Math.round(o.value * 1e8)), n: o.n, hex: o.scriptPubKey.hex, addresses: [], isAddress: true,
              ...(sp ? { spent: true, ...(names ? { spentTxId: sp } : {}) } : {}) }; }) });
      }
      if ((m = /^\/api\/v2\/address\/(.+)$/.exec(p))) {
        const all = await scriptHistory(btc.rpc, scriptOf(m[1]));
        const size = Number(u.searchParams.get('pageSize'));
        const page = Number(u.searchParams.get('page'));
        return out(200, { page, totalPages: Math.ceil(all.length / size), transactions: all.slice((page - 1) * size, page * size).map((tx) => ({
          txid: tx.txid, vout: tx.vout.map((o) => ({ value: String(Math.round(o.value * 1e8)), n: o.n, hex: o.scriptPubKey.hex, addresses: [] })) })) });
      }
      if (req.method === 'POST' && p === '/api/v2/sendtx') {
        const c = []; for await (const x of req) c.push(x);
        return out(200, { result: await btc.rpc('sendrawtransaction', [Buffer.concat(c).toString(), 0]) });
      }
      out(404, { error: 'nf' });
    } catch (e) { out(400, { error: String(e.message) }); }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, log, stop: () => new Promise((r) => srv.close(r)) };
}
/** A Dogecoin server that knows no transaction, and always has one more page of an address. */
async function startEndlessBlockbook() {
  const srv = http.createServer((req, res) => {
    const isAddress = req.url.includes('/address/');
    res.writeHead(isAddress ? 200 : 404, { 'content-type': 'application/json' });
    res.end(isAddress ? '{"totalPages":1000000000,"transactions":[]}' : '{"error":"not found"}');
  });
  await new Promise((done) => srv.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${srv.address().port}`, stop: () => { srv.closeAllConnections(); srv.close(); } };
}
/**
 * Chronik, as Vase reads Bitcoin Cash and eCash, in front of a regtest node. Its transaction has no raw bytes in it:
 * those are at /raw-tx/<txid>. `tokens` are the coins `txid:vout` that hold a token. Chronik sends no transaction that
 * burns one, unless `skipTokenChecks` is set (chronik-indexer/src/query/broadcast.rs of Bitcoin ABC).
 */
async function startChronik({ rpc }) {
  const tokens = new Set();
  const mined = new Map();
  let next = 1;
  const readChain = async () => {
    for (const tip = await rpc('getblockcount'); next <= tip; next += 1) {
      const { tx: txs, height, hash } = await rpc('getblock', [await rpc('getblockhash', [next]), 2]);
      for (const tx of txs) mined.set(tx.txid, { ...tx, block: { height, hash } });
    }
    const all = new Map(mined);
    for (const id of await rpc('getrawmempool')) all.set(id, await rpc('getrawtransaction', [id, true]));
    const spends = new Map([...all.values()].flatMap((tx) => tx.vin.map((i) => [`${i.txid}:${i.vout}`, tx.txid])));
    return { all, spends };
  };
  const outputOf = (tx, o) => ({ sats: String(Math.round(o.value * 1e8)), outputScript: o.scriptPubKey.hex, ...(tokens.has(`${tx.txid}:${o.n}`) ? { token: { tokenId: 'aa'.repeat(32), atoms: '1234' } } : {}) });
  const scripts = { p2pkh: (hash) => `76a914${hash}88ac`, p2sh: (hash) => `a914${hash}87`, p2wpkh: (hash) => `0014${hash}`, p2wsh: (hash) => `0020${hash}` };
  const answer = async (method, url, body) => {
    const { pathname, searchParams } = new URL(url, 'http://x');
    const [, kind, id, hash, list] = pathname.split('/');
    if (kind === 'blockchain-info') return { tipHeight: await rpc('getblockcount') };
    if (kind === 'block') {
      const { height, time, mediantime } = await rpc('getblockheader', [await rpc('getblockhash', [Number(id)])]);
      return { blockInfo: { height, timestamp: time, medianTime: mediantime } };
    }
    if (kind === 'broadcast-tx' && method === 'POST') {
      const { rawTx, skipTokenChecks } = JSON.parse(body);
      const tx = await rpc('decoderawtransaction', [rawTx]);
      if (!skipTokenChecks && tx.vin.some((i) => tokens.has(`${i.txid}:${i.vout}`))) throw new Error(`Tx ${tx.txid} failed token checks: Unexpected burn: Burns 1234 atoms.`);
      return { txid: await rpc('sendrawtransaction', [rawTx]) };
    }
    const { all, spends } = await readChain();
    const view = (tx) => ({
      txid: tx.txid,
      inputs: tx.vin.filter((i) => i.txid).map((i) => ({ prevOut: { txid: i.txid, outIdx: i.vout } })),
      outputs: tx.vout.map((o) => ({ ...outputOf(tx, o), ...(spends.has(`${tx.txid}:${o.n}`) ? { spentBy: { txid: spends.get(`${tx.txid}:${o.n}`), outIdx: 0 } } : {}) })),
      ...(tx.block ? { block: tx.block } : {}),
    });
    if (kind === 'tx' && all.has(id)) return view(all.get(id));
    if (kind === 'raw-tx' && all.has(id)) return { rawTx: await rpc('getrawtransaction', [id]) };
    if (kind !== 'script') return null;
    const script = scripts[id](hash);
    const txs = [...all.values()].filter((tx) => tx.vout.some((o) => o.scriptPubKey.hex === script)
      || tx.vin.some((i) => all.get(i.txid)?.vout[i.vout].scriptPubKey.hex === script));
    if (list === 'history') {
      const [page, size] = [searchParams.get('page'), searchParams.get('page_size')].map(Number);
      return { txs: txs.slice(page * size, (page + 1) * size).map(view), numPages: Math.ceil(txs.length / size) };
    }
    return { utxos: txs.flatMap((tx) => tx.vout.filter((o) => o.scriptPubKey.hex === script && !spends.has(`${tx.txid}:${o.n}`))
      .map((o) => ({ ...outputOf(tx, o), outpoint: { txid: tx.txid, outIdx: o.n }, blockHeight: tx.block?.height ?? -1 }))) };
  };
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let status = 200;
    const value = await answer(req.method, req.url, Buffer.concat(chunks).toString()).catch((err) => { status = 400; return { msg: `400: ${err.message}` }; });
    if (value === null) status = 404;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value ?? { msg: `404: ${req.url} not found` }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}`, tokens, stop: () => { srv.closeAllConnections(); srv.close(); } };
}
const DAY = 86_400;

test(
  'A3a: hidden HTLC locks and spends behind 60+ dust outputs are found on Lotus and Bitcoin',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { lotus, btc, A, V, U, EP, mineL, lUnspent, lMined, bMined, bUnspent, now, warp, secretOf, rawLotusSpend, dustLotus, ensureLotusHiddenOffFirstPage, prep, lockT, cp } = env;

      // -----------------------------------------------------------------
      // 1. predust: 105 small outputs mined BEFORE initiator's Lotus lock
      //    -> automatic refund MUST find the lock and refund it cleanly.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(V, 'lotus');
        const root = U.compileLotusHtlcContract({
          recipientPubkeyHex: A.xpi,
          senderPubkeyHex: V.xpi,
          hashLockHex: s.hashLockHex,
          refundTimeUnix: TA,
        }).root;

        // Pre-dust with 105 small outputs whose txid sorts low, BEFORE the victim locks.
        await dustLotus(A, root, 105);
        await V.wallet.sync();
        const lock = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', s.hashLockHex, 1_000_000, TA, A.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(lock.result, `victim Lotus lock created: ${errOf(lock)}`);
        assert.equal(await lMined(lock.result.txid), true, 'victim Lotus lock mined');

        // Confirm the lock is genuinely pushed off BOTH 50-item and 100-item first pages!
        await ensureLotusHiddenOffFirstPage(root, lock.result.txid);

        // Also verify pagination without txid hint finds the lock across pages.
        const noHint = await U.inspectLotusHtlcLock({
          chronik: lotus.chronik,
          root,
          expectedAmountAtoms: 1_000_000n,
        });
        assert.equal(
          noHint.found,
          true,
          `A3a predust pagination: expected inspectLotusHtlcLock without txid hint to find lock past 60 dust outputs, got found=${noHint.found}`,
        );
        assert.equal(noHint.utxo.txid, lock.result.txid);

        // Warp to T_A and verify automatic refund succeeds.
        await warp(TA);
        await V.wallet.sync();
        const balBefore = (await V.wallet.balance()).spendable;
        const auto = await V.auto();
        const refunded = auto.refunded.find((r) => r.swapId === s.swapId);
        assert.ok(
          refunded,
          `A3a predust: expected automatic refund past 60 dust outputs, got refunded=${auto.refunded.length} errors=${J(auto.errors)}`,
        );
        assert.equal(await lMined(refunded.txid), true, 'auto-refund tx mined');
        assert.equal(await lUnspent(lock.result.txid), false, 'Lotus lock output spent by refund');
        await V.wallet.sync();
        const balAfter = (await V.wallet.balance()).spendable;
        assert.ok(balAfter > balBefore, `victim XPI balance increased after refund (${balAfter - balBefore})`);
      }

      // -----------------------------------------------------------------
      // 2. predusttheft: attacker pre-fills 60 dust outputs BEFORE responder
      //    locks XPI, then claims XPI revealing the secret.
      //    Victim's lotus_htlcGetStatus AND watchLotusHtlcSpend MUST find the
      //    spend past all 60 dust outputs and extract the revealed preimage!
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'bitcoin');
        const H = s.hashLockHex;
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await bMined(la.result.txid), true);
        await btc.mine(6);
        const cpA = cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId);
        const vTerms = cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi);
        const root = U.compileLotusHtlcContract({
          recipientPubkeyHex: A.xpi,
          senderPubkeyHex: V.xpi,
          hashLockHex: H,
          refundTimeUnix: TB,
        }).root;

        // Pre-dust with 120 small outputs (2x60) so the lock sits past BOTH a 50-item page AND a 100-item page!
        await dustLotus(A, root, 60);
        await dustLotus(A, root, 105);
        await V.wallet.sync();
        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await lMined(lb.result.txid), true);
        await ensureLotusHiddenOffFirstPage(root, lb.result.txid);

        const claimTxid = await rawLotusSpend(
          A,
          vTerms,
          lb.result.txid,
          1_000_000,
          'claim',
          secretOf(A, s.swapId).preimageHex,
        );
        assert.equal(await lMined(claimTxid), true, 'attacker Lotus claim mined');

        const status = await V.call('lotus_htlcGetStatus', { swapId: s.swapId, chain: 'lotus' });
        assert.equal(
          status.result?.state,
          'claimed',
          `A3a predusttheft: expected status state="claimed" past 60 dust outputs, got state="${status.result?.state}" preimage=${status.result?.revealedPreimageHex ?? null}`,
        );
        assert.equal(
          status.result?.revealedPreimageHex,
          secretOf(A, s.swapId).preimageHex,
          `A3a predusttheft: expected revealedPreimageHex to match secret, got ${status.result?.revealedPreimageHex ?? null}`,
        );

        // Also verify watchLotusHtlcSpend WITHOUT txid hint paginates all pages to find the preimage.
        const scannedSpend = await U.watchLotusHtlcSpend({
          chronik: lotus.chronik,
          root,
          expectedHashLockHex: H,
        });
        assert.equal(scannedSpend.spent, true, 'watchLotusHtlcSpend without txid found spend');
        assert.equal(
          scannedSpend.preimageHex,
          secretOf(A, s.swapId).preimageHex,
          'watchLotusHtlcSpend without txid extracted preimage across pages',
        );

        // Victim claims Attacker's BTC lock with the revealed preimage -> BTC lock spent!
        const claimBtc = await V.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          preimageHex: status.result.revealedPreimageHex,
          counterparty: cpA,
        });
        assert.ok(claimBtc.result, `victim BTC claim succeeded: ${errOf(claimBtc)}`);
        assert.equal(await bMined(claimBtc.result.txid), true, 'victim BTC claim mined');
        assert.equal(await bUnspent(la.result.txid), false, 'attacker BTC lock spent by victim');
      }

      // -----------------------------------------------------------------
      // 2b. dusttheft (pre-dusted initiator Lotus lock): attacker pre-fills
      //     his own Lotus lock root with 120 dust outputs BEFORE locking XPI;
      //     responder MUST verify the dusted lock and claim XPI after secret reveals.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'lotus');
        const H = s.hashLockHex;
        const root = U.compileLotusHtlcContract({
          recipientPubkeyHex: V.xpi,
          senderPubkeyHex: A.xpi,
          hashLockHex: H,
          refundTimeUnix: TA,
        }).root;

        await dustLotus(A, root, 105);
        await A.wallet.sync();
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await ensureLotusHiddenOffFirstPage(root, la.result.txid);
        await mineL(8);
        const cpA = cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId);

        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, A.btc),
          counterparty: cpA,
        });
        assert.ok(lb.result, `responder verified pre-dusted initiator Lotus lock: ${errOf(lb)}`);
        assert.equal(await bMined(lb.result.txid), true);
        await btc.mine(6);

        const ca = await A.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          counterparty: cp('bitcoin', H, 100_000, TB, V.btc, A.btc, lb.result.lockId),
        });
        assert.ok(ca.result, errOf(ca));
        assert.equal(await bMined(ca.result.txid), true);

        const st = await V.call('lotus_htlcGetStatus', { swapId: s.swapId, chain: 'bitcoin' });
        assert.equal(st.result?.revealedPreimageHex, secretOf(A, s.swapId).preimageHex);
        const cv = await V.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'lotus',
          hashLockHex: H,
          preimageHex: st.result.revealedPreimageHex,
          counterparty: cpA,
        });
        assert.ok(cv.result, `responder claimed pre-dusted initiator Lotus lock: ${errOf(cv)}`);
        assert.equal(await lMined(cv.result.txid), true);
        assert.equal(await lUnspent(la.result.txid), false);
      }

      // -----------------------------------------------------------------
      // 3. Bitcoin side: 60 small outputs mined to BTC HTLC address BEFORE
      //    the lock, PLUS a 50-item cap on /address/:addr/utxo -> direct
      //    txid:vout lookup finds the BTC lock for verification and refund,
      //    and rejects a spoofed txid:vout from another address.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(V, 'bitcoin');
        const htlc = U.deriveHtlcContract({
          chain: 'bitcoin',
          network: 'regtest',
          hashLockHex: s.hashLockHex,
          recipientPubkeyHex: A.btc,
          senderPubkeyHex: V.btc,
          refundTimeUnix: TA,
        });

        // Pre-dust the Bitcoin HTLC P2WSH address with 60 outputs of 1,000 sats BEFORE the lock.
        const dustOut = await btc.dustAddress(htlc.address, 60, 0.00001);
        const lock = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', s.hashLockHex, 100_000, TA, A.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(lock.result, `victim BTC lock created: ${errOf(lock)}`);
        assert.equal(await bMined(lock.result.txid), true);
        await btc.mine(6);

        // Uncapped /address/:addr/utxo without txid hint finds the 100,000-sat lock among 61 UTXOs.
        const btcClient = U.createForeignChainClient({
          chain: 'bitcoin',
          network: 'regtest',
          endpoint: EP.bitcoin.regtest,
        });
        const uncapped = await btcClient.watchHtlcLock({
          address: htlc.address,
          expectedAmountSats: 100_000n,
        });
        assert.equal(uncapped.funded, true, 'BTC watchHtlcLock found lock among 61 UTXOs');
        assert.equal(uncapped.utxo.txid, lock.result.txid);

        // Now cap /address/:addr/utxo at 50 items so the 61st output (the real lock) is NOT in /utxo!
        btc.state.maxAddressUtxos = 50;
        try {
          const cappedPage = await btcClient.getUtxos(htlc.address);
          assert.equal(cappedPage.length, 50, 'precondition: /address/:addr/utxo capped at 50 items');
          assert.equal(
            cappedPage.some((u) => u.txid === lock.result.txid),
            false,
            'precondition: real BTC lock is hidden past the 50-item /utxo cap',
          );

          // Direct txid:vout lookup MUST still find the real BTC lock!
          const direct = await btcClient.watchHtlcLock({
            address: htlc.address,
            expectedAmountSats: 100_000n,
            txid: lock.result.txid,
            vout: 0,
          });
          assert.equal(
            direct.funded,
            true,
            `A3a bitcoin-predust: expected direct txid:vout lookup to find BTC lock behind 60 dust outputs, got funded=${direct.funded}`,
          );
          assert.equal(direct.utxo.txid, lock.result.txid);
          assert.ok(direct.utxo.confirmations >= 6);

          // Security check: direct txid:vout lookup MUST refuse a txid:vout paying a DIFFERENT address!
          const otherTxid = await btc.fundAddress(A.btcAddr, 0.001); // 100,000 sats to A.btcAddr, NOT htlc.address
          const otherTx = await btc.rpc('getrawtransaction', [otherTxid, true]);
          const otherVout = otherTx.vout.find((o) => Math.round(o.value * 1e8) === 100_000).n;
          const spoofed = await btcClient.watchHtlcLock({
            address: htlc.address,
            expectedAmountSats: 100_000n,
            txid: otherTxid,
            vout: otherVout,
          });
          assert.equal(
            spoofed.funded,
            false,
            'A3a bitcoin-predust: direct txid:vout lookup MUST reject an output locked to a different script',
          );

          // Warp to T_A and verify automatic refund succeeds even with /utxo capped at 50!
          await warp(TA);
          const auto = await V.auto();
          const ref = auto.refunded.find((r) => r.swapId === s.swapId);
          assert.ok(
            ref,
            `A3a bitcoin-predust: expected BTC auto-refund past 60 dust outputs, got refunded=${auto.refunded.length} errors=${J(auto.errors)}`,
          );
          assert.equal(await bMined(ref.txid), true, 'BTC auto-refund mined');
          assert.equal(await bUnspent(lock.result.txid), false, 'BTC lock spent by refund');
          assert.equal(await bUnspent(dustOut.txid, dustOut.vout), true, 'dust outputs untouched');
        } finally {
          btc.state.maxAddressUtxos = null;
        }
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: responder wallet automatically claims counterparty lock once secret is public and holds separate state until mined',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, U, mineL, lUnspent, lMined, bMined, bUnspent, now, warp, key, secretOf, rawLotusSpend, prep, lockT, cp } = env;

      // -----------------------------------------------------------------
      // 1. silentpage (XPI -> BTC): Attacker locks XPI, Victim locks BTC,
      //    Attacker claims BTC revealing secret, page NEVER calls claim.
      //    Victim's wallet sync MUST claim XPI immediately (before T_B!),
      //    stay in `counterparty_claimed` until mined, then mark `claimed`.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'lotus');
        const H = s.hashLockHex;
        await A.wallet.sync();
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const cpA = cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId);

        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, A.btc),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await bMined(lb.result.txid), true);
        await btc.mine(6);
        const cpB = cp('bitcoin', H, 100_000, TB, V.btc, A.btc, lb.result.lockId);

        // Attacker claims Victim's BTC lock; secret is now public on Bitcoin.
        const ca = await A.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          counterparty: cpB,
        });
        assert.ok(ca.result, errOf(ca));
        assert.equal(await bMined(ca.result.txid), true, 'attacker BTC claim mined');

        // Page goes completely silent. Victim's wallet syncs RIGHT AFTER the claim (before T_B!).
        await V.wallet.sync();
        const balBefore = (await V.wallet.balance()).spendable;
        const auto1 = await V.auto();
        const recAfterBroadcast = V.rec(s.swapId);
        const autoClaims1 = Array.isArray(auto1.claimed) ? auto1.claimed : [];
        const ourClaim = autoClaims1.find((c) => c.swapId === s.swapId);
        assert.ok(
          ourClaim,
          `A3b silentpage (XPI->BTC): expected responder auto-claim before T_B, got claimed=${autoClaims1.length} state="${recAfterBroadcast?.state}" xpiLockUnspent=${await lUnspent(la.result.txid)} errors=${J(auto1.errors)}`,
        );
        assert.equal(ourClaim.chain, 'lotus');
        assert.equal(ourClaim.broadcasted, true);
        assert.notEqual(
          recAfterBroadcast.state,
          'claimed',
          `A3b silentpage: record state must NOT be "claimed" before our own claim is mined, got state="${recAfterBroadcast.state}"`,
        );
        assert.equal(recAfterBroadcast.state, 'counterparty_claimed');
        assert.equal(recAfterBroadcast.pendingClaimTxid, ourClaim.txid);

        // Syncing again while our claim is still in mempool (0 confs) must NOT mark "claimed" or double-claim.
        const autoMempool = await V.auto();
        assert.equal(V.rec(s.swapId).state, 'counterparty_claimed');
        assert.deepEqual(autoMempool.errors, []);

        // Mine our Lotus claim tx -> Attacker's XPI lock is now SPENT and Victim receives XPI!
        assert.equal(await lMined(ourClaim.txid), true, 'responder automatic Lotus claim mined');
        assert.equal(await lUnspent(la.result.txid), false, 'counterparty XPI lock spent by our auto-claim');
        await V.wallet.sync();
        const balAfter = (await V.wallet.balance()).spendable;
        assert.ok(
          balAfter - balBefore > 800_000n && balAfter - balBefore <= 1_000_000n,
          `victim received claimed XPI in balance (+${balAfter - balBefore} atoms)`,
        );

        // Next sync observes our mined claim and transitions to final `claimed` state.
        const auto2 = await V.auto();
        assert.deepEqual(auto2.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');
        assert.equal(V.rec(s.swapId).claimTxid, ourClaim.txid);

        // Reorg check: invalidate the block holding our Lotus claim -> record MUST revert
        // from `claimed` back to `counterparty_claimed`, then return to `claimed` once re-mined!
        const claimBlockHash = await env.lotus.rpc('getbestblockhash');
        await env.lotus.rpc('invalidateblock', [claimBlockHash]);
        await env.lotus.rpc('generateblock', [env.miner, []]);
        await env.lotus.rpc('syncwithvalidationinterfacequeue');
        const reorgTip = BigInt(await env.lotus.rpc('getblockcount'));
        for (let i = 0; i < 400; i += 1) {
          const st = await env.lotus.chronik.status();
          if (st.ready && st.indexedAnchor?.height === reorgTip && st.authoritativeAnchor?.height === reorgTip) break;
          await delay(25);
        }
        const autoReorg = await V.auto();
        assert.deepEqual(autoReorg.errors, []);
        assert.equal(
          V.rec(s.swapId).state,
          'counterparty_claimed',
          'reorg unconfirming responder claim MUST revert state from "claimed" to "counterparty_claimed"',
        );
        // Re-mine the claim from mempool and confirm `V.auto()` restores `claimed`.
        await mineL(1);
        const autoRemined = await V.auto();
        assert.deepEqual(autoRemined.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');

        // Even after warping to T_A, attacker CANNOT refund his XPI lock (already spent!).
        await warp(TA);
        await assert.rejects(
          rawLotusSpend(A, cpA, la.result.txid, 1_000_000, 'refund'),
          /bad-txns-inputs-missingorspent|missing|spent|rejected/i,
          'attacker cannot refund XPI lock already claimed by victim',
        );
      }

      // -----------------------------------------------------------------
      // 2. silentpage reverse (BTC -> XPI): Attacker locks BTC, Victim
      //    locks XPI, Attacker claims XPI revealing secret, page is silent.
      //    Victim's wallet sync MUST claim Attacker's BTC lock automatically!
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'bitcoin');
        const H = s.hashLockHex;
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await bMined(la.result.txid), true);
        await btc.mine(6);
        const cpA = cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId);
        const vTerms = cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi);

        await V.wallet.sync();
        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await lMined(lb.result.txid), true);

        const attackerLotusClaim = await rawLotusSpend(
          A,
          vTerms,
          lb.result.txid,
          1_000_000,
          'claim',
          secretOf(A, s.swapId).preimageHex,
        );
        assert.equal(await lMined(attackerLotusClaim), true, 'attacker XPI claim mined');

        // Victim syncs right after the claim -> MUST auto-claim Attacker's BTC lock!
        const auto1 = await V.auto();
        const ourBtcClaim = (auto1.claimed ?? []).find((c) => c.swapId === s.swapId);
        assert.ok(
          ourBtcClaim,
          `A3b silentpage (BTC->XPI): expected responder auto-claim on Bitcoin, got claimed=${(auto1.claimed ?? []).length} state="${V.rec(s.swapId)?.state}" errors=${J(auto1.errors)}`,
        );
        assert.equal(ourBtcClaim.chain, 'bitcoin');
        assert.equal(V.rec(s.swapId).state, 'counterparty_claimed');

        // Mine our BTC claim -> verify paid to Victim's own derived BTC address!
        assert.equal(await bMined(ourBtcClaim.txid), true, 'responder automatic BTC claim mined');
        assert.equal(await bUnspent(la.result.txid), false, 'counterparty BTC lock spent');
        const btcClaimTx = await btc.rpc('getrawtransaction', [ourBtcClaim.txid, true]);
        assert.equal(
          btcClaimTx.vout[0].scriptPubKey.address,
          V.btcAddr,
          'BTC auto-claim paid to victim wallet-derived address',
        );

        const auto2 = await V.auto();
        assert.deepEqual(auto2.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');
        assert.equal(V.rec(s.swapId).claimTxid, ourBtcClaim.txid);
      }

      // -----------------------------------------------------------------
      // 3. Late sync + lotus_htlcGetStatus before claim:
      //    a) Calling lotus_htlcGetStatus on the responder's spent BTC lock
      //       MUST set state="counterparty_claimed", NEVER "claimed".
      //    b) Syncing at T_A - 3600 (1h before T_A, past T_B) STILL claims!
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'lotus');
        const H = s.hashLockHex;
        await A.wallet.sync();
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const cpA = cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId);

        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, A.btc),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await bMined(lb.result.txid), true);
        await btc.mine(6);
        const cpB = cp('bitcoin', H, 100_000, TB, V.btc, A.btc, lb.result.lockId);

        const ca = await A.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          counterparty: cpB,
        });
        assert.ok(ca.result, errOf(ca));
        assert.equal(await bMined(ca.result.txid), true);

        // Page calls lotus_htlcGetStatus on responder's BTC lock, then vanishes!
        const st = await V.call('lotus_htlcGetStatus', { swapId: s.swapId, chain: 'bitcoin' });
        assert.equal(st.result?.state, 'claimed');
        assert.equal(st.result?.revealedPreimageHex, secretOf(A, s.swapId).preimageHex);
        assert.equal(
          V.rec(s.swapId).state,
          'counterparty_claimed',
          `A3b lotus_htlcGetStatus must NOT mark responder record "claimed" when only our lock was spent, got "${V.rec(s.swapId).state}"`,
        );

        // Victim stays offline until 1h before T_A, then syncs -> MUST still claim!
        await warp(TA - 3600);
        const autoLate = await V.auto();
        const lateClaim = (autoLate.claimed ?? []).find((c) => c.swapId === s.swapId);
        assert.ok(lateClaim, `expected late auto-claim at T_A - 3600, errors=${J(autoLate.errors)}`);
        assert.equal(await lMined(lateClaim.txid), true);
        assert.equal(await lUnspent(la.result.txid), false);
        const autoFinal = await V.auto();
        assert.deepEqual(autoFinal.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');
      }

      // -----------------------------------------------------------------
      // 4. Counterparty already refunded past T_A before victim synced:
      //    Wallet MUST NOT save state="claimed"; MUST emit an explicit error!
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'lotus');
        const H = s.hashLockHex;
        await A.wallet.sync();
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const cpA = cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId);

        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, A.btc),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await bMined(lb.result.txid), true);
        await btc.mine(6);
        const cpB = cp('bitcoin', H, 100_000, TB, V.btc, A.btc, lb.result.lockId);

        const ca = await A.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          counterparty: cpB,
        });
        assert.ok(ca.result, errOf(ca));
        assert.equal(await bMined(ca.result.txid), true);

        // Victim is offline until past T_A; attacker refunds XPI first!
        await warp(TA);
        const attackerRefund = await rawLotusSpend(A, cpA, la.result.txid, 1_000_000, 'refund');
        assert.equal(await lMined(attackerRefund), true);

        // Victim comes online: MUST NOT falsely save "claimed" and MUST surface an error!
        const autoMissed = await V.auto();
        assert.notEqual(
          V.rec(s.swapId).state,
          'claimed',
          'must NEVER mark swap "claimed" when counterparty refunded their lock',
        );
        assert.equal(V.rec(s.swapId).state, 'counterparty_claimed');
        assert.ok(
          autoMissed.errors.some((e) => e.swapId === s.swapId),
          `expected explicit error when counterparty refunded before auto-claim, got ${J(autoMissed)}`,
        );
      }

      // Silence unused import lint if any
      assert.equal(typeof U.deriveHtlcContract, 'function');
      assert.equal(typeof key, 'function');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3a: spoofed outpoint hints cannot falsify Lotus or Bitcoin HTLC lock spends',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { lotus, btc, A, V, U, EP, mineL, lUnspent, lMined, bMined, bUnspent, now, secretOf, rawLotusSpend, prep, lockT, cp } = env;

      // -----------------------------------------------------------------
      // 1. Lotus spoofed outpoint hint (a2):
      //    watchLotusHtlcSpend(root=real lock root, txid=unrelated spent coin)
      //    MUST return spent=false, and lotus_htlcGetStatus with that lockId
      //    MUST NOT mark the swap "refunded" while the real lock is unspent.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'bitcoin');
        const H = s.hashLockHex;
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await bMined(la.result.txid), true);
        await btc.mine(6);
        const cpA = cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId);

        await V.wallet.sync();
        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await lMined(lb.result.txid), true);

        const recBefore = V.rec(s.swapId);
        const root = recBefore.lotusHtlcRoot;
        assert.equal(recBefore.state, 'responder_locked');
        assert.equal(await lUnspent(lb.result.txid), true);

        // Find the funding coin that V spent to create lb (an unrelated spent Lotus coin at V's keyhash root).
        const nodeTxid = lotus.rpcOrder === 'native'
          ? lb.result.txid
          : lb.result.txid.match(/../g).reverse().join('');
        const lockBlockHash = await lotus.rpc('getbestblockhash');
        const lockRawTx = await lotus.rpc('getrawtransaction', [nodeTxid, true, lockBlockHash]);
        const fundingVin = lockRawTx.vin[0];
        const unrelatedSpentTxid = lotus.rpcOrder === 'native'
          ? fundingVin.txid
          : fundingVin.txid.match(/../g).reverse().join('');
        const unrelatedSpentVout = Number(fundingVin.vout);

        const spoofLotusSpend = await U.watchLotusHtlcSpend({
          chronik: lotus.chronik,
          root,
          txid: unrelatedSpentTxid,
          vout: unrelatedSpentVout,
          expectedHashLockHex: H,
          expectedAmountAtoms: 1_000_000n,
        });
        assert.equal(
          spoofLotusSpend.spent,
          false,
          `A3a spoofed hint (Lotus): expected watchLotusHtlcSpend to reject unrelated spent coin not at lock root, got spent=${spoofLotusSpend.spent} spendTxid=${spoofLotusSpend.spendTxid}`,
        );

        const spoofStatus = await V.call('lotus_htlcGetStatus', {
          swapId: s.swapId,
          chain: 'lotus',
          lockId: `${unrelatedSpentTxid}:${unrelatedSpentVout}`,
        });
        assert.ok(spoofStatus.result, errOf(spoofStatus));
        assert.notEqual(
          spoofStatus.result.state,
          'refunded',
          `A3a spoofed hint (Lotus): lotus_htlcGetStatus must not report "refunded" for unrelated spent coin, got ${J(spoofStatus.result)}`,
        );
        assert.equal(
          V.rec(s.swapId).state,
          'responder_locked',
          `A3a spoofed hint (Lotus): swap record must stay "responder_locked", got "${V.rec(s.swapId).state}"`,
        );
        assert.equal(V.rec(s.swapId).refundTxid, undefined);

        // Also verify a mempool claim of the real Lotus lock is seen immediately by lotus_htlcGetStatus
        // (not masked as "open" by confirmed-only /outputs lookup), while keeping responder record in counterparty_claimed.
        const vTerms = cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi);
        const mempoolClaimTxid = await rawLotusSpend(
          A,
          vTerms,
          lb.result.txid,
          1_000_000,
          'claim',
          secretOf(A, s.swapId).preimageHex,
        );
        const mempoolStatus = await V.call('lotus_htlcGetStatus', {
          swapId: s.swapId,
          chain: 'lotus',
          lockId: lb.result.lockId,
        });
        assert.ok(mempoolStatus.result, errOf(mempoolStatus));
        assert.equal(
          mempoolStatus.result.state,
          'claimed',
          `A3a mempool claim status: expected "claimed" while claim sits in mempool, got ${J(mempoolStatus.result)}`,
        );
        assert.equal(mempoolStatus.result.claimTxid, mempoolClaimTxid);
        assert.equal(mempoolStatus.result.revealedPreimageHex, secretOf(A, s.swapId).preimageHex);
        assert.equal(V.rec(s.swapId).state, 'counterparty_claimed');
        assert.equal(await lMined(mempoolClaimTxid), true);
      }

      // -----------------------------------------------------------------
      // 2. Bitcoin spoofed outpoint hint:
      //    watchHtlcSpend(address=real HTLC address, txid=unrelated spent BTC coin)
      //    MUST return spent=false, and lotus_htlcGetStatus with that lockId
      //    MUST NOT mark the swap "refunded" while the real BTC lock is unspent.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'lotus');
        const H = s.hashLockHex;
        await A.wallet.sync();
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const cpA = cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId);

        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, A.btc),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await bMined(lb.result.txid), true);
        await btc.mine(6);
        assert.equal(await bUnspent(lb.result.txid), true);

        const recBefore = V.rec(s.swapId);
        const btcLockTx = await btc.rpc('getrawtransaction', [lb.result.txid, true]);
        const unrelatedBtcTxid = btcLockTx.vin[0].txid;
        const unrelatedBtcVout = Number(btcLockTx.vin[0].vout);

        const btcClient = U.createForeignChainClient({
          chain: 'bitcoin',
          network: 'regtest',
          endpoint: EP.bitcoin.regtest,
        });
        const spoofBtcSpend = await btcClient.watchHtlcSpend({
          txid: unrelatedBtcTxid,
          vout: unrelatedBtcVout,
          address: recBefore.htlcAddress,
          expectedAmountSats: 100_000n,
          expectedHashLockHex: H,
        });
        assert.equal(
          spoofBtcSpend.spent,
          false,
          `A3a spoofed hint (Bitcoin): expected watchHtlcSpend to reject unrelated spent BTC coin, got ${J(spoofBtcSpend)}`,
        );

        const spoofBtcStatus = await V.call('lotus_htlcGetStatus', {
          swapId: s.swapId,
          chain: 'bitcoin',
          lockId: `${unrelatedBtcTxid}:${unrelatedBtcVout}`,
        });
        assert.ok(spoofBtcStatus.result, errOf(spoofBtcStatus));
        assert.notEqual(
          spoofBtcStatus.result.state,
          'refunded',
          `A3a spoofed hint (Bitcoin): lotus_htlcGetStatus must not report "refunded" for unrelated spent BTC coin, got ${J(spoofBtcStatus.result)}`,
        );
        assert.equal(
          V.rec(s.swapId).state,
          'responder_locked',
          `A3a spoofed hint (Bitcoin): swap record must stay "responder_locked", got "${V.rec(s.swapId).state}"`,
        );
        assert.equal(V.rec(s.swapId).refundTxid, undefined);
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: auto-claim survives hostile status probes, transient 503 server errors, and stale refunded records',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { lotus, btc, A, V, R, S, mineL, lUnspent, lMined, bMined, bUnspent, now, warp, secretOf, rawLotusSpend, prep, lockT, cp } = env;

      // -----------------------------------------------------------------
      // 1. Hostile page lotus_htlcGetStatus (BTC -> XPI, b3):
      //    Page passes victim's spent funding coin as lockId; responder
      //    record MUST NOT flip to "refunded", and auto-claim MUST claim BTC.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'bitcoin');
        const H = s.hashLockHex;
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await bMined(la.result.txid), true);
        await btc.mine(6);
        const cpA = cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId);
        const vTerms = cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi);

        await V.wallet.sync();
        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await lMined(lb.result.txid), true);

        const nodeTxid = lotus.rpcOrder === 'native'
          ? lb.result.txid
          : lb.result.txid.match(/../g).reverse().join('');
        const lockBlockHash = await lotus.rpc('getbestblockhash');
        const lockRawTx = await lotus.rpc('getrawtransaction', [nodeTxid, true, lockBlockHash]);
        const fundingVin = lockRawTx.vin[0];
        const unrelatedCoin = `${lotus.rpcOrder === 'native' ? fundingVin.txid : fundingVin.txid.match(/../g).reverse().join('')}:${fundingVin.vout}`;

        await V.call('lotus_htlcGetStatus', {
          swapId: s.swapId,
          chain: 'lotus',
          lockId: unrelatedCoin,
        });
        assert.equal(
          V.rec(s.swapId).state,
          'responder_locked',
          `A3b hostile status (Lotus, b3): hostile lotus_htlcGetStatus flipped responder record to "${V.rec(s.swapId).state}" (refundTxid=${V.rec(s.swapId).refundTxid})`,
        );

        const attackerClaim = await rawLotusSpend(
          A,
          vTerms,
          lb.result.txid,
          1_000_000,
          'claim',
          secretOf(A, s.swapId).preimageHex,
        );
        assert.equal(await lMined(attackerClaim), true);

        const auto1 = await V.auto();
        const btcClaim = (auto1.claimed ?? []).find((c) => c.swapId === s.swapId);
        assert.ok(
          btcClaim,
          `A3b hostile status (Lotus, b3): expected responder auto-claim on BTC, got ${J(auto1)} state="${V.rec(s.swapId)?.state}"`,
        );
        assert.equal(await bMined(btcClaim.txid), true);
        assert.equal(await bUnspent(la.result.txid), false);
        const auto2 = await V.auto();
        assert.deepEqual(auto2.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');
      }

      // -----------------------------------------------------------------
      // 2. Hostile page lotus_htlcGetStatus (XPI -> BTC, b4):
      //    Page passes unrelated spent BTC coin as lockId; responder
      //    record MUST NOT flip to "refunded", and auto-claim MUST claim XPI.
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'lotus');
        const H = s.hashLockHex;
        await A.wallet.sync();
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const cpA = cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId);

        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, A.btc),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await bMined(lb.result.txid), true);
        await btc.mine(6);
        const cpB = cp('bitcoin', H, 100_000, TB, V.btc, A.btc, lb.result.lockId);

        const btcLockTx = await btc.rpc('getrawtransaction', [lb.result.txid, true]);
        const unrelatedBtcCoin = `${btcLockTx.vin[0].txid}:${btcLockTx.vin[0].vout}`;

        await V.call('lotus_htlcGetStatus', {
          swapId: s.swapId,
          chain: 'bitcoin',
          lockId: unrelatedBtcCoin,
        });
        assert.equal(
          V.rec(s.swapId).state,
          'responder_locked',
          `A3b hostile status (Bitcoin, b4): hostile lotus_htlcGetStatus flipped responder record to "${V.rec(s.swapId).state}" (refundTxid=${V.rec(s.swapId).refundTxid})`,
        );

        const ca = await A.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          counterparty: cpB,
        });
        assert.ok(ca.result, errOf(ca));
        assert.equal(await bMined(ca.result.txid), true);

        const auto1 = await V.auto();
        const xpiClaim = (auto1.claimed ?? []).find((c) => c.swapId === s.swapId);
        assert.ok(
          xpiClaim,
          `A3b hostile status (Bitcoin, b4): expected responder auto-claim on XPI, got ${J(auto1)} state="${V.rec(s.swapId)?.state}"`,
        );
        assert.equal(await lMined(xpiClaim.txid), true);
        assert.equal(await lUnspent(la.result.txid), false);
        const auto2 = await V.auto();
        assert.deepEqual(auto2.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');
      }

      // -----------------------------------------------------------------
      // 3. Flaky Lotus server (b7, before T_B):
      //    One transient 503 on chronik.rawTx right after attacker's Lotus
      //    claim MUST NOT save "refunded"; next healthy sync MUST claim BTC!
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'bitcoin');
        const H = s.hashLockHex;
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await bMined(la.result.txid), true);
        await btc.mine(6);
        const cpA = cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId);
        const vTerms = cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi);

        await V.wallet.sync();
        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await lMined(lb.result.txid), true);

        const attackerClaim = await rawLotusSpend(
          A,
          vTerms,
          lb.result.txid,
          1_000_000,
          'claim',
          secretOf(A, s.swapId).preimageHex,
        );
        assert.equal(await lMined(attackerClaim), true);

        // One sync where chronik.rawTx returns HTTP 503 for every byte order.
        const flakyChronik = new Proxy(lotus.chronik, {
          get(target, prop) {
            if (prop === 'rawTx') {
              return async () => {
                const err = new Error('503 Service Unavailable');
                err.status = 503;
                throw err;
              };
            }
            const val = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
        const autoFlaky = await R.refundExpiredSwaps({
          seed: V.seed,
          ...V.common(),
          lotusChronik: flakyChronik,
        });
        assert.notEqual(
          V.rec(s.swapId).state,
          'refunded',
          `A3b flaky server (Lotus, b7): transient rawTx 503 must NOT save responder swap as "refunded" (refundTxid=${V.rec(s.swapId).refundTxid})`,
        );
        assert.equal(V.rec(s.swapId).refundTxid, undefined);
        assert.ok(
          autoFlaky.errors.some((e) => e.swapId === s.swapId && e.code === 'preimage_unavailable'),
          `A3b flaky server (Lotus, b7): expected explicit preimage_unavailable error, got ${J(autoFlaky)}`,
        );

        // Next healthy sync BEFORE T_B MUST auto-claim attacker's BTC lock!
        const autoHealthy = await V.auto();
        const btcClaim = (autoHealthy.claimed ?? []).find((c) => c.swapId === s.swapId);
        assert.ok(
          btcClaim,
          `A3b flaky server (Lotus, b7): healthy sync after 503 must auto-claim BTC, got ${J(autoHealthy)} state="${V.rec(s.swapId)?.state}"`,
        );
        assert.equal(await bMined(btcClaim.txid), true);
        assert.equal(await bUnspent(la.result.txid), false);
        const autoFinal = await V.auto();
        assert.deepEqual(autoFinal.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');
      }

      // -----------------------------------------------------------------
      // 4. Flaky Bitcoin server (Esplora /tx/:id/hex 503 before T_B):
      //    MUST NOT save "refunded"; next healthy sync MUST claim XPI!
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;
        const s = await prep(A, 'lotus');
        const H = s.hashLockHex;
        await A.wallet.sync();
        const la = await A.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
          responderRefundTimeUnix: TB,
          responderChain: 'bitcoin',
        });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const cpA = cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId);

        const lb = await V.call('lotus_htlcCreateLock', {
          ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, A.btc),
          counterparty: cpA,
        });
        assert.ok(lb.result, errOf(lb));
        assert.equal(await bMined(lb.result.txid), true);
        await btc.mine(6);
        const cpB = cp('bitcoin', H, 100_000, TB, V.btc, A.btc, lb.result.lockId);

        const ca = await A.call('lotus_htlcClaim', {
          swapId: s.swapId,
          chain: 'bitcoin',
          hashLockHex: H,
          counterparty: cpB,
        });
        assert.ok(ca.result, errOf(ca));
        assert.equal(await bMined(ca.result.txid), true);

        btc.state.failTxHexForTxid = ca.result.txid.toLowerCase();
        const autoFlakyBtc = await V.auto();
        assert.notEqual(
          V.rec(s.swapId).state,
          'refunded',
          `A3b flaky server (Bitcoin): transient /tx/:id/hex 503 must NOT save responder swap as "refunded"`,
        );
        assert.ok(
          autoFlakyBtc.errors.some((e) => e.swapId === s.swapId && e.code === 'preimage_unavailable'),
          `A3b flaky server (Bitcoin): expected explicit preimage_unavailable error, got ${J(autoFlakyBtc)}`,
        );

        const autoHealthyBtc = await V.auto();
        const xpiClaim = (autoHealthyBtc.claimed ?? []).find((c) => c.swapId === s.swapId);
        assert.ok(xpiClaim, `A3b flaky server (Bitcoin): healthy sync must auto-claim XPI, got ${J(autoHealthyBtc)}`);
        assert.equal(await lMined(xpiClaim.txid), true);
        assert.equal(await lUnspent(la.result.txid), false);
        const autoFinalBtc = await V.auto();
        assert.deepEqual(autoFinalBtc.errors, []);
        assert.equal(V.rec(s.swapId).state, 'claimed');
      }

      // -----------------------------------------------------------------
      // 5. Flaky Lotus server AFTER T_B + recovery from stale "refunded":
      //    a) Even when MTP >= T_B, a 503 on rawTx MUST NOT save "refunded";
      //       the next healthy sync MUST still auto-claim BTC before T_A.
      //    b) If a responder record in storage is in state "refunded" while
      //       on chain our lock was actually spent by a claim revealing the
      //       secret, V.auto() MUST still recover and auto-claim BTC!
      // -----------------------------------------------------------------
      {
        const t = await now();
        const TA = t + 6 * DAY;
        const TB = t + 3 * DAY;

        // Swap 5a: 503 on rawTx AFTER T_B
        const sA = await prep(A, 'bitcoin');
        const HA = sA.hashLockHex;
        const laA = await A.call('lotus_htlcCreateLock', {
          ...lockT(sA.swapId, 'bitcoin', HA, 100_000, TA, V.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(laA.result, errOf(laA));
        assert.equal(await bMined(laA.result.txid), true);
        await btc.mine(6);
        const cpAA = cp('bitcoin', HA, 100_000, TA, A.btc, V.btc, laA.result.lockId);
        const vTermsA = cp('lotus', HA, 1_000_000, TB, V.xpi, A.xpi);

        await V.wallet.sync();
        const lbA = await V.call('lotus_htlcCreateLock', {
          ...lockT(sA.swapId, 'lotus', HA, 1_000_000, TB, A.xpi),
          counterparty: cpAA,
        });
        assert.ok(lbA.result, errOf(lbA));
        assert.equal(await lMined(lbA.result.txid), true);

        // Swap 5b: stale "refunded" responder record while attacker claimed our XPI
        const sB = await prep(A, 'bitcoin');
        const HB = sB.hashLockHex;
        const laB = await A.call('lotus_htlcCreateLock', {
          ...lockT(sB.swapId, 'bitcoin', HB, 100_000, TA, V.btc),
          responderRefundTimeUnix: TB,
          responderChain: 'lotus',
        });
        assert.ok(laB.result, errOf(laB));
        assert.equal(await bMined(laB.result.txid), true);
        await btc.mine(6);
        const cpAB = cp('bitcoin', HB, 100_000, TA, A.btc, V.btc, laB.result.lockId);
        const vTermsB = cp('lotus', HB, 1_000_000, TB, V.xpi, A.xpi);

        await V.wallet.sync();
        const lbB = await V.call('lotus_htlcCreateLock', {
          ...lockT(sB.swapId, 'lotus', HB, 1_000_000, TB, A.xpi),
          counterparty: cpAB,
        });
        assert.ok(lbB.result, errOf(lbB));
        assert.equal(await lMined(lbB.result.txid), true);

        // Warp PAST T_B (well before T_A) and have attacker claim both XPI locks!
        await warp(TB + 60);
        const claimA = await rawLotusSpend(A, vTermsA, lbA.result.txid, 1_000_000, 'claim', secretOf(A, sA.swapId).preimageHex);
        assert.equal(await lMined(claimA), true);
        const claimB = await rawLotusSpend(A, vTermsB, lbB.result.txid, 1_000_000, 'claim', secretOf(A, sB.swapId).preimageHex);
        assert.equal(await lMined(claimB), true);

        // Corrupt sB into "refunded" (as if from a stale backup or reorg replacing a refund with a claim).
        S.updateSwapState(sB.swapId, 'refunded', { refundTxid: claimB }, { storage: V.storage });
        assert.equal(V.rec(sB.swapId).state, 'refunded');

        // 503 sync after T_B must NOT mark sA as "refunded".
        const flakyChronik = new Proxy(lotus.chronik, {
          get(target, prop) {
            if (prop === 'rawTx') {
              return async () => {
                const err = new Error('503 Service Unavailable');
                err.status = 503;
                throw err;
              };
            }
            const val = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
        await R.refundExpiredSwaps({ seed: V.seed, ...V.common(), lotusChronik: flakyChronik });
        assert.notEqual(
          V.rec(sA.swapId).state,
          'refunded',
          'A3b flaky server after T_B: 503 on rawTx must NOT mark responder swap "refunded"',
        );

        // Healthy sync MUST auto-claim BOTH sA AND sB (even though sB was marked "refunded")!
        const autoBoth = await V.auto();
        const btcClaimA = (autoBoth.claimed ?? []).find((c) => c.swapId === sA.swapId);
        const btcClaimB = (autoBoth.claimed ?? []).find((c) => c.swapId === sB.swapId);
        assert.ok(btcClaimA, `A3b after-T_B 503 recovery: expected BTC auto-claim for sA, got ${J(autoBoth)}`);
        assert.ok(btcClaimB, `A3b stale-refunded recovery: expected BTC auto-claim for sB, got ${J(autoBoth)}`);
        const [claimBlk] = await btc.mine(1);
        const claimBlkTxs = (await btc.rpc('getblock', [claimBlk, 1])).tx;
        assert.ok(claimBlkTxs.includes(btcClaimA.txid), 'btcClaimA mined');
        assert.ok(claimBlkTxs.includes(btcClaimB.txid), 'btcClaimB mined');
        assert.equal(await bUnspent(laA.result.txid), false);
        assert.equal(await bUnspent(laB.result.txid), false);

        // Warp to T_A -> Attacker CANNOT refund either BTC lock!
        await warp(TA);
        const attackerAuto = await A.auto();
        assert.equal(
          attackerAuto.refunded.some((r) => r.swapId === sA.swapId || r.swapId === sB.swapId),
          false,
          'attacker must NOT be able to refund either claimed BTC lock at T_A',
        );
        const autoDone = await V.auto();
        assert.deepEqual(autoDone.errors, []);
        assert.equal(V.rec(sA.swapId).state, 'claimed');
        assert.equal(V.rec(sB.swapId).state, 'claimed');
      }
    } finally {
      await env.stopAll();
    }
  },
);

/** The thief locks 1 XPI, the victim answers on `chain`; the page is silent after that. */
async function lockBothSides(env, { chain, amount, thiefKey, victimKey, depth, relock = async (txid) => txid, ourDays = 3, theirDays = 6 }) {
  const { btc, A, V, mineL, lMined, now, prep, lockT, cp } = env;
  const t = await now();
  const TA = t + theirDays * DAY;
  const TB = t + ourDays * DAY;
  const s = await prep(A, 'lotus');
  const H = s.hashLockHex;
  await A.wallet.sync();
  const la = await A.call('lotus_htlcCreateLock', {
    ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, V.xpi),
    responderRefundTimeUnix: TB,
    responderChain: chain,
  });
  assert.ok(la.result, errOf(la));
  assert.equal(await lMined(la.result.txid), true);
  await mineL(8);
  const lb = await V.call('lotus_htlcCreateLock', {
    ...lockT(s.swapId, chain, H, amount, TB, thiefKey),
    counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, la.result.lockId),
  });
  assert.ok(lb.result, errOf(lb));
  const [sent] = await btc.rpc('getrawmempool');
  const lockTxid = await relock(sent);
  await btc.mine(depth);
  const lockId = `${lockTxid}:0`;
  const claimed = await A.call('lotus_htlcClaim', {
    swapId: s.swapId,
    chain,
    hashLockHex: H,
    counterparty: cp(chain, H, amount, TB, victimKey, thiefKey, lockId),
    broadcast: false,
  });
  assert.ok(claimed.result, errOf(claimed));
  return { swapId: s.swapId, H, TB, xpiLock: la.result.txid, TA, lock: { ...lb.result, txid: lockTxid, lockId }, terms: cp(chain, H, amount, TB, victimKey, thiefKey, lockId) };
}

async function assertVictimPaid(env, x, label) {
  const { V, lUnspent, lMined } = env;
  const auto = await V.auto();
  const ours = auto.claimed.find((c) => c.swapId === x.swapId);
  assert.ok(ours, `${label}: expected our XPI claim, got claimed=0 state="${V.rec(x.swapId).state}" errors=${J(auto.errors)}`);
  assert.equal(await lMined(ours.txid), true);
  assert.equal(await lUnspent(x.xpiLock), false, `${label}: the thief can no longer take the XPI back`);
}

test(
  'A3b: a Dogecoin server that does not name the spender, or an odd push of the secret, never stops the claim',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    let doge;
    try {
      const { btc, A, V, S, U, EP, key, prep, now, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
      const account = async (p) =>
        (await p.call('lotus_getMultiChainAccounts', { chains: ['dogecoin'] })).result.accounts[0];
      const asBtc = (address) => {
        const decoded = decodeAddress(address, DOGE_TESTNET);
        return encodeAddress(decoded.value.destination, BTC_REGTEST, 'base58check').value;
      };
      doge = await startBlockbook(btc);
      EP.dogecoin = { regtest: doge.url };
      const dA = await account(A);
      const dV = await account(V);
      for (let i = 0; i < 4; i += 1) await btc.fundAddress(asBtc(dV.address), 5);
      const swap = { chain: 'dogecoin', amount: 300_000_000, thiefKey: dA.publicKeyHex, victimKey: dV.publicKeyHex, depth: 45 };

      // 1. The server says only "spent".
      const x = await lockBothSides(env, swap);
      const claim = await A.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'dogecoin', hashLockHex: x.H, counterparty: x.terms });
      assert.ok(claim.result, errOf(claim));
      await btc.mine(1);
      await assertVictimPaid(env, x, 'A3b Dogecoin spender not named');

      // 2. A miner puts in a claim that pushes the secret with OP_PUSHDATA4.
      const y = await lockBothSides(env, swap);
      const secret = S.deriveSwapSecret(A.seed, y.swapId).preimageHex;
      const htlc = U.deriveHtlcContract({ chain: 'dogecoin', network: 'regtest', hashLockHex: y.H, recipientPubkeyHex: dA.publicKeyHex, senderPubkeyHex: dV.publicKeyHex, refundTimeUnix: y.TB });
      const raw = U.buildAndSignHtlcClaimTx({ chain: 'dogecoin', network: 'regtest', utxo: { txid: y.lock.txid, vout: 0, valueSats: '300000000' }, htlcScript: htlc.redeemScript, preimageHex: secret, recipientSecretKey: key(A, 'dogecoin').secretKey, destinationAddress: dA.address }).rawTxHex;
      const lengthAt = 2 * (4 + 1 + 36); // version, input count, outpoint
      const length = parseInt(raw.slice(lengthAt, lengthAt + 2), 16);
      assert.ok(length < 249 && raw.includes(`20${secret}`), 'a script with a one-byte length and a plain push');
      const odd = raw.slice(0, lengthAt) + (length + 4).toString(16) + raw.slice(lengthAt + 2).replace(`20${secret}`, `4e20000000${secret}`);
      await btc.mineOnly([odd]);
      await assertVictimPaid(env, y, 'A3b secret pushed with OP_PUSHDATA4');

      // 3. The user bought DOGE: their mined claim ends as "claimed", with no error left on the screen.
      const t = await now();
      const s = await prep(A, 'dogecoin');
      const H = s.hashLockHex;
      const TA = t + 6 * DAY;
      const TB = t + 3 * DAY;
      const lockAddress = U.deriveHtlcContract({ chain: 'dogecoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: dV.publicKeyHex, senderPubkeyHex: dA.publicKeyHex, refundTimeUnix: TA }).address;
      await btc.dustAddress(asBtc(lockAddress), 60);
      await btc.fundAddress(asBtc(lockAddress), 3);
      await btc.mine(45);
      await V.wallet.sync();
      const lb = await V.call('lotus_htlcCreateLock', {
        ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi),
        counterparty: cp('dogecoin', H, 300_000_000, TA, dA.publicKeyHex, dV.publicKeyHex),
      });
      assert.ok(lb.result, errOf(lb));
      assert.equal(await lMined(lb.result.txid), true);
      await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), lb.result.txid, 1_000_000, 'claim', secretOf(A, s.swapId).preimageHex);
      await mineL(1);
      const bought = await V.auto();
      assert.equal(bought.claimed.length, 1, J(bought));
      await btc.mine(1);
      const after = await V.auto();
      assert.equal(V.rec(s.swapId).state, 'claimed', `A3b bought DOGE: state="${V.rec(s.swapId).state}" errors=${J(after.errors)}`);
      assert.deepEqual(after.errors, []);
    } finally {
      await doge?.stop();
      await env.stopAll();
    }
  },
);

test(
  'A3b: full browser storage or the stalled server of another swap never stops the claim',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    const sockets = new Set();
    const stalled = createNetServer((c) => { sockets.add(c); c.on('error', () => {}); });
    try {
      const { btc, A, V, R, S, U, EP, lUnspent, lMined } = env;
      const swap = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };
      const steal = async (x) => {
        const claim = await A.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'bitcoin', hashLockHex: x.H, counterparty: x.terms });
        assert.ok(claim.result, errOf(claim));
        await btc.mine(1);
      };

      // 1. Every save fails from the moment the secret is public.
      const x = await lockBothSides(env, swap);
      await steal(x);
      const { setItem } = V.storage;
      V.storage.setItem = () => { throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); };
      try {
        const auto = await V.auto();
        assert.equal(auto.claimed.length, 1, `A3b full storage: expected our XPI claim, got claimed=${auto.claimed.length} errors=${J(auto.errors)}`);
        assert.ok(auto.errors.some((e) => e.action === 'save'), 'the user is told that nothing could be saved');
        assert.equal(await lMined(auto.claimed[0].txid), true);
      } finally {
        V.storage.setItem = setItem;
      }
      assert.equal(await lUnspent(x.xpiLock), false);
      assert.deepEqual((await V.auto()).errors, []);
      assert.equal(V.rec(x.swapId).state, 'claimed');

      // 2. An older swap on another chain, whose server takes the connection and never answers.
      const y = await lockBothSides(env, swap);
      await steal(y);
      await new Promise((r) => stalled.listen(0, '127.0.0.1', r));
      EP.ecash = { regtest: `http://127.0.0.1:${stalled.address().port}` };
      const { address } = U.deriveHtlcContract({ chain: 'ecash', network: 'regtest', hashLockHex: y.H, recipientPubkeyHex: A.btc, senderPubkeyHex: V.btc, refundTimeUnix: y.TB });
      S.mergeSwapRecords([{ ...V.rec(y.swapId), swapId: 'older_swap', foreignChain: 'ecash', lockChain: 'ecash', responderChain: 'ecash', htlcAddress: address, lockTxid: 'ab'.repeat(32), lockId: `${'ab'.repeat(32)}:0`, createdAtMs: 1 }], { storage: V.storage });
      const sync = R.refundExpiredSwaps({ seed: V.seed, ...V.common(), requestTimeoutMs: 3_000 });
      const auto = await Promise.race([sync, delay(45_000, null, { ref: false })]);
      assert.ok(auto, `A3b stalled server: the sync never ended, state="${V.rec(y.swapId).state}"`);
      assert.ok(auto.claimed.some((c) => c.swapId === y.swapId), J(auto));
      assert.ok(auto.errors.some((e) => e.swapId === 'older_swap'), 'the stalled swap is reported');
      assert.equal(await lMined(auto.claimed[0].txid), true);
      assert.equal(await lUnspent(y.xpiLock), false);
    } finally {
      for (const c of sockets) c.destroy();
      stalled.close();
      await env.stopAll();
    }
  },
);

/** The same signed one-input transaction with the other valid S in its signature, so with another txid. */
function withOtherTxid(rawHex) {
  const raw = Buffer.from(rawHex, 'hex');
  const at = 4 + 1 + 36; // version, input count, outpoint
  const script = raw.subarray(at + 1, at + 1 + raw[at]);
  const sig = script.subarray(1, 1 + script[0]);
  const r = sig.subarray(4, 4 + sig[3]);
  const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const s = order - BigInt(`0x${sig.subarray(6 + r.length, -1).toString('hex')}`);
  const highS = Buffer.from(`00${s.toString(16).padStart(64, '0')}`, 'hex');
  const body = Buffer.concat([Buffer.from([0x02, r.length]), r, Buffer.from([0x02, highS.length]), highS]);
  const der = Buffer.concat([Buffer.from([0x30, body.length]), body, sig.subarray(-1)]);
  const newScript = Buffer.concat([Buffer.from([der.length]), der, script.subarray(1 + script[0])]);
  return Buffer.concat([raw.subarray(0, at), Buffer.from([newScript.length]), newScript, raw.subarray(at + 1 + raw[at])]).toString('hex');
}

/** A miner puts the lock `txid` in a block under another txid. Returns that txid. */
async function mineUnderOtherTxid({ btc }, txid) {
  const other = withOtherTxid(await btc.rpc('getrawtransaction', [txid]));
  const { txid: otherTxid } = await btc.rpc('decoderawtransaction', [other]);
  assert.notEqual(otherTxid, txid);
  await btc.mineOnly([other]);
  return otherTxid;
}

const thiefClaims = async ({ A, btc }, x) => {
  const claim = await A.call('lotus_htlcClaim', { swapId: x.swapId, chain: x.terms.chain, hashLockHex: x.H, counterparty: x.terms });
  assert.ok(claim.result, errOf(claim));
  await btc.mine(1);
};

test(
  'A3a: a lock that is on the chain under another txid than the saved one is still found',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, bMined, bUnspent, now, warp, prep, lockT, cp, lMined, rawLotusSpend, secretOf } = env;
      const swap = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };

      // 1. The other side's lock is mined again under another txid after a reorg.
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const s = await prep(A, 'bitcoin');
      const H = s.hashLockHex;
      const la = await A.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' });
      assert.ok(la.result, errOf(la));
      const raw = await btc.rpc('getrawtransaction', [la.result.txid]);
      const [block] = await btc.mine(6);
      await V.wallet.sync();
      const lb = await V.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId) });
      assert.ok(lb.result, errOf(lb));
      assert.equal(await lMined(lb.result.txid), true);
      await btc.rpc('invalidateblock', [block]);
      const other = withOtherTxid(raw);
      const { txid: theirs } = await btc.rpc('decoderawtransaction', [other]);
      await btc.mineOnly([other]);
      await btc.mine(7);
      await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), lb.result.txid, 1_000_000, 'claim', secretOf(A, s.swapId).preimageHex);
      await env.mineL(1);
      const bought = await V.auto();
      assert.equal(bought.claimed.length, 1, `A3a other txid after a reorg: expected our BTC claim, got claimed=${bought.claimed.length} errors=${J(bought.errors)}`);
      assert.equal(await bMined(bought.claimed[0].txid), true);
      assert.equal(await bUnspent(theirs), false);

      // 2. Our own lock: mined under another txid, or named wrongly by the server. Nobody claims it.
      const mined = await lockBothSides(env, { ...swap, relock: (txid) => mineUnderOtherTxid(env, txid) });
      btc.state.answerTxid = 'ee'.repeat(32);
      const misnamed = await lockBothSides(env, swap);
      await warp(Math.max(mined.TB, misnamed.TB) + 60);
      const auto = await V.auto();
      await btc.mine(1);
      for (const [label, x] of [['other txid', mined], ['wrong txid from the server', misnamed]]) {
        assert.equal(await bUnspent(x.lock.txid), false, `A3a ${label}: expected our BTC back after the refund time, errors=${J(auto.errors)}`);
      }
      await V.auto();
      assert.equal(V.rec(mined.swapId).state, 'refunded');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: a lock that is on the chain under another txid than the saved one never stops the claim',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    let doge;
    try {
      const { btc, A, V, U, EP } = env;
      const swap = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };
      const relock = (txid) => mineUnderOtherTxid(env, txid);

      const x = await lockBothSides(env, { ...swap, relock });
      // The thief also leaves a coin of the same amount at the lock address.
      const { address } = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: x.H, recipientPubkeyHex: A.btc, senderPubkeyHex: V.btc, refundTimeUnix: x.TB });
      await btc.dustAddress(address, 60);
      await btc.fundAddress(address, 0.001);
      await thiefClaims(env, x);
      await assertVictimPaid(env, x, 'A3b Bitcoin lock under another txid');

      btc.state.answerTxid = 'ee'.repeat(32);
      const y = await lockBothSides(env, swap);
      await thiefClaims(env, y);
      await assertVictimPaid(env, y, 'A3b server named another txid');

      const account = async (p) => (await p.call('lotus_getMultiChainAccounts', { chains: ['dogecoin'] })).result.accounts[0];
      doge = await startBlockbook(btc);
      EP.dogecoin = { regtest: doge.url };
      const dA = await account(A);
      const dV = await account(V);
      await btc.fundAddress(encodeAddress(decodeAddress(dV.address, DOGE_TESTNET).value.destination, BTC_REGTEST, 'base58check').value, 5);
      const z = await lockBothSides(env, { chain: 'dogecoin', amount: 300_000_000, thiefKey: dA.publicKeyHex, victimKey: dV.publicKeyHex, depth: 45, relock });
      await thiefClaims(env, z);
      await assertVictimPaid(env, z, 'A3b Dogecoin lock under another txid');
    } finally {
      await doge?.stop();
      await env.stopAll();
    }
  },
);

test(
  'A3b: a peak of the Bitcoin fee never stops the claim of a small coin',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, now, prep, lockT, cp, lMined, mineL, bMined, rawLotusSpend, secretOf } = env;
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const s = await prep(A, 'bitcoin');
      const H = s.hashLockHex;
      const la = await A.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', H, 30_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' });
      assert.ok(la.result, errOf(la));
      await btc.mine(6);
      await V.wallet.sync();
      const lb = await V.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 30_000, TA, A.btc, V.btc, la.result.lockId) });
      assert.ok(lb.result, errOf(lb));
      assert.equal(await lMined(lb.result.txid), true);
      btc.state.feeRate = 160; // 31,200 sats for a claim
      await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), lb.result.txid, 1_000_000, 'claim', secretOf(A, s.swapId).preimageHex);
      await mineL(1);
      const auto = await V.auto();
      assert.equal(auto.claimed.length, 1, `A3b fee peak: expected our BTC claim, got claimed=${auto.claimed.length} errors=${J(auto.errors)}`);
      assert.equal(await bMined(auto.claimed[0].txid), true);
      const paid = await btc.rpc('gettxout', [auto.claimed[0].txid, 0]);
      assert.equal(Math.round(paid.value * 1e8), 15_000, 'at most half of the coin goes to the fee');
      assert.equal(paid.scriptPubKey.address, V.btcAddr);
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: the claim of the user who started the swap is sent until it is mined, and the claim of the other side never counts as ours',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A: Other, V: User, U, key, now, warp, prep, lockT, cp, lMined, mineL, bMined, bUnspent, rawLotusSpend, secretOf } = env;
      const open = async () => {
        const TA = (await now()) + 6 * DAY;
        const TB = TA - 3 * DAY;
        const s = await prep(User, 'lotus');
        const H = s.hashLockHex;
        await User.wallet.sync();
        const la = await User.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, Other.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const ours = cp('lotus', H, 1_000_000, TA, User.xpi, Other.xpi, la.result.lockId);
        const lb = await Other.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, User.btc), counterparty: ours });
        assert.ok(lb.result, errOf(lb));
        await btc.mine(6);
        const claim = () => User.call('lotus_htlcClaim', { swapId: s.swapId, chain: 'bitcoin', hashLockHex: H, counterparty: cp('bitcoin', H, 100_000, TB, Other.btc, User.btc, lb.result.lockId) });
        const otherTakesOurs = async () => {
          await rawLotusSpend(Other, ours, la.result.txid, 1_000_000, 'claim', secretOf(User, s.swapId).preimageHex);
          await mineL(1);
        };
        return { id: s.swapId, H, TA, TB, theirLock: lb.result.txid, claim, otherTakesOurs };
      };

      // 1. The server takes our claim, but it never gets into a block. The other side read the secret.
      const x = await open();
      btc.state.dropNextTx = true;
      const sent = await x.claim();
      assert.ok(sent.result, errOf(sent));
      await btc.mine(1);
      await x.otherTakesOurs();
      const again = await User.auto();
      assert.equal(again.claimed.length, 1, `A3b lost claim: expected our BTC claim again, got claimed=${again.claimed.length} state="${User.rec(x.id).state}" errors=${J(again.errors)}`);
      assert.notEqual(User.rec(x.id).state, 'claimed', 'not yet mined');
      assert.equal(await bMined(again.claimed[0].txid), true);
      assert.equal(await bUnspent(x.theirLock), false);
      assert.deepEqual((await User.auto()).errors, []);
      assert.equal(User.rec(x.id).state, 'claimed');
      assert.equal(User.rec(x.id).claimTxid, again.claimed[0].txid);

      // 2. A reorg replaces our mined claim by the other side's refund: the user has neither coin.
      const y = await open();
      const mined = await y.claim();
      assert.ok(mined.result, errOf(mined));
      const [block] = await btc.mine(1);
      await User.auto();
      assert.equal(User.rec(y.id).state, 'claimed');
      await y.otherTakesOurs();
      await btc.rpc('invalidateblock', [block]);
      await btc.rpc('setmocktime', [y.TB + 61]);
      for (let i = 0; i < 12; i += 1) await btc.mineOnly([]);
      const { redeemScript } = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: y.H, recipientPubkeyHex: User.btc, senderPubkeyHex: Other.btc, refundTimeUnix: y.TB });
      const refund = U.buildAndSignHtlcRefundTx({ chain: 'bitcoin', network: 'regtest', utxo: { txid: y.theirLock, vout: 0, valueSats: '100000' }, htlcScript: redeemScript, refundTimeUnix: y.TB, senderSecretKey: key(Other, 'bitcoin').secretKey, destinationAddress: Other.btcAddr });
      await btc.mineOnly([refund.rawTxHex]);
      await btc.mine(1);
      for (const at of ['at once', 'after the last deadline']) {
        const auto = await User.auto();
        assert.notEqual(User.rec(y.id).state, 'claimed', `A3b lost swap ${at}: Vase says "claimed", but only the other side was paid`);
        assert.ok(auto.errors.some((e) => e.swapId === y.id && e.code === 'counterparty_already_refunded'), J(auto));
        await warp(y.TA + 60);
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: the swap page of a site can finish a swap in both directions with the calls that it makes',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A: Solver, V: User, now, prep, lockT, cp, lMined, mineL, bMined, lUnspent, bUnspent } = env;
      const sats = 100_000;
      const atoms = 1_000_000;
      for (const [ours, theirs] of [['lotus', 'bitcoin'], ['bitcoin', 'lotus']]) {
        const key = (person, chain) => (chain === 'lotus' ? person.xpi.slice(-64) : person.btc); // a site keeps the x-only form for Lotus
        const mined = async (chain, txid) => {
          assert.equal(await (chain === 'lotus' ? lMined : bMined)(txid), true);
          await (chain === 'lotus' ? mineL(8) : btc.mine(6));
        };
        const [ourAmount, theirAmount] = ours === 'lotus' ? [atoms, sats] : [sats, atoms];
        const TA = (await now()) + 6 * DAY;
        const TB = TA - 3 * DAY;
        const s = await prep(User, theirs);
        await User.wallet.sync();
        await Solver.wallet.sync();
        // `handleWalletCreateLock` of the page: no key of the user, the time of the other side in the terms.
        const lock = await User.call('lotus_htlcCreateLock', { broadcast: true, terms: {
          swapId: s.swapId, chain: ours, caip2: `bip122:${ours}`, hashLockHex: s.hashLockHex, amountAtoms: String(ourAmount),
          senderAddress: 'the user', recipientAddress: 'the solver', recipientPubkeyHex: key(Solver, ours), refundTimeUnix: TA,
          responderChain: theirs, responderRefundTimeUnix: TB,
        } });
        assert.ok(lock.result, `A3b site, lock on ${ours}: ${errOf(lock)}`);
        await mined(ours, lock.result.txid);
        assert.equal(User.rec(s.swapId).responderRefundUnix, TB, 'A3b site: Vase does not know until when the other side is locked');
        const answer = await Solver.call('lotus_htlcCreateLock', { ...lockT(s.swapId, theirs, s.hashLockHex, theirAmount, TB, key(User, theirs)), counterparty: cp(ours, s.hashLockHex, ourAmount, TA, key(User, ours), key(Solver, ours), lock.result.lockId) });
        assert.ok(answer.result, errOf(answer));
        await mined(theirs, answer.result.txid);
        // `handleWalletClaim`: the server of the site does not see a lock on Bitcoin, so there is no txid.
        const claim = await User.call('lotus_htlcClaim', {
          swapId: s.swapId, chain: theirs, caip2: `bip122:${theirs}`, lockId: 'ccs_0190a1b2', hashLockHex: s.hashLockHex, recipientAddress: 'the user', broadcast: true,
          counterparty: { chain: theirs, hashLockHex: s.hashLockHex, amountAtoms: String(theirAmount), senderPubkeyHex: key(Solver, theirs), recipientPubkeyHex: key(User, theirs), refundTimeUnix: TB },
        });
        assert.ok(claim.result, `A3b site, claim on ${theirs}: ${errOf(claim)}`);
        assert.equal(await (theirs === 'lotus' ? lMined : bMined)(claim.result.txid), true);
        assert.equal(await (theirs === 'lotus' ? lUnspent : bUnspent)(answer.result.txid), false);
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: Vase never names a time to claim before that is after the refund of the other side',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A: Other, V: User, now, warp, prep, lockT, cp, lMined, mineL, bMined } = env;
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const s = await prep(User, 'bitcoin');
      await User.wallet.sync();
      // A site that does not tell Vase the refund time of the other side.
      const la = await User.call('lotus_htlcCreateLock', lockT(s.swapId, 'lotus', s.hashLockHex, 1_000_000, TA, Other.xpi));
      assert.ok(la.result, errOf(la));
      assert.equal(await lMined(la.result.txid), true);
      await mineL(8);
      const lb = await Other.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', s.hashLockHex, 100_000, TB, User.btc), counterparty: cp('lotus', s.hashLockHex, 1_000_000, TA, User.xpi, Other.xpi, la.result.lockId) });
      assert.ok(lb.result, errOf(lb));
      await btc.mine(6);
      const vase = openVase(env, User);
      await vase.minutes(1);
      const said = vase.notice();
      await warp(TB);
      const back = (await Other.auto()).refunded.find((r) => r.swapId === s.swapId);
      assert.equal(await bMined(back.txid), true); // from now on there is nothing to claim
      const named = /, before (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/.exec(said);
      assert.ok(!named || Date.parse(`${named[1]}T${named[2]}Z`) / 1000 <= TB, `A3b time of the notice: the other side took the BTC back, but Vase said: ${said}`);
      assert.match(said, /as soon as you can/);
    } finally {
      await env.stopAll();
    }
  },
);

/** The encrypted copy of a browser's state goes to the account, and comes from there into `to`. */
async function copyThroughAccount({ D }, person, from, to) {
  const checkpoint = 'aa'.repeat(32);
  const bytes = D.buildVaseStateBundleBytes({ checkpoint, ...D.collectLocalWalletState(checkpoint, from) });
  await D.applyVasePairingBundleData(checkpoint, person.seed, D.parseVaseStateBundleBytes(bytes, checkpoint), to);
}

test(
  'A3b: another device of the user, or the copy in the account, never stops the claim',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, S } = env;
      const swap = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };
      const first = V.storage;

      // 1. One device: its own copy comes back from the account.
      const x = await lockBothSides(env, swap);
      const second = memoryStorage();
      await copyThroughAccount(env, V, first, second);
      await copyThroughAccount(env, V, second, first);
      await thiefClaims(env, x);
      await assertVictimPaid(env, x, 'A3b own copy came back');

      // 2. The first device is off, and the swap is the newest of many.
      for (let i = 0; i < 120; i += 1) {
        S.savePendingSwap({ swapId: `old_${i}`, foreignChain: 'bitcoin', state: 'failed' }, { storage: first, now: () => 1_000 + i });
      }
      const y = await lockBothSides(env, swap);
      V.storage = memoryStorage();
      await copyThroughAccount(env, V, first, V.storage);
      assert.ok(V.rec(y.swapId), 'A3b second device: the open swap is missing');
      await thiefClaims(env, y);
      await assertVictimPaid(env, y, 'A3b second device');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: Vase never shows the secret for a lock that a reorg took back, and a lost answer never stops the claim',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A: Other, V: User, now, warp, prep, lockT, cp, lMined, mineL, bMined, bUnspent, rawLotusSpend, secretOf } = env;
      const open = async () => {
        const TA = (await now()) + 6 * DAY;
        const TB = TA - 3 * DAY;
        const s = await prep(User, 'lotus');
        const H = s.hashLockHex;
        await User.wallet.sync();
        const la = await User.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'lotus', H, 1_000_000, TA, Other.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' });
        assert.ok(la.result, errOf(la));
        assert.equal(await lMined(la.result.txid), true);
        await mineL(8);
        const ours = cp('lotus', H, 1_000_000, TA, User.xpi, Other.xpi, la.result.lockId);
        const lb = await Other.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', H, 100_000, TB, User.btc), counterparty: ours });
        assert.ok(lb.result, errOf(lb));
        const [block] = await btc.mine(6);
        const failClaim = async (status) => {
          btc.state.failing = (method, path) => method === 'POST' && path === '/tx' && status;
          const claim = await User.call('lotus_htlcClaim', { swapId: s.swapId, chain: 'bitcoin', hashLockHex: H, counterparty: cp('bitcoin', H, 100_000, TB, Other.btc, User.btc, lb.result.lockId) });
          btc.state.failing = null;
          assert.ok(claim.error, 'the claim failed');
        };
        const otherTakesOurs = async () => {
          await rawLotusSpend(Other, ours, la.result.txid, 1_000_000, 'claim', secretOf(User, s.swapId).preimageHex);
          await mineL(1);
        };
        return { id: s.swapId, TB, block, theirLock: lb.result.txid, failClaim, otherTakesOurs };
      };

      // 1. The claim did not go out. A reorg puts the other side's lock back in the mempool, where they can double spend it.
      for (const status of [503, 400]) {
        const x = await open();
        await x.failClaim(status);
        await btc.rpc('invalidateblock', [x.block]);
        const early = await User.auto();
        assert.equal(early.claimed.length, 0, `A3b reorg after a ${status}: the secret went out for a lock with 0 confirmations`);
        assert.ok(early.errors.some((e) => e.swapId === x.id && e.action === 'claim'), J(early));
        await btc.mineOnly([]); // the same block again would be refused
        await btc.mine(7);
        const later = await User.auto();
        assert.equal(later.claimed.length, 1, `the lock is deep again: ${J(later)}`);
        assert.equal(await bMined(later.claimed[0].txid), true);
        assert.equal(await bUnspent(x.theirLock), false);
      }

      // 2. The answer of the server got lost, and the claim window has closed since.
      const y = await open();
      await y.failClaim(504);
      await warp(y.TB - 3_600);
      const soon = await User.auto();
      assert.equal(soon.claimed.length, 1, `A3b lost answer: expected our BTC claim before their refund time, got claimed=0 errors=${J(soon.errors)}`);
      assert.equal(await bMined(soon.claimed[0].txid), true);

      // 3. The server said no, so the claim waits for a new approval, until the other side shows that it knows the secret.
      const z = await open();
      await z.failClaim(400);
      await warp(z.TB - 3_600);
      assert.equal((await User.auto()).claimed.length, 0, 'too late to show a secret that nobody knows');
      await z.otherTakesOurs();
      const known = await User.auto();
      assert.equal(known.claimed.length, 1, `A3b secret in use: expected our BTC claim, got claimed=0 errors=${J(known.errors)}`);
      assert.equal(await bMined(known.claimed[0].txid), true);
      assert.equal(await bUnspent(z.theirLock), false);
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: the claim never waits for the block pages of a server',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { lotus, btc, A, V, now, prep, lockT, cp, lMined, mineL, bMined, rawLotusSpend, secretOf } = env;

      // 1. Bitcoin: our claim is on Bitcoin.
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const s = await prep(A, 'bitcoin');
      const H = s.hashLockHex;
      const la = await A.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' });
      assert.ok(la.result, errOf(la));
      await btc.mine(6);
      await V.wallet.sync();
      const lb = await V.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId) });
      assert.ok(lb.result, errOf(lb));
      assert.equal(await lMined(lb.result.txid), true);
      await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), lb.result.txid, 1_000_000, 'claim', secretOf(A, s.swapId).preimageHex);
      await mineL(1);
      btc.state.failing = (method, path) => /^\/blocks?\//.test(path) && 503;
      const bought = await V.auto();
      assert.equal(bought.claimed.length, 1, `A3b Bitcoin block pages: expected our BTC claim, got claimed=0 errors=${J(bought.errors)}`);
      assert.equal(await bMined(bought.claimed[0].txid), true);
      btc.state.failing = null;

      // 2. Lotus: our claim is on Lotus.
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await thiefClaims(env, x);
      const { common } = V;
      const noBlocks = async () => { throw new Error('503 block pages'); };
      const lotusChronik = new Proxy(lotus.chronik, {
        get: (target, name) => {
          if (name === 'blocks' || name === 'block') return noBlocks;
          return typeof target[name] === 'function' ? target[name].bind(target) : target[name];
        },
      });
      V.common = () => ({ ...common(), lotusChronik });
      await assertVictimPaid(env, x, 'A3b Lotus block pages');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3a: an older copy from the account never stops the refund',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A: Other, V: User, D, now, warp, prep, lockT, lMined, bMined, lUnspent, bUnspent } = env;
      const checkpoint = 'aa'.repeat(32);
      const TA = (await now()) + 6 * DAY;
      const locks = [];
      for (const [chain, answer, amount, theirKey] of [['lotus', 'bitcoin', 1_000_000, Other.xpi], ['bitcoin', 'lotus', 100_000, Other.btc]]) {
        const s = await prep(User, 'bitcoin');
        const beforeTheLock = D.buildVaseStateBundleBytes({ checkpoint, ...D.collectLocalWalletState(checkpoint, User.storage) });
        await User.wallet.sync();
        const lock = await User.call('lotus_htlcCreateLock', { ...lockT(s.swapId, chain, s.hashLockHex, amount, TA, theirKey), responderRefundTimeUnix: TA - 3 * DAY, responderChain: answer });
        assert.ok(lock.result, errOf(lock));
        assert.equal(await (chain === 'lotus' ? lMined : bMined)(lock.result.txid), true);
        // The user switches to another wallet and back: Vase applies the copy that the account has.
        await D.applyVasePairingBundleData(checkpoint, User.seed, { ...D.parseVaseStateBundleBytes(beforeTheLock, checkpoint), replaceWallet: true }, User.storage);
        locks.push({ chain, id: s.swapId, txid: lock.result.txid });
      }
      await warp(TA);
      const auto = await User.auto();
      for (const { chain, id, txid } of locks) {
        const refund = auto.refunded.find((r) => r.swapId === id);
        assert.ok(refund, `A3a older copy (${chain}): expected our refund, got refunded=0 state="${User.rec(id).state}"`);
        assert.equal(await (chain === 'lotus' ? lMined : bMined)(refund.txid), true);
        assert.equal(await (chain === 'lotus' ? lUnspent : bUnspent)(txid), false);
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: Vase open with another wallet or network says what to open, and there the claim goes out',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, R } = env;
      const { common, seed } = V;
      V.common = () => ({ ...common(), getWalletName: () => 'Savings' });
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await thiefClaims(env, x);
      const deadline = new Date(x.TA * 1000).toISOString().slice(0, 16).replace('T', ' ');
      const otherSeed = Uint8Array.from({ length: 32 }, (_, i) => i + 55);
      for (const [what, opts] of [['wallet "Savings"', { seed: otherSeed }], ['the regtest network', { seed, network: 'testnet' }]]) {
        const { claimed, errors } = await R.refundExpiredSwaps({ ...common(), ...opts });
        assert.equal(claimed.length, 0);
        assert.equal(errors.length, 1);
        assert.ok(errors[0].message.includes(what), `A3b opened elsewhere: Vase must name ${what}, got "${errors[0].message}"`);
        assert.ok(errors[0].message.includes(`before ${deadline} UTC`), errors[0].message);
        assert.equal(V.rec(x.swapId).state, 'responder_locked');
      }
      await assertVictimPaid(env, x, 'A3b back in the right wallet');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: the saved passwords of another wallet never keep a swap from the second device',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V } = env;
      const { savePasswordRecipes, loadEncryptedRecipeVault } = await import('../src/password-vault.js');
      // One browser, two wallets: the copy of this wallet carries the password vault of the other one.
      await savePasswordRecipes(Uint8Array.from({ length: 32 }, (_, i) => i + 55), 'aa'.repeat(32), [], V.storage);
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      const second = memoryStorage();
      await copyThroughAccount(env, V, V.storage, second).catch(() => {}); // Vase opens the wallet all the same
      V.storage = second;
      assert.ok(V.rec(x.swapId), 'A3b password vault: the open swap is missing on the second device');
      assert.equal(loadEncryptedRecipeVault('aa'.repeat(32), second), null, 'a vault that this wallet cannot open is left out');
      await thiefClaims(env, x);
      await assertVictimPaid(env, x, 'A3b second device');
    } finally {
      await env.stopAll();
    }
  },
);

/** One transaction that pays `count` times 600 sats to `address`, mined. */
async function flood({ btc }, address, count) {
  const { scriptPubKey } = await btc.rpc('validateaddress', [address]);
  const value = Buffer.alloc(8);
  value.writeBigUInt64LE(600n);
  const size = Buffer.alloc(2);
  size.writeUInt16LE(count);
  const output = `${value.toString('hex')}${(scriptPubKey.length / 2).toString(16).padStart(2, '0')}${scriptPubKey}`;
  const raw = `0200000000fd${size.toString('hex')}${output.repeat(count)}00000000`;
  const { hex } = await btc.rpc('fundrawtransaction', [raw, { changePosition: 0 }, false], 'miner');
  const signed = await btc.rpc('signrawtransactionwithwallet', [hex], 'miner');
  await btc.rpc('sendrawtransaction', [signed.hex]);
  await btc.mine(1);
}

test(
  'A3a: a lock under another txid is found behind more than 500 coins that a server refuses to list',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, now, warp, prep, lockT, cp, lMined, bMined, bUnspent, rawLotusSpend, secretOf, mineL } = env;
      const refused = new Set();
      btc.state.failing = (_method, path) => refused.has(path) && 400;
      const refuseList = async (address) => {
        await flood(env, address, 501);
        refused.add(`/address/${address}/utxo`);
      };

      // 1. The other side's lock comes back from a reorg under another txid.
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const s = await prep(A, 'bitcoin');
      const H = s.hashLockHex;
      const la = await A.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' });
      assert.ok(la.result, errOf(la));
      const [block] = await btc.mine(6);
      await V.wallet.sync();
      const lb = await V.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, la.result.lockId) });
      assert.ok(lb.result, errOf(lb));
      assert.equal(await lMined(lb.result.txid), true);
      const other = withOtherTxid(await btc.rpc('getrawtransaction', [la.result.txid]));
      await btc.rpc('invalidateblock', [block]);
      await btc.mineOnly([other]);
      const { txid: theirLock } = await btc.rpc('decoderawtransaction', [other]);
      await btc.mine(6);
      await refuseList(A.rec(s.swapId).htlcAddress);
      await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), lb.result.txid, 1_000_000, 'claim', secretOf(A, s.swapId).preimageHex);
      await mineL(1);
      const bought = await V.auto();
      assert.equal(bought.claimed.length, 1, `A3a flooded address: expected our BTC claim, got claimed=0 errors=${J(bought.errors)}`);
      assert.equal(await bMined(bought.claimed[0].txid), true);
      assert.equal(await bUnspent(theirLock), false);

      // 2. Our own lock, mined under another txid: the refund.
      const own = await prep(V, 'bitcoin');
      const TR = (await now()) + 6 * DAY;
      const lock = await V.call('lotus_htlcCreateLock', { ...lockT(own.swapId, 'bitcoin', own.hashLockHex, 100_000, TR, A.btc), responderRefundTimeUnix: TR - 3 * DAY, responderChain: 'lotus' });
      assert.ok(lock.result, errOf(lock));
      const ownLock = await mineUnderOtherTxid(env, lock.result.txid);
      await refuseList(V.rec(own.swapId).htlcAddress);
      await warp(TR);
      const back = await V.auto();
      assert.equal(back.refunded.length, 1, `A3a flooded address: expected our refund, got refunded=0 errors=${J(back.errors)}`);
      assert.equal(await bMined(back.refunded[0].txid), true);
      assert.equal(await bUnspent(ownLock), false);
    } finally {
      await env.stopAll();
    }
  },
);

/** The page of an unlocked Vase of `person`. */
const openVase = ({ S, R, EP, lotus }, person, lotusWallet = Promise.resolve(person.wallet), servers = {}) => openVasePage({
  ...servers,
  seed: person.seed,
  lotusWallet,
  listAllSwaps: () => S.listAllSwaps({ storage: person.storage }),
  rpc: {
    resolveConfiguredForeignEndpoints: () => EP,
    refundExpiredSwaps: async (options) => R.refundExpiredSwaps({
      ...options, storage: person.storage, ...((await options.getWallet().catch(() => null)) ? { lotusChronik: lotus.chronik } : {}),
    }),
  },
});

test(
  'A3b: a server that never comes to an end holds up only the swaps that need it',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    let doge;
    let endless;
    try {
      const { btc, A, V, EP, mineL, lUnspent } = env;
      const account = async (p) => (await p.call('lotus_getMultiChainAccounts', { chains: ['dogecoin'] })).result.accounts[0];
      doge = await startBlockbook(btc);
      EP.dogecoin = { regtest: doge.url };
      const dA = await account(A);
      const dV = await account(V);
      await btc.fundAddress(encodeAddress(decodeAddress(dV.address, DOGE_TESTNET).value.destination, BTC_REGTEST, 'base58check').value, 5);
      await lockBothSides(env, { chain: 'dogecoin', amount: 300_000_000, thiefKey: dA.publicKeyHex, victimKey: dV.publicKeyHex, depth: 45 });
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });

      endless = await startEndlessBlockbook();
      EP.dogecoin = { regtest: endless.url };
      const vase = openVase(env, V);
      await vase.minutes(1, 3_000);
      await thiefClaims(env, x);
      await vase.minutes(2, 5_000);
      await mineL(1);
      assert.equal(await lUnspent(x.xpiLock), false, 'A3b endless Dogecoin server: the check of the Bitcoin swap never ran again, our XPI is not claimed');
    } finally {
      endless?.stop();
      await doge?.stop();
      await env.stopAll();
    }
  },
);

test(
  'A3b: Vase says to stay open until our refund or claim is in a block, and then the thief gets nothing',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, U, key, secretOf, warp, mineL, lUnspent } = env;
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await warp(x.TB + 600);
      const vase = openVase(env, V);
      await vase.minutes(2);
      assert.equal((await btc.rpc('getrawmempool')).length, 1, 'our refund went out');
      assert.match(vase.notice(), /Keep it open until this notice is gone/, 'A3b refund sent, not mined: Vase says nothing');

      // A miner takes the claim of the thief and not our refund.
      const htlc = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: x.H, recipientPubkeyHex: A.btc, senderPubkeyHex: V.btc, refundTimeUnix: x.TB });
      const claim = U.buildAndSignHtlcClaimTx({ chain: 'bitcoin', network: 'regtest', utxo: { txid: x.lock.txid, vout: 0, valueSats: '100000' }, htlcScript: htlc.redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex, recipientSecretKey: key(A, 'bitcoin').secretKey, destinationAddress: A.btcAddr });
      await btc.mineOnly([claim.rawTxHex]);
      await vase.minutes(2);
      assert.match(vase.notice(), /Keep it open until this notice is gone/, 'A3b claim sent, not mined: Vase says nothing');
      await mineL(1);
      assert.equal(await lUnspent(x.xpiLock), false, 'our claim is mined');
      await vase.minutes(2);
      assert.equal(vase.notice(), '');
      assert.equal(V.rec(x.swapId).state, 'claimed');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: when the look for the claim of our lock fails, Vase says so, and claims as soon as it works again',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, U, warp, bUnspent } = env;
      const swap = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6, relock: (txid) => mineUnderOtherTxid(env, txid) };
      const failHistory = (_method, path) => /\/txs/.test(path) && 503;
      const x = await lockBothSides(env, swap);
      // The thief also leaves a coin of the same amount at the lock address: it looks like our lock.
      const { address } = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: x.H, recipientPubkeyHex: A.btc, senderPubkeyHex: V.btc, refundTimeUnix: x.TB });
      await btc.fundAddress(address, 0.001);
      await thiefClaims(env, x);
      btc.state.failing = failHistory;
      const { errors } = await V.auto();
      assert.match(J(errors), /Unable to inspect bitcoin lock/, 'A3b the look for the claim failed: Vase says nothing');
      btc.state.failing = null;
      await assertVictimPaid(env, x, 'A3b after the server works again');

      // The same failure never holds up the refund of a lock that nobody took.
      const y = await lockBothSides(env, swap);
      await warp(y.TB + 600);
      btc.state.failing = failHistory;
      await V.auto();
      await btc.mine(1);
      assert.equal(await bUnspent(y.lock.txid), false, 'A3a our BTC is back while the address history fails');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: a Lotus server that does not answer holds up no swap of two other chains',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    let doge;
    try {
      const { btc, A, V, EP, now, prep, lockT, cp, bUnspent } = env;
      const account = async (p) => (await p.call('lotus_getMultiChainAccounts', { chains: ['dogecoin'] })).result.accounts[0];
      doge = await startBlockbook(btc);
      EP.dogecoin = { regtest: doge.url };
      const dA = await account(A);
      const dV = await account(V);
      await btc.fundAddress(encodeAddress(decodeAddress(dV.address, DOGE_TESTNET).value.destination, BTC_REGTEST, 'base58check').value, 5);
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const s = await prep(A, 'bitcoin');
      const H = s.hashLockHex;
      const theirs = await A.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'dogecoin' });
      assert.ok(theirs.result, errOf(theirs));
      await btc.mine(6);
      const ours = await V.call('lotus_htlcCreateLock', { ...lockT(s.swapId, 'dogecoin', H, 300_000_000, TB, dA.publicKeyHex), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.result.lockId) });
      assert.ok(ours.result, errOf(ours));
      await btc.mine(45);
      await thiefClaims(env, { swapId: s.swapId, H, terms: cp('dogecoin', H, 300_000_000, TB, dV.publicKeyHex, dA.publicKeyHex, ours.result.lockId) });

      const vase = openVase(env, V, new Promise(() => {}));
      await vase.minutes(3);
      await btc.mine(1);
      assert.equal(await bUnspent(theirs.result.txid), false, `A3b Lotus server down: expected our BTC claim after 3 minutes, got ${vase.checks.length} checks`);
    } finally {
      await doge?.stop();
      await env.stopAll();
    }
  },
);

test(
  'A3b: our Bitcoin refund goes out while the Lotus server is down',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, R, EP, warp, bUnspent, lUnspent, mineL } = env;
      const swap = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };
      const down = () => Promise.reject(new Error('Vase could not verify the network.'));

      // 1. Vase is open the whole time.
      const x = await lockBothSides(env, swap);
      await warp(x.TB + 600);
      const vase = openVase(env, V, down());
      await vase.minutes(3);
      await btc.mine(1);
      assert.equal(await bUnspent(x.lock.txid), false, `A3b Lotus down: our BTC is still locked after 3 minutes, Vase says "${vase.problem()}"`);

      // 2. The user presses Refund on the site. The live wallet names its network, and no page can.
      const y = await lockBothSides(env, swap);
      await warp(y.TB + 600);
      const refund = await R.handleCrossChainRpcRequest(
        { protocol: BROWSER_CONNECT_PROTOCOL, id: 'x1', method: 'lotus_htlcRefund', params: { swapId: y.swapId, chain: 'bitcoin' } },
        { verifiedOrigin: 'https://swap.example' },
        { getSeed: () => V.seed, getWallet: down, getNetwork: () => 'regtest', storage: V.storage, endpoints: EP, approve: async () => ({ approved: true }) },
      );
      assert.ok(refund.result, `A3b Lotus down, refund on the site: ${errOf(refund)}`);
      await btc.mine(1);
      assert.equal(await bUnspent(y.lock.txid), false);
      assert.match(readFileSync(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8'), /crossChain: \{[^}]*\}[\s\S]{0,200}getNetwork: \(\) => network\?\.id/, 'A3b live wallet: it does not name its network');

      // 3. What does need Lotus says why it waits, and goes on when the server is back.
      const z = await lockBothSides(env, swap);
      await thiefClaims(env, z);
      const waits = openVase(env, V, down());
      await waits.minutes(2);
      assert.match(waits.problem(), /could not verify the network/);
      assert.equal(await lUnspent(z.xpiLock), true);
      await openVase(env, V).minutes(2);
      await mineL(1);
      assert.equal(await lUnspent(z.xpiLock), false, 'our XPI claim');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: the secret is found on a chain that Vase reads through Chronik (Bitcoin Cash, eCash)',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    let chronik;
    try {
      const { btc, A, V, R, U, lUnspent, lMined } = env;
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await thiefClaims(env, x);
      chronik = await startChronik(btc);
      const auto = await R.refundExpiredSwaps({
        seed: V.seed, ...V.common(), endpoints: { bitcoin: { regtest: chronik.url } },
        createClient: (options) => U.createForeignChainClient({ ...options, adapter: 'chronik' }),
      });
      assert.equal(auto.claimed.length, 1, `A3b Chronik: expected our XPI claim, got claimed=0 errors=${J(auto.errors)}`);
      assert.equal(await lMined(auto.claimed[0].txid), true);
      assert.equal(await lUnspent(x.xpiLock), false, 'the thief can no longer take the XPI back');
    } finally {
      chronik?.stop();
      await env.stopAll();
    }
  },
);

test(
  'A3b: with two open swaps, who opens Vase in the time that it names gets the coins of both',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, A, V, warp, mineL, lUnspent, lMined } = env;
      const swap = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };
      const long = await lockBothSides(env, { ...swap, ourDays: 3, theirDays: 7 });
      const short = await lockBothSides(env, { ...swap, ourDays: 3.25, theirDays: 4 });
      const vase = openVase(env, V);
      await vase.minutes(1);
      const [, from, to] = /unlock it between (.*?) UTC and (.*?) UTC/.exec(vase.notice()).map((date) => Date.parse(`${date.replace(' ', 'T')}Z`) / 1000);
      assert.ok(from < to);

      // Both locks are taken, and the user comes back an hour before the end of the time that Vase named.
      await thiefClaims(env, long);
      await thiefClaims(env, short);
      if (to > short.TA) {
        await warp(short.TA);
        const { refunded } = await A.auto();
        assert.equal(await lMined(refunded.find((r) => r.swapId === short.swapId).txid), true);
      }
      await warp(to - 3600);
      await openVase(env, V).minutes(2);
      await mineL(1);
      await openVase(env, V).minutes(2);
      assert.deepEqual([long, short].map((x) => V.rec(x.swapId).state), ['claimed', 'claimed'], `A3b two swaps, one time named: the thief took our BTC and their own XPI back. Vase said "${vase.notice()}"`);
      assert.equal(await lUnspent(long.xpiLock), false);
      assert.equal(await lUnspent(short.xpiLock), false);
      assert.equal((await btc.rpc('getrawmempool')).length, 0);
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: an open Vase goes on checking its swaps when the clock of the computer is put back',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, mineL, lUnspent } = env;
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      const vase = openVase(env, V);
      await vase.minutes(1);
      const before = vase.checks.length;
      vase.putClock(-DAY * 1000);
      await thiefClaims(env, x);
      await vase.minutes(3);
      await mineL(1);
      assert.equal(await lUnspent(x.xpiLock), false, `A3b clock put back a day: our XPI is not claimed, ${vase.checks.length - before} checks in 3 minutes`);
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: a Lotus wallet that needs longer than one check to open is used as soon as it is open',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, mineL, lUnspent } = env;
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await thiefClaims(env, x);
      let openings = 0;
      const vase = openVase(env, V, async (wait) => {
        openings += 1;
        if (openings === 1) return new Promise(() => {}); // the first one hangs for ever
        await wait(200_000);
        return V.wallet;
      });
      await vase.minutes(8);
      await mineL(1);
      assert.equal(await lUnspent(x.xpiLock), false, `A3b slow Lotus wallet: opened ${openings} times in 8 minutes and never used, our XPI is not claimed`);
      assert.ok(openings <= 4, `a slow server is not asked for more and more wallets at once, got ${openings}`);
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: the wallet tells the page whether a claim or a refund is in a block, on both chains',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, btc, mineL, warp } = env;
      const sides = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };
      const asked = async (p, swapId, chain) => {
        const answer = await p.call('lotus_htlcGetStatus', { swapId, chain });
        assert.ok(answer.result, errOf(answer));
        return [answer.result.state, answer.result.spendConfirmed];
      };
      // The page of the one who started asks about the coins that they get. Only a mined claim is theirs.
      const x = await lockBothSides(env, sides);
      const sent = await A.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'bitcoin', hashLockHex: x.H, counterparty: x.terms });
      assert.ok(sent.result, errOf(sent));
      const both = async () => [await asked(A, x.swapId, 'bitcoin'), await asked(A, x.swapId, 'lotus')];
      assert.deepEqual((await both())[0], ['claimed', false], 'A3b status: a claim that is only sent is not told apart from a mined one');
      await btc.mine(1);
      assert.deepEqual((await both())[0], ['claimed', true], 'A3b status: a mined claim is not told apart from one that is only sent');
      await V.auto();
      assert.deepEqual((await both())[1], ['claimed', false], 'A3b status: a claim that is only sent is not told apart from a mined one');
      await mineL(1);
      assert.deepEqual((await both())[1], ['claimed', true], 'A3b status: a mined claim is not told apart from one that is only sent');

      const y = await lockBothSides(env, sides);
      await warp(y.TA + 60);
      await V.auto();
      await A.auto();
      const refunds = async () => [await asked(V, y.swapId, 'bitcoin'), await asked(A, y.swapId, 'lotus')];
      assert.deepEqual(await refunds(), [['refunded', false], ['refunded', false]], 'A3b status: a refund that is only sent is not told apart from a mined one');
      await btc.mine(1);
      await mineL(1);
      assert.deepEqual(await refunds(), [['refunded', true], ['refunded', true]], 'A3b status: a mined refund is not told apart from one that is only sent');
    } finally {
      await env.stopAll();
    }
  },
);

const valueOf = (result) => { assert.ok(result.ok, J(result.error)); return result.value; };
const fromHex = (hex) => Uint8Array.from(Buffer.from(hex, 'hex'));

/** A spend of a Bitcoin lock as the thief writes it: `preimageHex` makes it a claim, and the lock time, the sequence and more outputs are free. */
function btcSpendOfThief({ A, key }, { txid, vout = 0, sats, script, preimageHex, locktime = 0, sequence = 0xfffffffe, more = [], fee = 2_000 }) {
  const amount = BigInt(sats);
  const toThief = lockingScript(valueOf(decodeAddress(A.btcAddr, BTC_REGTEST)).destination);
  const input = { prevout: { txid: valueOf(internalHashFromBytes(fromHex(txid).reverse())), vout }, scriptSig: new Uint8Array(0), sequence };
  const tx = { version: 2, locktime, inputs: [input], outputs: [{ value: amount - BigInt(fee), scriptPubKey: toThief }, ...more] };
  const digest = valueOf(sighash(tx, 0, BTC_REGTEST, SIGHASH_ALL, { algorithm: 'bip143', scriptCode: script, amount }));
  const sig = Uint8Array.from([...valueOf(signEcdsa(valueOf(privateKeyFromSecretBytes(key(A, 'bitcoin').secretKey, true)), digest)), SIGHASH_ALL]);
  const witness = preimageHex ? [sig, fromHex(preimageHex), Uint8Array.of(1), script] : [sig, new Uint8Array(0), script];
  return Buffer.from(valueOf(serializeTransaction({ ...tx, inputs: [{ ...input, witness }] }, BTC_REGTEST))).toString('hex');
}
const btcOutputWith = (hex) => ({ value: 0n, scriptPubKey: Uint8Array.from([0x6a, 32, ...fromHex(hex)]) });

/** The thief takes their XPI lock back after its time, with `hex` as the root of a second output. */
async function lotusRefundOfThief({ A, U, lotus, key }, terms, txid, value, hex) {
  const { artifact, root } = U.compileLotusHtlcContract(terms);
  const { binding, feeRate, dustLimitAtoms } = await lotus.chronik.status();
  const plan = prepareTransactionCall({
    profile: artifact.target,
    chainId: binding.chainId,
    lock: (BigInt(terms.refundTimeUnix) << 8n) | 2n,
    fee: { parameters: { relayAtomsPerKcu: feeRate.atomsPerKcu, floorAtomsPerKcu: feeRate.floorAtomsPerKcu, dustLimitAtoms } },
    inputs: [{ kind: 'spend', prevTxid: txid, prevIndex: 0, sequence: LOTUS_SEQUENCE_FINAL, coin: { flags: 0, value: BigInt(value), branches: [root], paths: [[0]] }, pathIndex: 0, witnesses: [{ artifact, methodName: 'refund', args: { sig: null } }] }],
    outputs: [{ flags: 0, value: 20_000n, branches: [hex], paths: [[0]] }],
    change: { output: { flags: 0, value: 0n, branches: ['cd'.repeat(32)], paths: [[0]] } },
  });
  const signatures = Object.fromEntries(plan.requests.map((r) => [r.key, schnorr.sign(fromHex(r.digest), key(A, 'lotus').secretKey, randomBytes(32))]));
  const { wire, txid: refundTxid } = finalizeTransactionCall(plan, signatures);
  await lotus.chronik.broadcastTx(wire);
  return refundTxid;
}

test(
  'A3b: the refund of the other side is never our claim, also when they put the secret in it',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, S, U, btc, now, warp, prep, lockT, cp, lMined, mineL, lUnspent, bUnspent, secretOf, rawLotusSpend } = env;
      const secret = (p, x) => secretOf(p, x.swapId).preimageHex;
      const btcScript = (H, from, to, T) => U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: to.btc, senderPubkeyHex: from.btc, refundTimeUnix: T }).redeemScript;
      const sides = { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 };

      // The thief writes the claim of OUR lock, so a late lock time in it must not make it a refund.
      const late = await lockBothSides(env, sides);
      await btc.mineOnly([btcSpendOfThief(env, { txid: late.lock.txid, sats: 100_000, script: btcScript(late.H, V, A, late.TB), preimageHex: secret(A, late), locktime: late.TA, sequence: 0xffffffff })]);
      await assertVictimPaid(env, late, 'A3b claim of our lock with a late lock time');

      // 1. BTC for XPI, 2. XPI for BTC: the user is away until the thief can take their own lock back.
      const x = await lockBothSides(env, sides);
      await thiefClaims(env, x);
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const y = await prep(A, 'bitcoin');
      const theirs = await A.call('lotus_htlcCreateLock', { ...lockT(y.swapId, 'bitcoin', y.hashLockHex, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' });
      assert.ok(theirs.result, errOf(theirs));
      await btc.mine(6);
      await V.wallet.sync();
      const ours = await V.call('lotus_htlcCreateLock', { ...lockT(y.swapId, 'lotus', y.hashLockHex, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', y.hashLockHex, 100_000, TA, A.btc, V.btc, theirs.result.lockId) });
      assert.ok(ours.result, errOf(ours));
      assert.equal(await lMined(ours.result.txid), true);
      await rawLotusSpend(A, cp('lotus', y.hashLockHex, 1_000_000, TB, V.xpi, A.xpi), ours.result.txid, 1_000_000, 'claim', secret(A, y));
      await mineL(1);

      // 3. The user started the swap, and their claim never gets into a block.
      const z = await prep(V, 'bitcoin');
      await V.wallet.sync();
      const first = await V.call('lotus_htlcCreateLock', { ...lockT(z.swapId, 'lotus', z.hashLockHex, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' });
      assert.ok(first.result, errOf(first));
      assert.equal(await lMined(first.result.txid), true);
      await mineL(8);
      const firstTerms = cp('lotus', z.hashLockHex, 1_000_000, TA, V.xpi, A.xpi, first.result.lockId);
      const second = await A.call('lotus_htlcCreateLock', { ...lockT(z.swapId, 'bitcoin', z.hashLockHex, 100_000, TB, V.btc), counterparty: firstTerms });
      assert.ok(second.result, errOf(second));
      await btc.mine(6);
      btc.state.dropNextTx = true;
      const lost = await V.call('lotus_htlcClaim', { swapId: z.swapId, chain: 'bitcoin', hashLockHex: z.hashLockHex, counterparty: cp('bitcoin', z.hashLockHex, 100_000, TB, A.btc, V.btc, second.result.lockId) });
      assert.ok(lost.result, errOf(lost));
      await rawLotusSpend(A, firstTerms, first.result.txid, 1_000_000, 'claim', secret(V, z));
      await mineL(1);

      await warp(Math.max(x.TA, TA) + 60);
      const xpiBack = await lotusRefundOfThief(env, { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA }, x.xpiLock, 1_000_000, secret(A, x));
      assert.equal(await lMined(xpiBack), true);
      await btc.mineOnly([
        btcSpendOfThief(env, { txid: theirs.result.txid, sats: 100_000, script: btcScript(y.hashLockHex, A, V, TA), locktime: TA, more: [btcOutputWith(secret(A, y))] }),
        btcSpendOfThief(env, { txid: second.result.txid, sats: 100_000, script: btcScript(z.hashLockHex, A, V, TB), locktime: TB, more: [btcOutputWith(secret(V, z))] }),
      ]);
      assert.deepEqual([await lUnspent(x.xpiLock), await bUnspent(theirs.result.txid), await bUnspent(second.result.txid)], [false, false, false]);

      const isHonest = async (label) => {
        const { errors } = await V.auto();
        for (const [swapId, chain] of [[x.swapId, 'lotus'], [y.swapId, 'bitcoin'], [z.swapId, 'bitcoin']]) {
          assert.notEqual(V.rec(swapId).state, 'claimed', `A3b refund with the secret (${label}, ${chain}): the other side has both coins, and Vase saved "claimed"`);
          assert.ok(errors.some((e) => e.swapId === swapId && e.code === 'counterparty_already_refunded'), `A3b refund with the secret (${label}, ${chain}): Vase does not say it: ${J(errors)}`);
          const { result } = await V.call('lotus_htlcGetStatus', { swapId, chain });
          assert.equal(result?.state, 'refunded', `A3b refund with the secret (${label}, ${chain}): what Vase tells the site`);
        }
      };
      await isHonest('the user was away');
      // An earlier Vase saved the refund as our claim, or a reorg put it in the place of our claim.
      for (const { swapId } of [x, y, z]) S.updateSwapState(swapId, 'claimed', { claimTxid: xpiBack }, { storage: V.storage });
      await isHonest('saved as claimed');
    } finally {
      await env.stopAll();
    }
  },
);

/** The user (V) starts a swap of 1 XPI for `sats` and the other side (A) answers. `terms` are those of the BTC lock. */
async function userStarts({ btc, A, V, now, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf }, { sats = 100_000, responderChain = 'bitcoin' } = {}) {
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  await V.wallet.sync();
  const ours = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain });
  assert.ok(ours.result, errOf(ours));
  assert.equal(await lMined(ours.result.txid), true);
  await mineL(8);
  const ourTerms = cp('lotus', H, 1_000_000, TA, V.xpi, A.xpi, ours.result.lockId);
  const theirs = await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, sats, TB, V.btc), counterparty: ourTerms });
  assert.ok(theirs.result, errOf(theirs));
  await btc.mine(6);
  const terms = cp('bitcoin', H, sats, TB, A.btc, V.btc, theirs.result.lockId);
  return {
    swapId, H, TA, TB, terms, ourTerms, btcLock: theirs.result.txid, xpiLock: ours.result.txid,
    claim: (over) => V.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: H, counterparty: terms }, over),
    otherTakesOurs: async () => {
      await rawLotusSpend(A, ourTerms, ours.result.txid, 1_000_000, 'claim', secretOf(V, swapId).preimageHex);
      await mineL(1);
    },
  };
}

/** The thief takes their BTC lock back. `sequence`: every Bitcoin node lets a higher fee replace it. */
const btcRefundOfThief = (env, { H, btcLock, refundAt, fee }) => btcSpendOfThief(env, {
  txid: btcLock, sats: 100_000, fee, locktime: refundAt, sequence: 0xfffffffd,
  script: env.U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: env.V.btc, senderPubkeyHex: env.A.btc, refundTimeUnix: refundAt }).redeemScript,
});

test(
  'A3b: a device that does not know our claim never says that we were paid, and finishes the swap when the site names the other lock',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { btc, V, S, warp, bMined, bUnspent } = env;
      const [late, mined, refunded] = [await userStarts(env), await userStarts(env), await userStarts(env)];
      // Another device has the copy from before the claims. The computer that sent them is gone.
      const other = memoryStorage();
      await copyThroughAccount(env, V, V.storage, other);
      for (const x of [mined, late, refunded]) {
        btc.state.dropNextTx = x !== mined; // two of the claims never get into a block
        const sent = await x.claim();
        assert.ok(sent.result, errOf(sent));
        await btc.mine(1);
        await x.otherTakesOurs();
      }
      V.storage = other;
      const vase = openVase(env, V);
      const said = [];
      const isHonest = async (x, label) => {
        await vase.minutes(1);
        said.push([label, vase.notice()]);
        assert.equal(V.rec(x.swapId).state, 'initiator_locked', `A3b other device (${label}): only the other side was paid, and Vase saved "${V.rec(x.swapId).state}"`);
      };
      await isHonest(late, 'after the unlock');
      for (const x of [late, mined, refunded]) assert.equal((await V.call('lotus_htlcGetStatus', { swapId: x.swapId, chain: 'lotus' })).result?.state, 'claimed');
      await isHonest(late, 'the page asked for the status of our lock');
      // An earlier Vase saved it as our claim, with the txid of the other side.
      S.updateSwapState(late.swapId, 'claimed', { claimTxid: V.rec(late.swapId).counterpartyClaimTxid }, { storage: other });
      await isHonest(late, 'saved as claimed');
      for (const [label, notice] of said) assert.match(notice, /The other side has taken your coins.*Claim them on the site/, `A3b other device (${label}): Vase does not say what the user has to do`);

      // The user goes to the site. The secret is public, so it is not too late for the claim yet.
      await warp(late.TB - 1_800);
      const claim = await late.claim();
      assert.ok(claim.result, `A3b other device: the claim of the user is refused: ${errOf(claim)}`);
      assert.equal(await bMined(claim.result.txid), true);
      assert.equal(await bUnspent(late.btcLock), false);
      await warp(refunded.TB + 60);
      await btc.mineOnly([btcRefundOfThief(env, { ...refunded, refundAt: refunded.TB })]);
      for (const x of [mined, refunded]) await x.claim(); // nothing left to claim, but now Vase knows the lock
      await vase.minutes(1);
      assert.deepEqual([late, mined].map((x) => V.rec(x.swapId).state), ['claimed', 'claimed']);
      assert.ok(V.rec(refunded.swapId).counterpartyRefundTxid, 'A3b other device: Vase does not know that the other side took both coins');
      assert.match(vase.problem(), /refunded their bitcoin lock/);
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: a refund of the other side that waits in the mempool never stops our claim',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, S, btc, now, warp, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const swaps = [];
      for (const [label, fee] of [['low fee', 200], ['higher fee than ours', 6_000], ['back in the mempool after a reorg', 200]]) {
        const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
        const theirs = await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' });
        assert.ok(theirs.result, errOf(theirs));
        await btc.mine(6);
        await V.wallet.sync();
        const ours = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.result.lockId) });
        assert.ok(ours.result, errOf(ours));
        assert.equal(await lMined(ours.result.txid), true);
        await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.result.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
        await mineL(1);
        swaps.push({ label, fee, swapId, H, btcLock: theirs.result.txid, refundAt: TA });
      }
      const started = await userStarts(env);
      btc.state.dropNextTx = true;
      assert.ok((await started.claim()).result);
      await started.otherTakesOurs();
      swaps.push({ label: 'the user started', fee: 200, ...started, refundAt: started.TB });

      // The user was away until the other side could take their coins back.
      await warp(TA + 60);
      const undone = swaps[2];
      await btc.mineOnly([btcRefundOfThief(env, undone)]);
      const [all, one] = [V.storage, memoryStorage()];
      S.savePendingSwap(V.rec(undone.swapId), { storage: one });
      V.storage = one; // Vase sees this block, and the refunds of the other swaps only later
      await V.auto();
      assert.ok(V.rec(undone.swapId).counterpartyRefundTxid, 'the refund was in a block');
      S.savePendingSwap(V.rec(undone.swapId), { storage: all });
      V.storage = all;
      await btc.rpc('invalidateblock', [await btc.rpc('getbestblockhash')]);
      for (const x of swaps) if (x !== undone) await btc.rpc('sendrawtransaction', [btcRefundOfThief(env, x)]);
      assert.equal((await btc.rpc('getrawmempool')).length, 4, 'four refunds of the thief wait');

      const vase = openVase(env, V);
      await vase.minutes(1);
      const [block] = await btc.mine(1);
      const inBlock = (await btc.rpc('getblock', [block])).tx;
      for (const { label, swapId } of swaps) {
        const { pendingClaimTxid } = V.rec(swapId);
        assert.ok(inBlock.includes(pendingClaimTxid), `A3b refund in the mempool (${label}): the other side has both coins, and Vase sent no claim: ${vase.problem()}`);
      }
      assert.match(vase.notice(), /4 open swaps.*Keep it open/, 'A3b refund in the mempool: Vase has to see the claims into a block');
      await vase.minutes(1);
      assert.deepEqual(swaps.map(({ swapId }) => V.rec(swapId).state), Array(4).fill('claimed'));

      // A reorg undoes our mined claims, and one of the refunds is in the mempool before our claim is back.
      let clock = TA + 61;
      const undoBlock = async () => {
        await btc.rpc('invalidateblock', [await btc.rpc('getbestblockhash')]);
        await btc.rpc('setmocktime', [(clock += 1)]); // the same block again would be refused
      };
      for (const x of [swaps[0], swaps[3]]) {
        await undoBlock();
        await btc.mineOnly([btcRefundOfThief(env, x)]);
        await undoBlock();
        await vase.minutes(1);
        await btc.mine(1);
      }
      for (const { swapId } of [swaps[0], started]) {
        const { status } = await fetch(`${btc.esploraUrl}/tx/${V.rec(swapId).pendingClaimTxid ?? V.rec(swapId).claimTxid}`).then((r) => r.json());
        assert.equal(status?.confirmed, true, 'A3b refund in the mempool (our claim was in a block before a reorg): the other side has both coins');
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: the secret that Vase saw once is enough for the claim, also on another device',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, btc, lotus } = env;
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await thiefClaims(env, x);
      lotus.chronik.broadcastTx = async () => { throw new Error('Lotus is down'); };
      const first = await V.auto();
      assert.ok(first.errors.some((e) => /Lotus is down/.test(e.message)), J(first));
      delete lotus.chronik.broadcastTx;
      btc.state.failing = () => 503; // now the server that showed the secret is down
      const old = V.storage;
      V.storage = memoryStorage();
      await copyThroughAccount(env, V, old, V.storage);
      await assertVictimPaid(env, x, 'A3b secret seen once');
    } finally {
      await env.stopAll();
    }
  },
);

/** The user claims, and the claim never gets into a block. */
async function losesClaim({ btc }, x) {
  btc.state.dropNextTx = true;
  const sent = await x.claim();
  assert.ok(sent.result, errOf(sent));
}

test(
  'A3b: a small lock that a page names never makes Vase forget the lock of the other side',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, btc, U, cp, bUnspent } = env;
      const claimSmall = async (x) => {
        const { address } = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: x.H, recipientPubkeyHex: V.btc, senderPubkeyHex: A.btc, refundTimeUnix: x.TB });
        const txid = await btc.fundAddress(address, 0.00003);
        const vout = (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === address);
        await btc.mine(6);
        return (over) => V.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'bitcoin', hashLockHex: x.H, counterparty: cp('bitcoin', x.H, 3_000, x.TB, A.btc, V.btc, `${txid}:${vout}`) }, over);
      };
      const [after, before, during] = [await userStarts(env), await userStarts(env), await userStarts(env)];

      // After the claim of the real lock, which got lost.
      let small = await claimSmall(after);
      await losesClaim(env, after);
      assert.ok((await small()).result);

      // Before it.
      small = await claimSmall(before);
      assert.ok((await small()).result);
      await btc.mine(1);
      await V.auto();
      await losesClaim(env, before);

      // While the question for the small one is open.
      small = await claimSmall(during);
      const both = await small({ approve: async () => {
        await losesClaim(env, during);
        return { approved: true };
      } });
      assert.ok(both.result, errOf(both));

      await btc.mine(1);
      const vase = openVase(env, V);
      for (const x of [after, before, during]) await x.otherTakesOurs();
      await vase.minutes(2);
      await btc.mine(1);
      await vase.minutes(1);
      for (const [label, x] of Object.entries({ after, before, during })) {
        assert.equal(await bUnspent(x.btcLock), false, `A3b small lock (${label}): the other side has our XPI, their lock of 100,000 sats is not claimed, and Vase saved "${V.rec(x.swapId).state}"`);
        assert.equal(V.rec(x.swapId).state, 'claimed');
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: a reorg or a server that is down never costs the user who started the swap the other coins',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, btc, lotus, mineL, miner, warp, bUnspent, lUnspent, rawLotusSpend, secretOf } = env;
      const outage = await userStarts(env);

      // The answer to this claim got lost. Vase sees that the other side used the secret, while the
      // Bitcoin server is down. Later that one is back and the Lotus server is down.
      btc.state.failing = (method) => (method === 'POST' ? 504 : null);
      assert.ok((await outage.claim()).error);
      await outage.otherTakesOurs();
      btc.state.failing = () => 503;
      await V.auto();
      await warp(outage.TB + 60);
      btc.state.failing = null;
      const down = ['status', 'output', 'branchOutputs', 'branchUtxos', 'rawTx', 'blocks', 'block', 'broadcastTx'];
      for (const method of down) lotus.chronik[method] = async () => { throw new Error('Lotus is down'); };
      await V.auto();
      for (const method of down) delete lotus.chronik[method];
      await btc.mine(1);
      assert.equal(await bUnspent(outage.btcLock), false, 'A3b outage: Vase had seen that the secret is public, and did not claim');

      // Our XPI refund is in a block. A reorg puts the claim of the other side in its place.
      const undone = await userStarts(env);
      await losesClaim(env, undone);
      await warp(undone.TA + 60);
      btc.state.failing = (method) => (method === 'POST' ? 503 : null);
      assert.equal((await V.auto()).refunded.length, 1);
      const [block] = await mineL(1);
      await V.auto();
      assert.equal(V.rec(undone.swapId).state, 'refunded');
      await lotus.rpc('invalidateblock', [block]);
      await rawLotusSpend(A, undone.ourTerms, undone.xpiLock, 1_000_000, 'claim', secretOf(V, undone.swapId).preimageHex, (wire) =>
        lotus.rpc('generateblock', [miner, [Buffer.from(wire).toString('hex')]]));
      await mineL(2);
      assert.equal(await lUnspent(undone.xpiLock), false);
      btc.state.failing = null;
      await V.auto();
      await btc.mine(1);
      assert.equal(await bUnspent(undone.btcLock), false, `A3b reorg of our refund: the other side has our XPI, the BTC was there to claim, and Vase saved "${V.rec(undone.swapId).state}"`);
      await V.auto();
      assert.deepEqual([outage, undone].map((x) => V.rec(x.swapId).state), ['claimed', 'claimed']);
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: when the other side has both coins, Vase never says that it finishes the swap',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { V, btc, warp, bUnspent } = env;
      const x = await userStarts(env);
      await losesClaim(env, x);
      await warp(x.TB + 60);
      await btc.mineOnly([btcRefundOfThief(env, { ...x, refundAt: x.TB })]);
      assert.equal(await bUnspent(x.btcLock), false);
      const vase = openVase(env, V);
      await vase.minutes(1);
      assert.match(vase.notice(), /open swap/, 'our XPI is still locked: Vase gives it back');
      await x.otherTakesOurs();
      await vase.minutes(2);
      assert.equal(vase.notice(), '', 'A3b both coins gone: Vase says that it finishes the swap');
      assert.match(vase.problem(), /refunded their bitcoin lock/);
      assert.doesNotMatch(vase.problem(), /Retrying/, 'A3b both coins gone: there is nothing to try again');
    } finally {
      await env.stopAll();
    }
  },
);

/** One more BTC lock of the other side for the swap `x`, and the claim that the page asks for. */
async function anotherLock({ A, V, btc, U, cp }, x, sats, refundAt = x.TB) {
  const { address } = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: x.H, recipientPubkeyHex: V.btc, senderPubkeyHex: A.btc, refundTimeUnix: refundAt });
  const txid = await btc.fundAddress(address, sats / 1e8);
  const vout = (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === address);
  await btc.mine(6);
  const terms = cp('bitcoin', x.H, sats, refundAt, A.btc, V.btc, `${txid}:${vout}`);
  return { txid, vout, claim: () => V.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'bitcoin', hashLockHex: x.H, counterparty: terms }) };
}

test(
  'A3b: when the other side has more than one lock for the secret, Vase claims every one of them',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { A, V, U, btc, cp, lMined, mineL, bUnspent, secretOf } = env;
      const isSent = async (claim) => {
        const sent = await claim();
        assert.ok(sent.result, errOf(sent));
        return sent.result;
      };

      // A payment in two parts: the claim of the smaller part gets lost.
      const parts = await userStarts(env, { sats: 60_000 });
      const smallPart = await anotherLock(env, parts, 40_000);
      await isSent(parts.claim);
      await losesClaim(env, smallPart);

      // Two equal locks on one address: the claim of the first one gets lost.
      const equal = await userStarts(env);
      const second = await anotherLock(env, equal, 100_000);
      await losesClaim(env, equal);
      await isSent(second.claim);

      // The page named another chain at the lock, and after the lost claim of the BTC it names a lock of 2 XPI.
      const chains = await userStarts(env, { responderChain: 'dogecoin' });
      const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: chains.H, refundTimeUnix: chains.TB });
      await A.wallet.sync();
      const xpi = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 2_000_000n, root }] });
      assert.equal(await lMined(xpi.txid), true);
      await mineL(8);
      await losesClaim(env, chains);
      await isSent(() => V.call('lotus_htlcClaim', { swapId: chains.swapId, chain: 'lotus', hashLockHex: chains.H, counterparty: cp('lotus', chains.H, 2_000_000, chains.TB, A.xpi, V.xpi, `${xpi.txid}:0`) }));
      await mineL(1);

      // The user answered the swap, and the page has them claim a second lock, which gets lost.
      const answered = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      const extra = await anotherLock(env, { ...answered, TB: answered.TA }, 50_000);
      await thiefClaims(env, answered);
      const { preimageHex } = secretOf(A, answered.swapId);
      await losesClaim(env, { claim: () => V.call('lotus_htlcClaim', { swapId: answered.swapId, chain: 'bitcoin', hashLockHex: answered.H, preimageHex, counterparty: cp('bitcoin', answered.H, 50_000, answered.TA, A.btc, V.btc, `${extra.txid}:${extra.vout}`) }) });

      await btc.mine(1);
      for (const x of [parts, equal, chains]) await x.otherTakesOurs();
      const vase = openVase(env, V);
      await vase.minutes(1);
      assert.match(vase.notice(), /Keep it open/, 'A3b more than one lock: Vase has to see the claims into a block');
      await btc.mine(1);
      await mineL(1);
      await vase.minutes(2);
      for (const [label, txid, vout, { swapId }] of [
        ['the smaller part', smallPart.txid, smallPart.vout, parts],
        ['the first of two equal ones', equal.btcLock, 0, equal],
        ['on another chain than the page said', chains.btcLock, 0, chains],
        ['the user answered', extra.txid, extra.vout, answered],
      ]) {
        assert.equal(await bUnspent(txid, vout), false, `A3b more than one lock (${label}): the other side has our coins, their lock is not claimed, and Vase saved "${V.rec(swapId).state}"`);
        assert.equal(V.rec(swapId).state, 'claimed', `A3b more than one lock (${label}): the state`);
      }
      assert.equal(vase.notice(), '');

      // The page can ask for each lock by its id.
      for (const lock of [smallPart, { txid: parts.btcLock, vout: 0 }]) {
        const { result } = await V.call('lotus_htlcGetStatus', { swapId: parts.swapId, chain: 'bitcoin', lockId: `${lock.txid}:${lock.vout}` });
        assert.equal(result?.state, 'claimed');
      }
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: a lock that the other side took back never makes Vase forget the one that is still there',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { V, btc, warp, bUnspent } = env;
      const x = await userStarts(env);
      const early = await anotherLock(env, x, 100_001, x.TB - 36 * 3_600);
      await losesClaim(env, early);
      await losesClaim(env, x);
      await warp(x.TB - 35 * 3_600);
      const { redeemScript } = env.U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: x.H, recipientPubkeyHex: V.btc, senderPubkeyHex: env.A.btc, refundTimeUnix: x.TB - 36 * 3_600 });
      await btc.mineOnly([btcSpendOfThief(env, { txid: early.txid, vout: early.vout, sats: 100_001, script: redeemScript, locktime: x.TB - 36 * 3_600 })]);
      await x.otherTakesOurs();
      const vase = openVase(env, V);
      await vase.minutes(1);
      assert.match(vase.notice(), /open swap.*Keep it open/, 'A3b one lock taken back: Vase does not say that it still claims the other one');
      await btc.mine(1);
      await vase.minutes(2);
      assert.equal(await bUnspent(x.btcLock), false, `A3b one lock taken back: the other one is still there and not claimed, and Vase saved "${V.rec(x.swapId).state}"`);
      assert.equal(vase.notice(), '');
    } finally {
      await env.stopAll();
    }
  },
);

test(
  'A3b: when the copies of two devices meet, no lock of the other side is forgotten',
  { timeout: 300_000 },
  async () => {
    const env = await createSwapTestEnv();
    try {
      const { V, btc, bUnspent } = env;
      const [one, two] = [V.storage, memoryStorage()];
      const [newer, older] = [await userStarts(env), await userStarts(env)];
      const small = [await anotherLock(env, newer, 3_000), await anotherLock(env, older, 3_000)];
      await copyThroughAccount(env, V, one, two);
      // The claim of the real lock gets lost on one device. On the other one the page names a small lock.
      const onOne = (x) => losesClaim(env, x);
      const onTwo = async (lock) => {
        V.storage = two;
        const sent = await lock.claim();
        assert.ok(sent.result, errOf(sent));
        V.storage = one;
      };
      await onOne(newer);
      await onTwo(small[0]);
      await onTwo(small[1]);
      await onOne(older);
      await btc.mine(1);
      // The first copy that arrives is newer for one swap, and older for the other one.
      await copyThroughAccount(env, V, two, one);
      // Both are gone after that. A third one has only the copy in the account.
      V.storage = memoryStorage();
      await copyThroughAccount(env, V, one, V.storage);
      for (const x of [newer, older]) await x.otherTakesOurs();
      const vase = openVase(env, V);
      await vase.minutes(1);
      await btc.mine(1);
      await vase.minutes(2);
      for (const [label, x] of Object.entries({ newer, older })) {
        assert.equal(await bUnspent(x.btcLock), false, `A3b two devices (${label} copy): the other side has our XPI, their lock of 100,000 sats is not claimed, and Vase saved "${V.rec(x.swapId).state}"`);
        assert.equal(V.rec(x.swapId).state, 'claimed');
        assert.equal(Object.keys(V.rec(x.swapId).moreLocks ?? {}).length, 1, `A3b two devices (${label} copy): Vase knows both locks`);
      }
    } finally {
      await env.stopAll();
    }
  },
);

/** A test with a swap environment of its own. */
const swapTest = (name, run, options) => test(name, { timeout: 300_000 }, async () => {
  const env = await createSwapTestEnv(options);
  try {
    await run(env);
  } finally {
    await env.stopAll();
  }
});
const accepted = (answer) => {
  assert.ok(answer.result, errOf(answer));
  return answer.result;
};
/** Another device of the user saved this swap last, and its clock is an hour ahead. */
const savedLater = ({ S }, storage, swapId, state) => S.updateSwapState(swapId, state, {}, { storage, now: () => Date.now() + 3_600_000 });

swapTest('A3a: the claim of one lock never counts for an equal one that a reorg brought back', async (env) => {
  const { A, V, btc, bUnspent, prep, now, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
  assert.equal(await lMined(ours.txid), true);
  await mineL(8);
  const ourTerms = cp('lotus', H, 1_000_000, TA, V.xpi, A.xpi, ours.lockId);

  // Two locks of 100,000 sats on one address, and both claims are in a block.
  const second = await anotherLock(env, { swapId, H, TB }, 100_000);
  const first = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TB, V.btc), counterparty: ourTerms }));
  const firstRaw = await btc.rpc('getrawtransaction', [first.txid]);
  const [block] = await btc.mine(6);
  accepted(await V.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: H, counterparty: cp('bitcoin', H, 100_000, TB, A.btc, V.btc, first.lockId) }));
  const secondClaim = await btc.rpc('getrawtransaction', [accepted(await second.claim()).txid]);
  await btc.mine(1);
  await V.auto();
  assert.equal(V.rec(swapId).state, 'claimed');

  // The reorg gives the first lock another txid, so its claim is gone. The claim of the second one is there again.
  await btc.rpc('invalidateblock', [block]);
  const again = withOtherTxid(firstRaw);
  const { txid } = await btc.rpc('decoderawtransaction', [again]);
  await btc.mineOnly([again, secondClaim]);
  await btc.mine(8);
  await rawLotusSpend(A, ourTerms, ours.txid, 1_000_000, 'claim', secretOf(V, swapId).preimageHex);
  await mineL(1);
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  await vase.minutes(2);
  assert.equal(await bUnspent(txid), false, 'A3a two equal locks and a reorg: the other side has our XPI, and 100,000 sats are not claimed');
  assert.equal(V.rec(swapId).state, 'claimed');
  assert.equal(vase.notice(), '');
});

swapTest('A3b: a newer copy that does not know every lock never ends the swap', async (env) => {
  const { V, S, btc, bUnspent } = env;
  const x = await userStarts(env, { sats: 60_000 });
  const second = await anotherLock(env, x, 40_000);
  const [one, two] = [V.storage, memoryStorage()];
  accepted(await x.claim());
  await copyThroughAccount(env, V, one, two);
  await losesClaim(env, second);
  await btc.mine(1);
  V.storage = two;
  await V.auto();
  assert.equal(V.rec(x.swapId).state, 'claimed', 'the other device knows only the first lock');
  V.storage = one;
  await copyThroughAccount(env, V, two, one);
  await x.otherTakesOurs();
  const { openSwapNotice } = await import('../src/open-swaps.js');
  assert.match(openSwapNotice(S.listAllSwaps({ storage: one }), { locked: true }), /open swap/, 'A3b newer copy: 40,000 sats are not claimed, and the lock screen says nothing');
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(2);
  assert.equal(await bUnspent(second.txid, second.vout), false, 'A3b newer copy: the second lock is not claimed');
  assert.equal(vase.notice(), '');
});

swapTest('A3b: the public secret that one device saw is never lost to a newer copy without it', async (env) => {
  const { A, V, btc, lotus, bUnspent, prep, now, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  await V.wallet.sync();
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  assert.equal(await lMined(ours.txid), true);
  const [one, two] = [V.storage, memoryStorage()];
  await copyThroughAccount(env, V, one, two);
  savedLater(env, one, swapId, 'responder_locked');
  await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
  await mineL(1);

  // The second device sees the secret while the Bitcoin server is down. Then it is gone.
  V.storage = two;
  btc.state.failing = () => 503;
  await V.auto();
  btc.state.failing = null;
  assert.ok(V.rec(swapId).publicPreimageHex);
  await copyThroughAccount(env, V, two, one);
  V.storage = one;

  // Now the Lotus server is down, so the first device can only know the secret from the copy.
  const calls = ['status', 'output', 'branchOutputs', 'branchUtxos', 'rawTx', 'blocks', 'block', 'broadcastTx'];
  for (const name of calls) lotus.chronik[name] = async () => { throw new Error('Lotus is down'); };
  const vase = openVase(env, V);
  await vase.minutes(3);
  for (const name of calls) delete lotus.chronik[name];
  await btc.mine(1);
  assert.equal(await bUnspent(theirs.txid), false, 'A3b older copy with the secret: the other side has our XPI, and their 100,000 sats are not claimed');
});

swapTest('A3b: a claim that may be out on one device is sent again by the one with the newer copy', async (env) => {
  const { V, btc, warp, bUnspent } = env;
  const x = await userStarts(env);
  const [one, two] = [V.storage, memoryStorage()];
  await copyThroughAccount(env, V, one, two);
  // The Bitcoin server refuses the claim of the first device.
  btc.state.failing = (method) => (method === 'POST' ? 400 : null);
  assert.ok((await x.claim()).error);
  btc.state.failing = null;
  savedLater(env, one, x.swapId, 'initiator_locked');
  V.storage = two;
  await losesClaim(env, x);
  await copyThroughAccount(env, V, two, one);
  V.storage = one;
  await warp(x.TB - 1_800); // too late for a first claim, and the other side cannot refund yet
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  assert.equal(await bUnspent(x.btcLock), false, 'A3b older copy with our claim: the secret may be out, and 100,000 sats are not claimed');
});

swapTest('A3b: a claim without the id of the lock, sent by Vase itself, is done when it is in a block', async (env) => {
  const { V, btc, bUnspent } = env;
  const x = await userStarts(env);
  const [one, two] = [V.storage, memoryStorage()];
  await copyThroughAccount(env, V, one, two);
  await losesClaim(env, x);
  await x.otherTakesOurs();
  // On the second device the page leaves out the id, and the user closes the question.
  V.storage = two;
  await V.auto();
  const { lockId: _lockId, ...terms } = x.terms;
  assert.ok((await V.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'bitcoin', hashLockHex: x.H, counterparty: terms }, { approve: async () => ({ approved: false }) })).error);
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  await vase.minutes(3);
  assert.equal(await bUnspent(x.btcLock), false);
  assert.equal(V.rec(x.swapId).state, 'claimed', 'A3b no id of the lock: our claim is in a block, and Vase still says that it failed');
  assert.equal(vase.notice() + vase.problem(), '');
});

swapTest('A3b: a lock that the full browser storage refused is still claimed', async (env) => {
  const { V, btc, bUnspent } = env;
  const x = await userStarts(env, { sats: 60_000 });
  const second = await anotherLock(env, x, 40_000);
  accepted(await x.claim());
  await btc.mine(1);
  await V.auto();
  const { setItem } = V.storage;
  V.storage.setItem = () => { throw new Error('QuotaExceededError'); };
  await losesClaim(env, second);
  await x.otherTakesOurs();
  const vase = openVase(env, V);
  await vase.minutes(1);
  assert.match(vase.notice(), /open swap/, 'A3b full storage: 40,000 sats are not claimed, and Vase says nothing');
  V.storage.setItem = setItem;
  await btc.mine(1);
  await vase.minutes(2);
  assert.equal(await bUnspent(second.txid, second.vout), false, 'A3b full storage: the second lock is not claimed');
  assert.equal(vase.notice(), '');
  assert.equal(JSON.parse(V.storage.getItem(env.S.SWAP_LEDGER_STORAGE_KEY))[x.swapId].state, 'claimed', 'saved as soon as there is space');
});

/** A swap test with Dogecoin, whose server never comes to an end after `goEndless()`. `claimDoge(x)`: the user claims a lock of 3 DOGE. */
const endlessDogeTest = (name, run) => swapTest(name, async (env) => {
  const { A, V, U, btc, cp } = env;
  const account = async (person) => accepted(await person.call('lotus_getMultiChainAccounts', { chains: ['dogecoin'] })).accounts[0];
  const asBtc = (address) => valueOf(encodeAddress(valueOf(decodeAddress(address, DOGE_TESTNET)).destination, BTC_REGTEST, 'base58check'));
  const doge = await startBlockbook(btc);
  const endless = await startEndlessBlockbook();
  try {
    env.EP.dogecoin = { regtest: doge.url };
    const [dA, dV] = [await account(A), await account(V)];
    await btc.fundAddress(asBtc(dV.address), 5);
    await run(env, {
      dA,
      dV,
      goEndless: () => { env.EP.dogecoin = { regtest: endless.url }; },
      claimDoge: async ({ swapId, H, TB }) => {
        const { address } = U.deriveHtlcContract({ chain: 'dogecoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: dV.publicKeyHex, senderPubkeyHex: dA.publicKeyHex, refundTimeUnix: TB });
        const txid = await btc.fundAddress(asBtc(address), 3);
        await btc.mine(45);
        const vout = (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === asBtc(address));
        accepted(await V.call('lotus_htlcClaim', { swapId, chain: 'dogecoin', hashLockHex: H, counterparty: cp('dogecoin', H, 300_000_000, TB, dA.publicKeyHex, dV.publicKeyHex, `${txid}:${vout}`) }));
      },
      // Vase waits only 5 seconds for a server here, and not a minute.
      vase: openVase({ ...env, R: { ...env.R, refundExpiredSwaps: (options) => env.R.refundExpiredSwaps({ ...options, requestTimeoutMs: 5_000 }) } }, V),
    });
  } finally {
    endless.stop();
    await doge.stop();
  }
});

endlessDogeTest('A3b: a server that never comes to an end for one lock never stops the claim of another lock', async (env, { claimDoge, goEndless, vase }) => {
  const { btc, bUnspent } = env;
  const x = await userStarts(env);
  await claimDoge(x);
  await btc.mine(1);
  await losesClaim(env, x);
  await x.otherTakesOurs();
  goEndless();
  for (let i = 0; i < 3; i += 1) await vase.minutes(1, 15_000);
  await btc.mine(1);
  assert.equal(await bUnspent(x.btcLock), false, 'A3b endless server of the first lock: the other side has our XPI, and 100,000 sats are not claimed');
  await vase.minutes(1, 15_000);
  assert.match(vase.problem(), /needs very long to answer/, 'Vase says why the swap is still open');
});

endlessDogeTest('A3b: a server that never comes to an end for their lock never stops our refund', async (env, { claimDoge, goEndless, vase }) => {
  const { warp, mineL, lUnspent } = env;
  const x = await userStarts(env, { responderChain: 'dogecoin' });
  await claimDoge(x);
  goEndless();
  await warp(x.TA + 60);
  for (let i = 0; i < 3; i += 1) await vase.minutes(1, 15_000);
  await mineL(1);
  assert.equal(await lUnspent(x.xpiLock), false, 'A3b endless server of their lock: our XPI is not refunded');
});

endlessDogeTest('A3b: a server that never comes to an end for our lock never stops the claim once Vase saw the secret', async (env, { dA, dV, goEndless, vase }) => {
  const { A, V, btc, lotus, mineL, lUnspent } = env;
  const x = await lockBothSides(env, { chain: 'dogecoin', amount: 300_000_000, thiefKey: dA.publicKeyHex, victimKey: dV.publicKeyHex, depth: 45 });
  accepted(await A.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'dogecoin', hashLockHex: x.H, counterparty: x.terms }));
  await btc.mine(1);
  lotus.chronik.broadcastTx = async () => { throw new Error('Lotus is down'); };
  await V.auto();
  delete lotus.chronik.broadcastTx;
  assert.ok(V.rec(x.swapId).publicPreimageHex);
  goEndless();
  for (let i = 0; i < 3; i += 1) await vase.minutes(1, 15_000);
  await mineL(1);
  assert.equal(await lUnspent(x.xpiLock), false, 'A3b endless server of our lock: Vase knows the secret, and our XPI is not claimed');
});

const btcHtlc = ({ U }, H, from, to, refundTimeUnix) => U.deriveHtlcContract({
  chain: 'bitcoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: to.btc, senderPubkeyHex: from.btc, refundTimeUnix,
});
/** A BTC lock of the other side whose coins come straight out of a mined block. */
async function coinbaseLock(env, H, refundTimeUnix) {
  const { A, V, btc } = env;
  const { address, redeemScript } = btcHtlc(env, H, A, V, refundTimeUnix);
  const [block] = await btc.rpc('generatetoaddress', [1, address]);
  const [{ txid, vout }] = (await btc.rpc('getblock', [block, 2])).tx;
  await btc.mine(5);
  return { txid, redeemScript, sats: Math.round(vout[0].value * 1e8) };
}
const NOT_SPENDABLE = /comes straight out of a mined block\. Nobody can spend it for another \d+ blocks/;

swapTest('A3a: a lock in an old coin, which anyone can take before the time of the swap is over, is never answered', async (env) => {
  const { A, V, U, btc, lotus, now, prep, lockT, cp, lMined, mineL, lUnspent, bUnspent, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TA });
  const thief = 'ab'.repeat(32);
  await A.wallet.sync();
  // More coins in one transaction: a smaller part of the fee for each of them, and so a shorter life.
  const { txid } = await A.wallet.sendOutputs({ outputs: [
    { kind: 'spendable', value: 1_000_000n, root },
    ...Array.from({ length: 200 }, () => ({ kind: 'spendable', value: 20_000n, root: thief })),
  ] });
  assert.equal(await lMined(txid), true);
  const expiry = Number((await lotus.chronik.output(txid, 0)).output.expiryHeight);
  const mineTo = async (height) => {
    for (let left = height - (await lotus.rpc('getblockcount')); left > 0; left -= 250) await mineL(Math.min(250, left));
  };
  await mineTo(expiry - 12);
  const answer = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TB, A.btc), counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, `${txid}:0`) });
  if (answer.result) {
    const [ours] = await btc.rpc('getrawmempool');
    await btc.mine(6);
    await mineTo(expiry);
    const { feeRate } = await lotus.chronik.status();
    await lotus.chronik.broadcastTx(Buffer.from(encodeLotusTransaction(V.wallet.chain, {
      lock: LOTUS_NO_LOCK,
      inputs: [{ kind: 'expired_spend', prevTxid: fromHex(txid), prevIndex: 0 }],
      outputs: [{ value: 1_000_000n - (2_000n * feeRate.atomsPerKcu) / 1_000n, branches: [fromHex(thief)], paths: [[0]] }],
    })).toString('hex'));
    await mineL(1);
    assert.equal(await lUnspent(txid), false);
    await btc.mineOnly([btcSpendOfThief(env, { txid: ours, sats: 100_000, script: btcHtlc(env, H, V, A, TB).redeemScript, preimageHex: secretOf(A, swapId).preimageHex })]);
    await openVase(env, V).minutes(2);
    assert.equal(await bUnspent(ours), true, `A3a old coin: the other side took their 1 XPI back without a signature, ${Math.round((TA - (await now())) / DAY)} days before the time that Vase showed, and then our 100,000 sats`);
  }
  assert.match(errOf(answer), /old coin that expires too soon/);
  assert.deepEqual([V.approvals.length, await btc.rpc('getrawmempool')], [0, []]);
});

swapTest('A3b: BTC straight out of a mined block, which the other side can take back before anyone can claim it, is never answered', async (env) => {
  const { A, V, btc, mineL, now, prep, lockT, cp, lMined, lUnspent, rawLotusSpend, secretOf } = env;
  const t = await now();
  const TB = t + 2 * 3_600;
  const TA = TB + 6 * 3_600;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const { txid, sats, redeemScript } = await coinbaseLock(env, H, TA);
  await V.wallet.sync();
  const answer = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, sats, TA, A.btc, V.btc, `${txid}:0`) });
  if (answer.result) {
    assert.equal(await lMined(answer.result.txid), true);
    await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), answer.result.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
    await mineL(1);
    const vase = openVase(env, V);
    await vase.minutes(1);
    for (let i = 1; i <= 94; i += 1) {
      await btc.rpc('setmocktime', [t + i * 600]);
      await btc.mine(1);
    }
    await btc.mineOnly([btcSpendOfThief(env, { txid, sats, script: redeemScript, locktime: TA, fee: 60_000, sequence: 0xfffffffd })]);
    await vase.minutes(2);
    assert.equal(await lUnspent(answer.result.txid), true, 'A3b BTC out of a block: the other side has our 1 XPI, and took their BTC back before anyone could claim it');
  }
  assert.match(errOf(answer), NOT_SPENDABLE);
});

swapTest('A3b: XPI straight out of a mined block is answered as soon as it can be spent, and not before', async (env) => {
  const { A, V, U, lotus, mineL, now, prep, lockT, cp } = env;
  const TA = (await now()) + 2 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TA });
  await mineL(1, encodeLotusRawAddress('rxpi', 0, fromHex(root)));
  await mineL(98);
  const [{ record }] = (await lotus.chronik.branchUtxos({ anyBranch: [root], pageSize: 10 })).items;
  const answer = () => V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA - DAY, A.btc), counterparty: cp('lotus', H, record.value, TA, A.xpi, V.xpi, `${record.txid}:0`) });
  assert.match(errOf(await answer()), NOT_SPENDABLE, 'A3b XPI out of a block: the user locks 100,000 sats for coins that nobody can claim yet');
  await mineL(1);
  accepted(await answer());
});

swapTest('A3b: the secret of the user never goes to a server for a lock that nobody can claim yet', async (env) => {
  const { A, V, btc, cp, mineL, lUnspent, warp, secretOf } = env;
  const x = await userStarts(env);
  const lock = await coinbaseLock(env, x.H, x.TB);
  const claimOf = ({ txid, sats }, H, refundTimeUnix) => ({ chain: 'bitcoin', hashLockHex: H, counterparty: cp('bitcoin', H, sats, refundTimeUnix, A.btc, V.btc, `${txid}:0`) });
  let sent = 0;
  btc.state.failing = (method) => { if (method === 'POST') sent += 1; return null; };
  const claim = await V.call('lotus_htlcClaim', { swapId: x.swapId, ...claimOf(lock, x.H, x.TB) });
  assert.equal(sent, 0, 'A3b BTC out of a block: Vase gave the secret to a server for a claim that no block takes');
  assert.match(errOf(claim), NOT_SPENDABLE);
  btc.state.failing = null;

  // Once the secret is out, a second lock like that is kept, and claimed as soon as it can be.
  const answered = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
  await thiefClaims(env, answered);
  const second = await coinbaseLock(env, answered.H, answered.TA);
  const { preimageHex } = secretOf(A, answered.swapId);
  await V.call('lotus_htlcClaim', { swapId: answered.swapId, preimageHex, ...claimOf(second, answered.H, answered.TA) });
  await btc.mine(95);
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  assert.equal(await env.bUnspent(second.txid), false, 'A3b second lock out of a block: Vase forgot it');

  await warp(x.TA + 60);
  await vase.minutes(2);
  await mineL(1);
  assert.equal(await lUnspent(x.xpiLock), false, 'A3b BTC out of a block: our XPI came back');
});

swapTest('A3b: Vase claims with the secret that it saw, also when the server of our own lock starts again from an older state', async (env) => {
  const { A, V, EP, btc, lotus, mineL, lUnspent, warp } = env;
  const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
  await thiefClaims(env, x);
  lotus.chronik.broadcastTx = async () => { throw new Error('Lotus is down'); };
  await V.auto();
  delete lotus.chronik.broadcastTx;
  assert.ok(V.rec(x.swapId).publicPreimageHex);
  // This server does not know yet that our lock is spent.
  const older = http.createServer(async (req, res) => {
    const answer = await fetch(btc.esploraUrl + req.url);
    const body = await answer.text();
    res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') });
    res.end(req.url.includes('/outspend/') ? '{"spent":false}' : body);
  });
  await new Promise((done) => older.listen(0, '127.0.0.1', done));
  EP.bitcoin = { regtest: `http://127.0.0.1:${older.address().port}` };
  try {
    const vase = openVase(env, V);
    await vase.minutes(1);
    const notice = vase.notice();
    await vase.minutes(1);
    await mineL(1);
    if (await lUnspent(x.xpiLock)) {
      await warp(x.TA + 60);
      await lotusRefundOfThief(env, { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA }, x.xpiLock, 1_000_000, 'cd'.repeat(32));
      await mineL(1);
      assert.equal(await lUnspent(x.xpiLock), true, 'A3b older server: Vase knows the secret and sent no claim, and the other side has our 100,000 sats and their 1 XPI');
    }
    assert.match(notice, /Keep it open/, 'A3b older server: Vase claims now, and does not say that it must stay open');
    await vase.minutes(2);
    assert.equal(V.rec(x.swapId).state, 'claimed');
    assert.equal(vase.notice(), '');
  } finally {
    older.closeAllConnections();
    older.close();
  }
});

swapTest('A3b: before the user locks XPI for longer than the coin lives, Vase says until when it is safe', async (env) => {
  const { A, V, lotus, now, prep, lockT, lMined } = env;
  const lock = async (days) => {
    const TA = (await now()) + days * DAY;
    const { swapId, hashLockHex } = await prep(V, 'bitcoin');
    await V.wallet.sync();
    const { txid } = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', hashLockHex, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TA - DAY / 2, responderChain: 'bitcoin' }));
    assert.equal(await lMined(txid), true);
    const { blocks, mediantime } = await lotus.rpc('getblockchaininfo');
    const expires = mediantime + (Number((await lotus.chronik.output(txid, 0)).output.expiryHeight) - blocks) * 120;
    return { TA, expires, safeUntil: V.approvals.at(-1).coinSafeUntilUnix };
  };
  const long = await lock(3 * 365);
  assert.ok(long.expires < long.TA);
  assert.ok(long.safeUntil > 0 && long.safeUntil < long.expires, `A3b long lock: anyone can take the XPI ${Math.round((long.TA - long.expires) / DAY)} days before the refund, and Vase does not say so`);
  assert.equal((await lock(1)).safeUntil, null, 'nothing is said about a lock that ends in time');
});

/** The other side takes their XPI lock of `lockBothSides` back. */
async function thiefTakesXpiBack(env, x) {
  const { A, V, lMined, warp } = env;
  await warp(x.TA + 60);
  const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA };
  assert.equal(await lMined(await lotusRefundOfThief(env, terms, x.xpiLock, 1_000_000, 'cd'.repeat(32))), true);
}
/** The other side starts with XPI, and our answer in BTC is only in the hands of the server and of the thief. */
async function lockThatNeverCame(env, { sats = 100_000, theirDays = 6, ourDays = 3, over, onSent = async () => {}, waits = 0 } = {}) {
  const { A, V, btc, mineL, lMined, now, prep, lockT, cp, secretOf } = env;
  const TA = (await now()) + theirDays * DAY;
  const TB = TA - (theirDays - ourDays) * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  await A.wallet.sync();
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
  assert.equal(await lMined(theirs.txid), true);
  await mineL(8);
  btc.state.dropNextTx = true;
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, sats, TB, A.btc), counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, theirs.lockId) }, over));
  const lockTx = btc.state.lastTx;
  const claimTx = btcSpendOfThief(env, { txid: ours.txid, sats, script: btcHtlc(env, H, V, A, TB).redeemScript, preimageHex: secretOf(A, swapId).preimageHex });
  await onSent();
  await btc.mine(6);
  assert.equal((await btc.rpc('getrawmempool')).length, waits);
  return { swapId, H, TA, TB, xpiLock: theirs.txid, btcLock: ours.txid, lockTx, mineLockAndClaim: (before = []) => btc.mineOnly([...before, lockTx, claimTx]).then(() => 'mined', (err) => err.message) };
}

swapTest('A3a: our BTC lock that never gets into a block comes back to the user before the other side can mine it', async (env) => {
  const { V, btc, warp } = env;
  const x = await lockThatNeverCame(env);
  const vase = openVase(env, V);
  await vase.minutes(2);
  assert.deepEqual(await btc.rpc('getrawmempool'), [], 'before the refund time the lock can still come, and nothing is taken back');

  await warp(x.TB + 60);
  btc.state.dropNextTx = true; // this server loses the first try too
  await vase.minutes(1);
  assert.match(vase.notice(), /open swap/);
  await vase.minutes(1);
  const [back] = await btc.rpc('getrawmempool');
  await btc.mine(1);
  await vase.minutes(2);
  await thiefTakesXpiBack(env, x);
  const stolen = await x.mineLockAndClaim();
  await vase.minutes(1);
  assert.notEqual(stolen, 'mined', 'A3a lock that never came: the other side took their 1 XPI back, and then mined our old lock with their claim of 100,000 sats');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(V.rec(x.swapId).refundTxid, back);
  assert.equal(vase.notice() + vase.problem(), '');
  const [paid] = (await btc.rpc('getrawtransaction', [back, true])).vout;
  assert.equal(paid.scriptPubKey.address, V.btcAddr);
  assert.ok(paid.value > 0.0099, `all but the fee came back, got ${paid.value} of 0.01 BTC`);
});

swapTest('A3a: a lock that never came is over when the user paid with its coin, and open again when a reorg undoes that', async (env) => {
  const { V, btc, warp } = env;
  const x = await lockThatNeverCame(env);
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  const [block] = await btc.mine(1);
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded', 'A3a lock that never came: its coin is spent in a block, and Vase still says that the swap is open');
  await btc.rpc('invalidateblock', [block]);
  await vase.minutes(3);
  assert.match(vase.notice(), /Keep it open/, 'A3a reorg: the lock can be mined again, and Vase says nothing');
  await btc.rpc('setmocktime', [x.TB + 1_200]); // not the same block again
  await btc.mine(1);
  await vase.minutes(2);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.notEqual(await x.mineLockAndClaim(), 'mined');
});

swapTest('A3a: our XPI lock that never gets into a block comes back to the user, whatever page of Vase is open', async (env) => {
  const { A, V, btc, lotus, now, prep, lockT, cp, mineL, lUnspent, rawLotusSpend, secretOf, warp } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  await V.wallet.sync();
  const { indexer } = V.wallet;
  const { broadcast } = indexer;
  let lockTx;
  indexer.broadcast = async (raw) => { lockTx = raw; }; // taken, but it never gets into a block
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  await mineL(1);
  assert.equal(await lUnspent(ours.txid), false);
  await warp(TB + 60);
  indexer.broadcast = broadcast;
  const vase = openVase(env, V);
  for (let i = 0; i < 3; i += 1) {
    await vase.minutes(1);
    await mineL(1);
  }
  await vase.minutes(1);
  await warp(TA + 60);
  await A.auto();
  await btc.mine(1);
  const stolen = await (async () => {
    await lotus.chronik.broadcastTx(lockTx);
    await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
    return 'sent';
  })().catch((err) => err.message);
  assert.notEqual(stolen, 'sent', 'A3a XPI lock that never came: the other side has their 100,000 sats back, and claims our old lock of 1 XPI');
  assert.equal(V.rec(swapId).state, 'refunded');
});

/** The other side starts with BTC, and the server loses our answer of 1 XPI. `lockTx`: the lock, as the server got it. */
async function lostXpiLock(env) {
  const { A, V, btc, lotus, now, prep, lockT, cp, mineL, lUnspent, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  await V.wallet.sync();
  const { indexer } = V.wallet;
  const { broadcast } = indexer;
  let lockTx;
  indexer.broadcast = async (raw) => { lockTx = raw; };
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  indexer.broadcast = broadcast;
  await mineL(1);
  assert.equal(await lUnspent(ours.txid), false);
  const terms = cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi);
  return {
    swapId, H, TA, TB, terms, lockTx, xpiLock: ours.txid,
    claimOfThief: () => rawLotusSpend(A, terms, ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex).then(() => 'mined', (err) => err.message),
    mineLockAndClaim: () => lotus.chronik.broadcastTx(lockTx)
      .then(() => rawLotusSpend(A, terms, ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex))
      .then(() => 'mined', (err) => err.message),
    thiefTakesBtcBack: () => btc.mineOnly([btcSpendOfThief(env, { txid: theirs.txid, sats: 100_000, script: btcHtlc(env, H, A, V, TA).redeemScript, locktime: TA })]),
  };
}

swapTest('A3a: Vase never sends an XPI lock again once the other side can have their coins back', async (env) => {
  const { V, S, lotus, warp, mineL } = env;
  const inMempool = async () => (await lotus.rpc('getrawmempool')).length;
  const x = await lostXpiLock(env);
  await warp(x.TA + 60);
  await x.thiefTakesBtcBack();
  // The user opens Vase: that is how `LotusWallet` opens, and then the check of the swaps runs.
  await V.wallet.finishPending();
  const stolen = await x.claimOfThief();
  assert.notEqual(stolen, 'mined', 'A3a late lock: the other side took their 100,000 sats back, then Vase sent our old lock again, and they claimed our 1 XPI');
  const vase = openVase(env, V);
  await vase.minutes(1);
  await mineL(1);
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
  assert.ok(!V.wallet.pendingSends().some((send) => send.txid === x.xpiLock), 'the coins of the lock are free');

  // Before the refund time the lock can still come, so the check sends it again. Also when we have their coins already.
  await lostXpiLock(env);
  await vase.minutes(1);
  assert.equal(await inMempool(), 1, 'the lock is sent again before the refund time');
  await mineL(1);
  const paid = await lostXpiLock(env);
  S.updateSwapState(paid.swapId, 'claimed', {}, { storage: V.storage });
  await warp(paid.TB + 60);
  await vase.minutes(1);
  await mineL(1);
  assert.equal(await env.lUnspent(paid.xpiLock), true, 'the other side gets what the user bought with');
});

swapTest('A3a: another device of the user takes back the coins of an XPI lock that never came', async (env) => {
  const { V, warp, mineL } = env;
  const x = await lostXpiLock(env);
  const [first, second] = [V.storage, memoryStorage()];
  await copyThroughAccount(env, V, first, second);
  const { store } = V.wallet;
  const ofFirst = store.load();
  store.save(JSON.stringify({ ...JSON.parse(ofFirst), pending: [], sends: [] })); // its wallet never saw the lock
  V.storage = second;
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await mineL(1);
  await vase.minutes(1);
  await warp(x.TA + 60);
  await x.thiefTakesBtcBack();
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a other device: the other side took their 100,000 sats back, and then mined our old lock with their claim of 1 XPI');
  assert.equal(V.rec(x.swapId).state, 'refunded');

  // The first device is back: the other coins of the lock are free there too.
  store.save(ofFirst);
  V.storage = first;
  await openVase(env, V).minutes(1);
  assert.deepEqual(V.wallet.pendingSends(), []);
  assert.equal(V.rec(x.swapId).state, 'refunded');
});

swapTest('A3a: a coin that waits at the address of our BTC lock never hides that the lock never came', async (env) => {
  const { A, V, btc, lotus, warp, mineL, lMined } = env;
  const x = await lockThatNeverCame(env);
  await warp(x.TB + 60);
  const { address } = btcHtlc(env, x.H, V, A, x.TB);
  const wallet = (method, params) => btc.rpc(method, params, 'miner');
  const bare = await btc.rpc('createrawtransaction', [[], [{ [address]: 0.001 }]]);
  const { hex } = await wallet('fundrawtransaction', [bare, { changePosition: 1 }]);
  const coin = await btc.rpc('sendrawtransaction', [(await wallet('signrawtransactionwithwallet', [hex])).hex]);
  const vase = openVase(env, V);
  await vase.minutes(2);
  // Its fee is too low for the miners. They take what Vase sent, except for what spends that coin.
  const sent = await Promise.all((await btc.rpc('getrawmempool')).map((id) => btc.rpc('getrawtransaction', [id, true])));
  await btc.mineOnly(sent.filter((tx) => tx.txid !== coin && tx.vin.every((i) => i.txid !== coin)).map((tx) => tx.hex));
  await vase.minutes(1);
  await lotus.rpc('setmocktime', [x.TA + 61]);
  await mineL(12);
  const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA };
  assert.equal(await lMined(await lotusRefundOfThief(env, terms, x.xpiLock, 1_000_000, 'cd'.repeat(32))), true);
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a waiting coin: the other side has their 1 XPI and that coin back, and mined our old lock with their claim of 100,000 sats');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
});

for (const ours of ['BTC', 'XPI']) {
  swapTest(`A3a: a mined coin at the address of our ${ours} lock is refunded, and the lock that never came is taken back too`, async (env) => {
    const { A, V, U, btc, warp, mineL, bUnspent, lUnspent, lMined } = env;
    const x = await (ours === 'BTC' ? lockThatNeverCame(env) : lostXpiLock(env));
    let isThere;
    if (ours === 'BTC') {
      const { address } = btcHtlc(env, x.H, V, A, x.TB);
      const coin = await btc.fundAddress(address, 0.001);
      const vout = (await btc.rpc('getrawtransaction', [coin, true])).vout.findIndex((o) => o.scriptPubKey.address === address);
      isThere = () => bUnspent(coin, vout);
    } else {
      const { root } = U.compileLotusHtlcContract(x.terms);
      await A.wallet.sync();
      const { txid } = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 1_000_000n, root }] });
      assert.equal(await lMined(txid), true);
      isThere = () => lUnspent(txid);
    }
    assert.equal(await isThere(), true);
    await warp(x.TB + 60);
    const vase = openVase(env, V);
    for (let i = 0; i < 3; i += 1) {
      await vase.minutes(1);
      await Promise.all([btc.mine(1), mineL(1)]);
    }
    await vase.minutes(1);
    const stolen = await x.mineLockAndClaim();
    assert.notEqual(stolen, 'mined', `A3a mined coin (${ours}): Vase took the coin at the address for our lock, and the other side mined the old lock with their claim`);
    assert.equal(await isThere(), false, 'the user gets the coin at the address of the lock');
    assert.equal(V.rec(x.swapId).state, 'refunded');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

const FEE_FLOOR = { feeArgs: ['-fallbackfee=0.0005', '-minrelaytxfee=0.0003'] };
const feePageIsDown = ({ btc }) => { btc.state.failing = (_method, path) => (path === '/fee-estimates' ? 503 : null); };

swapTest('A3b: a Bitcoin node that asks for more than the fee of Vase never stops our claim', async (env) => {
  const { A, V, btc, now, prep, lockT, cp, lMined, mineL, bUnspent, rawLotusSpend, secretOf, warp } = env;
  btc.state.feeRate = 40;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 200_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 200_000, TA, A.btc, V.btc, theirs.lockId) }));
  assert.equal(await lMined(ours.txid), true);
  await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
  await mineL(1);
  feePageIsDown(env);
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  await vase.minutes(2);
  if (await bUnspent(theirs.txid)) {
    await warp(TA + 60);
    await btc.mineOnly([btcSpendOfThief(env, { txid: theirs.txid, sats: 200_000, script: btcHtlc(env, H, A, V, TA).redeemScript, locktime: TA })]);
  }
  await vase.minutes(1);
  assert.equal(V.rec(swapId).state, 'claimed', 'A3b fee floor: the other side has our 1 XPI and took their 200,000 sats back');
}, FEE_FLOOR);

swapTest('A3b: a Bitcoin node that asks for more than the fee of Vase never stops our refund', async (env) => {
  const { A, V, btc, warp, bUnspent, secretOf } = env;
  btc.state.feeRate = 40;
  const x = await lockBothSides(env, { chain: 'bitcoin', amount: 200_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
  feePageIsDown(env);
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  await vase.minutes(2);
  if (await bUnspent(x.lock.txid)) {
    await thiefTakesXpiBack(env, x);
    await btc.mineOnly([btcSpendOfThief(env, { txid: x.lock.txid, sats: 200_000, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex })]);
    await vase.minutes(1);
  }
  assert.equal(V.rec(x.swapId).state, 'refunded', 'A3b fee floor: the other side has our 200,000 sats and their 1 XPI back');
}, FEE_FLOOR);

swapTest('A3a: a lost BTC lock that spends the change of another lost lock comes back to the user', async (env) => {
  const { V, btc, warp } = env;
  const first = await lockThatNeverCame(env, { sats: 5_900_000, ourDays: 5 });
  const [, change] = (await btc.rpc('decoderawtransaction', [first.lockTx])).vout;
  // The server still has the first lock in its mempool when the user makes the second one. Later it loses both.
  const coins = [{ txid: first.btcLock, vout: 1, value: Math.round(change.value * 1e8), status: { confirmed: false } }];
  const fetchImpl = async (url, init) => (/\/utxo$/.test(String(url)) ? Response.json(coins) : fetch(url, init));
  const x = await lockThatNeverCame(env, { sats: 40_000, theirDays: 3, ourDays: 1, over: { fetchImpl } });
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  assert.equal(V.rec(first.swapId).state, 'responder_locked', 'the first swap has its own refund time');
  await thiefTakesXpiBack(env, x);
  const stolen = await x.mineLockAndClaim([first.lockTx]);
  assert.notEqual(stolen, 'mined', 'A3a two lost locks: the other side took their 1 XPI back, and then mined both old locks with their claim of 40,000 sats');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  await warp(first.TB + 60);
  await vase.minutes(1);
  assert.equal(V.rec(first.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
});

/** All BTC of the user goes elsewhere, and then mined coins of these amounts (in sats) come in. */
async function leaveCoins({ A, V, U, btc, key }, amounts) {
  const utxos = (await btc.rpc('scantxoutset', ['start', [`addr(${V.btcAddr})`]])).unspents.map(({ txid, vout, amount }) => ({ txid, vout, valueSats: String(Math.round(amount * 1e8)) }));
  const total = utxos.reduce((sum, { valueSats }) => sum + BigInt(valueSats), 0n);
  const spent = U.buildAndSignHtlcLockTx({
    chain: 'bitcoin', network: 'regtest', utxos, amountSats: total - 20_000n, feeSats: 20_000n,
    htlcContract: { address: A.btcAddr, lockingScript: lockingScript(valueOf(decodeAddress(A.btcAddr, BTC_REGTEST)).destination) },
    senderSecretKey: key(V, 'bitcoin').secretKey, changeAddress: V.btcAddr,
  });
  await btc.mineOnly([spent.rawTxHex]);
  for (const sats of amounts) await btc.rpc('sendtoaddress', [V.btcAddr, sats / 1e8], 'miner');
  await btc.mine(1);
}

swapTest('A3a: a lost BTC lock with a coin that is worth less than its fee comes back to the user', async (env) => {
  const { V, btc, warp } = env;
  // The user has one mined coin of 700 sats, and 1,000,000 sats that just came in.
  await leaveCoins(env, [700]);
  await btc.rpc('sendtoaddress', [V.btcAddr, 0.01], 'miner');
  const x = await lockThatNeverCame(env);
  assert.equal((await btc.rpc('decoderawtransaction', [x.lockTx])).vin.length, 2, 'both coins are in the lock');
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  await thiefTakesXpiBack(env, x);
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a small coin: the other side took their 1 XPI back, and then mined our old lock with their claim of 100,000 sats');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
});

for (const ours of ['XPI', 'BTC']) {
  swapTest(`A3b: when the other side has their own coins back, the lost ${ours} lock of the user who started the swap goes back to the user`, async (env) => {
    const { A, V, U, btc, lotus, now, prep, lockT, cp, mineL, lMined, warp, rawLotusSpend, secretOf } = env;
    const isXpi = ours === 'XPI';
    const [lockChain, theirChain] = isXpi ? ['lotus', 'bitcoin'] : ['bitcoin', 'lotus'];
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = await prep(V, theirChain);
    await Promise.all([A.wallet.sync(), V.wallet.sync()]);

    // The server loses our lock. The other side answers it, and loses nothing with that.
    const { indexer } = V.wallet;
    const { broadcast } = indexer;
    if (isXpi) indexer.broadcast = async () => {};
    else btc.state.dropNextTx = true;
    const lock = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, lockChain, H, isXpi ? 1_000_000 : 100_000, TA, isXpi ? A.xpi : A.btc), responderRefundTimeUnix: TB, responderChain: theirChain }));
    indexer.broadcast = broadcast;
    const lockTx = btc.state.lastTx;
    const theirXpi = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TB };
    let terms;
    let takesTheirsBack;
    if (isXpi) {
      const htlc = btcHtlc(env, H, A, V, TB);
      const txid = await btc.fundAddress(htlc.address, 0.001);
      await btc.mine(6);
      const vout = (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === htlc.address);
      terms = cp('bitcoin', H, 100_000, TB, A.btc, V.btc, `${txid}:${vout}`);
      takesTheirsBack = () => btc.mineOnly([btcSpendOfThief(env, { txid, vout, sats: 100_000, script: htlc.redeemScript, locktime: TB })]);
    } else {
      const { txid } = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 1_000_000n, root: U.compileLotusHtlcContract(theirXpi).root }] });
      assert.equal(await lMined(txid), true);
      await mineL(8);
      terms = cp('lotus', H, 1_000_000, TB, A.xpi, V.xpi, `${txid}:0`);
      takesTheirsBack = async () => assert.equal(await lMined(await lotusRefundOfThief(env, theirXpi, txid, 1_000_000, 'cd'.repeat(32))), true);
    }

    // The claim of the user gets lost too, but the server saw the secret. Vase is closed until they have their coins back.
    btc.state.dropNextTx = isXpi;
    const losing = new Proxy(lotus.chronik, { get: (target, name) => {
      if (name === 'broadcastTx') return async () => ({});
      return typeof target[name] === 'function' ? target[name].bind(target) : target[name];
    } });
    accepted(await V.call('lotus_htlcClaim', { swapId, chain: theirChain, hashLockHex: H, counterparty: terms }, { lotusChronik: losing }));
    await warp(TB + 60);
    await takesTheirsBack();

    const vase = openVase(env, V);
    await vase.minutes(1);
    const { preimageHex } = secretOf(V, swapId);
    const steal = isXpi
      ? () => rawLotusSpend(A, cp('lotus', H, 1_000_000, TA, V.xpi, A.xpi), lock.txid, 1_000_000, 'claim', preimageHex)
      : async () => {
        await btc.mine(1);
        await btc.mineOnly([lockTx, btcSpendOfThief(env, { txid: lock.txid, sats: 100_000, script: btcHtlc(env, H, V, A, TA).redeemScript, preimageHex })]);
      };
    const stolen = await steal().then(() => 'mined', (err) => err.message);
    assert.notEqual(stolen, 'mined', `A3b lost ${ours} lock of the user who started: the other side has their own coins back and claimed ours too`);
    await Promise.all([btc.mine(1), mineL(1)]);
    await vase.minutes(1);
    assert.equal(V.rec(swapId).state, 'refunded');
    assert.equal(vase.notice(), '');
  });
}

for (const [where, isWaiting] of [['the server forgot', false], ['waits for ever', true]]) {
  swapTest(`A3a: a coin of the other side that ${where} never stops the return of a lost BTC lock`, async (env) => {
    const { A, V, btc, lotus, mineL, lMined } = env;
    await leaveCoins(env, [60_000]);
    const [own] = (await btc.rpc('scantxoutset', ['start', [`addr(${V.btcAddr})`]])).unspents;
    // The other side pays the user 100,000 sats with a fee that no miner takes, and keeps a copy.
    const bare = await btc.rpc('createrawtransaction', [[], [{ [V.btcAddr]: 0.001 }]]);
    const funded = await btc.rpc('fundrawtransaction', [bare, { changePosition: 1, feeRate: 0.00001 }], 'miner');
    const { hex: gift } = await btc.rpc('signrawtransactionwithwallet', [funded.hex], 'miner');
    const { txid: giftTxid } = await btc.rpc('decoderawtransaction', [gift]);
    const fetchImpl = async (url, init) => {
      const answer = await fetch(url, init);
      if (!/\/utxo$/.test(String(url))) return answer;
      return Response.json([...await answer.json(), { txid: giftTxid, vout: 0, value: 100_000, status: { confirmed: false } }]);
    };
    const x = await lockThatNeverCame(env, { over: { fetchImpl } });
    assert.equal((await btc.rpc('decoderawtransaction', [x.lockTx])).vin.length, 2, 'both coins are in the lock');
    if (isWaiting) await btc.rpc('sendrawtransaction', [gift]);

    // The miners take what Vase sent, except for what spends the coin of the other side.
    const mineWithoutGift = async () => {
      const pool = await Promise.all((await btc.rpc('getrawmempool')).map((id) => btc.rpc('getrawtransaction', [id, true])));
      await btc.mineOnly(pool.filter((tx) => tx.txid !== giftTxid && tx.vin.every((i) => i.txid !== giftTxid)).map((tx) => tx.hex));
    };
    const until = async (time) => {
      await Promise.all([btc, lotus].map(({ rpc }) => rpc('setmocktime', [time])));
      await mineL(12);
      for (let i = 0; i < 12; i += 1) await btc.mineOnly([]);
    };
    await until(x.TB + 61);
    const vase = openVase(env, V);
    await vase.minutes(2);
    await mineWithoutGift();
    await vase.minutes(1);
    await until(x.TA + 61);
    const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA };
    assert.equal(await lMined(await lotusRefundOfThief(env, terms, x.xpiLock, 1_000_000, 'cd'.repeat(32))), true);
    const stolen = await x.mineLockAndClaim([gift]);
    assert.notEqual(stolen, 'mined', `A3a coin of the other side (${where}): they took their 1 XPI back, and then mined that coin, our old lock with 60,000 sats of the user, and their claim`);
    assert.equal(await env.bUnspent(own.txid, own.vout), false, 'the own coin of the user went back to the user');
    assert.equal(V.rec(x.swapId).state, 'refunded');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

swapTest('A3a: a lost BTC lock of many small coins comes back to the user when the fees went up', async (env) => {
  const { V, btc, warp } = env;
  btc.state.feeRate = 5;
  await leaveCoins(env, Array(35).fill(5_000));
  const x = await lockThatNeverCame(env, { sats: 100_000 });
  btc.state.feeRate = 35; // no coin of the lock can pay that alone, and all of them cannot either: the node asks for 30
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  await vase.minutes(1);
  await thiefTakesXpiBack(env, x);
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a small coins: the other side took their 1 XPI back, and then mined our old lock with their claim of 100,000 sats');
  assert.equal(V.rec(x.swapId).state, 'refunded');
}, FEE_FLOOR);

swapTest('A3a: a flood of coins at the address of a lost BTC lock never stops its return', async (env) => {
  const { A, V, btc, warp } = env;
  const x = await lockThatNeverCame(env);
  const { address } = btcHtlc(env, x.H, V, A, x.TB);
  await flood(env, address, 501);
  btc.state.failing = (_method, path) => path.startsWith(`/address/${address}/`) && 400; // too many to list
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  await thiefTakesXpiBack(env, x);
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a flood: the other side took their 1 XPI back, and then mined our old lock with their claim of 100,000 sats');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
});

swapTest('A3a: a lost XPI lock comes back, also when a later lost lock of another device spends the same coin', async (env) => {
  const { V, now, warp, mineL } = env;
  const coinsOf = ({ xpiLock }) => V.wallet.pendingSends().find((send) => send.txid === xpiLock).inputs;
  const first = await lostXpiLock(env);
  const coins = coinsOf(first);
  const [one, two] = [V.storage, memoryStorage()];
  await copyThroughAccount(env, V, one, two);
  const { store, indexer } = V.wallet;
  store.save(JSON.stringify({ ...JSON.parse(store.load()), pending: [], sends: [] })); // the wallet of the second device
  V.wallet.reload();
  V.storage = two;
  await warp((await now()) + 2 * DAY);
  const second = await lostXpiLock(env);
  assert.deepEqual(coinsOf(second), coins, 'both locks spend the same coin');
  const { broadcast } = indexer;
  indexer.broadcast = async (raw, txid) => (txid === second.xpiLock ? undefined : broadcast.call(indexer, raw, txid)); // the server loses it again
  await warp(first.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await mineL(1);
  await vase.minutes(1);
  await warp(first.TA + 60);
  await first.thiefTakesBtcBack();
  const stolen = await first.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a same coin: the other side took their 100,000 sats back, and then mined our old lock with their claim of 1 XPI');
  assert.equal(V.rec(first.swapId).state, 'refunded');
});

/** The page asks the user to claim a small lock of the other side with a secret of its own, under the id of the swap. */
async function claimsGift(env, chain, { swapId, TA }) {
  const { A, V, U, btc, mineL, lMined, cp } = env;
  const secret = randomBytes(32);
  const hashLockHex = createHash('sha256').update(secret).digest('hex');
  let terms;
  if (chain === 'lotus') {
    await A.wallet.sync();
    const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex, refundTimeUnix: TA });
    const { txid } = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 200_000n, root }] });
    assert.equal(await lMined(txid), true);
    await mineL(8);
    terms = cp('lotus', hashLockHex, 200_000, TA, A.xpi, V.xpi, `${txid}:0`);
  } else {
    const { address } = btcHtlc(env, hashLockHex, A, V, TA);
    const txid = await btc.fundAddress(address, 0.00005);
    const vout = (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === address);
    await btc.mine(6);
    terms = cp('bitcoin', hashLockHex, 5_000, TA, A.btc, V.btc, `${txid}:${vout}`);
  }
  accepted(await V.call('lotus_htlcClaim', { swapId, chain, hashLockHex, preimageHex: secret.toString('hex'), counterparty: terms }));
  await Promise.all([btc.mine(1), mineL(1)]);
}

swapTest('A3b: a gift with another secret under the id of a swap never stops the return of its lost lock', async (env) => {
  const { V, btc, warp } = env;
  const x = await lockThatNeverCame(env);
  await claimsGift(env, 'lotus', x);
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  await thiefTakesXpiBack(env, x);
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3b gift, lost lock: the other side took their 1 XPI back, and then mined our old lock with their claim of 100,000 sats');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
});

swapTest('A3b: a gift with another secret never takes the place of the secret that Vase saw', async (env) => {
  const { A, V, btc, lotus, mineL, lUnspent } = env;
  const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
  await thiefClaims(env, x);
  lotus.chronik.broadcastTx = async () => ({}); // our claim gets lost
  await V.auto();
  delete lotus.chronik.broadcastTx;
  await claimsGift(env, 'lotus', x);
  btc.state.failing = () => 503;
  const vase = openVase(env, V);
  await vase.minutes(1);
  await mineL(1);
  assert.equal(await lUnspent(x.xpiLock), false, 'A3b gift, secret seen: the other side has our 100,000 sats, and our 1 XPI is not claimed');
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'claimed');
  assert.equal(vase.notice() + vase.problem(), '');
});

swapTest('A3b: a gift with another secret is never the payment of the swap that the user started', async (env) => {
  const { V, btc, bUnspent } = env;
  const x = await userStarts(env);
  const vase = openVase(env, V);
  await vase.minutes(1);
  const notice = vase.notice();
  assert.match(notice, /claim them on the site where you started the swap/);
  await claimsGift(env, 'bitcoin', x);
  await vase.minutes(1);
  assert.equal(vase.notice(), notice, 'A3b gift, who started it: the user must still claim 100,000 sats on the site, and Vase does not say so');
  assert.equal(V.rec(x.swapId).counterparty, undefined);
  accepted(await x.claim());
  await btc.mine(1);
  await x.otherTakesOurs();
  await vase.minutes(1);
  assert.equal(await bUnspent(x.btcLock), false);
  assert.equal(V.rec(x.swapId).state, 'claimed', 'A3b gift, who started it: the user has the 100,000 sats, and Vase still says that the swap is open');
  assert.equal(vase.notice() + vase.problem(), '');
});

/** Vase whose open Lotus wallet gets no answer to the first request after `loseAnswer()`. Vase waits only 3 seconds for a server here. */
function vaseThatLosesAnswer(env) {
  const { R, V } = env;
  let isLosing = false;
  let isOpen = false;
  const server = (input, init) => {
    if (!isLosing || !isOpen) return fetch(input, init);
    isLosing = false;
    return new Promise((_, reject) => { init?.signal?.addEventListener('abort', () => reject(init.signal.reason)); });
  };
  const quick = { ...env, R: { ...R, refundExpiredSwaps: (options) => R.refundExpiredSwaps({ ...options, requestTimeoutMs: 3_000 }) } };
  const vase = openVase(quick, V, (_wait, options) => V.openWallet(options?.fetch ?? server).finally(() => { isOpen = true; }), { fetch: server, requestMs: 3_000 });
  // A check that waited too long goes on by itself. It needs about half a second of real time, not of the clock of the page.
  const minutes = async (n) => {
    for (let i = 0; i < n; i += 1) {
      await vase.minutes(1, 8_000);
      await delay(1_000);
    }
  };
  return { ...vase, minutes, loseAnswer: () => { isLosing = true; }, isAsked: () => !isLosing };
}
/** The other side starts with 100,000 sats, and our answer of 1 XPI is in a block. */
async function answerWithXpi(env) {
  const { A, V, btc, now, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  assert.equal(await lMined(ours.txid), true);
  return {
    swapId, TA,
    thiefTakesXpi: async () => {
      await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
      await mineL(1);
    },
    thiefTakesBtcBack: () => btc.mineOnly([btcSpendOfThief(env, { txid: theirs.txid, sats: 100_000, script: btcHtlc(env, H, A, V, TA).redeemScript, locktime: TA })]).then(() => 'mined', (err) => err.message),
  };
}

swapTest('A3a: a browser without AbortSignal.any takes back the coins of an XPI lock that never came', (env) => withoutAnySignal(async () => {
  const { V, mineL, warp } = env;
  const x = await lostXpiLock(env);
  await warp(x.TB + 60);
  // The wallet as the page opens it, with the `fetch` of the page.
  const vase = openVase(env, V, (_wait, { fetch: fetchOfPage }) => V.openWallet(fetchOfPage));
  for (let i = 0; i < 2; i += 1) {
    await vase.minutes(1);
    await mineL(1);
  }
  await vase.minutes(1);
  await warp(x.TA + 60);
  await x.thiefTakesBtcBack();
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a older browser: the other side took their 100,000 sats back, and then mined our old lock with their claim of 1 XPI');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
}));

swapTest('A3a: one lost answer of the Lotus server never ends the look for our lock', async (env) => {
  const { V, btc, lotus, mineL, warp, lUnspent } = env;
  const vase = vaseThatLosesAnswer(env);
  const x = await lostXpiLock(env); // the server does not list our lock yet
  vase.loseAnswer();
  await vase.minutes(1);
  assert.equal(vase.isAsked(), true, 'the wallet asked the server that does not answer');
  await lotus.chronik.broadcastTx(x.lockTx);
  await mineL(1);
  assert.equal(await lUnspent(x.xpiLock), true);
  assert.equal(await x.claimOfThief(), 'mined');
  await mineL(1);
  await vase.minutes(3);
  await btc.mine(1);
  await vase.minutes(1);
  await warp(x.TA + 60);
  const stolen = await x.thiefTakesBtcBack().then(() => 'mined', (err) => err.message);
  assert.notEqual(stolen, 'mined', 'A3a lost answer: Vase was open all the time and never looked at our lock again; the other side has our 1 XPI and took their 100,000 sats back');
  assert.equal(V.rec(x.swapId).state, 'claimed');
  assert.equal(vase.notice() + vase.problem(), '');
});

swapTest('A3a: one lost answer of the Lotus server never stops the return of a lost XPI lock', async (env) => {
  const { V, mineL, warp } = env;
  const x = await lostXpiLock(env);
  await warp(x.TB + 60);
  const vase = vaseThatLosesAnswer(env);
  vase.loseAnswer();
  for (let i = 0; i < 4; i += 1) {
    await vase.minutes(1);
    await mineL(1);
  }
  await vase.minutes(1);
  assert.equal(vase.isAsked(), true);
  await warp(x.TA + 60);
  await x.thiefTakesBtcBack();
  const stolen = await x.mineLockAndClaim();
  assert.notEqual(stolen, 'mined', 'A3a lost answer, lost lock: Vase never tried again; the other side took their 100,000 sats back, and then mined our old lock with their claim of 1 XPI');
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');
});

swapTest('A3b: one lost answer of the Lotus server after a finished swap never stops the claim of the next one', async (env) => {
  const { V, btc, warp } = env;
  const y = await answerWithXpi(env);
  const vase = vaseThatLosesAnswer(env);
  await vase.minutes(1); // opens the wallet
  const x = await answerWithXpi(env);
  await x.thiefTakesXpi();
  await vase.minutes(1);
  await btc.mine(1);
  vase.loseAnswer();
  await vase.minutes(1);
  assert.equal(vase.isAsked(), true, 'the wallet asked the server that does not answer');
  assert.equal(V.rec(x.swapId).state, 'claimed');
  await y.thiefTakesXpi();
  await vase.minutes(3);
  await btc.mine(1);
  await vase.minutes(1);
  await warp(y.TA + 60);
  assert.notEqual(await y.thiefTakesBtcBack(), 'mined', 'A3b lost answer: Vase was open all the time and checked no swap again; the other side has our 1 XPI and took their 100,000 sats back');
  assert.equal(V.rec(y.swapId).state, 'claimed');
  assert.equal(vase.notice() + vase.problem(), '');
});

/** Miners who take a transaction only when it pays 40 sat/vB, together with those that it comes after. */
function minersWantHighFees({ btc, lotus, mineL }) {
  const mineWhatPays = async () => {
    const pool = await btc.rpc('getrawmempool', [true]);
    const isPaying = Object.values(pool).some((tx) => (tx.fees.ancestor * 1e8) / tx.ancestorsize >= 40);
    await (isPaying ? btc.mine(1) : btc.mineOnly([]));
  };
  const until = async (time) => {
    await Promise.all([btc, lotus].map(({ rpc }) => rpc('setmocktime', [time])));
    await mineL(12);
    for (let i = 0; i < 12; i += 1) await mineWhatPays();
  };
  return { mineWhatPays, until };
}
for (const [name, isLost] of [['our BTC lock that waits with a low fee', false], ['a lost BTC lock whose only coin waits with a low fee', true]]) {
  swapTest(`A3a: ${name} comes back to the user when the fees went up`, async (env) => {
    const { A, V, btc, mineL, now, prep, lockT, cp, lMined, secretOf } = env;
    const { mineWhatPays, until } = minersWantHighFees(env);
    let waiting = [];
    if (isLost) {
      await leaveCoins(env, []);
      const bare = await btc.rpc('createrawtransaction', [[], [{ [V.btcAddr]: 0.01 }]]);
      const { hex } = await btc.rpc('fundrawtransaction', [bare, { feeRate: 0.00001 }], 'miner');
      const paid = (await btc.rpc('signrawtransactionwithwallet', [hex], 'miner')).hex;
      await btc.rpc('sendrawtransaction', [paid]);
      waiting = [paid];
    }
    btc.state.feeRate = 1;
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = await prep(A, 'lotus');
    await A.wallet.sync();
    const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
    assert.equal(await lMined(theirs.txid), true);
    await mineL(8);
    btc.state.dropNextTx = isLost;
    const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TB, A.btc), counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, theirs.lockId) }));
    const before = [...waiting, btc.state.lastTx];
    btc.state.feeRate = 50;

    await until(TB + 61);
    const vase = openVase(env, V);
    for (let i = 0; i < 2; i += 1) {
      await vase.minutes(1);
      await mineWhatPays();
    }
    await vase.minutes(1);
    await until(TA + 61);
    const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TA };
    assert.equal(await lMined(await lotusRefundOfThief(env, terms, theirs.txid, 1_000_000, 'cd'.repeat(32))), true);
    const claimTx = btcSpendOfThief(env, { txid: ours.txid, sats: 100_000, script: btcHtlc(env, H, V, A, TB).redeemScript, preimageHex: secretOf(A, swapId).preimageHex });
    const stolen = await btc.mineOnly([...before, claimTx]).then(() => 'mined', (err) => err.message);
    assert.notEqual(stolen, 'mined', `A3a low fee (${name}): no miner took what Vase sent; the other side took their 1 XPI back, and then mined our lock with their claim of 100,000 sats`);
    assert.equal(V.rec(swapId).state, 'refunded');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

swapTest('A3b: our claim is mined when a reorg took back the lock and the fees went up', async (env) => {
  const { A, V, btc, mineL, now, prep, lockT, cp, lMined, rawLotusSpend, secretOf } = env;
  const { mineWhatPays, until } = minersWantHighFees(env);
  btc.state.feeRate = 1;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  const theirLock = btc.state.lastTx;
  const [block] = await btc.mine(6);
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  assert.equal(await lMined(ours.txid), true);
  await btc.rpc('invalidateblock', [block]);
  btc.state.feeRate = 50;
  for (let i = 0; i < 8; i += 1) await mineWhatPays();
  await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
  await mineL(1);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await until(TA + 61);
  const refundTx = btcSpendOfThief(env, { txid: theirs.txid, sats: 100_000, script: btcHtlc(env, H, A, V, TA).redeemScript, locktime: TA });
  const stolen = await btc.mineOnly([theirLock, refundTx]).then(() => 'mined', (err) => err.message);
  assert.notEqual(stolen, 'mined', 'A3b low fee: no miner took our claim; the other side has our 1 XPI and took their 100,000 sats back');
  await vase.minutes(1);
  assert.equal(V.rec(swapId).state, 'claimed');
  assert.equal(vase.notice() + vase.problem(), '');
});

for (const asks of ['claim', 'refund']) {
  swapTest(`A3b: the question about the ${asks} of another lock under the same id never takes the place of a new swap`, async (env) => {
    const { A, V, U, btc, now, prep, lockT, cp, lMined, mineL, warp } = env;
    const old = asks === 'refund' && await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
    if (old) await warp(old.TB + 60);
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = await prep(A, 'lotus');
    await A.wallet.sync();
    const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
    assert.equal(await lMined(theirs.txid), true);
    await mineL(8);
    let request;
    if (old) {
      request = { swapId, chain: 'bitcoin', lockId: old.lock.lockId, terms: { hashLockHex: old.H, refundTimeUnix: old.TB, senderPubkeyHex: V.btc, recipientPubkeyHex: A.btc, amountAtoms: '100000' } };
    } else {
      const secret = randomBytes(32);
      const hashLockHex = createHash('sha256').update(secret).digest('hex');
      const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex, refundTimeUnix: TA });
      await A.wallet.sync();
      const { txid } = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 200_000n, root }] });
      assert.equal(await lMined(txid), true);
      await mineL(8);
      request = { swapId, chain: 'lotus', hashLockHex, preimageHex: secret.toString('hex'), responderChain: 'bitcoin', responderRefundTimeUnix: TB, counterparty: cp('lotus', hashLockHex, 200_000, TA, A.xpi, V.xpi, `${txid}:0`) };
    }
    // The page asks in two windows. The user answers the one with the new swap first.
    let ours;
    accepted(await V.call(old ? 'lotus_htlcRefund' : 'lotus_htlcClaim', request, { approve: async () => {
      ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TB, A.btc), counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, theirs.lockId) }));
      return { approved: true };
    } }));
    await btc.mine(6);
    await mineL(1);
    await thiefClaims(env, { swapId, H, terms: cp('bitcoin', H, 100_000, TB, V.btc, A.btc, ours.lockId) });
    const vase = openVase(env, V);
    for (let i = 0; i < 2; i += 1) {
      await vase.minutes(1);
      await mineL(1);
    }
    await warp(TA + 60);
    const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TA };
    const stolen = await lotusRefundOfThief(env, terms, theirs.txid, 1_000_000, 'cd'.repeat(32)).then(lMined, (err) => err.message);
    assert.notEqual(stolen, true, `A3b two questions (${asks}): Vase forgot the new swap; the other side has our 100,000 sats and took their 1 XPI back`);
    await vase.minutes(1);
    assert.equal(V.rec(swapId).state, 'claimed');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

/** What the relay between the gateway of wallet.lotus.net and a public node serves (`chronik_read_path` in its nginx config). */
const RELAY_PATHS = [
  /^\/(status|blockchain-info|chronik-info)(\?|$)/,
  /^\/block\/[0-9]+(\?|$)/,
  /^\/(raw-)?tx\/[0-9a-f]{64}(\?|$)/,
  /^\/explorer\/(blocks|assets)(\?|$)/,
  /^\/explorer\/blocks\/(by-height\/[0-9]+|[0-9a-f]{64}(\/transactions)?)(\?|$)/,
  /^\/explorer\/transactions\/(by-id\/[0-9a-f]{64}(\/(inputs|outputs|witnesses|wire))?|by-hash\/[0-9a-f]{64})(\?|$)/,
  /^\/explorer\/assets\/[0-9a-f]{64}(\/(events|outputs))?(\?|$)/,
  /^\/outputs\/[0-9a-f]{64}\/[0-9]+(\?|$)/,
  /^\/unconfirmed-txs(\?|$)/,
  /^\/branches\/(outputs|utxos)(\?|$)/,
  /^\/broadcast-txs?(\?|$)/,
];

/**
 * The user has Vase as it is served: each request to the node goes through its real gateway and what the
 * relay serves, and Vase makes its own client. Every other test here asks the node itself. `served`: the
 * environment for `openVase`. `page()`: the `fetch` of a real browser on that page, with its headers.
 */
async function serveVase({ V, lotus, EP, ...env }, run) {
  let origin;
  let browser;
  const output = mkdtempSync(join(tmpdir(), 'vase-l2-page-'));
  writeFileSync(join(output, 'index.html'), '<!doctype html><head><title>Vase</title></head>');
  const gateway = createLiveGateway({
    output, readIdentity: async () => ({}), retryNativeIndexRead, foreignEndpoints: EP,
    maxNativeBranchBodyBytes: MAX_NATIVE_BRANCH_BODY_BYTES, validBranchQuery,
    fetchChronik: async (path, init) => (RELAY_PATHS.some((served) => served.test(path)) ? fetch(lotus.chronikUrl + path, init) : new Response(null, { status: 404 })),
  });
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') req.headers.origin ??= origin; // a browser sends it
    gateway(req, res, () => res.end(), origin, null).catch(() => res.destroy());
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}`;
  try {
    V.wallet = await V.openWallet(fetch, `${origin}/api/v1/chronik`);
    await V.wallet.sync();
    const { common } = V;
    V.common = () => ({ ...common(), lotusChronik: undefined });
    await run({
      served: { ...env, V, EP, lotus: { ...lotus, chronik: undefined } },
      page: async () => {
        const { chromium } = await import('playwright');
        browser ??= await chromium.launch();
        const tab = await browser.newPage();
        await tab.goto(origin);
        return async (url, { method, headers, body } = {}) => {
          const answer = await tab.evaluate(async ([to, init]) => {
            try {
              const res = await fetch(to, init);
              return { status: res.status, text: await res.text() };
            } catch (err) {
              return { failed: err.message };
            }
          }, [String(url), { method, headers, body }]);
          if (answer.failed) throw new TypeError(answer.failed);
          return new Response(answer.text, { status: answer.status });
        };
      },
    });
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
    rmSync(output, { recursive: true, force: true });
  }
}

for (const again of [false, true]) {
  swapTest(`A3a: Vase as it is served takes back an XPI lock that never came${again ? ', also when it is opened again' : ''}`, async (env) => {
    const { V, S, warp, mineL } = env;
    await serveVase(env, async ({ served }) => {
      const x = await lostXpiLock(env);
      await warp(x.TB + 60);
      if (again) {
        const saved = V.storage.getItem(S.SWAP_LEDGER_STORAGE_KEY);
        V.storage = memoryStorage();
        V.storage.setItem(S.SWAP_LEDGER_STORAGE_KEY, saved);
      }
      const vase = openVase(served, V);
      for (let i = 0; i < 3; i += 1) {
        await vase.minutes(1);
        await mineL(1);
      }
      await warp(x.TA + 60);
      await x.thiefTakesBtcBack();
      assert.notEqual(await x.mineLockAndClaim(), 'mined', 'A3a behind the gateway: Vase never took the lost lock back; the other side has our 1 XPI and their 100,000 sats');
      assert.equal(V.rec(x.swapId).state, 'refunded');
    });
  });
}

swapTest('A3a: Vase as it is served takes back an XPI lock that never came, when the user started the swap', async (env) => {
  const { A, V, lotus, now, prep, lockT, mineL, warp } = env;
  await serveVase(env, async ({ served }) => {
    const TA = (await now()) + 6 * DAY;
    const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
    await V.wallet.sync();
    const { indexer } = V.wallet;
    const { broadcast } = indexer;
    let lockTx;
    indexer.broadcast = async (raw) => { lockTx = raw; };
    accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TA - 3 * DAY, responderChain: 'bitcoin' }));
    indexer.broadcast = broadcast;
    await warp(TA + 60);
    const vase = openVase(served, V);
    for (let i = 0; i < 3; i += 1) {
      await vase.minutes(1);
      await mineL(1);
    }
    assert.notEqual(await lotus.chronik.broadcastTx(lockTx).then(() => 'accepted', (err) => err.message), 'accepted', 'A3a behind the gateway: the lost lock of 1 XPI can still be mined after its refund time');
    assert.equal(V.rec(swapId).state, 'refunded');
  });
});

swapTest('A3a: Vase as it is served refunds an XPI lock that nobody took', async (env) => {
  const { A, V, now, prep, lockT, lMined, lUnspent, mineL, warp } = env;
  const TA = (await now()) + 6 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TA - 3 * DAY, responderChain: 'bitcoin' }));
  assert.equal(await lMined(ours.txid), true);
  await warp(TA + 60);
  await serveVase(env, async ({ served }) => {
    const vase = openVase(served, V);
    for (let i = 0; i < 2; i += 1) {
      await vase.minutes(1);
      await mineL(1);
    }
    assert.equal(await lUnspent(ours.txid), false, 'A3a behind the relay: our 1 XPI stays locked after the refund time, Vase asks for something that the relay does not serve');
    await vase.minutes(1);
    assert.equal(V.rec(swapId).state, 'refunded');
  });
});

swapTest('A3b: the page of Vase can claim the BTC of a swap that the user started on it', async (env) => {
  const { A, V, btc, now, lockT, cp, lMined, mineL } = env;
  await serveVase(env, async ({ page }) => {
    const over = { fetchImpl: await page() };
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = accepted(await V.call('lotus_htlcPrepareSecret', { chain: 'bitcoin' }, over));
    const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }, over));
    assert.equal(await lMined(ours.txid), true);
    await mineL(8);
    const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TB, V.btc), counterparty: cp('lotus', H, 1_000_000, TA, V.xpi, A.xpi, ours.lockId) }));
    await btc.mine(6);
    const claim = await V.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: H, counterparty: cp('bitcoin', H, 100_000, TB, A.btc, V.btc, theirs.lockId) }, over);
    assert.ok(claim.result, `A3b page: our 1 XPI is locked and the page can never claim the 100,000 sats: ${claim.error && errOf(claim)}`);
  });
});

swapTest('A3b: the page of Vase claims the BTC when the user locked with another device', async (env) => {
  const { A, V, R, btc, now, prep, lockT, cp, lMined, mineL, warp, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  assert.equal(await lMined(ours.txid), true);
  await serveVase(env, async ({ served, page }) => {
    const fetchImpl = await page();
    await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
    await mineL(1);
    const vase = openVase({ ...served, R: { refundExpiredSwaps: (options) => R.refundExpiredSwaps({ ...options, fetchImpl }) } }, V);
    for (let i = 0; i < 2; i += 1) {
      await vase.minutes(1);
      await btc.mine(1);
    }
    await warp(TA + 60);
    const back = btcSpendOfThief(env, { txid: theirs.txid, sats: 100_000, script: btcHtlc(env, H, A, V, TA).redeemScript, locktime: TA });
    assert.notEqual(await btc.mineOnly([back]).then(() => 'mined', (err) => err.message), 'mined', 'A3b page: Vase was open the whole time and may not ask a Bitcoin server; the other side has our 1 XPI and their 100,000 sats');
    assert.equal(V.rec(swapId).state, 'claimed');
  });
});

/**
 * 100,000 sats in a lock of Vase until 2.8, and what it saved: no keys, no amount and no role. Its script has no
 * check of the size of the secret, a site could pick an id with `:` or `.`, and a lock could end at a block height.
 */
const earlierLock = (env, chain, H, to, from, refundTime) => {
  const { redeemScript } = env.U.deriveHtlcContract({ chain, network: 'regtest', hashLockHex: H, recipientPubkeyHex: to, senderPubkeyHex: from, refundTimeUnix: Math.max(refundTime, 500_000_000) });
  const time = Buffer.alloc(4);
  time.writeUInt32LE(refundTime);
  const end = refundTime < 500_000_000 ? time.subarray(0, 2) : time; // a height of 128 to 32767
  const script = Uint8Array.from([redeemScript[0], ...redeemScript.slice(5, 76), end.length, ...end, ...redeemScript.slice(81)]);
  const hash = chain === 'bitcoin' ? sha256(script) : createHash('ripemd160').update(sha256(script)).digest();
  const encode = (network, encoding) => valueOf(encodeAddress({ kind: chain === 'bitcoin' ? 'p2wsh' : 'p2sh', hash: Uint8Array.from(hash) }, network, encoding));
  return { script, address: chain === 'bitcoin' ? encode(BTC_REGTEST, 'bech32') : encode(BTC_REGTEST, 'base58check') };
};
/** The key of the user for one swap, also for an id that new swaps no longer have. */
const swapPubkey = ({ seed }, chain, swapId) => Buffer.from(secp256k1.getPublicKey(
  createHmac('sha256', seed).update(`lotus/vase/cross-chain-swap/v1/key/${chain}/${swapId}/0`).digest(), true)).toString('hex');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest();
async function lockOfEarlierVase(env, swapId, { refundTime, H = sha256(randomBytes(32)).toString('hex') } = {}) {
  const { A, V, S, btc, now } = env;
  const T = refundTime ?? (await now()) + 3 * DAY;
  const publicKeyHex = swapPubkey(V, 'bitcoin', swapId);
  const { script, address } = earlierLock(env, 'bitcoin', H, A.btc, publicKeyHex, T);
  const txid = await btc.fundAddress(address, 0.001);
  await btc.mine(6);
  const lockVout = (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === address);
  const redeemScriptHex = Buffer.from(script).toString('hex');
  V.storage.setItem(S.SWAP_LEDGER_STORAGE_KEY, JSON.stringify({ [swapId]: {
    swapId, foreignChain: 'bitcoin', network: 'regtest', protocol: 'htlc', hashLockHex: H, htlcAddress: address, redeemScriptHex,
    locktime: T, lockTxid: txid, lockVout, state: 'initiator_locked', createdAtMs: Date.now(), updatedAtMs: Date.now(),
  } }));
  return { swapId, T, H, txid, lockVout, script, publicKeyHex, isLocked: () => env.bUnspent(txid, lockVout) };
}

for (const swapId of ['swap_1', 'swap:1']) {
  swapTest(`A3a: the lock that an earlier Vase made under the id ${swapId} comes back to the user`, async (env) => {
    const { V, btc, warp } = env;
    const x = await lockOfEarlierVase(env, swapId);
    if (swapId === 'swap:1') {
      const two = memoryStorage(); // another device, with the copy of the account
      await copyThroughAccount(env, V, V.storage, two);
      V.storage = two;
    }
    const vase = openVase(env, V);
    await vase.minutes(1);
    assert.equal(await x.isLocked(), true, 'not before its time');
    await warp(x.T + 60);
    await vase.minutes(1);
    await btc.mine(1);
    await vase.minutes(1);
    assert.equal(await x.isLocked(), false, `A3a earlier Vase: the 100,000 sats under ${swapId} never come back`);
    assert.equal(V.rec(swapId).state, 'refunded');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

swapTest('A3a: the lock of an earlier Vase that ends at a block height comes back to the user', async (env) => {
  const { V, btc } = env;
  const refundTime = Math.max(130, (await btc.rpc('getblockcount')) + 12);
  const x = await lockOfEarlierVase(env, 'swap.h', { refundTime });
  const vase = openVase(env, V);
  await vase.minutes(1);
  assert.deepEqual(await btc.rpc('getrawmempool'), [], 'not before its height');
  await btc.mine(refundTime - (await btc.rpc('getblockcount')));
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  assert.equal(await x.isLocked(), false, 'A3a earlier Vase, block height: the 100,000 sats never come back');
  assert.equal(V.rec('swap.h').state, 'refunded');
});

swapTest('A3a: a site can ask for the refund of an earlier lock that this browser forgot', async (env) => {
  const { A, V, btc, warp } = env;
  const x = await lockOfEarlierVase(env, 'swap:2');
  V.storage = memoryStorage();
  await warp(x.T + 60);
  const answer = await V.call('lotus_htlcRefund', {
    swapId: 'swap:2', chain: 'bitcoin', lockId: `${x.txid}:${x.lockVout}`,
    terms: { hashLockHex: x.H, refundTimeUnix: x.T, senderPubkeyHex: x.publicKeyHex, recipientPubkeyHex: A.btc, amountAtoms: '100000' },
  });
  await btc.mine(1);
  assert.equal(await x.isLocked(), false, `A3a earlier Vase, asked by the site: the 100,000 sats never come back: ${errOf(answer)}`);
});

swapTest('A3b: the user gets the other coins of a swap between two earlier Vases', async (env) => {
  const { A, V, btc, now, cp, bUnspent, prep, lockT } = env;
  const doge = await startBlockbook(btc);
  try {
    env.EP.dogecoin = { regtest: doge.url };
    const dA = accepted(await A.call('lotus_getMultiChainAccounts', { chains: ['dogecoin'] })).accounts[0].publicKeyHex;
    const secret = randomBytes(32);
    const x = await lockOfEarlierVase(env, 'swap:3', { H: sha256(secret).toString('hex') });
    const dV = swapPubkey(V, 'dogecoin', 'swap:3');
    const TA = (await now()) + 6 * DAY;
    const { address } = earlierLock(env, 'dogecoin', x.H, dV, dA, TA);
    const lock = await btc.fundAddress(address, 3);
    await btc.mine(45);
    const vout = (await btc.rpc('getrawtransaction', [lock, true])).vout.findIndex((o) => o.scriptPubKey.address === address);
    const terms = cp('dogecoin', x.H, 300_000_000, TA, dA, dV, `${lock}:${vout}`);

    // Nobody can be sure of a claim of such a lock before the secret is known, so Vase never answers one.
    const fresh = { ...lockT((await prep(A, 'dogecoin')).swapId, 'bitcoin', x.H, 100_000, TA - 3 * DAY, A.btc), counterparty: { ...terms, isEarlierScript: true } };
    assert.match(errOf(await V.call('lotus_htlcCreateLock', fresh)), /REFUSED/);

    await btc.mineOnly([btcSpendOfThief(env, { txid: x.txid, vout: x.lockVout, sats: 100_000, script: x.script, preimageHex: secret.toString('hex') })]);
    // The claim never gets to the node, but the site asked for it: from here on Vase sends it by itself.
    let isSent = false;
    const createClient = (options) => ({ ...env.U.createForeignChainClient(options), broadcastTx: async () => { isSent = true; throw new Error('the server is down'); } });
    const answer = await V.call('lotus_htlcClaim', { swapId: 'swap:3', chain: 'dogecoin', hashLockHex: x.H, preimageHex: secret.toString('hex'), counterparty: terms }, { createClient });
    assert.deepEqual(await btc.rpc('getrawmempool'), []);
    const vase = openVase(env, V);
    await vase.minutes(1);
    await btc.mine(1);
    await vase.minutes(1);
    assert.equal(await bUnspent(lock, vout), false, `A3b earlier Vase: the other side has our 100,000 sats, and our 3 DOGE are not claimed: ${errOf(answer)}`);
    assert.equal(isSent, true);
    assert.equal(V.rec('swap:3').state, 'claimed');
    assert.equal(vase.notice() + vase.problem(), '');
  } finally {
    await doge.stop();
  }
});

/** What a Vase has left after lost browser data: the Recovery Code, or a copy of the swap from before the lock. */
const forgetSwap = ({ V, S }, { swapId, H }, isPrepared) => {
  V.storage = memoryStorage();
  if (isPrepared) S.savePendingSwap({ swapId, role: 'initiator', foreignChain: 'bitcoin', network: 'regtest', protocol: 'htlc', hashLockHex: H }, { storage: V.storage });
};

for (const [left, isPrepared] of [['the Recovery Code', false], ['a copy from before the lock', true]]) {
  swapTest(`A3b: a user who started a swap and has only ${left} left gets the other coins`, async (env) => {
    const { V, S, btc, bUnspent } = env;
    const x = await userStarts(env);
    const first = V.storage;
    forgetSwap(env, x, isPrepared);
    btc.state.dropNextTx = true; // the claim goes out, and never gets into a block
    const claim = await x.claim();
    const vase = openVase(env, V);
    await vase.minutes(1);
    await btc.mine(1);
    assert.equal(await bUnspent(x.btcLock), false, `A3b only ${left}: the 100,000 sats are not claimed: ${errOf(claim)}`);
    // The other side can still take ours, and a copy of an older device brings our lock back.
    S.mergeSwapRecords(S.listAllSwaps({ storage: first }), { storage: V.storage });
    assert.equal(V.rec(x.swapId).lockTxid, x.xpiLock, `A3b only ${left}: the older copy knows our lock, and Vase does not take it`);
    await vase.minutes(1);
    assert.equal(V.rec(x.swapId).state, 'claimed');
    // Nobody took our 1 XPI yet: the user has to open Vase at the refund time.
    assert.match(vase.notice(), /Open and unlock it after \d{4}-\d\d-\d\d \d\d:\d\d UTC/, `A3a only ${left}: our 1 XPI is in the lock, and Vase says that the swap is over`);
    assert.equal(vase.problem(), '');
    await x.otherTakesOurs();
    await vase.minutes(1);
    assert.equal(V.rec(x.swapId).state, 'claimed');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

for (const chain of ['bitcoin', 'lotus']) {
  swapTest(`A3b: the claim of a swap that this browser forgot is sent until it is in a block (${chain})`, async (env) => {
    const { A, V, btc, lotus, cp, lMined, mineL, bUnspent, lUnspent, now, prep, lockT, rawLotusSpend, secretOf } = env;
    let request;
    let isTheirs;
    if (chain === 'lotus') {
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await thiefClaims(env, x);
      request = { swapId: x.swapId, chain, hashLockHex: x.H, counterparty: cp('lotus', x.H, 1_000_000, x.TA, A.xpi, V.xpi, `${x.xpiLock}:0`) };
      isTheirs = () => lUnspent(x.xpiLock);
    } else {
      const TA = (await now()) + 6 * DAY;
      const TB = TA - 3 * DAY;
      const { swapId, hashLockHex } = await prep(A, 'bitcoin');
      const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', hashLockHex, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
      await btc.mine(6);
      await V.wallet.sync();
      const counterparty = cp('bitcoin', hashLockHex, 100_000, TA, A.btc, V.btc, theirs.lockId);
      const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', hashLockHex, 1_000_000, TB, A.xpi), counterparty }));
      assert.equal(await lMined(ours.txid), true);
      await rawLotusSpend(A, cp('lotus', hashLockHex, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
      await mineL(1);
      request = { swapId, chain, hashLockHex, counterparty };
      isTheirs = () => bUnspent(theirs.txid);
    }
    const { swapId } = request;
    V.storage = memoryStorage();
    // The site names the public secret. The claim gets lost on its way.
    btc.state.dropNextTx = true;
    if (chain === 'lotus') lotus.chronik.broadcastTx = async () => ({});
    const claim = await V.call('lotus_htlcClaim', { ...request, preimageHex: secretOf(A, swapId).preimageHex });
    delete lotus.chronik.broadcastTx;
    btc.state.dropNextTx = false;
    assert.notEqual(V.rec(swapId)?.state, 'claimed', 'nothing is in a block yet');
    const vase = openVase(env, V);
    await vase.minutes(1);
    await Promise.all([btc.mine(1), mineL(1)]);
    assert.equal(await isTheirs(), false, `A3b forgotten swap (${chain}): the other side has our coins, and theirs are not claimed: ${errOf(claim)}`);
    await vase.minutes(1);
    assert.equal(V.rec(swapId).state, 'claimed');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

for (const chain of ['bitcoin', 'lotus']) {
  swapTest(`A3a: the refund of a lock that this browser forgot is sent until it is in a block (${chain})`, async (env) => {
    const { A, V, btc, lotus, mineL, bUnspent, lUnspent, now, prep, lockT, warp } = env;
    const TA = (await now()) + 6 * DAY;
    const { swapId, hashLockHex } = await prep(V, 'bitcoin');
    await V.wallet.sync();
    const amount = chain === 'lotus' ? 1_000_000 : 100_000;
    const recipientPubkeyHex = chain === 'lotus' ? A.xpi : A.btc;
    const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, chain, hashLockHex, amount, TA, recipientPubkeyHex), responderRefundTimeUnix: TA - 3 * DAY, responderChain: chain === 'lotus' ? 'bitcoin' : 'lotus' }));
    await Promise.all([btc.mine(6), mineL(6)]);
    await warp(TA + 60);
    V.storage = memoryStorage();
    btc.state.dropNextTx = true;
    if (chain === 'lotus') lotus.chronik.broadcastTx = async () => ({});
    // The site knows the lock and its terms, and not the id that the wallet gave the swap.
    const refund = await V.call('lotus_htlcRefund', { swapId, chain, lockId: ours.lockId, terms: { hashLockHex, refundTimeUnix: TA, recipientPubkeyHex, amountAtoms: String(amount) } });
    delete lotus.chronik.broadcastTx;
    btc.state.dropNextTx = false;
    const vase = openVase(env, V);
    await vase.minutes(1);
    await Promise.all([btc.mine(1), mineL(1)]);
    assert.equal(await (chain === 'lotus' ? lUnspent : bUnspent)(ours.txid), false, `A3a forgotten lock (${chain}): the refund got lost, and our coins stay locked: ${errOf(refund)}`);
    await vase.minutes(1);
    assert.equal(V.rec(swapId).state, 'refunded');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

swapTest('A3b: a site that forgot the id of the wallet gets the claim and the refund of the swap', async (env) => {
  const { V, btc, bUnspent, lUnspent, mineL, warp } = env;
  const [x, y] = [await userStarts(env), await userStarts(env)];
  const swapId = '4b1c9a52-7a53-4c0f-9d5e-0d6f3c1b2a77'; // what the site calls it
  const claim = await V.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: x.H, counterparty: x.terms });
  await btc.mine(1);
  assert.equal(await bUnspent(x.btcLock), false, `A3b id of the site: the 100,000 sats are not claimed: ${errOf(claim)}`);
  await warp(y.TA + 60);
  accepted(await V.call('lotus_htlcRefund', { swapId, chain: 'lotus', lockId: y.xpiLock }));
  await mineL(1);
  assert.deepEqual([await lUnspent(x.xpiLock), await lUnspent(y.xpiLock)], [true, false]);
  assert.equal(V.rec(swapId), null);
});

swapTest('A3b: when only the lock of the other side is known and they take it back, Vase says where our coins are', async (env) => {
  const { V, btc, warp } = env;
  const x = await userStarts(env);
  forgetSwap(env, x);
  btc.state.failing = () => 503;
  await x.claim();
  btc.state.failing = null;
  btc.state.dropNextTx = true;
  await x.claim();
  await warp(x.TB + 60);
  await btc.mineOnly([btcRefundOfThief(env, { ...x, refundAt: x.TB })]);
  const vase = openVase(env, V);
  await vase.minutes(1);
  assert.match(vase.problem(), /does not know your own lock: take your coins back on the site/, 'A3b forgotten lock: Vase does not say that our 1 XPI is still locked');
  assert.doesNotMatch(vase.notice() + vase.problem(), /finishes|Retrying/);
});

swapTest('A3b: a claim that shows the secret while the lock waits for its answer stops the lock', async (env) => {
  const { A, V, U, btc, now, prep, lockT, cp } = env;
  const TA = (await now()) + 6 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  const { address } = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: V.btc, senderPubkeyHex: A.btc, refundTimeUnix: TA - 3 * DAY });
  const txid = await btc.fundAddress(address, 0.00005);
  await btc.mine(6);
  await V.wallet.sync();
  const lock = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TA - 3 * DAY, responderChain: 'bitcoin' }, { approve: async () => {
    accepted(await V.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: H, counterparty: { ...cp('bitcoin', H, 5_000, TA - 3 * DAY, A.btc, V.btc), txid } }));
    return { approved: true };
  } });
  assert.match(errOf(lock), /REFUSED.*already been used/, 'A3b two questions: 1 XPI is locked for a secret that everybody knows');
  assert.equal(V.rec(swapId).counterparty.txid, txid);
});

/** Blocks without the transactions that wait, until the median time of Lotus is `time`. */
async function emptyLotusUntil({ lotus, miner }, time) {
  await lotus.rpc('setmocktime', [time + 1]);
  for (let i = 0; i < 12; i += 1) await lotus.rpc('generateblock', [miner, []]);
  await delay(500);
}

/** Another device of the user: it has the copy from the account, and no list of the payments of the first one. */
async function openSecondDevice(env, person) {
  const second = memoryStorage();
  await copyThroughAccount(env, person, person.storage, second);
  const { store } = person.wallet;
  store.save(JSON.stringify({ ...JSON.parse(store.load()), pending: [], sends: [] }));
  person.storage = second;
}

for (const device of ['second', 'first']) {
  swapTest(`A3a: an XPI lock of the change of a payment comes back to the user when both never came, on the ${device} device`, async (env) => {
    const { A, V, btc, lotus, now, prep, lockT, cp, warp, mineL, rawLotusSpend, secretOf } = env;
    const TA = (await now()) + 40 * DAY;
    const TB = TA - 20 * DAY;
    const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
    const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
    await btc.mine(6);
    await A.wallet.sync();
    await V.wallet.sync();
    // The user pays somebody, and only the change of that is left for the lock.
    const payment = await V.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: (await V.wallet.getBalance()) - 50_000_000n, root: '77'.repeat(32) }] });
    await delay(300);
    const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
    assert.ok(Object.keys(V.rec(swapId).lockInputs).every((id) => id.startsWith(payment.txid)), 'the lock has only the change of the payment');
    const old = [payment.txid, ours.txid].map((id) => V.wallet.state.pending.find((send) => send.txid === id).raw);
    if (device === 'second') await openSecondDevice(env, V);
    // A node drops what waits for 2 weeks, once something new comes.
    await emptyLotusUntil(env, (await now()) + 15 * DAY);
    await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 1_000_000n, root: '66'.repeat(32) }] });
    assert.equal((await lotus.rpc('getrawmempool')).length, 1);
    await mineL(1);

    await warp(TB + 60);
    V.wallet = await V.openWallet();
    const vase = openVase(env, V);
    for (let i = 0; i < 4; i += 1) {
      await vase.minutes(1);
      await mineL(1);
    }
    await warp(TA + 60);
    await btc.mineOnly([btcSpendOfThief(env, { txid: theirs.txid, sats: 100_000, script: btcHtlc(env, H, A, V, TA).redeemScript, locktime: TA })]);
    for (const raw of old) await lotus.chronik.broadcastTx(raw).catch(() => {});
    const stolen = await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex).then(() => 'mined', (err) => err.message);
    assert.notEqual(stolen, 'mined', 'A3a lost payment: the other side took their 100,000 sats back, and then mined our old payment, our old lock and their claim of 1 XPI');
    assert.equal(V.rec(swapId).state, 'refunded');
    assert.equal(vase.notice() + vase.problem(), '');
  });
}

/** The sender of a waiting deposit replaces it with a higher fee. That kills what comes after it. */
async function replaceDeposit({ V, btc }, deposit) {
  const old = await btc.rpc('getrawtransaction', [deposit, true]);
  const inputs = old.vin.map(({ txid, vout }) => ({ txid, vout, sequence: 0xfffffffd }));
  const outputs = Object.fromEntries(old.vout.map(({ scriptPubKey: { address }, value }) => [address, address === V.btcAddr ? value : Number((value - 0.0002).toFixed(8))]));
  const { hex } = await btc.rpc('signrawtransactionwithwallet', [await btc.rpc('createrawtransaction', [inputs, outputs])], 'miner');
  const replacement = await btc.rpc('sendrawtransaction', [hex]);
  assert.deepEqual(await btc.rpc('getrawmempool'), [replacement]);
  return { replacement, oldTx: old.hex };
}
const sendDeposit = ({ V, btc }) => btc.rpc('sendtoaddress', [V.btcAddr, 0.002, '', '', false, true, null, 'unset', null, 2], 'miner');

swapTest('A3a: a BTC lock whose deposit was replaced by its sender does not stay open for ever', async (env) => {
  const { A, V, btc, now, prep, lockT, warp } = env;
  await leaveCoins(env, []);
  const deposit = await sendDeposit(env);
  const TA = (await now()) + 6 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'lotus');
  accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, A.btc), responderRefundTimeUnix: TA - 3 * DAY, responderChain: 'lotus' }));
  assert.ok(Object.keys(V.rec(swapId).lockInputs).every((id) => id.startsWith(deposit)), 'the lock has only the deposit');
  const { replacement } = await replaceDeposit(env, deposit);
  await warp(TA + 60);
  await btc.mine(1);
  const vase = openVase(env, V);
  await vase.minutes(2);
  assert.equal(V.rec(swapId).state, 'refunded', 'A3a replaced deposit: our lock can never be mined and the user has the coins, but Vase says that the swap is open');
  assert.equal(V.rec(swapId).refundTxid, replacement);
  assert.equal(vase.notice() + vase.problem(), '');
});

swapTest('A3a: a deposit of the other side that waits for ever does not hold up our own coin of a lost lock', async (env) => {
  const { V, btc, warp } = env;
  await leaveCoins(env, [60_000]);
  const deposit = await sendDeposit(env);
  let sent;
  const x = await lockThatNeverCame(env, { onSent: async () => {
    sent = await replaceDeposit(env, deposit);
    await btc.rpc('prioritisetransaction', [sent.replacement, 0, -10_000_000]); // no miner takes it
  }, waits: 1 });
  assert.equal(Object.keys(V.rec(x.swapId).lockInputs).length, 2);
  const vase = openVase(env, V);
  await warp(x.TB + 60);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  await thiefTakesXpiBack(env, x);
  assert.notEqual(await x.mineLockAndClaim([sent.oldTx]), 'mined', 'A3a waiting deposit: the other side took their 1 XPI back, and then mined their deposit, our old lock and their claim');
});

swapTest('A3a: an XPI lock whose deposit was taken back by its sender does not stay open for ever', async (env) => {
  const { A, V, btc, lotus, now, prep, lockT, cp, warp, mineL, miner } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  await A.wallet.sync();
  await V.wallet.sync();
  // The user keeps too little XPI, and gets the rest from the other side.
  await V.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: (await V.wallet.getBalance()) - 900_000n, root: '77'.repeat(32) }] });
  await delay(300);
  await mineL(1);
  const value = (await A.wallet.getBalance()) - 50_000_000n;
  const [root] = V.wallet.chronikWatchTargets().branchRoots;
  // One coin of the other side, spent in two ways.
  const back = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value, root: '66'.repeat(32) }], broadcast: false });
  await A.wallet.forgetSwapLock(back.txid);
  const deposit = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value, root }], broadcast: false });
  await lotus.chronik.broadcastTx(deposit.rawTransactions[0]);
  await delay(300);
  await V.wallet.sync();
  accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  assert.ok(Object.keys(V.rec(swapId).lockInputs).some((id) => id.startsWith(deposit.txid)), 'the lock needs the deposit');
  await lotus.rpc('generateblock', [miner, back.rawTransactions]);
  await delay(300);
  assert.deepEqual(await lotus.rpc('getrawmempool'), []);
  await warp(TB + 60);
  V.wallet = await V.openWallet();
  const vase = openVase(env, V);
  await vase.minutes(2);
  assert.equal(V.rec(swapId).state, 'refunded', 'A3a deposit taken back: our lock can never be mined, but Vase says that the swap is open');
  assert.equal(V.rec(swapId).refundTxid, back.txid);
  assert.equal(vase.notice() + vase.problem(), '');
});

/** A Bitcoin node drops what waits for 2 weeks, once something new comes. */
async function forgetMempool({ btc, now }) {
  await btc.rpc('setmocktime', [(await now()) + 15 * DAY]);
  const txid = await btc.rpc('sendtoaddress', [await btc.rpc('getnewaddress', [], 'miner'), 0.001], 'miner');
  assert.deepEqual(await btc.rpc('getrawmempool'), [txid]);
}

swapTest('A3a: a BTC lock of our own refund does not stay open for ever when the refund goes out again with another fee', async (env) => {
  const { A, V, btc, warp } = env;
  await leaveCoins(env, [200_000]);
  const first = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6, ourDays: 1, theirDays: 9 });
  await warp(first.TB + 60);
  await leaveCoins(env, []);
  await V.auto();
  const [refund] = await btc.rpc('getrawmempool');
  const [out] = (await btc.rpc('getrawtransaction', [refund, true])).vout;
  assert.equal(out.scriptPubKey.address, V.btcAddr);
  const x = await lockThatNeverCame(env, { sats: 50_000, theirDays: 3, ourDays: 1, onSent: () => forgetMempool(env) });
  assert.deepEqual(Object.keys(V.rec(x.swapId).lockInputs), [`${refund}:0`]);
  btc.state.feeRate = 25;
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  await vase.minutes(1);
  assert.equal(V.rec(first.swapId).state, 'refunded');
  assert.notEqual(V.rec(first.swapId).refundTxid, refund);
  await warp(x.TB + 20 * DAY);
  await vase.minutes(3);
  assert.equal(V.rec(x.swapId).state, 'refunded', 'A3a new refund: our lock can never be mined and the user has the coins, but Vase says that the swap is open');
  assert.equal(vase.notice() + vase.problem(), '');
});

for (const kind of ['refuses to list them', 'lists only 50 of them']) {
  swapTest(`A3a: the user can lock their BTC with more than 500 coins at their address, on a server that ${kind}`, async (env) => {
    const { A, V, btc, now, prep, lockT } = env;
    await leaveCoins(env, []);
    await flood(env, V.btcAddr, 501);
    await btc.fundAddress(V.btcAddr, 0.01);
    await btc.mine(1);
    if (kind.startsWith('refuses')) btc.state.failing = (_method, path) => path === `/address/${V.btcAddr}/utxo` && 400;
    else btc.state.maxAddressUtxos = 50;
    const TA = (await now()) + 6 * DAY;
    const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
    const answer = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, A.btc), responderRefundTimeUnix: TA - 3 * DAY, responderChain: 'lotus' });
    assert.ok(answer.result, `A3a many coins: the user has 0.01 BTC, and cannot lock 100,000 sats of it: ${errOf(answer)}`);
    assert.equal((await btc.rpc('getrawtransaction', [answer.result.txid, true])).vin.length, 1, 'the lock takes the big coin');
  });
}

/** XPI at `root`, `value` atoms, in a block. */
async function lockXpiAt({ A, lMined }, root, value = 1_000_000n) {
  await A.wallet.sync();
  const { txid } = await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value, root }] });
  assert.equal(await lMined(txid), true);
  return txid;
}

/** A lock with a txid in the upper half, so that about every other coin is listed before it. */
async function lockListedLate(env, root) {
  for (let value = 1_000_000n; value < 1_000_024n; value += 1n) {
    const txid = await lockXpiAt(env, root, value);
    if (txid > '8') return { txid, value };
  }
  return assert.fail('precondition: a lock that the server lists late');
}

/** A new coin of the amount of the lock `txid`, that the Lotus server lists before it. */
async function hideXpiLock(env, root, { txid, value }) {
  for (let i = 0; i < 24; i += 1) if ((await lockXpiAt(env, root, value)) < txid) return;
  assert.fail('precondition: a coin that the server lists before the lock');
}

/** A coin straight out of a mined block at `root`, and then a lock of the same amount that the server lists after it. */
async function lockAfterMinedXpi(env, root, lock) {
  const { lotus, mineL } = env;
  for (let i = 0; i < 24; i += 1) {
    await mineL(1, encodeLotusRawAddress('rxpi', 0, fromHex(root)));
    const height = Number(await lotus.rpc('getblockcount'));
    const mined = (await lotus.chronik.branchUtxos({ anyBranch: [root], pageSize: 100 })).items.map((item) => item.record).find((out) => Number(out.creation.height) === height);
    const txid = await lock(BigInt(mined.value));
    if (txid > mined.txid) return { txid, value: BigInt(mined.value) };
  }
  return assert.fail('precondition: a lock that the server lists after the mined coin');
}

/** The user starts with BTC. The other side locks XPI with `lock(root)`, 8 blocks deep. The PadmaSwap page names a lock by its txid alone. */
async function userStartsWithBtc(env, lock) {
  const { A, V, U, btc, now, prep, lockT, cp, mineL } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, A.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TB });
  const { txid, value } = await lock(root);
  await mineL(8);
  const { lockId: _, ...counterparty } = cp('lotus', H, Number(value), TB, A.xpi, V.xpi);
  return { swapId, root, txid, value, TB, claim: (over) => V.call('lotus_htlcClaim', { swapId, chain: 'lotus', lockId: txid, hashLockHex: H, counterparty }, over) };
}

swapTest('A3a: new coins of the same amount never hide the XPI of the other side', async (env) => {
  const { V, lUnspent, mineL } = env;
  const x = await userStartsWithBtc(env, (root) => lockListedLate(env, root));
  await hideXpiLock(env, x.root, x);
  const claim = await x.claim();
  assert.ok(claim.result, `A3a equal XPI coin: their lock is 8 blocks deep, and Vase does not claim it: ${errOf(claim)}`);
  await mineL(1);
  assert.equal(await lUnspent(x.txid), false);
  await V.auto();
  assert.equal(V.rec(x.swapId).state, 'claimed');
});

swapTest('A3a: XPI straight out of a mined block never hides the XPI of the other side', async (env) => {
  const { lUnspent, mineL } = env;
  const x = await userStartsWithBtc(env, (root) => lockAfterMinedXpi(env, root, (value) => lockXpiAt(env, root, value)));
  const claim = await x.claim();
  assert.ok(claim.result, `A3a mined XPI coin: the user can claim their lock now, and Vase does not: ${errOf(claim)}`);
  await mineL(1);
  assert.equal(await lUnspent(x.txid), false);
});

swapTest('A3a: the user can answer an XPI lock with new coins of the same amount beside it', async (env) => {
  const { A, V, U, now, prep, lockT, cp, mineL } = env;
  const TA = (await now()) + 6 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TA });
  const lock = await lockListedLate(env, root);
  await mineL(8);
  await hideXpiLock(env, root, lock);
  const answer = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA - 3 * DAY, A.btc), counterparty: cp('lotus', H, lock.value, TA, A.xpi, V.xpi, lock.txid) });
  assert.ok(answer.result, `A3a answer: their lock is 8 blocks deep, and Vase does not answer it: ${errOf(answer)}`);
});

swapTest('A3a: BTC straight out of a mined block never hides the BTC of the other side', async (env) => {
  const { A, V, btc, bUnspent, cp } = env;
  const x = await userStarts(env, { sats: 200_000 });
  const { address } = btcHtlc(env, x.H, A, V, x.TB);
  const [block] = await btc.rpc('generatetoaddress', [1, address]);
  const [mined] = (await btc.rpc('getblock', [block, 2])).tx;
  await btc.mine(1);
  const lock = await btc.rpc('sendtoaddress', [address, mined.vout[0].value], 'miner');
  await btc.mine(8);
  const { lockId: _, ...counterparty } = cp('bitcoin', x.H, Math.round(mined.vout[0].value * 1e8), x.TB, A.btc, V.btc);
  const claim = await V.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'bitcoin', lockId: 'the-id-of-the-page', hashLockHex: x.H, counterparty });
  assert.ok(claim.result, `A3a mined BTC coin: the user can claim their lock now, and Vase does not: ${errOf(claim)}`);
  await btc.mine(1);
  const { vout } = await btc.rpc('getrawtransaction', [lock, true]);
  assert.equal(await bUnspent(lock, vout.findIndex((out) => out.scriptPubKey.address === address)), false); // the change can come first
});

swapTest('A3a: a new coin of the same amount never hides the BTC of the other side on a server that lists only the newest coins', async (env) => {
  const { A, V, btc, bUnspent } = env;
  const x = await userStarts(env);
  const { address } = btcHtlc(env, x.H, A, V, x.TB);
  await btc.dustAddress(address, 60);
  await btc.fundAddress(address, 0.001);
  btc.state.newestAddressUtxos = 50;
  const { lockId: _, ...counterparty } = x.terms;
  const claim = await V.call('lotus_htlcClaim', { swapId: x.swapId, chain: 'bitcoin', lockId: 'the-id-of-the-page', hashLockHex: x.H, counterparty });
  assert.ok(claim.result, `A3a newest coins: their lock is deep enough, and Vase does not claim it: ${errOf(claim)}`);
  await btc.mine(1);
  assert.equal(await bUnspent(x.btcLock), false);
});

for (const chain of ['bitcoin', 'lotus']) {
  swapTest(`A3a: a coin straight out of a mined block never stops the refund of a lock that this browser forgot (${chain})`, async (env) => {
    const { A, V, U, S, btc, mineL, bUnspent, lUnspent, now, prep, lockT, warp } = env;
    const TA = (await now()) + 6 * DAY;
    const { swapId, hashLockHex } = await prep(V, 'bitcoin');
    const prepared = V.storage.getItem(S.SWAP_LEDGER_STORAGE_KEY);
    const recipientPubkeyHex = chain === 'lotus' ? A.xpi : A.btc;
    const lockOurs = async (amount) => accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, chain, hashLockHex, Number(amount), TA, recipientPubkeyHex), responderRefundTimeUnix: TA - 3 * DAY, responderChain: chain === 'lotus' ? 'bitcoin' : 'lotus' })).txid;
    let lock;
    if (chain === 'lotus') {
      const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex, senderPubkeyHex: V.xpi, hashLockHex, refundTimeUnix: TA });
      lock = await lockAfterMinedXpi(env, root, async (value) => {
        V.storage = memoryStorage();
        V.storage.setItem(S.SWAP_LEDGER_STORAGE_KEY, prepared);
        await V.wallet.sync();
        const ours = await lockOurs(value);
        await mineL(1);
        return ours;
      });
    } else {
      const [block] = await btc.rpc('generatetoaddress', [1, btcHtlc(env, hashLockHex, V, A, TA).address]);
      const [mined] = (await btc.rpc('getblock', [block, 2])).tx;
      await btc.fundAddress(V.btcAddr, mined.vout[0].value + 0.01);
      await btc.mine(1);
      const value = BigInt(Math.round(mined.vout[0].value * 1e8));
      lock = { txid: await lockOurs(value), value };
      await btc.mine(1);
    }
    await warp(TA + 60);
    V.storage = memoryStorage();
    const refund = await V.call('lotus_htlcRefund', { swapId, chain, lockId: 'the-id-of-the-page', terms: { hashLockHex, refundTimeUnix: TA, recipientPubkeyHex, amountAtoms: String(lock.value) } });
    assert.ok(refund.result, `A3a mined coin (${chain}): our coins can be taken back now, and Vase does not: ${errOf(refund)}`);
    await Promise.all([btc.mine(1), mineL(1)]);
    assert.equal(await (chain === 'lotus' ? lUnspent : bUnspent)(lock.txid), false);
  });
}

swapTest('A3b: a user with many notes at their payments finishes the swap with another device', async (env) => {
  const { A, V, btc, lUnspent, mineL } = env;
  const { savePaymentAnnotation } = await import('../src/notes.js');
  const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
  for (let i = 0; i < 1_000; i += 1) {
    savePaymentAnnotation('aa'.repeat(32), i.toString(16).padStart(64, '0'), { note: 'n'.repeat(240), tag: 'shop' }, V.storage);
  }
  const second = memoryStorage();
  await copyThroughAccount(env, V, V.storage, second).catch(() => {}); // Vase opens the wallet all the same
  V.storage = second;
  await thiefClaims(env, x);
  await btc.mine(1);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await mineL(1);
  await vase.minutes(1);
  if (await lUnspent(x.xpiLock)) await thiefTakesXpiBack(env, x);
  assert.equal(V.rec(x.swapId)?.state, 'claimed', 'A3b many notes: the other side took our 100,000 sats and their own 1 XPI back, because the other device does not know the swap');
});

for (const reason of ['the storage is full', 'the browser ends']) {
  swapTest(`A3b: when ${reason} before the swap is saved, no XPI of the user stays in a lock that was never sent`, async (env) => {
    const { A, V, S, U, btc, now, prep, lockT, cp } = env;
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
    const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
    await btc.mine(6);
    await V.wallet.sync();
    const { spendable } = await V.wallet.balance();
    const lock = () => V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', H, 100_000, TA, A.btc, V.btc, theirs.lockId) });

    let answer;
    if (reason === 'the storage is full') {
      const { setItem } = V.storage;
      V.storage.setItem = (key, value) => {
        if (key === S.SWAP_LEDGER_STORAGE_KEY) throw new Error('QuotaExceededError');
        setItem(key, value);
      };
      answer = await lock();
      V.storage.setItem = setItem;
    } else {
      const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: A.xpi, senderPubkeyHex: V.xpi, hashLockHex: H, refundTimeUnix: TB });
      await new Promise((onSigned) => {
        V.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: 1_000_000n, root }], memoLabel: `htlc:${swapId}`, onSigned: () => { onSigned(); return new Promise(() => {}); } });
      });
      const { store } = V.wallet;
      V.wallet = await V.openWallet();
      await V.wallet.sync();
      assert.notEqual((await V.wallet.balance()).spendable, spendable, 'another window can still be saving it');
      const state = JSON.parse(store.load());
      store.save(JSON.stringify({ ...state, pending: state.pending.map((send) => (send.unsavedSince ? { ...send, unsavedSince: send.unsavedSince - 120_000 } : send)) }));
    }
    const vase = openVase(env, V);
    await vase.minutes(1);
    await V.wallet.finishPending();
    await V.wallet.sync();
    assert.equal((await V.wallet.balance()).spendable, spendable, `A3b not saved (${reason}): the coins of a lock that no node ever got are gone from the balance`);
    if (answer) assert.match(answer.error.message, /QuotaExceededError/, 'the site gets the reason');
    accepted(await lock());
    assert.equal(V.rec(swapId).state, 'responder_locked');
  });
}

/** Every node of Bitcoin Core from 28 on, and most miners, let a higher fee replace any transaction. */
const FULL_RBF = { feeArgs: ['-fallbackfee=0.0001', '-mempoolfullrbf=1'] };
const isMined = async ({ btc }, txid) => Boolean((await btc.rpc('getrawtransaction', [txid, true]).catch(() => ({}))).confirmations);
const sendBtc = ({ btc }, raw) => btc.rpc('sendrawtransaction', [raw, 0]).catch((err) => err.message);

/** The other side starts with a BTC lock of `sats`, and the user answers with a lock of `atoms` XPI. */
async function userAnswersWithXpi(env, { sats = 100_000, atoms = 1_000_000 } = {}) {
  const { A, V, btc, now, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, sats, TA, V.btc), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
  await btc.mine(6);
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, atoms, TB, A.xpi), counterparty: cp('bitcoin', H, sats, TA, A.btc, V.btc, theirs.lockId) }));
  assert.equal(await lMined(ours.txid), true);
  return {
    swapId, H, TA, TB, xpiLock: ours.txid, btcLock: theirs.txid,
    /** The other side takes our XPI. Now the secret is public. */
    async takesOurs() {
      await rawLotusSpend(A, cp('lotus', H, atoms, TB, V.xpi, A.xpi), ours.txid, atoms, 'claim', secretOf(A, swapId).preimageHex);
      await mineL(1);
    },
    refund: (fee) => btcSpendOfThief(env, { txid: theirs.txid, sats, fee, script: btcHtlc(env, H, A, V, TA).redeemScript, locktime: TA, sequence: 0xfffffffd }),
  };
}

for (const [name, isPageDown, options] of [['', false, FULL_RBF], [' and the fee page is down, also after a reload', true, FULL_RBF], [' on a node that replaces only what allows it', false]]) {
  swapTest(`A3b: a BTC claim that waits with a low fee pays more when the fees go up${name}`, async (env) => {
    const { V, btc } = env;
    const { mineWhatPays, until } = minersWantHighFees(env);
    const x = await userAnswersWithXpi(env);
    btc.state.feeRate = isPageDown ? null : 1;
    await x.takesOurs();
    let vase = openVase(env, V);
    await vase.minutes(1);
    assert.ok(V.rec(x.swapId).pendingClaimTxid);
    if (!isPageDown) btc.state.feeRate = 50;
    for (let i = 0; i < 12; i += 1) {
      if (i === 5) { V.wallet = await V.openWallet(); vase = openVase(env, V); }
      await vase.minutes(1);
      await mineWhatPays();
    }
    await until(x.TA + 61);
    await vase.minutes(1);
    const theirs = await sendBtc(env, x.refund(20_000));
    await mineWhatPays();
    assert.equal(await isMined(env, theirs), false, 'A3b low fee: our claim waited for 6 days with an open Vase, and the other side has our 1 XPI and their 100,000 sats back');
    assert.equal(V.rec(x.swapId).state, 'claimed', 'A3b low fee: no block has our claim after 6 days');
  }, options);
}

swapTest('A3b: the claim of the user who started the swap pays more when the fees go up', async (env) => {
  const { V, btc } = env;
  const { mineWhatPays, until } = minersWantHighFees(env);
  const x = await userStarts(env);
  btc.state.feeRate = 1;
  accepted(await x.claim());
  btc.state.feeRate = 50;
  const vase = openVase(env, V);
  for (let i = 0; i < 5; i += 1) { await vase.minutes(1); await mineWhatPays(); }
  await until(x.TB + 61);
  await vase.minutes(1);
  const theirs = await sendBtc(env, btcRefundOfThief(env, { H: x.H, btcLock: x.btcLock, refundAt: x.TB, fee: 20_000 }));
  await mineWhatPays();
  if (await isMined(env, theirs)) await x.otherTakesOurs();
  assert.equal(await isMined(env, theirs), false, 'A3b low fee: the claim of the user waited for 3 days with an open Vase, and the other side has their 100,000 sats back and our 1 XPI');
}, FULL_RBF);

swapTest('A3b: a claim gets into a block when no miner takes less than 300 sat/vB', async (env) => {
  const { V, btc } = env;
  const x = await userAnswersWithXpi(env, { sats: 5_000_000 });
  btc.state.feeRate = 330;
  await x.takesOurs();
  const mineWhatPays = async () => {
    const pool = Object.values(await btc.rpc('getrawmempool', [true]));
    await (pool.some((tx) => (tx.fees.ancestor * 1e8) / tx.ancestorsize >= 300) ? btc.mine(1) : btc.mineOnly([]));
  };
  const vase = openVase(env, V);
  for (let i = 0; i < 6; i += 1) { await vase.minutes(1); await mineWhatPays(); }
  await btc.rpc('setmocktime', [x.TA + 61]);
  for (let i = 0; i < 12; i += 1) await btc.mineOnly([]);
  const theirs = await sendBtc(env, x.refund(70_000));
  await mineWhatPays();
  assert.equal(await isMined(env, theirs), false, 'A3b high fees: Vase never pays more than 200 sat/vB, and the other side has our 1 XPI and their 5,000,000 sats back');
}, FULL_RBF);

for (const [fee, sats] of [[60_000, 5_000_000], [1_100_000, 2_000_000], [60_000, 100_000]]) {
  swapTest(`A3b: our claim takes the place of a refund that waits and pays ${fee} of ${sats} sats`, async (env) => {
    const { V, btc } = env;
    const x = await userAnswersWithXpi(env, { sats });
    await btc.rpc('setmocktime', [x.TA + 61]);
    for (let i = 0; i < 12; i += 1) await btc.mineOnly([]);
    await x.takesOurs();
    const theirs = await sendBtc(env, x.refund(fee));
    assert.match(theirs, /^[0-9a-f]{64}$/, 'their refund waits');
    await openVase(env, V).minutes(2);
    await btc.mine(1);
    assert.equal(await isMined(env, theirs), false, `A3b their refund: Vase does not pay more than ${fee} sats, and the other side has our 1 XPI and the rest of their coins`);
  }, FULL_RBF);
}

for (const name of ['our BTC refund', 'the return of a lost BTC lock']) {
  swapTest(`A3a: ${name} that waits with a low fee pays more when the fees go up`, async (env) => {
    const { A, V, btc, mineL, now, prep, lockT, cp, lMined, secretOf } = env;
    const { mineWhatPays, until } = minersWantHighFees(env);
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = await prep(A, 'lotus');
    await A.wallet.sync();
    const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
    assert.equal(await lMined(theirs.txid), true);
    await mineL(8);
    const isLost = name !== 'our BTC refund';
    btc.state.dropNextTx = isLost;
    const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TB, A.btc), counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, theirs.lockId) }));
    const lockTx = btc.state.lastTx;
    if (!isLost) await btc.mine(6);
    await until(TB + 61);
    btc.state.feeRate = 1;
    const vase = openVase(env, V);
    await vase.minutes(1);
    assert.ok(V.rec(swapId).pendingRefundTxid);
    btc.state.feeRate = 50;
    for (let i = 0; i < 5; i += 1) { await vase.minutes(1); await mineWhatPays(); }
    await until(TA + 61);
    const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: H, refundTimeUnix: TA };
    assert.equal(await lMined(await lotusRefundOfThief(env, terms, theirs.txid, 1_000_000, 'cd'.repeat(32))), true);
    const claim = btcSpendOfThief(env, { txid: ours.txid, sats: 100_000, fee: 20_000, script: btcHtlc(env, H, V, A, TB).redeemScript, preimageHex: secretOf(A, swapId).preimageHex });
    const isStolen = isLost
      ? await btc.mineOnly([lockTx, claim]).then(() => true, () => false)
      : await sendBtc(env, claim).then(async (txid) => { await mineWhatPays(); return isMined(env, txid); });
    assert.equal(isStolen, false, `A3a low fee: ${name} waited for 3 days with an open Vase, and the other side has their 1 XPI back and our 100,000 sats`);
    await vase.minutes(1);
    assert.equal(V.rec(swapId).state, 'refunded');
  }, FULL_RBF);
}

swapTest('A3a: our refund takes the place of a claim of the other side who has their own coins back', async (env) => {
  const { A, V, btc, lMined, secretOf } = env;
  const { until } = minersWantHighFees(env);
  const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
  await until(x.TA + 61);
  const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA };
  assert.equal(await lMined(await lotusRefundOfThief(env, terms, x.xpiLock, 1_000_000, 'cd'.repeat(32))), true);
  const theirs = await sendBtc(env, btcSpendOfThief(env, { txid: x.lock.txid, sats: 100_000, fee: 20_000, sequence: 0xfffffffd, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex }));
  assert.match(theirs, /^[0-9a-f]{64}$/, 'their claim waits');
  const vase = openVase(env, V);
  await vase.minutes(2);
  await btc.mine(1);
  assert.equal(await isMined(env, theirs), false, 'A3a their claim: it waited in no block, and the other side has their 1 XPI back and our 100,000 sats');
  await vase.minutes(2);
  assert.equal(V.rec(x.swapId).state, 'refunded');
}, FULL_RBF);

const FULL_BLOCKS = { lotusArgs: ['-regtestblocksizefloor=36000'] };
/** Somebody pays 5,000 XPI for each of `blocks` full Lotus blocks. Then the node asks a claim of anybody for about 31 XPI. */
async function fillBlocks({ lotus, mineL, dust }, blocks = 20) {
  const page = await lotus.chronik.branchUtxos({ anyBranch: [dust.dest.root], pageSize: 100 });
  const coin = page.items.map(({ record }) => record).find((record) => !record.spend && BigInt(record.value) > 100_000_000_000n);
  let input = { txid: coin.txid, outIdx: Number(coin.outIdx), value: BigInt(coin.value), secret: dust.secret };
  for (let i = 0; i < blocks; i += 1) {
    const small = Array.from({ length: 230 }, () => ({ kind: 'spendable', value: 20_000n, root: '5a'.repeat(32) }));
    const value = input.value - 230n * 20_000n - 5_000_000_000n;
    const { txid, raw } = dust.codec.signTransaction({ inputs: [input], outputs: [{ kind: 'spendable', value, root: dust.dest.root }, ...small] });
    await lotus.rpc('sendrawtransaction', [raw, 1_000_000]);
    await mineL(1);
    input = { ...input, txid, outIdx: 0, value };
  }
}

swapTest('A3a: our refund of 1000 XPI goes out when Lotus blocks are full and it costs more than 10 XPI', async (env) => {
  const { V, warp, lUnspent } = env;
  const x = await userAnswersWithXpi(env, { atoms: 1_000_000_000 });
  await warp(x.TB + 60);
  await fillBlocks(env);
  const vase = openVase(env, V);
  for (let i = 0; i < 3; i += 1) { await vase.minutes(1); await fillBlocks(env, 1); }
  assert.equal(await lUnspent(x.xpiLock), false, 'A3a full blocks: our 1000 XPI stay in the lock, and the other side can take them after they have their 100,000 sats back');
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');
}, FULL_BLOCKS);

swapTest('A3b: our claim of 1000 XPI goes out when Lotus blocks are full and it costs more than 10 XPI', async (env) => {
  const { A, V, btc, mineL, now, prep, lockT, cp, lMined, lUnspent } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const atoms = 1_000_000_000;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  await A.wallet.sync();
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, atoms, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
  assert.equal(await lMined(theirs.txid), true);
  await mineL(8);
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, 100_000, TB, A.btc), counterparty: cp('lotus', H, atoms, TA, A.xpi, V.xpi, theirs.lockId) }));
  await btc.mine(6);
  await fillBlocks(env);
  accepted(await A.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: H, counterparty: cp('bitcoin', H, 100_000, TB, V.btc, A.btc, ours.lockId) }));
  await btc.mine(1);
  const vase = openVase(env, V);
  for (let i = 0; i < 3; i += 1) { await vase.minutes(1); await fillBlocks(env, 1); }
  assert.equal(await lUnspent(theirs.txid), false, 'A3b full blocks: the other side has our 100,000 sats, and can take their 1000 XPI back too');
  await vase.minutes(1);
  assert.equal(V.rec(swapId).state, 'claimed');
}, FULL_BLOCKS);

/** The server takes the next transaction, and its answer gets lost. `end` says how many it took. */
function loseNextAnswer() {
  const { fetch: send } = globalThis;
  let lost = 0;
  globalThis.fetch = async (url, init) => {
    const res = await send(url, init);
    if (lost > 0 || init?.method !== 'POST' || !String(url).endsWith('/tx') || !res.ok) return res;
    lost += 1;
    return new Response('', { status: 504 });
  };
  return () => { globalThis.fetch = send; return lost; };
}

/**
 * Our BTC lock `x` never came, and at its refund time `wait` leaves what spends its coin in the mempool at 1 sat/vB.
 * Then the fees go up. After 3 days with an open Vase the other side has their XPI back, and mines our lock.
 * `rate`: what the fee page says then. `before`: what they have to mine before our lock.
 */
async function returnWaits(env, wait, label, { lock, before = () => [], rate = 50, checks = 5, blocks = 1 } = {}) {
  const { A, V, btc, lMined } = env;
  const { mineWhatPays, until } = minersWantHighFees(env);
  const x = await lockThatNeverCame(env, lock);
  btc.state.feeRate = 1;
  await until(x.TB + 61);
  await wait(x);
  assert.equal((await btc.rpc('getrawmempool')).length, 1);
  btc.state.feeRate = rate;
  const vase = openVase(env, V);
  for (let i = 0; i < checks; i += 1) {
    await vase.minutes(1);
    for (let n = 0; n < blocks; n += 1) await mineWhatPays();
  }
  await until(x.TA + 61);
  const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA };
  assert.equal(await lMined(await lotusRefundOfThief(env, terms, x.xpiLock, 1_000_000, 'cd'.repeat(32))), true);
  const stolen = await x.mineLockAndClaim(before());
  assert.notEqual(stolen, 'mined', `A3a ${label}: Vase was open for 3 days; the other side has their 1 XPI back, and mined our old lock with their claim of 100,000 sats`);
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  return { x, vase };
}

swapTest('A3a: the return of a lost BTC lock pays more when the fees go up, also when the answer to it got lost', (env) => returnWaits(env, async () => {
  const end = loseNextAnswer();
  await openVase(env, env.V).minutes(1);
  assert.equal(end(), 1);
}, 'lost answer'), FULL_RBF);

swapTest('A3a: the return of a lost BTC lock pays more when the fees go up, also when the answer to a higher fee got lost', (env) => returnWaits(env, async () => {
  const vase = openVase(env, env.V);
  await vase.minutes(1);
  env.btc.state.feeRate = 10;
  const end = loseNextAnswer();
  await vase.minutes(1);
  assert.equal(end(), 1);
}, 'lost second answer'), FULL_RBF);

swapTest('A3a: the return of a lost BTC lock pays more when the fees go up, also when another device of the user sent it', (env) => returnWaits(env, async () => {
  const storage = memoryStorage();
  await copyThroughAccount(env, env.V, env.V.storage, storage);
  await openVase(env, { ...env.V, storage }).minutes(1);
}, 'second device'), FULL_RBF);

for (const [name, sats] of [['has change', 50_000], ['has too little change', 996_700], ['has no change', 999_700]]) {
  swapTest(`A3a: the coin of a lost BTC lock is safe when the lock of another swap has it, waits and ${name}`, async (env) => {
    const { A, V, btc, prep, lockT } = env;
    await leaveCoins(env, [1_000_000]);
    let two;
    let second;
    const { x, vase } = await returnWaits(env, async ({ swapId, TA }) => {
      const T = TA + 4 * DAY;
      two = await prep(V, 'bitcoin');
      second = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(two.swapId, 'bitcoin', two.hashLockHex, sats, T, A.btc), responderRefundTimeUnix: T - 2 * DAY, responderChain: 'lotus' }));
      assert.deepEqual(Object.keys(V.rec(two.swapId).lockInputs), Object.keys(V.rec(swapId).lockInputs), 'both locks have the same coin');
    }, `another lock that ${name}`);
    // With change that pays for both the other swap goes on. Otherwise only one of the two locks can be saved.
    const goesOn = name === 'has change';
    assert.equal(await isMined(env, second.txid), goesOn);
    if (goesOn) return assert.equal(V.rec(two.swapId).state, 'initiator_locked');
    const { rpc } = btc;
    await rpc('setmocktime', [x.TA + 5 * DAY]);
    for (let i = 0; i < 12; i += 1) await btc.mineOnly([]);
    await vase.minutes(2);
    assert.equal(V.rec(two.swapId).state, 'refunded');
    assert.equal(vase.notice() + vase.problem(), '');
  }, FULL_RBF);
}

/** The user starts another swap with a lock of `sats`, four days longer than the lost lock `x`. */
async function lockForAnotherSwap({ A, V, prep, lockT }, { TA }, sats) {
  const T = TA + 4 * DAY;
  const { swapId, hashLockHex } = await prep(V, 'bitcoin');
  accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', hashLockHex, sats, T, A.btc), responderRefundTimeUnix: T - 2 * DAY, responderChain: 'lotus' }));
  return Object.values(V.rec(swapId).lockInputs);
}

swapTest('A3a: the small coin of a lost BTC lock never stands in for the big one, which the lock of another swap has', async (env) => {
  await leaveCoins(env, [101_000, 3_000]);
  await returnWaits(env, async (x) => {
    assert.deepEqual(Object.values(env.V.rec(x.swapId).lockInputs), ['101000', '3000']);
    assert.deepEqual(await lockForAnotherSwap(env, x, 100_700), ['101000']);
  }, 'small coin beside another lock');
}, FULL_RBF);

swapTest('A3a: the small mined coin of a lost BTC lock never stands in for the big one, whose payment waits with a low fee', async (env) => {
  const { V, btc } = env;
  await leaveCoins(env, [3_000]);
  const deposit = await sendDeposit(env);
  const { hex } = await btc.rpc('getrawtransaction', [deposit, true]);
  const delay = (sats) => btc.rpc('prioritisetransaction', [deposit, 0, sats]);
  await returnWaits(env, async (x) => {
    assert.deepEqual(Object.values(V.rec(x.swapId).lockInputs), ['3000', '200000']);
    await delay(10_000_000); // from here on only its fee decides
  }, 'small coin beside a payment that waits', { lock: { onSent: () => delay(-10_000_000), waits: 1 }, before: () => [hex] });
}, FULL_RBF);

for (const [page, rate, change] of [['always says 1 sat/vB', 1, 3_000], ['is down', null, 7_000]]) {
  swapTest(`A3a: the change of another lock never stands in for the coin of a lost BTC lock when the fee page ${page}`, async (env) => {
    await leaveCoins(env, [1_000_000]);
    await returnWaits(env, (x) => lockForAnotherSwap(env, x, 1_000_000 - 237 - change), `the fee page ${page}`, { rate, checks: 18, blocks: 3 });
  }, FULL_RBF);
}

/**
 * Our claim or refund of 100,000 sats waits at 1 sat/vB, and `forget` leaves a Vase that does not know that. The site
 * asks for it again and the fees go up. `theirs` is what the other side sends once their time has come.
 */
async function askedAgain(env, { send, forget = () => { env.V.storage = memoryStorage(); }, ask, time, theirs, label }) {
  const { V, btc } = env;
  const { mineWhatPays, until } = minersWantHighFees(env);
  btc.state.feeRate = 1;
  await send();
  const [first] = await btc.rpc('getrawmempool');
  assert.ok(first, 'it waits');
  await forget();
  btc.state.feeRate = 50;
  const before = V.approvals.length;
  const answer = await ask();
  assert.equal(answer.result?.txid, first, `A3 asked again: Vase refuses ${label} that waits: ${errOf(answer)}`);
  assert.equal(V.approvals.length, before + 1, 'the user is asked');
  const vase = openVase(env, V);
  for (let i = 0; i < 4; i += 1) { await vase.minutes(1); await mineWhatPays(); }
  await until(time + 61);
  const stolen = await sendBtc(env, await theirs());
  await mineWhatPays();
  assert.equal(await isMined(env, stolen), false, `A3 asked again: ${label} waited for 3 days with an open Vase, and the other side has the coins`);
  await vase.minutes(1);
  return vase;
}

for (const left of ['the Recovery Code', 'another device']) {
  swapTest(`A3b: the site can ask again for a claim that waits, when the user who started the swap has only ${left} left`, async (env) => {
    const { V } = env;
    const x = await userStarts(env);
    const computer = memoryStorage();
    await copyThroughAccount(env, V, V.storage, computer);
    await askedAgain(env, {
      send: async () => accepted(await x.claim()),
      ...(left === 'another device' ? { forget: () => { V.storage = computer; } } : {}),
      ask: x.claim,
      time: x.TB,
      theirs: () => btcRefundOfThief(env, { H: x.H, btcLock: x.btcLock, refundAt: x.TB, fee: 20_000 }),
      label: 'the claim',
    });
    assert.equal(V.rec(x.swapId).state, 'claimed');
  }, FULL_RBF);
}

swapTest('A3b: the site can ask again for a claim that waits, when the user answered and has only the Recovery Code left', async (env) => {
  const { A, V, cp, secretOf } = env;
  const x = await userAnswersWithXpi(env);
  await x.takesOurs();
  await askedAgain(env, {
    send: () => openVase(env, V).minutes(1),
    ask: () => V.call('lotus_htlcClaim', {
      swapId: x.swapId, chain: 'bitcoin', hashLockHex: x.H, preimageHex: secretOf(A, x.swapId).preimageHex,
      counterparty: cp('bitcoin', x.H, 100_000, x.TA, A.btc, V.btc, `${x.btcLock}:0`),
    }),
    time: x.TA,
    theirs: () => x.refund(20_000),
    label: 'the claim',
  });
  assert.equal(V.rec(x.swapId).state, 'claimed');
}, FULL_RBF);

swapTest('A3a: the site can ask again for a refund that waits, when the user has only the Recovery Code left', async (env) => {
  const { A, V, btc, lMined, secretOf } = env;
  const { until } = minersWantHighFees(env);
  const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
  await until(x.TB + 61);
  await askedAgain(env, {
    send: () => openVase(env, V).minutes(1),
    ask: () => V.call('lotus_htlcRefund', {
      swapId: x.swapId, chain: 'bitcoin', lockId: `${x.lock.txid}:0`,
      terms: { hashLockHex: x.H, amountAtoms: '100000', refundTimeUnix: x.TB, senderPubkeyHex: V.btc, recipientPubkeyHex: A.btc },
    }),
    time: x.TA,
    theirs: async () => {
      const terms = { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA };
      assert.equal(await lMined(await lotusRefundOfThief(env, terms, x.xpiLock, 1_000_000, 'cd'.repeat(32))), true);
      return btcSpendOfThief(env, { txid: x.lock.txid, sats: 100_000, fee: 20_000, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex });
    },
    label: 'the refund',
  });
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal((await btc.rpc('getrawmempool')).length, 0);
}, FULL_RBF);

for (const kind of ['claim', 'refund']) {
  swapTest(`A3b: the site can ask again for the ${kind} of XPI that waits, and Vase sees it into a block`, async (env) => {
    const { A, V, cp, mineL, lUnspent, secretOf, warp } = env;
    let request;
    let lockTxid;
    if (kind === 'claim') {
      const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
      await thiefClaims(env, x);
      lockTxid = x.xpiLock;
      request = { swapId: x.swapId, chain: 'lotus', hashLockHex: x.H, preimageHex: secretOf(A, x.swapId).preimageHex, counterparty: cp('lotus', x.H, 1_000_000, x.TA, A.xpi, V.xpi) };
    } else {
      const x = await userStarts(env);
      lockTxid = x.xpiLock;
      request = { swapId: x.swapId, chain: 'lotus', terms: { hashLockHex: x.H, amountAtoms: '1000000', refundTimeUnix: x.TA, recipientPubkeyHex: A.xpi } };
      await warp(x.TA + 60);
    }
    const ask = () => V.call(kind === 'claim' ? 'lotus_htlcClaim' : 'lotus_htlcRefund', request);
    V.storage = memoryStorage();
    const { txid } = accepted(await ask());
    V.storage = memoryStorage();
    const again = await ask();
    assert.equal(again.result?.txid, txid, `A3 asked again: Vase refuses the ${kind} of XPI that waits: ${errOf(again)}`);
    const vase = openVase(env, V);
    await vase.minutes(1);
    assert.match(vase.notice(), /Keep it open/);
    await mineL(1);
    await vase.minutes(1);
    assert.equal(await lUnspent(lockTxid), false);
    assert.equal(V.rec(request.swapId).state, kind === 'claim' ? 'claimed' : 'refunded');
  });
}

swapTest('A3b: a DOGE claim that waits pays more when blocks come without it', async (env) => {
  const { btc, A, V, EP, now, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
  const doge = await startBlockbook(btc);
  try {
    EP.dogecoin = { regtest: doge.url };
    const [a, v] = await Promise.all([A, V].map(async (p) => (await p.call('lotus_getMultiChainAccounts', { chains: ['dogecoin'] })).result.accounts[0]));
    await btc.fundAddress(encodeAddress(decodeAddress(a.address, DOGE_TESTNET).value.destination, BTC_REGTEST, 'base58check').value, 5);
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = await prep(A, 'dogecoin');
    const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'dogecoin', H, 300_000_000, TA, v.publicKeyHex), responderRefundTimeUnix: TB, responderChain: 'lotus' }));
    await btc.mine(45);
    await V.wallet.sync();
    const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('dogecoin', H, 300_000_000, TA, a.publicKeyHex, v.publicKeyHex, theirs.lockId) }));
    assert.equal(await lMined(ours.txid), true);
    await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
    await mineL(1);
    const vase = openVase(env, V);
    await vase.minutes(1);
    const first = V.rec(swapId).pendingClaimTxid;
    for (let i = 0; i < 5; i += 1) { await btc.mineOnly([]); await vase.minutes(1); }
    assert.notEqual(V.rec(swapId).pendingClaimTxid, first, 'A3b DOGE: five blocks came without our claim, and it still pays the same');
    await btc.mine(1);
    await vase.minutes(1);
    assert.equal(V.rec(swapId).state, 'claimed');
  } finally {
    await doge.stop();
  }
}, FULL_RBF);

/** 50 payments of 600 sats to `address` that wait, each with a coin of its own that is in a block. */
async function waitingPayments({ btc }, address) {
  const { scriptPubKey } = await btc.rpc('validateaddress', [await btc.rpc('getnewaddress', [], 'miner')]);
  const signed = async (raw) => (await btc.rpc('signrawtransactionwithwallet', [raw], 'miner')).hex;
  const output = `b004000000000000${(scriptPubKey.length / 2).toString(16).padStart(2, '0')}${scriptPubKey}`; // 1,200 sats
  const { hex } = await btc.rpc('fundrawtransaction', [`020000000032${output.repeat(50)}00000000`, { changePosition: 50 }, false], 'miner');
  const coins = await signed(hex);
  await btc.mineOnly([coins]);
  const { txid } = await btc.rpc('decoderawtransaction', [coins]);
  for (let vout = 0; vout < 50; vout += 1) {
    await btc.rpc('sendrawtransaction', [await signed(await btc.rpc('createrawtransaction', [[{ txid, vout }], { [address]: 0.000006 }])), 0]);
  }
}
/** On both chains it is `time`, and no block took what waits. */
async function emptyBlocksUntil({ btc, lotus, mineL }, time) {
  await Promise.all([btc, lotus].map(({ rpc }) => rpc('setmocktime', [time])));
  await mineL(12);
  for (let i = 0; i < 12; i += 1) await btc.mineOnly([]);
}
/** Whether the other side gets their 1 XPI back after its time. */
const takesXpiBack = (env, { H, TA, xpiLock }) => lotusRefundOfThief(
  env, { recipientPubkeyHex: env.V.xpi, senderPubkeyHex: env.A.xpi, hashLockHex: H, refundTimeUnix: TA }, xpiLock, 1_000_000, 'cd'.repeat(32),
).then(env.lMined, () => false);
/** The user answered with a BTC lock, and a miner put it in a block under another txid. */
const btcLockUnderOtherTxid = (env) => lockBothSides(env, {
  chain: 'bitcoin', amount: 100_000, thiefKey: env.A.btc, victimKey: env.V.btc, depth: 6, relock: (txid) => mineUnderOtherTxid(env, txid),
});
const refuseCoinsAt = ({ btc }, address) => { btc.state.failing = (_method, path) => path === `/address/${address}/utxo` && 400; };

swapTest('A3a: 50 payments that wait never hide that the other side took our BTC lock', async (env) => {
  const { A, V, btc, secretOf } = env;
  const x = await btcLockUnderOtherTxid(env);
  await waitingPayments(env, V.rec(x.swapId).htlcAddress);
  await btc.mineOnly([btcSpendOfThief(env, { txid: x.lock.txid, sats: 100_000, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex })]);
  const vase = openVase(env, V);
  await vase.minutes(2);
  await emptyBlocksUntil(env, x.TA + 61);
  await vase.minutes(1);
  assert.equal(await takesXpiBack(env, x), false, 'A3a 50 waiting payments: Vase was open for 3 days, and the other side has our 100,000 sats and their 1 XPI back');
  assert.equal(V.rec(x.swapId).state, 'claimed');
});

swapTest('A3a: 50 payments that wait never stop the refund of our BTC lock', async (env) => {
  const { V, btc, bUnspent } = env;
  const x = await btcLockUnderOtherTxid(env);
  const { htlcAddress } = V.rec(x.swapId);
  await waitingPayments(env, htlcAddress);
  refuseCoinsAt(env, htlcAddress);
  await emptyBlocksUntil(env, x.TB + 61);
  await openVase(env, V).minutes(1);
  await btc.mine(1);
  assert.equal(await bUnspent(x.lock.txid), false, 'A3a 50 waiting payments: our 100,000 sats stay in the lock');
});

swapTest('A3a: 50 payments that wait never hide the BTC of the other side after a reorg', async (env) => {
  const { A, V, btc } = env;
  const x = await userAnswersWithXpi(env);
  const { blockhash, hex } = await btc.rpc('getrawtransaction', [x.btcLock, true]);
  const other = withOtherTxid(hex);
  const { txid } = await btc.rpc('decoderawtransaction', [other]);
  await btc.rpc('invalidateblock', [blockhash]);
  await btc.mineOnly([other]);
  await btc.mine(7);
  const { address, redeemScript } = btcHtlc(env, x.H, A, V, x.TA);
  await waitingPayments(env, address);
  refuseCoinsAt(env, address);
  await x.takesOurs();
  await openVase(env, V).minutes(1);
  await btc.mine(1);
  await emptyBlocksUntil(env, x.TA + 61);
  const refund = btcSpendOfThief(env, { txid, sats: 100_000, script: redeemScript, locktime: x.TA, sequence: 0xfffffffd });
  const isBack = await btc.mineOnly([refund]).then(() => true, () => false);
  assert.equal(isBack, false, 'A3a 50 waiting payments: the other side has our 1 XPI and their 100,000 sats back');
});

/** No miner takes less than 400 sat/vB until the other side can take the coins. A claim that pays half of 100,000 sats has 350. */
const HALF_IS_TOO_LITTLE = [
  ['A3b', 'our claim', 'our 1 XPI and their sats back', async (env) => {
    const x = await userAnswersWithXpi(env);
    await x.takesOurs();
    return { x, time: x.TA, theirs: async () => x.refund(62_000) };
  }],
  ['A3b', 'the claim of the user who started the swap', 'our 1 XPI and their sats back', async (env) => {
    const x = await userStarts(env);
    accepted(await x.claim());
    return { x, time: x.TB, theirs: async () => btcRefundOfThief(env, { H: x.H, btcLock: x.btcLock, refundAt: x.TB, fee: 62_000 }) };
  }],
  ['A3a', 'our refund', 'our sats and their 1 XPI back', async (env) => {
    const { A, V, secretOf } = env;
    const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
    await emptyBlocksUntil(env, x.TB + 61);
    return { x, time: x.TA, theirs: async () => {
      assert.equal(await takesXpiBack(env, x), true);
      return btcSpendOfThief(env, { txid: x.lock.txid, sats: 100_000, fee: 62_000, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex });
    } };
  }],
];
for (const [item, name, loss, start] of HALF_IS_TOO_LITTLE) {
  swapTest(`${item}: ${name} pays more than half of the coin before the other side can take it`, async (env) => {
    const { V, btc } = env;
    btc.state.feeRate = 330;
    const mineWhatPays = async () => {
      const pool = Object.values(await btc.rpc('getrawmempool', [true]));
      await (pool.some((tx) => (tx.fees.base * 1e8) / tx.vsize >= 400) ? btc.mine(1) : btc.mineOnly([]));
    };
    const { x, time, theirs } = await start(env);
    const vase = openVase(env, V);
    for (let i = 0; i < 12; i += 1) { await vase.minutes(1); await mineWhatPays(); }
    const [waiting] = Object.values(await btc.rpc('getrawmempool', [true]));
    assert.equal(Math.round(waiting.fees.base * 1e8), 50_000, 'days before that, half of the coin is the most: the fees can still go down');
    await emptyBlocksUntil(env, time - 20 * 3_600);
    for (let i = 0; i < 8; i += 1) { await vase.minutes(1); await mineWhatPays(); }
    await emptyBlocksUntil(env, time + 61);
    const taken = await sendBtc(env, await theirs());
    await mineWhatPays();
    assert.equal(await isMined(env, taken), false, `${item} half of the coin: ${name} waited with an open Vase, and the other side has ${loss}`);
    await vase.minutes(1);
    assert.equal(V.rec(x.swapId).state, name === 'our refund' ? 'refunded' : 'claimed');
  }, FULL_RBF);
}

/** What the user has in mined coins at their BTC address, in sats. */
const minedBtcOf = async ({ btc, V }) => Math.round((await btc.rpc('scantxoutset', ['start', [`addr(${V.btcAddr})`]])).total_amount * 1e8);
for (const [name, sats, feeRate, emptyBlocks] of [
  ['when the fees are high', 5_000, 150, 0],
  ['when many blocks come without it', 20_000, 5, 30],
]) {
  swapTest(`A3a: the return of a small lost BTC lock never costs more than the lock ${name}`, async (env) => {
    const { V, btc } = env;
    await leaveCoins(env, [1_000_000]);
    btc.state.feeRate = 2;
    const x = await lockThatNeverCame(env, { sats });
    await emptyBlocksUntil(env, x.TB + 61);
    btc.state.feeRate = feeRate;
    const vase = openVase(env, V);
    await vase.minutes(1);
    for (let i = 0; i < emptyBlocks; i += 1) { await btc.mineOnly([]); await vase.minutes(1); }
    // A day before the other side has their coins back Vase may pay more than half of the lock.
    if (emptyBlocks) await emptyBlocksUntil(env, x.TA - 20 * 3_600);
    for (let i = 0; i < emptyBlocks / 2; i += 1) { await btc.mineOnly([]); await vase.minutes(1); }
    await btc.mine(1);
    await vase.minutes(1);
    const cost = 1_000_000 - (await minedBtcOf(env));
    assert.ok(cost < sats, `A3a cost of the return: the user paid ${cost} sats for a lock of ${sats} sats`);
    assert.equal(V.rec(x.swapId).state, 'refunded');
    assert.notEqual(await x.mineLockAndClaim(), 'mined');
  }, FULL_RBF);
}

swapTest('A3a: the return of a small lost XPI lock never costs more than the lock when Lotus blocks are full', async (env) => {
  const { V, lotus, warp, mineL } = env;
  const x = await lostXpiLock(env);
  await warp(x.TB + 60);
  await fillBlocks(env);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await fillBlocks(env, 1);
  const { lockInputs, refundTxid, pendingRefundTxid } = V.rec(x.swapId);
  const sent = refundTxid ?? pendingRefundTxid;
  if (sent) {
    const valueOfCoin = async (txid, vout) => BigInt((await lotus.chronik.output(txid, vout)).output.value);
    const [txid, vout] = Object.keys(lockInputs)[0].split(':');
    const cost = (await valueOfCoin(txid, Number(vout))) - (await valueOfCoin(sent, 0));
    assert.ok(cost < 1_000_000n, `A3a cost of the return: the user paid ${cost} atoms for a lock of 1000000 atoms`);
  }
  assert.match(vase.notice(), /open swap/);
  await mineL(300); // the blocks are empty again
  for (let i = 0; i < 2; i += 1) { await vase.minutes(1); await mineL(1); }
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded', 'A3a full blocks: the coins of the lock are not back when the fees are low again');
  assert.equal(vase.notice() + vase.problem(), '');
}, FULL_BLOCKS);

swapTest('A3a: the approval of a BTC lock shows the fee that the user pays, also with many small coins', async (env) => {
  const { A, V, btc, prep, lockT, now } = env;
  await leaveCoins(env, Array(40).fill(4_000));
  btc.state.feeRate = 5;
  const T = (await now()) + 6 * DAY;
  for (const sats of [100_000, 3_000]) {
    const { swapId, hashLockHex } = await prep(V, 'bitcoin');
    V.approvals.length = 0;
    const lock = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', hashLockHex, sats, T, A.btc), responderRefundTimeUnix: T - 3 * DAY, responderChain: 'lotus' }));
    const paid = Math.round((await btc.rpc('getmempoolentry', [lock.txid])).fees.base * 1e8);
    assert.equal(V.approvals[0].feeAtoms, String(paid), 'A3a fee of the lock: the user approved another one');
    await btc.mine(1);
  }
});

/** No miner takes less than 850 sat/vB, and the fee page says so. Vase is opened a few minutes before it is too late. */
for (const [item, name, loss, start] of [
  ['A3b', 'our claim', 'our 1 XPI and their sats back', async (env) => {
    const x = await userAnswersWithXpi(env, { sats: 5_000_000 });
    await x.takesOurs();
    return { x, theirs: async () => x.refund(150_000) };
  }],
  ['A3a', 'our refund', 'our sats and their 1 XPI back', async (env) => {
    const { A, V, secretOf } = env;
    const x = await lockBothSides(env, { chain: 'bitcoin', amount: 900_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 });
    return { x, theirs: async () => {
      assert.equal(await takesXpiBack(env, x), true);
      return btcSpendOfThief(env, { txid: x.lock.txid, sats: 900_000, fee: 150_000, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex });
    } };
  }],
]) {
  swapTest(`${item}: ${name} pays what the fee page says when Vase is opened just before the other side can take the coins`, async (env) => {
    const { V, btc } = env;
    const { x, theirs } = await start(env);
    btc.state.feeRate = 900;
    const mineWhatPays = async () => {
      const pool = Object.values(await btc.rpc('getrawmempool', [true]));
      await (pool.some((tx) => (tx.fees.base * 1e8) / tx.vsize >= 850) ? btc.mine(1) : btc.mineOnly([]));
    };
    await emptyBlocksUntil(env, x.TA - 300);
    const vase = openVase(env, V);
    for (let i = 0; i < 2; i += 1) { await vase.minutes(1); await mineWhatPays(); }
    await emptyBlocksUntil(env, x.TA + 61);
    const taken = await sendBtc(env, await theirs());
    await mineWhatPays();
    assert.equal(await isMined(env, taken), false, `${item} just in time: ${name} waited with a fee below that of the fee page, and the other side has ${loss}`);
    await vase.minutes(1);
    assert.equal(V.rec(x.swapId).state, name === 'our refund' ? 'refunded' : 'claimed');
  }, FULL_RBF);
}

/** The user answers the XPI of the other side with a lock of `sats`. */
async function userAnswersWithBtc(env, sats, atoms = 1_000_000) {
  const { A, V, btc, now, prep, lockT, cp, lMined, mineL } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  await A.wallet.sync();
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, atoms, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
  assert.equal(await lMined(theirs.txid), true);
  await mineL(8);
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoin', H, sats, TB, A.btc), counterparty: cp('lotus', H, atoms, TA, A.xpi, V.xpi, theirs.lockId) }));
  await btc.mine(6);
  return { swapId, H, TA, TB, xpiLock: theirs.txid, btcLock: ours.txid };
}

swapTest('A3b: a BTC lock of 700 sats, which a claim can still move, is claimed', async (env) => {
  const { V, btc } = env;
  btc.state.feeRate = 1;
  const x = await userAnswersWithXpi(env, { sats: 700, atoms: 100_000_000 });
  await x.takesOurs();
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  await emptyBlocksUntil(env, x.TA + 61);
  const theirs = await sendBtc(env, x.refund(154));
  await btc.mine(1);
  assert.equal(await isMined(env, theirs), false, 'A3b small BTC lock: the other side has our 100 XPI and their 700 sats back');
  assert.equal(V.approvals.at(-1).counterparty.claimCost.never, false);
  assert.equal(V.rec(x.swapId).state, 'claimed');
}, FULL_RBF);

swapTest('A3a: our BTC lock of 700 sats, which a refund can still move, comes back', async (env) => {
  const { V, btc, bUnspent } = env;
  btc.state.feeRate = 1;
  const x = await userAnswersWithBtc(env, 700);
  await emptyBlocksUntil(env, x.TB + 61);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  assert.equal(await bUnspent(x.btcLock), false, 'A3a small BTC lock: our 700 sats stay in the lock for ever');
  assert.equal(V.rec(x.swapId).state, 'refunded');
}, FULL_RBF);

swapTest('A3b: before a lock Vase says that the coins of the other side are too few to reach the user, or cost more than they are worth', async (env) => {
  const { V, btc } = env;
  const costs = async (feeRate, answer) => {
    btc.state.feeRate = feeRate;
    await answer();
    const { counterparty, refundCost } = V.approvals.at(-1);
    return { claim: counterparty.claimCost, refund: refundCost };
  };
  const small = await costs(1, () => userAnswersWithXpi(env, { sats: 600 }));
  assert.equal(small.claim?.never, true, 'A3b small BTC lock: no claim can ever move the 600 sats, and the approval does not say so');
  assert.equal(small.refund.never, false);
  const dear = await costs(400, () => userAnswersWithXpi(env, { sats: 5_000 }));
  assert.deepEqual([dear.claim.never, dear.claim.isDear, dear.claim.feeFormatted], [false, true, '0.00078 BTC']);
  const few = await costs(1, () => userAnswersWithBtc(env, 600, 20_000));
  assert.equal(few.claim?.never, true, 'A3b small XPI lock: no claim can ever move the 20,000 atoms, and the approval does not say so');
  assert.equal(few.refund.never, true, 'A3a small BTC lock: no refund can ever move the 600 sats, and the approval does not say so');
  const fine = await costs(1, () => userAnswersWithBtc(env, 100_000, 60_000));
  assert.deepEqual([fine.claim.never, fine.refund.never, fine.refund.isDear], [false, false, false]);
});

swapTest('A3b: when Lotus blocks are full, Vase says before a lock that the XPI of the other side costs more than it is worth', async (env) => {
  await fillBlocks(env);
  await userAnswersWithBtc(env, 100_000, 5_000_000);
  const { claimCost } = env.V.approvals.at(-1).counterparty;
  assert.equal(claimCost?.isDear, true, 'A3b full blocks: the claim of 5 XPI costs more than 5 XPI, and the approval does not say so');
  assert.equal(claimCost.never, false, 'the blocks do not stay full');
}, FULL_BLOCKS);

swapTest('A3b: Vase tells the user who starts a swap that the coins of the other side are too few to reach them', async (env) => {
  const { A, V, btc, now, prep, lockT } = env;
  btc.state.feeRate = 1;
  const TA = (await now()) + 6 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  await V.wallet.sync();
  accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TA - 3 * DAY, responderChain: 'bitcoin', counterpartyAmountAtoms: '600' }));
  const { counterparty, refundCost } = V.approvals.at(-1);
  assert.equal(counterparty.claimCost?.never, true, 'A3b small BTC lock: the user who starts can never claim the 600 sats, and the approval does not say so');
  assert.equal(refundCost.never, false);
});

swapTest('A3b: the user who started a swap gets their 700 sats', async (env) => {
  const { V, btc, bUnspent } = env;
  btc.state.feeRate = 1;
  const x = await userStarts(env, { sats: 700 });
  const claim = await x.claim();
  await btc.mine(1);
  assert.equal(await bUnspent(x.btcLock), false, `A3b small BTC lock: Vase refuses the claim of the 700 sats after the user locked 1 XPI: ${claim.error?.message}`);
  await openVase(env, V).minutes(1);
  assert.equal(V.rec(x.swapId).state, 'claimed');
}, FULL_RBF);

/** The other side has one lock and asks the user for two swaps with it: the terms of both, and of the locks of the user. */
async function oneLockForTwoSwaps(env, lockChain, { isNamed = true, locks = 1 } = {}) {
  const { A, V, U, btc, now, prep, lockT, cp, lMined, mineL, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, lockChain);
  await A.wallet.sync();
  const [keyOf, theirAmount, ourChain, ourAmount] = lockChain === 'bitcoin' ? ['btc', 100_000, 'lotus', 1_000_000] : ['xpi', 1_000_000, 'bitcoin', 100_000];
  const lock = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, lockChain, H, theirAmount, TA, V[keyOf]), responderRefundTimeUnix: TB, responderChain: ourChain }));
  const theirs = [lock.lockId];
  if (locks === 2) theirs.push(await btc.fundAddress(U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', hashLockHex: H, recipientPubkeyHex: V.btc, senderPubkeyHex: A.btc, refundTimeUnix: TA }).address, 0.001));
  await mineL(8);
  await btc.mine(6);
  await V.wallet.sync();
  const ids = [swapId, `${swapId}-2`];
  const answer = (id, over, refundAt = TB) => V.call('lotus_htlcCreateLock', {
    ...lockT(id, ourChain, H, ourAmount, refundAt, A[ourChain === 'lotus' ? 'xpi' : 'btc']),
    counterparty: cp(lockChain, H, theirAmount, TA, A[keyOf], V[keyOf], isNamed ? lock.lockId : undefined),
  }, over);
  return {
    H, TA, TB, ids, theirs, answer,
    /** The other side takes both locks of the user. */
    async takesBoth(answers) {
      const { preimageHex } = secretOf(A, swapId);
      for (const { txid } of answers) {
        if (ourChain === 'lotus') await env.rawLotusSpend(A, cp('lotus', H, ourAmount, TB, V.xpi, A.xpi), txid, ourAmount, 'claim', preimageHex);
        else await sendBtc(env, btcSpendOfThief(env, { txid, sats: ourAmount, script: btcHtlc(env, H, V, A, TB).redeemScript, preimageHex }));
      }
      await (ourChain === 'lotus' ? lMined(answers[0].txid) : btc.mine(1));
    },
  };
}
const paidAlready = ({ V }) => V.approvals.map(({ alreadyLocked }) => alreadyLocked ?? null);

for (const [name, lockChain, ours] of [['BTC', 'bitcoin', '1 XPI'], ['XPI', 'lotus', '0.001 BTC']]) {
  swapTest(`A3b: Vase says when the ${name} lock of the other side already pays for another swap`, async (env) => {
    const { V, btc, mineL } = env;
    const x = await oneLockForTwoSwaps(env, lockChain);
    accepted(await x.answer(x.ids[0]));
    await mineL(1);
    await btc.mine(1);
    accepted(await x.answer(x.ids[1])); // the user decides: Vase does not refuse it
    assert.deepEqual(paidAlready(env), [null, ours], `A3b one lock for two swaps: the other side can take ${ours} twice for one ${name} lock, and the approval only says that the lock is verified`);

    // A user who reads that and says no loses nothing.
    const no = await x.answer(`${x.ids[1]}-3`, { approve: async (d) => { V.approvals.push(d); return { approved: !d.alreadyLocked }; } });
    assert.equal(no.error?.code, 'user_rejected');
    assert.equal(paidAlready(env).at(-1), `${ours} and ${ours}`);
  });
}

swapTest('A3b: two equal BTC locks without a lock id pay for two swaps, and Vase claims both', async (env) => {
  const { V, btc, mineL, bUnspent } = env;
  const x = await oneLockForTwoSwaps(env, 'bitcoin', { isNamed: false, locks: 2 });
  const answers = [];
  for (const id of x.ids) { answers.push(accepted(await x.answer(id))); await mineL(1); }
  await x.takesBoth(answers);
  const vase = openVase(env, V);
  for (let i = 0; i < 3; i += 1) { await vase.minutes(1); await btc.mine(1); }
  const coins = (await Promise.all(x.theirs.map(async (id) => {
    const [txid] = id.split(':');
    const { vout } = await btc.rpc('getrawtransaction', [txid, true]);
    return bUnspent(txid, vout.findIndex((o) => Math.round(o.value * 1e8) === 100_000));
  })));
  assert.deepEqual(coins, [false, false], 'A3b two equal locks: the other side has both of our XPI locks, and Vase never claims their second lock of 100,000 sats');
  assert.deepEqual(paidAlready(env), [null, null]);
  assert.deepEqual(x.ids.map((id) => V.rec(id).state), ['claimed', 'claimed']);
});

swapTest('A3b: Vase asks again when another answer took the lock of the other side while the question was open', async (env) => {
  const x = await oneLockForTwoSwaps(env, 'bitcoin');
  const answers = await Promise.all(x.ids.map((id) => x.answer(id)));
  answers.forEach(accepted);
  assert.deepEqual(paidAlready(env).filter(Boolean), ['1 XPI'], 'A3b two questions at once: the user locks 1 XPI twice for one BTC lock, and no approval says so');
});

swapTest('A3b: a lock of the other side is free again when the first answer of the user was not sent or came back', async (env) => {
  const { V, warp, mineL } = env;
  const x = await oneLockForTwoSwaps(env, 'bitcoin');
  const { wallet } = V;
  V.wallet = new Proxy(wallet, { get: (target, name) => (name === 'sendOutputs' ? async () => { throw new Error('No coins.'); } : typeof target[name] === 'function' ? target[name].bind(target) : target[name]) });
  assert.match(errOf(await x.answer(x.ids[0])), /No coins/);
  V.wallet = wallet;
  accepted(await x.answer(x.ids[0]));
  assert.deepEqual(paidAlready(env), [null, null], 'nothing was locked, and the same swap can go on');
  await mineL(1);
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await mineL(1);
  await vase.minutes(1);
  assert.equal(V.rec(x.ids[0]).state, 'refunded');
  await mineL(5); // from the sixth block on no reorg takes the refund back
  accepted(await x.answer(x.ids[1], {}, x.TB + DAY));
  assert.equal(paidAlready(env).at(-1), null, 'the coins of the first answer are back');
});

/**
 * The site asks for two locks of 1 `ours` with the secret of the user, in the swap that they started and in an answer,
 * and the other side has one lock for both. Then the user claims that one, and the other side takes both of ours.
 */
async function ownSecretTwice(env, ours, { startsFirst = true, before = async () => {} } = {}) {
  const { A, V, U, btc, now, prep, lockT, cp, mineL, lUnspent, bUnspent, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 9 * DAY;
  const [TB, TC] = [TA - 3 * DAY, TA - 6 * DAY];
  const [theirs, key, theirKey, amount, theirAmount] = ours === 'lotus' ? ['bitcoin', 'xpi', 'btc', 1_000_000, 100_000] : ['lotus', 'btc', 'xpi', 100_000, 1_000_000];
  const { swapId, hashLockHex: H } = await prep(V, theirs);
  const keys = { hashLockHex: H, recipientPubkeyHex: V[theirKey], senderPubkeyHex: A[theirKey], refundTimeUnix: TB };
  let lockId;
  if (theirs === 'bitcoin') {
    const { address } = U.deriveHtlcContract({ chain: 'bitcoin', network: 'regtest', ...keys });
    const txid = await btc.fundAddress(address, theirAmount / 1e8);
    lockId = `${txid}:${(await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === address)}`;
  } else {
    await A.wallet.sync();
    lockId = `${(await A.wallet.sendOutputs({ outputs: [{ kind: 'spendable', value: BigInt(theirAmount), root: U.compileLotusHtlcContract(keys).root }], broadcast: true })).txid}:0`;
  }
  await btc.mine(6);
  await mineL(8);
  const terms = cp(theirs, H, theirAmount, TB, A[theirKey], V[theirKey], lockId);
  const questions = [
    [TA, { ...lockT(swapId, ours, H, amount, TA, A[key]), responderRefundTimeUnix: TB, responderChain: theirs }],
    [TC, { ...lockT(`${swapId}-2`, ours, H, amount, TC, A[key]), counterparty: terms }],
  ];
  if (!startsFirst) questions.reverse();
  const locks = [];
  for (const [refundAt, question] of questions) {
    if (locks.length > 0) await before();
    await V.wallet.sync();
    locks.push([refundAt, accepted(await V.call('lotus_htlcCreateLock', question)).txid]);
    await mineL(1);
    await btc.mine(1);
  }
  accepted(await V.call('lotus_htlcClaim', { swapId, chain: theirs, hashLockHex: H, counterparty: terms }));
  const { preimageHex } = secretOf(V, swapId);
  for (const [refundAt, txid] of locks) {
    if (ours === 'lotus') await rawLotusSpend(A, cp('lotus', H, amount, refundAt, V.xpi, A.xpi), txid, amount, 'claim', preimageHex);
    else await sendBtc(env, btcSpendOfThief(env, { txid, sats: amount, script: btcHtlc(env, H, V, A, refundAt).redeemScript, preimageHex }));
  }
  await btc.mine(1);
  await mineL(1);
  const isThere = ours === 'lotus' ? lUnspent : bUnspent;
  for (const [, txid] of locks) assert.equal(await isThere(txid), false, 'the attack: the other side has both locks');
  return paidAlready(env).slice(0, 2);
}

for (const [ours, amount, theirs] of [['lotus', '1 XPI', '0.001 BTC'], ['bitcoin', '0.001 BTC', '1 XPI']]) {
  swapTest(`A3b: Vase says when the user, who started a swap with ${amount}, locks ${amount} for the same secret again`, async (env) => {
    assert.deepEqual(await ownSecretTwice(env, ours), [null, amount], `A3b own secret: the other side took ${amount} twice for one lock of ${theirs}, and no approval says so`);
  });
}

swapTest('A3b: Vase says when the user starts a swap with a secret for which they locked XPI already', async (env) => {
  assert.deepEqual(await ownSecretTwice(env, 'lotus', { startsFirst: false }), [null, '1 XPI'], 'A3b own secret, answered first: the other side took 1 XPI twice for one lock of 0.001 BTC, and no approval says so');
});

swapTest('A3b: another device of the user knows that they locked XPI for the same secret already', async (env) => {
  const before = () => openSecondDevice(env, env.V);
  assert.deepEqual(await ownSecretTwice(env, 'lotus', { before }), [null, '1 XPI'], 'A3b own secret, second device: the other side took 1 XPI twice for one lock of 0.001 BTC, and no approval says so');
});

swapTest('A3b: a second lock with the same secret has no warning when the first one is paid for', async (env) => {
  const { A, V, btc, lMined, lockT, bUnspent } = env;
  const x = await userStarts(env);
  accepted(await x.claim());
  await btc.mine(1);
  const more = await anotherLock(env, x, 100_000);
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(`${x.swapId}-2`, 'lotus', x.H, 1_000_000, x.TB - DAY, A.xpi), counterparty: { ...x.terms, lockId: `${more.txid}:${more.vout}` } }));
  assert.equal(await lMined(ours.txid), true);
  assert.equal(V.approvals.at(-1).alreadyLocked, undefined, 'each lock of the other side pays for one of ours');
  await env.rawLotusSpend(A, env.cp('lotus', x.H, 1_000_000, x.TB - DAY, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', env.secretOf(V, x.swapId).preimageHex);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await btc.mine(1);
  assert.equal(await bUnspent(more.txid, more.vout), false);
});

/** Another window of the same Vase: each question of a site opens one. Windows share the browser storage, and no memory. */
async function newWindow({ V }) {
  const { storage } = V;
  const wallet = await V.openWallet();
  return {
    storage: { getItem: (k) => storage.getItem(k), setItem: (k, v) => storage.setItem(k, v), removeItem: (k) => storage.removeItem(k) },
    getWallet: async () => wallet,
  };
}
/**
 * The user answers `first` and `second` in two windows. The second answer comes when the first window has checked
 * everything and its wallet makes the lock, and that takes until the second window is ready.
 */
async function answersInTwoWindows(env, first, second) {
  const { V } = env;
  const one = await newWindow(env);
  const two = await newWindow(env);
  const wallet = await one.getWallet();
  const send = wallet.sendOutputs.bind(wallet);
  let isSecondReady;
  let answers;
  const isChecked = new Promise((resolve) => {
    wallet.sendOutputs = async (...args) => { resolve(); await isSecondReady; return send(...args); };
    answers = [first({ ...one, approve: async (d) => { V.approvals.push(d); return { approved: true }; } })];
    answers[0].finally(resolve).catch(() => {});
  });
  answers.push(second({ ...two, approve: async (d) => { V.approvals.push(d); await isChecked; return { approved: true }; } }));
  isSecondReady = Promise.allSettled([answers[1]]);
  return Promise.all(answers);
}

swapTest('A3b: Vase says when the user answered for the same lock of the other side in another window', async (env) => {
  const { V, mineL, lUnspent } = env;
  const x = await oneLockForTwoSwaps(env, 'bitcoin');
  const answers = (await answersInTwoWindows(env, (o) => x.answer(x.ids[0], o), (o) => x.answer(x.ids[1], o))).map(accepted);
  await mineL(1);
  await x.takesBoth(answers);
  await mineL(1);
  for (const { txid } of answers) assert.equal(await lUnspent(txid), false, 'the attack: the other side has both locks');
  assert.deepEqual(paidAlready(env).filter(Boolean), ['1 XPI'], 'A3b two windows: the other side took 1 XPI twice for one BTC lock, and no approval says so');
  assert.deepEqual(x.ids.map((id) => V.rec(id).lockTxid), answers.map(({ txid }) => txid));
});

swapTest('A3b: Vase says when the user locked XPI for their own secret in another window', async (env) => {
  const { A, V, btc, now, prep, lockT, cp, mineL } = env;
  const TA = (await now()) + 9 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  const txid = await btc.fundAddress(btcHtlc(env, H, A, V, TB).address, 0.001);
  const vout = (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => Math.round(o.value * 1e8) === 100_000);
  await btc.mine(6);
  await mineL(8);
  await V.wallet.sync();
  const starts = { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' };
  const answers = { ...lockT(`${swapId}-2`, 'lotus', H, 1_000_000, TB - 3 * DAY, A.xpi), counterparty: cp('bitcoin', H, 100_000, TB, A.btc, V.btc, `${txid}:${vout}`) };
  (await answersInTwoWindows(env, (o) => V.call('lotus_htlcCreateLock', starts, o), (o) => V.call('lotus_htlcCreateLock', answers, o))).forEach(accepted);
  assert.deepEqual(paidAlready(env).filter(Boolean), ['1 XPI'], 'A3b own secret, two windows: the user locks 1 XPI twice for one BTC lock, and no approval says so');
});

swapTest('A3a: one swap that is asked in two windows gets one lock of the user', async (env) => {
  const { V, btc, lUnspent, mineL, warp } = env;
  const x = await oneLockForTwoSwaps(env, 'bitcoin');
  const before = await V.wallet.getBalance();
  const go = (o) => x.answer(x.ids[0], o);
  const answers = await answersInTwoWindows(env, go, go);
  const locks = answers.filter((a) => a.result).map(accepted);
  await mineL(1);
  await btc.mine(1);
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  for (let i = 0; i < 2; i += 1) { await vase.minutes(1); await mineL(1); }
  const isLost = await Promise.all(locks.map(({ txid }) => lUnspent(txid)));
  assert.deepEqual(isLost, [false], 'A3a two windows: the user has two locks of 1 XPI for one swap, and Vase knows one of them');
  assert.match(answers.map(errOf).join(), /already been used/);
  assert.equal(V.rec(x.ids[0]).state, 'refunded');
  await V.wallet.sync();
  assert.ok(before - (await V.wallet.getBalance()) < 200_000n, 'the coins of the answer that came late are free');
});

swapTest('A3a: two equal BTC locks without a lock id pay for two swaps that the user answers in two windows', async (env) => {
  const { V, btc, mineL, bUnspent } = env;
  const x = await oneLockForTwoSwaps(env, 'bitcoin', { isNamed: false, locks: 2 });
  const answers = (await answersInTwoWindows(env, (o) => x.answer(x.ids[0], o), (o) => x.answer(x.ids[1], o))).map(accepted);
  await mineL(1);
  await x.takesBoth(answers);
  const vase = openVase(env, V);
  for (let i = 0; i < 3; i += 1) { await vase.minutes(1); await btc.mine(1); }
  const isThere = await Promise.all(x.theirs.map(async (id) => {
    const [txid] = id.split(':');
    const { vout } = await btc.rpc('getrawtransaction', [txid, true]);
    return bUnspent(txid, vout.findIndex((o) => Math.round(o.value * 1e8) === 100_000));
  }));
  assert.deepEqual(isThere, [false, false], 'A3a equal locks, two windows: the other side has 2 XPI, and Vase never claims their second lock of 100,000 sats');
  assert.deepEqual(paidAlready(env), [null, null], 'each of our locks is paid for');
});

/** The other side locks 1 XPI, and the user is asked to answer with `sats`. */
async function askedForBtc({ A, V, now, prep, lockT, cp, mineL }, sats) {
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  await A.wallet.sync();
  const { lockId } = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
  await mineL(8);
  const question = { ...lockT(swapId, 'bitcoin', H, sats, TB, A.btc), counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, lockId) };
  return (over, more) => V.call('lotus_htlcCreateLock', { ...question, ...more }, over);
}

for (const blocks of [0, 1]) {
  swapTest(`A3a: the user pays with BTC for another swap while the question is open, and has more coins (${blocks} blocks later)`, async (env) => {
    const { V, btc, bMined } = env;
    const [one, two] = [await askedForBtc(env, 100_000), await askedForBtc(env, 100_000)];
    const answer = await one({
      approve: async (d) => {
        V.approvals.push(d);
        accepted(await two());
        await btc.mine(blocks);
        return { approved: true };
      },
    });
    assert.ok(answer.result, `A3a spent coin: the user has 5 more coins, and the swap can never be locked: ${errOf(answer)}`);
    assert.equal(await bMined(answer.result.txid), true);
    assert.equal(V.approvals.length, 2, 'the fee is the same: nothing to ask again');
  });
}

swapTest('A3a: a BTC lock takes other coins than a lock that is saved and that the server does not have yet', async (env) => {
  const [one, two] = [await askedForBtc(env, 100_000), await askedForBtc(env, 100_000)];
  const inputs = [];
  for (const { swapId } of [accepted(await one({}, { broadcast: false })), accepted(await two())]) inputs.push(...Object.keys(env.V.rec(swapId).lockInputs));
  assert.equal(new Set(inputs).size, 2, 'A3a saved lock: both locks of the user spend the same coin, and only one of them can ever be mined');
});

swapTest('A3a: Vase asks again when the coins that are left need a higher fee', async (env) => {
  const { V, btc } = env;
  await btc.fundAddress(V.btcAddr, 0.05);
  await btc.mine(1);
  const [one, two] = [await askedForBtc(env, 3_000_000), await askedForBtc(env, 4_000_000)];
  let isOther = false;
  const answer = await one({
    approve: async (d) => {
      V.approvals.push(d);
      if (!isOther) { isOther = true; accepted(await two()); await btc.mine(1); }
      return { approved: true };
    },
  });
  assert.ok(answer.result, `A3a higher fee: the coins are there, and the swap can never be locked: ${errOf(answer)}`);
  const { fees } = await btc.rpc('getmempoolentry', [answer.result.txid]);
  const [first, , again] = V.approvals.map(({ feeAtoms }) => Number(feeAtoms));
  assert.ok(again > first, 'four small coins cost more than one');
  assert.equal(Math.round(fees.base * 1e8), again, 'the user agreed to the fee that they pay');
});

const clockOf = async (node) => (await node.rpc('getblockchaininfo')).mediantime;
/** Moves the clock of one chain only. The other tests move both together, which no two real chains do. */
async function moveClock({ lotus, btc, mineL }, chain, t) {
  const node = chain === 'lotus' ? lotus : btc;
  await node.rpc('setmocktime', [t + 1]);
  for (let i = 0; i < 20 && (await clockOf(node)) < t; i += 1) await (chain === 'lotus' ? mineL(1) : btc.mine(1));
  assert.ok((await clockOf(node)) >= t);
}

/**
 * The other side has a lock until TA on the one chain, and the user answers with a lock of `ours` until TB on the other
 * one. `takeBack` and `takeOurs` are what the other side does. `dust` coins at the address of a BTC lock hide it.
 */
async function answerOnTwoClocks(env, ours, { TA, TB, dust = 0, over }) {
  const { A, V, btc, prep, lockT, cp, lMined, mineL, bUnspent, lUnspent, rawLotusSpend, secretOf } = env;
  const theirs = ours === 'lotus' ? 'bitcoin' : 'lotus';
  const atoms = { lotus: 1_000_000, bitcoin: 100_000 };
  const pub = (p, chain) => (chain === 'lotus' ? p.xpi : p.btc);
  const { swapId, hashLockHex: H } = await prep(A, theirs);
  const terms = cp(theirs, H, atoms[theirs], TA, pub(A, theirs), pub(V, theirs));
  let lock;
  if (theirs === 'bitcoin') {
    const { address } = btcHtlc(env, H, A, V, TA);
    if (dust) await btc.dustAddress(address, dust, 0.00001);
    const txid = await btc.fundAddress(address, atoms.bitcoin / 1e8);
    lock = { txid, vout: (await btc.rpc('getrawtransaction', [txid, true])).vout.findIndex((o) => o.scriptPubKey.address === address) };
    await btc.mine(6);
  } else {
    await A.wallet.sync();
    lock = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, atoms.lotus, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
    assert.equal(await lMined(lock.txid), true);
    await mineL(8);
  }
  await V.wallet.sync();
  const mine = async (chain) => { await (chain === 'lotus' ? mineL(1) : btc.mine(1)); };
  const isThere = (chain, { txid, vout = 0 }) => (chain === 'lotus' ? lUnspent(txid) : bUnspent(txid, vout));
  const x = {
    swapId,
    takeBack: async () => {
      if (theirs === 'lotus') await rawLotusSpend(A, terms, lock.txid, atoms.lotus, 'refund');
      else await sendBtc(env, btcSpendOfThief(env, { ...lock, sats: atoms.bitcoin, locktime: TA, sequence: 0xfffffffd, script: btcHtlc(env, H, A, V, TA).redeemScript }));
      await mine(theirs);
      assert.equal(await isThere(theirs, lock), false, 'the attack: the other side has their coins back');
    },
    takeOurs: async () => {
      const { preimageHex } = secretOf(A, swapId);
      if (ours === 'lotus') await rawLotusSpend(A, cp('lotus', H, atoms.lotus, TB, V.xpi, A.xpi), x.answer.result.txid, atoms.lotus, 'claim', preimageHex);
      else await sendBtc(env, btcSpendOfThief(env, { txid: x.answer.result.txid, sats: atoms.bitcoin, script: btcHtlc(env, H, V, A, TB).redeemScript, preimageHex }));
      await mine(ours);
      assert.equal(await isThere(ours, x.answer.result), false, 'the attack: the other side has the coins of the user');
    },
    isTheirsThere: () => isThere(theirs, lock),
  };
  x.answer = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, ours, H, atoms[ours], TB, pub(A, ours)), counterparty: terms }, over?.(x));
  if (x.answer.result) await mine(ours);
  return x;
}
const slowChain = (approval) => approval.clockLagSeconds ?? null;

for (const [ours, theirs, amount, other] of [['lotus', 'bitcoin', '1 XPI', '0.001 BTC'], ['bitcoin', 'lotus', '0.001 BTC', '1 XPI']]) {
  swapTest(`A3b: Vase says that ${amount} can be lost when the clock of its chain is far behind`, async (env) => {
    const { V, lotus, btc } = env;
    const start = await clockOf(ours === 'lotus' ? lotus : btc);
    await moveClock(env, theirs, start + 2 * DAY);
    const TB = start + 3 * DAY;
    const TA = TB + 4 * 3_600 + 600;
    const x = await answerOnTwoClocks(env, ours, { TA, TB });
    accepted(x.answer);
    await moveClock(env, theirs, TA);
    await moveClock(env, ours, TA - 2 * DAY);
    const vase = openVase(env, V);
    await vase.minutes(1);
    await x.takeBack();
    await vase.minutes(2);
    await x.takeOurs();
    const lag = slowChain(V.approvals.at(-1));
    assert.ok(lag > 2 * DAY - 7_200 && lag < 2 * DAY + 7_200, `A3b slow chain: the other side has ${amount} and their ${other}, and no approval says so`);
  });

  swapTest(`A3b: Vase does not lock ${amount} when the other side took their coins back while the question was open`, async (env) => {
    const { V, now, warp } = env;
    const TB = (await now()) + DAY;
    const TA = TB + 4 * 3_600 + 600;
    const x = await answerOnTwoClocks(env, ours, { TA, TB, over: (swap) => ({
      approve: async (question) => {
        V.approvals.push(question);
        await warp(TA + 60);
        await swap.takeBack();
        return { approved: true };
      },
    }) });
    if (x.answer.result) await x.takeOurs();
    assert.equal(x.answer.result, undefined, `A3b old question: the other side has ${amount} and their ${other}`);
    assert.match(errOf(x.answer), /not found unspent/);
    assert.equal(V.rec(x.swapId), null);
  });
}

swapTest('A3a: Vase says that 1 XPI can be lost when a BTC lock behind 60 coins can be taken back already', async (env) => {
  const { V, lotus, btc } = env;
  btc.state.maxAddressUtxos = 50;
  const start = await clockOf(lotus);
  await moveClock(env, 'bitcoin', start + 2 * DAY);
  const x = await answerOnTwoClocks(env, 'lotus', { TA: start + DAY + 4 * 3_600, TB: start + DAY, dust: 60 });
  accepted(x.answer);
  await x.takeBack();
  await openVase(env, V).minutes(2);
  await x.takeOurs();
  assert.ok(slowChain(V.approvals.at(-1)) > DAY, 'A3a slow chain: the other side has 1 XPI and their hidden 0.001 BTC, and no approval says so');
});

swapTest('A3b: Vase asks again when the clock of the chain falls behind while the question is open', async (env) => {
  const { V, now } = env;
  const t = await now();
  await moveClock(env, 'bitcoin', t);
  await moveClock(env, 'lotus', t);
  const TB = t + 3 * DAY;
  const x = await answerOnTwoClocks(env, 'lotus', { TA: TB + 4 * 3_600 + 600, TB, over: () => ({
    approve: async (question) => {
      V.approvals.push(question);
      await moveClock(env, 'bitcoin', t + 2 * DAY);
      return { approved: true };
    },
  }) });
  accepted(x.answer);
  assert.deepEqual(V.approvals.map((a) => slowChain(a) > DAY), [false, true], 'A3b slow chain, old question: the user agreed before the chain was slow, and no approval says so');
});

swapTest('A3b: a swap with enough time between the two dates has no warning on a slow chain, and is paid', async (env) => {
  const { V, lotus, btc } = env;
  const start = await clockOf(lotus);
  await moveClock(env, 'bitcoin', start + 2 * DAY);
  const TB = start + 3 * DAY;
  const x = await answerOnTwoClocks(env, 'lotus', { TA: TB + 3 * DAY, TB });
  accepted(x.answer);
  assert.equal(slowChain(V.approvals.at(-1)), null, 'the user has two days of the three left');
  await x.takeOurs();
  await openVase(env, V).minutes(1);
  await btc.mine(1);
  assert.equal(await x.isTheirsThere(), false);
});

swapTest('A3b: Vase does not show the secret when the BTC of the other side can go back since the question was opened', async (env) => {
  const { btc, warp, bUnspent, lUnspent } = env;
  const x = await userStarts(env);
  const claim = await x.claim({ approve: async () => { await warp(x.TB + 60); return { approved: true }; } });
  if (claim.result) {
    // The secret waits with the claim. The other side takes their BTC back with a higher fee, and the XPI with the secret.
    await sendBtc(env, btcRefundOfThief(env, { H: x.H, btcLock: x.btcLock, refundAt: x.TB, fee: 60_000 }));
    await btc.mine(1);
    assert.equal(await bUnspent(x.btcLock), false);
    assert.equal(await btc.rpc('gettxout', [claim.result.txid, 0]), null, 'the attack: the BTC went back, the user has none');
    await x.otherTakesOurs();
    assert.equal(await lUnspent(x.xpiLock), false, 'the attack: the other side has the XPI');
  }
  assert.equal(claim.result, undefined, 'A3b old claim question: the other side has 1 XPI and their 0.001 BTC back');
  assert.match(errOf(claim), /Initiator claim window is not open/);
}, FULL_RBF);

swapTest('A3b: Vase does not show the secret when the XPI of the other side can go back since the question was opened', async (env) => {
  const { lUnspent, warp } = env;
  const x = await userStartsWithBtc(env, async (root) => ({ txid: await lockXpiAt(env, root), value: 1_000_000n }));
  const claim = await x.claim({ approve: async () => { await warp(x.TB + 60); return { approved: true }; } });
  assert.equal(claim.result, undefined, 'A3b old claim question: Vase showed the secret after the time at which the other side can take their XPI back');
  assert.match(errOf(claim), /Initiator claim window is not open/);
  assert.equal(await lUnspent(x.txid), true);
});

swapTest('A3b: two questions about one claim: the second answer finds the claim of the first one', async (env) => {
  const { V, btc, bUnspent } = env;
  const x = await userStarts(env);
  let first;
  const second = accepted(await x.claim({ approve: async () => { first = accepted(await x.claim()); return { approved: true }; } }));
  assert.equal(second.txid, first.txid);
  await btc.mine(1);
  assert.equal(await bUnspent(x.btcLock), false);
  await openVase(env, V).minutes(1);
  assert.equal(V.rec(x.swapId).pendingClaimTxid ?? null, null);
});

/** One BTC transaction with an output of `sats` to `address` for each of `amounts`. The RPC of the node refuses an address that comes twice. */
async function payInOneTx({ btc }, address, amounts) {
  const { scriptPubKey } = await btc.rpc('validateaddress', [address]);
  const outputs = amounts.map((sats) => {
    const value = Buffer.alloc(8);
    value.writeBigUInt64LE(BigInt(sats));
    return `${value.toString('hex')}${(scriptPubKey.length / 2).toString(16).padStart(2, '0')}${scriptPubKey}`;
  });
  const raw = `0200000000${outputs.length.toString(16).padStart(2, '0')}${outputs.join('')}00000000`;
  const { hex } = await btc.rpc('fundrawtransaction', [raw, { changePosition: outputs.length }, false], 'miner');
  return btc.rpc('sendrawtransaction', [(await btc.rpc('signrawtransactionwithwallet', [hex], 'miner')).hex]);
}

for (const isAtOnce of [false, true]) {
  swapTest(`A3a: two equal BTC locks in one transaction, of which the site names only the txid, pay for two swaps ${isAtOnce ? 'that the user answers in two windows' : 'one after the other'}`, async (env) => {
    const { A, V, btc, now, prep, lockT, cp, mineL, bUnspent, rawLotusSpend, secretOf } = env;
    const TA = (await now()) + 6 * DAY;
    const TB = TA - 3 * DAY;
    const { swapId, hashLockHex: H } = await prep(A, 'bitcoin');
    const txid = await payInOneTx(env, btcHtlc(env, H, A, V, TA).address, [100_000, 100_000]);
    await btc.mine(6);
    await V.wallet.sync();
    const answer = (id) => (over) => V.call('lotus_htlcCreateLock', { ...lockT(id, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: { ...cp('bitcoin', H, 100_000, TA, A.btc, V.btc), txid } }, over);
    const ids = [swapId, `${swapId}-2`];
    const answers = [];
    if (isAtOnce) answers.push(...(await answersInTwoWindows(env, ...ids.map(answer))).map(accepted));
    else for (const id of ids) { answers.push(accepted(await answer(id)())); await mineL(1); await V.wallet.sync(); }
    await mineL(1);
    for (const ours of answers) await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
    await mineL(1);
    const vase = openVase(env, V);
    for (let i = 0; i < 3; i += 1) { await vase.minutes(1); await btc.mine(1); }
    assert.deepEqual([await bUnspent(txid, 0), await bUnspent(txid, 1)], [false, false], 'A3a locks in one transaction: the other side has 2 XPI, and Vase never claims their second lock of 100,000 sats');
    assert.deepEqual(paidAlready(env), [null, null], 'each of our locks is paid for');
  });
}

for (const [ours, amount, theirs] of [['bitcoin', '0.001 BTC', '1 XPI'], ['lotus', '1 XPI', '0.001 BTC']]) {
  swapTest(`A3b: Vase says that a lock of ${amount} can still be taken when only the last block has its refund`, async (env) => {
    const { A, V, btc, lotus, miner, warp, mineL, bUnspent, lUnspent, rawLotusSpend, secretOf, cp } = env;
    const isLotus = ours === 'lotus';
    const mine = async () => { const [block] = await (isLotus ? mineL(1) : btc.mine(1)); return block; };
    const x = await oneLockForTwoSwaps(env, isLotus ? 'bitcoin' : 'lotus');
    const first = accepted(await x.answer(x.ids[0]));
    await mine();
    await warp(x.TB + 60);
    const vase = openVase(env, V);
    await vase.minutes(1);
    const refundBlock = await mine();
    await vase.minutes(1);
    assert.equal(V.rec(x.ids[0]).state, 'refunded');
    const second = accepted(await x.answer(x.ids[1], {}, x.TB + DAY));

    // A reorg takes the last block back. The new one has the claim of the other side in the place of our refund.
    await (isLotus ? lotus : btc).rpc('invalidateblock', [refundBlock]);
    const { preimageHex } = secretOf(A, x.ids[0]);
    const claim = async (txid, refundAt) => {
      if (!isLotus) return btc.mineOnly([btcSpendOfThief(env, { txid, sats: 100_000, script: btcHtlc(env, x.H, V, A, refundAt).redeemScript, preimageHex })]);
      return rawLotusSpend(A, cp('lotus', x.H, 1_000_000, refundAt, V.xpi, A.xpi), txid, 1_000_000, 'claim', preimageHex, (wire) => lotus.rpc('generateblock', [miner, [Buffer.from(wire).toString('hex')]]));
    };
    await claim(first.txid, x.TB);
    await mine();
    await claim(second.txid, x.TB + DAY);
    const isThere = isLotus ? lUnspent : bUnspent;
    assert.deepEqual([await isThere(first.txid), await isThere(second.txid)], [false, false], 'the attack: the other side has both locks');
    assert.deepEqual(paidAlready(env), [null, amount], `A3b refund of one block: the other side took ${amount} twice for one lock of ${theirs}, and no approval says so`);
  });
}

swapTest('A3b: a site that names only the txid of a lock that is claimed already ends the swap, also when the lock is not the first output', async (env) => {
  const { A, V, btc, now, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoin');
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
  assert.equal(await lMined(ours.txid), true);
  const txid = await payInOneTx(env, btcHtlc(env, H, A, V, TB).address, [50_000, 100_000]);
  await btc.mine(6);
  const claim = () => V.call('lotus_htlcClaim', { swapId, chain: 'bitcoin', hashLockHex: H, counterparty: { ...cp('bitcoin', H, 100_000, TB, A.btc, V.btc), txid } });
  // The user claims in another browser. This one has the copy from before the claim.
  const [here, there] = [V.storage, memoryStorage()];
  await copyThroughAccount(env, V, here, there);
  V.storage = there;
  accepted(await claim());
  V.storage = here;
  await btc.mine(1);
  await rawLotusSpend(A, cp('lotus', H, 1_000_000, TA, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(V, swapId).preimageHex);
  await mineL(1);
  const vase = openVase(env, V);
  await vase.minutes(1);
  await claim();
  await vase.minutes(2);
  assert.equal(V.rec(swapId).state, 'claimed', 'A3b claimed elsewhere: the user has the 100,000 sats, and Vase says for ever that the swap is open');
  assert.equal(vase.notice(), '');
});

for (const [name, before, isDown] of [['has their BTC back', -60], ['can have their BTC back within the hour', 3_600], ['has their BTC back and the Bitcoin server is down', -60, true]]) {
  swapTest(`A3a: on a slow Lotus chain Vase never sends a lost lock of 1 XPI when the other side ${name}`, async (env) => {
    const { V, btc, mineL, lUnspent } = env;
    const x = await lostXpiLock(env);
    await moveClock(env, 'bitcoin', x.TA - before);
    if (before < 0) await x.thiefTakesBtcBack();
    if (isDown) btc.state.failing = () => 503;
    const vase = openVase(env, V);
    await vase.minutes(1);
    await mineL(1);
    btc.state.failing = null;
    if (before > 0) {
      await moveClock(env, 'bitcoin', x.TA + 60);
      await x.thiefTakesBtcBack();
    }
    await vase.minutes(1);
    const stolen = await x.claimOfThief();
    await mineL(1);
    assert.notEqual(stolen, 'mined', 'A3a slow Lotus: the other side has their 100,000 sats back, Vase itself sent our lost lock, and they claimed our 1 XPI');
    await vase.minutes(1);
    assert.equal(await lUnspent(x.xpiLock), false);
    assert.equal(V.rec(x.swapId).state, 'refunded', 'the coins of the lock are free, long before the refund time on Lotus');
    assert.notEqual(await x.mineLockAndClaim(), 'mined', 'the other side can never mine our old lock');
  });
}

for (const [name, before] of [['when the other side has their XPI back', -60], ['half an hour before the other side can have their XPI back', 1_800]]) {
  swapTest(`A3a: on a slow Bitcoin chain the coins of a lost BTC lock come back ${name}`, async (env) => {
    const { A, V, btc, mineL } = env;
    const x = await lockThatNeverCame(env);
    const takeXpiBack = async () => {
      await moveClock(env, 'lotus', x.TA + 60);
      await lotusRefundOfThief(env, { recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA }, x.xpiLock, 1_000_000, 'cd'.repeat(32));
      await mineL(1);
    };
    if (before > 0) await moveClock(env, 'lotus', x.TA - before);
    else await takeXpiBack();
    const vase = openVase(env, V);
    await vase.minutes(1);
    await btc.mine(1);
    await vase.minutes(1);
    if (before > 0) await takeXpiBack();
    assert.ok((await clockOf(btc)) < x.TB, 'by the clock of Bitcoin the refund time is days away');
    assert.notEqual(await x.mineLockAndClaim(), 'mined', 'A3a slow Bitcoin: the other side has 1 XPI back, and mined our lost lock with their claim of 100,000 sats while Vase was open');
    assert.equal(V.rec(x.swapId).state, 'refunded');
  });
}

swapTest('A3a: a site that names only an output number, and no transaction, never hides the lock of the other side', async (env) => {
  const { A, V, U, btc, prep, lockT, cp, now, mineL } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const [xpi, sats] = [await prep(A, 'lotus'), await prep(A, 'bitcoin')];
  await A.wallet.sync();
  const { root } = U.compileLotusHtlcContract({ hashLockHex: xpi.hashLockHex, recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, refundTimeUnix: TA });
  await A.wallet.sendOutputs({ outputs: [500_000n, 1_000_000n].map((value) => ({ kind: 'spendable', value, root })), broadcast: true });
  await payInOneTx(env, btcHtlc(env, sats.hashLockHex, A, V, TA).address, [50_000, 100_000]);
  await mineL(8);
  await btc.mine(6);
  await V.wallet.sync();
  const answers = {
    BTC: await V.call('lotus_htlcCreateLock', { ...lockT(sats.swapId, 'lotus', sats.hashLockHex, 1_000_000, TB, A.xpi), counterparty: { ...cp('bitcoin', sats.hashLockHex, 100_000, TA, A.btc, V.btc), vout: 0 } }),
    XPI: await V.call('lotus_htlcCreateLock', { ...lockT(xpi.swapId, 'bitcoin', xpi.hashLockHex, 100_000, TB, A.btc), counterparty: { ...cp('lotus', xpi.hashLockHex, 1_000_000, TA, A.xpi, V.xpi), vout: 0 } }),
  };
  for (const [chain, answer] of Object.entries(answers)) assert.ok(answer.result, `A3a output number alone: the ${chain} lock is there, and Vase says: ${errOf(answer)}`);
});

/** The other side has our XPI. Vase cannot reach the Lotus server, so it learns the secret only from the site. */
async function siteGivesSecret(env) {
  const { A, V, btc, cp, secretOf, warp, bUnspent } = env;
  const x = await userAnswersWithXpi(env);
  await x.takesOurs();
  return {
    ...x,
    vase: openVase(env, V, Promise.reject(new Error('down'))),
    claim: (refundTimeUnix = x.TA, lockId = `${x.btcLock}:0`) => V.call('lotus_htlcClaim', {
      swapId: x.swapId, chain: 'bitcoin', hashLockHex: x.H, preimageHex: secretOf(A, x.swapId).preimageHex, counterparty: cp('bitcoin', x.H, 100_000, refundTimeUnix, A.btc, V.btc, lockId),
    }),
    /** Whether the other side gets their BTC back too, after their time. */
    async losesBoth() {
      if (!(await bUnspent(x.btcLock))) return false;
      await warp(x.TA + 60);
      await sendBtc(env, x.refund(20_000));
      await btc.mine(1);
      return !(await bUnspent(x.btcLock));
    },
  };
}

swapTest('A3b: Vase claims with the secret that the site gives until the other side has their BTC back', async (env) => {
  const { V, btc, warp } = env;
  for (const early of [1_800, -60]) {
    const x = await siteGivesSecret(env);
    await warp(x.TA - early);
    const answer = await x.claim();
    await btc.mine(1);
    assert.equal(await x.losesBoth(), false, `A3b late claim: the user has the secret and the 100,000 sats were there, and Vase says: ${errOf(answer)}. The other side has both coins`);
    accepted(answer);
    await x.vase.minutes(1);
    assert.equal(V.rec(x.swapId).state, 'claimed');
  }
}, FULL_RBF);

for (const [name, days, depth] of [['whose refund time is soon', 0, 6], ['that only the last block has', 1, 1]]) swapTest(`A3b: Vase claims a second BTC lock with the same secret ${name}`, async (env) => {
  const { A, V, btc, bUnspent } = env;
  const x = await siteGivesSecret(env);
  const refundAt = x.TB + 3_600 + days * DAY;
  const txid = await payInOneTx(env, btcHtlc(env, x.H, A, V, refundAt).address, [100_000]);
  await btc.mine(depth);
  const answer = await x.claim(refundAt, `${txid}:0`);
  await btc.mine(1);
  assert.equal(await bUnspent(txid), false, `A3b second lock: 100,000 sats are there for the user, and Vase says: ${errOf(answer)}`);
  const vase = openVase(env, V);
  for (let i = 0; i < 2; i += 1) { await vase.minutes(1); await btc.mine(1); }
  assert.equal(await bUnspent(x.btcLock), false, 'and the first lock too');
}, FULL_RBF);

for (const [name, lose] of [['gets lost', (state) => { state.dropNextTx = true; }], ['is refused by the server', (state) => { state.failing = (method) => (method === 'POST' ? 503 : null); }]]) {
  swapTest(`A3b: Vase keeps the secret that the site gave when the first claim ${name}`, async (env) => {
    const { V, btc } = env;
    const x = await siteGivesSecret(env);
    lose(btc.state);
    await x.claim();
    btc.state.failing = null;
    for (let i = 0; i < 2; i += 1) { await x.vase.minutes(1); await btc.mine(1); }
    assert.equal(await x.losesBoth(), false, 'A3b forgotten secret: the user gave Vase the secret and said yes to the claim, Vase forgot it, and the other side has both coins');
    await x.vase.minutes(1);
    assert.equal(V.rec(x.swapId).state, 'claimed');
  }, FULL_RBF);
}

/** The site asks for the claim of the lock of the other side under the id `swapId`, and gives their secret. */
const claimWithSecret = async ({ A, V, secretOf }, { H, from }, swapId, terms) => accepted(await V.call('lotus_htlcClaim', {
  swapId, chain: terms.chain, hashLockHex: H, preimageHex: secretOf(A, from).preimageHex, counterparty: terms,
}));
const minutesAndBlocks = async ({ btc, mineL }, vase, times = 2) => {
  for (let i = 0; i < times; i += 1) {
    await vase.minutes(1);
    await btc.mine(1);
    await mineL(1);
  }
  await vase.minutes(1);
};

for (const [ours, amount] of [['lotus', '1 XPI'], ['bitcoin', '0.001 BTC']]) {
  swapTest(`A3a: ${amount} that the other side never takes comes back after the claim of the user`, async (env) => {
    const { A, V, cp, warp, bUnspent, lUnspent } = env;
    const x = ours === 'lotus' ? await userAnswersWithXpi(env) : await userAnswersWithBtc(env, 100_000);
    const theirs = ours === 'lotus'
      ? cp('bitcoin', x.H, 100_000, x.TA, A.btc, V.btc, `${x.btcLock}:0`)
      : cp('lotus', x.H, 1_000_000, x.TA, A.xpi, V.xpi, `${x.xpiLock}:0`);
    const vase = openVase(env, V);
    await claimWithSecret(env, { H: x.H, from: x.swapId }, x.swapId, theirs);
    await minutesAndBlocks(env, vase);
    assert.equal(ours === 'lotus' ? await bUnspent(x.btcLock) : await lUnspent(x.xpiLock), false, 'the user has the other coins');
    const notice = vase.notice();
    await warp(x.TB + 60);
    await minutesAndBlocks(env, vase, 3);
    assert.equal(ours === 'lotus' ? await lUnspent(x.xpiLock) : await bUnspent(x.btcLock), false, `A3a lock that nobody takes: the refund time is over, Vase says that the swap is finished, and ${amount} of the user stays in the lock for ever`);
    assert.match(notice, /Open and unlock it after \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
    assert.doesNotMatch(notice, /the other side can take back their coins/);
    assert.equal(V.rec(x.swapId).state, 'refunded');
    assert.equal(vase.notice(), '');
  });

  swapTest(`A3b: two locks of ${amount} for one lock of the other side, who takes only one of them: the other one comes back`, async (env) => {
    const { A, V, btc, cp, warp, mineL, bUnspent, lUnspent, rawLotusSpend, secretOf } = env;
    const x = await oneLockForTwoSwaps(env, ours === 'lotus' ? 'bitcoin' : 'lotus');
    const mine = () => (ours === 'lotus' ? mineL(1) : btc.mine(1));
    const first = accepted(await x.answer(x.ids[0]));
    await mine();
    await V.wallet.sync();
    const second = accepted(await x.answer(x.ids[1]));
    await mine();
    const { preimageHex } = secretOf(A, x.ids[0]);
    if (ours === 'lotus') await rawLotusSpend(A, cp('lotus', x.H, 1_000_000, x.TB, V.xpi, A.xpi), first.txid, 1_000_000, 'claim', preimageHex);
    else await sendBtc(env, btcSpendOfThief(env, { txid: first.txid, sats: 100_000, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex }));
    await mine();
    await claimWithSecret(env, { H: x.H, from: x.ids[0] }, x.ids[1], ours === 'lotus'
      ? cp('bitcoin', x.H, 100_000, x.TA, A.btc, V.btc, x.theirs[0])
      : cp('lotus', x.H, 1_000_000, x.TA, A.xpi, V.xpi, x.theirs[0]));
    const vase = openVase(env, V);
    await minutesAndBlocks(env, vase);
    await warp(x.TB + 60);
    await minutesAndBlocks(env, vase, 3);
    assert.equal(ours === 'lotus' ? await lUnspent(second.txid) : await bUnspent(second.txid), false, `A3b two locks: the user locked ${amount} twice for one lock, the other side took one of them, and the other ${amount} never comes back`);
    assert.deepEqual(x.ids.map((id) => V.rec(id).state), ['claimed', 'refunded']);
  }, FULL_RBF);
}

swapTest('A3b: when the claim of the other side is dropped after Vase saw the secret, our BTC come back', async (env) => {
  const { A, V, warp, bUnspent, lUnspent, mineL, secretOf } = env;
  const x = await userAnswersWithBtc(env, 100_000);
  await sendBtc(env, btcSpendOfThief(env, { txid: x.btcLock, sats: 100_000, fee: 200, script: btcHtlc(env, x.H, V, A, x.TB).redeemScript, preimageHex: secretOf(A, x.swapId).preimageHex }));
  const vase = openVase(env, V);
  await vase.minutes(1);
  await mineL(1);
  await vase.minutes(1);
  assert.equal(await lUnspent(x.xpiLock), false);
  await forgetMempool(env);
  await warp(x.TB + 60);
  await minutesAndBlocks(env, vase, 3);
  assert.equal(await bUnspent(x.btcLock), false, 'A3b dropped claim: the other side never took our 100,000 sats, and they stay in the lock for ever');
  assert.equal(V.rec(x.swapId).state, 'refunded');
}, FULL_RBF);

for (const isRefundDue of [false, true]) {
  swapTest(`A3b: a reorg undoes our claim while nobody took our lock${isRefundDue ? ' and our refund waits' : ''}: Vase claims again`, async (env) => {
    const { A, V, btc, cp, warp, bUnspent, lUnspent } = env;
    const x = await userAnswersWithXpi(env);
    if (isRefundDue) await warp(x.TB - 3_600);
    const vase = openVase(env, V);
    await claimWithSecret(env, { H: x.H, from: x.swapId }, x.swapId, cp('bitcoin', x.H, 100_000, x.TA, A.btc, V.btc, `${x.btcLock}:0`));
    const [block] = await btc.mine(1);
    await vase.minutes(2);
    assert.equal(V.rec(x.swapId).state, 'responder_locked', 'our XPI are still in the lock');
    if (isRefundDue) {
      await moveClock(env, 'lotus', x.TB + 60);
      await vase.minutes(1);
    }
    await btc.rpc('invalidateblock', [block]);
    await forgetMempool(env);
    assert.equal(await bUnspent(x.btcLock), true, 'the reorg');
    await vase.minutes(2);
    await btc.mine(1);
    assert.equal(await bUnspent(x.btcLock), false, 'A3b reorg: our claim is gone, and Vase does not send it again');
    await warp(x.TB + 60);
    await minutesAndBlocks(env, vase, 3);
    assert.equal(await lUnspent(x.xpiLock), false);
    assert.equal(V.rec(x.swapId).state, 'refunded');
    assert.equal(vase.notice(), '');
  }, FULL_RBF);
}

/** The user closes Vase as soon as the notice of the open swaps is gone, and opens it when it says. Then our lock has to be empty. */
async function followsNotice(env, vase, { refundAt, amount, isLeft, label, ends = 'refunded' }) {
  const { V, warp, swapId } = env;
  const notice = vase.notice();
  assert.equal(await isLeft(), true, 'precondition: nobody took our lock');
  await warp(refundAt + 60);
  if (notice) await minutesAndBlocks(env, vase, 3);
  assert.equal(await isLeft(), false, `${label}: Vase says that the swap is over, the user closes it, and ${amount} of the user stays in the lock after the refund time`);
  assert.match(notice, /Open and unlock it after \d{4}-\d\d-\d\d \d\d:\d\d UTC/);
  assert.equal(V.rec(swapId).state, ends);
  assert.equal(vase.notice() + vase.problem(), '');
}
/** The other side paid with a second lock for the same secret, and the user has the coins of both. Nobody took our lock. */
async function paidInTwoLocks(env, ours) {
  const { A, V, U, btc, cp, mineL } = env;
  const x = ours === 'lotus' ? await userAnswersWithXpi(env) : await userAnswersWithBtc(env, 100_000);
  const { root } = U.compileLotusHtlcContract({ recipientPubkeyHex: V.xpi, senderPubkeyHex: A.xpi, hashLockHex: x.H, refundTimeUnix: x.TA });
  const more = ours === 'lotus' ? await payInOneTx(env, btcHtlc(env, x.H, A, V, x.TA).address, [100_000]) : await lockXpiAt(env, root);
  await btc.mine(6);
  await mineL(8);
  const vase = openVase(env, V);
  for (const txid of [ours === 'lotus' ? x.btcLock : x.xpiLock, more]) {
    await claimWithSecret(env, { H: x.H, from: x.swapId }, x.swapId, ours === 'lotus'
      ? cp('bitcoin', x.H, 100_000, x.TA, A.btc, V.btc, `${txid}:0`)
      : cp('lotus', x.H, 1_000_000, x.TA, A.xpi, V.xpi, `${txid}:0`));
  }
  await minutesAndBlocks(env, vase, 3);
  const isTheirsLeft = (txid) => (ours === 'lotus' ? env.bUnspent(txid) : env.lUnspent(txid));
  assert.equal(await isTheirsLeft(ours === 'lotus' ? x.btcLock : x.xpiLock) || await isTheirsLeft(more), false, 'the user has both');
  return { ...x, vase };
}

for (const [ours, amount] of [['lotus', '1 XPI'], ['bitcoin', '0.001 BTC']]) {
  swapTest(`A3a: ${amount} that nobody takes keeps the notice of Vase, also when the other side paid with two locks`, async (env) => {
    const x = await paidInTwoLocks(env, ours);
    const isLeft = () => (ours === 'lotus' ? env.lUnspent(x.xpiLock) : env.bUnspent(x.btcLock));
    await followsNotice({ ...env, swapId: x.swapId }, x.vase, { refundAt: x.TB, amount, isLeft, label: 'A3a two locks' });
  }, FULL_RBF);
}

swapTest('A3a: 1 XPI that nobody takes keeps the notice of Vase after the claim of the user who started the swap', async (env) => {
  const { V, lUnspent } = env;
  const x = await userStarts(env);
  const vase = openVase(env, V);
  accepted(await x.claim());
  await minutesAndBlocks(env, vase, 3);
  assert.equal(V.rec(x.swapId).state, 'claimed');
  await followsNotice({ ...env, swapId: x.swapId }, vase, { refundAt: x.TA, amount: '1 XPI', isLeft: () => lUnspent(x.xpiLock), label: 'A3a who started', ends: 'claimed' });
}, FULL_RBF);

swapTest('A3b: when the other side takes our XPI after the claim of the user who started the swap, the notice goes away', async (env) => {
  const { V } = env;
  const x = await userStarts(env);
  const vase = openVase(env, V);
  accepted(await x.claim());
  await minutesAndBlocks(env, vase);
  assert.match(vase.notice(), /You have an open swap/, 'A3b our lock: nobody took it yet, and Vase says that the swap is over');
  await x.otherTakesOurs();
  await vase.minutes(1);
  assert.equal(vase.notice() + vase.problem(), '');
  assert.equal(V.rec(x.swapId).state, 'claimed');
}, FULL_RBF);

swapTest('A3a: while our refund waits for a block Vase says so, also when the other side paid with two locks', async (env) => {
  const { V, btc, warp, bUnspent } = env;
  const x = await paidInTwoLocks(env, 'bitcoin');
  await warp(x.TB + 60);
  await x.vase.minutes(1);
  assert.equal((await btc.rpc('getrawmempool')).length, 1, 'our refund waits');
  assert.match(x.vase.notice(), /Keep it open until this notice is gone/, 'A3a refund that waits: no block has it, and Vase says that there is nothing to wait for');
  await btc.mine(1);
  await x.vase.minutes(1);
  assert.equal(await bUnspent(x.btcLock), false);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(x.vase.notice(), '');
}, FULL_RBF);

swapTest('A3a: a server that is down never makes Vase say that the swap is over while our 0.001 BTC is in the lock', async (env) => {
  const { A, V, btc, cp, mineL, bUnspent } = env;
  const x = await userAnswersWithBtc(env, 100_000);
  const vase = openVase(env, V);
  btc.state.failing = () => 503;
  await claimWithSecret(env, { H: x.H, from: x.swapId }, x.swapId, cp('lotus', x.H, 1_000_000, x.TA, A.xpi, V.xpi, `${x.xpiLock}:0`));
  for (let i = 0; i < 3; i += 1) { await vase.minutes(1); await mineL(1); }
  const page = { notice: vase.notice, problem: vase.problem, minutes: async (n) => { btc.state.failing = null; await vase.minutes(n); } };
  await followsNotice({ ...env, swapId: x.swapId }, page, { refundAt: x.TB, amount: '0.001 BTC', isLeft: () => bUnspent(x.btcLock), label: 'A3a server down' });
}, FULL_RBF);

swapTest('A3a: after a deep reorg takes back our return of a lost Lotus lock, Vase sends the return again instead of trusting an old confirmation', async (env) => {
  const { A, V, lotus, miner, now, warp, mineL, lUnspent } = env;
  const x = await lostXpiLock(env);
  await warp(x.TA + 60);
  await x.thiefTakesBtcBack();
  const vase = openVase(env, V);
  await vase.minutes(1);
  const [returnBlock] = await mineL(1);
  // 11 more blocks so the return sits deeper than a 10-block shallow-reorg window when Vase observes it.
  await mineL(11);
  await V.wallet.finishPending();
  await V.wallet.sync();
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(V.wallet.pendingSends().length, 0);

  // A 12-block reorg replaces returnBlock with a longer chain that lacks the return tx, and the mempool expires it.
  await lotus.rpc('invalidateblock', [returnBlock]);
  await lotus.rpc('setmocktime', [(await now()) + 15 * DAY]);
  await A.wallet.sync();
  const expiryTrigger = await A.wallet.sendNative({ recipient: { raw: miner }, value: 50_000n });
  assert.ok(expiryTrigger.txid);
  for (let i = 0; i < 13; i += 1) {
    await lotus.rpc('generateblock', [miner, []]);
  }
  await lotus.rpc('syncwithvalidationinterfacequeue');
  const reorgTip = BigInt(await lotus.rpc('getblockcount'));
  for (let i = 0; i < 400; i += 1) {
    const st = await lotus.chronik.status();
    if (st.ready && st.indexedAnchor?.height === reorgTip && st.authoritativeAnchor?.height === reorgTip) break;
    await delay(25);
  }
  assert.equal((await lotus.rpc('getrawmempool')).length, 1, 'only the fresh trigger tx remains in the Lotus mempool');

  // Open Vase syncs on the longer fork: it must re-broadcast the return tx rather than trusting the stale confirmation cache.
  await V.wallet.sync();
  await V.wallet.finishPending();
  await mineL(1);
  assert.notEqual(
    await x.mineLockAndClaim(),
    'mined',
    'A3a deep reorg: Vase trusted its old confirmation cache after a 12-block reorg, never resent the return, and the other side mined our lost lock and took 1 XPI',
  );
  assert.equal(await lUnspent(x.xpiLock), false);
});

swapTest('A3b: after a reorg puts the claim of the other side in the place of our BTC refund and the server hides that transaction, Vase keeps the swap open and warns', async (env) => {
  const { A, V, btc, warp, secretOf, mineL, lUnspent } = env;
  const x = await userAnswersWithBtc(env, 100_000);
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  const [refundBlock] = await btc.mine(1);
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');

  // A 2-block reorg replaces our BTC refund with the counterparty's claim (which reveals the secret),
  // while the server refuses to serve the raw claiming transaction.
  await btc.rpc('invalidateblock', [refundBlock]);
  const claimRawHex = btcSpendOfThief(env, {
    txid: x.btcLock,
    sats: 100_000,
    script: btcHtlc(env, x.H, V, A, x.TB).redeemScript,
    preimageHex: secretOf(A, x.swapId).preimageHex,
  });
  const { txid: claimTxid } = await btc.rpc('decoderawtransaction', [claimRawHex]);
  await btc.mineOnly([claimRawHex]);
  await btc.mine(1);

  btc.state.failing = (method, path) => (method === 'GET' && path === `/tx/${claimTxid}/hex` ? 503 : 0);
  await vase.minutes(1);
  assert.notEqual(
    V.rec(x.swapId).state,
    'refunded',
    'A3b BTC reorg + silent server: our refund was replaced by the other side claim, and Vase stayed on "refunded" with no warning',
  );
  assert.match(vase.notice(), /You have an open swap/, 'A3b BTC reorg + silent server: Vase dropped the open-swap notice');
  assert.ok(vase.problem().length > 0, 'A3b BTC reorg + silent server: Vase showed no warning');

  // Once the server answers again, Vase reads the secret and claims our 1 XPI on Lotus automatically.
  btc.state.failing = null;
  await vase.minutes(1);
  await mineL(1);
  await vase.minutes(1);
  assert.equal(await lUnspent(x.xpiLock), false);
  assert.equal(V.rec(x.swapId).state, 'claimed');
}, FULL_RBF);

swapTest('A3b: after a reorg puts the claim of the other side in the place of our XPI refund and the server hides that transaction, Vase keeps the swap open and warns', async (env) => {
  const { A, V, U, btc, lotus, miner, key, warp, secretOf, cp, mineL, bUnspent } = env;
  const x = await userAnswersWithXpi(env);
  await warp(x.TB + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  const [refundBlock] = await mineL(1);
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');
  assert.equal(vase.notice() + vase.problem(), '');

  // A 2-block Lotus reorg replaces our XPI refund with the counterparty's claim (revealing the secret).
  const terms = cp('lotus', x.H, 1_000_000, x.TB, V.xpi, A.xpi);
  const compiled = U.compileLotusHtlcContract(terms);
  const st = await lotus.chronik.status();
  const claimTx = U.buildAndSignLotusHtlcSpendTx({
    artifact: compiled.artifact,
    coin: { flags: 0, value: 1_000_000n, branches: [compiled.root], paths: [[0]] },
    prevTxid: x.xpiLock,
    prevIndex: 0,
    methodName: 'claim',
    preimageHex: secretOf(A, x.swapId).preimageHex,
    secretKey: key(A, 'lotus').secretKey,
    destinationRoot: '77'.repeat(32),
    chainId: st.binding.chainId,
    feeParameters: { relayAtomsPerKcu: st.feeRate.atomsPerKcu, floorAtomsPerKcu: st.feeRate.floorAtomsPerKcu, dustLimitAtoms: st.dustLimitAtoms },
  });
  await lotus.rpc('invalidateblock', [refundBlock]);
  await lotus.rpc('generateblock', [miner, [claimTx.rawTxHex]]);
  await mineL(1);

  const origRawTx = lotus.chronik.rawTx.bind(lotus.chronik);
  lotus.chronik.rawTx = async (txid) => {
    const lower = String(txid).toLowerCase();
    const rev = claimTx.txid.match(/../g).reverse().join('');
    if (lower === claimTx.txid || lower === rev) throw new Error('503 rawTx unavailable');
    return origRawTx(txid);
  };
  try {
    await vase.minutes(1);
    assert.notEqual(
      V.rec(x.swapId).state,
      'refunded',
      'A3b XPI reorg + silent server: our refund was replaced by the other side claim, and Vase stayed on "refunded" with no warning',
    );
    assert.match(vase.notice(), /You have an open swap/, 'A3b XPI reorg + silent server: Vase dropped the open-swap notice');
    assert.ok(vase.problem().length > 0, 'A3b XPI reorg + silent server: Vase showed no warning');
  } finally {
    lotus.chronik.rawTx = origRawTx;
  }

  await vase.minutes(1);
  await btc.mine(1);
  await vase.minutes(1);
  assert.equal(await bUnspent(x.btcLock), false);
  assert.equal(V.rec(x.swapId).state, 'claimed');
}, FULL_RBF);

swapTest('A3b: after a reorg puts the claim of the other side in the place of an initiator refund and the server hides that transaction, Vase keeps the swap open', async (env) => {
  const { A, V, U, btc, lotus, miner, key, warp, secretOf, mineL, bUnspent } = env;
  const x = await userStarts(env);
  await warp(x.TA + 60);
  const vase = openVase(env, V);
  await vase.minutes(1);
  const [refundBlock] = await mineL(1);
  await vase.minutes(1);
  assert.equal(V.rec(x.swapId).state, 'refunded');

  // Reorg replaces the initiator's refund with the counterparty's claim of our XPI lock,
  // while rawTx is temporarily unavailable.
  const compiled = U.compileLotusHtlcContract(x.ourTerms);
  const st = await lotus.chronik.status();
  const claimTx = U.buildAndSignLotusHtlcSpendTx({
    artifact: compiled.artifact,
    coin: { flags: 0, value: 1_000_000n, branches: [compiled.root], paths: [[0]] },
    prevTxid: x.xpiLock,
    prevIndex: 0,
    methodName: 'claim',
    preimageHex: secretOf(V, x.swapId).preimageHex,
    secretKey: key(A, 'lotus').secretKey,
    destinationRoot: '77'.repeat(32),
    chainId: st.binding.chainId,
    feeParameters: { relayAtomsPerKcu: st.feeRate.atomsPerKcu, floorAtomsPerKcu: st.feeRate.floorAtomsPerKcu, dustLimitAtoms: st.dustLimitAtoms },
  });
  await lotus.rpc('invalidateblock', [refundBlock]);
  await lotus.rpc('generateblock', [miner, [claimTx.rawTxHex]]);
  await mineL(1);

  const origRawTx = lotus.chronik.rawTx.bind(lotus.chronik);
  lotus.chronik.rawTx = async (txid) => {
    const lower = String(txid).toLowerCase();
    const rev = claimTx.txid.match(/../g).reverse().join('');
    if (lower === claimTx.txid || lower === rev) throw new Error('503 rawTx unavailable');
    return origRawTx(txid);
  };
  try {
    await vase.minutes(1);
    assert.notEqual(
      V.rec(x.swapId).state,
      'refunded',
      'A3b initiator reorg + silent server: our refund was replaced by another spend, and Vase stayed on "refunded"',
    );
    assert.ok(vase.notice().length > 0 || vase.problem().length > 0, 'A3b initiator reorg + silent server: Vase said nothing');
  } finally {
    lotus.chronik.rawTx = origRawTx;
  }
  await btc.mine(1);
  assert.equal(await bUnspent(x.btcLock), true);
}, FULL_RBF);

/** A coin that pays `address` and holds an eCash token. `chronik` knows the token, and the regtest node does not. */
async function payWithToken({ btc }, chronik, address, amount) {
  const txid = await btc.rpc('sendtoaddress', [address, amount], 'miner');
  const vout = (await btc.rpc('getrawtransaction', [txid, true])).vout.find((o) => o.scriptPubKey.address === address).n;
  chronik.tokens.add(`${txid}:${vout}`);
  await btc.mine(6);
  return { txid, vout, lockId: `${txid}:${vout}` };
}

/** A test with everybody on a chain that Vase reads through Chronik, like eCash. The coins are those of the regtest Bitcoin node. */
const chronikTest = (name, run, options) => swapTest(name, async (env) => {
  const chronik = await startChronik(env.btc);
  for (const person of [env.A, env.V]) {
    const { common } = person;
    person.common = () => ({
      ...common(), endpoints: { bitcoin: { regtest: chronik.url } },
      createClient: (options) => env.U.createForeignChainClient({ ...options, adapter: 'chronik' }),
    });
  }
  try {
    await run(env, chronik);
  } finally {
    chronik.stop();
  }
}, options);

chronikTest('A3b: a token in the lock of the other side never stops our claim (eCash)', async (env, chronik) => {
  const { A, V, now, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf, bUnspent } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;

  // The other side starts, and the coin of their lock holds a token.
  const x = await prep(A, 'bitcoin');
  const theirs = await payWithToken(env, chronik, btcHtlc(env, x.hashLockHex, A, V, TA).address, 0.001);
  await V.wallet.sync();
  const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(x.swapId, 'lotus', x.hashLockHex, 1_000_000, TB, A.xpi), counterparty: cp('bitcoin', x.hashLockHex, 100_000, TA, A.btc, V.btc, theirs.lockId) }));
  assert.equal(await lMined(ours.txid), true);
  await rawLotusSpend(A, cp('lotus', x.hashLockHex, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, x.swapId).preimageHex);
  await mineL(1);
  const { errors } = await V.auto();
  const claim = V.rec(x.swapId).pendingClaimTxid;
  if (claim) {
    for (let i = 0; i < 5; i += 1) { await env.btc.mineOnly([]); await V.auto(); }
    assert.notEqual(V.rec(x.swapId).pendingClaimTxid, claim, 'A3b token in their lock: five blocks came without our claim, and it still pays the same');
  }
  await env.btc.mine(1);
  assert.equal(await bUnspent(theirs.txid, theirs.vout), false, `A3b token in their lock: they have our XPI, and our claim never goes out: ${J(errors)}`);
  await V.auto();
  assert.equal(V.rec(x.swapId).state, 'claimed');

  // The user starts, and the other side answers with such a coin.
  const y = await prep(V, 'bitcoin');
  await V.wallet.sync();
  const first = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(y.swapId, 'lotus', y.hashLockHex, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoin' }));
  assert.equal(await lMined(first.txid), true);
  await mineL(8);
  const answer = await payWithToken(env, chronik, btcHtlc(env, y.hashLockHex, A, V, TB).address, 0.001);
  accepted(await V.call('lotus_htlcClaim', { swapId: y.swapId, chain: 'bitcoin', hashLockHex: y.hashLockHex, counterparty: cp('bitcoin', y.hashLockHex, 100_000, TB, A.btc, V.btc, answer.lockId) }));
  await env.btc.mine(1);
  assert.equal(await bUnspent(answer.txid, answer.vout), false);
}, FULL_RBF);

chronikTest('A3a: a coin with a token at the address of our lock or of the user never stops a lock or a refund (eCash)', async (env, chronik) => {
  const { A, V, S, btc, warp, bUnspent } = env;
  const gift = await payWithToken(env, chronik, V.btcAddr, 0.02);
  const x = await lockBothSides(env, { chain: 'bitcoin', amount: 100_000, thiefKey: A.btc, victimKey: V.btc, depth: 6 })
    .catch((err) => assert.fail(`A3a token of the user: the lock is not sent: ${err.message}`));
  assert.equal(await bUnspent(gift.txid, gift.vout), true, 'A3a token of the user: the lock spent it');

  // Our lock is there under another txid, and the coin with the token is listed first.
  const coin = await payWithToken(env, chronik, btcHtlc(env, x.H, V, A, x.TB).address, 0.001);
  S.updateSwapState(x.swapId, 'responder_locked', { lockTxid: 'ab'.repeat(32), lockId: `${'ab'.repeat(32)}:0` }, { storage: V.storage });
  await warp(x.TB + 60);
  const errors = [];
  for (let i = 0; i < 3; i += 1) {
    errors.push(...(await V.auto()).errors);
    await btc.mine(1);
  }
  assert.deepEqual([await bUnspent(x.lock.txid), await bUnspent(coin.txid, coin.vout)], [false, false], `A3a token at our lock: a refund never goes out: ${J(errors)}`);
  await V.auto();
  assert.equal(V.rec(x.swapId).state, 'refunded');
});

/** A real Bitcoin Cash node behind Chronik. The other side has some coins, and the user has coins of half that size. */
async function startBitcoinCash(env) {
  const { A, V, EP, now, warp } = env;
  const port = await freePort();
  const name = `vase-l2-bch-${process.pid}-${Date.now()}`;
  const auth = Buffer.from('regtest:regtest').toString('base64');
  const rpc = async (method, params = []) => {
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST', headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '1.0', id: method, method, params }), signal: AbortSignal.timeout(30_000),
    });
    const { error, result } = await res.json();
    if (error) throw new Error(`Bitcoin Cash ${method}: ${error.message}`);
    return result;
  };
  const stop = () => execFileSync('docker', ['rm', '-f', '-v', name], { stdio: 'ignore', timeout: 15_000 });
  try {
    execFileSync('docker', ['pull', '-q', BCHN_IMAGE], { stdio: 'pipe', timeout: 120_000 });
    execFileSync('docker', [
      'run', '-d', '--name', name, '-p', `127.0.0.1:${port}:18443`, '--entrypoint', 'bitcoind', BCHN_IMAGE,
      '-regtest', '-server', '-txindex=1', '-rpcbind=0.0.0.0', '-rpcallowip=0.0.0.0/0', '-rpcuser=regtest', '-rpcpassword=regtest',
      '-upgrade2027activationtime=4000000000', // a node of 2026 stops its RPC in May 2027
    ], { stdio: 'pipe', timeout: 30_000 });
    for (let i = 0; i < 150 && !(await rpc('getblockcount').then(() => true, () => false)); i += 1) await delay(200);
    await rpc('setmocktime', [await now()]);
    for (const person of [A, V]) {
      const [account] = (await person.call('lotus_getMultiChainAccounts', { chains: ['bitcoincash'] })).result.accounts;
      person.bch = account.publicKeyHex;
      person.bchAddr = account.address;
    }
    const nobody = valueOf(encodeAddress({ kind: 'p2pkh', hash: new Uint8Array(20).fill(7) }, BCH_REGTEST, 'cashaddr'));
    const mine = (blocks, address = nobody) => rpc('generatetoaddress', [blocks, address]);
    const coins = (await Promise.all((await mine(5, A.bchAddr)).map((hash) => rpc('getblock', [hash])))).map(({ tx }) => tx[0]);
    await mine(150);
    await mine(5, V.bchAddr);
    await mine(101);
    const chronik = await startChronik({ rpc });
    EP.bitcoincash = { regtest: chronik.url };
    return {
      rpc, mine, coins,
      isUnspent: async (txid) => Boolean(await rpc('gettxout', [txid, 0, false])),
      warp: async (time) => {
        await warp(time);
        await rpc('setmocktime', [time + 1]);
        await mine(11);
      },
      stop: () => { chronik.stop(); stop(); },
    };
  } catch (err) {
    stop();
    throw err;
  }
}

const bchScriptOf = (address) => lockingScript(valueOf(decodeAddress(address, BCH_REGTEST)).destination);
const ONE_BCH_COIN = 5_000_000_000n;

/** The other side pays `sats` to `address`, mined, in a coin that also holds the CashToken `kind`: what comes after its id. */
async function payWithCashToken({ A, key }, bch, address, sats, kind) {
  const from = internalHashFromBytes(fromHex(bch.coins.pop()).reverse());
  const secret = key(A, 'bitcoincash').secretKey;
  const own = bchScriptOf(A.bchAddr);
  const input = { prevout: { txid: valueOf(from), vout: 0 }, scriptSig: new Uint8Array(0), sequence: 0xffffffff };
  const tx = { version: 2, locktime: 0, inputs: [input], outputs: [
    { value: BigInt(sats), scriptPubKey: Uint8Array.from([0xef, ...valueOf(from), ...fromHex(kind), ...bchScriptOf(address)]) },
    { value: ONE_BCH_COIN - BigInt(sats) - 1_000n, scriptPubKey: own },
  ] };
  const type = SIGHASH_ALL | SIGHASH_FORKID;
  const digest = valueOf(sighash(tx, 0, BCH_REGTEST, type, { algorithm: 'forkid', scriptCode: own, amount: ONE_BCH_COIN }));
  const sig = valueOf(signEcdsa(valueOf(privateKeyFromSecretBytes(secret, true)), digest));
  const scriptSig = Uint8Array.from([sig.length + 1, ...sig, type, 33, ...secp256k1.getPublicKey(secret, true)]);
  const txid = await bch.rpc('sendrawtransaction', [Buffer.from(valueOf(serializeTransaction({ ...tx, inputs: [{ ...input, scriptSig }] }, BCH_REGTEST))).toString('hex')]);
  await bch.mine(20);
  assert.ok((await bch.rpc('getrawtransaction', [txid, true])).vout[0].tokenData, 'precondition: the node sees the token');
  return txid;
}
const bchHtlc = ({ U }, H, from, to, refundTimeUnix) => U.deriveHtlcContract({
  chain: 'bitcoincash', network: 'regtest', hashLockHex: H, recipientPubkeyHex: to.bch, senderPubkeyHex: from.bch, refundTimeUnix,
});
const CASH_TOKENS = [['an amount of a token', '1064'], ['an NFT with data', '6203010203'], ['an NFT and an amount', '7101fffd2c01']];

const bchTest = (name, run) => swapTest(name, async (env) => {
  const bch = await startBitcoinCash(env);
  try {
    await run(env, bch);
  } finally {
    bch.stop();
  }
});

bchTest('A3b: a CashToken in the lock of the other side never stops our claim (Bitcoin Cash)', async (env, bch) => {
  const { A, V, now, prep, lockT, cp, lMined, mineL, rawLotusSpend, secretOf } = env;
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  for (const [what, kind] of CASH_TOKENS) {
    const { swapId, hashLockHex: H } = await prep(A, 'bitcoincash');
    const theirs = await payWithCashToken(env, bch, bchHtlc(env, H, A, V, TA).address, 100_000, kind);
    await V.wallet.sync();
    const ours = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TB, A.xpi), counterparty: cp('bitcoincash', H, 100_000, TA, A.bch, V.bch, `${theirs}:0`) }));
    assert.equal(await lMined(ours.txid), true);
    await rawLotusSpend(A, cp('lotus', H, 1_000_000, TB, V.xpi, A.xpi), ours.txid, 1_000_000, 'claim', secretOf(A, swapId).preimageHex);
    await mineL(1);
    const { errors } = await V.auto();
    await bch.mine(1);
    assert.equal(await bch.isUnspent(theirs), false, `A3b CashToken in their lock (${what}): they have our XPI, and our claim is never valid: ${J(errors)}`);
    await V.auto();
    assert.equal(V.rec(swapId).state, 'claimed');
  }

  // The user starts, and the other side answers with such a coin.
  const { swapId, hashLockHex: H } = await prep(V, 'bitcoincash');
  await V.wallet.sync();
  const first = accepted(await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, A.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoincash' }));
  assert.equal(await lMined(first.txid), true);
  await mineL(8);
  const answer = await payWithCashToken(env, bch, bchHtlc(env, H, A, V, TB).address, 100_000, '1064');
  accepted(await V.call('lotus_htlcClaim', { swapId, chain: 'bitcoincash', hashLockHex: H, counterparty: cp('bitcoincash', H, 100_000, TB, A.bch, V.bch, `${answer}:0`) }));
  await bch.mine(1);
  assert.equal(await bch.isUnspent(answer), false);
});

bchTest('A3a: a coin with a CashToken at the address of our lock or of the user never stops a lock or a refund (Bitcoin Cash)', async (env, bch) => {
  const { A, V, S, now, prep, lockT, cp, lMined, mineL } = env;
  // The biggest coin of the user holds a token.
  const gift = await payWithCashToken(env, bch, V.bchAddr, 4_000_000_000, '1064');
  const TA = (await now()) + 6 * DAY;
  const TB = TA - 3 * DAY;
  const { swapId, hashLockHex: H } = await prep(A, 'lotus');
  await A.wallet.sync();
  const theirs = accepted(await A.call('lotus_htlcCreateLock', { ...lockT(swapId, 'lotus', H, 1_000_000, TA, V.xpi), responderRefundTimeUnix: TB, responderChain: 'bitcoincash' }));
  assert.equal(await lMined(theirs.txid), true);
  await mineL(8);
  const ours = await V.call('lotus_htlcCreateLock', { ...lockT(swapId, 'bitcoincash', H, 100_000, TB, A.bch), counterparty: cp('lotus', H, 1_000_000, TA, A.xpi, V.xpi, theirs.lockId) });
  assert.ok(ours.result, `A3a CashToken of the user: the lock spends it and is not valid: ${errOf(ours)}`);
  await bch.mine(1);
  assert.equal(await bch.isUnspent(gift), true);

  // Our lock is there under another txid, and a coin with a token is there too.
  const coin = await payWithCashToken(env, bch, bchHtlc(env, H, V, A, TB).address, 100_000, '6203010203');
  S.updateSwapState(swapId, 'responder_locked', { lockTxid: 'ab'.repeat(32), lockId: `${'ab'.repeat(32)}:0` }, { storage: V.storage });
  await bch.warp(TB + 60);
  const errors = [];
  for (let i = 0; i < 3; i += 1) {
    errors.push(...(await V.auto()).errors);
    await bch.mine(1);
  }
  assert.deepEqual([await bch.isUnspent(ours.result.txid), await bch.isUnspent(coin)], [false, false], `A3a CashToken at our lock: a refund is never valid: ${J(errors)}`);
});
