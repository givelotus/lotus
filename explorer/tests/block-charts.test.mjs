import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { Client } from '../dist/client.js';
import { blockCharts, durationText, lastDayActivity } from '../dist/analytics.js';
import { compactNativeAmount, formatRelativeAge, recentBlockActivity, setBlockReward } from '../dist/records.js';
import { envelope, history } from './analytics-fixtures.mjs';

const mount = () => {
  const window = new Window({ url: 'http://127.0.0.1:9090/' });
  window.document.body.innerHTML = '<main></main>';
  globalThis.window = window;
  globalThis.document = window.document;
  globalThis.location = window.location;
  return window;
};
const hash = n => n.toString(16).padStart(64, '0');
// Blocks in descending height order, as the list endpoint returns them.
function blocks(times, firstHeight = 0, txs = () => '1') {
  return times.map((t, i) => ({
    block_id: hash(firstHeight + i + 1), prev_id: hash(firstHeight + i), height: String(firstHeight + i), time: String(t),
    size: '1659', tx_count: txs(i), status: 'confirmed', confirmations: String(times.length - i),
  })).reverse();
}
const bars = section => section.querySelectorAll('rect.analytics-bar').length;
const focusPopup = (win, section) => {
  const plot = section.querySelector('.analytics-plot-area');
  plot.dispatchEvent(new win.FocusEvent('focus'));
  return plot.querySelector('.analytics-popup');
};
const rows = section => [...section.querySelectorAll('table.analytics-table tbody tr')].map(r => [...r.children].map(c => c.textContent));

test('durationText reads seconds, minutes, hours and days', () => {
  assert.equal(durationText(0), '0s');
  assert.equal(durationText(45), '45s');
  assert.equal(durationText(120), '2m');
  assert.equal(durationText(125), '2m 5s');
  assert.equal(durationText(14067), '3h 54m');
  assert.equal(durationText(110160), '1d 6h');
  assert.equal(durationText(-30), '-30s');
});

test('block charts with a handful of blocks hours apart show one bar per interval and the target line', () => {
  const win = mount();
  const start = 1797888000;
  const gaps = [110160, 14760, 720, 3600, 16560, 6840];
  const times = gaps.reduce((acc, g) => [...acc, acc.at(-1) + g], [start]);
  const [time, txs] = blockCharts(blocks(times, 0, i => (i === 4 ? '2' : '1')));
  assert.equal(time.getAttribute('aria-label'), 'Block time');
  assert.equal(bars(time), 6, 'genesis has no previous block, so 7 blocks give 6 intervals');
  assert.equal(time.querySelectorAll('line.analytics-reference').length, 1);
  assert.equal(time.querySelector('h3').textContent, 'Block timeTarget 2m', 'the target legend sits beside the title');
  // The axis reads in durations, not raw seconds.
  assert.equal(time.querySelector('.analytics-axis span').textContent, '1d 6h');
  assert.deepEqual(rows(time)[0].slice(0, 2), ['1', '110160']);
  assert.deepEqual(rows(time).map(r => r[1]), gaps.map(String));
  assert.equal(focusPopup(win, time).textContent, 'Block 6 · 1h 54m');
  assert.equal(bars(txs), 7);
  assert.deepEqual(rows(txs).map(r => r[1]), ['1', '1', '1', '1', '2', '1', '1']);
  assert.equal(focusPopup(win, txs).textContent, 'Block 6 · 1 transaction');
  // Every bar stays inside the plot even when there are only a few.
  for (const rect of time.querySelectorAll('rect')) {
    const x = Number(rect.getAttribute('x')), w = Number(rect.getAttribute('width'));
    assert.ok(x >= 0 && x + w <= 600, 'bar ' + x + '+' + w + ' is clipped');
    assert.ok(Number(rect.getAttribute('height')) >= 1);
  }
});

test('block charts with two blocks and with one block', () => {
  mount();
  const [time, txs] = blockCharts(blocks([1797888000, 1797888130], 0));
  assert.equal(bars(time), 1);
  const rect = time.querySelector('rect');
  assert.equal(Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2, 300, 'a single bar is centred');
  assert.equal(bars(txs), 2);
  const [onlyTime, onlyTxs] = blockCharts(blocks([1797888000], 0));
  assert.equal(bars(onlyTime), 0);
  assert.match(onlyTime.textContent, /No block times yet\./);
  assert.equal(bars(onlyTxs), 1);
});

test('block charts with a hundred two-minute blocks keep the target inside the scale', () => {
  mount();
  const times = Array.from({ length: 100 }, (_, i) => 1797888000 + i * 100); // all faster than target
  const [time] = blockCharts(blocks(times, 4300));
  assert.equal(bars(time), 99);
  const line = time.querySelector('line.analytics-reference');
  const y = Number(line.getAttribute('y1'));
  assert.ok(y >= 0 && y <= 180, 'target line is drawn inside the plot');
  assert.equal(time.querySelector('.analytics-axis span').textContent, '2m', 'the scale reaches the target');
  assert.deepEqual([...time.querySelectorAll('.analytics-axis-dates span')].map(s => s.textContent), ['4301', '4350', '4399']);
});

test('a gap in heights leaves that interval unavailable instead of measuring across it', () => {
  mount();
  const list = blocks([1000, 1120, 1240], 10);
  list.splice(1, 1); // heights 12 and 10
  const [time] = blockCharts(list);
  assert.equal(bars(time), 0);
  assert.deepEqual(rows(time).map(r => r[1]), ['Unavailable']);
});

test('the latest-blocks table has age, size and reward columns and fills rewards later', () => {
  mount();
  const now = Date.now();
  const list = blocks([Math.floor(now / 1000) - 7200, Math.floor(now / 1000) - 1380], 5);
  const nodes = recentBlockActivity(list);
  const table = nodes.find(n => n.querySelector?.('table.block-list'));
  assert.deepEqual([...table.querySelectorAll('th')].map(th => th.textContent), ['Height', 'Age', 'Transactions', 'Size', 'Reward', 'Time (UTC)', 'Block hash']);
  const first = table.querySelector('tbody tr');
  assert.equal(first.children[1].textContent, '23m ago');
  assert.equal(first.children[3].textContent, '1.6 kB');
  assert.equal(first.children[4].textContent, '—');
  setBlockReward(table, list[0].block_id, {reward_atoms: '11814330480702'});
  assert.equal(first.children[4].textContent, '11.81M XPI');
  assert.equal(first.children[4].title, '11814330.480702 XPI');
  setBlockReward(table, list[0].block_id, {reward_atoms: 'not-a-number'});
  assert.equal(first.children[4].textContent, '11.81M XPI');
  // Genesis outputs are not reward: the cell names the block instead.
  const second = table.querySelectorAll('tbody tr')[1];
  setBlockReward(table, list[1].block_id, {reward_atoms: null, genesis_output_atoms: '100000000'});
  assert.equal(second.children[4].textContent, 'Genesis');
  assert.equal(second.children[4].title, 'Genesis outputs 100 XPI');
  assert.equal(compactNativeAmount('26000001200'), '26K XPI');
  assert.equal(compactNativeAmount('0'), '0 XPI');
  assert.equal(formatRelativeAge(String(Math.floor(now / 1000) - 4 * 3600), now), '4h ago');
});

test('lastDayActivity sums blocks and non-reward transactions over the hourly buckets of the last day', async () => {
  mount();
  const calls = [];
  const client = new Client('http://127.0.0.1:9090', async url => {
    const u = new URL(url);
    calls.push(u.pathname + u.search);
    return Response.json(envelope(history(u)));
  });
  const day = await lastDayActivity(client, new AbortController().signal);
  // The fixture leaves out the second of the 24 hourly buckets.
  assert.deepEqual(day, { blocks: 23n, transactions: 23n });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^\/api\/v1\/explorer\/stats\/history\?interval=1h&page_size=100&from=/);
});

test('hovering a chart selects the nearest point on the x axis and shows a popup there', () => {
  const win = mount();
  const times = Array.from({ length: 11 }, (_, i) => 1797888000 + i * 120);
  const [time] = blockCharts(blocks(times, 100));
  const plot = time.querySelector('.analytics-plot-area');
  const popup = plot.querySelector('.analytics-popup');
  const svg = plot.querySelector('svg');
  svg.getBoundingClientRect = () => ({ left: 100, width: 600, top: 0, height: 180, right: 700, bottom: 180, x: 100, y: 0 });
  assert.equal(popup.hidden, true);
  assert.equal(svg.querySelector('.analytics-cursor').getAttribute('visibility'), 'hidden');
  // Ten bars across 600 px: a pointer at 35% of the width is nearest the fourth bar (block 104).
  plot.dispatchEvent(new win.PointerEvent('pointermove', { clientX: 100 + 0.35 * 600 }));
  assert.equal(popup.hidden, false);
  assert.equal(popup.textContent, 'Block 104 · 2m');
  assert.equal(plot.getAttribute('aria-valuenow'), '3');
  assert.equal(svg.querySelector('.analytics-cursor').getAttribute('visibility'), 'visible');
  assert.match(popup.style.left, /%$/);
  plot.dispatchEvent(new win.PointerEvent('pointerdown', { clientX: 100 }));
  assert.equal(popup.textContent, 'Block 101 · 2m');
  assert.equal(popup.dataset.align, 'start');
  plot.dispatchEvent(new win.PointerEvent('pointermove', { clientX: 700 }));
  assert.equal(popup.dataset.align, 'end');
  plot.dispatchEvent(new win.PointerEvent('pointerleave'));
  assert.equal(popup.hidden, true);
  plot.dispatchEvent(new win.FocusEvent('focus'));
  plot.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal(plot.getAttribute('aria-valuenow'), '8');
  assert.match(plot.getAttribute('aria-valuetext'), /^Block 109 · 120 s · /);
});
