import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { LOTUS_MINING_ALGORITHM, taggedBlake3, v2BlockHash as hashLotusHeader } from '../../wallets/node-pwa/src/lib/mining-hashes.js';
import {
  blockOneHistoryRoot, captureRegtestCheckpoint, readChronikStatus, renderCandidateBindings,
  verifyChronikBlockSelector, verifyChronikCoinbaseSelector, verifyChronikDigestSelector,
} from './capture_regtest_checkpoint.mjs';
import { encodeLotusStatusResponse } from '../../explorer/chronik-proto.mjs';

const CHAIN_ID = '35'.repeat(32);
const GENESIS_TIME = 1296688602;
const MOCK_TIME = GENESIS_TIME + 120;
const UTXO_ROOT = Buffer.from(taggedBlake3('Lotus/utxo', Buffer.from([2]))).toString('hex');
const INDEX_PROFILE = '13'.repeat(32);
const MONETARY_CORE = '15'.repeat(92);
const SCRATCH = fileURLToPath(new URL('../../.scratch/', import.meta.url));
const CAPTURE_COMMAND = fileURLToPath(new URL('capture_regtest_checkpoint.mjs', import.meta.url));
const PROFILE_RENDERER = fileURLToPath(new URL('generate_profile_bindings.py', import.meta.url));
const TESTNET_RENDERER = fileURLToPath(new URL('generate_testnet_bindings.py', import.meta.url));
const HEADER_HISTORY_VECTORS = new URL('../../tools/lotus-v2-reference/vectors/header_history_vectors.json', import.meta.url);
const execFileAsync = promisify(execFile);
const projectHash = (digest, order) => (order === 'native' ? digest : Buffer.from(digest, 'hex').reverse().toString('hex'));

// Derived with Nakamoto's native transaction codec and reset commitments.
const coinbaseDigests = {
  1: {
    txid: '0eb6b0f2e83efe988e4d24b86daadb78558db896bb211fda17f4ea59aaaa48bf',
    txhash: 'c85d042e0de3d14bdff4915a4129b50f98273fcacbcd818a457079e28208547f',
    root: 'fcb01fce00bc154409c2fdc3d57ddace02588230e812574f9db518f2683f7116',
  },
  5: {
    txid: '1a8e66721b330713930c6514d78da35eb2ced9e78e96cd0935004f20aba1c74d',
    txhash: '9ac89b43013458c71b2555574bc6e7f34dd71d391bf929750ef01bf731c721a2',
    root: 'bc4838364ad4e9ac18fae159ec48e634795944792bd9388cd90799c160b32f9c',
  },
};

function mockCoinbase(parentId, outputCount) {
  const prefix = Buffer.alloc(61);
  prefix.writeUInt32LE(7, 0);
  prefix.writeUInt16LE(1, 12);
  prefix.writeUInt16LE(outputCount, 14);
  prefix.write(parentId, 16, 'hex');
  prefix.writeUInt32LE(1, 48);
  prefix.writeUInt32LE(0xffffffff, 52);
  Buffer.from([2, 1, 2, 0x51, 0]).copy(prefix, 56);
  const outputs = [];
  for (let index = 1; index <= outputCount; index++) {
    const burn = outputCount > 1 && index === outputCount;
    const output = Buffer.alloc(burn ? 43 : 45);
    output[0] = burn ? 2 : 0;
    output.writeBigUInt64LE(burn ? 0n : BigInt(index) * 100_000n, 1);
    output[9] = 1;
    output.fill(index, 10, 42);
    if (!burn) Buffer.from([1, 1, 0]).copy(output, 42);
    outputs.push(output);
  }
  return Buffer.concat([prefix, ...outputs]);
}

function mockNode(order, options = {}) {
  const rpcDigest = (digest, height) => {
    const digestOrder = height === 1 ? options.blockOneOrder ?? order : order;
    return digestOrder === 'native' ? digest : Buffer.from(digest, 'hex').reverse().toString('hex');
  };
  const outputCount = options.multiplePayouts ? 5 : 1;
  const digests = coinbaseDigests[outputCount];
  const utxo = options.unrelatedGenesisUtxo ? '12'.repeat(32) : UTXO_ROOT;
  const core = options.wrongRecordSize ? MONETARY_CORE + '00' : MONETARY_CORE;
  const stateRoot = (height, history) => {
    const record = Buffer.from(height === 0 ? MONETARY_CORE : core, 'hex');
    const root = Buffer.from(height === 0 ? UTXO_ROOT : utxo, 'hex');
    const stateCore = taggedBlake3('Lotus/state', Buffer.concat([Buffer.from([1]), root, Buffer.from([record.length]), record]));
    const heightBytes = Buffer.alloc(8);
    heightBytes.writeBigUInt64LE(BigInt(height));
    const preimage = Buffer.concat([
      Buffer.from(`00${CHAIN_ID}`, 'hex'), heightBytes, stateCore, Buffer.from(history, 'hex'),
    ]);
    return Buffer.from(taggedBlake3('Lotus/state', preimage)).toString('hex');
  };
  const describe = (height, previous, history, blockSize = 0) => {
    const raw = Buffer.alloc(134);
    raw.write(previous, 0, 'hex');
    raw.writeUInt32LE(0x207fffff, 32);
    raw.writeUIntLE(height === 0 ? GENESIS_TIME : MOCK_TIME, 36, 6);
    raw.writeBigUInt64LE(1n, 42);
    raw.writeBigUInt64LE(BigInt(blockSize), 54);
    raw.writeBigUInt64LE(BigInt(height), 62);
    if (height === 0) {
      raw[70] = 1;
    } else {
      raw.write(digests.root, 70, 'hex');
    }
    raw.write(stateRoot(height, history), 102, 'hex');
    const id = Buffer.from(hashLotusHeader(raw, Buffer.from(CHAIN_ID, 'hex'), LOTUS_MINING_ALGORITHM)).toString('hex');
    return {
      id,
      raw: raw.toString('hex'),
      verbose: {
        hash: rpcDigest(id, height), height, time: raw.readUIntLE(36, 6), bits: '207fffff',
        previousblockhash: rpcDigest(previous, height), merkleroot: rpcDigest(raw.subarray(70, 102).toString('hex'), height),
        stateroot: rpcDigest(raw.subarray(102).toString('hex'), height),
      },
    };
  };
  const emptyHistory = '00'.repeat(32);
  const genesis = describe(0, emptyHistory, emptyHistory);
  const leaf = taggedBlake3('Lotus/header/history', Buffer.from(`${CHAIN_ID}00${'00'.repeat(8)}${genesis.id}`, 'hex'));
  const work = Buffer.alloc(32, 0);
  work[0] = 2;
  const medianTime = Buffer.alloc(8);
  medianTime.writeBigUInt64LE(BigInt(GENESIS_TIME));
  const rootPreimage = Buffer.concat([Buffer.from(`${CHAIN_ID}0201${'00'.repeat(7)}`, 'hex'), leaf, work, medianTime]);
  const history = options.unrelatedHistory ? '14'.repeat(32) : Buffer.from(taggedBlake3('Lotus/header/history', rootPreimage)).toString('hex');
  const coinbase = mockCoinbase(genesis.id, outputCount);
  const wideFrame = coinbase.length >= 253 || options.badFrame === 'non-minimal';
  const frame = wideFrame
    ? Buffer.from([253, coinbase.length & 0xff, coinbase.length >> 8])
    : Buffer.from([coinbase.length]);
  const count = Buffer.from([options.badFrame === 'count' ? 2 : 1, 0, 0, 0]);
  const trailing = options.badFrame === 'trailing' ? Buffer.from([0]) : Buffer.alloc(0);
  if (options.badCoinbase === 'version') coinbase[0] = 2;
  if (options.badCoinbase === 'commitment') coinbase[62] ^= 1;
  const body = Buffer.concat([count, frame, coinbase, trailing]);
  const blockOne = describe(1, genesis.id, history, 134 + body.length);
  const rawBlock = Buffer.concat([Buffer.from(blockOne.raw, 'hex'), body]);
  if (options.badRawHeader) rawBlock[0] ^= 1;
  const headers = new Map([[genesis.verbose.hash, genesis], [blockOne.verbose.hash, blockOne]]);
  let height = 0;
  let time;
  let miningAddress;

  async function rpc(method, [first, second] = []) {
    switch (method) {
      case 'getblockcount': return height;
      case 'getchainconfig':
        return {
          version: 1, chain: {
            family: options.chainFamily ?? 'bitcoin', kind: 'lotus', network: 'regtest',
            identifier: options.chainIdentifier ?? `lotus-regtest:${genesis.verbose.hash}`,
            chainid: CHAIN_ID, genesis: genesis.verbose.hash,
          },
          mining: { pow: { algorithm: LOTUS_MINING_ALGORITHM, chainid: CHAIN_ID, headerbytes: 134 } },
          address: { nativehrp: 'rxpi' },
        };
      case 'getblockhash': return height >= first && (first === 0 ? genesis.verbose.hash : blockOne.verbose.hash);
      case 'getblockheader': {
        const record = headers.get(first);
        assert.ok(record, 'RPC must use the correct block-ID byte order');
        if (!second) return record.raw;
        if (options.badStateRoot && first === blockOne.verbose.hash) {
          return { ...record.verbose, stateroot: rpcDigest('a1'.repeat(32), 1) };
        }
        return record.verbose;
      }
      case 'setmocktime':
        time = first;
        return null;
      case 'generatetoaddress':
        assert.equal(first, 1);
        assert.equal(time, MOCK_TIME);
        miningAddress = second;
        height = 1;
        return [blockOne.verbose.hash];
      case 'getblockmonetarystate': {
        assert.equal(first, height === 0 ? genesis.verbose.hash : blockOne.verbose.hash);
        const reportedHistory = height === 0 ? emptyHistory : history;
        const wrongCore = height === 0 ? options.badGenesisOpening : options.badOpening;
        const reportedCore = wrongCore ? '16'.repeat(92) : height === 0 ? MONETARY_CORE : core;
        return {
          height,
          utxo_root: options.omitUtxoRoot ? undefined : rpcDigest(utxo, height),
          history_root: rpcDigest(reportedHistory, height),
          core: reportedCore,
          committed: reportedCore + reportedHistory,
        };
      }
      case 'getblock':
        assert.equal(first, blockOne.verbose.hash);
        if (second === 0) return rawBlock.toString('hex');
        assert.equal(second, 2);
        return {
          hash: blockOne.verbose.hash,
          tx: [{
            version: 7, hex: options.badVerboseCoinbase ? '00' : coinbase.toString('hex'),
            txid: rpcDigest(digests.txid, 1), hash: rpcDigest(digests.txhash, 1),
          }],
        };
      default: assert.fail(`Unexpected test RPC ${method}`);
    }
  }

  function status() {
    assert.equal(height, 1);
    return {
      ready: true,
      binding: { chain_id: CHAIN_ID, genesis: genesis.id, profile_id: INDEX_PROFILE },
      indexed_anchor: { height: '1', block_id: options.badIndex ? genesis.id : blockOne.id },
      authoritative_anchor: { height: '1', block_id: blockOne.id },
    };
  }
  return { rpc, status, genesis, blockOne, rawBlock, get address() { return miningAddress; } };
}

test('checks the active SDK bindings against the profile registry', async () => {
  await execFileAsync('python3', [PROFILE_RENDERER, '--check']);
  await execFileAsync('python3', [TESTNET_RENDERER, '--check']);
});

for (const order of ['reverse-native', 'native']) {
  test(`captures the RPC ${order} order from the header and Chronik`, async () => {
    const mock = mockNode(order);
    const result = await captureRegtestCheckpoint(mock.rpc, mock.status);
    assert.equal(result.profile_pins.rpc_chain_kind, 'lotus');
    assert.equal(result.profile_pins.rpc_genesis_byte_order, order);
    assert.equal(result.profile_pins.genesis_rpc_hex, mock.genesis.verbose.hash);
    assert.equal(result.profile_pins.genesis_chronik_hex, mock.genesis.id);
    assert.equal(result.profile_pins.caip2, `bip122:${mock.genesis.verbose.hash.slice(0, 32)}`);
    assert.equal(result.profile_pins.chronik_index_profile_id, INDEX_PROFILE);
    assert.equal(result.genesis.utxo_root_rpc_hex, projectHash(UTXO_ROOT, order));
    assert.equal(result.genesis.history_root_rpc_hex, '00'.repeat(32));
    assert.equal(result.block_one.raw_header_hex, mock.blockOne.raw);
    assert.equal(result.block_one.block_id_hex, mock.blockOne.id);
    assert.equal(result.block_one.state_root_rpc_hex, mock.blockOne.verbose.stateroot);
    assert.equal(result.block_one.utxo_root_rpc_hex, projectHash(UTXO_ROOT, order));
    assert.equal(result.block_one.history_root_rpc_hex, projectHash(result.block_one.committed_monetary_state_hex.slice(-64), order));
    assert.equal(result.block_one.raw_block_hex, mock.rawBlock.toString('hex'));
    assert.equal(result.block_one.coinbase_txid_hex, coinbaseDigests[1].txid);
    assert.equal(result.block_one.coinbase_txhash_hex, coinbaseDigests[1].txhash);
    assert.equal(result.mining_inputs.block_time, MOCK_TIME);
    assert.equal(result.mining_inputs.native_address, mock.address);
    const replay = mockNode(order);
    assert.deepEqual(result, await captureRegtestCheckpoint(replay.rpc, replay.status));
  });
}

test('enforces an explicit RPC hash byte order when required', async () => {
  const reversed = mockNode('reverse-native');
  const reversedResult = await captureRegtestCheckpoint(reversed.rpc, reversed.status, {
    expectedOrder: 'reverse-native',
  });
  assert.equal(
    reversedResult.genesis.rpc_block_id_hex,
    projectHash(reversedResult.genesis.block_id_hex, 'reverse-native'),
  );
  assert.equal(
    reversedResult.block_one.rpc_block_id_hex,
    projectHash(reversedResult.block_one.block_id_hex, 'reverse-native'),
  );

  const nativeRejected = mockNode('native');
  await assert.rejects(
    captureRegtestCheckpoint(nativeRejected.rpc, nativeRejected.status, { expectedOrder: 'reverse-native' }),
    /RPC block ID byte order/,
  );
  assert.equal(await nativeRejected.rpc('getblockcount'), 0);

  const native = mockNode('native');
  const nativeOpts = { requireDigestOrder: true };
  const nativeResult = await captureRegtestCheckpoint(native.rpc, native.status, nativeOpts);
  assert.equal(nativeResult.genesis.rpc_block_id_hex, nativeResult.genesis.block_id_hex);
  assert.equal(nativeResult.block_one.rpc_block_id_hex, nativeResult.block_one.block_id_hex);

  const reversedRejected = mockNode('reverse-native');
  await assert.rejects(captureRegtestCheckpoint(reversedRejected.rpc, reversedRejected.status, nativeOpts), /RPC block ID byte order/);
  assert.equal(await reversedRejected.rpc('getblockcount'), 0);

  const mixed = mockNode('reverse-native', { blockOneOrder: 'native' });
  await assert.rejects(
    captureRegtestCheckpoint(mixed.rpc, mixed.status, { expectedOrder: 'reverse-native' }),
    /RPC digest order across heights/,
  );
});

test('accepts and documents the hash-order options in the capture command', async () => {
  const { stdout } = await execFileAsync(process.execPath, [CAPTURE_COMMAND, '--hash-order', 'reverse-native', '--help']);
  assert.match(stdout, /--hash-order/);
  assert.match(stdout, /--require-digest-order/);
});

test('readChronikStatus decodes binary protobuf status hashes in raw digest order', async t => {
  const genesisDigest = 'a5333ff94c5e5c1d82649917d3f6ed5def793feebd91a9afbf4ec7e349d5c440';
  const blockOneDigest = '9204aab075b5d6735a1fce9b54c229226fb91b2ea80eadbf5033d0dc8a00331c';
  const payload = encodeLotusStatusResponse({
    ready: true,
    reason: 'ready',
    binding: { chain_id: CHAIN_ID, genesis: genesisDigest, profile_id: INDEX_PROFILE },
    indexed_anchor: { height: '1', block_id: blockOneDigest },
    authoritative_anchor: { height: '1', block_id: blockOneDigest },
    coverage: { complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: '1' },
  }, 'native');
  const server = createServer((req, res) => {
    assert.equal(req.url, '/status');
    assert.equal(req.headers.accept, 'application/x-protobuf');
    res.writeHead(200, { 'Content-Type': 'application/x-protobuf' }).end(payload);
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const status = await readChronikStatus(server.address().port);
  assert.equal(status.binding.genesis, genesisDigest);
  assert.equal(status.indexed_anchor.block_id, blockOneDigest);
  assert.equal(status.authoritative_anchor.block_id, blockOneDigest);
});

for (const order of ['reverse-native', 'native']) {
  test(`qualifies a Chronik ${order} block selector only when it returns the captured block`, async t => {
    const mock = mockNode(order);
    const { block_one: checkpoint } = await captureRegtestCheckpoint(mock.rpc, mock.status);
    const digest = Buffer.from(checkpoint.block_id_hex, 'hex');
    const selector = projectHash(checkpoint.block_id_hex, order);
    // Block.block_info contains the raw hash in field 1 and the height in field 3.
    const reply = (hash, height) => Buffer.from([0x0a, 36, 0x0a, 32, ...hash, 0x18, height]);
    let response = reply(digest, checkpoint.height);
    let status = 200;
    const requests = [];
    const server = createServer((req, res) => {
      requests.push(req.url);
      res.writeHead(status, { 'Content-Type': 'application/x-protobuf' }).end(response);
    }).listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const { port } = server.address();
    const verify = order === 'native' ? verifyChronikDigestSelector : verifyChronikBlockSelector;
    await verify(port, checkpoint, order);

    status = 404;
    await assert.rejects(verify(port, checkpoint, order), new RegExp(`Chronik ${order}-order block lookup returned HTTP 404`));
    status = 200;
    response = reply(Buffer.from(digest).reverse(), checkpoint.height);
    await assert.rejects(verify(port, checkpoint, order), /Chronik block selector and raw header/);
    response = reply(digest, checkpoint.height + 1);
    await assert.rejects(verify(port, checkpoint, order), /Chronik block selector height/);
    assert.deepEqual(requests, Array(4).fill(`/block/${selector}`));
  });

  test(`qualifies the Chronik ${order} transaction selector against the exact mined coinbase`, async t => {
    const mock = mockNode(order, { multiplePayouts: true });
    const { block_one: checkpoint } = await captureRegtestCheckpoint(mock.rpc, mock.status);
    const coinbase = mockCoinbase(mock.genesis.id, 5);
    assert.ok(coinbase.length > 127 && coinbase.length < 16384);
    const rawPrefix = Buffer.from([0x0a, (coinbase.length & 0x7f) | 0x80, coinbase.length >> 7]);
    const rawTx = Buffer.concat([rawPrefix, coinbase]);
    let body = rawTx;
    let status = 200;
    const requests = [];
    const server = createServer((req, res) => {
      requests.push(req.url);
      res.writeHead(status, { 'Content-Type': 'application/x-protobuf' }).end(body);
    }).listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const { port } = server.address();
    await verifyChronikCoinbaseSelector(port, checkpoint, order);

    status = 404;
    await assert.rejects(
      verifyChronikCoinbaseSelector(port, checkpoint, order),
      new RegExp(`Chronik ${order}-order raw transaction lookup returned HTTP 404`),
    );
    status = 200;
    body = Buffer.from(rawTx);
    body[body.length - 1] ^= 1;
    await assert.rejects(verifyChronikCoinbaseSelector(port, checkpoint, order), /did not return the captured coinbase bytes/);
    body = rawTx.subarray(0, -1);
    await assert.rejects(verifyChronikCoinbaseSelector(port, checkpoint, order), /Truncated protobuf bytes/);
    assert.deepEqual(requests, Array(4).fill(`/raw-tx/${projectHash(coinbaseDigests[5].txid, order)}`));
  });
}

test('refuses a wrong RPC family or identifier before capturing block one', async () => {
  for (const [overrides, reason] of [
    [{ chainFamily: 'other' }, /Chain family/],
    [{ chainIdentifier: `lotus-regtest:${'ff'.repeat(32)}` }, /Chain identifier/],
  ]) {
    const mock = mockNode('reverse-native', overrides);
    await assert.rejects(captureRegtestCheckpoint(mock.rpc, mock.status), reason);
    assert.equal(await mock.rpc('getblockcount'), 0);
  }
});

test('derives the genesis-only history root from the shared vectors', async () => {
  const vectors = JSON.parse(await readFile(HEADER_HISTORY_VECTORS, 'utf8'));
  const genesis = vectors.leaves[0];
  const root = blockOneHistoryRoot(Buffer.from(vectors.chain_id, 'hex'), {
    block_id_hex: genesis.block_id,
    bits_hex: genesis.bits.toString(16),
    unix_time: genesis.mtp,
  });
  assert.equal(root, vectors.trees.find(tree => tree.count === 1).root);
});

test('captures a canonical wide transaction frame with multiple payouts and an empty burn', async () => {
  const mock = mockNode('reverse-native', { multiplePayouts: true });
  const result = await captureRegtestCheckpoint(mock.rpc, mock.status);
  assert.equal(mock.rawBlock[138], 253);
  assert.equal(result.block_one.raw_block_hex, mock.rawBlock.toString('hex'));
  assert.equal(result.block_one.coinbase_txid_hex, coinbaseDigests[5].txid);
  assert.equal(result.block_one.coinbase_txhash_hex, coinbaseDigests[5].txhash);
});

for (const [description, options, error] of [
  ['a substituted raw block header', { badRawHeader: true }, /Raw block one and verified header disagrees/],
  ['a non-minimal frame length', { badFrame: 'non-minimal' }, /Invalid block transaction frame CompactSize/],
  ['an extra transaction in the block count', { badFrame: 'count' }, /Raw block-one transaction count disagrees/],
  ['trailing bytes after the transaction frame', { badFrame: 'trailing' }, /Coinbase frame and raw block length disagrees/],
  ['a coinbase with the wrong version', { badCoinbase: 'version' }, /Block one must carry a version 7 coinbase/],
  ['a tampered body even when raw and verbose bytes agree', { badCoinbase: 'commitment' }, /Raw block-one body and header transaction commitment disagrees/],
  ['different raw and verbose coinbase bytes', { badVerboseCoinbase: true }, /Verbose coinbase and raw block bytes disagrees/],
]) {
  test(`rejects ${description}`, async () => {
    const mock = mockNode('reverse-native', options);
    await assert.rejects(captureRegtestCheckpoint(mock.rpc, mock.status), error);
  });
}

test('rejects node data without the post-coinbase-pipeline UTXO commitment', async () => {
  const mock = mockNode('reverse-native', { omitUtxoRoot: true });
  await assert.rejects(captureRegtestCheckpoint(mock.rpc, mock.status), /getblockmonetarystate\.utxo_root/);
});

test('rejects an RPC state root that disagrees with the raw header', async () => {
  const mock = mockNode('reverse-native', { badStateRoot: true });
  await assert.rejects(captureRegtestCheckpoint(mock.rpc, mock.status), /RPC state root disagrees/);
});

test('rejects monetary state bytes that do not open the raw header commitment', async () => {
  const mock = mockNode('reverse-native', { badOpening: true });
  await assert.rejects(captureRegtestCheckpoint(mock.rpc, mock.status), /Monetary state opening and raw header disagrees/);
});

for (const [description, options, error] of [
  ['a state opening that disagrees with the raw genesis header', { badGenesisOpening: true }, /Monetary state opening and raw header disagrees/],
  ['matching but nonempty coin trees at genesis and block one', { unrelatedGenesisUtxo: true }, /Genesis UTXO root disagrees/],
  ['a block-one header committing to unrelated history', { unrelatedHistory: true }, /Monetary state history root disagrees/],
  ['a self-consistent monetary record outside the launch size', { wrongRecordSize: true }, /Missing or invalid monetary state record/],
]) {
  test(`rejects ${description}`, async () => {
    const mock = mockNode('reverse-native', options);
    await assert.rejects(captureRegtestCheckpoint(mock.rpc, mock.status), error);
  });
}

test('rejects a different Chronik block-one anchor', async () => {
  const mock = mockNode('reverse-native', { badIndex: true });
  await assert.rejects(captureRegtestCheckpoint(mock.rpc, mock.status), /Chronik indexed_anchor and raw header disagrees/);
});

async function mockCandidate(t, order) {
  await mkdir(SCRATCH, { recursive: true });
  const dir = await mkdtemp(join(SCRATCH, 'regtest-bindings-test-'));
  t.after(() => rm(dir, { recursive: true }));
  const mock = mockNode(order);
  const checkpoint = await captureRegtestCheckpoint(mock.rpc, mock.status);
  const candidate = join(dir, 'candidate.json');
  await writeFile(candidate, JSON.stringify(checkpoint), { flag: 'wx' });
  return { dir, candidate, pins: checkpoint.profile_pins };
}

for (const order of ['reverse-native', 'native']) {
  test(`renders candidate Dart and TypeScript bindings from ${order} RPC data`, async t => {
    const { dir, candidate, pins } = await mockCandidate(t, order);
    await renderCandidateBindings(candidate);
    const output = join(dir, 'bindings');
    const dart = await readFile(join(output, 'sdk/dart/lib/src/v2/regtest.g.dart'), 'utf8');
    const nakamoto = await readFile(join(output, 'sdk/typescript/nakamoto/src/chain/lotus-regtest.generated.ts'), 'utf8');
    const browser = await readFile(join(output, 'sdk/typescript/browser-connect/src/lotus-regtest.generated.ts'), 'utf8');
    assert.ok(dart.includes(`'lotus-regtest-${pins.genesis_rpc_hex.slice(0, 8)}'`));
    assert.ok(dart.includes(`regtestGenesisRpc =\n    '${pins.genesis_rpc_hex}'`));
    assert.ok(dart.includes(`regtestGenesisChronik =\n    '${pins.genesis_chronik_hex}'`));
    assert.ok(dart.includes(`regtestRpcGenesisByteOrder = '${order}'`));
    assert.ok(dart.includes(`regtestRpcReversesHashes = ${order === 'reverse-native'}`));
    assert.ok(dart.includes(`regtestChronikIndexProfile =\n    '${pins.chronik_index_profile_id}'`));
    assert.ok(nakamoto.includes(`regtestGenesisHash =\n  '${pins.genesis_chronik_hex}'`));
    assert.ok(nakamoto.includes(`regtestRpcGenesisHash =\n  '${pins.genesis_rpc_hex}'`));
    assert.ok(nakamoto.includes(`regtestRpcGenesisByteOrder: 'native' | 'reverse-native' =\n  '${order}'`));
    assert.ok(nakamoto.includes(`regtestChainId =\n  '${pins.signing_chain_id_hex}'`));
    assert.ok(browser.includes(`LOTUS_REGTEST_CAIP2 = '${pins.caip2}'`));
    assert.ok(browser.includes(`LOTUS_REGTEST_RPC_GENESIS_BYTE_ORDER: 'native' | 'reverse-native' =\n  '${order}'`));
    await assert.rejects(renderCandidateBindings(candidate), /File exists/);
  });
}

test('requires explicit candidate input and restricts output to worktree scratch', async t => {
  const { dir, candidate } = await mockCandidate(t, 'reverse-native');
  await assert.rejects(execFileAsync('python3', [PROFILE_RENDERER]), /use --check or specify both --candidate and --output/);
  await assert.rejects(execFileAsync('python3', [PROFILE_RENDERER, '--candidate', candidate]), /specify both --candidate and --output/);
  const sourceDir = fileURLToPath(new URL('.', import.meta.url));
  await assert.rejects(execFileAsync('python3', [PROFILE_RENDERER, '--candidate', candidate, '--output', sourceDir]), /must be written below this worktree/);
  await assert.rejects(readFile(join(dir, 'bindings', 'sdk/dart/lib/src/v2/regtest.g.dart')), { code: 'ENOENT' });
});
