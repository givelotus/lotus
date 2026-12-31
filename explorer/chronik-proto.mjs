// Binary Protobuf wire codec for `lotus_index.proto` (package `chronik`, proto3).
// Decodes `application/x-protobuf` responses from `lotusd` into the Explorer's
// canonical JSON schema (hex hashes, decimal string integers, explicit nulls)
// and encodes `BranchQueryRequest` payloads for `POST /branches/{outputs,utxos}`.

import {DEFAULT_NODE_HASH_ORDER, formatHashBytes, normalizeNodeHashOrder, parseHashBytes} from './node-hash.mjs';
import {watchWire} from './watch-wire.generated.mjs';

const ZERO_HASH = '0'.repeat(64);
export const MAX_BLOCK_TRANSACTIONS = 1n << 25n;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

// --- Low-level protobuf wire reader / writer ---

class Reader {
  constructor(buf) {
    this.buf = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    this.pos = 0;
  }
  get eof() { return this.pos >= this.buf.length; }
  varint() {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.buf.length) {
      const b = this.buf[this.pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 63n) throw new Error('Protobuf varint overflow');
    }
    throw new Error('Truncated protobuf varint');
  }
  u32() { return Number(this.varint() & 0xffffffffn); }
  u64() { return this.varint(); }
  bool() { return this.varint() !== 0n; }
  bytes() {
    const len = Number(this.varint());
    if (len < 0 || this.pos + len > this.buf.length) throw new Error('Truncated protobuf bytes');
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }
  string() { return decoder.decode(this.bytes()); }
  tag() {
    const t = this.varint();
    return {field: Number(t >> 3n), wire: Number(t & 7n)};
  }
  skip(wire) {
    if (wire === 0) { this.varint(); return; }
    if (wire === 1) { this.pos += 8; if (this.pos > this.buf.length) throw new Error('Truncated fixed64'); return; }
    if (wire === 2) { this.bytes(); return; }
    if (wire === 5) { this.pos += 4; if (this.pos > this.buf.length) throw new Error('Truncated fixed32'); return; }
    throw new Error('Unsupported protobuf wire type ' + wire);
  }
  packedU32(target) {
    const sub = new Reader(this.bytes());
    while (!sub.eof) target.push(sub.u32());
  }
}

class Writer {
  constructor() { this.chunks = []; }
  rawVarint(v) {
    let n = BigInt(v);
    if (n < 0n) throw new Error('Negative varint');
    const out = [];
    while (n > 0x7fn) {
      out.push(Number((n & 0x7fn) | 0x80n));
      n >>= 7n;
    }
    out.push(Number(n));
    this.chunks.push(Uint8Array.from(out));
  }
  tag(field, wire) { this.rawVarint((BigInt(field) << 3n) | BigInt(wire)); }
  u32(field, v, force = false) {
    const n = Number(v);
    if (!force && n === 0) return;
    this.tag(field, 0);
    this.rawVarint(BigInt(n >>> 0));
  }
  u64(field, v, force = false) {
    const n = BigInt(v);
    if (!force && n === 0n) return;
    this.tag(field, 0);
    this.rawVarint(n);
  }
  bool(field, v, force = false) {
    if (!force && !v) return;
    this.tag(field, 0);
    this.rawVarint(v ? 1n : 0n);
  }
  bytes(field, b) {
    if (!b || b.length === 0) return;
    const u8 = b instanceof Uint8Array ? b : Uint8Array.from(b);
    this.tag(field, 2);
    this.rawVarint(BigInt(u8.length));
    this.chunks.push(u8);
  }
  string(field, s) {
    if (!s) return;
    this.bytes(field, encoder.encode(s));
  }
  message(field, encoded) {
    if (!encoded) return;
    this.tag(field, 2);
    this.rawVarint(BigInt(encoded.length));
    this.chunks.push(encoded);
  }
  finish() { return Buffer.concat(this.chunks); }
}

const toHex = b => Buffer.from(b).toString('hex');
const toHex32 = b => (b && b.length > 0 ? toHex(b) : ZERO_HASH);
const requireOrder = order => {
  const resolved = normalizeNodeHashOrder(order);
  if (!resolved) throw new Error('Invalid node hash byte order: ' + String(order));
  return resolved;
};
const toHashHex = (b, order = DEFAULT_NODE_HASH_ORDER) => formatHashBytes(b, order);
const toHashHex32 = (b, order = DEFAULT_NODE_HASH_ORDER) => (b && b.length > 0 ? formatHashBytes(b, order) : ZERO_HASH);
const fromHex = (s, expectedBytes) => {
  if (typeof s !== 'string' || !/^(?:[0-9a-f]{2})*$/.test(s)) throw new Error('Invalid hex string');
  if (expectedBytes !== undefined && s.length !== expectedBytes * 2) throw new Error('Invalid hex byte length');
  return Buffer.from(s, 'hex');
};
const parseU32 = v => {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff) return v;
  if (typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)) {
    const n = Number(v);
    if (Number.isSafeInteger(n) && n <= 0xffffffff) return n;
  }
  throw new Error('Invalid uint32 value');
};

export function encodeWatchSubscriptions(txids, branches, scriptType = 'branch', order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const message = (field, data) => {
    const writer = new Writer();
    writer.message(field, data);
    return writer.finish();
  };
  return [
    ...txids.map(txid => {
      const writer = new Writer();
      writer.string(watchWire.WsSubTxId.txid, txid);
      return message(watchWire.WsSub.txid, writer.finish());
    }),
    ...branches.map(root => {
      const writer = new Writer();
      writer.string(watchWire.WsSubScript.script_type, scriptType);
      writer.bytes(watchWire.WsSubScript.payload, parseHashBytes(root, resolved));
      return message(watchWire.WsSub.script, writer.finish());
    }),
    message(watchWire.WsSub.blocks, Buffer.alloc(0)),
  ];
}

export function decodeWatchEvent(data, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const frame = new Reader(data);
  let payload, tx;
  while (!frame.eof) {
    const {field, wire} = frame.tag();
    if (wire === 2 && (field === watchWire.WsMsg.tx || field === watchWire.WsMsg.block)) {
      payload = frame.bytes();
      tx = field === watchWire.WsMsg.tx;
    } else frame.skip(wire);
  }
  if (!payload) return;
  const reader = new Reader(payload);
  const message = tx ? watchWire.MsgTx : watchWire.MsgBlock;
  let kind = 0, status = 0, txid;
  while (!reader.eof) {
    const {field, wire} = reader.tag();
    if (field === message.msg_type && wire === 0) kind = reader.u32();
    else if (tx && field === watchWire.MsgTx.txid && wire === 2) txid = reader.bytes();
    else if (tx && field === watchWire.MsgTx.tx_status && wire === 0) status = reader.u32();
    else reader.skip(wire);
  }
  if (!tx) {
    if ([watchWire.BlockMsgType.BLK_DISCONNECTED, watchWire.BlockMsgType.BLK_INVALIDATED].includes(kind)) return {kind: 'refresh'};
    return;
  }
  if (txid?.length !== 32) return;
  const id = toHashHex(txid, resolved);
  switch (kind) {
    case watchWire.TxMsgType.TX_STATUS_CHANGED:
      if (status === watchWire.TxStatus.TX_STATUS_UNCONFIRMED) return {kind: 'status', txid: id, status: 'unconfirmed'};
      if (status === watchWire.TxStatus.TX_STATUS_FROZEN) return {kind: 'status', txid: id, status: 'frozen'};
      return;
    case watchWire.TxMsgType.TX_CONFIRMED:
      return {kind: 'status', txid: id, status: 'confirmed'};
    case watchWire.TxMsgType.TX_ADDED_TO_MEMPOOL:
    case watchWire.TxMsgType.TX_REMOVED_FROM_MEMPOOL:
    case watchWire.TxMsgType.TX_INVALIDATED:
      return {kind: 'refresh', txid: id};
  }
}

export function encodeLiveSubscriptions() {
  const message = field => {
    const writer = new Writer();
    writer.message(field, Buffer.alloc(0));
    return writer.finish();
  };
  return [
    message(watchWire.WsSub.txs),
    message(watchWire.WsSub.blocks),
  ];
}

export function decodeLiveEvent(data, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const frame = new Reader(data);
  let payload, tx;
  while (!frame.eof) {
    const {field, wire} = frame.tag();
    if (wire === 2 && (field === watchWire.WsMsg.tx || field === watchWire.WsMsg.block)) {
      payload = frame.bytes();
      tx = field === watchWire.WsMsg.tx;
    } else frame.skip(wire);
  }
  if (!payload) return;
  const reader = new Reader(payload);
  const message = tx ? watchWire.MsgTx : watchWire.MsgBlock;
  let kind = 0, status = 0, txid, blockHash, blockHeight = 0, blockTimestamp = 0n;
  while (!reader.eof) {
    const {field, wire} = reader.tag();
    if (field === message.msg_type && wire === 0) kind = reader.u32();
    else if (tx && field === watchWire.MsgTx.txid && wire === 2) txid = reader.bytes();
    else if (tx && field === watchWire.MsgTx.tx_status && wire === 0) status = reader.u32();
    else if (!tx && field === watchWire.MsgBlock.block_hash && wire === 2) blockHash = reader.bytes();
    else if (!tx && field === watchWire.MsgBlock.block_height && wire === 0) blockHeight = reader.u32();
    else if (!tx && field === watchWire.MsgBlock.block_timestamp && wire === 0) blockTimestamp = reader.u64();
    else reader.skip(wire);
  }
  if (!tx) {
    const blockId = blockHash?.length === 32 ? toHashHex(blockHash, resolved) : undefined;
    if (kind === watchWire.BlockMsgType.BLK_CONNECTED) {
      return {
        kind: 'block',
        type: 'connected',
        block_id: blockId ?? null,
        height: String(blockHeight),
        timestamp: Number(blockTimestamp),
      };
    }
    if (kind === watchWire.BlockMsgType.BLK_DISCONNECTED) {
      return {kind: 'block', type: 'disconnected', block_id: blockId ?? null, height: String(blockHeight)};
    }
    if (kind === watchWire.BlockMsgType.BLK_INVALIDATED) {
      return {kind: 'block', type: 'invalidated', block_id: blockId ?? null, height: String(blockHeight)};
    }
    return;
  }
  if (txid?.length !== 32) return;
  const id = toHashHex(txid, resolved);
  switch (kind) {
    case watchWire.TxMsgType.TX_ADDED_TO_MEMPOOL:
      return {kind: 'tx', type: 'added', txid: id};
    case watchWire.TxMsgType.TX_REMOVED_FROM_MEMPOOL:
      return {kind: 'tx', type: 'removed', txid: id};
    case watchWire.TxMsgType.TX_CONFIRMED:
      return {kind: 'tx', type: 'confirmed', txid: id};
    case watchWire.TxMsgType.TX_INVALIDATED:
      return {kind: 'tx', type: 'invalidated', txid: id};
    case watchWire.TxMsgType.TX_STATUS_CHANGED:
      if (status === watchWire.TxStatus.TX_STATUS_FROZEN) return {kind: 'tx', type: 'status', txid: id, status: 'frozen'};
      if (status === watchWire.TxStatus.TX_STATUS_UNCONFIRMED) return {kind: 'tx', type: 'status', txid: id, status: 'unconfirmed'};
      return;
  }
}

/** Whether a `Token` of an input or output holds units. Anyone can add a 0-value copy of a token. */
function movesToken(buf) {
  const r = new Reader(buf);
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 4 && wire === 0) return r.u64() > 0n;
    r.skip(wire);
  }
  return false;
}

export function decodeCoreTxSummary(buf, expectedTxid, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const r = new Reader(buf);
  let txid = '', hasBlock = false, status = 0, size = 0, isCoinbase = false;
  let totalInput = 0n, totalOutput = 0n, hasToken = false, hasCovenant = false;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) txid = toHashHex(r.bytes(), resolved);
    else if (field === 3 && wire === 2) {
      const ir = new Reader(r.bytes());
      while (!ir.eof) {
        const it = ir.tag();
        if (it.field === 4 && it.wire === 0) {
          const s = ir.u64();
          if (s <= 0x7fffffffffffffffn) totalInput += s;
        } else if (it.field === 8 && it.wire === 2) {
          if (movesToken(ir.bytes())) hasToken = true;
        } else ir.skip(it.wire);
      }
    } else if (field === 4 && wire === 2) {
      const or = new Reader(r.bytes());
      while (!or.eof) {
        const ot = or.tag();
        if (ot.field === 1 && ot.wire === 0) {
          const s = or.u64();
          if (s <= 0x7fffffffffffffffn) totalOutput += s;
        } else if (ot.field === 5 && ot.wire === 2) {
          if (movesToken(or.bytes())) hasToken = true;
        } else if (ot.field === 7 && ot.wire === 2) {
          if (or.bytes().length > 0) hasCovenant = true;
        } else or.skip(ot.wire);
      }
    } else if (field === 8 && wire === 2) { r.bytes(); hasBlock = true; }
    else if (field === 11 && wire === 0) size = r.u32();
    else if (field === 12 && wire === 0) isCoinbase = r.bool();
    else if (field === 17 && wire === 0) status = r.u32();
    else r.skip(wire);
  }
  if (expectedTxid && txid !== expectedTxid) {
    throw new Error('Core transaction does not match the requested ID');
  }
  const feeAtoms = !isCoinbase && totalInput >= totalOutput ? totalInput - totalOutput : null;
  return {
    txid,
    total_output_atoms: totalOutput.toString(),
    fee_atoms: feeAtoms !== null ? feeAtoms.toString() : null,
    size,
    has_token: hasToken,
    has_covenant: hasCovenant,
    is_coinbase: isCoinbase,
    tx_status: txStatus(status, hasBlock),
  };
}

// --- Message Decoders (lotus_index.proto -> Explorer JSON) ---

function decodeAnchor(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let blockId = new Uint8Array(0), height = 0n;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) blockId = r.bytes();
    else if (field === 2 && wire === 0) height = r.u64();
    else r.skip(wire);
  }
  return {block_id: toHashHex32(blockId, order), height: height.toString()};
}

function decodeBinding(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let chainId = new Uint8Array(0), genesis = new Uint8Array(0), profileId = new Uint8Array(0);
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) chainId = r.bytes();
    else if (field === 2 && wire === 2) genesis = r.bytes();
    else if (field === 3 && wire === 2) profileId = r.bytes();
    else r.skip(wire);
  }
  return {chain_id: toHex32(chainId), genesis: toHashHex32(genesis, order), profile_id: toHex32(profileId)};
}

function decodeSnapshot(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let chainId = new Uint8Array(0), genesis = new Uint8Array(0), profileId = new Uint8Array(0);
  let tip = new Uint8Array(0), height = 0n, serviceEpoch = new Uint8Array(0), generation = 0n;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) chainId = r.bytes();
    else if (field === 2 && wire === 2) genesis = r.bytes();
    else if (field === 3 && wire === 2) profileId = r.bytes();
    else if (field === 4 && wire === 2) tip = r.bytes();
    else if (field === 5 && wire === 0) height = r.u64();
    else if (field === 6 && wire === 2) serviceEpoch = r.bytes();
    else if (field === 7 && wire === 0) generation = r.u64();
    else r.skip(wire);
  }
  return {
    chain_id: toHex32(chainId), genesis: toHashHex32(genesis, order), profile_id: toHex32(profileId),
    tip: toHashHex32(tip, order), height: height.toString(), service_epoch: toHex(serviceEpoch),
    generation: generation.toString(),
  };
}

function decodeCoverage(buf) {
  const r = new Reader(buf);
  let fromHeight = 0n, throughHeight = 0n, complete = false, scope = '';
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) fromHeight = r.u64();
    else if (field === 2 && wire === 0) throughHeight = r.u64();
    else if (field === 3 && wire === 0) complete = r.bool();
    else if (field === 4 && wire === 2) scope = r.string();
    else r.skip(wire);
  }
  return {from_height: fromHeight.toString(), through_height: throughHeight.toString(), complete, scope};
}

function decodeCapabilities(buf) {
  const r = new Reader(buf);
  const out = {
    blocks: false, transactions: false, transaction_wire: false, outputs: false,
    assets: false, asset_events: false, branches: false, accepted_pool: false,
    detached_history: false, finality: false,
  };
  const map = {
    1: 'blocks', 2: 'transactions', 3: 'transaction_wire', 4: 'outputs',
    5: 'assets', 6: 'asset_events', 7: 'branches', 8: 'accepted_pool',
    9: 'detached_history', 10: 'finality',
  };
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (map[field] && wire === 0) out[map[field]] = r.bool();
    else r.skip(wire);
  }
  return out;
}

function decodeLimits(buf) {
  const r = new Reader(buf);
  const out = {
    request_bytes: '0', response_bytes: '0', page_size: '0', cursor_bytes: '0',
    wire_chunk_bytes: '0', examined_records: '0', key_reads: '0',
  };
  const map = {
    1: 'request_bytes', 2: 'response_bytes', 3: 'page_size', 4: 'cursor_bytes',
    5: 'wire_chunk_bytes', 6: 'examined_records', 7: 'key_reads',
  };
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (map[field] && wire === 0) out[map[field]] = r.u64().toString();
    else r.skip(wire);
  }
  return out;
}

export function decodeLotusError(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const r = new Reader(buf);
  let code = '', message = '', snapshot = null, coverage = null;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) code = r.string();
    else if (field === 2 && wire === 2) message = r.string();
    else if (field === 3 && wire === 2) snapshot = decodeSnapshot(r.bytes(), resolved);
    else if (field === 4 && wire === 2) coverage = decodeCoverage(r.bytes());
    else r.skip(wire);
  }
  return {api_version: '1', error: {code, meaning: message}, snapshot, coverage};
}

function decodeFeeRate(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let atomsPerKcu = 0n, height = 0n, floorAtomsPerKcu = 0n, blockId;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) atomsPerKcu = r.u64();
    else if (field === 2 && wire === 0) height = r.u64();
    else if (field === 3 && wire === 0) floorAtomsPerKcu = r.u64();
    else if (field === 4 && wire === 2) blockId = r.bytes();
    else r.skip(wire);
  }
  if (blockId?.length && blockId.length !== 32) throw new Error('Invalid fee quote block identity');
  return {
    atoms_per_kcu: atomsPerKcu.toString(),
    height: height.toString(),
    floor_atoms_per_kcu: floorAtomsPerKcu.toString(),
    ...(blockId?.length ? {block_id: toHashHex(blockId, order)} : {}),
  };
}

function decodeStatusNumbers(buf, names) {
  const reader = new Reader(buf);
  const fields = Object.fromEntries(names.map(name => [name, '0']));
  while (!reader.eof) {
    const {field, wire} = reader.tag();
    const name = names[field - 1];
    if (name && wire === 0) fields[name] = reader.u64().toString();
    else reader.skip(wire);
  }
  return fields;
}

export function decodeLotusStatusResponse(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const r = new Reader(buf);
  let ready = false, reason = '', indexedAnchor = null, authoritativeAnchor = null;
  let serviceEpoch = new Uint8Array(0), generation = null;
  let binding = null, coverage = null, capabilities = null, limits = null, feeRate = null;
  const params = {};
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) ready = r.bool();
    else if (field === 2 && wire === 2) reason = r.string();
    else if (field === 3 && wire === 2) indexedAnchor = decodeAnchor(r.bytes(), resolved);
    else if (field === 4 && wire === 2) authoritativeAnchor = decodeAnchor(r.bytes(), resolved);
    else if (field === 5 && wire === 2) serviceEpoch = r.bytes();
    else if (field === 6 && wire === 0) generation = r.u64().toString();
    else if (field === 7 && wire === 2) binding = decodeBinding(r.bytes(), resolved);
    else if (field === 8 && wire === 2) coverage = decodeCoverage(r.bytes());
    else if (field === 9 && wire === 2) capabilities = decodeCapabilities(r.bytes());
    else if (field === 10 && wire === 2) limits = decodeLimits(r.bytes());
    else if (field === 11 && wire === 2) feeRate = decodeFeeRate(r.bytes(), resolved);
    else if (field === 12 && wire === 2) params.coin_lifespan = decodeStatusNumbers(r.bytes(), ['height', 'target_block_interval_seconds', 'min_blocks', 'max_blocks']);
    else if (field === 13 && wire === 2) params.block_size_limit = decodeStatusNumbers(r.bytes(), ['limit', 'median', 'window', 'height']);
    else if (field === 14 && wire === 0) params.dust_limit_atoms = r.u64().toString();
    else if (field === 15 && wire === 2) params.rent_atoms_per_block_q32 = r.string();
    else r.skip(wire);
  }
  const out = {
    api_version: '1', ready, reason, indexed_anchor: indexedAnchor,
    authoritative_anchor: authoritativeAnchor, service_epoch: toHex(serviceEpoch),
    generation, binding, coverage, capabilities, limits, ...params,
  };
  if (feeRate !== null) out.fee_rate = feeRate;
  return out;
}

function decodeTxLocation(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let blockId = new Uint8Array(0), height = 0n, txIndex = 0;
  let txid = new Uint8Array(0), txhash = new Uint8Array(0);
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) blockId = r.bytes();
    else if (field === 2 && wire === 0) height = r.u64();
    else if (field === 3 && wire === 0) txIndex = r.u32();
    else if (field === 4 && wire === 2) txid = r.bytes();
    else if (field === 5 && wire === 2) txhash = r.bytes();
    else r.skip(wire);
  }
  return {
    block_id: toHashHex32(blockId, order), height: height.toString(), tx_index: String(txIndex),
    txid: toHashHex32(txid, order), txhash: toHashHex32(txhash, order),
  };
}

function decodeSpendInfo(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let transaction = null, inputIndex = 0, expired = false;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) transaction = decodeTxLocation(r.bytes(), order);
    else if (field === 2 && wire === 0) inputIndex = r.u32();
    else if (field === 3 && wire === 0) expired = r.bool();
    else r.skip(wire);
  }
  return {transaction, input_index: String(inputIndex), ...(expired ? {expired} : {})};
}

function decodeBranchPath(buf) {
  const r = new Reader(buf);
  const indices = [];
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) indices.push(r.u32());
    else if (field === 1 && wire === 2) r.packedU32(indices);
    else r.skip(wire);
  }
  return indices.map(String);
}

function txStatus(value, hasLocation = false) {
  if (value === 0) return hasLocation ? 'confirmed' : 'unconfirmed';
  if (value === 1) return 'frozen';
  if (value === 2) return 'confirmed';
  return 'unknown';
}

// The core transaction reply has no confirmed-index snapshot. Only project a
// pending observation for the exact requested transaction identity.
export function decodeCorePendingTx(buf, expectedTxid, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const r = new Reader(buf);
  let txid = '', hasBlock = false, status = 0;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) txid = toHashHex(r.bytes(), resolved);
    else if (field === 8 && wire === 2) { r.bytes(); hasBlock = true; }
    else if (field === 17 && wire === 0) status = r.u32();
    else r.skip(wire);
  }
  if (txid !== expectedTxid) throw new Error('Core transaction does not match the requested ID');
  const state = txStatus(status, hasBlock);
  if (state === 'unknown' || hasBlock !== (state === 'confirmed')) {
    throw new Error('Core transaction status disagrees with its block metadata');
  }
  return hasBlock ? null : {api_version: '1', txid, tx_status: state};
}

function decodeUnconfirmedSpend(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let txid = new Uint8Array(), inputIndex = 0, status = 0;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) txid = r.bytes();
    else if (field === 2 && wire === 0) inputIndex = r.u32();
    else if (field === 3 && wire === 0) status = r.u32();
    else r.skip(wire);
  }
  return {txid: toHashHex(txid, order), input_index: String(inputIndex), tx_status: txStatus(status)};
}

function decodeOutputRecord(buf, omitSpend = false, outpoint, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let txid = new Uint8Array(0), outIdx = 0, flags = 0, value = 0n;
  let hasToken = false, tokenId = new Uint8Array(0), isBurn = false;
  let hasState = false, stateRoot = new Uint8Array(0);
  const branches = [], paths = [];
  let isLegacy = false, legacyScript = new Uint8Array(0);
  let creation = null, spend = null, expiryHeight, status = 0, unconfirmedSpend;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) txid = r.bytes();
    else if (field === 2 && wire === 0) outIdx = r.u32();
    else if (field === 3 && wire === 0) flags = r.u32();
    else if (field === 4 && wire === 0) value = r.u64();
    else if (field === 5 && wire === 0) hasToken = r.bool();
    else if (field === 6 && wire === 2) tokenId = r.bytes();
    else if (field === 7 && wire === 0) isBurn = r.bool();
    else if (field === 8 && wire === 0) hasState = r.bool();
    else if (field === 9 && wire === 2) stateRoot = r.bytes();
    else if (field === 10 && wire === 2) branches.push(toHashHex32(r.bytes(), order));
    else if (field === 11 && wire === 2) paths.push(decodeBranchPath(r.bytes()));
    else if (field === 12 && wire === 0) isLegacy = r.bool();
    else if (field === 13 && wire === 2) legacyScript = r.bytes();
    else if (field === 14 && wire === 2) creation = decodeTxLocation(r.bytes(), order);
    else if (field === 15 && wire === 2) spend = decodeSpendInfo(r.bytes(), order);
    else if (field === 16 && wire === 0) expiryHeight = r.u64().toString();
    else if (field === 17 && wire === 0) status = r.u32();
    else if (field === 18 && wire === 2) unconfirmedSpend = decodeUnconfirmedSpend(r.bytes(), order);
    else r.skip(wire);
  }
  if (outpoint && (toHashHex(txid, order) !== outpoint[1] || String(outIdx) !== outpoint[2])) {
    throw new Error('Output does not match the requested outpoint');
  }
  const out = {
    txid: toHashHex32(txid, order), out_idx: String(outIdx), flags: String(flags), value: value.toString(),
    has_token: hasToken, token_id: toHashHex32(tokenId, order), is_burn: isBurn,
    has_state: hasState, state_root: toHashHex32(stateRoot, order), branches, paths, creation,
    tx_status: txStatus(status, creation !== null),
  };
  if (isLegacy) {
    out.is_legacy = true;
    out.legacy_script = toHex(legacyScript);
  }
  if (expiryHeight !== undefined) out.expiry_height = expiryHeight;
  if (!omitSpend) {
    out.spend = spend;
    if (unconfirmedSpend) out.unconfirmed_spend = unconfirmedSpend;
  }
  return out;
}

function decodeWireRange(buf) {
  const r = new Reader(buf);
  let offset = 0n, length = 0n;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) offset = r.u64();
    else if (field === 2 && wire === 0) length = r.u64();
    else r.skip(wire);
  }
  return {offset: offset.toString(), length: length.toString()};
}

function decodeBlockHeader(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let prevId = new Uint8Array(0), bits = 0, time = 0n, nonce = 0n;
  let version = 0, size = 0n, height = 0n;
  let txRoot = new Uint8Array(0), stateRoot = new Uint8Array(0);
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) prevId = r.bytes();
    else if (field === 2 && wire === 0) bits = r.u32();
    else if (field === 3 && wire === 0) time = r.u64();
    else if (field === 4 && wire === 0) nonce = r.u64();
    else if (field === 5 && wire === 0) version = r.u32();
    else if (field === 6 && wire === 0) size = r.u64();
    else if (field === 7 && wire === 0) height = r.u64();
    else if (field === 8 && wire === 2) txRoot = r.bytes();
    else if (field === 9 && wire === 2) stateRoot = r.bytes();
    else r.skip(wire);
  }
  return {
    prev_id: toHashHex32(prevId, order), bits: String(bits), time: time.toString(),
    nonce: nonce.toString(), version: String(version), size: size.toString(),
    height: height.toString(), tx_root: toHashHex32(txRoot, order), state_root: toHashHex32(stateRoot, order),
  };
}

function decodeBlockSummary(buf, selector, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let blockId = new Uint8Array(0), prevId = new Uint8Array(0), height = 0n;
  let time = 0n, size = 0n, txCount = 0n, status = '', confirmations = 0n;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) blockId = r.bytes();
    else if (field === 2 && wire === 2) prevId = r.bytes();
    else if (field === 3 && wire === 0) height = r.u64();
    else if (field === 4 && wire === 0) time = r.u64();
    else if (field === 5 && wire === 0) size = r.u64();
    else if (field === 6 && wire === 0) txCount = r.u64();
    else if (field === 7 && wire === 2) status = r.string();
    else if (field === 8 && wire === 0) confirmations = r.u64();
    else r.skip(wire);
  }
  const id = toHashHex32(blockId, order);
  const heightText = height.toString();
  if (selector && (blockId.length !== 32 || (selector[1] ? heightText : id) !== selector[2])) {
    throw new Error('Block does not match the requested selector');
  }
  if (txCount > MAX_BLOCK_TRANSACTIONS) throw new Error('Block transaction count exceeds the limit');
  return {
    block_id: id, prev_id: toHashHex32(prevId, order), height: heightText,
    time: time.toString(), size: size.toString(), tx_count: String(txCount),
    status, confirmations: confirmations.toString(),
  };
}

function decodeNativeBlockHeader(wire, order = DEFAULT_NODE_HASH_ORDER) {
  if (wire.length !== 134) throw new Error('Missing exact native header');
  const view = new DataView(wire.buffer, wire.byteOffset, wire.byteLength);
  const time = view.getUint32(36, true) + view.getUint16(40, true) * 2 ** 32;
  return {
    prev_id: toHashHex(wire.subarray(0, 32), order), bits: String(view.getUint32(32, true)), time: String(time),
    nonce: view.getBigUint64(42, true).toString(), version: String(view.getUint32(50, true)),
    size: view.getBigUint64(54, true).toString(), height: view.getBigUint64(62, true).toString(),
    tx_root: toHashHex(wire.subarray(70, 102), order), state_root: toHashHex(wire.subarray(102, 134), order),
  };
}

export function validateNativeBlockHeader(summary, header, wireBytes, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const wire = wireBytes.length ? decodeNativeBlockHeader(wireBytes, resolved) : null;
  const summaryFields = ['prev_id', 'time', 'size', 'height'];
  if ([header, wire].some(record => record && summaryFields.some(key => record[key] !== summary[key])) ||
      (header && wire && Object.keys(wire).some(key => header[key] !== wire[key]))) {
    throw new Error('Native header fields disagree with wire bytes or block summary');
  }
}

function decodeBlockDetail(buf, selector, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let summary, headerWire = new Uint8Array(0), bodyAvailability = '', finality = '', header = null;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) summary = decodeBlockSummary(r.bytes(), selector, order);
    else if (field === 2 && wire === 2) headerWire = r.bytes();
    else if (field === 3 && wire === 2) bodyAvailability = r.string();
    else if (field === 4 && wire === 2) finality = r.string();
    else if (field === 5 && wire === 2) header = decodeBlockHeader(r.bytes(), order);
    else r.skip(wire);
  }
  if (!summary) throw new Error('Block detail is missing its summary');
  validateNativeBlockHeader(summary, header, headerWire, order);
  return {
    ...summary, header_wire: toHex(headerWire), body_availability: bodyAvailability,
    finality, header,
  };
}

// The root /block route wraps BlockInfo from chronik.proto in Block.
export function decodeBlockTotals(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  const block = new Reader(buf);
  let blockId, height = '0';
  const totals = {};
  while (!block.eof) {
    const {field, wire} = block.tag();
    if (field !== 1 || wire !== 2) {
      block.skip(wire);
      continue;
    }
    const info = new Reader(block.bytes());
    while (!info.eof) {
      const {field, wire} = info.tag();
      if (field === 1 && wire === 2) blockId = toHashHex(info.bytes(), resolved);
      else if (field === 3 && wire === 0) height = BigInt.asIntN(32, info.u64()).toString();
      else if (field === 15 && wire === 2) totals.spent_atoms = info.string();
      else if (field === 16 && wire === 2) totals.reward_atoms = info.string();
      else if (field === 17 && wire === 2) totals.sent_atoms = info.string();
      else if (field === 18 && wire === 2) totals.burned_atoms = info.string();
      else info.skip(wire);
    }
  }
  return {blockId, height, totals};
}

// RawTx from the core /raw-tx route in chronik.proto.
export function decodeCoreRawTransaction(buf) {
  const response = new Reader(buf);
  let transaction;
  while (!response.eof) {
    const {field, wire} = response.tag();
    if (field === 1 && wire === 2) transaction = response.bytes();
    else response.skip(wire);
  }
  return transaction;
}

function decodeBlockTxLocation(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let blockId = new Uint8Array(0), height = 0n, txIndex = 0;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) blockId = r.bytes();
    else if (field === 2 && wire === 0) height = r.u64();
    else if (field === 3 && wire === 0) txIndex = r.u32();
    else r.skip(wire);
  }
  return {block_id: toHashHex32(blockId, order), height: height.toString(), tx_index: String(txIndex)};
}

function decodeTxSummary(buf, selector, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let txid = new Uint8Array(0), txhash = new Uint8Array(0), location = null;
  let status = '', confirmations = 0n, inputCount = 0, outputCount = 0, wireSize = 0n;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) txid = r.bytes();
    else if (field === 2 && wire === 2) txhash = r.bytes();
    else if (field === 3 && wire === 2) location = decodeBlockTxLocation(r.bytes(), order);
    else if (field === 4 && wire === 2) status = r.string();
    else if (field === 5 && wire === 0) confirmations = r.u64();
    else if (field === 6 && wire === 0) inputCount = r.u32();
    else if (field === 7 && wire === 0) outputCount = r.u32();
    else if (field === 8 && wire === 0) wireSize = r.u64();
    else r.skip(wire);
  }
  if (selector) {
    const digest = selector[1] === 'id' ? txid : txhash;
    if (txid.length !== 32 || txhash.length !== 32 || toHashHex(digest, order) !== selector[2]) {
      throw new Error('Transaction does not match the requested selector');
    }
  }
  return {
    txid: toHashHex32(txid, order), txhash: toHashHex32(txhash, order), location, status,
    confirmations: confirmations.toString(), input_count: String(inputCount),
    output_count: String(outputCount), wire_size: wireSize.toString(),
  };
}

function decodeTxDetail(buf, selector, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let summary, lock = 0n, coreAvailable = false, witnessAvailable = false;
  let wireAvailable = false, finality = '', accountingAvailability = 'unknown';
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) summary = decodeTxSummary(r.bytes(), selector, order);
    else if (field === 2 && wire === 0) lock = r.u64();
    else if (field === 3 && wire === 0) coreAvailable = r.bool();
    else if (field === 4 && wire === 0) witnessAvailable = r.bool();
    else if (field === 5 && wire === 0) wireAvailable = r.bool();
    else if (field === 6 && wire === 2) finality = r.string();
    else if (field === 7 && wire === 2) accountingAvailability = r.string();
    else r.skip(wire);
  }
  if (!summary) throw new Error('Transaction detail is missing its summary');
  return {
    ...summary, lock: lock.toString(), core_available: coreAvailable,
    witness_available: witnessAvailable, wire_available: wireAvailable,
    finality, accounting: {availability: accountingAvailability},
  };
}

function decodeCoinbaseData(buf) {
  const r = new Reader(buf);
  let present = false, wireRef = null;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) present = r.bool();
    else if (field === 2 && wire === 2) wireRef = decodeWireRange(r.bytes());
    else r.skip(wire);
  }
  return {present, wire_ref: wireRef};
}

function decodeResolvedCoin(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let availability = '', output = undefined;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) availability = r.string();
    else if (field === 2 && wire === 2) output = decodeOutputRecord(r.bytes(), true, undefined, order);
    else r.skip(wire);
  }
  return output !== undefined ? {availability, output} : {availability};
}

function decodeTxInputRecord(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let inputIndex = 0, flags = 0, kind = '', prevTxid = new Uint8Array(0);
  let prevIndex = 0, sequence = 0, pathIndex = null, witnessCount = 0;
  let coinbaseData = {present: false, wire_ref: null};
  let resolvedCoin = {availability: 'not_applicable'};
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) inputIndex = r.u32();
    else if (field === 2 && wire === 0) flags = r.u32();
    else if (field === 3 && wire === 2) kind = r.string();
    else if (field === 4 && wire === 2) prevTxid = r.bytes();
    else if (field === 5 && wire === 0) prevIndex = r.u32();
    else if (field === 6 && wire === 0) sequence = r.u32();
    else if (field === 7 && wire === 0) pathIndex = String(r.u32());
    else if (field === 8 && wire === 0) witnessCount = r.u32();
    else if (field === 9 && wire === 2) coinbaseData = decodeCoinbaseData(r.bytes());
    else if (field === 10 && wire === 2) resolvedCoin = decodeResolvedCoin(r.bytes(), order);
    else r.skip(wire);
  }
  return {
    input_index: String(inputIndex), flags: String(flags), kind,
    prev_txid: toHashHex32(prevTxid, order), prev_index: String(prevIndex),
    sequence: String(sequence), path_index: pathIndex,
    witness_count: String(witnessCount), coinbase_data: coinbaseData,
    resolved_coin: resolvedCoin,
  };
}

function decodeWitnessTableRef(buf) {
  const r = new Reader(buf);
  let count = 0, tableRef = {offset: '0', length: '0'};
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) count = r.u32();
    else if (field === 2 && wire === 2) tableRef = decodeWireRange(r.bytes());
    else r.skip(wire);
  }
  return {count: String(count), table_ref: tableRef, inline: null};
}

function decodeWitnessRecord(buf) {
  const r = new Reader(buf);
  let witnessIndex = 0, script = {offset: '0', length: '0'};
  let siblings = {count: '0', table_ref: {offset: '0', length: '0'}, inline: null};
  let args = {count: '0', table_ref: {offset: '0', length: '0'}, inline: null};
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 0) witnessIndex = r.u32();
    else if (field === 2 && wire === 2) script = decodeWireRange(r.bytes());
    else if (field === 3 && wire === 2) siblings = decodeWitnessTableRef(r.bytes());
    else if (field === 4 && wire === 2) args = decodeWitnessTableRef(r.bytes());
    else r.skip(wire);
  }
  return {witness_index: String(witnessIndex), script, siblings, arguments: args};
}

function decodeAssetMetadata(buf) {
  const r = new Reader(buf);
  let availability = 'unknown', name = null, symbol = null, decimals = null, issuer = null, mintCap = null;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) availability = r.string();
    else if (field === 2 && wire === 2) name = r.string();
    else if (field === 3 && wire === 2) symbol = r.string();
    else if (field === 4 && wire === 0) decimals = String(r.u32());
    else if (field === 5 && wire === 2) issuer = r.string();
    else if (field === 6 && wire === 2) mintCap = r.string();
    else r.skip(wire);
  }
  return {availability, name, symbol, decimals, issuer, mint_cap: mintCap};
}

function decodeAssetSupply(buf) {
  const r = new Reader(buf);
  let availability = 'unknown';
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) availability = r.string();
    else r.skip(wire);
  }
  return {availability};
}

function decodeAssetSummary(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let tokenId = new Uint8Array(0), firstSeen = null, eventCount = 0n, outputCount = 0n;
  let metadata = {availability: 'unknown', name: null, symbol: null, decimals: null, issuer: null, mint_cap: null};
  let supply = {availability: 'unknown'};
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) tokenId = r.bytes();
    else if (field === 2 && wire === 2) firstSeen = decodeTxLocation(r.bytes(), order);
    else if (field === 3 && wire === 0) eventCount = r.u64();
    else if (field === 4 && wire === 0) outputCount = r.u64();
    else if (field === 5 && wire === 2) metadata = decodeAssetMetadata(r.bytes());
    else if (field === 6 && wire === 2) supply = decodeAssetSupply(r.bytes());
    else r.skip(wire);
  }
  return {
    token_id: toHashHex32(tokenId, order), first_seen: firstSeen,
    event_count: eventCount.toString(), output_count: outputCount.toString(),
    metadata, supply,
  };
}

function decodeAssetEvent(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let tokenId = new Uint8Array(0), location = null;
  let spentUnits = '0', outputUnits = '0', explicitBurnUnits = '0';
  let mintedUnits = '0', implicitBurnUnits = '0', hasMintInput = false;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) tokenId = r.bytes();
    else if (field === 2 && wire === 2) location = decodeTxLocation(r.bytes(), order);
    else if (field === 3 && wire === 2) spentUnits = r.string();
    else if (field === 4 && wire === 2) outputUnits = r.string();
    else if (field === 5 && wire === 2) explicitBurnUnits = r.string();
    else if (field === 6 && wire === 2) mintedUnits = r.string();
    else if (field === 7 && wire === 2) implicitBurnUnits = r.string();
    else if (field === 8 && wire === 0) hasMintInput = r.bool();
    else r.skip(wire);
  }
  return {
    token_id: toHashHex32(tokenId, order), location, spent_units: spentUnits,
    output_units: outputUnits, explicit_burn_units: explicitBurnUnits,
    minted_units: mintedUnits, implicit_burn_units: implicitBurnUnits,
    has_mint_input: hasMintInput,
  };
}

function decodeBranchMatch(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let record = null;
  const matchingPositions = [];
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) record = decodeOutputRecord(r.bytes(), false, undefined, order);
    else if (field === 2 && wire === 0) matchingPositions.push(r.u32());
    else if (field === 2 && wire === 2) r.packedU32(matchingPositions);
    else r.skip(wire);
  }
  return {record, matching_positions: matchingPositions.map(String)};
}

function decodePagedEnvelope(buf, itemDecoder, branchQuery = false, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let snapshotToken = '', snapshot = null, coverage = null;
  const items = [];
  const unconfirmedItems = [];
  let nextCursor = '', exhausted = false;
  let postingReads = 0n, work = 0n;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) snapshotToken = r.string();
    else if (field === 2 && wire === 2) snapshot = decodeSnapshot(r.bytes(), order);
    else if (field === 3 && wire === 2) coverage = decodeCoverage(r.bytes());
    else if (field === 4 && wire === 2) items.push(itemDecoder(r.bytes()));
    else if (field === 5 && wire === 2) nextCursor = r.string();
    else if (field === 6 && wire === 0) exhausted = r.bool();
    else if (branchQuery && field === 7 && wire === 0) postingReads = r.u64();
    else if (branchQuery && field === 8 && wire === 0) work = r.u64();
    else if (branchQuery && field === 9 && wire === 2) unconfirmedItems.push(itemDecoder(r.bytes()));
    else r.skip(wire);
  }
  return {
    api_version: '1', snapshot_token: snapshotToken, snapshot, coverage,
    data: {items, next_cursor: nextCursor || null, exhausted, ...(branchQuery ? {
      unconfirmed_items: unconfirmedItems, posting_reads: postingReads.toString(), work: work.toString(),
    } : {})},
  };
}

function decodeSingleEnvelope(buf, dataDecoder, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let snapshotToken = '', snapshot = null, coverage = null, data = null;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) snapshotToken = r.string();
    else if (field === 2 && wire === 2) snapshot = decodeSnapshot(r.bytes(), order);
    else if (field === 3 && wire === 2) coverage = decodeCoverage(r.bytes());
    else if (field === 4 && wire === 2) data = dataDecoder(r.bytes());
    else r.skip(wire);
  }
  return {api_version: '1', snapshot_token: snapshotToken, snapshot, coverage, data};
}

function decodeRequiredSingleEnvelope(buf, dataDecoder, order = DEFAULT_NODE_HASH_ORDER) {
  const reply = decodeSingleEnvelope(buf, dataDecoder, order);
  if (!reply.data) throw new Error('Successful selector response is missing its record');
  return reply;
}

function decodeTxWireResponse(buf, order = DEFAULT_NODE_HASH_ORDER) {
  const r = new Reader(buf);
  let snapshotToken = '', snapshot = null, coverage = null;
  let txid = new Uint8Array(0), txhash = new Uint8Array(0);
  let totalBytes = 0n, offset = 0n, wireBytes = new Uint8Array(0), nextOffset = null;
  while (!r.eof) {
    const {field, wire} = r.tag();
    if (field === 1 && wire === 2) snapshotToken = r.string();
    else if (field === 2 && wire === 2) snapshot = decodeSnapshot(r.bytes(), order);
    else if (field === 3 && wire === 2) coverage = decodeCoverage(r.bytes());
    else if (field === 4 && wire === 2) txid = r.bytes();
    else if (field === 5 && wire === 2) txhash = r.bytes();
    else if (field === 6 && wire === 0) totalBytes = r.u64();
    else if (field === 7 && wire === 0) offset = r.u64();
    else if (field === 8 && wire === 2) wireBytes = r.bytes();
    else if (field === 9 && wire === 0) nextOffset = r.u64().toString();
    else r.skip(wire);
  }
  return {
    api_version: '1', snapshot_token: snapshotToken, snapshot, coverage,
    data: {
      txid: toHashHex32(txid, order), txhash: toHashHex32(txhash, order),
      total_bytes: totalBytes.toString(), offset: offset.toString(),
      bytes_hex: toHex(wireBytes), next_offset: nextOffset,
    },
  };
}

export function decodeRouteResponse(routePath, buf, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  if (routePath === '/status') return decodeLotusStatusResponse(buf, resolved);
  if (routePath === '/branches/outputs' || routePath === '/branches/utxos') {
    return decodePagedEnvelope(buf, b => decodeBranchMatch(b, resolved), true, resolved);
  }
  const outpoint = /^\/outputs\/([0-9a-f]{64})\/([0-9]+)$/.exec(routePath);
  if (outpoint) {
    return decodeRequiredSingleEnvelope(buf, b => decodeOutputRecord(b, false, outpoint, resolved), resolved);
  }
  if (routePath === '/blocks') return decodePagedEnvelope(buf, b => decodeBlockSummary(b, undefined, resolved), false, resolved);
  if (/^\/blocks\/[^/]+\/transactions$/.test(routePath)) {
    return decodePagedEnvelope(buf, b => decodeTxSummary(b, undefined, resolved), false, resolved);
  }
  const blockSelector = /^\/blocks\/(by-height\/)?([^/]+)$/.exec(routePath);
  if (blockSelector) {
    return decodeRequiredSingleEnvelope(buf, b => decodeBlockDetail(b, blockSelector, resolved), resolved);
  }
  const selector = /^\/transactions\/by-(id|hash)\/([0-9a-f]{64})$/.exec(routePath);
  if (selector) {
    return decodeRequiredSingleEnvelope(buf, b => decodeTxDetail(b, selector, resolved), resolved);
  }
  if (/^\/transactions\/by-id\/[^/]+\/inputs$/.test(routePath)) {
    return decodePagedEnvelope(buf, b => decodeTxInputRecord(b, resolved), false, resolved);
  }
  if (/^\/transactions\/by-id\/[^/]+\/outputs$/.test(routePath)) {
    return decodePagedEnvelope(buf, b => decodeOutputRecord(b, false, undefined, resolved), false, resolved);
  }
  if (/^\/transactions\/by-id\/[^/]+\/witnesses$/.test(routePath)) {
    return decodePagedEnvelope(buf, decodeWitnessRecord, false, resolved);
  }
  if (/^\/transactions\/by-id\/[^/]+\/wire$/.test(routePath)) {
    return decodeTxWireResponse(buf, resolved);
  }
  if (routePath === '/assets') return decodePagedEnvelope(buf, b => decodeAssetSummary(b, resolved), false, resolved);
  if (/^\/assets\/[^/]+$/.test(routePath)) return decodeSingleEnvelope(buf, b => decodeAssetSummary(b, resolved), resolved);
  if (/^\/assets\/[^/]+\/events$/.test(routePath)) return decodePagedEnvelope(buf, b => decodeAssetEvent(b, resolved), false, resolved);
  if (/^\/assets\/[^/]+\/outputs$/.test(routePath)) {
    return decodePagedEnvelope(buf, b => decodeOutputRecord(b, false, undefined, resolved), false, resolved);
  }
  throw new Error('Unknown confirmed-index route: ' + routePath);
}

// --- Request Encoder (Explorer JSON -> BranchQueryRequest protobuf) ---

export function encodeBranchQueryRequest(json, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = requireOrder(order);
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('BranchQueryRequest must be a JSON object');
  }
  const w = new Writer();
  if (json.any_branch !== undefined) {
    if (!Array.isArray(json.any_branch)) throw new Error('any_branch must be an array');
    for (const root of json.any_branch) w.bytes(1, parseHashBytes(root, resolved));
  }
  if (json.positions !== undefined) {
    if (!Array.isArray(json.positions)) throw new Error('positions must be an array');
    for (const clause of json.positions) {
      if (!clause || typeof clause !== 'object') throw new Error('Invalid position clause');
      const cw = new Writer();
      cw.u32(1, parseU32(clause.position));
      if (!Array.isArray(clause.roots)) throw new Error('clause.roots must be an array');
      for (const root of clause.roots) cw.bytes(2, parseHashBytes(root, resolved));
      w.message(2, cw.finish());
    }
  }
  if (json.page_size !== undefined && json.page_size !== null) {
    w.u32(3, parseU32(json.page_size), true);
  }
  if (json.cursor !== undefined && json.cursor !== null) {
    if (typeof json.cursor !== 'string') throw new Error('cursor must be a string');
    w.string(4, json.cursor);
  }
  if (json.include_burn !== undefined && json.include_burn !== null) {
    if (typeof json.include_burn !== 'boolean') throw new Error('include_burn must be a boolean');
    w.bool(5, json.include_burn, true);
  }
  return w.finish();
}

// --- Test / Fixture Encoders (for server & integration tests) ---

function encodeAnchor(a) {
  const w = new Writer();
  w.bytes(1, fromHex(a.block_id, 32));
  w.u64(2, BigInt(a.height));
  return w.finish();
}

function encodeBinding(b) {
  const w = new Writer();
  w.bytes(1, fromHex(b.chain_id, 32));
  w.bytes(2, fromHex(b.genesis, 32));
  w.bytes(3, fromHex(b.profile_id, 32));
  return w.finish();
}

function encodeEpoch(s) {
  if (/^(?:[0-9a-f]{2})+$/.test(s)) return Buffer.from(s, 'hex');
  return Buffer.from(s, 'utf8');
}

function encodeSnapshot(s) {
  const w = new Writer();
  w.bytes(1, fromHex(s.chain_id, 32));
  w.bytes(2, fromHex(s.genesis, 32));
  w.bytes(3, fromHex(s.profile_id, 32));
  if (s.tip) w.bytes(4, fromHex(s.tip, 32));
  if (s.height !== undefined) w.u64(5, BigInt(s.height));
  if (s.service_epoch) w.bytes(6, encodeEpoch(s.service_epoch));
  if (s.generation !== undefined) w.u64(7, BigInt(s.generation));
  return w.finish();
}

function encodeCoverage(c) {
  const w = new Writer();
  w.u64(1, BigInt(c.from_height ?? '0'));
  w.u64(2, BigInt(c.through_height ?? '0'));
  w.bool(3, Boolean(c.complete));
  if (c.scope) w.string(4, c.scope);
  return w.finish();
}

export function encodeLotusError(e) {
  const w = new Writer();
  if (e.error?.code) w.string(1, e.error.code);
  if (e.error?.meaning) w.string(2, e.error.meaning);
  if (e.snapshot) w.message(3, encodeSnapshot(e.snapshot));
  if (e.coverage) w.message(4, encodeCoverage(e.coverage));
  return w.finish();
}

export function encodeLotusStatusResponse(s) {
  const w = new Writer();
  w.bool(1, Boolean(s.ready));
  if (s.reason) w.string(2, s.reason);
  if (s.indexed_anchor) w.message(3, encodeAnchor(s.indexed_anchor));
  if (s.authoritative_anchor) w.message(4, encodeAnchor(s.authoritative_anchor));
  if (s.service_epoch) w.bytes(5, encodeEpoch(s.service_epoch));
  if (s.generation !== undefined && s.generation !== null) w.u64(6, BigInt(s.generation), true);
  if (s.binding) w.message(7, encodeBinding(s.binding));
  if (s.coverage) w.message(8, encodeCoverage(s.coverage));
  if (s.capabilities) {
    const cw = new Writer();
    const map = [
      [1, 'blocks'], [2, 'transactions'], [3, 'transaction_wire'], [4, 'outputs'],
      [5, 'assets'], [6, 'asset_events'], [7, 'branches'], [8, 'accepted_pool'],
      [9, 'detached_history'], [10, 'finality'],
    ];
    for (const [f, k] of map) cw.bool(f, Boolean(s.capabilities[k]));
    w.message(9, cw.finish());
  }
  if (s.limits) {
    const lw = new Writer();
    const map = [
      [1, 'request_bytes'], [2, 'response_bytes'], [3, 'page_size'], [4, 'cursor_bytes'],
      [5, 'wire_chunk_bytes'], [6, 'examined_records'], [7, 'key_reads'],
    ];
    for (const [f, k] of map) if (s.limits[k] !== undefined) lw.u64(f, BigInt(s.limits[k]));
    w.message(10, lw.finish());
  }
  if (s.fee_rate) {
    const fw = new Writer();
    if (s.fee_rate.atoms_per_kcu !== undefined) fw.u64(1, BigInt(s.fee_rate.atoms_per_kcu));
    if (s.fee_rate.height !== undefined) fw.u64(2, BigInt(s.fee_rate.height));
    if (s.fee_rate.floor_atoms_per_kcu !== undefined) fw.u64(3, BigInt(s.fee_rate.floor_atoms_per_kcu));
    if (s.fee_rate.block_id) fw.bytes(4, fromHex(s.fee_rate.block_id, 32));
    w.message(11, fw.finish());
  }
  return w.finish();
}

function encodeBlockSummary(block) {
  const w = new Writer();
  if (block.block_id) w.bytes(1, fromHex(block.block_id, 32));
  if (block.prev_id) w.bytes(2, fromHex(block.prev_id, 32));
  if (block.height !== undefined) w.u64(3, BigInt(block.height));
  if (block.time !== undefined) w.u64(4, BigInt(block.time));
  if (block.size !== undefined) w.u64(5, BigInt(block.size));
  if (block.tx_count !== undefined) w.u32(6, parseU32(block.tx_count));
  if (block.status) w.string(7, block.status);
  if (block.confirmations !== undefined) w.u64(8, BigInt(block.confirmations));
  return w.finish();
}

export function encodeLotusBlocksResponse(env) {
  const w = new Writer();
  if (env.snapshot_token) w.string(1, env.snapshot_token);
  if (env.snapshot) w.message(2, encodeSnapshot(env.snapshot));
  if (env.coverage) w.message(3, encodeCoverage(env.coverage));
  for (const block of env.data.items) w.message(4, encodeBlockSummary(block));
  if (env.data.next_cursor) w.string(5, env.data.next_cursor);
  w.bool(6, env.data.exhausted ?? true);
  return w.finish();
}

export function encodeLotusBlockResponse(env) {
  const w = new Writer();
  if (env.snapshot_token) w.string(1, env.snapshot_token);
  if (env.snapshot) w.message(2, encodeSnapshot(env.snapshot));
  if (env.coverage) w.message(3, encodeCoverage(env.coverage));
  if (env.data) {
    const dw = new Writer();
    dw.message(1, encodeBlockSummary(env.data));
    if (env.data.header_wire) dw.bytes(2, fromHex(env.data.header_wire));
    if (env.data.body_availability) dw.string(3, env.data.body_availability);
    if (env.data.finality) dw.string(4, env.data.finality);
    const header = env.data.header;
    if (header) {
      const hw = new Writer();
      hw.bytes(1, fromHex(header.prev_id, 32));
      hw.u32(2, parseU32(header.bits));
      hw.u64(3, BigInt(header.time));
      hw.u64(4, BigInt(header.nonce));
      hw.u32(5, parseU32(header.version));
      hw.u64(6, BigInt(header.size));
      hw.u64(7, BigInt(header.height));
      hw.bytes(8, fromHex(header.tx_root, 32));
      hw.bytes(9, fromHex(header.state_root, 32));
      dw.message(5, hw.finish());
    }
    w.message(4, dw.finish());
  }
  return w.finish();
}

export function encodeEmptyPagedResponse(env) {
  const w = new Writer();
  if (env.snapshot_token) w.string(1, env.snapshot_token);
  if (env.snapshot) w.message(2, encodeSnapshot(env.snapshot));
  if (env.coverage) w.message(3, encodeCoverage(env.coverage));
  if (env.data?.next_cursor) w.string(5, env.data.next_cursor);
  w.bool(6, env.data?.exhausted ?? true);
  return w.finish();
}
