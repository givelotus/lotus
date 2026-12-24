// Synthetic contract fixtures only: never exposed through server.mjs or Client.
import {test} from 'node:test';import assert from 'node:assert/strict';import {Window} from 'happy-dom';
const h='12'.repeat(32),x='34'.repeat(32),token='56'.repeat(32),root='78'.repeat(32);
const location={block_id:h,height:'0',tx_index:'0'};
const block={block_id:h,prev_id:'00'.repeat(32),height:'0',time:'1',size:'134',tx_count:'1',status:'confirmed',confirmations:'1'};
const tx={txid:h,txhash:x,location,status:'confirmed',confirmations:'1',input_count:'1',output_count:'1',wire_size:'2',lock:'0',core_available:true,witness_available:true,wire_available:true,finality:'unknown',accounting:{availability:'unknown'}};
const fullLocation={...location,txid:h,txhash:x};
const output={txid:h,out_idx:'0',flags:'1',value:'4611686018427387904',has_token:true,token_id:token,is_burn:false,branches:[root],paths:[['0']],creation:fullLocation,spend:null};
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

test('inputCard renders non-null coinbase parent_block_selector as a link and null hash as plain text',async()=>{
 const win=new Window({url:'http://127.0.0.1:9000/'});
 globalThis.document=win.document;
 const {inputCard,node}=await import('../dist/records.js');
 const nullCoinbase={input_index:'0',flags:'2',kind:'coinbase',prev_txid:'00'.repeat(32),prev_index:'0',sequence:'4294967295',path_index:null,witness_count:'0',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'not_applicable'}};
 const nullCard=inputCard(nullCoinbase,node('div'),node('div'));
 assert.equal(nullCard.querySelector('a[href^="#/blocks/"]'),null);
 assert.match(nullCard.textContent,/None \(coinbase\)/);

 const linkedCoinbase={...nullCoinbase,prev_txid:h};
 const linkedCard=inputCard(linkedCoinbase,node('div'),node('div'));
 const parentLink=linkedCard.querySelector('a[href="#/blocks/'+h+'"]');
 assert.ok(parentLink);
 assert.equal(parentLink.textContent,h);
 win.happyDOM.abort();
});

test('block and transaction overviews reflect the published block finalization', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.document = win.document;
  const {blockSummary, transactionSummary} = await import('../dist/records.js');
  for (const [finality, blockStatus, expectedBadge] of [
    ['unknown', 'Unknown', 'Confirmed · 20 blocks'],
    ['finalized', 'Yes', 'Finalized'],
  ]) {
    const [statusBar] = transactionSummary(
      {...tx, confirmations: '20', finality}, win.document.createElement('pre'),
    );
    assert.match(statusBar.textContent, new RegExp(expectedBadge));
    assert.match(statusBar.textContent, /Included in block 0/);

    const [summary] = blockSummary({...block, confirmations: '20', finality});
    const label = [...summary.querySelectorAll('dt')].find(label => label.textContent === 'Block finalized');
    assert.equal(label?.nextElementSibling?.textContent, blockStatus);
  }
});

test('the genesis block summary names its outputs and reports no reward', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const {blockSummary, recentBlockActivity} = await import('../dist/records.js');
  const totals = {spent_atoms: '0', reward_atoms: null, genesis_output_atoms: '100000000', sent_atoms: '0', burned_atoms: '0'};
  const [summary] = blockSummary({...block, height: '0', confirmations: '15', totals});
  const labels = [...summary.querySelectorAll('dt')].map(dt => dt.textContent);
  assert.ok(labels.includes('Genesis outputs'));
  assert.ok(!labels.includes('Block reward'));
  assert.equal(summary.querySelectorAll('dd')[labels.indexOf('Genesis outputs')].textContent, '100000000');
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

test('flow cards render Coinbase, Token, Burn, Contract badges and inline copy feedback', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const {inputCard, outputCard, node} = await import('../dist/records.js');

  const coinbase = {input_index:'0',flags:'2',kind:'coinbase',prev_txid:'00'.repeat(32),prev_index:'4294967295',sequence:'4294967295',path_index:null,witness_count:'0',coinbase_data:{present:false,wire_ref:null},resolved_coin:{availability:'not_applicable'}};
  const cbCard = inputCard(coinbase, node('div'), node('div'), '7');
  assert.equal(cbCard.querySelector('.tx-badge-coinbase')?.textContent, 'Coinbase');

  const burnContractOut = {
    ...output,
    is_burn: true,
    has_token: true,
    branches: [root, h],
    paths: [['0', '1']],
  };
  const outCard = outputCard(burnContractOut, node('div'));
  assert.equal(outCard.querySelector('.tx-badge-burn')?.textContent, 'Burn');
  assert.equal(outCard.querySelector('.tx-badge-token')?.textContent, 'Token');
  assert.equal(outCard.querySelector('.tx-badge-contract')?.textContent, 'Contract');
  assert.equal(outCard.querySelector('.flow-card-amount')?.textContent, '4611686018427387904 asset units');
  const branchLinks = [...outCard.querySelectorAll('a[href^="/branches?root="]')];
  assert.deepEqual(branchLinks.map(a => a.getAttribute('href')), ['/branches?root=' + root, '/branches?root=' + h]);
  assert.deepEqual(branchLinks.map(a => a.textContent), [root, h]);

  const copyBtn = outCard.querySelector('.copy-btn');
  assert.ok(copyBtn);
  copyBtn.click();
  assert.equal(copyBtn.dataset.copied, 'true');
});

test('read-only inputs render Read badge and referenced output in inputCard and inline accordion', async t => {
  const win = new Window({url: 'http://127.0.0.1:9000/'});
  t.after(() => win.happyDOM.abort());
  globalThis.window = win;
  globalThis.document = win.document;
  const {inputCard, renderInlineTxAccordion, node} = await import('../dist/records.js');

  const readInput = {
    input_index: '1',
    flags: '7',
    kind: 'read',
    prev_txid: h,
    prev_index: '2',
    sequence: '4294967295',
    path_index: null,
    witness_count: '0',
    coinbase_data: {present: false, wire_ref: null},
    resolved_coin: {availability: 'not_applicable'},
  };
  const witnessBtn = node('button', 'Witnesses: input 1');
  const card = inputCard(readInput, node('div'), witnessBtn, '42');
  assert.match(card.querySelector('h4')?.textContent ?? '', /Input 1 · Reads a coin \(not spent\)/);
  assert.equal(card.querySelector('.tx-badge-read')?.textContent, 'Read');
  assert.equal(card.querySelector('.tx-badge-coinbase'), null);
  assert.doesNotMatch(card.textContent, /Coinbase|Block reward|Public witnesses/);
  assert.equal(card.querySelector('.flow-card-amount'), null);
  assert.equal(card.contains(witnessBtn), false);
  const outpointLink = card.querySelector('a[href="#/outputs/' + h + '/2"]');
  assert.ok(outpointLink);
  assert.equal(outpointLink.textContent, h + ':2');
  assert.match(card.textContent, /Referenced output/);

  const spendInput = {
    input_index: '0',
    flags: '1',
    kind: 'spend',
    prev_txid: x,
    prev_index: '0',
    sequence: '0',
    path_index: '0',
    witness_count: '1',
    coinbase_data: {present: false, wire_ref: null},
    resolved_coin: {availability: 'complete', output: {...output, txid: x, out_idx: '0', has_token: false, value: '1000000'}},
  };
  const [grid] = renderInlineTxAccordion(tx, [spendInput, readInput], [output]);
  const items = [...grid.querySelectorAll('.tx-accordion-col:first-child .tx-accordion-list li')];
  assert.equal(items.length, 2);
  assert.equal(items[0].querySelector('.tx-badge-read'), null);
  assert.ok(items[0].querySelector('a[href="#/outputs/' + x + '/0"]'));
  assert.equal(items[1].querySelector('.tx-badge-read')?.textContent, 'Read');
  assert.equal(items[1].querySelector('.tx-badge-coinbase'), null);
  assert.doesNotMatch(items[1].textContent, /Coinbase|Block reward/);
  assert.ok(items[1].querySelector('a[href="#/outputs/' + h + '/2"]'));
});
