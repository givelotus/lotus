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
    const { blockTransactions, fillFees, setTransactionRows } = await import('../dist/records.js');
    const { ApiError } = await import('../dist/client.js');
    const id = n => n.toString(16).padStart(64, '0');
    const tx = n => ({ txid: id(n), location: { block_id: id(99), height: '9', tx_index: String(n) }, input_count: '1', output_count: '2', wire_size: '300' });
    const reads = [], controller = new AbortController();
    const fees = { [id(1)]: '87310', [id(2)]: null, [id(3)]: '1000000' };
    const client = { request: async route => {
      const txid = route.replace('/transactions/by-id/', '');
      reads.push(txid);
      if (!(txid in fees)) throw new ApiError(404, 'not_in_covered_chain', 'Gone');
      return { data: { totals: { fee_atoms: fees[txid] } } };
    } };
    const table = blockTransactions([0, 1, 2].map(tx));
    const fee = n => table.querySelectorAll('tbody tr')[n].lastElementChild;
    const settle = () => new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(table.querySelector('thead tr').lastElementChild.textContent, 'Fee (XPI)');
    fillFees(table, client, controller.signal);
    assert.equal(observers[0].targets.size, 2, 'the coinbase is not looked up');
    await settle();
    assert.deepEqual(reads, [], 'nothing is read before a row is seen');
    assert.deepEqual([0, 1, 2].map(n => fee(n).textContent), ['', '…', '…'], 'a fee still to be read says so');
    observers[0].show(fee(1), fee(2));
    await settle();
    assert.deepEqual([0, 1, 2].map(n => fee(n).textContent), ['', '0.08731', '—']);
    setTransactionRows(table, [0, 1, 2, 3, 4].map(tx));
    fillFees(table, client, controller.signal);
    assert.equal(observers[1].targets.size, 2, 'only the added rows');
    observers[1].show(fee(3), fee(4));
    await settle();
    assert.deepEqual([fee(3).textContent, fee(4).textContent], ['1', '—']);
    assert.deepEqual(reads, [1, 2, 3, 4].map(id));
    setTransactionRows(table, [0, 1, 2, 3, 4, 5].map(tx));
    fillFees(table, client, controller.signal);
    controller.abort();
    assert.equal(fee(5).textContent, '—', 'a page that is replaced does not leave a fee loading');
  } finally { delete globalThis.IntersectionObserver; }
});

test('a changed list keeps the rows that stay, with their fees, in the new order', async () => {
  const win = new Window({ url: 'http://127.0.0.1:9000/' });
  for (const k of ['window', 'document', 'location', 'sessionStorage']) globalThis[k] = k === 'window' ? win : win[k];
  const { blockTransactions, setTransactionRows } = await import('../dist/records.js');
  const tx = (n, block = 'a') => ({ txid: n.toString(16).padStart(64, '0'), location: { block_id: block.repeat(64), height: '9', tx_index: String(n) } });
  const table = blockTransactions([tx(1), tx(2), tx(3)]);
  const rows = () => [...table.querySelectorAll('tbody tr')];
  const [one, two, three] = rows();
  one.lastElementChild.textContent = '0.5';
  // A new block on top, the second transaction gone, and the third now in another block.
  setTransactionRows(table, [tx(9), tx(1), tx(3, 'b')]);
  assert.equal(rows().length, 3);
  assert.equal(rows()[1], one);
  assert.equal(one.lastElementChild.textContent, '0.5');
  assert.ok(!rows().includes(two) && !rows().includes(three));
});

test('fees are still read after a new block replaces the snapshot the list was read in', async () => {
  const win = new Window({ url: 'http://127.0.0.1:9000/' });
  for (const k of ['window', 'document', 'location', 'sessionStorage']) globalThis[k] = k === 'window' ? win : win[k];
  const { blockTransactions, fillFees } = await import('../dist/records.js');
  const { ApiError } = await import('../dist/client.js');
  const id = n => n.toString(16).padStart(64, '0');
  const tokens = [];
  let failures = 1;
  // As the server does: a token of an earlier tip is refused, and so is a read the new block interrupts.
  const client = { request: async (route, signal, token) => {
    tokens.push(token);
    if (token || failures-- > 0) throw new ApiError(409, 'stale_snapshot', 'The chain moved on');
    return { data: { totals: { fee_atoms: '87310' } } };
  } };
  const table = blockTransactions([1, 2, 3].map(n => ({ txid: id(n), location: { block_id: id(99), height: '9', tx_index: String(n) } })));
  fillFees(table, client, new AbortController().signal, 0);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual([...table.querySelectorAll('td.tx-col-fee')].map(cell => cell.textContent), ['0.08731', '0.08731', '0.08731']);
  assert.deepEqual(tokens, [undefined, undefined, undefined, undefined]);
});
