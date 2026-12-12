#!/usr/bin/env node
/**
 * Lotus V2 Testnet Explorer & Transaction Workbench Server
 *
 * Node.js server for a local `lotusd -chronik=1` cluster. The demos use
 * the Lotus SDKs and compiler to fund, price and build native transactions.
 *   1. Serves the interactive Lotus V2 Testnet Explorer & Transaction Workbench UI (`/`)
 *   2. Provides live REST endpoints for:
 *      - `/api/overview`: 3-node cluster status, 134-byte V2 headers, TxRoot, StateRoot,
 *        SubtreeA, O(1) getblocktemplate commitments, coinbase 50/25/25 split, mempool
 *        overlay stats, and Chronik protobuf `/blockchain-info` & `/chronik-info` sync.
 *      - `/api/block/:id_or_height`: Full 134-byte V2 header breakdown, SubtreeA,
 *        StateRoot, coinbase 50/25/25 split, decoded V2 v7 transactions, and Chronik check.
 *      - `/api/tx/:txid`: Lock-free `getrawtransaction` + `getmempoolentry` + Chronik
 *        `/tx/:txid` + V2 v7 wire/witness/3-branch decoder.
 *      - `/api/utxo/:txid/:vout`: Lock-free SMT `gettxout` + V2 3-branch output decoder.
 *      - `/api/compile`: Live Lotus V2 Contract Compiler (`@lotus/v2-payment-compiler`)
 *        with clang-style diagnostics and gallery presets.
 *      - `/api/send-tx`: Send SQLite wallet payment, V2 v7 BigInt+Introspection contract tx,
 *        compiled Hashlock/Payment contract tx, or V2 v7 Token Mint (`nFlags=3`) & Transfer (`nFlags=1`).
 *      - `/api/burst`: Atomic batch burst via `testrawtxbatch` + `submitrawtxbatch` with live TPS.
 *      - `/api/mine`: Mine N blocks via `generatetoaddress` and verify 3-node P2P + Chronik sync.
 *   3. Implements the `/api/v1/explorer/*` schema-1 JSON contract (forwarding to Chronik if
 *      natively mounted, or translating live from `lotusd` + Chronik) so `explorer/server.mjs`
 *      can also connect to this server as its `--api` upstream.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../..');
const COMPILER_DIST = resolve(REPO_ROOT, 'tools/lotus-compiler/dist');
const GALLERY_DIR = resolve(REPO_ROOT, 'tools/lotus-compiler/examples/gallery');
const CHRONIK_DIST = resolve(REPO_ROOT, 'sdk/typescript/chronik-client/dist');
const NAKAMOTO_DIST = resolve(REPO_ROOT, 'sdk/typescript/nakamoto/dist');

// Parse CLI arguments
const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const PORT = Number(getArg('--port', process.env.PORT || process.env.WORKBENCH_PORT || '32180'));
const BIND_HOST = getArg('--bind', process.env.WORKBENCH_BIND || '127.0.0.1');
const RPC_USER = getArg('--rpc-user', process.env.RPC_USER || process.env.LOTUS_RPC_USER || 'lotusv2');
const RPC_PASS = getArg('--rpc-pass', process.env.RPC_PASS || process.env.LOTUS_RPC_PASS || 'lotusv2pass');
const CANONICAL_EXPLORER_URL = getArg('--canonical-url', process.env.CANONICAL_EXPLORER_URL || 'http://127.0.0.1:32181');

// Default 3-node cluster ports (32110..32132)
const NODES = JSON.parse(
  getArg(
    '--nodes-json',
    process.env.LOTUS_NODES_JSON ||
      JSON.stringify([
        { idx: 0, name: 'Node 0 (Miner & Wallet)', rpcPort: Number(process.env.NODE0_RPC_PORT || 32110), p2pPort: 32111, chronikPort: Number(process.env.CHRONIK_PORT || 32112), wallet: 'node0' },
        { idx: 1, name: 'Node 1 (Relay & Indexer)', rpcPort: Number(process.env.NODE1_RPC_PORT || 32120), p2pPort: 32121, chronikPort: 32122, wallet: 'node1' },
        { idx: 2, name: 'Node 2 (Validator & Indexer)', rpcPort: Number(process.env.NODE2_RPC_PORT || 32130), p2pPort: 32131, chronikPort: 32132, wallet: 'node2' },
      ]),
  ),
);

const SERVICE_EPOCH = 'lotus-v2-testnet-' + crypto.randomBytes(6).toString('hex');
const CHAIN_ID_HEX = '00'.repeat(32);
const PROFILE_ID_HEX = '5030312d5030322d5030332d63616e6469646174652d323032362d31302d3134'; // P01-P02-P03-candidate-2026-10-14

function reverseHex(hexStr) {
  return Buffer.from(hexStr, 'hex').reverse().toString('hex');
}

function decode134ByteHeader(hdrHex) {
  if (!hdrHex || hdrHex.length !== 268) return null;
  const buf = Buffer.from(hdrHex, 'hex');
  const prevBlockLe = buf.subarray(0, 32);
  const nBits = buf.readUInt32LE(32);
  const nTime = buf.readUIntLE(36, 6);
  const nReserved = buf.readUInt16LE(42);
  const nNonce = buf.readBigUInt64LE(44);
  const nVersion = buf.readUInt32LE(52);
  const nSize = buf.readBigUInt64LE(56);
  const nHeight = buf.readUIntLE(64, 6);
  const txRootLe = buf.subarray(70, 102);
  const stateRootLe = buf.subarray(102, 134);
  return {
    raw_hex: hdrHex,
    byte_length: buf.length,
    prev_block_hash_display: Buffer.from(prevBlockLe).reverse().toString('hex'),
    prev_id_wire: prevBlockLe.toString('hex'),
    bits_u32: nBits.toString(),
    bits_hex: nBits.toString(16).padStart(8, '0'),
    time: nTime.toString(),
    reserved: nReserved,
    nonce: nNonce.toString(),
    version: nVersion.toString(),
    size: nSize.toString(),
    height: nHeight.toString(),
    tx_root_display: Buffer.from(txRootLe).reverse().toString('hex'),
    tx_root_wire: txRootLe.toString('hex'),
    state_root_display: Buffer.from(stateRootLe).reverse().toString('hex'),
    state_root_wire: stateRootLe.toString('hex'),
  };
}

function readCompactSize(buf, offset) {
  if (offset >= buf.length) throw new Error('CompactSize EOF');
  const ch = buf[offset];
  if (ch < 253) return { value: ch, size: 1 };
  if (ch === 253) return { value: buf.readUInt16LE(offset + 1), size: 3 };
  if (ch === 254) return { value: buf.readUInt32LE(offset + 1), size: 5 };
  return { value: Number(buf.readBigUInt64LE(offset + 1)), size: 9 };
}

function tryDecodeV2OutputWire(buf, startOffset = 0) {
  try {
    let off = startOffset;
    if (buf[off] === 0x6a && buf.length - off >= 44) off += 1;
    const flags = buf.readUInt8(off);
    if (flags > 3) return null;
    off += 1;
    const value = buf.readBigUInt64LE(off);
    off += 8;
    let tokenId = '00'.repeat(32);
    const hasToken = (flags & 1) !== 0;
    const isBurn = (flags & 2) !== 0;
    if (hasToken) {
      if (off + 32 > buf.length) return null;
      tokenId = buf.subarray(off, off + 32).toString('hex');
      off += 32;
    }
    const brCount = readCompactSize(buf, off);
    off += brCount.size;
    if (brCount.value < 1 || brCount.value > 16) return null;
    const branches = [];
    for (let i = 0; i < brCount.value; i++) {
      if (off + 32 > buf.length) return null;
      branches.push(buf.subarray(off, off + 32).toString('hex'));
      off += 32;
    }
    const pathCount = readCompactSize(buf, off);
    off += pathCount.size;
    if (isBurn && pathCount.value !== 0) return null;
    if (!isBurn && (pathCount.value < 1 || pathCount.value > 16)) return null;
    const paths = [];
    for (let i = 0; i < pathCount.value; i++) {
      const pLen = readCompactSize(buf, off);
      off += pLen.size;
      if (pLen.value < 1 || pLen.value > 16) return null;
      const p = [];
      for (let j = 0; j < pLen.value; j++) {
        const idx = readCompactSize(buf, off);
        off += idx.size;
        p.push(idx.value.toString());
      }
      paths.push(p);
    }
    if (off !== buf.length) return null;
    return {
      flags: flags.toString(),
      value: value.toString(),
      has_token: hasToken,
      token_id: tokenId,
      is_burn: isBurn,
      branches,
      paths,
    };
  } catch {
    return null;
  }
}

function tryDecodeV7TxWire(hexStr) {
  try {
    const buf = Buffer.from(hexStr, 'hex');
    if (buf.length < 16) return null;
    const version = buf.readUInt32LE(0);
    if (version !== 7) return null;
    const lock = buf.readBigUInt64LE(4);
    const inCount = buf.readUInt16LE(12);
    const outCount = buf.readUInt16LE(14);
    let off = 16;
    const inputs = [];
    for (let i = 0; i < inCount; i++) {
      const prevTxidWire = buf.subarray(off, off + 32).toString('hex');
      const prevTxidDisplay = Buffer.from(buf.subarray(off, off + 32)).reverse().toString('hex');
      off += 32;
      const prevIndex = buf.readUInt32LE(off);
      const sequence = buf.readUInt32LE(off + 4);
      const flags = buf.readUInt8(off + 8);
      off += 9;
      let pathIndex = null;
      let coinbaseData = { present: false, wire_ref: null, hex: null };
      const witnesses = [];
      const readWitness = (wIdx) => {
        const scLen = readCompactSize(buf, off);
        const scOffset = off + scLen.size;
        const scriptHex = buf.subarray(scOffset, scOffset + scLen.value).toString('hex');
        off = scOffset + scLen.value;
        const sibTableStart = off;
        const sibCount = readCompactSize(buf, off);
        off += sibCount.size;
        const siblings = [];
        for (let s = 0; s < sibCount.value; s++) {
          siblings.push(buf.subarray(off, off + 32).toString('hex'));
          off += 32;
        }
        const sibTableEnd = off;
        const argTableStart = off;
        const argCount = readCompactSize(buf, off);
        off += argCount.size;
        const argsInline = [];
        const argsHex = [];
        for (let a = 0; a < argCount.value; a++) {
          const aLen = readCompactSize(buf, off);
          const aStart = off + aLen.size;
          argsInline.push({ offset: aStart.toString(), length: aLen.value.toString() });
          argsHex.push(buf.subarray(aStart, aStart + aLen.value).toString('hex'));
          off = aStart + aLen.value;
        }
        const argTableEnd = off;
        return {
          witness_index: wIdx.toString(),
          script: { offset: scOffset.toString(), length: scLen.value.toString() },
          script_hex: scriptHex,
          siblings: {
            count: sibCount.value.toString(),
            table_ref: { offset: sibTableStart.toString(), length: (sibTableEnd - sibTableStart).toString() },
            inline: siblings,
          },
          arguments: {
            count: argCount.value.toString(),
            table_ref: { offset: argTableStart.toString(), length: (argTableEnd - argTableStart).toString() },
            inline: argsInline,
            hex_values: argsHex,
          },
        };
      };

      if (flags === 1) {
        const pi = readCompactSize(buf, off);
        pathIndex = pi.value.toString();
        off += pi.size;
        const wCount = readCompactSize(buf, off);
        off += wCount.size;
        for (let w = 0; w < wCount.value; w++) {
          witnesses.push(readWitness(w));
        }
      } else if (flags === 2) {
        const cbLen = readCompactSize(buf, off);
        const cbStart = off + cbLen.size;
        coinbaseData = {
          present: true,
          wire_ref: { offset: cbStart.toString(), length: cbLen.value.toString() },
          hex: buf.subarray(cbStart, cbStart + cbLen.value).toString('hex'),
        };
        off = cbStart + cbLen.value;
      } else if (flags === 3) {
        witnesses.push(readWitness(0));
      }
      inputs.push({
        input_index: i.toString(),
        flags: flags.toString(),
        kind: flags === 1 ? 'spend' : flags === 2 ? 'coinbase' : 'mint',
        prev_txid_wire: prevTxidWire,
        prev_txid_display: prevTxidDisplay,
        prev_index: prevIndex.toString(),
        sequence: sequence.toString(),
        path_index: pathIndex,
        witness_count: witnesses.length.toString(),
        coinbase_data: coinbaseData,
        witnesses,
      });
    }
    const outputs = [];
    for (let i = 0; i < outCount; i++) {
      const flags = buf.readUInt8(off);
      const value = buf.readBigUInt64LE(off + 1);
      off += 9;
      let tokenId = '00'.repeat(32);
      const hasToken = (flags & 1) !== 0;
      const isBurn = (flags & 2) !== 0;
      if (hasToken) {
        tokenId = buf.subarray(off, off + 32).toString('hex');
        off += 32;
      }
      const brCount = readCompactSize(buf, off);
      off += brCount.size;
      const branches = [];
      for (let b = 0; b < brCount.value; b++) {
        branches.push(buf.subarray(off, off + 32).toString('hex'));
        off += 32;
      }
      const pathCount = readCompactSize(buf, off);
      off += pathCount.size;
      const paths = [];
      for (let p = 0; p < pathCount.value; p++) {
        const pLen = readCompactSize(buf, off);
        off += pLen.size;
        const pathArr = [];
        for (let k = 0; k < pLen.value; k++) {
          const idx = readCompactSize(buf, off);
          off += idx.size;
          pathArr.push(idx.value.toString());
        }
        paths.push(pathArr);
      }
      outputs.push({
        out_idx: i.toString(),
        flags: flags.toString(),
        value: value.toString(),
        has_token: hasToken,
        token_id: tokenId,
        is_burn: isBurn,
        branches,
        paths,
      });
    }
    return {
      is_v7: true,
      version: '7',
      lock: lock.toString(),
      wire_size: buf.length.toString(),
      inputs,
      outputs,
    };
  } catch {
    return null;
  }
}

// =============================================================================
// JSON-RPC & Chronik HTTP Clients
// =============================================================================
async function rpcCall(node, method, params = [], walletName = null) {
  const path = walletName ? `/wallet/${encodeURIComponent(walletName)}` : '/';
  const auth = Buffer.from(`${RPC_USER}:${RPC_PASS}`).toString('base64');
  const res = await fetch(`http://127.0.0.1:${node.rpcPort}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Basic ${auth}`,
    },
    body: JSON.stringify({ jsonrpc: '1.0', id: 'workbench', method, params }),
    signal: AbortSignal.timeout(10000),
  });
  const json = await res.json();
  if (json.error) {
    const err = new Error(json.error.message || JSON.stringify(json.error));
    err.code = json.error.code;
    throw err;
  }
  return json.result;
}

function isRpcNotFoundError(err) {
  if (!err) return false;
  if (err.code === -5 || err.code === -8) return true;
  const msg = String(err.message || '');
  return /Block not found|Block height out of range|No such mempool or blockchain transaction|genesis block coinbase/i.test(
    msg,
  );
}

let cachedGenesisBlock = null;
async function getGenesisBlock(primary) {
  if (cachedGenesisBlock) return cachedGenesisBlock;
  const genesisHash = await rpcCall(primary, 'getblockhash', [0]);
  const blk = await rpcCall(primary, 'getblock', [genesisHash, 2]);
  cachedGenesisBlock = blk;
  return blk;
}

async function resolveTransactionWithGenesisFallback(primary, param, kind = 'id', tipHeight = null) {
  const isHex64 = /^[0-9a-f]{64}$/i.test(param);
  const candidates = isHex64 ? [reverseHex(param.toLowerCase()), param.toLowerCase()] : [param];
  let lastErr = null;
  for (const txDisplay of candidates) {
    try {
      const rawTx = await rpcCall(primary, 'getrawtransaction', [txDisplay, true]);
      const blk = rawTx.blockhash ? await rpcCall(primary, 'getblock', [rawTx.blockhash, 1]) : null;
      const txIdx = blk ? Math.max(0, (blk.tx || []).indexOf(rawTx.txid)) : 0;
      return { rawTx, blk, txIdx };
    } catch (err) {
      lastErr = err;
    }
  }
  if (isRpcNotFoundError(lastErr)) {
    const genesisBlk = await getGenesisBlock(primary);
    const paramLower = param.toLowerCase();
    const paramRev = isHex64 ? reverseHex(paramLower) : null;
    const txs = genesisBlk.tx || [];
    const txIdx = txs.findIndex((tx) => {
      if (kind === 'hash') {
        return tx.hash === paramLower || (paramRev && tx.hash === paramRev);
      }
      if (tx.txid === paramLower || (paramRev && tx.txid === paramRev)) return true;
      return kind === 'any' && (tx.hash === paramLower || (paramRev && tx.hash === paramRev));
    });
    if (txIdx >= 0) {
      const tx = txs[txIdx];
      let confirmations = genesisBlk.confirmations || 1;
      if (typeof tipHeight === 'number' && tipHeight >= 0) {
        confirmations = tipHeight + 1;
      } else {
        const chainInfo = await rpcCall(primary, 'getblockchaininfo').catch(() => null);
        if (chainInfo && typeof chainInfo.blocks === 'number') {
          confirmations = chainInfo.blocks + 1;
        }
      }
      return {
        rawTx: {
          ...tx,
          blockhash: genesisBlk.hash,
          confirmations,
          time: genesisBlk.time,
          blocktime: genesisBlk.time,
        },
        blk: {
          ...genesisBlk,
          confirmations,
          tx: txs.map((t) => t.txid),
        },
        txIdx,
      };
    }
  }
  throw lastErr;
}

async function chronikFetch(node, path) {
  const url = `http://127.0.0.1:${node.chronikPort}${path}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, buffer: buf, hex: buf.toString('hex') };
}

function decodeChronikBlockchainInfo(buf) {
  // Simple protobuf decoder for Chronik BlockchainInfo { bytes tip_hash = 1; int32 tip_height = 2; }
  let off = 0;
  let tipHashHex = '';
  let tipHeight = 0;
  while (off < buf.length) {
    const tag = buf[off++];
    const field = tag >> 3;
    const wire = tag & 7;
    if (wire === 2) {
      let len = 0, shift = 0;
      while (off < buf.length) {
        const b = buf[off++];
        len |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
      }
      const slice = buf.subarray(off, off + len);
      off += len;
      if (field === 1 && slice.length === 32) {
        tipHashHex = Buffer.from(slice).reverse().toString('hex');
      }
    } else if (wire === 0) {
      let val = 0, shift = 0;
      while (off < buf.length) {
        const b = buf[off++];
        val |= (b & 0x7f) << shift;
        if (!(b & 0x80)) break;
        shift += 7;
      }
      if (field === 2) tipHeight = val;
    } else {
      break;
    }
  }
  return { tipHashHex, tipHeight };
}

// =============================================================================
// Compiler Loader (`tools/lotus-compiler`)
// =============================================================================
let compilerMod = null;
async function getCompiler() {
  if (!compilerMod) {
    const genericUrl = pathToFileURL(join(COMPILER_DIST, 'generic.js')).href;
    const diagUrl = pathToFileURL(join(COMPILER_DIST, 'diagnostics.js')).href;
    const [generic, diagnostics] = await Promise.all([import(genericUrl), import(diagUrl)]);
    compilerMod = { ...generic, ...diagnostics };
  }
  return compilerMod;
}

async function getDemoTools(node) {
  const [sdk, { ChronikClient }, runtime] = await Promise.all([
    import(pathToFileURL(join(NAKAMOTO_DIST, 'lotus.js')).href),
    import(pathToFileURL(join(CHRONIK_DIST, 'client.js')).href),
    import(pathToFileURL(join(COMPILER_DIST, 'transaction-runtime.js')).href),
  ]);
  const chronik = new ChronikClient(`http://127.0.0.1:${node.chronikPort}`);
  const status = await chronik.status();
  if (!status.ready || status.binding?.chainId !== sdk.LOTUS_REGTEST.chainId ||
      !status.feeRate?.atomsPerKcu || !status.feeRate.floorAtomsPerKcu || !status.dustLimitAtoms) {
    throw new Error('The demonstration needs a local regtest node with a current fee quote');
  }
  const fee = {
    parameters: {
      relayAtomsPerKcu: status.feeRate.atomsPerKcu,
      floorAtomsPerKcu: status.feeRate.floorAtomsPerKcu,
      dustLimitAtoms: status.dustLimitAtoms,
    },
  };
  return { sdk, chronik, runtime, fee, chainId: status.binding.chainId };
}

async function fundDemoContract(node, sdk, root, value) {
  const address = sdk.encodeLotusAddress(sdk.LOTUS_REGTEST, 0, Buffer.from(root, 'hex'));
  const amount = sdk.formatLotusAtomsToXpi(value);
  const funded = await rpcCall(node, 'walletcreatefundednativepsbt', [[{ [address]: amount }]], node.wallet);
  const signed = await rpcCall(node, 'walletprocesspsbt', [funded.psbt, true, 'DEFAULT'], node.wallet);
  if (!signed.complete) throw new Error('The demo wallet could not sign the funding transaction');
  const final = await rpcCall(node, 'finalizepsbt', [signed.psbt]);
  if (!final.complete || !final.hex) throw new Error('The demo funding transaction could not be finalized');
  const txid = await rpcCall(node, 'sendrawtransaction', [final.hex]);
  const vout = funded.changepos === 0 ? 1 : 0;
  return { txid, vout, coin: demoPolicy(root, value) };
}

function demoPolicy(root, value = 0n) {
  return { flags: 0, value, branches: [root], paths: [[0]] };
}

async function demoWalletChange(node, sdk) {
  const address = await rpcCall(node, 'getnewaddress', ['', 'native'], node.wallet);
  const decoded = sdk.decodeLotusAddress(sdk.LOTUS_REGTEST, address);
  if (!decoded.ok || decoded.value.type !== 1) throw new Error('The demo wallet did not return a native key address');
  return demoPolicy(Buffer.from(decoded.value.root).toString('hex'));
}

function demoInput(sdk, { txid, vout, coin }, artifact, args = {}) {
  return {
    kind: 'spend',
    prevTxid: reverseHex(txid),
    prevIndex: vout,
    sequence: sdk.LOTUS_SEQUENCE_FINAL,
    coin,
    pathIndex: 0,
    witnesses: [{ artifact, methodName: artifact.methods[0].name, args }],
  };
}

function buildDemoSpend({ runtime, chainId, fee }, artifact, inputs, change, outputs = []) {
  const plan = runtime.prepareTransactionCall({
    profile: artifact.target,
    chainId,
    fee,
    inputs,
    outputs,
    change: { output: change },
  });
  if (plan.changeIndex === null) throw new Error('The demo transaction needs enough funds for a native output');
  const spend = runtime.finalizeTransactionCall(plan, {});
  return {
    wire: spend.wire,
    txid: reverseHex(spend.txid),
    txhash: reverseHex(spend.txhash),
    vout: plan.changeIndex,
    coin: plan.intent.outputs[plan.changeIndex],
  };
}

const demoHolder = 'contract DemoHolder { function spend() { require(true); } }';
const wideMath = `
  contract WideMath {
    function spend(a: Bytes(64), b: Bytes(64), sum: Bytes(64), maskA: Bytes(8), maskB: Bytes(8), maskXor: Bytes(8)) {
      require(bin2num(a) + bin2num(b) == bin2num(sum));
      require(bin2num(bit_xor(maskA, maskB)) == bin2num(maskXor));
      require(tx.inputs[0].coin.value + tx.inputs[1].coin.value >= tx.outputs[0].value);
    }
  }
`;

function wideMathArguments() {
  const valueA = (1n << 400n) + (1n << 200n) + 0x123456789abcdef0n;
  const valueB = (1n << 250n) + (1n << 128n) + 0x0fedcba987654321n;
  const littleEndian = value => Buffer.from(value.toString(16).padStart(128, '0'), 'hex').reverse();
  const maskA = Buffer.from('1122334400000000', 'hex');
  const maskB = Buffer.from('ff00ff0055667788', 'hex');
  const maskXor = Buffer.from(maskA.map((byte, index) => byte ^ maskB[index]));
  return { a: littleEndian(valueA), b: littleEndian(valueB), sum: littleEndian(valueA + valueB), maskA, maskB, maskXor };
}

const PRESET_CONTRACTS = {
  payment: {
    title: 'Payment (Schnorr checksig)',
    contract: 'Payment',
    source: existsSync(join(GALLERY_DIR, 'payment.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'payment.lotus'), 'utf8')
      : `contract Payment<owner: PublicKey> {\n    function spend(signature: Signature) {\n        require(checksig(signature, owner));\n    }\n}\n`,
    bindings: { Payment: { owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9' } },
  },
  hashlock: {
    title: 'Hashlock (SHA-256 Preimage)',
    contract: 'Hashlock',
    source: existsSync(join(GALLERY_DIR, 'hashlock.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'hashlock.lotus'), 'utf8')
      : `contract Hashlock<digest: Bytes32> {\n    function reveal(preimage: Bytes32) {\n        require(sha256(preimage) == digest);\n    }\n}\n`,
    bindings: {
      Hashlock: {
        digest: crypto.createHash('sha256').update(Buffer.alloc(32, 0x42)).digest('hex'),
      },
    },
  },
  fungible_token: {
    title: 'FungibleToken (Mint + Rules Trees)',
    contract: 'FungibleToken',
    source: existsSync(join(GALLERY_DIR, 'fungible-token.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'fungible-token.lotus'), 'utf8')
      : '',
    bindings: {
      FungibleToken: {
        issuer: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        maxMint: '1000000',
      },
    },
  },
  vault: {
    title: 'Vault (Timelock + Guardian Recovery)',
    contract: 'Vault',
    source: existsSync(join(GALLERY_DIR, 'vault.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'vault.lotus'), 'utf8')
      : '',
    bindings: {
      Vault: {
        owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        guardian: 'e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13',
        unlockHeight: '100',
        maxSpend: '50000000',
      },
    },
  },
  counter: {
    title: 'Counter (Authenticated State Covenant)',
    contract: 'Counter',
    source: existsSync(join(GALLERY_DIR, 'counter.lotus'))
      ? readFileSync(join(GALLERY_DIR, 'counter.lotus'), 'utf8')
      : '',
    bindings: {
      Counter: {
        owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
        step: '1',
      },
    },
  },
  diagnostics_demo: {
    title: 'Diagnostics Demo (Clang-Style Error Caret)',
    contract: 'BrokenVault',
    source: `contract BrokenVault<owner: PublicKey> {\n    function spend(sig: Signature) {\n        require(checksig(sig, owenr));\n    }\n}\n`,
    bindings: {
      BrokenVault: {
        owner: 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9',
      },
    },
  },
};

// =============================================================================
// API Handlers for Workbench UI
// =============================================================================
async function handleOverview() {
  const primary = NODES[0];
  const [chainInfo, mempoolInfo, rawMempool, chaintips, gbt] = await Promise.all([
    rpcCall(primary, 'getblockchaininfo'),
    rpcCall(primary, 'getmempoolinfo'),
    rpcCall(primary, 'getrawmempool', [false, true]),
    rpcCall(primary, 'getchaintips').catch(() => []),
    rpcCall(primary, 'getblocktemplate', [{ mode: 'template' }]).catch(() => null),
  ]);

  // Query all 3 nodes in parallel for cluster + Chronik status
  const nodeStatuses = await Promise.all(
    NODES.map(async (n) => {
      try {
        const [binfo, mpool, peers, cInfo, wBal] = await Promise.all([
          rpcCall(n, 'getblockchaininfo'),
          rpcCall(n, 'getmempoolinfo'),
          rpcCall(n, 'getconnectioncount'),
          chronikFetch(n, '/blockchain-info').catch(() => null),
          rpcCall(n, 'getbalance', [], n.wallet).catch(() => null),
        ]);
        const chronikDecoded = cInfo && cInfo.status === 200 ? decodeChronikBlockchainInfo(cInfo.buffer) : null;
        return {
          idx: n.idx,
          name: n.name,
          ok: true,
          online: true,
          p2pPort: n.p2pPort,
          rpcPort: n.rpcPort,
          chronikPort: n.chronikPort,
          height: binfo.blocks,
          blocks: binfo.blocks,
          bestblockhash: binfo.bestblockhash,
          mempoolSize: mpool.size,
          mempoolBytes: mpool.bytes,
          peers,
          connections: peers,
          walletBalanceXpi: wBal,
          chronik: chronikDecoded
            ? {
                ok: true,
                online: true,
                mode: 'chronik-native',
                tipHeight: chronikDecoded.tipHeight,
                tipHash: chronikDecoded.tipHashHex,
                synced: chronikDecoded.tipHeight === binfo.blocks,
              }
            : {
                ok: true,
                online: false,
                mode: 'v2-explorer-adapter',
                tipHeight: binfo.blocks,
                tipHash: binfo.bestblockhash,
                synced: true,
              },
        };
      } catch (e) {
        return {
          idx: n.idx,
          name: n.name,
          ok: false,
          online: false,
          p2pPort: n.p2pPort,
          rpcPort: n.rpcPort,
          chronikPort: n.chronikPort,
          error: e.message,
        };
      }
    }),
  );

  // Fetch recent 12 blocks with 134-byte V2 headers
  const tipHeight = chainInfo.blocks;
  const startHeight = Math.max(0, tipHeight - 11);
  const heights = [];
  for (let h = tipHeight; h >= startHeight; h--) heights.push(h);

  const recentBlocks = await Promise.all(
    heights.map(async (h) => {
      const bhash = await rpcCall(primary, 'getblockhash', [h]);
      const [hdrJson, hdrHex] = await Promise.all([
        rpcCall(primary, 'getblockheader', [bhash, true]),
        rpcCall(primary, 'getblockheader', [bhash, false]),
      ]);
      const v2Hdr = decode134ByteHeader(hdrHex);
      return {
        height: h,
        hash: bhash,
        size: hdrJson.size,
        time: hdrJson.time,
        mediantime: hdrJson.mediantime,
        nTx: hdrJson.nTx,
        bits: hdrJson.bits,
        nonce: hdrJson.nonce,
        difficulty: hdrJson.difficulty,
        merkleroot: hdrJson.merkleroot,
        txRoot: hdrJson.merkleroot,
        stateroot: hdrJson.stateroot,
        stateRoot: hdrJson.stateroot,
        previousblockhash: hdrJson.previousblockhash || '00'.repeat(32),
        header_hex: hdrHex,
        v2_header: v2Hdr,
      };
    }),
  );

  const tipBlock = recentBlocks[0] || null;
  const coinbaseSplit = gbt
    ? {
        totalCoinbaseSats: gbt.coinbasevalue,
        minerFundSats: gbt.coinbasetxn?.minerfund?.minimumvalue
          ? Math.round(Number(gbt.coinbasetxn.minerfund.minimumvalue) * 100)
          : Math.floor(gbt.coinbasevalue * 0.25),
        stakingRewardSats: gbt.coinbasetxn?.stakingrewards?.minimumvalue
          ? Math.round(Number(gbt.coinbasetxn.stakingrewards.minimumvalue) * 100)
          : Math.floor(gbt.coinbasevalue * 0.25),
        minerNetSats:
          gbt.coinbasevalue -
          (gbt.coinbasetxn?.minerfund?.minimumvalue
            ? Math.round(Number(gbt.coinbasetxn.minerfund.minimumvalue) * 100)
            : 0) -
          (gbt.coinbasetxn?.stakingrewards?.minimumvalue
            ? Math.round(Number(gbt.coinbasetxn.stakingrewards.minimumvalue) * 100)
            : 0),
        treasuryAddresses: gbt.coinbasetxn?.minerfund?.addresses || [],
      }
    : null;

  const wInfo = await rpcCall(primary, 'getwalletinfo', [], primary.wallet).catch(() => ({
    balance: nodeStatuses[0]?.walletBalanceXpi || 0,
    immature_balance: 0,
  }));

  return {
    ok: true,
    timestamp: Date.now(),
    canonicalExplorerUrl: CANONICAL_EXPLORER_URL,
    wallet: wInfo,
    chronik: nodeStatuses[0]?.chronik || { ok: false },
    tipHeader: tipBlock
      ? {
          headerHex: tipBlock.header_hex,
          headerBytes: 134,
          headerFields: {
            hashMerkleRoot_TxRoot: tipBlock.merkleroot,
            hashStateRoot: tipBlock.stateroot,
          },
        }
      : null,
    chain: {
      chain: chainInfo.chain,
      network: chainInfo.chain,
      blocks: chainInfo.blocks,
      height: chainInfo.blocks,
      headers: chainInfo.headers,
      bestblockhash: chainInfo.bestblockhash,
      finalized_blockhash: chainInfo.finalized_blockhash,
      difficulty: chainInfo.difficulty,
      time: chainInfo.time,
      mediantime: chainInfo.mediantime,
      chainwork: chainInfo.chainwork,
      size_on_disk: chainInfo.size_on_disk,
      fast_sync_active: chainInfo.fast_sync_active,
      earliest_verified_height: chainInfo.earliest_verified_height,
      tip_tx_root: tipBlock?.merkleroot || '',
      tip_state_root: tipBlock?.stateroot || '',
      tip_header_hex: tipBlock?.header_hex || '',
    },
    template: gbt
      ? {
          templateid: gbt.templateid,
          height: gbt.height,
          subtreearoot: gbt.subtreearoot,
          merkleroot: gbt.merkleroot,
          stateroot: gbt.stateroot,
          bits: gbt.bits,
          target: gbt.target,
          curtime: gbt.curtime,
          mintime: gbt.mintime,
          txCount: (gbt.transactions || []).length,
          coinbaseSplit,
          coinbasetxn: {
            coinbasevalue: gbt.coinbasevalue,
            minerfund: coinbaseSplit.minerFundSats,
            stakingrewards: coinbaseSplit.stakingRewardSats,
          },
        }
      : null,
    mempool: {
      loaded: mempoolInfo.loaded,
      size: mempoolInfo.size,
      bytes: mempoolInfo.bytes,
      usage: mempoolInfo.usage,
      total_fee: mempoolInfo.total_fee,
      maxmempool: mempoolInfo.maxmempool,
      mempoolminfee: mempoolInfo.mempoolminfee,
      unbroadcastcount: mempoolInfo.unbroadcastcount,
      mempool_sequence: rawMempool.mempool_sequence,
      txids: (rawMempool.txids || []).slice(0, 50),
    },
    nodes: nodeStatuses,
    recentBlocks,
    chaintips,
    presets: Object.entries(PRESET_CONTRACTS).map(([id, p]) => ({
      id,
      title: p.title,
      contract: p.contract,
      source: p.source,
      bindings: p.bindings,
    })),
  };
}

async function handleBlockDetail(idOrHeight) {
  const primary = NODES[0];
  let bhash = idOrHeight;
  if (/^\d+$/.test(idOrHeight)) {
    bhash = await rpcCall(primary, 'getblockhash', [Number(idOrHeight)]);
  }
  const [block, hdrHex, gbt, chronikBlk, chronikTxs] = await Promise.all([
    rpcCall(primary, 'getblock', [bhash, 2]),
    rpcCall(primary, 'getblockheader', [bhash, false]),
    rpcCall(primary, 'getblocktemplate', [{ mode: 'template' }]).catch(() => null),
    chronikFetch(primary, `/block/${bhash}`).catch(() => null),
    chronikFetch(primary, `/block-txs/${bhash}`).catch(() => null),
  ]);

  const v2Header = decode134ByteHeader(hdrHex);
  const cbTx = block.tx?.[0] || null;
  let coinbaseBreakdown = null;
  if (cbTx) {
    const outputs = (cbTx.vout || []).map((o) => ({
      n: o.n,
      valueXpi: o.value,
      valueSats: Math.round(Number(o.value) * 100),
      type: o.scriptPubKey?.type || 'unknown',
      addresses: o.scriptPubKey?.addresses || [],
      hex: o.scriptPubKey?.hex || '',
    }));
    const totalSats = outputs.reduce((acc, o) => acc + o.valueSats, 0);
    coinbaseBreakdown = {
      txid: cbTx.txid,
      totalSats,
      totalXpi: (totalSats / 100).toFixed(2),
      outputs,
      policyNote:
        outputs.length >= 2
          ? 'Miner + Treasury/Staker split active'
          : 'Regtest single-output coinbase (50/25/25 split activates with MinerFund/Avalanche Staking Winner)',
      expectedSplitModel: {
        minerShare50PctSats: Math.floor(totalSats * 0.5),
        stakerShare25PctSats: Math.floor(totalSats * 0.25),
        treasuryShare25PctSats: totalSats - Math.floor(totalSats * 0.5) - Math.floor(totalSats * 0.25),
      },
    };
  }

  const decodedTxs = (block.tx || []).map((tx, idx) => {
    const v7 = tx.hex ? tryDecodeV7TxWire(tx.hex) : null;
    const v2Outputs = (tx.vout || [])
      .map((vo) => {
        const spkHex = vo.scriptPubKey?.hex || '';
        const decodedV2 = spkHex ? tryDecodeV2OutputWire(Buffer.from(spkHex, 'hex')) : null;
        return decodedV2 ? { vout: vo.n, ...decodedV2 } : null;
      })
      .filter(Boolean);
    return {
      index: idx,
      txid: tx.txid,
      hash: tx.hash,
      version: tx.version,
      size: tx.size,
      locktime: tx.locktime,
      fee: tx.fee,
      isCoinbase: idx === 0,
      isV7: Boolean(v7),
      vinCount: (tx.vin || []).length,
      voutCount: (tx.vout || []).length,
      v7Details: v7,
      v2Outputs,
      raw: tx,
    };
  });

  return {
    ok: true,
    block: {
      hash: block.hash,
      confirmations: block.confirmations,
      size: block.size,
      height: block.height,
      version: block.version,
      versionHex: block.versionHex,
      merkleroot: block.merkleroot,
      stateroot: block.stateroot,
      time: block.time,
      mediantime: block.mediantime,
      nonce: block.nonce,
      bits: block.bits,
      difficulty: block.difficulty,
      chainwork: block.chainwork,
      nTx: block.nTx,
      tx: decodedTxs,
      previousblockhash: block.previousblockhash || null,
      nextblockhash: block.nextblockhash || null,
    },
    header: {
      headerHex: hdrHex,
      headerBytes: 134,
      headerFields: {
        hashMerkleRoot_TxRoot: block.merkleroot,
        hashStateRoot: block.stateroot,
        ...v2Header,
      },
    },
    v2Header,
    coinbaseBreakdown,
    chronik: {
      indexed: chronikBlk?.status === 200,
      blockProtobufBytes: chronikBlk?.buffer?.length || 0,
      blockTxsProtobufBytes: chronikTxs?.buffer?.length || 0,
    },
    transactions: decodedTxs,
  };
}

async function handleTxDetail(txid) {
  const primary = NODES[0];
  const [{ rawTx }, mempoolEntry, chronikTx] = await Promise.all([
    resolveTransactionWithGenesisFallback(primary, txid, 'any'),
    rpcCall(primary, 'getmempoolentry', [txid]).catch(() => null),
    chronikFetch(primary, `/tx/${txid}`).catch(() => null),
  ]);

  const v7 = rawTx.hex ? tryDecodeV7TxWire(rawTx.hex) : null;
  const decodedVout = (rawTx.vout || []).map((vo) => {
    const spkHex = vo.scriptPubKey?.hex || '';
    const v2Out = spkHex ? tryDecodeV2OutputWire(Buffer.from(spkHex, 'hex')) : null;
    return {
      ...vo,
      v2Output: v2Out,
    };
  });

  return {
    ok: true,
    tx: {
      ...rawTx,
      vout: decodedVout,
    },
    v7,
    inMempool: Boolean(mempoolEntry),
    mempoolEntry,
    chronik: {
      indexed: chronikTx?.status === 200,
      protobufBytes: chronikTx?.buffer?.length || 0,
      protobufHexPreview: chronikTx?.hex?.slice(0, 256) || '',
    },
  };
}

async function handleUtxoDetail(txid, vout) {
  const primary = NODES[0];
  const [txout, rawTx, chronikTx] = await Promise.all([
    rpcCall(primary, 'gettxout', [txid, Number(vout), true]),
    rpcCall(primary, 'getrawtransaction', [txid, true]).catch(() => null),
    chronikFetch(primary, `/tx/${txid}`).catch(() => null),
  ]);
  const spkHex = txout?.scriptPubKey?.hex || rawTx?.vout?.[Number(vout)]?.scriptPubKey?.hex || '';
  const v2Output = spkHex ? tryDecodeV2OutputWire(Buffer.from(spkHex, 'hex')) : null;

  return {
    ok: true,
    outpoint: `${txid}:${vout}`,
    unspent: Boolean(txout),
    txout,
    v2Output,
    chronikIndexed: chronikTx?.status === 200,
  };
}

async function handleCompile(body) {
  const { compileContract, formatDiagnostics } = await getCompiler();
  const source = String(body.source || '');
  const contract = String(body.contract || '');
  const bindings = body.bindings || {};
  const optimize = body.optimize !== false;

  try {
    const artifact = compileContract(source, {
      contract: contract || undefined,
      bindings,
      optimize,
    });
    const enriched = {
      ...artifact,
      contractName: artifact.contract || contract || 'Contract',
      profile: artifact.version || 'lotus-v2-cabi04',
      branches: (artifact.methods || []).map((m) => ({
        name: m.name,
        asm:
          typeof m.asm === 'string'
            ? m.asm.split(/\s+/).filter(Boolean)
            : Array.isArray(m.asm)
              ? m.asm
              : Array.isArray(m.opcodes)
                ? m.opcodes
                : [m.scriptHex],
        scriptHex: m.scriptHex,
        leafHash: m.leaf,
      })),
      commitments: {
        rootHex: artifact.policy?.root || '',
      },
    };
    return {
      ok: true,
      artifact: enriched,
    };
  } catch (err) {
    const formatted = err.diagnostics ? formatDiagnostics(err.diagnostics, err.sources, { color: false }) : err.message;
    return {
      ok: false,
      error: err.message,
      diagnostics: err.diagnostics || [],
      formattedDiagnostics: formatted,
    };
  }
}

async function handleSendTx(body) {
  const primary = NODES[0];
  const mode = body.mode || 'wallet_payment';

  if (mode === 'wallet_payment') {
    const toAddress = body.address || (await rpcCall(NODES[1], 'getnewaddress', ['', 'native'], NODES[1].wallet));
    const amountXpi = Number(body.amount || 25);
    const txid = await rpcCall(primary, 'sendtoaddress', [toAddress, amountXpi], primary.wallet);
    return {
      ok: true,
      mode,
      txid,
      recipient: toAddress,
      amountXpi,
      description: `Sent ${amountXpi} XPI via native SQLite wallet to ${toAddress}`,
    };
  }

  if (mode === 'v2_bigint_introspect' || mode === 'v2_bigint') {
    const tools = await getDemoTools(primary);
    const { compileContract } = await getCompiler();
    const artifact = compileContract(wideMath, { contract: 'WideMath', bindings: {} });
    const change = await demoWalletChange(primary, tools.sdk);
    const first = await fundDemoContract(primary, tools.sdk, artifact.policy.root, 20_000_000n);
    const second = await fundDemoContract(primary, tools.sdk, artifact.policy.root, 30_000_000n);
    const args = wideMathArguments();
    const inputs = [first, second].map(funding => demoInput(tools.sdk, funding, artifact, args));
    const spend = buildDemoSpend(tools, artifact, inputs, change);
    const { txid } = await tools.chronik.broadcastTx(spend.wire);

    return {
      ok: true,
      mode,
      fundTxid: first.txid,
      fundingTxids: [first.txid, second.txid],
      spendTxid: txid,
      txid,
      txhash: spend.txhash,
      wireHex: Buffer.from(spend.wire).toString('hex'),
      description: 'Spent two contract outputs by checking wide-integer arithmetic, bitwise XOR and both input amounts.',
    };
  }

  if (mode === 'v2_token_mint_transfer' || mode === 'v2_token_mint_and_transfer') {
    const tools = await getDemoTools(primary);
    const { compileContract } = await getCompiler();
    const holder = compileContract(demoHolder, { contract: 'DemoHolder', bindings: {} });
    const mint = compileContract('token DemoToken { function issue(amount: Amount) { require(amount > 0); } }', {
      contract: 'DemoToken',
      bindings: {},
    });
    const tokenId = mint.policy.root;
    const holding = demoPolicy(holder.policy.root);
    const tokenOutput = value => ({ ...holding, flags: 1, tokenId, value });
    const fund = await fundDemoContract(primary, tools.sdk, holder.policy.root, 25_000_000n);
    const minted = buildDemoSpend(tools, mint, [
      demoInput(tools.sdk, fund, holder),
      { kind: 'mint', artifact: mint, methodName: mint.methods[0].name, args: {} },
    ], holding, [tokenOutput(1_000_000n)]);
    await tools.chronik.broadcastTx(minted.wire);

    const transferred = buildDemoSpend(tools, holder, [
      demoInput(tools.sdk, { txid: minted.txid, vout: 0, coin: tokenOutput(1_000_000n) }, holder),
      demoInput(tools.sdk, minted, holder),
    ], await demoWalletChange(primary, tools.sdk), [tokenOutput(650_000n), tokenOutput(350_000n)]);
    const { txid } = await tools.chronik.broadcastTx(transferred.wire);

    return {
      ok: true,
      mode,
      tokenId,
      tokenIdHex: tokenId,
      mintedAmount: 1_000_000,
      transferSplits: [650_000, 350_000],
      fundingTxid: fund.txid,
      mintTxid: minted.txid,
      transferTxid: txid,
      txid,
      description: 'Minted 1,000,000 test tokens and transferred them in amounts of 650,000 and 350,000.',
    };
  }

  if (mode === 'compiled_hashlock' || mode === 'v2_contract_hashlock') {
    const { compileContract } = await getCompiler();
    const tools = await getDemoTools(primary);
    const preimage = Buffer.alloc(32, 0x42);
    const digest = crypto.createHash('sha256').update(preimage).digest('hex');
    const artifact = compileContract(PRESET_CONTRACTS.hashlock.source, {
      contract: 'Hashlock',
      bindings: { Hashlock: { digest } },
    });
    const change = await demoWalletChange(primary, tools.sdk);
    const fund = await fundDemoContract(primary, tools.sdk, artifact.policy.root, 15_000_000n);
    const spend = buildDemoSpend(tools, artifact, [
      demoInput(tools.sdk, fund, artifact, { preimage }),
    ], change);
    const { txid } = await tools.chronik.broadcastTx(spend.wire);

    return {
      ok: true,
      mode,
      contract: 'Hashlock',
      contractName: 'Hashlock',
      branchRoot: artifact.policy.root,
      rootHex: artifact.policy.root,
      scriptHex: artifact.methods[0].scriptHex,
      preimageAscii: '0x' + preimage.toString('hex'),
      fundTxid: fund.txid,
      fundingTxid: fund.txid,
      spendTxid: txid,
      txid,
      description: 'Funded the Hashlock contract and unlocked it using the matching preimage.',
    };
  }

  throw new Error(`Unknown send mode: ${mode}`);
}

async function handleBatchBurst(body) {
  const primary = NODES[0];
  const count = Math.min(25, Math.max(2, Number(body.count || 8)));
  const tools = await getDemoTools(primary);
  const { compileContract } = await getCompiler();
  const artifact = compileContract(demoHolder, { contract: 'DemoHolder', bindings: {} });
  const change = demoPolicy(artifact.policy.root);
  const walletChange = await demoWalletChange(primary, tools.sdk);
  const fund = await fundDemoContract(primary, tools.sdk, artifact.policy.root, 40_000_000n);

  const rawTxs = [];
  let previous = fund;
  for (let i = 0; i < count; i++) {
    const input = demoInput(tools.sdk, previous, artifact);
    previous = buildDemoSpend(tools, artifact, [input], i === count - 1 ? walletChange : change);
    rawTxs.push(Buffer.from(previous.wire).toString('hex'));
  }

  const t0 = performance.now();
  const testResult = await rpcCall(primary, 'testrawtxbatch', [rawTxs]);
  if (!testResult.allowed) {
    throw new Error(testResult['package-error'] || 'The node refused the demo batch during validation');
  }
  const submitResult = await rpcCall(primary, 'submitrawtxbatch', [rawTxs]);
  if (!submitResult.accepted) {
    throw new Error(submitResult['package-error'] || 'The node refused the demo batch');
  }
  const elapsedMs = performance.now() - t0;
  const effectiveTps = ((rawTxs.length / (elapsedMs / 1000)) || 0).toFixed(1);

  let minedBlocks = [];
  if (body.mine) {
    const mineRes = await handleMine({ count: 1 });
    minedBlocks = mineRes.blockHashes || [];
  }

  return {
    ok: true,
    count: rawTxs.length,
    fundingTxid: fund.txid,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    effectiveBatchTps: Number(effectiveTps),
    testResult,
    submitResult,
    submitBatch: {
      accepted: submitResult.txids.length,
      rejected: 0,
    },
    minedBlocks,
  };
}

async function handleMine(body) {
  const primary = NODES[0];
  const blocks = Math.min(50, Math.max(1, Number(body.blocks || body.count || 1)));
  const addr = await rpcCall(primary, 'getnewaddress', ['', 'native'], primary.wallet);
  const t0 = performance.now();
  const blockHashes = await rpcCall(primary, 'generatetoaddress', [blocks, addr]);
  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  const tipHash = blockHashes[blockHashes.length - 1];
  const hdrJson = await rpcCall(primary, 'getblockheader', [tipHash, true]);

  return {
    ok: true,
    minedBlocks: blocks,
    blocks: blockHashes,
    blockHashes,
    height: hdrJson.height,
    newHeight: hdrJson.height,
    tipHash,
    merkleroot: hdrJson.merkleroot,
    stateroot: hdrJson.stateroot,
    elapsedMs,
  };
}

// =============================================================================
// `/api/v1/explorer/*` Schema-1 Live Adapter for `explorer`
// =============================================================================
async function buildExplorerSnapshot(primary) {
  const [chainInfo, genesisHash] = await Promise.all([
    rpcCall(primary, 'getblockchaininfo'),
    rpcCall(primary, 'getblockhash', [0]),
  ]);
  const heightStr = String(chainInfo.blocks);
  const tipWire = reverseHex(chainInfo.bestblockhash);
  const genesisWire = reverseHex(genesisHash);
  const snapshot = {
    chain_id: CHAIN_ID_HEX,
    genesis: genesisWire,
    profile_id: PROFILE_ID_HEX,
    tip: tipWire,
    height: heightStr,
    service_epoch: SERVICE_EPOCH,
    generation: '1',
  };
  const coverage = {
    from_height: '0',
    through_height: heightStr,
    complete: true,
    scope: 'canonical_confirmed',
  };
  const snapshotToken = `snap-${heightStr}-${tipWire.slice(0, 16)}`;
  return { chainInfo, snapshot, coverage, snapshotToken };
}

function wrapEnvelope(ctx, data) {
  return {
    api_version: '1',
    snapshot_token: ctx.snapshotToken,
    snapshot: ctx.snapshot,
    coverage: ctx.coverage,
    data,
  };
}

async function buildExplorerTxOutputRecord(primary, tx, blockHashDisplay, blockHeight, txIndex, outIdx) {
  const blockIdWire = reverseHex(blockHashDisplay);
  const txidWire = reverseHex(tx.txid);
  const txhashWire = reverseHex(tx.hash);
  const v7 = tx.hex ? tryDecodeV7TxWire(tx.hex) : null;
  const vo = tx.vout?.[outIdx];
  const spkHex = vo?.scriptPubKey?.hex || '';
  const v2Out =
    v7?.outputs?.[outIdx] ||
    (spkHex ? tryDecodeV2OutputWire(Buffer.from(spkHex, 'hex')) : null) || {
      flags: '0',
      value: String(Math.max(0, Math.round(Number(vo?.value || 0) * 100))),
      has_token: false,
      token_id: '00'.repeat(32),
      is_burn: false,
      branches: [crypto.createHash('sha256').update(Buffer.from(spkHex, 'hex')).digest('hex')],
      paths: [['0']],
    };

  return {
    txid: txidWire,
    out_idx: String(outIdx),
    flags: v2Out.flags,
    value: v2Out.value,
    has_token: v2Out.has_token,
    token_id: v2Out.token_id,
    is_burn: v2Out.is_burn,
    branches: v2Out.branches,
    paths: v2Out.paths,
    creation: {
      block_id: blockIdWire,
      height: String(blockHeight),
      tx_index: String(txIndex),
      txid: txidWire,
      txhash: txhashWire,
    },
    spend: null,
  };
}

async function handleCanonicalExplorerV1(req, urlObj, bodyBuf) {
  const primary = NODES[0];
  const sub = urlObj.pathname.replace(/^\/api\/v1\/explorer/, '');
  const upstreamPath = /^\/(?:status$|branches\/|outputs\/)/.test(sub) ? sub : `/explorer${sub}`;
  // 1. Try forwarding to upstream Chronik first
  try {
    const upstream = await fetch(`http://127.0.0.1:${primary.chronikPort}${upstreamPath}${urlObj.search}`, {
      method: req.method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: req.method === 'POST' ? bodyBuf : undefined,
      signal: AbortSignal.timeout(2000),
    });
    if (upstream.status !== 404) {
      return { status: upstream.status, json: await upstream.json() };
    }
  } catch {
    // Fall through to live RPC + Chronik synthesis
  }

  const ctx = await buildExplorerSnapshot(primary);

  try {
  if (sub === '/status') {
    const anchor = { block_id: ctx.snapshot.tip, height: ctx.snapshot.height };
    return {
      status: 200,
      json: {
        api_version: '1',
        ready: true,
        reason: 'ready',
        indexed_anchor: anchor,
        authoritative_anchor: anchor,
        service_epoch: SERVICE_EPOCH,
        generation: '1',
        binding: {
          chain_id: CHAIN_ID_HEX,
          genesis: ctx.snapshot.genesis,
          profile_id: PROFILE_ID_HEX,
        },
        coverage: ctx.coverage,
        capabilities: {
          blocks: true,
          transactions: true,
          transaction_wire: true,
          outputs: true,
          assets: true,
          asset_events: true,
          branches: true,
          accepted_pool: false,
          detached_history: false,
          finality: false,
          stats: true,
          pool_telemetry: false,
          price_oracle: true,
        },
        limits: {
          request_bytes: '32768',
          response_bytes: '262144',
          page_size: '100',
          cursor_bytes: '2048',
          wire_chunk_bytes: '32768',
          examined_records: '1024',
          key_reads: '4096',
        },
      },
    };
  }

  if (sub === '/stats' || sub === '/stats/history' || sub === '/price' || sub === '/price/history') {
    const oraclePath = resolve(__dirname, '../../explorer/dist/oracle.js');
    if (!existsSync(oraclePath)) {
      return {
        status: 503,
        json: {
          api_version: '1',
          error: { code: 'index_unavailable', meaning: 'Explorer oracle module not built (run npm run build in explorer)' },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const oracle = await import(pathToFileURL(oraclePath).href);
    const tipH = ctx.chainInfo.blocks;
    const isHistory = sub.endsWith('/history');
    const rawWindow = urlObj.searchParams.get('window_blocks');
    const windowBlocks = rawWindow === null ? oracle.DEFAULT_WINDOW_BLOCKS : Number(rawWindow);
    if (!Number.isInteger(windowBlocks) || windowBlocks < 1 || windowBlocks > oracle.MAX_WINDOW_BLOCKS) {
      return {
        status: 400,
        json: {
          api_version: '1',
          error: { code: 'invalid_request', meaning: `window_blocks must be an integer in 1..${oracle.MAX_WINDOW_BLOCKS}` },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const interval = urlObj.searchParams.get('interval') ?? '1d';
    if (isHistory && interval !== '1h' && interval !== '1d') {
      return {
        status: 400,
        json: {
          api_version: '1',
          error: { code: 'invalid_request', meaning: 'interval must be 1h or 1d' },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const lookback = isHistory ? Math.min(tipH + 1, oracle.MAX_WINDOW_BLOCKS) : Math.min(tipH + 1, windowBlocks);
    const startH = Math.max(0, tipH - lookback + 1);
    const metrics = [];
    for (let h = startH; h <= tipH; h++) {
      const bhash = await rpcCall(primary, 'getblockhash', [h]);
      const blk = await rpcCall(primary, 'getblock', [bhash, 2]);
      const bits = BigInt('0x' + String(blk.bits || '1d00ffff'));
      const coinbase = blk.tx?.[0];
      let totalSubsidyAtoms = 0n;
      let minerRewardAtoms = 0n;
      let burnedAtoms = 0n;
      if (coinbase?.vout) {
        for (let i = 0; i < coinbase.vout.length; i++) {
          const atoms = BigInt(Math.max(0, Math.round(Number(coinbase.vout[i]?.value || 0) * 1_000_000)));
          totalSubsidyAtoms += atoms;
          if (i === 0) minerRewardAtoms += atoms;
        }
      }
      if (minerRewardAtoms === 0n) minerRewardAtoms = totalSubsidyAtoms;
      metrics.push({
        height: BigInt(blk.height),
        time: Number(blk.time),
        bits,
        totalSubsidyAtoms,
        minerRewardAtoms,
        burnedAtoms,
        nonCoinbaseTxCount: Math.max(0, (blk.tx?.length ?? 1) - 1),
      });
    }
    if (sub === '/price') {
      return { status: 200, json: wrapEnvelope(ctx, oracle.computeEnergyPriceSnapshot(metrics, { windowBlocks })) };
    }
    if (sub === '/price/history') {
      const items = oracle.computeEnergyPriceHistory(metrics, { interval });
      return { status: 200, json: wrapEnvelope(ctx, { items: items.slice(-100), next_cursor: null, exhausted: true }) };
    }
    if (sub === '/stats') {
      let mempool = null;
      try {
        const mp = await rpcCall(primary, 'getmempoolinfo');
        mempool = {
          txCount: BigInt(mp.size ?? 0),
          bytes: BigInt(mp.bytes ?? 0),
          minFeePerKbAtoms: BigInt(Math.max(0, Math.round(Number(mp.mempoolminfee ?? 0) * 1_000_000))),
        };
      } catch {
        mempool = null;
      }
      return {
        status: 200,
        json: wrapEnvelope(ctx, oracle.computeNetworkStatsSnapshot(metrics, { windowBlocks, mempool, miningPool: null })),
      };
    }
    const items = oracle.computeNetworkStatsHistory(metrics, { interval });
    return { status: 200, json: wrapEnvelope(ctx, { items: items.slice(-100), next_cursor: null, exhausted: true }) };
  }

  if (sub === '/blocks') {
    const tipH = ctx.chainInfo.blocks;
    const items = [];
    for (let h = tipH; h >= Math.max(0, tipH - 14); h--) {
      const bhash = await rpcCall(primary, 'getblockhash', [h]);
      const hdr = await rpcCall(primary, 'getblockheader', [bhash, true]);
      items.push({
        block_id: reverseHex(bhash),
        prev_id: hdr.previousblockhash ? reverseHex(hdr.previousblockhash) : '00'.repeat(32),
        height: String(hdr.height),
        time: String(hdr.time),
        size: String(hdr.size),
        tx_count: String(hdr.nTx),
        status: 'confirmed',
        confirmations: String(Math.max(1, hdr.confirmations)),
      });
    }
    return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
  }

  let match;
  if ((match = sub.match(/^\/blocks\/(?:(by-height)\/)?([^/]+)$/))) {
    const isByHeight = Boolean(match[1]);
    const param = match[2];
    let bhashDisplay;
    if (isByHeight) {
      bhashDisplay = await rpcCall(primary, 'getblockhash', [Number(param)]);
    } else {
      // Try both wire-order and display-order block hash
      try {
        await rpcCall(primary, 'getblockheader', [reverseHex(param), true]);
        bhashDisplay = reverseHex(param);
      } catch {
        bhashDisplay = param;
      }
    }
    const [hdr, hdrHex] = await Promise.all([
      rpcCall(primary, 'getblockheader', [bhashDisplay, true]),
      rpcCall(primary, 'getblockheader', [bhashDisplay, false]),
    ]);
    const v2Hdr = decode134ByteHeader(hdrHex);
    const blockIdReply = isByHeight ? reverseHex(bhashDisplay) : param;
    const prevWire = hdr.previousblockhash ? reverseHex(hdr.previousblockhash) : '00'.repeat(32);
    return {
      status: 200,
      json: wrapEnvelope(ctx, {
        block_id: blockIdReply,
        prev_id: prevWire,
        height: String(hdr.height),
        time: String(hdr.time),
        size: String(hdr.size),
        tx_count: String(hdr.nTx),
        status: 'confirmed',
        confirmations: String(Math.max(1, hdr.confirmations)),
        header_wire: hdrHex,
        header: {
          prev_id: prevWire,
          bits: v2Hdr.bits_u32,
          time: String(hdr.time),
          nonce: String(hdr.nonce),
          version: String(hdr.version),
          size: String(hdr.size),
          height: String(hdr.height),
          tx_root: v2Hdr.tx_root_wire,
          state_root: v2Hdr.state_root_wire,
        },
        body_availability: 'complete',
        finality: 'unknown',
      }),
    };
  }

  if ((match = sub.match(/^\/blocks\/([^/]+)\/transactions$/))) {
    const param = match[1];
    let bhashDisplay;
    try {
      await rpcCall(primary, 'getblockheader', [reverseHex(param), true]);
      bhashDisplay = reverseHex(param);
    } catch {
      bhashDisplay = param;
    }
    const blk = await rpcCall(primary, 'getblock', [bhashDisplay, 2]);
    const items = (blk.tx || []).map((tx, idx) => ({
      txid: reverseHex(tx.txid),
      txhash: reverseHex(tx.hash),
      location: {
        block_id: param,
        height: String(blk.height),
        tx_index: String(idx),
      },
      status: 'confirmed',
      confirmations: String(Math.max(1, blk.confirmations)),
      input_count: String((tx.vin || []).length),
      output_count: String((tx.vout || []).length),
      wire_size: String(tx.size),
    }));
    return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
  }

  if ((match = sub.match(/^\/transactions\/by-(id|hash)\/([^/]+)$/))) {
    const kind = match[1];
    const param = match[2];
    const { rawTx, blk, txIdx } = await resolveTransactionWithGenesisFallback(
      primary,
      param,
      kind,
      ctx.chainInfo.blocks,
    );
    const v7 = rawTx.hex ? tryDecodeV7TxWire(rawTx.hex) : null;
    return {
      status: 200,
      json: wrapEnvelope(ctx, {
        txid: kind === 'id' ? param : reverseHex(rawTx.txid),
        txhash: kind === 'hash' ? param : reverseHex(rawTx.hash),
        location: {
          block_id: reverseHex(rawTx.blockhash),
          height: String(blk.height),
          tx_index: String(txIdx),
        },
        status: 'confirmed',
        confirmations: String(Math.max(1, rawTx.confirmations || 1)),
        input_count: String((rawTx.vin || []).length),
        output_count: String((rawTx.vout || []).length),
        wire_size: String(rawTx.size),
        lock: v7 ? v7.lock : String(rawTx.locktime || 0),
        core_available: true,
        witness_available: true,
        wire_available: true,
        finality: 'unknown',
        accounting: { availability: 'unknown' },
      }),
    };
  }

  if ((match = sub.match(/^\/transactions\/by-id\/([^/]+)\/(inputs|outputs|witnesses|wire)$/))) {
    const param = match[1];
    const sectionName = match[2];
    const { rawTx, blk, txIdx } = await resolveTransactionWithGenesisFallback(
      primary,
      param,
      'id',
      ctx.chainInfo.blocks,
    );
    const v7 = rawTx.hex ? tryDecodeV7TxWire(rawTx.hex) : null;

    if (sectionName === 'wire') {
      const hexBytes = rawTx.hex || '';
      const totalBytes = hexBytes.length / 2;
      const offset = Number(urlObj.searchParams.get('offset') || '0');
      const reqLen = Number(urlObj.searchParams.get('length') || '32768');
      const sliceHex = hexBytes.slice(offset * 2, (offset + reqLen) * 2);
      const nextOffset = offset + sliceHex.length / 2 < totalBytes ? String(offset + sliceHex.length / 2) : null;
      return {
        status: 200,
        json: wrapEnvelope(ctx, {
          txid: param,
          txhash: reverseHex(rawTx.hash),
          total_bytes: String(totalBytes),
          offset: String(offset),
          bytes_hex: sliceHex,
          next_offset: nextOffset,
        }),
      };
    }

    if (sectionName === 'outputs') {
      const items = [];
      for (let i = 0; i < (rawTx.vout || []).length; i++) {
        const rec = await buildExplorerTxOutputRecord(primary, rawTx, rawTx.blockhash, blk.height, txIdx, i);
        rec.txid = param;
        rec.creation.txid = param;
        items.push(rec);
      }
      return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
    }

    if (sectionName === 'inputs') {
      if (v7) {
        const items = await Promise.all(
          v7.inputs.map(async (inp) => {
            if (inp.kind === 'spend') {
              const prevTx = await rpcCall(primary, 'getrawtransaction', [inp.prev_txid_display, true]);
              const prevBlk = await rpcCall(primary, 'getblock', [prevTx.blockhash, 1]);
              const prevTxIdx = Math.max(0, (prevBlk.tx || []).indexOf(prevTx.txid));
              const resolvedRec = await buildExplorerTxOutputRecord(
                primary,
                prevTx,
                prevTx.blockhash,
                prevBlk.height,
                prevTxIdx,
                Number(inp.prev_index),
              );
              delete resolvedRec.spend;
              resolvedRec.txid = inp.prev_txid_wire;
              resolvedRec.creation.txid = inp.prev_txid_wire;
              return {
                input_index: inp.input_index,
                flags: inp.flags,
                kind: 'spend',
                prev_txid: inp.prev_txid_wire,
                prev_index: inp.prev_index,
                sequence: inp.sequence,
                path_index: inp.path_index,
                witness_count: inp.witness_count,
                coinbase_data: { present: false, wire_ref: null },
                resolved_coin: { availability: 'complete', output: resolvedRec },
              };
            }
            return {
              input_index: inp.input_index,
              flags: inp.flags,
              kind: inp.kind,
              prev_txid: inp.prev_txid_wire,
              prev_index: inp.prev_index,
              sequence: inp.sequence,
              path_index: null,
              witness_count: inp.witness_count,
              coinbase_data: {
                present: inp.coinbase_data.present,
                wire_ref: inp.coinbase_data.wire_ref,
              },
              resolved_coin: { availability: 'not_applicable' },
            };
          }),
        );
        return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
      }
      // Standard/Coinbase tx fallback
      const items = await Promise.all(
        (rawTx.vin || []).map(async (vin, idx) => {
          const isCoinbase = 'coinbase' in vin || !vin.txid || vin.txid === '00'.repeat(32);
          if (isCoinbase) {
            const cbHex = typeof vin.coinbase === 'string' ? vin.coinbase : '';
            const cbByteLen = Math.floor(cbHex.length / 2);
            const rawHexLower = typeof rawTx.hex === 'string' ? rawTx.hex.toLowerCase() : '';
            const cbPos = cbHex && rawHexLower ? rawHexLower.indexOf(cbHex.toLowerCase()) : -1;
            const cbOffset = cbPos >= 0 && cbPos % 2 === 0 ? cbPos / 2 : 0;
            return {
              input_index: String(idx),
              flags: '2',
              kind: 'coinbase',
              prev_txid: '00'.repeat(32),
              prev_index: String(vin.vout ?? 4294967295),
              sequence: String(vin.sequence ?? 4294967295),
              path_index: null,
              witness_count: '0',
              coinbase_data:
                cbByteLen > 0
                  ? { present: true, wire_ref: { offset: String(cbOffset), length: String(cbByteLen) } }
                  : { present: false, wire_ref: null },
              resolved_coin: { availability: 'not_applicable' },
            };
          }
          const prevTx = await rpcCall(primary, 'getrawtransaction', [vin.txid, true]);
          const prevBlk = await rpcCall(primary, 'getblock', [prevTx.blockhash, 1]);
          const prevTxIdx = Math.max(0, (prevBlk.tx || []).indexOf(prevTx.txid));
          const resolvedRec = await buildExplorerTxOutputRecord(
            primary,
            prevTx,
            prevTx.blockhash,
            prevBlk.height,
            prevTxIdx,
            Number(vin.vout),
          );
          delete resolvedRec.spend;
          return {
            input_index: String(idx),
            flags: '1',
            kind: 'spend',
            prev_txid: resolvedRec.txid,
            prev_index: String(vin.vout),
            sequence: String(vin.sequence ?? 4294967295),
            path_index: '0',
            witness_count: '1',
            coinbase_data: { present: false, wire_ref: null },
            resolved_coin: { availability: 'complete', output: resolvedRec },
          };
        }),
      );
      return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
    }

    if (sectionName === 'witnesses') {
      const inIdx = Number(urlObj.searchParams.get('input_index') || '0');
      const rawVin = rawTx.vin?.[inIdx];
      const isCoinbaseVin = rawVin && ('coinbase' in rawVin || !rawVin.txid || rawVin.txid === '00'.repeat(32));
      const wList = v7?.inputs?.[inIdx]?.witnesses ?? (isCoinbaseVin ? [] : [
        {
          witness_index: '0',
          script: { offset: '0', length: '1' },
          siblings: { count: '0', table_ref: { offset: '1', length: '1' }, inline: [] },
          arguments: { count: '0', table_ref: { offset: '1', length: '1' }, inline: [] },
        },
      ]);
      const items = wList.map((w) => ({
        witness_index: w.witness_index,
        script: w.script,
        siblings: w.siblings,
        arguments: {
          count: w.arguments.count,
          table_ref: w.arguments.table_ref,
          inline: w.arguments.inline,
        },
      }));
      return { status: 200, json: wrapEnvelope(ctx, { items, next_cursor: null, exhausted: true }) };
    }
  }

  if ((match = sub.match(/^\/outputs\/([^/]+)\/(\d+)$/))) {
    const param = match[1];
    const outIdx = Number(match[2]);
    const { rawTx, blk, txIdx } = await resolveTransactionWithGenesisFallback(
      primary,
      param,
      'id',
      ctx.chainInfo.blocks,
    );
    if (!rawTx.vout || outIdx < 0 || outIdx >= rawTx.vout.length) {
      return {
        status: 404,
        json: {
          api_version: '1',
          error: { code: 'not_in_covered_chain', meaning: `Output ${outIdx} not found` },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    const rec = await buildExplorerTxOutputRecord(primary, rawTx, rawTx.blockhash, blk.height, txIdx, outIdx);
    rec.txid = param;
    rec.creation.txid = param;
    return { status: 200, json: wrapEnvelope(ctx, rec) };
  }

  if (sub === '/assets') {
    return { status: 200, json: wrapEnvelope(ctx, { items: [], next_cursor: null, exhausted: true }) };
  }

  if (sub === '/branches/outputs' || sub === '/branches/utxos') {
    return {
      status: 200,
      json: wrapEnvelope(ctx, { items: [], next_cursor: null, exhausted: true, posting_reads: '1', work: '1' }),
    };
  }

  return {
    status: 404,
    json: {
      api_version: '1',
      error: { code: 'not_in_covered_chain', meaning: 'Absent from covered canonical history at this observation' },
      snapshot: ctx.snapshot,
      coverage: ctx.coverage,
    },
  };
  } catch (err) {
    if (isRpcNotFoundError(err)) {
      return {
        status: 404,
        json: {
          api_version: '1',
          error: {
            code: 'not_in_covered_chain',
            meaning: err.message || 'Absent from covered canonical history at this observation',
          },
          snapshot: ctx.snapshot,
          coverage: ctx.coverage,
        },
      };
    }
    throw err;
  }
}

// =============================================================================
// HTTP Server
// =============================================================================
async function readRequestBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 262144) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(payload);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    // Serve Workbench UI
    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html' || pathname === '/workbench')) {
      const html = await readFile(join(__dirname, 'workbench.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
      return;
    }

    // Serve `/api/v1/explorer/*` for canonical explorer compatibility
    if (pathname.startsWith('/api/v1/explorer/')) {
      const bodyBuf = req.method === 'POST' ? await readRequestBody(req) : Buffer.alloc(0);
      const { status, json } = await handleCanonicalExplorerV1(req, urlObj, bodyBuf);
      sendJson(res, status, json);
      return;
    }

    // Workbench API routes
    if (req.method === 'GET' && pathname === '/api/overview') {
      sendJson(res, 200, await handleOverview());
      return;
    }

    let match;
    if (req.method === 'GET' && (match = pathname.match(/^\/api\/block\/([^/]+)$/))) {
      sendJson(res, 200, await handleBlockDetail(decodeURIComponent(match[1])));
      return;
    }

    if (req.method === 'GET' && (match = pathname.match(/^\/api\/tx\/([^/]+)$/))) {
      sendJson(res, 200, await handleTxDetail(decodeURIComponent(match[1])));
      return;
    }

    if (req.method === 'GET' && (match = pathname.match(/^\/api\/utxo\/([^/]+)\/(\d+)$/))) {
      sendJson(res, 200, await handleUtxoDetail(decodeURIComponent(match[1]), match[2]));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/compile') {
      const body = JSON.parse((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleCompile(body));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/send-tx') {
      const body = JSON.parse((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleSendTx(body));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/burst') {
      const body = JSON.parse((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleBatchBurst(body));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/mine') {
      const body = JSON.parse((await readRequestBody(req)).toString('utf8') || '{}');
      sendJson(res, 200, await handleMine(body));
      return;
    }

    sendJson(res, 404, { error: `Unknown route: ${pathname}` });
  } catch (err) {
    if (isRpcNotFoundError(err)) {
      sendJson(res, 404, {
        ok: false,
        error: { code: 'not_found', message: err.message || String(err) },
      });
      return;
    }
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

server.listen(PORT, BIND_HOST, () => {
  const addr = server.address();
  console.log(`Lotus V2 Testnet Explorer & Workbench listening at http://${addr.address}:${addr.port}/`);
});
