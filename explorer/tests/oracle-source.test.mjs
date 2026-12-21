import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createOracleSource} from '../oracle-source.mjs';
import {parseHashBytes} from '../node-hash.mjs';

const ZERO = '0'.repeat(64);
const nativeHash = label => createHash('sha256').update(label).digest('hex');
const BITS = 0x207fffffn;
const BASE_TIME = 1796100000;

function fixture(tipHeight = 5, hashOrder = 'reverse-native') {
  const binding = {chain_id: nativeHash('chain'), profile_id: nativeHash('index'), genesis: nativeHash('initial:0')};
  let generation = 1;
  let epoch = 'native-process-1';
  let blocks = [];
  const calls = [];
  const overrides = new Map();
  let mutate;
  let pause;

  function append(height, label) {
    const prevId = height ? blocks[height - 1].id : ZERO;
    const id = nativeHash(label + ':' + height);
    const txid = nativeHash('txid:' + id);
    const txhash = nativeHash('txhash:' + id);
    const txRoot = nativeHash('tx-root:' + id);
    const stateRoot = nativeHash('state-root:' + id);
    const time = BASE_TIME + height * 120;
    const size = 230 + height;
    const count = height % 3 + 1;
    const wire = Buffer.alloc(134);
    parseHashBytes(prevId, hashOrder).copy(wire, 0);
    wire.writeUInt32LE(Number(BITS), 32);
    wire.writeUIntLE(time, 36, 6);
    wire.writeBigUInt64LE(0n, 42);
    wire.writeUInt32LE(2, 50);
    wire.writeBigUInt64LE(BigInt(size), 54);
    wire.writeBigUInt64LE(BigInt(height), 62);
    parseHashBytes(txRoot, hashOrder).copy(wire, 70);
    parseHashBytes(stateRoot, hashOrder).copy(wire, 102);
    blocks.push({height, id, prevId, txid, txhash, txRoot, stateRoot, wire: wire.toString('hex'), time, size, count});
  }

  for (let height = 0; height <= tipHeight; height++) append(height, 'initial');
  function reorg(fromHeight, newTipHeight, label) {
    blocks = blocks.slice(0, fromHeight);
    for (let height = fromHeight; height <= newTipHeight; height++) append(height, label);
    generation++;
  }

  const snapshot = () => ({
    ...binding, tip: blocks.at(-1).id, height: String(blocks.at(-1).height), generation: String(generation),
    service_epoch: epoch,
  });
  const token = () => 'pinned/' + generation + '/' + epoch;
  const coverage = () => ({
    complete: true, scope: 'canonical_confirmed', from_height: '0', through_height: snapshot().height,
  });
  const envelope = data => ({
    api_version: '1', snapshot: snapshot(), snapshot_token: token(), coverage: coverage(), data,
  });
  const summary = b => ({
    block_id: b.id, prev_id: b.prevId, height: String(b.height), time: String(b.time), size: String(b.size),
    tx_count: String(b.count), status: 'confirmed', confirmations: String(blocks.at(-1).height - b.height + 1),
  });
  const detail = b => ({
    ...summary(b), body_availability: 'complete', header_wire: b.wire,
    header: {prev_id: b.prevId, time: String(b.time), height: String(b.height), size: String(b.size),
      bits: BITS.toString(), nonce: '0', version: '2', tx_root: b.txRoot, state_root: b.stateRoot},
  });
  const page = (items, exhausted) => ({items, exhausted, next_cursor: exhausted ? null : 'next page'});
  const txSummary = b => ({
    txid: b.txid, txhash: b.txhash, status: 'confirmed', confirmations: summary(b).confirmations,
    location: {height: String(b.height), block_id: b.id, tx_index: '0'},
    input_count: '1', output_count: String(overrides.get(b.height)?.count ?? 1), wire_size: '112',
  });
  const input = b => ({
    input_index: '0', kind: 'coinbase', flags: '2', prev_txid: b.prevId, prev_index: String(b.height),
    sequence: '4294967295', path_index: null, witness_count: '0', resolved_coin: {availability: 'not_applicable'},
  });
  const payout = (b, index) => ({
    txid: b.txid, out_idx: String(index), value: String(5_000_000_000n + BigInt(b.height)),
    creation: {txid: b.txid, txhash: b.txhash, tx_index: '0', height: String(b.height), block_id: b.id},
    flags: '0', has_token: false, has_state: false, is_burn: false, token_id: ZERO, state_root: ZERO,
    branches: [nativeHash('branch:' + b.id)], paths: [['0']], spend: null,
    ...overrides.get(b.height)?.output,
    ...overrides.get(b.height)?.outputs?.[index],
  });

  async function read(route, signal) {
    signal.throwIfAborted();
    calls.push(route);
    const url = new URL(route, 'http://native-regtest.invalid');
    const path = url.pathname;
    const parts = path.split('/').slice(1);
    const byHeight = parts[0] === 'blocks' && parts[1] === 'by-height';
    const pinned = url.searchParams.get('snapshot_token');
    if (path !== '/status' && !(byHeight && ['0', '1'].includes(parts[2]) && pinned === null)) assert.equal(pinned, token());
    let result;
    if (path === '/status') {
      const current = snapshot();
      result = {api_version: '1', ready: true, reason: 'ready', binding, service_epoch: epoch,
        generation: current.generation, coverage: coverage(), capabilities: {blocks: true, transactions: true, outputs: true},
        indexed_anchor: {block_id: current.tip, height: current.height},
        authoritative_anchor: {block_id: current.tip, height: current.height}};
    } else if (path === '/blocks') {
      const before = Number(url.searchParams.get('before_height'));
      const count = Number(url.searchParams.get('page_size'));
      const from = before - count;
      assert.ok(count >= 1 && count <= 100 && from >= 0);
      result = envelope(page(blocks.slice(from, before).reverse().map(summary), from === 0));
    } else if (byHeight) {
      result = envelope(detail(blocks[Number(parts[2])]));
    } else if (parts[0] === 'blocks') {
      const b = blocks.find(block => block.id === parts[1]);
      assert.ok(b);
      if (parts.length === 2) result = envelope(detail(b));
      else {
        assert.equal(parts[2], 'transactions');
        assert.equal(url.searchParams.get('page_size'), '1');
        result = envelope(page([txSummary(b)], b.count === 1));
      }
    } else {
      assert.deepEqual(parts.slice(0, 2), ['transactions', 'by-id']);
      const b = blocks.find(block => block.txid === parts[2]);
      assert.ok(b);
      if (parts[3] === 'inputs') {
        assert.equal(url.searchParams.get('page_size'), '1');
        result = envelope(page([input(b)], true));
      } else {
        assert.equal(parts[3], 'outputs');
        const count = Number(overrides.get(b.height)?.count ?? 1);
        const size = Number(url.searchParams.get('page_size'));
        assert.ok(size >= 1 && size <= 32);
        const cursor = url.searchParams.get('cursor');
        const start = cursor === null ? 0 : Number(cursor.slice('coinbase-output:'.length));
        const end = Math.min(start + size, count);
        const exhausted = end === count;
        result = envelope({
          items: Array.from({length: end - start}, (_, i) => payout(b, start + i)),
          exhausted, next_cursor: exhausted ? null : 'coinbase-output:' + end,
        });
      }
    }
    await pause?.(path, signal);
    signal.throwIfAborted();
    result = structuredClone(result);
    mutate?.(path, result);
    return result;
  }

  const source = options => createOracleSource({
    read, binding, blockOne: blocks[1]?.id, hashOrder, ...options,
  });
  return {
    read, source, calls, binding, overrides, reorg,
    block: height => blocks[height], snapshot,
    mutate: fn => { mutate = fn; }, pause: fn => {pause = fn;},
    restart: () => { epoch = 'native-process-restarted'; },
  };
}

function detailCalls(f, id) {
  return f.calls.filter(route => new URL(route, 'http://native-regtest.invalid').pathname === '/blocks/' + id).length;
}

test('qualifies ascending exact payout and work inputs at a pinned canonical tip', async () => {
  const f = fixture();
  const result = await f.source().collect({windowBlocks: 4});
  assert.equal(result.snapshot.tip, f.block(5).id);
  assert.equal(result.snapshot.height, '5');
  assert.equal(result.coverage.complete, true);
  assert.deepEqual(result.blocksAsc.map(block => block.height), [2n, 3n, 4n, 5n]);
  for (const value of result.blocksAsc) {
    const block = f.block(Number(value.height));
    assert.deepEqual(value, {
      blockId: block.id, prevId: block.prevId, height: BigInt(block.height), bits: BITS, time: block.time,
      nonCoinbaseTxCount: block.count - 1, coinbasePayoutAtoms: 5_000_000_000n + BigInt(block.height),
      singleNativeCoinbasePayout: true, grossNativeCoinbasePayoutAtoms: 5_000_000_000n + BigInt(block.height),
    });
    assert.ok(Object.isFrozen(value));
  }
  assert.ok(Object.isFrozen(result.blocksAsc) && Object.isFrozen(result.snapshot));
});

test('a mainnet source is pinned to its genesis: it reads before block 1 exists and through its replacement', async () => {
  const f = fixture(0);
  const source = f.source({blockOne: f.binding.genesis});
  const first = await source.collect({windowBlocks: 4});
  assert.deepEqual(first.blocksAsc.map(block => block.height), [0n]);
  assert.equal(first.snapshot.tip, f.binding.genesis);
  assert.ok(f.calls.includes('/blocks/by-height/0') && !f.calls.includes('/blocks/by-height/1'));
  f.reorg(1, 2, 'first-block-one');
  assert.equal((await source.collect({windowBlocks: 4})).blocksAsc[1].blockId, f.block(1).id);
  f.reorg(1, 2, 'replaced-block-one');
  const replaced = await source.collect({windowBlocks: 4});
  assert.deepEqual(replaced.blocksAsc.map(block => block.blockId), [0, 1, 2].map(height => f.block(height).id));
  // A block-1 source still refuses that replacement.
  const testnet = fixture(2);
  const pinned = testnet.source();
  await pinned.collect({windowBlocks: 2});
  testnet.reorg(1, 2, 'replaced-block-one');
  await assert.rejects(pinned.collect({windowBlocks: 2}), /Native checkpoint mismatch/);
});

test('bounds pages to 100 records and returns genesis when the requested window reaches it', async () => {
  const f = fixture(104);
  const result = await f.source().collect({windowBlocks: 720});
  assert.equal(result.blocksAsc.length, 105);
  assert.equal(result.blocksAsc[0].blockId, f.binding.genesis);
  const pages = f.calls.filter(route => route.startsWith('/blocks?'));
  assert.equal(pages.length, 2);
  assert.deepEqual(pages.map(route => new URL(route, 'http://native-regtest.invalid').searchParams.get('page_size')), ['100', '5']);
});

test('multi-output coinbase, burn, token and state outputs never qualify as single native payout', async () => {
  const f = fixture(5);
  f.overrides.set(5, {count: 2});
  f.overrides.set(4, {output: {flags: '2', is_burn: true, paths: []}});
  f.overrides.set(3, {output: {flags: '1', has_token: true, token_id: nativeHash('foreign-token')}});
  f.overrides.set(2, {output: {flags: '4', has_state: true, state_root: nativeHash('foreign-state')}});
  const result = await f.source().collect({windowBlocks: 4});
  assert.ok(result.blocksAsc.every(block => block.coinbasePayoutAtoms === null && !block.singleNativeCoinbasePayout));
  assert.equal(result.blocksAsc.at(-1).grossNativeCoinbasePayoutAtoms, 10_000_000_010n);
  assert.ok(result.blocksAsc.slice(0, -1).every(block => block.grossNativeCoinbasePayoutAtoms === null));
  assert.equal(f.calls.filter(route => route.includes(f.block(5).txid + '/outputs?')).length, 1);
});

test('rejects malformed or contradictory native evidence and never substitutes a payout', async t => {
  const cases = [
    ['wrong status binding', '/status', value => value.binding.profile_id = nativeHash('other-index')],
    ['unready status', '/status', value => value.ready = false],
    ['missing output capability', '/status', value => value.capabilities.outputs = false],
    ['different authoritative tip', '/status', value => value.authoritative_anchor.block_id = nativeHash('other-tip')],
    ['incomplete status coverage', '/status', value => value.coverage.complete = false],
    ['wrong checkpoint', '/blocks/by-height/1', value => value.data.block_id = nativeHash('other-block-one')],
    ['wrong checkpoint parent', '/blocks/by-height/1', value => value.data.prev_id = nativeHash('other-genesis')],
    ['wrong list parent', '/blocks', value => value.data.items[0].prev_id = nativeHash('wrong-parent')],
    ['wrong list height', '/blocks', value => value.data.items[1].height = '0'],
    ['noncanonical list count', '/blocks', value => value.data.items[0].tx_count = '01'],
    ['zero transaction count', '/blocks', value => value.data.items[0].tx_count = '0'],
    ['wrong page length', '/blocks', value => value.data.items.pop()],
    ['invalid page exhaustion', '/blocks', value => value.data.exhausted = true],
    ['mixed list generation', '/blocks', value => value.snapshot.generation = '9'],
    ['different network in detail', '/blocks/BLOCK', value => value.snapshot.chain_id = nativeHash('other-chain')],
    ['mixed detail epoch', '/blocks/BLOCK', value => value.snapshot.service_epoch = 'restarted'],
    ['wire bits disagree', '/blocks/BLOCK', value => value.data.header.bits = '486604799'],
    ['wire and detail agree on noncanonical bits', '/blocks/BLOCK', value => {
      const bits = 0x03000001;
      const wire = Buffer.from(value.data.header_wire, 'hex');
      wire.writeUInt32LE(bits, 32);
      value.data.header_wire = wire.toString('hex');
      value.data.header.bits = String(bits);
    }],
    ['detail incomplete', '/blocks/BLOCK', value => value.data.body_availability = 'unknown'],
    ['wire missing', '/blocks/BLOCK', value => delete value.data.header_wire],
    ['wrong transaction location', '/blocks/BLOCK/transactions', value => value.data.items[0].location.tx_index = '1'],
    ['wrong transaction confirmation', '/blocks/BLOCK/transactions', value => value.data.items[0].confirmations = '4'],
    ['input is a spend', '/transactions/by-id/TX/inputs', value => value.data.items[0].kind = 'spend'],
    ['normalized sentinel coinbase rejected', '/transactions/by-id/TX/inputs', value => { value.data.items[0].prev_txid = ZERO; value.data.items[0].prev_index = '4294967295'; }],
    ['wrong coinbase parent selector', '/transactions/by-id/TX/inputs', value => value.data.items[0].prev_txid = nativeHash('wrong-parent')],
    ['wrong coinbase height selector', '/transactions/by-id/TX/inputs', value => value.data.items[0].prev_index = '99'],
    ['no exact coinbase input', '/transactions/by-id/TX/inputs', value => value.data.exhausted = false],
    ['wrong output token', '/transactions/by-id/TX/outputs', value => value.snapshot_token = 'different token'],
    ['wrong output creation', '/transactions/by-id/TX/outputs', value => value.data.items[0].creation.block_id = nativeHash('wrong-creation')],
    ['invalid output index', '/transactions/by-id/TX/outputs', value => value.data.items[0].out_idx = '1'],
    ['nonterminal single output', '/transactions/by-id/TX/outputs', value => value.data.exhausted = false],
    ['invalid native amount', '/transactions/by-id/TX/outputs', value => value.data.items[0].value = '4611686018427387905'],
    ['negative output amount', '/transactions/by-id/TX/outputs', value => value.data.items[0].value = '-1'],
    ['wrong output flags', '/transactions/by-id/TX/outputs', value => value.data.items[0].has_token = true],
    ['incomplete output coverage', '/transactions/by-id/TX/outputs', value => value.coverage.through_height = '0'],
    ['impossible branch path', '/transactions/by-id/TX/outputs', value => value.data.items[0].paths = [['1']]],
  ];
  for (const [name, route, corrupt] of cases) await t.test(name, async () => {
    const f = fixture(3);
    const pinnedRoute = route.replace('BLOCK', f.block(3).id).replace('TX', f.block(3).txid);
    f.mutate((path, value) => { if (path === pinnedRoute) corrupt(value); });
    await assert.rejects(f.source().collect({windowBlocks: 2}));
  });
});

test('requires a fresh canonical observation after all reads, including a fully cached window', async () => {
  const f = fixture(3);
  const source = f.source();
  await source.collect({windowBlocks: 2});
  const details = detailCalls(f, f.block(3).id);
  let calls = 0;
  f.mutate((path, value) => {
    if (path === '/status' && ++calls === 2) value.generation = '100';
  });
  await assert.rejects(source.collect({windowBlocks: 2}), /changed before publication/);
  assert.equal(detailCalls(f, f.block(3).id), details);
  f.mutate(undefined);
  f.restart();
  const latest = await source.collect({windowBlocks: 2});
  assert.equal(latest.snapshot.service_epoch, 'native-process-restarted');
  assert.equal(detailCalls(f, f.block(3).id), details);
});

test('reconciles fresh fork ancestry and reuses only block hashes still canonical', async () => {
  const f = fixture(5);
  const source = f.source();
  const first = await source.collect({windowBlocks: 5});
  const originalHash = f.block(5).id;
  const commonHash = f.block(2).id;
  f.reorg(3, 6, 'replacement');
  const second = await source.collect({windowBlocks: 6});
  assert.notEqual(first.snapshot.tip, second.snapshot.tip);
  assert.equal(second.blocksAsc.some(block => block.blockId === originalHash), false);
  assert.equal(second.blocksAsc.some(block => block.blockId === commonHash), true);
  assert.equal(detailCalls(f, commonHash), 1);
  assert.equal(detailCalls(f, f.block(6).id), 1);
});

test('a reused hash must retain the same immutable summary, otherwise reject', async () => {
  const f = fixture(4);
  const source = f.source();
  await source.collect({windowBlocks: 2});
  f.mutate((path, value) => { if (path === '/blocks') value.data.items[0].tx_count = '9'; });
  await assert.rejects(source.collect({windowBlocks: 2}), /facts disagree/);
});

test('a failed window never serves partial metrics but warms fully qualified immutable blocks', async () => {
  const f = fixture(4);
  const source = f.source();
  const older = '/transactions/by-id/' + f.block(3).txid + '/outputs';
  let fail = true;
  f.mutate(path => {
    if (path === older && fail) throw new Error('synthetic native index unavailable');
  });
  await assert.rejects(source.collect({windowBlocks: 2}), /index unavailable/);
  assert.equal(detailCalls(f, f.block(4).id), 1);
  fail = false;
  const result = await source.collect({windowBlocks: 2});
  assert.equal(result.blocksAsc.length, 2);
  assert.equal(detailCalls(f, f.block(4).id), 1);
  assert.equal(detailCalls(f, f.block(3).id), 2);
});

test('deduplicates matching requests without cancelling remaining subscribers', async () => {
  const f = fixture(3);
  const source = f.source();
  let opened;
  const waiting = new Promise(resolve => {opened = resolve;});
  let resume;
  const barrier = new Promise(resolve => {resume = resolve;});
  f.pause(async path => {
    if (path === '/blocks/' + f.block(3).id) {
      opened();
      await barrier;
    }
  });
  const controller = new AbortController();
  const first = source.collect({windowBlocks: 2, signal: controller.signal});
  const second = source.collect({windowBlocks: 2});
  await waiting;
  controller.abort();
  const rejected = assert.rejects(first, error => error.name === 'AbortError');
  resume();
  await rejected;
  const result = await second;
  assert.equal(result.blocksAsc.length, 2);
  assert.equal(detailCalls(f, f.block(3).id), 1);
  assert.equal(detailCalls(f, f.block(2).id), 1);
});

test('bounds the immutable cache and retains the newest verified block when full', async () => {
  const f = fixture(4);
  const source = f.source({maxCacheEntries: 1});
  await source.collect({windowBlocks: 2});
  await source.collect({windowBlocks: 1});
  assert.equal(detailCalls(f, f.block(4).id), 1);
  await source.collect({windowBlocks: 2});
  assert.equal(detailCalls(f, f.block(3).id), 2);
});

test('invalid windows and cancelled requests fail before any native read', async () => {
  const f = fixture();
  const source = f.source();
  for (const windowBlocks of [0, -1, 721, NaN, 1.5, '4']) await assert.rejects(source.collect({windowBlocks}));
  await assert.rejects(source.collect({windowBlocks: 1, signal: AbortSignal.abort()}));
  assert.deepEqual(f.calls, []);
});

test('checks ancestry across successive native block pages', async () => {
  const f = fixture(104);
  let pages = 0;
  f.mutate((path, value) => {
    if (path === '/blocks' && ++pages === 2) value.data.items[0].block_id = nativeHash('unrelated preceding page');
  });
  await assert.rejects(f.source().collect({windowBlocks: 105}), /ancestry breaks/);
  assert.equal(pages, 2);
});

test('serializes native requests across distinct simultaneous windows by default', async () => {
  const f = fixture(4);
  let active = 0;
  let maximum = 0;
  f.pause(async () => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  });
  const source = f.source();
  const [first, second] = await Promise.all([
    source.collect({windowBlocks: 2}), source.collect({windowBlocks: 3}),
  ]);
  assert.equal(first.blocksAsc.length, 2);
  assert.equal(second.blocksAsc.length, 3);
  assert.equal(maximum, 1);
});

test('preserves exact gross native payout for three distinct ordinary outputs without assigning roles', async () => {
  const f = fixture(3);
  f.overrides.set(3, {count: 3, outputs: [
    {value: '1000000000'}, {value: '2000000000'}, {value: '2000000000'},
  ]});
  const {blocksAsc: [block]} = await f.source().collect({windowBlocks: 1});
  assert.equal(block.grossNativeCoinbasePayoutAtoms, 5_000_000_000n);
  assert.equal(block.coinbasePayoutAtoms, null);
  assert.equal(block.singleNativeCoinbasePayout, false);
});

test('qualifies complete native outputs across bounded pages including a short terminal page', async () => {
  const f = fixture(3);
  f.overrides.set(3, {count: 35, outputs: Array.from({length: 35}, (_, i) => ({value: String(i + 1)}))});
  const result = await f.source().collect({windowBlocks: 1});
  assert.equal(result.blocksAsc[0].grossNativeCoinbasePayoutAtoms, 630n);
  const calls = f.calls.filter(route => route.includes(f.block(3).txid + '/outputs?'));
  assert.equal(calls.length, 2);
  const requests = calls.map(route => new URL(route, 'http://native-regtest.invalid').searchParams);
  assert.deepEqual(requests.map(query => query.get('page_size')), ['32', '32']);
  assert.deepEqual(requests.map(query => query.get('cursor')), [null, 'coinbase-output:32']);
});

test('one unqualified output makes the whole gross payout unknown, even on the last page', async () => {
  const f = fixture(3);
  const outputs = Array.from({length: 35}, (_, i) => ({value: String(i + 1)}));
  outputs[34] = {value: '35', flags: '2', is_burn: true, paths: []};
  f.overrides.set(3, {count: 35, outputs});
  const {blocksAsc: [block]} = await f.source().collect({windowBlocks: 1});
  assert.equal(block.grossNativeCoinbasePayoutAtoms, null);
  assert.equal(block.coinbasePayoutAtoms, null);
  assert.equal(block.singleNativeCoinbasePayout, false);
  assert.equal(f.calls.filter(route => route.includes(f.block(3).txid + '/outputs?')).length, 2);
});

test('does not fetch or mislabel a coinbase output count beyond the supported cap', async () => {
  const f = fixture(3);
  f.overrides.set(3, {count: 257});
  const {blocksAsc: [block]} = await f.source().collect({windowBlocks: 1});
  assert.equal(block.grossNativeCoinbasePayoutAtoms, null);
  assert.equal(block.singleNativeCoinbasePayout, false);
  assert.equal(f.calls.filter(route => route.includes(f.block(3).txid + '/outputs?')).length, 0);
});

test('rejects inconsistent output pages instead of using a partial gross payout', async t => {
  const cases = [
    ['repeated cursor', 65, value => value.data.next_cursor = 'coinbase-output:32'],
    ['duplicate output index', 35, value => value.data.items[0].out_idx = '31'],
    ['incomplete terminal page', 35, value => value.data.items.pop()],
    ['wrong terminal page exhaustion', 35, value => value.data.exhausted = false],
    ['mixed snapshot token', 35, value => value.snapshot_token = 'another-pin'],
    ['mixed snapshot generation', 35, value => value.snapshot.generation = '2'],
    ['wrong creation transaction', 35, value => value.data.items[0].creation.txid = nativeHash('wrong-txid')],
  ];
  for (const [name, count, mutation] of cases) await t.test(name, async () => {
    const f = fixture(3);
    f.overrides.set(3, {count});
    let pageReads = 0;
    f.mutate((path, value) => {
      if (path === '/transactions/by-id/' + f.block(3).txid + '/outputs' && ++pageReads === 2) mutation(value);
    });
    await assert.rejects(f.source().collect({windowBlocks: 1}));
    assert.equal(pageReads, 2);
  });
});

test('preserves the exact native coinbase payout limit', async () => {
  const f = fixture(3);
  f.overrides.set(3, {count: 2, outputs: [
    {value: '4611686018427377904'}, {value: '10000'},
  ]});
  const {blocksAsc: [block]} = await f.source().collect({windowBlocks: 1});
  assert.equal(block.grossNativeCoinbasePayoutAtoms, 4611686018427387904n);
  assert.equal(block.singleNativeCoinbasePayout, false);
});

test('rejects a gross coinbase sum above the native payout limit', async () => {
  for (const outputs of [
    [{value: '4611686018427377905'}, {value: '10000'}],
    [{value: '4611686018427387904'}, {value: '4611686018427387904'}],
  ]) {
    const f = fixture(3);
    f.overrides.set(3, {count: outputs.length, outputs});
    await assert.rejects(f.source().collect({windowBlocks: 1}), /sum exceeds/);
  }
});

test('qualifies block headers against raw header_wire in both reverse-native and native orders and rejects mismatched order', async () => {
  for (const order of ['reverse-native', 'native']) {
    const f = fixture(3, order);
    const result = await f.source().collect({windowBlocks: 2});
    assert.equal(result.blocksAsc.length, 2);
    assert.equal(result.snapshot.tip, f.block(3).id);
    const opposite = order === 'reverse-native' ? 'native' : 'reverse-native';
    await assert.rejects(f.source({hashOrder: opposite}).collect({windowBlocks: 2}), /disagree with wire bytes/);
  }
});
