import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';

test('appendBlockActivity appends rows into the existing single blocks table and updates summary', async () => {
  const win = new Window({ url: 'http://127.0.0.1:9000/' });
  for (const k of ['window', 'document', 'location', 'sessionStorage']) globalThis[k] = k === 'window' ? win : win[k];
  const { recentBlockActivity, appendBlockActivity } = await import('../dist/records.js');

  const mkBlock = (height, txCount) => ({
    block_id: String(height).padStart(2, '0').repeat(32),
    prev_id: '00'.repeat(32),
    height: String(height),
    time: String(1797300000 + height * 120),
    size: '256',
    tx_count: String(txCount),
    status: 'confirmed',
    confirmations: '1',
  });

  const section = win.document.createElement('section');
  section.append(...recentBlockActivity([mkBlock(263, 2), mkBlock(262, 1)]));

  assert.equal(section.querySelectorAll('table.block-list').length, 1);
  assert.equal(section.querySelectorAll('table.block-list tbody tr').length, 2);
  assert.equal(section.querySelectorAll('.block-strip-card').length, 2);
  assert.match(section.querySelector('.block-activity-bar p').textContent, /2 blocks shown · 3 transactions/);

  appendBlockActivity(section, [mkBlock(261, 4), mkBlock(260, 1)]);

  assert.equal(section.querySelectorAll('table.block-list').length, 1);
  assert.equal(section.querySelectorAll('table.block-list tbody tr').length, 4);
  assert.equal(section.querySelectorAll('.block-strip-card').length, 4);
  assert.match(section.querySelector('.block-activity-bar p').textContent, /4 blocks shown · 8 transactions/);
});

test('fees are read once per transaction, when its row is seen, and never for a coinbase', async () => {
  const win = new Window({ url: 'http://127.0.0.1:9000/' });
  for (const k of ['window', 'document', 'location', 'sessionStorage']) globalThis[k] = k === 'window' ? win : win[k];
  const observers = [];
  globalThis.IntersectionObserver = class {
    constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this); }
    observe(el) { this.targets.add(el); }
    unobserve(el) { this.targets.delete(el); }
    disconnect() { this.targets.clear(); }
    show(...els) { this.callback(els.map(target => ({ target, isIntersecting: true }))); }
  };
  try {
    const { appendTransactionRows, blockTransactions, fillFees } = await import('../dist/records.js');
    const { ApiError } = await import('../dist/client.js');
    const id = n => n.toString(16).padStart(64, '0');
    const tx = n => ({ txid: id(n), location: { block_id: id(99), height: '9', tx_index: String(n) }, input_count: '1', output_count: '2', wire_size: '300' });
    const reads = [], controller = new AbortController();
    const fees = { [id(1)]: '87310', [id(2)]: null, [id(3)]: '1000000' };
    const view = { signal: controller.signal, get: async route => {
      const txid = route.replace('/transactions/by-id/', '');
      reads.push(txid);
      if (!(txid in fees)) throw new ApiError(503, 'index_unavailable', 'Busy');
      return { data: { totals: { fee_atoms: fees[txid] } } };
    } };
    const table = blockTransactions([0, 1, 2].map(tx));
    const fee = n => table.querySelectorAll('tbody tr')[n].lastElementChild;
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(table.querySelector('thead tr').lastElementChild.textContent, 'Fee (XPI)');
    fillFees(table, view);
    assert.equal(observers[0].targets.size, 2, 'the coinbase is not looked up');
    await settle();
    assert.deepEqual(reads, [], 'nothing is read before a row is seen');
    observers[0].show(fee(1), fee(2));
    await settle();
    assert.deepEqual([0, 1, 2].map(n => fee(n).textContent), ['', '0.08731', '—']);
    appendTransactionRows(table, [tx(3), tx(4)]);
    fillFees(table, view);
    assert.equal(observers[1].targets.size, 2, 'only the added rows');
    observers[1].show(fee(3), fee(4));
    await settle();
    assert.deepEqual([fee(3).textContent, fee(4).textContent], ['1', '—']);
    assert.deepEqual(reads, [1, 2, 3, 4].map(id));
  } finally { delete globalThis.IntersectionObserver; }
});
