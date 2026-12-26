import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h as render } from 'vue';
import NodesPage from '~/pages/nodes.vue';
import { resetExplorerForTests } from '~/composables/useExplorer';

const observed_at = 1_798_248_000;
const nodes = [
  { address: '192.0.2.1', name: 'mainnet.lotus.net', version: 'Lotus:20.0.0', country: 'US' },
  { address: '198.51.100.7', version: 'Lotus:20.0.1', connected_since: observed_at - 7200, country: 'CH' },
  { address: '2001:db8::1' },
];

async function mountNodes(reply: () => Promise<Response>) {
  const fetch = vi.fn(reply);
  vi.stubGlobal('fetch', fetch);
  const Blank = defineComponent({ render: () => render('div') });
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:rest(.*)*', component: Blank }] });
  await router.push('/nodes');
  const wrapper = mount(NodesPage, { global: { plugins: [router] } });
  for (let i = 0; i < 10; i++) await flushPromises();
  return { wrapper, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.body.dataset.networkBase;
  resetExplorerForTests();
});

describe('nodes page', () => {
  it('lists each node with its country, version and full address', async () => {
    const { wrapper, fetch } = await mountNodes(async () => new Response(JSON.stringify({ data: { observed_at, nodes } })));
    expect(fetch.mock.calls[0]![0]).toBe('/api/v1/explorer/nodes');
    expect(wrapper.findAll('tbody tr').map(row => row.findAll('td').map(cell => cell.text()))).toEqual([
      ['\u{1f1fa}\u{1f1f8} United States', 'Lotus 20.0.0', '192.0.2.1mainnet.lotus.net', 'Seed'],
      ['\u{1f1e8}\u{1f1ed} Switzerland', 'Lotus 20.0.1', '198.51.100.7', '2h ago'],
      ['Unknown', 'Unknown', '2001:db8::1', 'Not connected'],
    ]);
    expect(wrapper.findAll('.stat-tile__value').map(tile => tile.text())).toEqual(['3', '2', '2']);
    expect(wrapper.text()).toContain('Lotus 20.0.0 × 1 · Lotus 20.0.1 × 1');
    expect(wrapper.get('a[href="https://db-ip.com"]').text()).toBe('IP Geolocation by DB-IP');
    expect(wrapper.findAll('.explorer-subnav__link').map(a => a.text())).toContain('Nodes');
  });

  it('reads the network being viewed, and says when the list is unavailable', async () => {
    document.body.dataset.networkBase = '/testnet';
    const { wrapper, fetch } = await mountNodes(async () => new Response('{}', { status: 503 }));
    expect(fetch.mock.calls[0]![0]).toBe('/testnet/api/v1/explorer/nodes');
    expect(wrapper.get('[data-testid="nodes-state"]').text()).toBe('Unavailable');
  });
});
