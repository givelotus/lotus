import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h as render } from 'vue';
import PoolPage from '~/pages/pool.vue';
import { resetExplorerForTests } from '~/composables/useExplorer';

const address = 'xpi1peq8jd3fy386y9jg6fr5t4fe6aveu64j2ekrujr2hrjevr4wzjnzqns809z7f';
const live = {
  host: 'mainnet.lotus.net', enabled: true, observed_at: '2026-12-23T12:00:00Z',
  active_workers: '110', pool_hashrate: '550000000000', blocks_found: '9', accepted_shares: '1265034',
  rejected_shares: '3485', fee_bps: '500', unpaid_recipients: '28', pool_address: address,
};

async function mountPool(reply: () => Promise<Response>) {
  const fetch = vi.fn(reply);
  vi.stubGlobal('fetch', fetch);
  const Blank = defineComponent({ render: () => render('div') });
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:rest(.*)*', component: Blank }] });
  await router.push('/pool');
  const wrapper = mount(PoolPage, { global: { plugins: [router] } });
  for (let i = 0; i < 10; i++) await flushPromises();
  return { wrapper, fetch };
}

const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
const tiles = (wrapper: Awaited<ReturnType<typeof mountPool>>['wrapper']) =>
  Object.fromEntries(wrapper.findAll('.stat-tile').map(t => [t.find('.stat-tile__label').text(), t.find('.stat-tile__value').text()]));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete document.body.dataset.networkBase;
  resetExplorerForTests();
});

describe('pool page', () => {
  it('shows the attached pool by host, with its totals', async () => {
    const { wrapper, fetch } = await mountPool(json(200, { api_version: '1', data: live }));
    expect(fetch.mock.calls[0]![0]).toBe('/api/v1/explorer/pool');
    expect(wrapper.get('[data-testid="pool-title"]').text()).toBe('Pool · mainnet.lotus.net');
    expect(tiles(wrapper)).toEqual({
      'Active workers': '110', 'Pool hashrate': '550 GH/s', 'Blocks found': '9',
      'Accepted shares': '1,265,034', 'Rejected shares': '3,485', 'Fee': '5%',
      'Addresses owed a payout': '28', 'Pool address': address,
    });
    expect(wrapper.get('.pool-address a').attributes('href')).toBe('/address/' + address);
    expect(wrapper.findAll('.explorer-subnav__link').map(a => a.text())).toContain('Pool');
  });

  it('reads the pool of the network being viewed', async () => {
    document.body.dataset.networkBase = '/testnet';
    const { fetch } = await mountPool(json(200, { api_version: '1', data: { ...live, host: 'testnet.lotus.net' } }));
    expect(fetch.mock.calls[0]![0]).toBe('/testnet/api/v1/explorer/pool');
  });

  it('says Unavailable when the pool cannot be reached', async () => {
    const unreachable = await mountPool(json(503, { api_version: '1', error: { code: 'pool_unavailable', meaning: 'Mining pool is unreachable' } }));
    expect(unreachable.wrapper.get('[data-testid="pool-state"]').text()).toBe('Unavailable');
    expect(unreachable.wrapper.findAll('.stat-tile')).toHaveLength(0);
    expect(unreachable.wrapper.get('[data-testid="pool-title"]').text()).toBe('Pool');
    const offline = await mountPool(async () => { throw new TypeError('network down'); });
    expect(offline.wrapper.get('[data-testid="pool-state"]').text()).toBe('Unavailable');
  });

  it('says Pool disabled when the node has its pool switched off', async () => {
    const { wrapper } = await mountPool(json(200, { api_version: '1', data: { host: 'mainnet.lotus.net', enabled: false } }));
    expect(wrapper.get('[data-testid="pool-state"]').text()).toBe('Pool disabled');
    expect(wrapper.get('[data-testid="pool-title"]').text()).toBe('Pool · mainnet.lotus.net');
  });

  it('refreshes in place', async () => {
    vi.useFakeTimers();
    let workers = 110;
    const { wrapper, fetch } = await mountPool(async () => new Response(JSON.stringify({ data: { ...live, active_workers: String(workers++) } })));
    expect(tiles(wrapper)['Active workers']).toBe('110');
    await vi.advanceTimersByTimeAsync(30_000);
    for (let i = 0; i < 10; i++) await flushPromises();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(tiles(wrapper)['Active workers']).toBe('111');
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
