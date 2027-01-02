import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h as render } from 'vue';
import AddressesPage from '~/pages/addresses.vue';
import { resetExplorerForTests } from '~/composables/useExplorer';
import { rootAddress } from '~~/src/address-codec';

const [miner, treasury, mixed] = ['11', '22', '33'].map(byte => byte.repeat(32)) as [string, string, string];
const holding = (branch: string, atoms: string, mined: string, immature = '0') =>
  ({ branch, atoms, mined_atoms: mined, immature_atoms: immature, treasury: branch === treasury });
const ranking = {
  as_of: { block_id: 'a'.repeat(64), height: '1200' }, tip_height: '1200', replaced: false, stopped: false, complete: true, addresses: '5',
  total_atoms: '1000000000', other_atoms: '50000000', recent_blocks: 100, blocks: 1200,
  top: [holding(miner, '500000000', '500000000', '120000000'), holding(treasury, '250000000', '250000000'), holding(mixed, '100000000', '25000000')],
  finders: [
    { kind: 'address', branch: miner, recent: 60, all: 900 }, { kind: 'shared', recent: 30, all: 200 },
    { kind: 'unknown', recent: 0, all: 40 }, { kind: 'others', recent: 10, all: 60 },
  ],
};

async function mountAddresses(reply: () => Promise<Response>) {
  const fetch = vi.fn(reply);
  vi.stubGlobal('fetch', fetch);
  const Blank = defineComponent({ render: () => render('div') });
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:rest(.*)*', component: Blank }] });
  await router.push('/addresses');
  const wrapper = mount(AddressesPage, { global: { plugins: [router] } });
  for (let i = 0; i < 10; i++) await flushPromises();
  return { wrapper, fetch };
}
const answer = (data: object) => async () => new Response(JSON.stringify({ data }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete document.body.dataset.networkBase;
  delete document.body.dataset.watchHrp;
  resetExplorerForTests();
});

describe('addresses page', () => {
  it('ranks the addresses and accounts for the whole supply', async () => {
    const { wrapper, fetch } = await mountAddresses(answer(ranking));
    expect(fetch.mock.calls[0]![0]).toBe('/api/v1/explorer/addresses/top');
    expect(wrapper.get('[data-testid="addresses-note"]').text()).toContain('An address is not a person.');
    const rows = wrapper.findAll('.addresses-holders tbody tr');
    expect(rows.map(row => row.findAll('td').slice(2).map(cell => cell.text()))).toEqual([
      ['500', '50.00%', 'Mined120 too new to spend'],
      ['250', '25.00%', 'Mined'],
      ['100', '10.00%', '25% mined, the rest sent to it'],
    ]);
    const address = rootAddress(miner, 'xpi');
    expect(rows[0]!.get('a').attributes('href')).toBe('/address/' + address);
    expect(rows[0]!.get('a').text()).toBe(address);
    expect(rows.map(row => row.findAll('td')[1]!.text().includes('Treasury'))).toEqual([false, true, false]);
    expect(wrapper.findAll('.addresses-rest > div').map(line => [line.get('dt').text(), line.get('dd').text()])).toEqual([
      ['The other 2 addresses', '10010.00%'],
      ['Coins without a single address, such as coins that need more than one key', '505.00%'],
      ['All XPI in circulation', '1,000100.00%'],
    ]);
  });

  it('shows who finds the blocks, and never credits a shared block to one address', async () => {
    const { wrapper } = await mountAddresses(answer(ranking));
    const rows = wrapper.findAll('.addresses-finders tbody tr').map(row => row.findAll('td').map(cell => cell.text()));
    expect(rows[0]!.slice(1)).toEqual(['Last 100 blocks6060.00%', 'All 1,200 blocks90075.00%']);
    expect(rows.slice(1).map(row => row[0])).toEqual([
      'Pool payoutsBlocks that paid several addresses at once', 'Not knownThe block does not show one payee', 'All other addresses']);
    expect(rows[1]!.slice(1)).toEqual(['Last 100 blocks3030.00%', 'All 1,200 blocks20016.67%']);
  });

  it('says how far the count is until it is complete', async () => {
    const { wrapper } = await mountAddresses(answer({ ...ranking, complete: false, top: [], finders: [], as_of: { block_id: '', height: '-1' } }));
    expect(wrapper.get('[data-testid="addresses-state"]').text()).toContain('0 of 1,200 blocks read');
    expect(wrapper.find('table').exists()).toBe(false);
  });

  it('says when the count has stopped', async () => {
    const { wrapper } = await mountAddresses(answer({ ...ranking, stopped: true, complete: false, top: [], finders: [] }));
    expect(wrapper.get('[data-testid="addresses-state"]').text()).toContain('the count has stopped');
  });

  it('says when the list counts blocks that are no longer in the chain', async () => {
    const { wrapper } = await mountAddresses(answer({ ...ranking, tip_height: '1199', replaced: true }));
    expect(wrapper.get('[data-testid="addresses-age"]').text()).toBe('This list still counts blocks that other blocks have replaced. It corrects itself soon.');
    expect(wrapper.findAll('.addresses-holders tbody tr')).toHaveLength(3);
  });

  it('says how old the list is, and keeps it when a refresh fails', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const replies = [
      new Response(JSON.stringify({ data: ranking })),
      new Response(JSON.stringify({ data: { ...ranking, tip_height: '1203' } })),
      new Response('{}', { status: 503 }),
    ];
    const { wrapper } = await mountAddresses(async () => replies.shift()!);
    expect(wrapper.find('[data-testid="addresses-age"]').exists()).toBe(false);
    const ages = [];
    for (let i = 0; i < 2; i++) {
      vi.advanceTimersByTime(30_000);
      for (let j = 0; j < 10; j++) await flushPromises();
      ages.push(wrapper.get('[data-testid="addresses-age"]').text());
    }
    expect(ages).toEqual(['This list is 3 blocks behind.', 'This list is 3 blocks behind. It could not be refreshed just now.']);
    expect(wrapper.findAll('.addresses-holders tbody tr')).toHaveLength(3);
  });

  it('reads the network being viewed, and says when the list is unavailable', async () => {
    document.body.dataset.networkBase = '/testnet';
    const { wrapper, fetch } = await mountAddresses(async () => new Response('{}', { status: 503 }));
    expect(fetch.mock.calls[0]![0]).toBe('/testnet/api/v1/explorer/addresses/top');
    expect(wrapper.get('[data-testid="addresses-state"]').text()).toBe('Unavailable');
  });
});
