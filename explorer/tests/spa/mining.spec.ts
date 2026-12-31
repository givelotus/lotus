import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import MiningPage from '~/pages/mining.vue';
import { connect, resetExplorerForTests, useExplorer } from '~/composables/useExplorer';
import { mountPage } from './mount-page';

class FakeEventSource extends EventTarget {
  static all: FakeEventSource[] = [];
  readyState = 1;
  constructor(readonly url: string) { super(); FakeEventSource.all.push(this); }
  close() { this.readyState = 2; }
  emit(type: string, data: unknown) { if (this.readyState !== 2) this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })); }
}

const id = (byte: string) => byte.repeat(32);
// Each block's id, the hashrate and the miner's reward.
const chain = { 241: [id('a1'), '69777434191', '7876222812227'], 242: [id('a2'), '80000000000', '8000000000000'] } as const;
let height: keyof typeof chain, failing: boolean, reads: number, statsHeight: keyof typeof chain | undefined;

function answer(url: string) {
  reads++;
  if (failing) return Response.json({ api_version: '1', error: { code: 'index_unavailable', meaning: 'Unavailable' }, snapshot: null, coverage: null }, { status: 400 });
  const path = new URL(url).pathname.replace('/api/v1/explorer', ''), at = path === '/stats' && statsHeight || height;
  const [blockId, hashrate, miner] = chain[at];
  const block = { block_id: blockId, prev_id: id('00'), height: String(height), time: '1767000000', size: '134', tx_count: '1', status: 'confirmed', confirmations: '1' };
  const data = path === '/blocks' ? { items: [block], next_cursor: null, exhausted: true } : path === '/stats' ? {
    observed_at: '2026-12-31T00:00:00Z', window_blocks: '144', difficulty: '17312.57', hashrate_hs: hashrate, avg_block_interval_secs: null,
    supply: { circulating_atoms: null, cumulative_burned_atoms: null, gross_issuance_atoms: null, annualized_inflation_pct: null },
    rewards: { total_subsidy_atoms: null, miner_atoms: miner, staker_atoms: null, treasury_atoms: null, burned_fees_atoms: null, coinbase_payout_atoms: null },
    accounting: { scope: 'bounded_native_window', reason: 'x' }, activity: { non_coinbase_tx_count: '1' }, mempool: null, mining_pool: null,
  } : { ...block, header_wire: '00'.repeat(134), body_availability: 'complete', finality: 'unknown',
    header: { prev_id: block.prev_id, tx_root: id('11'), state_root: id('22'), bits: '453134472', time: block.time, nonce: '1', version: '2', size: '134', height: block.height },
    totals: { spent_atoms: '0', reward_atoms: miner, sent_atoms: '0', burned_atoms: '0' } };
  return Response.json({ api_version: '1', snapshot_token: 'at-' + at, data,
    snapshot: { chain_id: id('01'), genesis: id('01'), profile_id: id('01'), tip: blockId, height: String(at), service_epoch: 'epoch', generation: '1' },
    coverage: { from_height: '0', through_height: String(at), complete: true, scope: 'canonical_confirmed' } });
}

const settle = async () => { for (let i = 0; i < 20; i++) await flushPromises(); };
async function open() {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/mining', component: MiningPage }, { path: '/:rest(.*)*', component: defineComponent({ render: () => h('div') }) }] });
  await router.push('/mining');
  const wrapper = mountPage(MiningPage, { global: { plugins: [router] } });
  await settle();
  return { wrapper, router, stream: FakeEventSource.all.at(-1)! };
}
let clock = 1;
const state = () => ({ height: String(height), block_id: chain[height][0], block_time: 1, mempool: null, tps_10s: 0, sampled: false, server_time_ms: clock++ });
const field = (wrapper: VueWrapper, name: string) => wrapper.find<HTMLInputElement>(`input[name="${name}"]`);
const number = (wrapper: VueWrapper, name: string) => Number(field(wrapper, name).element.value);
const result = (wrapper: VueWrapper) => wrapper.find('.mining-cost__result').text();
const hint = (wrapper: VueWrapper, name: string) => wrapper.find('#' + CSS.escape(field(wrapper, name).attributes('aria-describedby')!)).text();
async function nextBlock(stream: FakeEventSource) {
  height = 242;
  stream.emit('block', { kind: 'block', type: 'connected', block_id: chain[242][0], height: '242', timestamp: 2 });
  await settle();
}

beforeEach(() => {
  resetExplorerForTests();
  connect('http://127.0.0.1:9000', false);
  useExplorer().state.config.liveTraffic = true;
  FakeEventSource.all = [];
  height = 241; failing = false; reads = 0; statsHeight = undefined;
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => answer(url)));
});
afterEach(() => { vi.unstubAllGlobals(); resetExplorerForTests(); });

it('shows the results at once and follows each new block', async () => {
  const { wrapper, stream } = await open();
  stream.emit('snapshot', state());
  await settle();
  expect(reads).toBe(3); // The stream names the block the page has.
  expect(wrapper.find('button').exists()).toBe(false);
  expect(['wallWatts', 'minerGigahashes', 'networkGigahashes', 'electricityDollarsPerKwh'].map(name => number(wrapper, name))).toEqual([100, 2.2, 69.78, 0.1817]);
  expect(hint(wrapper, 'networkGigahashes')).toBe('Live · block 241');
  const before = { payout: number(wrapper, 'networkPayoutPerHour'), result: result(wrapper) };
  expect(before.result).toContain('Expected mining earnings');

  await nextBlock(stream);
  expect(number(wrapper, 'networkGigahashes')).toBe(80);
  expect(number(wrapper, 'networkPayoutPerHour') / before.payout).toBeCloseTo(80 / 69.78 * 8000000 / 7876222.812227, 4);
  expect(result(wrapper)).not.toBe(before.result);
  expect(hint(wrapper, 'networkPayoutPerHour')).toBe('Live · block 242');
  wrapper.unmount();
});

it('keeps what the reader typed until the field is empty again', async () => {
  const { wrapper, stream } = await open();
  stream.emit('snapshot', state());
  const payout = number(wrapper, 'networkPayoutPerHour');
  const hashrate = field(wrapper, 'networkGigahashes');
  await hashrate.trigger('focus');
  await hashrate.setValue('139.56');
  // The payouts follow the typed hashrate, so the example miner earns the same.
  expect(number(wrapper, 'networkPayoutPerHour') / payout).toBeCloseTo(2, 4);
  expect(hint(wrapper, 'networkPayoutPerHour')).toBe('From your network hashrate');
  await hashrate.trigger('blur');
  await field(wrapper, 'networkPayoutPerHour').setValue('5000');
  await field(wrapper, 'wallWatts').setValue('250');
  await nextBlock(stream);
  expect(['wallWatts', 'networkGigahashes', 'networkPayoutPerHour'].map(name => number(wrapper, name))).toEqual([250, 139.56, 5000]);
  expect(hint(wrapper, 'networkGigahashes')).toContain('Your number');

  await field(wrapper, 'networkPayoutPerHour').setValue('');
  await hashrate.trigger('focus');
  await hashrate.setValue('');
  expect(hashrate.element.value).toBe(''); // Room to type; the live number is behind it.
  expect(hashrate.element.placeholder).toBe('80');
  expect(result(wrapper)).toContain('Expected mining earnings');
  await hashrate.trigger('blur');
  expect(hashrate.element.value).toBe('80');
  expect(number(wrapper, 'networkPayoutPerHour')).toBeGreaterThan(5000);
  wrapper.unmount();
});

it('leaves the digits under the cursor alone until the reader leaves the field', async () => {
  const { wrapper, stream } = await open();
  stream.emit('snapshot', state());
  await field(wrapper, 'networkGigahashes').trigger('focus');
  await nextBlock(stream);
  expect(field(wrapper, 'networkGigahashes').element.value).toBe('69.78');
  expect(hint(wrapper, 'networkGigahashes')).toBe('Live · block 241');
  await field(wrapper, 'networkGigahashes').trigger('blur');
  expect(field(wrapper, 'networkGigahashes').element.value).toBe('80');
  wrapper.unmount();
});

it('says what is wrong with a number as it is typed', async () => {
  const { wrapper } = await open();
  await field(wrapper, 'wallWatts').setValue('');
  expect(result(wrapper)).toBe('Enter positive power, hashrates and payout, and an electricity rate of zero or more.');
  await field(wrapper, 'wallWatts').setValue('100');
  await field(wrapper, 'minerGigahashes').setValue('70');
  expect(result(wrapper)).toBe('The miner’s hashrate must be included in the network total.');
  wrapper.unmount();
});

it('keeps the last numbers when a refresh fails, and gets the new ones at the next word from the server', async () => {
  const { wrapper, stream } = await open();
  stream.emit('snapshot', state());
  const before = result(wrapper);
  failing = true;
  await nextBlock(stream);
  expect(result(wrapper)).toBe(before);
  expect(hint(wrapper, 'networkGigahashes')).toBe('Live · block 241');
  expect(useExplorer().state.notice).toBeNull();
  failing = false;
  stream.emit('stats', state());
  await settle();
  expect(number(wrapper, 'networkGigahashes')).toBe(80);
  wrapper.unmount();
});

it('waits while /stats still answers for the block before', async () => {
  const { wrapper, stream } = await open();
  stream.emit('snapshot', state());
  const before = [number(wrapper, 'networkPayoutPerHour'), result(wrapper)];
  statsHeight = 241;
  await nextBlock(stream);
  expect(hint(wrapper, 'networkGigahashes')).toBe('Live · block 241');
  expect([number(wrapper, 'networkPayoutPerHour'), result(wrapper)]).toEqual(before);
  expect(reads).toBe(5); // Once, not in a loop.
  statsHeight = undefined;
  stream.emit('stats', state());
  await settle();
  expect(hint(wrapper, 'networkGigahashes')).toBe('Live · block 242');
  expect(number(wrapper, 'networkGigahashes')).toBe(80);
  wrapper.unmount();
});

it('shows no mixed figures when it opens between two blocks', async () => {
  height = 242; statsHeight = 241;
  const { wrapper, stream } = await open();
  expect(field(wrapper, 'networkGigahashes').element.value).toBe('');
  expect(hint(wrapper, 'networkGigahashes')).toBe('No live number right now');
  expect(useExplorer().state.notice).toBeNull();
  statsHeight = undefined;
  stream.emit('snapshot', state());
  await settle();
  expect(hint(wrapper, 'networkGigahashes')).toBe('Live · block 242');
  wrapper.unmount();
});

it('reads the results out after a pause in typing, and not for a new block', async () => {
  const { wrapper, stream } = await open();
  stream.emit('snapshot', state());
  const said = () => wrapper.find('[role="status"]').text();
  await nextBlock(stream);
  expect(said()).toBe('');
  vi.useFakeTimers();
  try {
    for (const watts of ['2', '25', '250']) {
      await field(wrapper, 'wallWatts').setValue(watts);
      await vi.advanceTimersByTimeAsync(900);
      expect(said()).toBe('');
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(said()).toContain('Expected mining earnings');
    await field(wrapper, 'wallWatts').setValue('');
    await vi.advanceTimersByTimeAsync(1000);
    expect(said()).toContain('Enter positive power');
  } finally { vi.useRealTimers(); }
  wrapper.unmount();
});

it('stops when the page is left', async () => {
  const { wrapper, router, stream } = await open();
  stream.emit('snapshot', state());
  const before = reads;
  await router.push('/blocks');
  expect(stream.readyState).toBe(2);
  await nextBlock(stream);
  expect(reads).toBe(before);
  wrapper.unmount();
});

it('opens no stream where there is none, and names the block of the numbers', async () => {
  useExplorer().state.config.liveTraffic = false;
  const { wrapper } = await open();
  expect(FakeEventSource.all).toHaveLength(0);
  expect(hint(wrapper, 'networkGigahashes')).toBe('Block 241');
  wrapper.unmount();
});
