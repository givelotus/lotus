import waiting from '../fixtures/waiting-tx.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h as render } from 'vue';
import RecordMount from '~/components/RecordMount.vue';
import ExplorerSearch from '~/components/ExplorerSearch.vue';
import BlockPage from '~/pages/block/[id].vue';
import BlocksPage from '~/pages/blocks.vue';
import HomePage from '~/pages/index.vue';
import OutputPage from '~/pages/output/[txid]/[outIdx].vue';
import TxPage from '~/pages/tx/[txid].vue';
import StatusPage from '~/pages/status.vue';
import { connect, resetExplorerForTests, useExplorer } from '~/composables/useExplorer';
import { rootAddress } from '~~/src/address-codec';
import { nativeHrp } from '~~/src/network-base';
import { mountPage } from './mount-page';

const h = '12'.repeat(32);
const coinbaseId = '90'.repeat(32);
const evil = '<img src=x onerror=alert(2)>';
const shop = 'https://example.com/a?b=1#c';
const poster = evil + '\n\t' + shop + '.';
const messageHex = '6c6f7475733a76616e6974793a763100' + Buffer.from(poster).toString('hex');
const location = { block_id: h, height: '0', tx_index: '0' };
const block = { block_id: h, prev_id: '00'.repeat(32), height: '0', time: '1', size: '134', tx_count: '1', status: 'confirmed', confirmations: '1' };
const tx = { txid: coinbaseId, txhash: '34'.repeat(32), location, status: 'confirmed', confirmations: '1', input_count: '1', output_count: '1', wire_size: '150', lock: '0', finality: 'unknown' };
const page = (items: unknown[], next: string | null = null) => ({ items, next_cursor: next, exhausted: next === null });
const env = (data: unknown) => ({
  api_version: '1', snapshot_token: 'test-snapshot',
  snapshot: { chain_id: h, genesis: h, profile_id: h, tip: h, height: '0', service_epoch: 'synthetic-epoch', generation: '1' },
  coverage: { from_height: '0', through_height: '0', complete: true, scope: 'canonical_confirmed' },
  data,
});

const safeLink = { href: shop, rel: 'noopener noreferrer nofollow ugc', target: '_blank', dir: 'ltr' };

function routerFor(path: string) {
  const Blank = defineComponent({ render: () => render('div') });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Blank },
      { path: '/blocks', component: BlocksPage },
      { path: '/network', component: HomePage },
      { path: '/block/:id', component: BlockPage },
      { path: '/tx/:txid', component: TxPage },
      { path: '/output/:txid/:outIdx', component: OutputPage },
      { path: '/:rest(.*)*', component: Blank },
    ],
  });
  void router.push(path);
  return router;
}

async function settle() {
  for (let i = 0; i < 20; i++) await flushPromises();
}

beforeEach(() => {
  resetExplorerForTests();
  connect('http://127.0.0.1:9000', false);
});
afterEach(() => vi.unstubAllGlobals());

describe('untrusted chain data is rendered as text', () => {
  it('RecordMount hosts renderer nodes', async () => {
    const p = document.createElement('p');
    p.textContent = evil;
    const wrapper = mount(RecordMount, { props: { nodes: [p] } });
    await flushPromises();
    expect(wrapper.find('.explorer-records p').text()).toBe(evil);
    expect(wrapper.find('img').exists()).toBe(false);
  });
});

describe('block page', () => {
  it('renders the overview, transactions and the miner message without HTML parsing', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = new URL(url).pathname.replace('/api/v1/explorer', '');
      calls.push(path + new URL(url).search);
      if (path === '/blocks/by-height/0') return Response.json(env({ ...block, header_wire: '00'.repeat(134), body_availability: 'complete', finality: 'unknown', header: { prev_id: block.prev_id, tx_root: h, state_root: h, bits: '486604799', time: block.time, nonce: '0', version: '0', size: block.size, height: block.height },
        totals: { spent_atoms: '0', reward_atoms: null, genesis_output_atoms: '100000000', sent_atoms: '0', burned_atoms: '0' } }));
      if (path === '/blocks/' + h + '/transactions') return Response.json(env(page([tx])));
      if (path === '/transactions/by-id/' + coinbaseId + '/inputs') {
        return Response.json(env(page([{ input_index: '0', flags: '2', kind: 'coinbase', prev_txid: '00'.repeat(32), prev_index: '4294967295', sequence: '0', path_index: null, witness_count: '0',
          coinbase_data: { present: true, wire_ref: { offset: '59', length: String(messageHex.length / 2) } }, resolved_coin: { availability: 'not_applicable' } }])));
      }
      if (path === '/transactions/by-id/' + coinbaseId + '/wire') {
        return Response.json(env({ txid: coinbaseId, txhash: tx.txhash, total_bytes: '150', offset: '59', bytes_hex: messageHex, next_offset: String(59 + messageHex.length / 2) }));
      }
      throw new Error('Unexpected route ' + path);
    }));
    const router = routerFor('/block/0');
    await router.isReady();
    const wrapper = mountPage(BlockPage, { global: { plugins: [router] } });
    await settle();
    expect(useExplorer().state.notice).toBeNull();
    expect(wrapper.find('[data-testid="block-hero"]').text()).toContain('#0');
    const message = wrapper.find('[data-testid="miner-message"] bdi');
    expect(message.element.textContent).toBe(poster);
    expect(message.findAll('a').map(a => a.attributes())).toEqual([safeLink]);
    expect(wrapper.find('img').exists()).toBe(false);
    const facts = Object.fromEntries(wrapper.findAll('[data-testid="block-hero"] .fact').map(f => [f.find('dt').text(), f.find('dd').text()]));
    expect(facts).toMatchObject({ Time: '1970-01-01 00:00:01 UTC' + facts.Time!.slice(23), Confirmations: '1', Transactions: '1', Size: '134 B', 'Genesis outputs': '100 XPI', Difficulty: '1' });
    expect(Object.keys(facts)).not.toContain('Block reward');
    // Nothing that says nothing, such as a zero amount or an unknown status, and the rest is one link away.
    expect(Object.keys(facts)).toEqual(['Time', 'Confirmations', 'Transactions', 'Size', 'Genesis outputs', 'Difficulty', 'Version', 'Bits', 'Nonce', 'Block ID', 'Transaction root', 'State root', 'Header bytes']);
    expect(wrapper.text()).not.toMatch(/unknown/i);
    expect(wrapper.findAll('.raw-data a').map(a => a.attributes('href'))).toEqual([
      'http://127.0.0.1:9000/api/v1/explorer/blocks/' + h, 'http://127.0.0.1:9000/api/v1/explorer/blocks/' + h + '/transactions']);
    expect(wrapper.text().match(/Confirmations/g)).toHaveLength(1);
    expect(calls.some(call => call.startsWith('/blocks/' + h + '/transactions'))).toBe(true);
    wrapper.unmount();
  });

  it('rejects malformed block identifiers without fetching', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const router = routerFor('/block/not-a-block');
    await router.isReady();
    mountPage(BlockPage, { global: { plugins: [router] } });
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    expect(useExplorer().state.notice?.message).toBe('Enter a block height or a 64-character block ID.');
  });

  it('reports a missing block', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(
      { api_version: '1', error: { code: 'not_in_covered_chain', meaning: 'Not found' }, snapshot: env({}).snapshot, coverage: env({}).coverage },
      { status: 404 })));
    const router = routerFor('/block/' + h);
    await router.isReady();
    mountPage(BlockPage, { global: { plugins: [router] } });
    await settle();
    expect(useExplorer().state.notice).toMatchObject({ message: 'No matching record was found in the indexed blocks.', error: true });
  });
});

describe('blocks page', () => {
  it('lists blocks in LotusTable and pages with the cursor', async () => {
    const second = { ...block, block_id: 'ab'.repeat(32), height: '1' };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url);
      if (u.searchParams.get('cursor') === 'c1') return Response.json(env(page([block])));
      return Response.json(env(page([second], 'c1')));
    }));
    const router = routerFor('/blocks');
    await router.isReady();
    const wrapper = mountPage(BlocksPage, { global: { plugins: [router] } });
    await settle();
    expect(wrapper.findAll('tbody tr')).toHaveLength(1);
    expect(wrapper.find('tbody a').attributes('href')).toBe('/block/' + second.block_id);
    await wrapper.find('[data-next-page]').trigger('click');
    await settle();
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.find('[data-next-page]').exists()).toBe(false);
  });
});

describe('network overview', () => {
  it('shows the at-a-glance tiles, per-block charts and rewards in the latest blocks', async () => {
    const now = Math.floor(Date.now() / 1000);
    // Seven blocks hours apart, newest first.
    const items = [0, 1, 2, 3, 4, 5, 6].map(i => ({ ...block, block_id: (10 + i).toString(16).padStart(64, '0'), height: String(i), time: String(now - 1380 - (6 - i) * 14_000), tx_count: i === 4 ? '2' : '1', size: '1659' })).reverse();
    const stats = { observed_at: '2026-12-23T16:00:00Z', window_blocks: '7', difficulty: '235789.028533930082167339', hashrate_hs: '90089812859', avg_block_interval_secs: '14000.00',
      supply: { circulating_atoms: null, cumulative_burned_atoms: null, gross_issuance_atoms: null, annualized_inflation_pct: null },
      rewards: { total_subsidy_atoms: null, miner_atoms: null, staker_atoms: null, treasury_atoms: null, burned_fees_atoms: null, coinbase_payout_atoms: '11814330480702' },
      accounting: { scope: 'bounded_native_window', reason: 'x' }, activity: { non_coinbase_tx_count: '1' }, mempool: { tx_count: '2', bytes: '500', min_fee_per_kb_atoms: null }, mining_pool: null };
    const hour = 3_600_000;
    const routes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url);
      const path = u.pathname.replace('/api/v1/explorer', '');
      routes.push(path);
      if (path === '/blocks') return Response.json(env(page(items)));
      if (path.startsWith('/blocks/')) {
        const b = items.find(item => path.endsWith(String(item.block_id)))!;
        return Response.json(env({ ...b, header_wire: '00'.repeat(134), body_availability: 'complete', finality: 'unknown',
          header: { prev_id: b.prev_id, tx_root: h, state_root: h, bits: '440870661', time: b.time, nonce: '1', version: '2', size: b.size, height: b.height },
          totals: b.height === '0' ? { spent_atoms: '0', reward_atoms: null, genesis_output_atoms: '100000000', sent_atoms: '0', burned_atoms: '0' }
            : { spent_atoms: '0', reward_atoms: '11814330480702', sent_atoms: '0', burned_atoms: '0' } }));
      }
      if (path === '/stats') return Response.json(env(stats));
      if (path === '/stats/history') {
        const from = Date.parse(u.searchParams.get('from')!), to = Date.parse(u.searchParams.get('to')!);
        const rows = [{ bucket_start: new Date(to - 2 * hour).toISOString().replace('.000Z', 'Z'), from_height: '5', through_height: '6', block_count: '2', avg_difficulty: null, hashrate_hs: null,
          non_coinbase_tx_count: '1', issuance_atoms: null, burned_atoms: null, cumulative_issuance_atoms: null, cumulative_burned_atoms: null, provisional: false }];
        const iso = (t: number) => new Date(t).toISOString().replace('.000Z', 'Z');
        return Response.json(env({ ...page(rows), interval: '1h', mode: 'revised', dataset_revision: 'd', history_revision: 'h',
          history_coverage: { scope: 'canonical_confirmed', from: iso(from), to: iso(to), complete: false, reason: 'recent_window' } }));
      }
      return Response.json({ api_version: '1', error: { code: 'index_unavailable', meaning: 'Unavailable' }, snapshot: null, coverage: null }, { status: 503 });
    }));
    const router = routerFor('/network');
    await router.isReady();
    const wrapper = mountPage(HomePage, { global: { plugins: [router] } });
    for (let i = 0; i < 100 && !wrapper.find('.block-charts').exists(); i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
      await settle();
    }
    expect(useExplorer().state.notice).toBeNull();
    const tiles = Object.fromEntries(wrapper.findAll('.stat-tile').map(t => [t.find('.stat-tile__label').text(), t.find('.stat-tile__value').text() + ' | ' + t.find('.stat-tile__detail').text()]));
    expect(tiles).toMatchObject({
      'Height': '6 | last block 23m ago',
      'Block time': '3h 53m | 2 blocks in 24 h',
      'Estimated hashrate': '90.09 GH/s | last 24 h',
      'Difficulty': '235,800 | ',
      'Transactions in 24 h': '1 | excl. block rewards',
      'Mempool': '2 txs | 500 B',
    });
    expect(wrapper.findAll('.stat-tile a').map(a => a.attributes('href'))).toEqual([
      '/stats?metric=height&range=7d', '/block/' + items[0]!.block_id, '/stats?metric=interval&range=7d',
      '/stats?metric=hashrate&range=7d', '/stats?metric=difficulty&range=7d', '/live', '/stats?metric=transactions&range=24h',
    ]);
    const cardTitles = wrapper.findAll('.analytics-card-title').map(t => t.text());
    for (const title of ['Indexed height', 'Latest block', 'Estimated hashrate', 'Difficulty', 'Average block interval']) expect(cardTitles).not.toContain(title);
    expect(cardTitles).not.toContain('Transactions in latest 7 blocks');
    expect(wrapper.findAll('.block-charts section').map(s => s.attributes('aria-label'))).toEqual(['Block time', 'Transactions per block']);
    expect(wrapper.findAll('.block-charts rect.analytics-bar')).toHaveLength(6 + 7);
    expect(routes.filter(r => r === '/blocks')).toHaveLength(1);
    expect(routes.filter(r => r.startsWith('/blocks/'))).toHaveLength(7);
    expect(wrapper.findAll('[data-reward-for]').map(c => c.text())).toEqual([...Array(6).fill('11.81M XPI'), 'Genesis']);
    wrapper.unmount();
  });
});

describe('search bar', () => {
  it('detects the input kind and routes submissions', async () => {
    const router = routerFor('/');
    await router.isReady();
    const wrapper = mount(ExplorerSearch, { global: { plugins: [router] }, attachTo: document.body });
    const input = wrapper.find('input');
    await input.setValue('1234');
    expect(wrapper.find('[data-testid="explorer-search-detect"]').text()).toBe('Block height');
    await wrapper.find('form').trigger('submit');
    await settle();
    expect(router.currentRoute.value.fullPath).toBe('/block/1234');
    await input.setValue('EE'.repeat(32));
    expect(wrapper.find('[data-testid="explorer-search-detect"]').text()).toBe('Tx / Block');
    await wrapper.find('form').trigger('submit');
    await settle();
    expect(router.currentRoute.value.fullPath).toBe('/tx/' + 'ee'.repeat(32) + '?auto=1');
    await input.setValue('not a thing');
    await wrapper.find('form').trigger('submit');
    await settle();
    expect(wrapper.text()).toContain('Enter a transaction ID, block height, receiving address, or transaction output.');
    await input.setValue("' OR '1'='1:1; DROP TABLE blocks;--");
    expect(wrapper.find('[data-testid="explorer-search-detect"]').exists()).toBe(false);
    await wrapper.find('form').trigger('submit');
    await settle();
    expect(wrapper.text()).toContain('Enter a transaction ID, block height, receiving address, or transaction output.');
    wrapper.unmount();
  });
});

describe('output page & auto hash search fallback', () => {
  it('renders an output at /output/:txid/:outIdx and rejects invalid outpoints', async () => {
    const outRecord = {
      txid: h, out_idx: '0', flags: '0', value: '5000000', has_token: false, token_id: '00'.repeat(32),
      is_burn: false, branches: ['aa'.repeat(32)], paths: [['0']],
      creation: { ...location, txid: h, txhash: tx.txhash }, spend: null,
    };
    const fetchMock = vi.fn(async (url: string) => {
      const path = new URL(url).pathname.replace('/api/v1/explorer', '');
      if (path === '/outputs/' + h + '/0') return Response.json(env(outRecord));
      throw new Error('Unexpected route ' + path);
    });
    vi.stubGlobal('fetch', fetchMock);
    const router = routerFor('/output/' + h + '/0');
    await router.isReady();
    const wrapper = mountPage(OutputPage, { global: { plugins: [router] } });
    await settle();
    expect(useExplorer().state.notice).toBeNull();
    expect(wrapper.text()).toContain('5 XPI');
    expect(wrapper.find('a[href="/tx/' + h + '"]').exists()).toBe(true);
    expect(wrapper.findAll('dt').map(dt => dt.text())).toEqual(['Amount', 'Output', 'Created in block', 'Transaction', 'Address', 'Branch root', 'Wire hash']);
    expect(wrapper.find('.raw-data a').attributes('href')).toBe('http://127.0.0.1:9000/api/v1/explorer/outputs/' + h + '/0');
    wrapper.unmount();

    fetchMock.mockClear();
    const badRouter = routerFor('/output/not-a-txid/99999999999');
    await badRouter.isReady();
    const badWrapper = mountPage(OutputPage, { global: { plugins: [badRouter] } });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(badWrapper.find('a').exists()).toBe(false);
    expect(useExplorer().state.notice?.message).toBe('Enter the transaction ID, a colon, and the output number.');
    badWrapper.unmount();
  });

  it('shows the script that can spend the genesis output of Satoshi\'s coins', async () => {
    const script = '41' + '04'.repeat(65) + 'ac';
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(env({
      txid: h, out_idx: '0', flags: '0', value: '50000000', has_token: false, has_state: false, token_id: '00'.repeat(32), state_root: '00'.repeat(32),
      is_burn: false, is_legacy: true, legacy_script: script, branches: [], paths: [], creation: { ...location, txid: h, txhash: tx.txhash }, spend: null,
    }))));
    const router = routerFor('/output/' + h + '/0');
    await router.isReady();
    const wrapper = mountPage(OutputPage, { global: { plugins: [router] } });
    await settle();
    expect(useExplorer().state.notice).toBeNull();
    expect(wrapper.findAll('.fact').find(f => f.find('dt').text() === 'Spending script')?.find('code').text()).toBe(script);
    wrapper.unmount();
  });

  it('auto=1 falls back to /block/:id on 404 and preserves 503 retry when block lookup is unavailable', async () => {
    let blockUnavailable = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = new URL(url).pathname.replace('/api/v1/explorer', '');
      if (path === '/transactions/by-id/' + h) {
        return Response.json(
          { api_version: '1', error: { code: 'not_in_covered_chain', meaning: 'Not found' }, snapshot: env({}).snapshot, coverage: env({}).coverage },
          { status: 404 });
      }
      if (path === '/transactions/by-id/' + h + '/pending') {
        return new Response(null, { status: 404 });
      }
      if (path === '/blocks/' + h) {
        if (blockUnavailable) {
          return Response.json(
            { api_version: '1', error: { code: 'index_unavailable', meaning: 'Unavailable' }, snapshot: null, coverage: null },
            { status: 503 });
        }
        return Response.json(env({ ...block, header_wire: '00'.repeat(134), body_availability: 'complete', finality: 'unknown',
          header: { prev_id: block.prev_id, tx_root: h, state_root: h, bits: '0', time: block.time, nonce: '0', version: '0', size: block.size, height: block.height } }));
      }
      throw new Error('Unexpected route ' + path);
    }));

    const router = routerFor('/tx/' + h + '?auto=1');
    await router.isReady();
    const wrapper = mountPage(TxPage, { global: { plugins: [router] } });
    await settle();
    expect(router.currentRoute.value.fullPath).toBe('/block/' + h);
    wrapper.unmount();

    blockUnavailable = true;
    const router503 = routerFor('/tx/' + h + '?auto=1');
    await router503.isReady();
    const wrapper503 = mountPage(TxPage, { global: { plugins: [router503] } });
    await new Promise(resolve => setTimeout(resolve, 1200));
    await settle();
    expect(useExplorer().state.notice?.message).toBe('The explorer is temporarily unavailable.');
    expect(typeof useExplorer().state.notice?.retry).toBe('function');
    wrapper503.unmount();
  });
});

describe('transaction page', () => {
  it.each([
    ['In the beginning was the Logos', []],
    ['Hoodies\n\t' + shop + '.', [safeLink]],
  ])('shows coinbase data as text and hex, read from the coinbase wire range: %j', async (text, links) => {
    const data = '04ffff001d0104' + (text.length).toString(16) + Buffer.from(text).toString('hex') + '20' + '0a'.repeat(32);
    const detail = { ...tx, wire_size: String(59 + data.length / 2 + 45), accounting: { availability: 'unknown' }, core_available: true, wire_available: true, witness_available: true };
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url);
      const path = u.pathname.replace('/api/v1/explorer', '');
      calls.push(path + u.search);
      if (path === '/transactions/by-id/' + coinbaseId) return Response.json(env(detail));
      if (path === '/transactions/by-id/' + coinbaseId + '/inputs') {
        return Response.json(env(page([{ input_index: '0', flags: '2', kind: 'coinbase', prev_txid: '00'.repeat(32), prev_index: '0', sequence: '4294967295', path_index: null, witness_count: '0',
          coinbase_data: { present: true, wire_ref: { offset: '59', length: String(data.length / 2) } }, resolved_coin: { availability: 'not_applicable' } }])));
      }
      if (path === '/transactions/by-id/' + coinbaseId + '/outputs') {
        return Response.json(env(page([{ txid: coinbaseId, out_idx: '0', value: '50000000', flags: '0', has_state: false, has_token: false, is_burn: false, paths: [['0']], branches: ['ab'.repeat(32)],
          spend: null, state_root: '00'.repeat(32), token_id: '00'.repeat(32), tx_status: 'confirmed', expiry_height: '21024000', creation: { block_id: h, height: '0', tx_index: '0', txid: coinbaseId, txhash: tx.txhash } }])));
      }
      if (path === '/blocks/' + h) return Response.json(env({ ...block, header_wire: '00'.repeat(134), body_availability: 'complete', finality: 'unknown', header: { prev_id: block.prev_id, tx_root: h, state_root: h, bits: '0', time: block.time, nonce: '0', version: '0', size: block.size, height: block.height } }));
      if (path === '/transactions/by-id/' + coinbaseId + '/wire') {
        return Response.json(env({ txid: coinbaseId, txhash: tx.txhash, total_bytes: detail.wire_size, offset: '59', bytes_hex: data, next_offset: String(59 + data.length / 2) }));
      }
      throw new Error('Unexpected route ' + path);
    }));
    const router = routerFor('/tx/' + coinbaseId);
    await router.isReady();
    const wrapper = mountPage(TxPage, { global: { plugins: [router] } });
    await settle();
    expect(useExplorer().state.notice).toBeNull();
    const message = wrapper.find('[data-testid="tx-hero"] .coinbase-data-text');
    expect(message.element.textContent).toBe(text);
    expect(wrapper.findAll('.coinbase-data-text')).toHaveLength(1);
    expect(message.findAll('a').map(a => a.attributes())).toEqual(links);
    const facts = Object.fromEntries(wrapper.findAll('[data-testid="tx-hero"] .fact').map(f => [f.find('dt').text(), f.find('dd').text()]));
    expect(facts).toMatchObject({ Block: '#0', Inputs: '1', Outputs: '1', 'Output total': '50 XPI', Fee: 'Coinbase', Size: detail.wire_size + ' B' });
    expect(facts.Time).toContain('1970-01-01 00:00:01 UTC');
    expect(wrapper.find('[data-testid="tx-outputs"]').text()).toContain('50 XPI');
    expect(wrapper.find('[data-testid="tx-outputs"]').text()).not.toContain('Standard pay');
    const paid = rootAddress('ab'.repeat(32), nativeHrp());
    expect(paid).toMatch(/^t?xpi1q/);
    expect(wrapper.find('[data-testid="tx-outputs"] a[href="/address/' + paid + '"]').text()).toBe(paid);
    expect(wrapper.find('[data-testid="tx-inputs"]').text()).toContain('Genesis');
    expect(wrapper.find('[data-testid="tx-inputs"]').text()).toContain(data);
    expect(calls.some(call => call.startsWith('/transactions/by-id/' + coinbaseId + '/wire?offset=59&length=' + data.length / 2))).toBe(true);
    wrapper.unmount();
  });
});

describe('waiting transaction', () => {
  const id = waiting[''].txid;
  const base = '/transactions/by-id/' + id;
  const spent = waiting['/inputs'].data.items[0]!;
  const other = '5e'.repeat(32);
  type State = 'waiting' | 'frozen' | 'mined' | 'gone' | 'replaced';
  let state: State;
  let calls: string[];
  let source: { onopen?: () => void; onmessage?: (event: { data: string }) => void; readyState: number; close(): void } | undefined;
  const missing = () => Response.json({ api_version: '1', error: { code: 'not_in_covered_chain', meaning: 'Not found' }, snapshot: env({}).snapshot, coverage: env({}).coverage }, { status: 404 });
  const creation = { block_id: h, height: '0', tx_index: '1', txid: id, txhash: tx.txhash };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    state = 'waiting';
    calls = [];
    source = undefined;
    vi.stubGlobal('EventSource', function () { return source = { readyState: 1, close() {} }; });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = new URL(url).pathname.replace('/api/v1/explorer', '');
      calls.push(path);
      if (path.startsWith(base + '/pending')) {
        if (state !== 'waiting' && state !== 'frozen') return new Response(null, { status: 404 });
        const reply = structuredClone(waiting[path.slice((base + '/pending').length) as keyof typeof waiting]);
        if (state === 'frozen') reply.tx_status = 'frozen';
        return Response.json(reply);
      }
      if (path.startsWith(base) && state !== 'mined') return missing();
      if (path === base) return Response.json(env({ ...tx, txid: id, location: { ...location, tx_index: '1' }, input_count: '1', output_count: '3', wire_size: '332', accounting: { availability: 'unknown' }, core_available: true, wire_available: true, witness_available: true, totals: waiting[''].data.totals }));
      if (path === base + '/inputs') return Response.json(env({ ...waiting['/inputs'].data, items: [{ ...spent, resolved_coin: { ...spent.resolved_coin, output: { ...spent.resolved_coin.output, creation: { ...creation, txid: spent.prev_txid } } } }] }));
      if (path === base + '/outputs') return Response.json(env({ ...waiting['/outputs'].data, items: waiting['/outputs'].data.items.map(o => ({ ...o, unconfirmed_spend: undefined, tx_status: 'confirmed', expiry_height: '21024000', creation })) }));
      if (path === '/blocks/' + h) return Response.json(env({ ...block, header_wire: '00'.repeat(134), body_availability: 'complete', finality: 'unknown', header: { prev_id: block.prev_id, tx_root: h, state_root: h, bits: '0', time: block.time, nonce: '0', version: '0', size: block.size, height: block.height } }));
      if (path === '/outputs/' + spent.prev_txid + '/' + spent.prev_index) {
        return Response.json(env({ ...spent.resolved_coin.output, spend: null, tx_status: 'confirmed', expiry_height: '21024000', creation: { ...creation, txid: spent.prev_txid },
          ...(state === 'replaced' && { unconfirmed_spend: { txid: other, input_index: '0', tx_status: 'unconfirmed' } }) }));
      }
      return missing();
    }));
  });
  afterEach(() => vi.useRealTimers());

  async function open(path = '/tx/' + id) {
    const router = routerFor(path);
    await router.isReady();
    const wrapper = mountPage(path.startsWith('/tx/') ? TxPage : OutputPage, { global: { plugins: [router] } });
    await settle();
    return wrapper;
  }
  type Page = Awaited<ReturnType<typeof open>>;
  const facts = (wrapper: Page) => Object.fromEntries(wrapper.findAll('[data-testid="tx-hero"] .fact').map(f => [f.find('dt').text(), f.find('dd').text()]));
  const status = (wrapper: Page) => wrapper.find('[data-testid="tx-status"]').text();
  const announce = async (event: object) => {
    source!.onmessage!({ data: JSON.stringify(event) });
    for (let i = 0; i < 4; i++) { await settle(); await vi.advanceTimersByTimeAsync(8000); }
    await settle();
  };

  it('shows who pays whom, how much, the fee and when it was first seen', async () => {
    const wrapper = await open();
    expect(useExplorer().state.notice).toBeNull();
    expect(status(wrapper)).toBe('Waiting for a block');
    expect(facts(wrapper)).toMatchObject({ Block: 'None yet', Inputs: '1', Outputs: '3', 'Output total': '9,999.949946 XPI', Fee: '0.050054 XPI', Size: '332 B' });
    expect(facts(wrapper)['First seen']).toContain('2026-12-29 09:08:18 UTC');
    expect(facts(wrapper)['Fee rate']).toContain('150,765');
    const from = rootAddress(spent.resolved_coin.output.branches[0]!, nativeHrp());
    const inputTable = wrapper.find('[data-testid="tx-inputs"]');
    expect(inputTable.find('a[href="/address/' + from + '"]').exists()).toBe(true);
    expect(inputTable.text()).toContain('10,000 XPI');
    expect(wrapper.find('a[href="/output/' + spent.prev_txid + '/' + spent.prev_index + '"]').exists()).toBe(true);
    const outputs = wrapper.find('[data-testid="tx-outputs"]');
    expect(outputs.findAll('a[href^="/address/"]')).toHaveLength(3);
    expect(outputs.text()).toContain('306 XPI');
    expect(wrapper.html()).toContain(waiting['/outputs'].data.items[1]!.unconfirmed_spend!.txid);
    expect(wrapper.text()).toContain('Show raw data');
    expect(wrapper.text()).not.toMatch(/undefined|null/);
    wrapper.unmount();
  });

  it('loads long raw data in parts, with one button for the next part', async () => {
    const reply = fetch;
    const size = 70_000;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      const answer = await reply(input);
      if (url.pathname.endsWith('/pending')) {
        const page = await answer.json();
        page.data.wire_size = String(size);
        return Response.json(page);
      }
      if (!url.pathname.endsWith('/pending/wire')) return answer;
      const page = await answer.json();
      const offset = Number(url.searchParams.get('offset'));
      const end = Math.min(offset + Number(url.searchParams.get('length')), size);
      Object.assign(page.data, { offset: String(offset), total_bytes: String(size), bytes_hex: '00'.repeat(end - offset), next_offset: end < size ? String(end) : null });
      return Response.json(page);
    }));
    const wrapper = await open();
    const buttons = () => wrapper.findAll('button').filter(b => b.text() === 'Show more raw data');
    await wrapper.findAll('button').find(b => b.text() === 'Show raw data')!.trigger('click');
    await settle();
    for (const at of [32_768, 65_536]) {
      expect(buttons()).toHaveLength(1);
      buttons()[0]!.element.click();
      await settle();
      expect(wrapper.text()).toContain('Raw data, from byte ' + at);
    }
    expect(buttons()).toHaveLength(0);
    wrapper.unmount();
  });

  it('says when Snowstorm froze it, then becomes the confirmed page by itself', async () => {
    const wrapper = await open();
    state = 'frozen';
    await announce({ kind: 'status', txid: id, status: 'frozen' });
    expect(status(wrapper)).toContain('Waiting for a block');
    expect(status(wrapper)).toContain('Frozen by Snowstorm');
    state = 'mined';
    await announce({ kind: 'status', txid: id, status: 'confirmed' });
    expect(facts(wrapper)).toMatchObject({ Block: '#0', Outputs: '3', Fee: '0.050054 XPI', Size: '332 B' });
    expect(status(wrapper)).not.toContain('Waiting');
    expect(wrapper.findAll('[data-testid="tx-outputs"] a[href^="/address/"]')).toHaveLength(3);
    const settled = calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls.length).toBe(settled);
    wrapper.unmount();
  });

  it('keeps looking after it was mined until the index has the block', async () => {
    const wrapper = await open();
    source!.onmessage!({ data: JSON.stringify({ kind: 'status', txid: id, status: 'confirmed' }) });
    await settle();
    // The server's shared reading may still call it waiting.
    expect(status(wrapper)).toContain('just mined');
    expect(facts(wrapper).Block).toBe('Just mined');
    state = 'gone';
    calls = [];
    for (let i = 0; i < 24; i++) { await vi.advanceTimersByTimeAsync(5000); await settle(); }
    expect(status(wrapper)).toContain('just mined');
    expect(status(wrapper)).not.toContain('not in a block');
    expect(calls.filter(path => path === base).length).toBeLessThan(10);
    source!.onmessage!({ data: JSON.stringify({ kind: 'refresh' }) });
    state = 'mined';
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(facts(wrapper).Block).toBe('#0');
    expect(status(wrapper)).not.toContain('just mined');
    wrapper.unmount();
  });

  it('waits again when its block is undone', async () => {
    const wrapper = await open();
    source!.onmessage!({ data: JSON.stringify({ kind: 'status', txid: id, status: 'confirmed' }) });
    await vi.advanceTimersByTimeAsync(20_000);
    await settle();
    expect(status(wrapper)).toBe('Waiting for a block');
    expect(facts(wrapper).Block).toBe('None yet');
    wrapper.unmount();
  });

  it('finds the block without the watch feed', async () => {
    vi.stubGlobal('EventSource', undefined);
    const wrapper = await open();
    state = 'mined';
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(facts(wrapper).Block).toBe('#0');
    wrapper.unmount();
  });

  it.each(['gone', 'replaced'] as const)('says so when it is %s, and keeps what it was', async next => {
    const wrapper = await open();
    state = next;
    await announce({ kind: 'refresh' });
    expect(status(wrapper)).toContain('no longer waiting, and it is not in a block');
    expect(status(wrapper)).not.toContain('Waiting for a block');
    expect(wrapper.find('[data-testid="tx-gone"] a[href="/tx/' + other + '"]').exists()).toBe(next === 'replaced');
    expect(wrapper.find('[data-testid="tx-outputs"]').text()).toContain('306 XPI');
    wrapper.unmount();
  });

  it('opens an output of a waiting transaction', async () => {
    const wrapper = await open('/output/' + id + '/0');
    expect(useExplorer().state.notice).toBeNull();
    expect(wrapper.text()).toContain('306 XPI');
    wrapper.unmount();
    const none = await open('/output/' + id + '/3');
    expect(useExplorer().state.notice).not.toBeNull();
    none.unmount();
  });
});

describe('index status page', () => {
  const anchor = (height: string) => ({ block_id: h, height });
  const status = (over: Record<string, unknown> = {}) => ({
    api_version: '1', ready: true, reason: 'ready', service_epoch: 'synthetic-epoch', generation: '21',
    indexed_anchor: anchor('11'), authoritative_anchor: anchor('11'),
    coverage: { from_height: '0', through_height: '11', complete: true, scope: 'canonical_confirmed' },
    binding: { chain_id: h, genesis: h, profile_id: h },
    capabilities: { blocks: true, transactions: true, transaction_wire: true, outputs: true, assets: true, asset_events: true,
      branches: true, accepted_pool: false, detached_history: false, finality: true, stats: true, price_oracle: false },
    limits: { request_bytes: '32768', response_bytes: '262144', page_size: '100', cursor_bytes: '2048', wire_chunk_bytes: '32768', examined_records: '1024', key_reads: '4096' },
    block_size_limit: { limit: '32000000', median: '0', window: '12', height: '11' },
    ...over,
  });

  it('shows readiness, indexed and node height and coverage as labels and numbers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(status())));
    const router = routerFor('/status');
    await router.isReady();
    const wrapper = mountPage(StatusPage, { global: { plugins: [router] } });
    await settle();
    const tiles = Object.fromEntries(wrapper.findAll('.stat-tile').map(tile => [tile.find('.stat-tile__label').text(),
      [tile.find('.stat-tile__value').text(), tile.find('.stat-tile__detail').text()]]));
    expect(tiles).toEqual({ Status: ['Ready', 'Up to date with the node'], 'Latest block': ['11', ''],
      History: ['Complete', 'Blocks 0–11'], 'Next block can hold': ['32.00 MB', '32,000,000 bytes'] });
    const features = wrapper.findAll('.status-feature').map(f => f.text());
    expect(features[0]).toBe('Blocks');
    expect(features).toContain('Price oracle · off');
    const details = wrapper.find('[data-testid="status-details"]');
    expect(details.text()).toContain('synthetic-epoch');
    expect(details.text()).not.toContain('Node block hash');
    expect(wrapper.find('[data-testid="status-loading"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('shows a lagging index and never an empty box while loading or after a failure', async () => {
    let release: (response: Response) => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { release = resolve; })));
    const router = routerFor('/status');
    await router.isReady();
    const wrapper = mountPage(StatusPage, { global: { plugins: [router] } });
    await settle();
    expect(wrapper.find('[data-testid="status-loading"]').text()).toBe('Loading…');
    expect(wrapper.find('.explorer-records').exists()).toBe(false);
    expect(wrapper.find('.explorer-panel').exists()).toBe(false);
    release(Response.json(status({ ready: false, reason: 'catching_up', indexed_anchor: anchor('9'),
      coverage: { from_height: '0', through_height: '9', complete: false, scope: 'canonical_confirmed' } })));
    await settle();
    const text = wrapper.find('.stat-grid').text();
    expect(text).toContain('Not ready');
    expect(text).toContain('Catching up · 2 blocks behind the node');
    expect(text).toContain('Incomplete');
    wrapper.unmount();

    vi.stubGlobal('fetch', vi.fn(async () => Response.json(status({ ready: false, reason: 'initializing', indexed_anchor: null, coverage: null }))));
    const starting = mountPage(StatusPage, { global: { plugins: [routerFor('/status')] } });
    await settle();
    expect(starting.find('.stat-grid').text()).toContain('Node is at block 11, nothing indexed yet');
    starting.unmount();

    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 500 })));
    const failed = mountPage(StatusPage, { global: { plugins: [routerFor('/status')] } });
    await settle();
    expect(useExplorer().state.notice?.error).toBe(true);
    expect(failed.find('.stat-grid').exists()).toBe(false);
    expect(failed.find('[data-testid="status-loading"]').exists()).toBe(false);
    failed.unmount();
  });
});
