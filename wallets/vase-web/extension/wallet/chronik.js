// What the extension vault reads from a loopback regtest Lotus Chronik. It mirrors Frank's
// packages/wallet/lotus/chronik.ts (the live wallet's lab copy is not part of the extension build):
//
// - unspent coins come from the confirmed-only `/v2/branches/utxos` JSON route;
// - `/v2/status` names the chain and index profile, checked against the pinned regtest profile;
// - transaction state and broadcast use the legacy protobuf routes, whose ids are byte-reversed;
// - the checkpoint (block 1) comes from the Explorer routes, in the pinned profile's RPC order.
import { BroadcastTxRequest, BroadcastTxResponse, Error as ChronikError, Tx } from 'chronik-client/dist/proto/chronik.js';
import { fromHex, toHex } from './lotus.js';

export const DEFAULT_CHRONIK_URL = 'http://127.0.0.1:42458';
const ZERO_TOKEN = '00'.repeat(32);

/** Only plain http on 127.0.0.1 with an explicit port: the loopback regtest lab. */
export function checkChronikUrl(text) {
  let url;
  try { url = new URL(text); } catch { throw new Error('Enter the Chronik URL as http://127.0.0.1:<port>.'); }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password
      || (url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error('The vault reads only a loopback regtest Chronik (http://127.0.0.1:<port>).');
  }
  return url.origin;
}

/** The node answered and refused the transaction. */
export class BroadcastRefused extends Error {
  constructor(reason) {
    super(reason ? `The network refused the transaction: ${reason}` : 'The network refused the transaction');
    this.name = 'BroadcastRefused';
    this.reason = reason;
  }
}

const reversed = hex => toHex(fromHex(hex, 32).reverse());

export function chronikClient({ url, profile, fetchImpl = fetch }) {
  const base = checkChronikUrl(url);
  const call = (path, init = {}) => fetchImpl(base + path, { cache: 'no-store', credentials: 'omit', redirect: 'error', ...init });
  const isProtobuf = response => response.headers.get('content-type')?.split(';')[0] === 'application/x-protobuf';
  const json = async (path, body) => {
    const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    let response = await call(path, init);
    // 503 index_unavailable while the writer connects a block; safe to repeat.
    for (let attempt = 1; [502, 503].includes(response.status) && attempt <= 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 25 * attempt));
      response = await call(path, init);
    }
    if (!response.ok) throw new Error(`Lotus Chronik ${path}: HTTP ${response.status}`);
    return response.json();
  };
  const matches = (root, record) => record.flags === 0 && record.token_id === ZERO_TOKEN
    && record.branches.length === 1 && record.branches[0] === root && JSON.stringify(record.paths) === '[[0]]';

  return {
    url: base,
    /** Confirmed unspent native coins locked to exactly `root`. */
    async listUnspent(root) {
      const coins = [];
      let cursor = null;
      for (let page = 0; page < 100; page++) {
        const result = await json('/v2/branches/utxos', { any_branch: [root], page_size: 100, ...(cursor ? { cursor } : {}) });
        for (const { record } of result.outputs) {
          if (record.spend !== null || !matches(root, record)) continue;
          coins.push({
            txid: record.txid, outIdx: record.out_idx, value: BigInt(record.value),
            height: Number(record.creation.height), coinbase: record.creation.tx_index === 0,
          });
        }
        cursor = result.cursor;
        if (!cursor) return coins;
      }
      throw new Error('Lotus Chronik returned too many pages of outputs for one address');
    },
    /** Tip height of the confirmed index, after checking it serves the pinned regtest profile. */
    async status() {
      const status = await json('/v2/status');
      const height = Number(status.snapshot?.height);
      if (!status.ready || !Number.isSafeInteger(height)) throw new Error('Lotus Chronik is not ready.');
      if (profile && (status.snapshot.chain_id !== profile.signing_chain_id_hex
          || status.snapshot.profile_id !== profile.chronik_index_profile_id)) {
        throw new Error('This Chronik is not the pinned Lotus regtest network.');
      }
      return { height };
    },
    /**
     * Vase's checkpoint: block 1's id in the pinned profile's RPC byte order (the live wallet's
     * VASE_REGTEST_CHECKPOINT). Both blocks are read from one Explorer snapshot, and genesis must
     * be the pinned regtest genesis.
     */
    async checkpoint() {
      const genesis = await json('/v2/explorer/v1/blocks/by-height/0');
      const token = genesis.snapshot_token;
      if (typeof token !== 'string' || !token) throw new Error('Lotus Chronik did not pin a snapshot.');
      const block = await json(`/v2/explorer/v1/blocks/by-height/1?${new URLSearchParams({ snapshot_token: token })}`);
      const ids = [genesis.data?.block_id, block.data?.block_id];
      if (block.snapshot_token !== token || !ids.every(id => /^[0-9a-f]{64}$/.test(id ?? ''))) {
        throw new Error('Lotus Chronik returned an invalid block id');
      }
      if (profile && ids[0] !== profile.genesis_chronik_hex) throw new Error('This Chronik is not the pinned Lotus regtest network.');
      return profile?.rpc_genesis_byte_order === 'reverse-native' ? reversed(ids[1]) : ids[1];
    },
    /** `confirmed`, `pending` (mempool) or `unknown` (the node lacks it). */
    async transactionState(txid) {
      const path = `/tx/${reversed(txid)}`;
      const response = await call(path);
      if (response.status === 404 && isProtobuf(response)) return 'unknown';
      if (!response.ok) throw new Error(`Lotus Chronik ${path}: HTTP ${response.status}`);
      const tx = Tx.decode(new Uint8Array(await response.arrayBuffer()));
      if (toHex(tx.txid) !== txid) throw new Error('Lotus Chronik returned a different transaction');
      return tx.block === undefined ? 'pending' : 'confirmed';
    },
    /** Throws BroadcastRefused when the node says no; any other error leaves the outcome unknown. */
    async broadcast(rawHex) {
      const request = BroadcastTxRequest.encode({ rawTx: fromHex(rawHex), skipTokenChecks: false, finalizationTimeoutSecs: 0n }).finish();
      const response = await call('/broadcast-tx', {
        method: 'POST', headers: { 'content-type': 'application/x-protobuf' }, body: Uint8Array.from(request),
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (response.ok) {
        if (BroadcastTxResponse.decode(bytes).txid.length !== 32) throw new Error('Lotus Chronik returned an invalid broadcast response');
        return;
      }
      if (response.status === 400 && isProtobuf(response)) {
        const reason = ChronikError.decode(bytes).msg.replace(/^400:\s*/i, '').replace(/^broadcast failed:\s*/i, '').trim();
        if (/^(?:transaction already in (?:the )?block ?chain|txn-already-(?:known|in-mempool))\b/i.test(reason)) return;
        if (reason) throw new BroadcastRefused(reason);
      }
      throw new Error(`Lotus Chronik /broadcast-tx: HTTP ${response.status}`);
    },
  };
}
