import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h as render } from 'vue';
import JsonView from '~/components/JsonView.vue';
import RecordMount from '~/components/RecordMount.vue';
import ExplorerSearch from '~/components/ExplorerSearch.vue';
import BlockPage from '~/pages/block/[id].vue';
import BlocksPage from '~/pages/blocks.vue';
import OutputPage from '~/pages/output/[txid]/[outIdx].vue';
import TxPage from '~/pages/tx/[txid].vue';
import StatusPage from '~/pages/status.vue';
import { connect, resetExplorerForTests, useExplorer } from '~/composables/useExplorer';

const h = '12'.repeat(32);
const coinbaseId = '90'.repeat(32);
const evil = '<img src=x onerror=alert(2)>';
const messageHex = '6c6f7475733a76616e6974793a763100' + Buffer.from(evil).toString('hex');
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

function routerFor(path: string) {
  const Blank = defineComponent({ render: () => render('div') });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Blank },
      { path: '/blocks', component: BlocksPage },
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
  it('JsonView interpolates values and links identities', () => {
    const wrapper = mount(JsonView, { props: { value: { memo: evil, block_id: h, nested: [{ txid: h }], none: null } } });
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.text()).toContain(evil);
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/block/' + h, '/tx/' + h]);
    expect(wrapper.text()).toContain('Unknown / not applicable');
  });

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
      if (path === '/blocks/by-height/0') return Response.json(env({ ...block, header_wire: '00'.repeat(134), body_availability: 'complete', finality: 'unknown', header: { prev_id: block.prev_id, tx_root: h, state_root: h, bits: '0', time: block.time, nonce: '0', version: '0', size: block.size, height: block.height } }));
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
    const wrapper = mount(BlockPage, { global: { plugins: [router] } });
    await settle();
    expect(useExplorer().state.notice).toBeNull();
    expect(wrapper.find('[data-testid="block-hero"]').text()).toContain('#0');
    const message = wrapper.find('[data-testid="miner-message"] bdi');
    expect(message.text()).toBe(evil);
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.text()).toContain('Block height');
    expect(calls.some(call => call.startsWith('/blocks/' + h + '/transactions'))).toBe(true);
    wrapper.unmount();
  });

  it('rejects malformed block identifiers without fetching', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const router = routerFor('/block/not-a-block');
    await router.isReady();
    mount(BlockPage, { global: { plugins: [router] } });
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
    mount(BlockPage, { global: { plugins: [router] } });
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
    const wrapper = mount(BlocksPage, { global: { plugins: [router] } });
    await settle();
    expect(wrapper.findAll('tbody tr')).toHaveLength(1);
    expect(wrapper.find('tbody a').attributes('href')).toBe('/block/' + second.block_id);
    await wrapper.find('[data-next-page]').trigger('click');
    await settle();
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.find('[data-next-page]').exists()).toBe(false);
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
    const wrapper = mount(OutputPage, { global: { plugins: [router] } });
    await settle();
    expect(useExplorer().state.notice).toBeNull();
    expect(wrapper.text()).toContain('5 XPI');
    expect(wrapper.findComponent({ name: 'UiButton' }).props('to')).toBe('/tx/' + h);
    wrapper.unmount();

    fetchMock.mockClear();
    const badRouter = routerFor('/output/not-a-txid/99999999999');
    await badRouter.isReady();
    const badWrapper = mount(OutputPage, { global: { plugins: [badRouter] } });
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(badWrapper.find('a').exists()).toBe(false);
    expect(useExplorer().state.notice?.message).toBe('Enter the transaction ID, a colon, and the output number.');
    badWrapper.unmount();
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
    const wrapper = mount(TxPage, { global: { plugins: [router] } });
    await settle();
    expect(router.currentRoute.value.fullPath).toBe('/block/' + h);
    wrapper.unmount();

    blockUnavailable = true;
    const router503 = routerFor('/tx/' + h + '?auto=1');
    await router503.isReady();
    const wrapper503 = mount(TxPage, { global: { plugins: [router503] } });
    await new Promise(resolve => setTimeout(resolve, 1200));
    await settle();
    expect(useExplorer().state.notice?.message).toBe('The explorer is temporarily unavailable.');
    expect(typeof useExplorer().state.notice?.retry).toBe('function');
    wrapper503.unmount();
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
    const wrapper = mount(StatusPage, { global: { plugins: [router] } });
    await settle();
    const rows = Object.fromEntries(wrapper.findAll('dt').map(dt => [dt.text(), (dt.element.nextElementSibling as HTMLElement).textContent]));
    expect(rows).toMatchObject({ Status: 'Ready', 'Indexed height': '11', 'Node height': '11', Coverage: 'Blocks 0–11 · Complete', Generation: '21' });
    expect(rows.Enabled).toContain('Blocks');
    expect(rows.Disabled).toContain('Price oracle');
    expect(wrapper.findAll('h3').map(h3 => h3.text())).toEqual(['Index', 'Network', 'Limits']);
    expect(wrapper.text()).not.toContain('Node tip');
    expect(wrapper.find('[data-testid="status-loading"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('shows a lagging index and never an empty box while loading or after a failure', async () => {
    let release: (response: Response) => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { release = resolve; })));
    const router = routerFor('/status');
    await router.isReady();
    const wrapper = mount(StatusPage, { global: { plugins: [router] } });
    await settle();
    expect(wrapper.find('[data-testid="status-loading"]').text()).toBe('Loading…');
    expect(wrapper.find('.explorer-records').exists()).toBe(false);
    expect(wrapper.find('.explorer-panel').exists()).toBe(false);
    release(Response.json(status({ ready: false, reason: 'catching_up', indexed_anchor: anchor('9'),
      coverage: { from_height: '0', through_height: '9', complete: false, scope: 'canonical_confirmed' } })));
    await settle();
    const rows = Object.fromEntries(wrapper.findAll('dt').map(dt => [dt.text(), (dt.element.nextElementSibling as HTMLElement).textContent]));
    expect(rows).toMatchObject({ Status: 'Not ready · Catching up', 'Indexed height': '9', 'Node height': '11', Coverage: 'Blocks 0–9 · Incomplete' });
    wrapper.unmount();

    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', { status: 500 })));
    const failed = mount(StatusPage, { global: { plugins: [routerFor('/status')] } });
    await settle();
    expect(useExplorer().state.notice?.error).toBe(true);
    expect(failed.find('.explorer-records').exists()).toBe(false);
    expect(failed.find('[data-testid="status-loading"]').exists()).toBe(false);
    failed.unmount();
  });
});
