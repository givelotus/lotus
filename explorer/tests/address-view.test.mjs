import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { encodeTyped } from '../../wallets/node-pwa/src/lib/xpiaddr.js';
import { nativeAddress, rootAddress } from '../dist/address-codec.js';
import { AddressWatches, addressHistory, outputAddress } from '../dist/address-watches.js';
import { decodeAddressForView, renderAddressView, renderQrSvg } from '../dist/address-view.js';
import { PinnedView } from '../dist/client.js';

const h = '12'.repeat(32);
const keyhash = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);
const txpiAddr = encodeTyped('txpi', keyhash, 1);
const xpiAddr = encodeTyped('xpi', keyhash, 1);
const rxpiAddr = encodeTyped('rxpi', keyhash, 1);
const branchRoot = nativeAddress(txpiAddr, 'txpi').root;
const scope = [h, h, h].join(':');
const txIn1 = 'a1'.repeat(32);
const txIn2 = 'a2'.repeat(32);
const txSpend = 'b1'.repeat(32);
const txPending = 'c1'.repeat(32);

function makeEnvelope(data) {
  return {
    api_version: '1',
    snapshot_token: 'addr-snap',
    snapshot: {
      chain_id: h,
      genesis: h,
      profile_id: h,
      tip: h,
      height: '120',
      service_epoch: 'test-epoch',
      generation: '1',
    },
    coverage: {
      from_height: '0',
      through_height: '120',
      complete: true,
      scope: 'canonical_confirmed',
    },
    data,
  };
}

function makeOutput(overrides = {}) {
  return {
    txid: txIn1,
    out_idx: '0',
    flags: '0',
    value: '25000000',
    has_token: false,
    token_id: '00'.repeat(32),
    is_burn: false,
    branches: [branchRoot],
    paths: [['0']],
    creation: { block_id: h, height: '100', tx_index: '1', txid: txIn1, txhash: '01'.repeat(32) },
    spend: null,
    ...overrides,
  };
}

test('decodeAddressForView decodes xpi1, txpi1, and rxpi1 addresses and rejects invalid strings', () => {
  for (const [addr, hrp] of [[xpiAddr, 'xpi'], [txpiAddr, 'txpi'], [rxpiAddr, 'rxpi']]) {
    const decoded = decodeAddressForView(addr.toUpperCase());
    assert.equal(decoded.address, addr);
    assert.equal(decoded.hrp, hrp);
    assert.equal(decoded.root, nativeAddress(addr, hrp, false, 'reverse-native').root);
    const nativeDecoded = decodeAddressForView(addr.toUpperCase(), undefined, false, 'native');
    assert.equal(nativeDecoded.root, nativeAddress(addr, hrp, false, 'native').root);
    assert.notEqual(decoded.root, nativeDecoded.root);
  }
  assert.throws(() => decodeAddressForView('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'));
  assert.throws(() => decodeAddressForView(txpiAddr.slice(0, -1)));
});

test('an address and the branch-root form of its outputs decode to the same root', () => {
  // docs/lotus/addresses.md, type 1 reference vector (public scalar 1).
  const wallet = 'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u';
  const native = 'ca8f5799ed929f3228759c15646b8bf67e407ebf477261f4021093dce28f4f48';
  const shown = native.match(/../g).reverse().join('');
  assert.equal(nativeAddress(wallet, 'rxpi', true, 'native').root, native);
  assert.equal(nativeAddress(wallet, 'rxpi', true).root, shown);
  const form = encodeTyped('rxpi', Uint8Array.from(Buffer.from(native, 'hex')), 0);
  assert.equal(rootAddress(native, 'rxpi', 'native'), form);
  assert.equal(rootAddress(shown, 'rxpi'), form);
  assert.equal(nativeAddress(form, 'rxpi', true, 'native').root, native);
  assert.equal(nativeAddress(form, 'rxpi', true).root, shown);
  assert.equal(decodeAddressForView(form.toUpperCase()).address, form);
  assert.throws(() => nativeAddress(form, 'xpi'));

  const output = makeOutput({ branches: [shown] });
  assert.equal(outputAddress(output, 'rxpi'), form);
  for (const other of [{ branches: [shown, h] }, { paths: [['0', '1']] }, { flags: '1', has_token: true }, { flags: '2', is_burn: true, paths: [] }, { flags: '4', has_state: true }, { branches: [] }]) {
    assert.equal(outputAddress({ ...output, ...other }, 'rxpi'), null);
  }
});

test('renderQrSvg builds a crisp inline SVG with quiet zone and dark path', async t => {
  const win = new Window({ url: 'http://127.0.0.1/' });
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;

  const svg = renderQrSvg(txpiAddr, 'QR code for ' + txpiAddr);
  assert.equal(svg.tagName.toLowerCase(), 'svg');
  assert.equal(svg.getAttribute('role'), 'img');
  assert.equal(svg.getAttribute('aria-label'), 'QR code for ' + txpiAddr);
  assert.equal(svg.getAttribute('shape-rendering'), 'crispEdges');
  // 64-char alphanumeric address fits Version 4 (33x33) + 8 quiet-zone = 41x41
  assert.equal(svg.getAttribute('viewBox'), '0 0 41 41');
  const rect = svg.querySelector('rect');
  const path = svg.querySelector('path');
  assert.ok(rect);
  assert.equal(rect.getAttribute('fill'), '#ffffff');
  assert.ok(path);
  assert.ok((path.getAttribute('d') ?? '').length > 500);
});

test('addressHistory and renderAddressView compute balance, UTXOs, pending delta, watch toggle, and activity', async t => {
  const win = new Window({ url: 'http://127.0.0.1/' });
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;

  const fakeClient = {
    async request(route, _signal, _token, body) {
      assert.equal(route, '/branches/outputs');
      assert.deepEqual(body.any_branch, [branchRoot]);
      return makeEnvelope({
        items: [
          // Confirmed unspent: +25 XPI
          { record: makeOutput({ txid: txIn1, value: '25000000', creation: { block_id: h, height: '100', tx_index: '1', txid: txIn1, txhash: '01'.repeat(32) }, spend: null }) },
          // Confirmed received (+10 XPI) and spent (-10 XPI) at block 110
          { record: makeOutput({
            txid: txIn2,
            value: '10000000',
            creation: { block_id: h, height: '105', tx_index: '0', txid: txIn2, txhash: '02'.repeat(32) },
            spend: { transaction: { block_id: h, height: '110', tx_index: '2', txid: txSpend, txhash: '03'.repeat(32) }, input_index: '0' },
          }) },
          // Token output must be ignored
          { record: makeOutput({ has_token: true, value: '999000000' }) },
        ],
        unconfirmed_items: [
          // Pending receive: +1.5 XPI
          { record: makeOutput({ txid: txPending, value: '1500000', creation: null, spend: null, tx_status: 'unconfirmed' }) },
        ],
        exhausted: true,
        next_cursor: null,
        posting_reads: '3',
        work: '3',
      });
    },
  };

  const pinned = new PinnedView(fakeClient, new AbortController().signal);
  const history = await addressHistory(pinned, branchRoot);
  assert.equal(history.confirmedBalance, 25_000_000n);
  assert.equal(history.totalReceived, 35_000_000n);
  assert.equal(history.utxoCount, 1);
  assert.equal(history.pendingDelta, 1_500_000n);
  assert.equal(history.pendingCount, 1);
  assert.equal(history.pendingReceived, 1_500_000n);
  assert.equal(history.pendingUtxos, 1);
  assert.equal(history.truncated, false);
  assert.equal(history.events.length, 4);
  assert.equal(history.events[0].txid, txPending);
  assert.equal(history.events[1].txid, txSpend);
  assert.equal(history.events[1].direction, 'out');

  const watches = new AddressWatches(scope, 'txpi', win.localStorage);
  const [summary, activity] = renderAddressView(txpiAddr, branchRoot, 'txpi', history, watches);
  assert.ok(summary.querySelector('svg.address-qr-svg'));
  assert.match(summary.textContent, /25 tXPI/);
  assert.match(summary.textContent, /35 tXPI/);
  assert.match(summary.textContent, /1 UTXO/);
  assert.match(summary.textContent, /Pending: \+1\.5 tXPI/);

  const branchLink = summary.querySelector('a.address-branch-link');
  assert.ok(branchLink);
  assert.equal(branchLink.getAttribute('href'), '#/branches/outputs?root=' + branchRoot);

  const watchBtn = summary.querySelector('button.address-watch-btn');
  assert.ok(watchBtn);
  assert.equal(watchBtn.textContent, 'Watch this address');
  watchBtn.click();
  assert.equal(watchBtn.textContent, 'Watching address');
  assert.deepEqual(watches.list(), [txpiAddr]);
  watchBtn.click();
  assert.equal(watchBtn.textContent, 'Watch this address');
  assert.deepEqual(watches.list(), []);

  const rows = [...activity.querySelectorAll('.address-activity-row')];
  assert.equal(rows.length, 4);
  assert.match(rows[0].textContent, /\+ 1\.5 tXPI/);
  assert.match(rows[0].textContent, /Pending/);
  assert.match(rows[1].textContent, /− 10 tXPI/);
  assert.match(rows[1].textContent, /Block 110/);
  assert.equal(rows[1].querySelector('a.id-pill').getAttribute('href'), '#/transactions/by-id/' + txSpend);
});

test('addressHistory counts waiting spends of coins on later pages, and every waiting output of the first', async () => {
  const waiting = Array.from({ length: 70 }, (_, i) => ({ record: makeOutput({ txid: txPending, out_idx: String(i), value: '1', creation: null, tx_status: 'unconfirmed' }) }));
  const spent = { record: makeOutput({ unconfirmed_spend: { txid: txSpend, input_index: '0', tx_status: 'unconfirmed' } }) };
  const fakeClient = {
    async request(_route, _signal, _token, body) {
      return makeEnvelope(body.cursor
        ? { items: [spent], unconfirmed_items: [], exhausted: true, next_cursor: null }
        : { items: [{ record: makeOutput({ txid: txIn2 }) }], unconfirmed_items: waiting, exhausted: false, next_cursor: 'next' });
    },
  };
  const history = await addressHistory(new PinnedView(fakeClient, new AbortController().signal), branchRoot);
  assert.equal(history.utxoCount, 2);
  assert.equal(history.pendingUtxos, 69);
  assert.equal(history.pendingReceived, 70n);
  assert.equal(history.pendingDelta, 70n - 25_000_000n);
});

test('addressHistory lists XPI burns under their own total, never as a balance', async () => {
  const burn = over => ({ record: makeOutput({ flags: '2', is_burn: true, paths: [], value: '100000', ...over }) });
  const fakeClient = {
    async request(_route, _signal, _token, body) {
      assert.equal(body.include_burn, true);
      return makeEnvelope({
        items: [
          burn({ txid: txIn1, creation: { block_id: h, height: '436', tx_index: '1', txid: txIn1, txhash: '01'.repeat(32) } }),
          burn({ flags: '3', has_token: true }),
        ],
        unconfirmed_items: [{ record: makeOutput({ txid: txPending, out_idx: '5', value: '3', creation: null, tx_status: 'unconfirmed' }) },
          burn({ txid: txPending, branches: ['ab'.repeat(32), branchRoot], value: '7', creation: null, tx_status: 'unconfirmed' })],
        exhausted: true, next_cursor: null,
      });
    },
  };
  const history = await addressHistory(new PinnedView(fakeClient, new AbortController().signal), branchRoot);
  assert.equal(history.totalBurned, 100_000n);
  assert.deepEqual([history.confirmedBalance, history.totalReceived, history.utxoCount, history.pendingDelta, history.pendingCount], [0n, 0n, 0, 3n, 1]);
  assert.deepEqual(history.events.map(e => [e.direction, e.txid, e.height, e.amount, e.status]), [
    ['burn', txPending, null, 7n, 'unconfirmed'], ['in', txPending, null, 3n, 'unconfirmed'], ['burn', txIn1, '436', 100_000n, 'confirmed'],
  ]);
});
