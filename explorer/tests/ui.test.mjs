// Synthetic contract fixtures only: never exposed through server.mjs or Client.
import {test} from 'node:test';import assert from 'node:assert/strict';import {Window} from 'happy-dom';
const h='12'.repeat(32);
const block={block_id:h,prev_id:'00'.repeat(32),height:'0',time:'1',size:'134',tx_count:'1',status:'confirmed',confirmations:'1'};
// The vanilla DOM shell (index.html + app.ts) was replaced by the Nuxt SPA in app/.
// Shell, search, routing, escaping and page behavior are covered by tests/spa/*.spec.ts (vitest).
// The record renderers below are still reused by the SPA and keep their unit tests here.
test('assetList renders clean empty state without raw pagination fields',async()=>{
 const win=new Window({url:'http://127.0.0.1:9000/'});
 globalThis.document=win.document;
 const {assetList,formatFieldLabel}=await import('../dist/records.js');
 const emptyNodes=assetList({items:[],next_cursor:null,exhausted:true});
 const text=emptyNodes.map(n=>n.textContent).join(' ');
 assert.equal(text,'No tokens or assets indexed yet.');
 assert.doesNotMatch(text,/exhausted|next cursor|No records on this page/i);
 assert.equal(formatFieldLabel('api_version'),'API version');
 assert.equal(formatFieldLabel('wire_chunk_bytes'),'Wire chunk bytes');
 win.happyDOM.abort();
});

test('the genesis block strip card names the block, not a reward', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const {recentBlockActivity} = await import('../dist/records.js');
  const totals = {spent_atoms: '0', reward_atoms: null, genesis_output_atoms: '100000000', sent_atoms: '0', burned_atoms: '0'};
  const [, strip] = recentBlockActivity([{...block, height: '0', totals}]);
  assert.equal(strip.querySelector('.block-strip-reward').textContent, 'Genesis');
});

test('recentBlockActivity strip toggle persists preference and renders block cards', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const {recentBlockActivity} = await import('../dist/records.js');
  const withReward = {...block, height: '42', tx_count: '5', size: '2048', totals: {reward_atoms: '260000000'}};
  const [bar, strip, table] = recentBlockActivity([withReward]);
  const toggle = bar.querySelector('.block-strip-toggle');
  assert.equal(toggle.textContent, 'Block strip: Off');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(strip.hidden, true);
  assert.ok(table.querySelector('.copy-btn'));
  assert.equal(table.querySelector('.copy-btn').textContent, '');

  toggle.click();
  assert.equal(toggle.textContent, 'Block strip: On');
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(strip.hidden, false);
  assert.equal(win.localStorage.getItem('lotus-explorer-block-strip'), 'on');
  const card = strip.querySelector('.block-strip-card');
  assert.ok(card.classList.contains('is-latest'));
  assert.match(card.textContent, /#42/);
  assert.match(card.textContent, /5 txs/);
  assert.match(card.textContent, /2\.0 kB/);
  assert.match(card.textContent, /260 XPI/);

  // Second render respects saved preference
  const [bar2, strip2] = recentBlockActivity([withReward]);
  assert.equal(bar2.querySelector('.block-strip-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(strip2.hidden, false);
});
