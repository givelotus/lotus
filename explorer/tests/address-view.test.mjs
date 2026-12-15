import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { encodeTyped } from '../../wallets/node-pwa/src/lib/xpiaddr.js';
import { nativeAddress } from '../dist/address-codec.js';
import { AddressWatches, addressHistory } from '../dist/address-watches.js';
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
    assert.equal(decoded.root, nativeAddress(addr, hrp).root);
  }
  assert.throws(() => decodeAddressForView('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'));
  assert.throws(() => decodeAddressForView(txpiAddr.slice(0, -1)));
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
  assert.equal(history.truncated, false);
  assert.equal(history.events.length, 4);
  assert.equal(history.events[0].txid, txPending);
  assert.equal(history.events[1].txid, txSpend);
  assert.equal(history.events[1].direction, 'out');

  const watches = new AddressWatches(scope, 'txpi', win.localStorage);
  const [summary, activity] = renderAddressView(txpiAddr, branchRoot, 'txpi', history, watches);
  assert.ok(summary.querySelector('svg.address-qr-svg'));
  assert.match(summary.textContent, /25 XPI/);
  assert.match(summary.textContent, /35 XPI/);
  assert.match(summary.textContent, /1 UTXO/);
  assert.match(summary.textContent, /Pending: \+1\.5 XPI/);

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
  assert.match(rows[0].textContent, /\+ 1\.5 XPI/);
  assert.match(rows[0].textContent, /Pending/);
  assert.match(rows[1].textContent, /− 10 XPI/);
  assert.match(rows[1].textContent, /Block 110/);
  assert.equal(rows[1].querySelector('a.id-pill').getAttribute('href'), '#/transactions/by-id/' + txSpend);
});

test('app routes #/address/<addr>, search-to-address, and / & Escape keyboard shortcuts', async t => {
  const win = new Window({ url: 'http://127.0.0.1:9000/?api=http://127.0.0.1:9000' });
  t.after(() => win.happyDOM.abort());
  win.document.write(await readFile(new URL('../index.html', import.meta.url), 'utf8'));
  win.document.body.dataset.watchScope = scope;
  win.document.body.dataset.watchHrp = 'txpi';
  for (const k of ['window', 'document', 'location', 'sessionStorage']) {
    globalThis[k] = k === 'window' ? win : win[k];
  }

  globalThis.fetch = async function (url) {
    const u = new URL(url);
    const path = u.pathname.replace('/api/v1/explorer', '');
    if (path === '/blocks') {
      return Response.json(makeEnvelope({
        items: [{ block_id: h, prev_id: '00'.repeat(32), height: '120', time: '1700000000', size: '134', tx_count: '1', status: 'confirmed', confirmations: '1' }],
        exhausted: true,
        next_cursor: null,
      }));
    }
    if (path === '/branches/outputs') {
      return Response.json(makeEnvelope({
        items: [
          { record: makeOutput({ txid: txIn1, value: '42000000', spend: null }), matching_positions: ['0'] },
        ],
        unconfirmed_items: [],
        exhausted: true,
        next_cursor: null,
        posting_reads: '1',
        work: '1',
      }));
    }
    throw new Error('Unexpected fetch path: ' + path);
  };

  await import('../dist/app.js?address-view-test');
  const wait = async () => { for (let i = 0; i < 25; i++) await new Promise(r => setTimeout(r, 1)); };
  await wait();

  // Keyboard shortcut: pressing `/` focuses #query and selects text
  const query = win.document.querySelector('#query');
  query.value = 'seed';
  win.document.body.focus();
  let slashEvent = new win.KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
  win.document.dispatchEvent(slashEvent);
  assert.equal(win.document.activeElement, query);
  assert.equal(slashEvent.defaultPrevented, true);

  // Pressing Escape while #query is focused blurs it
  win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.notEqual(win.document.activeElement, query);

  // Pressing `/` while focus is in a textarea does NOT steal focus
  const rootsTextarea = win.document.querySelector('#roots');
  rootsTextarea.focus();
  const inTextareaEvent = new win.KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
  rootsTextarea.dispatchEvent(inTextareaEvent);
  assert.equal(win.document.activeElement, rootsTextarea);
  assert.equal(inTextareaEvent.defaultPrevented, false);

  // Search in Auto mode with a txpi1... address navigates directly to #/address/<addr>
  query.value = txpiAddr;
  query.dispatchEvent(new win.Event('input', { bubbles: true }));
  win.document.querySelector('#search').dispatchEvent(new win.Event('submit', { cancelable: true }));
  await wait();
  assert.equal(win.location.hash, '#/address/' + txpiAddr);
  assert.equal(win.document.querySelector('#workspace-title').textContent, 'Address');
  assert.ok(win.document.querySelector('.address-summary-card'));
  assert.ok(win.document.querySelector('svg.address-qr-svg'));
  assert.match(win.document.querySelector('#results').textContent, /42 XPI/);
  assert.match(win.document.querySelector('#results').textContent, /Inspect MAST branch/);

  // Search in explicit Address mode also navigates to #/address/<addr>
  const kind = win.document.querySelector('#kind');
  kind.value = 'address';
  kind.dispatchEvent(new win.Event('change', { bubbles: true }));
  query.value = xpiAddr.toUpperCase();
  win.document.querySelector('#search').dispatchEvent(new win.Event('submit', { cancelable: true }));
  await wait();
  assert.equal(win.location.hash, '#/address/' + xpiAddr);
});
