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
