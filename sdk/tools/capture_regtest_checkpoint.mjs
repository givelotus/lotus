#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { decodeBlockTotals, decodeCoreRawTransaction, decodeLotusStatusResponse } from '../../explorer/chronik-proto.mjs';
import { LOTUS_MINING_ALGORITHM, taggedBlake3, v2BlockHash as hashLotusHeader } from '../../wallets/node-pwa/src/lib/mining-hashes.js';
import { compactTarget } from '../../wallets/node-pwa/src/lib/mining-work.js';
import { encode } from '../../wallets/node-pwa/src/lib/xpiaddr.js';
import { freePort, startNode } from '../../wallets/node-pwa/test/smoke/regtest.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ID_BYTES = 32;
const HEADER_BYTES = 134;
const COINBASE_MAX_BYTES = 10_000;
const MONETARY_RECORD_BYTES = 92;
const HEADER_HISTORY_TAG = 'Lotus/header/history';
const MOCK_TIME_OFFSET = 120;
const execFileAsync = promisify(execFile);
const profileRenderer = fileURLToPath(new URL('generate_profile_bindings.py', import.meta.url));

function hex(value, length, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]+$/.test(value) || value.length % 2 !== 0 ||
      (length !== undefined && value.length !== 2 * length)) {
    throw new Error(`Missing or invalid ${label}`);
  }
  return value;
}

function requireEqual(actual, expected, label) {
  if (actual !== expected) throw new Error(`${label} disagrees (expected ${expected}, got ${actual})`);
}

function projectDigest(digest, order) {
  return order === 'native' ? digest : Buffer.from(digest, 'hex').reverse().toString('hex');
}

function readCoinbaseLength(bytes, offset, label) {
  const marker = bytes[offset];
  if (marker < 253) return { size: marker, next: offset + 1 };
  if (marker === 253 && offset + 3 <= bytes.length) {
    const size = bytes.readUInt16LE(offset + 1);
    if (size >= 253 && size <= COINBASE_MAX_BYTES) return { size, next: offset + 3 };
  }
  throw new Error(`Invalid ${label} CompactSize`);
}

function coinbaseOutputLeaves(transaction, offset, count) {
  const leaves = [];
  for (let index = 0; index < count; index++) {
    // The local miner and its payees use one branch. The burn fallback has no path.
    const burn = transaction[offset] === 2;
    const output = transaction.subarray(offset, offset + (burn ? 43 : 45));
    if (output.length !== (burn ? 43 : 45) || output[0] !== (burn ? 2 : 0) ||
        output[9] !== 1 || output.subarray(10, 42).equals(Buffer.alloc(ID_BYTES)) ||
        output.subarray(42).toString('hex') !== (burn ? '00' : '010100')) {
      throw new Error('Unexpected block-one coinbase payout shape');
    }
    leaves.push(taggedBlake3('Lotus/output', Buffer.concat([Buffer.from([output.length]), output])));
    offset += output.length;
  }
  requireEqual(offset, transaction.length, 'Coinbase output bytes and frame length');
  return leaves;
}

function coinbaseOutputsRoot(leaves) {
  const zero = Buffer.alloc(ID_BYTES);
  let depth = 0;
  while (leaves.length > 1) {
    const prefix = Buffer.from([1, depth, 0]);
    const parents = [];
    for (let index = 0; index < leaves.length; index += 2) {
      parents.push(taggedBlake3('Lotus/merkleidx', Buffer.concat([
        prefix, leaves[index], leaves[index + 1] ?? zero,
      ])));
    }
    leaves = parents;
    depth += 1;
  }
  return leaves[0];
}

function verifyCoinbase(transaction, header, chainId) {
  if (transaction.length < 58 || transaction.readUInt32LE(0) !== 7 ||
      transaction.readBigUInt64LE(4) !== 0n || transaction.readUInt16LE(12) !== 1 ||
      transaction[56] !== 2 || transaction.readUInt32LE(52) !== 0xffffffff) {
    throw new Error('Block one must carry a version 7 coinbase');
  }
  requireEqual(transaction.subarray(16, 48).toString('hex'), header.raw_header_hex.slice(0, 64), 'Coinbase parent');
  requireEqual(transaction.readUInt32LE(48), header.height, 'Coinbase height');
  const outputCount = transaction.readUInt16LE(14);
  if (outputCount < 1 || outputCount > 256) throw new Error('Invalid coinbase output count');

  let outputsStart = 58;
  if (transaction[57] === 1) {
    const data = readCoinbaseLength(transaction, outputsStart, 'coinbase data');
    if (data.size < 1 || data.size > 8192) throw new Error('Invalid coinbase data length');
    outputsStart = data.next + data.size;
  } else {
    requireEqual(transaction[57], 0, 'Coinbase data count');
  }

  const outputsRoot = coinbaseOutputsRoot(coinbaseOutputLeaves(transaction, outputsStart, outputCount));
  const identityPrefix = Buffer.concat([chainId, transaction.subarray(0, 16)]);
  const input = transaction.subarray(16, outputsStart);
  const txid = taggedBlake3('Lotus/txid', Buffer.concat([
    identityPrefix, taggedBlake3('Lotus/inputcore', input), outputsRoot,
  ]));
  const txhash = taggedBlake3('Lotus/txhash', Buffer.concat([
    identityPrefix, taggedBlake3('Lotus/inputfull', input), outputsRoot,
  ]));
  const leaf = taggedBlake3('Lotus/txroot', Buffer.concat([Buffer.from([0]), txid, txhash]));
  const emptyRemainder = taggedBlake3('Lotus/txroot', Buffer.from([2]));
  const root = taggedBlake3('Lotus/txroot', Buffer.concat([Buffer.from([3]), leaf, emptyRemainder]));
  requireEqual(Buffer.from(root).toString('hex'), header.merkle_root_hex, 'Raw block-one body and header transaction commitment');
  return { txid: Buffer.from(txid).toString('hex'), txhash: Buffer.from(txhash).toString('hex') };
}

function coinbaseFrame(bytes) {
  if (bytes.length < HEADER_BYTES + 4) throw new Error('Missing raw block transaction count');
  requireEqual(bytes.readUInt32LE(HEADER_BYTES), 1, 'Raw block-one transaction count');
  const frame = readCoinbaseLength(bytes, HEADER_BYTES + 4, 'block transaction frame');
  requireEqual(frame.next + frame.size, bytes.length, 'Coinbase frame and raw block length');
  return bytes.subarray(frame.next);
}

async function captureBlockOne(rpc, header, order, chainId) {
  const [raw, verbose] = await Promise.all([
    rpc('getblock', [header.rpc_block_id_hex, 0]),
    rpc('getblock', [header.rpc_block_id_hex, 2]),
  ]);
  const bytes = Buffer.from(hex(raw, undefined, 'raw block one'), 'hex');
  requireEqual(bytes.subarray(0, HEADER_BYTES).toString('hex'), header.raw_header_hex, 'Raw block one and verified header');
  requireEqual(BigInt(bytes.length), bytes.readBigUInt64LE(54), 'Raw block length and header size');
  const transaction = coinbaseFrame(bytes);
  const { txid, txhash } = verifyCoinbase(transaction, header, chainId);

  requireEqual(verbose.hash, header.rpc_block_id_hex, 'Verbose block-one ID');
  requireEqual(verbose.tx?.length, 1, 'Verbose block-one transaction count');
  const coinbase = verbose.tx[0];
  requireEqual(coinbase.version, 7, 'Verbose block-one coinbase version');
  requireEqual(coinbase.hex, transaction.toString('hex'), 'Verbose coinbase and raw block bytes');
  requireEqual(coinbase.txid, projectDigest(txid, order), 'Verbose coinbase transaction ID');
  requireEqual(coinbase.hash, projectDigest(txhash, order), 'Verbose coinbase full transaction hash');
  return { raw_block_hex: raw, coinbase_txid_hex: txid, coinbase_txhash_hex: txhash };
}

function readUtxoRoot(state) {
  return hex(state.utxo_root, ID_BYTES, 'getblockmonetarystate.utxo_root (requires the coinbase pipeline)');
}

export function blockOneHistoryRoot(chainId, genesis) {
  const targetBytes = Buffer.from(compactTarget(Number.parseInt(genesis.bits_hex, 16)));
  const target = BigInt(`0x${targetBytes.reverse().toString('hex')}`);
  const work = (1n << 256n) / (target + 1n);
  const workBytes = Buffer.from(work.toString(16).padStart(64, '0'), 'hex').reverse();
  const genesisLeaf = taggedBlake3(HEADER_HISTORY_TAG, Buffer.concat([
    chainId, Buffer.alloc(9), Buffer.from(genesis.block_id_hex, 'hex'),
  ]));
  const count = Buffer.alloc(8);
  count.writeBigUInt64LE(1n);
  const mtp = Buffer.alloc(8);
  mtp.writeBigUInt64LE(BigInt(genesis.unix_time));
  return Buffer.from(taggedBlake3(HEADER_HISTORY_TAG, Buffer.concat([
    chainId, Buffer.from([2]), count, genesisLeaf, workBytes, mtp,
  ]))).toString('hex');
}

function verifyStateOpening(state, utxoRootRpc, chainId, header, expectedHistory, order) {
  requireEqual(state.height, header.height, 'Monetary state height');
  const historyRpc = hex(state.history_root, ID_BYTES, 'getblockmonetarystate.history_root');
  requireEqual(historyRpc, projectDigest(expectedHistory, order), 'Monetary state history root');
  const utxoRoot = projectDigest(utxoRootRpc, order);
  const record = hex(state.core, MONETARY_RECORD_BYTES, 'monetary state record');
  const committed = hex(state.committed, MONETARY_RECORD_BYTES + ID_BYTES, 'committed monetary state');
  requireEqual(committed, record + expectedHistory, 'Monetary state record and history opening');
  // The state commitment exposes the history root separately from the coin tree and monetary record.
  const stateCore = taggedBlake3('Lotus/state', Buffer.concat([
    Buffer.from([1]), Buffer.from(utxoRoot, 'hex'), Buffer.from([MONETARY_RECORD_BYTES]), Buffer.from(record, 'hex'),
  ]));
  const height = Buffer.alloc(8);
  height.writeBigUInt64LE(BigInt(header.height));
  const stateRoot = taggedBlake3('Lotus/state', Buffer.concat([
    Buffer.from([0]), chainId, height, stateCore, Buffer.from(expectedHistory, 'hex'),
  ]));
  requireEqual(Buffer.from(stateRoot).toString('hex'), header.state_root_hex, 'Monetary state opening and raw header');
  return { utxo_root_rpc_hex: utxoRootRpc, history_root_rpc_hex: historyRpc, committed_monetary_state_hex: committed };
}

async function captureHeader(rpc, rpcId, chainId, height) {
  const [encoded, verbose] = await Promise.all([
    rpc('getblockheader', [rpcId, false]),
    rpc('getblockheader', [rpcId, true]),
  ]);
  const raw = Buffer.from(hex(encoded, HEADER_BYTES, 'raw block header'), 'hex');
  const digest = Buffer.from(hashLotusHeader(raw, chainId, LOTUS_MINING_ALGORITHM)).toString('hex');
  const order = digest === rpcId ? 'native' : 'reverse-native';
  requireEqual(projectDigest(digest, order), rpcId, 'RPC block ID and raw header');
  requireEqual(verbose.hash, rpcId, 'Verbose block ID');
  requireEqual(verbose.height, height, 'Verbose block height');
  requireEqual(raw.readBigUInt64LE(62), BigInt(height), 'Raw block height');
  const time = raw.readUIntLE(36, 6);
  requireEqual(verbose.time, time, 'Block timestamp');
  const bits = raw.readUInt32LE(32).toString(16).padStart(8, '0');
  requireEqual(verbose.bits, bits, 'Block difficulty bits');
  const previous = raw.subarray(0, 32).toString('hex');
  if (height > 0) requireEqual(verbose.previousblockhash, projectDigest(previous, order), 'RPC parent ID');
  const merkle = raw.subarray(70, 102).toString('hex');
  const state = raw.subarray(102).toString('hex');
  requireEqual(verbose.merkleroot, projectDigest(merkle, order), 'RPC Merkle root');
  requireEqual(verbose.stateroot, projectDigest(state, order), 'RPC state root');
  return {
    order, previous,
    evidence: {
      height, raw_header_hex: encoded, block_id_hex: digest, rpc_block_id_hex: rpcId,
      bits_hex: bits, unix_time: time, nonce: raw.readBigUInt64LE(42).toString(),
      merkle_root_hex: merkle, merkle_root_rpc_hex: verbose.merkleroot,
      state_root_hex: state, state_root_rpc_hex: verbose.stateroot,
    },
  };
}

function validateHashOrder(order, label) {
  if (order !== 'native' && order !== 'reverse-native') {
    throw new Error(`Unsupported ${label}: ${order}`);
  }
  return order;
}

export async function captureRegtestCheckpoint(
  rpc,
  statusAtHeightOne,
  { requireDigestOrder = false, expectedOrder } = {},
) {
  if (requireDigestOrder && expectedOrder && expectedOrder !== 'native') {
    throw new Error('Cannot combine requireDigestOrder with a non-native expectedOrder');
  }
  const requiredOrder = expectedOrder !== undefined
    ? validateHashOrder(expectedOrder, 'expected RPC hash order')
    : (requireDigestOrder ? 'native' : undefined);
  requireEqual(await rpc('getblockcount'), 0, 'Initial regtest height');
  const config = await rpc('getchainconfig');
  requireEqual(config.version, 1, 'Chain configuration version');
  requireEqual(config.chain.family, 'bitcoin', 'Chain family');
  requireEqual(config.chain.kind, 'lotus', 'Chain kind');
  requireEqual(config.chain.network, 'regtest', 'Chain network');
  requireEqual(config.mining.pow.algorithm, LOTUS_MINING_ALGORITHM, 'Mining algorithm');
  requireEqual(config.mining.pow.headerbytes, HEADER_BYTES, 'Advertised header size');
  requireEqual(config.address.nativehrp, 'rxpi', 'Regtest address prefix');
  const signingId = hex(config.chain.chainid, ID_BYTES, 'signing chain ID');
  requireEqual(config.mining.pow.chainid, signingId, 'Signing and mining chain IDs');
  const chainId = Buffer.from(signingId, 'hex');

  const genesisId = hex(await rpc('getblockhash', [0]), ID_BYTES, 'RPC genesis ID');
  requireEqual(config.chain.genesis, genesisId, 'Configured genesis ID');
  requireEqual(config.chain.identifier, `${config.chain.kind}-${config.chain.network}:${genesisId}`, 'Chain identifier');
  const genesis = await captureHeader(rpc, genesisId, chainId, 0);
  if (requiredOrder !== undefined) requireEqual(genesis.order, requiredOrder, 'RPC block ID byte order');
  const genesisState = await rpc('getblockmonetarystate', [genesisId]);
  const genesisUtxoRpc = readUtxoRoot(genesisState);
  const emptyUtxo = Buffer.from(taggedBlake3('Lotus/utxo', Buffer.from([2]))).toString('hex');
  requireEqual(projectDigest(genesisUtxoRpc, genesis.order), emptyUtxo, 'Genesis UTXO root');
  const genesisOpening = verifyStateOpening(
    genesisState, genesisUtxoRpc, chainId, genesis.evidence, '00'.repeat(ID_BYTES), genesis.order,
  );
  const mockTime = genesis.evidence.unix_time + MOCK_TIME_OFFSET;
  const address = encode(config.address.nativehrp, new Uint8Array(ID_BYTES).fill(1));
  await rpc('setmocktime', [mockTime]);
  const generated = await rpc('generatetoaddress', [1, address]);
  requireEqual(generated?.length, 1, 'Generated block count');
  requireEqual(await rpc('getblockcount'), 1, 'Final regtest height');
  const blockId = hex(await rpc('getblockhash', [1]), ID_BYTES, 'RPC block-one ID');
  requireEqual(generated[0], blockId, 'Generated block ID');
  const blockOne = await captureHeader(rpc, blockId, chainId, 1);
  requireEqual(blockOne.order, genesis.order, 'RPC digest order across heights');
  requireEqual(blockOne.previous, genesis.evidence.block_id_hex, 'Block-one parent');
  requireEqual(blockOne.evidence.unix_time, mockTime, 'Mocked block-one timestamp');

  const state = await rpc('getblockmonetarystate', [blockId]);
  const utxoRootRpc = readUtxoRoot(state);
  requireEqual(utxoRootRpc, genesisUtxoRpc, 'Block-one and genesis UTXO roots');
  const history = blockOneHistoryRoot(chainId, genesis.evidence);
  const opening = verifyStateOpening(state, utxoRootRpc, chainId, blockOne.evidence, history, blockOne.order);
  const pivot = await captureBlockOne(rpc, blockOne.evidence, blockOne.order, chainId);

  const status = await statusAtHeightOne();
  requireEqual(status.ready, true, 'Chronik readiness');
  requireEqual(status.binding?.chain_id, signingId, 'Chronik signing chain ID');
  requireEqual(status.binding?.genesis, genesis.evidence.block_id_hex, 'Chronik genesis and raw header');
  for (const name of ['indexed_anchor', 'authoritative_anchor']) {
    requireEqual(status[name]?.height, '1', `Chronik ${name} height`);
    requireEqual(status[name]?.block_id, blockOne.evidence.block_id_hex, `Chronik ${name} and raw header`);
  }

  return {
    profile_pins: {
      rpc_chain_kind: config.chain.kind,
      rpc_network: config.chain.network,
      genesis_rpc_hex: genesisId,
      genesis_chronik_hex: genesis.evidence.block_id_hex,
      rpc_genesis_byte_order: genesis.order,
      caip2: `bip122:${genesisId.slice(0, 32)}`,
      signing_chain_id_hex: signingId,
      chronik_index_profile_id: hex(status.binding.profile_id, ID_BYTES, 'Chronik index profile ID'),
      native_address_hrp: config.address.nativehrp,
      native_transaction_version: 7,
    },
    genesis: { ...genesis.evidence, ...genesisOpening },
    block_one: { ...blockOne.evidence, ...opening, ...pivot },
    mining_inputs: { block_time: mockTime, native_address: address },
  };
}

export async function readChronikStatus(port) {
  const deadline = Date.now() + 30_000;
  const url = `http://127.0.0.1:${port}/status`;
  do {
    const response = await fetch(url, {
      headers: { Accept: 'application/x-protobuf' },
      signal: AbortSignal.timeout(5_000),
    });
    if (response.ok) {
      const status = decodeLotusStatusResponse(await response.arrayBuffer(), 'native');
      if (status.ready && status.indexed_anchor?.height === '1' && status.authoritative_anchor?.height === '1') return status;
    } else if (response.status !== 503) {
      throw new Error(`Chronik /status returned HTTP ${response.status}`);
    }
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error('Chronik did not index regtest block one');
}

export async function verifyChronikBlockSelector(port, block, order = 'reverse-native') {
  validateHashOrder(order, 'Chronik hash order');
  const digest = hex(block.block_id_hex, ID_BYTES, 'block digest');
  const selector = projectDigest(digest, order);
  const response = await fetch(`http://127.0.0.1:${port}/block/${selector}`, {
    headers: { Accept: 'application/x-protobuf' },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Chronik ${order}-order block lookup returned HTTP ${response.status}`);
  const { blockId, height } = decodeBlockTotals(await response.arrayBuffer(), 'native');
  requireEqual(blockId, digest, 'Chronik block selector and raw header');
  requireEqual(height, String(block.height), 'Chronik block selector height');
}

export function verifyChronikDigestSelector(port, block, order = 'native') {
  return verifyChronikBlockSelector(port, block, order);
}

export async function verifyChronikCoinbaseSelector(port, block, order = 'reverse-native') {
  validateHashOrder(order, 'Chronik hash order');
  const digest = hex(block.coinbase_txid_hex, ID_BYTES, 'coinbase digest');
  const selector = projectDigest(digest, order);
  const response = await fetch(`http://127.0.0.1:${port}/raw-tx/${selector}`, {
    headers: { Accept: 'application/x-protobuf' },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Chronik ${order}-order raw transaction lookup returned HTTP ${response.status}`);
  const transaction = decodeCoreRawTransaction(await response.arrayBuffer());
  const expected = coinbaseFrame(Buffer.from(block.raw_block_hex, 'hex'));
  if (!transaction || !expected.equals(transaction)) {
    throw new Error('Chronik coinbase selector did not return the captured coinbase bytes');
  }
}

export async function renderCandidateBindings(candidate) {
  await execFileAsync('python3', [profileRenderer, '--candidate', candidate, '--output', join(dirname(candidate), 'bindings')]);
}

async function main() {
  const { values } = parseArgs({ options: {
    node: { type: 'string' },
    'hash-order': { type: 'string' },
    'require-digest-order': { type: 'boolean' },
    help: { type: 'boolean' },
  } });
  const usage = 'Usage: node sdk/tools/capture_regtest_checkpoint.mjs --node /path/to/prebuilt/lotusd [--hash-order native|reverse-native] [--require-digest-order]';
  if (values.help) {
    console.log(`${usage}\nWrites a candidate checkpoint and SDK bindings under .scratch/ in this worktree. Requires Python 3 and a node with the coinbase pipeline.\nVerifies Chronik block and raw transaction lookups using the detected rpc_genesis_byte_order. Use --hash-order (or --require-digest-order for native) to require a specific RPC and Chronik text hash byte order.`);
    return;
  }
  if (!values.node) throw new Error(usage);
  const binary = await realpath(values.node);
  const scratchRoot = join(await realpath(ROOT), '.scratch');
  await mkdir(scratchRoot, { recursive: true });
  if (await realpath(scratchRoot) !== scratchRoot) throw new Error('.scratch must be local to this worktree');
  const output = await mkdtemp(join(scratchRoot, 'regtest-checkpoint-'));
  const daemon = join(output, 'lotusd');
  await copyFile(binary, daemon);
  await chmod(daemon, 0o700);
  const fingerprint = createHash('sha256');
  for await (const chunk of createReadStream(daemon)) fingerprint.update(chunk);
  const daemonHash = fingerprint.digest('hex');

  const chronikPort = await freePort();
  const node = await startNode(daemon, {
    datadirBase: output,
    launchRules: true,
    extraArgs: [
      '-networkactive=0', '-acceptnonstdtxn=0', '-gbtwithoutpeers=1',
      '-chronik=1', '-chronikpubliconrpcport=0', `-chronikbind=127.0.0.1:${chronikPort}`,
    ],
  });
  let checkpoint;
  try {
    checkpoint = await captureRegtestCheckpoint(node.rpc, () => readChronikStatus(chronikPort), {
      requireDigestOrder: values['require-digest-order'],
      expectedOrder: values['hash-order'],
    });
    const order = checkpoint.profile_pins.rpc_genesis_byte_order;
    await verifyChronikBlockSelector(chronikPort, checkpoint.block_one, order);
    await verifyChronikCoinbaseSelector(chronikPort, checkpoint.block_one, order);
  } finally {
    await node.stop();
  }
  const path = join(output, 'candidate.json');
  await writeFile(path, `${JSON.stringify({ daemon_sha256: daemonHash, ...checkpoint }, null, 2)}\n`, { flag: 'wx' });
  await renderCandidateBindings(path);
  console.log(path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
