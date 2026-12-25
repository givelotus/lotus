import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { encodeTyped } from '../../wallets/node-pwa/src/lib/xpiaddr.js';
import { nativeAddress, rootAddress } from '../dist/address-codec.js';
import { AddressWatches, addressWatchPanel, observeAddress } from '../dist/address-watches.js';

const keyhash = Uint8Array.from({ length: 32 }, (_, i) => i);
const address = encodeTyped('txpi', keyhash, 1);
const snapshot = { chain_id: '01'.repeat(32), genesis: '02'.repeat(32), profile_id: '03'.repeat(32), height: '11' };
const scope = [snapshot.chain_id, snapshot.genesis, snapshot.profile_id].join(':');
const filter = nativeAddress(address, 'txpi').root;
const txid = 'a1'.repeat(32);
const spentId = 'a2'.repeat(32);

function envelope(items, cursor = null, overrides = {}) {
  return { snapshot, snapshot_token: 'snapshot', coverage: { complete: true, through_height: '11' },
    data: { items: items.map(record => ({ record })), exhausted: cursor === null, next_cursor: cursor }, ...overrides };
}

function output(overrides = {}) {
  return { flags: '0', has_token: false, is_burn: false, branches: [filter], paths: [['0']], out_idx: '0',
    creation: { txid, height: '4', tx_index: '2' },
    spend: { transaction: { txid: spentId, height: '9', tx_index: '0' }, input_index: '0' }, ...overrides };
}

test('address lookup derives the node-verified branch for each shared key-hash address', () => {
  const path = new URL('../../wallets/node-pwa/test/fixtures/xpiaddr_type1_vectors.json', import.meta.url);
  const {vectors, branch_roots, reset_branch_roots} = JSON.parse(readFileSync(path, 'utf8'));
  const reverseHex = hex => Buffer.from(hex, 'hex').reverse().toString('hex');
  assert.equal(vectors.length, 9);
  for (const {address, hrp, payload} of vectors) {
    assert.deepEqual(nativeAddress(address.toUpperCase(), hrp), {address, root: reverseHex(branch_roots[payload])});
    assert.deepEqual(nativeAddress(address.toUpperCase(), hrp, true), {address, root: reverseHex(reset_branch_roots[payload])});
    assert.deepEqual(nativeAddress(address.toUpperCase(), hrp, false, 'reverse-native'), {address, root: reverseHex(branch_roots[payload])});
    assert.deepEqual(nativeAddress(address.toUpperCase(), hrp, true, 'reverse-native'), {address, root: reverseHex(reset_branch_roots[payload])});
    assert.deepEqual(nativeAddress(address.toUpperCase(), hrp, false, 'native'), {address, root: branch_roots[payload]});
    assert.deepEqual(nativeAddress(address.toUpperCase(), hrp, true, 'native'), {address, root: reset_branch_roots[payload]});
  }
  const keyhash = 'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7';
  const vector = vectors.find(({hrp, payload}) => hrp === 'rxpi' && payload === keyhash);
  assert.ok(vector);
  const uppercase = vector.address.toUpperCase();
  const kelvin = uppercase.replace('K', '\u212a');
  assert.notEqual(kelvin, uppercase);
  assert.throws(() => nativeAddress(kelvin, vector.hrp));
  assert.throws(() => nativeAddress('r' + uppercase.slice(1), vector.hrp));
});

test('mainnet addresses are watched on mainnet and nowhere else', () => {
  const map = new Map();
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
  const mainnetAddress = encodeTyped('xpi', keyhash, 1);
  const watches = new AddressWatches(scope, 'xpi', storage);
  assert.throws(() => watches.add(address));
  watches.add(mainnetAddress);
  assert.deepEqual(watches.list(), [mainnetAddress]);
  assert.equal(watches.decode(mainnetAddress).root, nativeAddress(address, 'txpi').root);
  assert.throws(() => new AddressWatches(scope, 'txpi', storage).add(mainnetAddress));
  assert.throws(() => new AddressWatches(scope, '', storage), /pinned network/);
});

test('canonical testnet address checks checksum and network before storing', () => {
  const map = new Map();
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) };
  const watches = new AddressWatches(scope, 'txpi', storage);
  assert.throws(() => watches.add(encodeTyped('rxpi', keyhash, 1)));
  assert.throws(() => watches.add(address.slice(0, -1)));
  watches.add(address.toUpperCase());
  watches.add(address);
  assert.deepEqual(new AddressWatches(scope, 'txpi', storage).list(), [address]);
  watches.remove(address);
  assert.deepEqual(watches.list(), []);
  // The form outputs show watches the same branch root as the wallet's own address.
  const form = rootAddress(watches.decode(address).root, 'txpi');
  watches.add(form);
  assert.deepEqual(watches.list(), [form]);
  assert.equal(watches.decode(form).root, watches.decode(address).root);
});

test('address history follows a pinned cursor and filters out tokens and expanded paths', async () => {
  const queries = [];
  const fake = { async request(route, signal, token, body) {
    assert.equal(route, '/branches/outputs');
    assert.deepEqual(body.any_branch, [filter]);
    queries.push(body.cursor);
    if (!body.cursor) {
      assert.equal(token, undefined);
      return envelope([
        output({ has_token: true }),
        output({ branches: [filter, 'ff'.repeat(32)] }),
        output({ paths: [['0'], ['0']] }),
      ], 'next');
    }
    assert.equal(token, 'snapshot');
    return envelope([output(), output({ creation: { txid: 'a3'.repeat(32), height: '6', tx_index: '0' }, spend: null })]);
  } };
  const check = await observeAddress(fake, scope, filter, new AbortController().signal);
  assert.deepEqual(queries, [undefined, 'next']);
  assert.deepEqual(check, { state: 'ready', activity: {
    received: { txid: 'a3'.repeat(32), height: '6', position: '0', index: '0' },
    spent: { txid: spentId, height: '9', position: '0', index: '0' },
    pendingReceives: new Map(),
    pendingSpends: new Map(),
  } });
});

test('address watch labels confirmed incoming activity and spends', async () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const controller = new AbortController();
  globalThis.window = window;
  globalThis.document = window.document;
  try {
    const watches = new AddressWatches(scope, 'txpi', window.localStorage);
    watches.add(address);
    const client = { request: async () => envelope([output()]) };
    const panel = addressWatchPanel(client, watches, controller.signal);
    await setImmediate();
    const activity = panel.querySelector('[aria-live="polite"]');
    assert.equal(activity.children[0].textContent, 'Latest incoming activity in block 4 · View transaction');
    assert.equal(activity.children[1].textContent, 'Latest spend in block 9 · View transaction');
  } finally {
    controller.abort();
    delete globalThis.document;
    delete globalThis.window;
    await window.close();
  }
});

test('address watch rereads first-page receives and later-page spends on reconnect', async () => {
  const window = new Window({ url: 'http://127.0.0.1/' });
  const controller = new AbortController();
  globalThis.window = window;
  globalThis.document = window.document;
  try {
    const watches = new AddressWatches(scope, 'txpi', window.localStorage);
    watches.add(address);
    let status = 'frozen';
    const reads = [];
    const client = { async request(_route, _signal, _token, body) {
      reads.push(body.cursor);
      if (body.cursor) {
        return envelope([output({ spend: null, unconfirmed_spend: { txid: spentId, tx_status: status } })]);
      }
      const page = envelope([], 'next');
      const pending = output({ txid, creation: null, spend: null, tx_status: status });
      page.data.unconfirmed_items = [
        { record: pending },
        { record: { ...pending, out_idx: '1' } },
        { record: { ...pending, txid: 'ff'.repeat(32), has_token: true } },
      ];
      return page;
    } };
    const panel = addressWatchPanel(client, watches, controller.signal);
    await setImmediate();
    assert.match(panel.textContent, /Incoming payments · 1 frozen/);
    assert.match(panel.textContent, /Outgoing payments · 1 frozen/);

    status = 'unconfirmed';
    window.dispatchEvent(new window.Event('online'));
    await setImmediate();
    assert.deepEqual(reads, [undefined, 'next', undefined, 'next']);
    assert.match(panel.textContent, /Incoming payments · 1 unconfirmed/);
    assert.match(panel.textContent, /Outgoing payments · 1 unconfirmed/);
    assert.doesNotMatch(panel.textContent, /frozen/);
  } finally {
    controller.abort();
    delete globalThis.document;
    delete globalThis.window;
    await window.close();
  }
});

test('incomplete coverage, mixed snapshots and repeated cursors cannot report a clean result', async () => {
  const signal = new AbortController().signal;
  const incomplete = { request: async () => envelope([], null, { coverage: { complete: false } }) };
  assert.deepEqual(await observeAddress(incomplete, scope, filter, signal), { state: 'unavailable' });
  const cursor = { request: async () => envelope([], 'same') };
  assert.deepEqual(await observeAddress(cursor, scope, filter, signal), { state: 'unavailable' });
  const mixed = { request: async (_route, _signal, token) => token
    ? envelope([], null, { snapshot: { ...snapshot, height: '12' } }) : envelope([], 'next') };
  await assert.rejects(observeAddress(mixed, scope, filter, signal), /mixed snapshot/);
  let counter = 0;
  const oversized = { request: async () => envelope([], String(++counter)) };
  assert.deepEqual(await observeAddress(oversized, scope, filter, signal), { state: 'too-large' });
  assert.equal(counter, 12);
});
