// In-memory stand-ins for chrome.storage areas and a loopback Chronik, for the extension vault tests.
import { decodeLotusV2Transaction, LOTUS_V2_REGTEST, lotusV2TransactionIdentities } from '@frank/nakamoto/lotus-v2';
import { BroadcastRefused } from '../extension/wallet/chronik.js';
import { fromHex, toHex } from '../extension/wallet/lotus.js';

/** A chrome.storage area. Values go through JSON, as chrome.storage does (no BigInt, no bytes). */
export function memoryArea() {
  const data = new Map();
  return {
    data,
    async get(key) {
      return data.has(key) ? { [key]: JSON.parse(data.get(key)) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) data.set(key, JSON.stringify(value));
    },
    async remove(keys) {
      for (const key of [keys].flat()) data.delete(key);
    },
  };
}

/** A regtest Chronik over a coin list; broadcast spends inputs and keeps the decoded transaction. */
export function fakeChronik({ url = 'http://127.0.0.1:42458', checkpoint = 'ab'.repeat(32), height = 300 } = {}) {
  const coins = [];
  const mempool = new Map();
  const chronik = {
    url,
    coins,
    mempool,
    refuseNext: undefined,
    failNext: false,
    fund(root, value, txid = `${(coins.length + 1).toString(16).padStart(2, '0')}`.repeat(32), outIdx = 0) {
      coins.push({ root, txid, outIdx, value, height: 10, coinbase: false });
    },
    async status() { return { height }; },
    async checkpoint() { return checkpoint; },
    async listUnspent(root) {
      return coins.filter(coin => coin.root === root).map(({ root: _, ...coin }) => ({ ...coin }));
    },
    async transactionState(txid) { return mempool.has(txid) ? 'pending' : 'unknown'; },
    async broadcast(raw) {
      if (chronik.failNext) { chronik.failNext = false; throw new Error('socket hang up'); }
      if (chronik.refuseNext) { const reason = chronik.refuseNext; chronik.refuseNext = undefined; throw new BroadcastRefused(reason); }
      const tx = decodeLotusV2Transaction(LOTUS_V2_REGTEST, fromHex(raw));
      mempool.set(toHex(lotusV2TransactionIdentities(LOTUS_V2_REGTEST, tx).txid), { raw, tx });
    },
  };
  return chronik;
}
