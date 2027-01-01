import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h as render, type Component } from 'vue';
import CoinCard from '~/components/CoinCard.vue';
import TokenPage from '~/pages/token/[id].vue';
import BranchesPage from '~/pages/branches.vue';
import AddressPage from '~/pages/address/[addr].vue';
import { inputFacts, outputFacts } from '~/utils/coin-facts';
import { connect, resetExplorerForTests, useExplorer } from '~/composables/useExplorer';
import { nativeHrp } from '~~/src/network-base';
import { rootAddress } from '~~/src/address-codec';
import type { ObjectValue } from '~~/src/client';
import { mountPage } from './mount-page';

const id = (byte: string) => byte.repeat(32);
const zero = id('00'), blockId = id('12'), txid = id('34'), token = id('56'), root = id('78'), spender = id('9a');
const evil = '<img src=x onerror="alert(1)">';
const at = (tx: string, height = '1200') => ({ block_id: blockId, height, tx_index: '1', txid: tx, txhash: id('ee') });
const coin = (over: object = {}): ObjectValue => ({
  txid, out_idx: '0', flags: '0', value: '1500000', has_token: false, has_state: false, is_burn: false, token_id: zero, state_root: zero,
  branches: [root], paths: [['0']], creation: at(txid), spend: null, tx_status: 'confirmed', expiry_height: '21024000', ...over,
});
const env = (data: unknown) => ({
  api_version: '1', snapshot_token: 'test-snapshot',
  snapshot: { chain_id: blockId, genesis: blockId, profile_id: blockId, tip: blockId, height: '1200', service_epoch: 'epoch', generation: '1' },
  coverage: { from_height: '0', through_height: '1200', complete: true, scope: 'canonical_confirmed' }, data,
});
const page = (items: unknown[], more: object = {}) => ({ items, next_cursor: null, exhausted: true, posting_reads: '1', work: '1', ...more });
const format = { hrp: 'xpi', hashOrder: 'reverse-native' as const };
const address = rootAddress(root, 'xpi');
const labels = (facts: { label: string; value: string }[]) => Object.fromEntries(facts.map(fact => [fact.label, fact.value]));

async function open(component: Component, path: string, pattern: string) {
  const Blank = defineComponent({ render: () => render('div') });
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: pattern, component }, { path: '/:rest(.*)*', component: Blank }] });
  await router.push(path);
  const wrapper = mountPage(component, { global: { plugins: [router] } });
  for (let i = 0; i < 20; i++) await flushPromises();
  return wrapper;
}

beforeEach(() => {
  resetExplorerForTests();
  connect('http://127.0.0.1:9000', false);
});
afterEach(() => vi.unstubAllGlobals());

describe('what a coin says about itself', () => {
  it('names only what applies to an ordinary output', () => {
    const { hashes, short } = outputFacts(coin(), format);
    expect(labels(hashes)).toEqual({ Address: address });
    expect(labels(short)).toEqual({ 'Expires at block': '21,024,000' });
  });

  it('shows token, state, branches, paths and the spend when an output has them', () => {
    const { hashes, short } = outputFacts(coin({
      has_token: true, token_id: token, has_state: true, state_root: id('77'), branches: [root, id('79')], paths: [['0'], ['0', '1']],
      expiry_height: undefined, spend: { transaction: at(spender, '1300'), input_index: '4', expired: true },
    }), format);
    expect(labels(hashes)).toEqual({ 'Branch 0': root, 'Branch 1': id('79'), Token: token, 'State root': id('77'), 'Spent by': spender });
    expect(labels(short)).toEqual({ 'Spent in block': '1,300', How: 'Claimed after expiry', 'Spending paths': '0: branch 0 · 1: branches 0, 1' });
  });

  it('shows the script that can spend an output without branches', () => {
    const script = '41' + '04'.repeat(65) + 'ac';
    const legacy = coin({ branches: [], paths: [], is_legacy: true, legacy_script: script });
    expect(labels(outputFacts(legacy, format).hashes)).toEqual({ 'Spending script': script });
  });

  it('names the Bitcoin coin the genesis block spends, without a link to a block', () => {
    const { hashes } = inputFacts({ input_index: '0', kind: 'legacy_coinbase', prev_txid: spender, prev_index: '0', sequence: '4294967295', resolved_coin: { availability: 'not_applicable' } }, format, '0');
    expect(hashes).toEqual([{ label: 'Spends', value: spender + ':0', to: undefined, mono: true }]);
  });

  it('leaves out the token the page is about', () => {
    expect(labels(outputFacts(coin({ has_token: true, token_id: token }), format, token).hashes)).not.toHaveProperty('Token');
  });

  it('says when Snowstorm froze the transaction that spends it', () => {
    const { short } = outputFacts(coin({ unconfirmed_spend: { txid: spender, input_index: '0', tx_status: 'frozen' } }), format);
    expect(labels(short).Spend).toContain('Frozen');
  });

  it('names what each kind of input uses, and a sequence only when it is not the usual one', () => {
    const input = (over: object): ObjectValue => ({ input_index: '0', kind: 'spend', flags: '0', prev_txid: spender, prev_index: '2', sequence: '4294967295', path_index: '0', witness_count: '1', resolved_coin: { availability: 'available', output: coin() }, ...over });
    const usual = inputFacts(input({}), format);
    expect(labels(usual.hashes)).toEqual({ Address: address, Spends: spender + ':2' });
    expect(labels(usual.short)).toEqual({ 'From block': '1,200' });
    expect(labels(inputFacts(input({ sequence: '7' }), format).short)).toMatchObject({ Sequence: '7' });
    const none = { availability: 'not_applicable' };
    expect(labels(inputFacts(input({ kind: 'read', resolved_coin: none }), format).hashes)).toEqual({ Reads: spender + ':2' });
    const mint = inputFacts(input({ kind: 'mint', prev_txid: token, prev_index: '3', resolved_coin: none }), format);
    expect(labels(mint.hashes)).toEqual({ Token: token });
    expect(labels(mint.short)).toEqual({ 'Selector index': '3' });
    const coinbase = inputFacts(input({ kind: 'coinbase', prev_txid: blockId, prev_index: '1200', resolved_coin: none }), format, '1200');
    expect(labels(coinbase.hashes)).toEqual({ Parent: blockId });
    expect(coinbase.short).toEqual([]);
  });

  it('CoinCard keeps chain data as text', async () => {
    const wrapper = await open(defineComponent({ render: () => render(CoinCard, { record: coin({ branches: [evil, root], paths: [['0'], ['1']] }) }) }), '/x', '/x');
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.text()).toContain(evil);
    expect(wrapper.text()).toContain('1.5 XPI');
    expect(wrapper.text()).not.toContain('Standard pay');
  });
});

describe('token page', () => {
  it('shows events and one list of outputs, all or only the unspent', async () => {
    const calls: string[] = [];
    const event = { token_id: token, location: at(txid), spent_units: '0', output_units: '1000000', explicit_burn_units: '0', minted_units: '1000000', implicit_burn_units: '0', has_mint_input: true };
    const output = coin({ has_token: true, token_id: token, value: '1000000' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url), path = u.pathname.replace('/api/v1/explorer', '');
      calls.push(path + u.search);
      if (path === '/assets/' + token) return Response.json(env({ token_id: token, first_seen: at(txid), event_count: '1', output_count: '2', metadata: { availability: 'unknown', name: null, symbol: null, decimals: null, issuer: null, mint_cap: null }, supply: { availability: 'unknown' } }));
      if (path.endsWith('/events')) return Response.json(env(page([event])));
      const spent = { ...output, txid: spender, creation: at(spender), spend: { transaction: at(id('bc')), input_index: '0' }, expiry_height: undefined };
      return Response.json(env(page(u.searchParams.get('view') === 'unspent' ? [output] : [output, spent])));
    }));
    const wrapper = await open(TokenPage, '/token/' + token, '/token/:id');
    expect(useExplorer().state.notice).toBeNull();
    const events = wrapper.find('[data-testid="token-events"]');
    expect(events.findAll('dt').map(dt => dt.text())).toEqual(['Block', 'Minted', 'Paid out', 'Transaction']);
    expect(events.text()).toContain('1,000,000');
    const outputs = wrapper.find('[data-testid="token-outputs"]');
    expect(outputs.findAll('.coin')).toHaveLength(2);
    expect(outputs.text()).toContain('1,000,000 token units');
    expect(wrapper.text().split(token)).toHaveLength(2);
    wrapper.findComponent({ name: 'UiCheckbox' }).vm.$emit('update:modelValue', true);
    for (let i = 0; i < 20; i++) await flushPromises();
    expect(calls.at(-1)).toContain('view=unspent');
    expect(outputs.findAll('.coin')).toHaveLength(1);
    expect(wrapper.findAll('.raw-data a').at(-1)!.attributes('href')).toContain('/assets/' + token + '/outputs?view=unspent');
    wrapper.unmount();
  });
});

describe('branch inspector', () => {
  it('names the root once and lists the matches in blocks and waiting', async () => {
    const waitingCoin = { ...coin({ txid: spender, value: '69000000' }), creation: null, expiry_height: undefined, tx_status: 'frozen' };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(env(page([{ record: coin(), matching_positions: ['0'] }],
      { unconfirmed_items: [{ record: waitingCoin, matching_positions: ['0'] }] })))));
    const wrapper = await open(BranchesPage, '/branches?root=' + root, '/branches');
    expect(useExplorer().state.notice).toBeNull();
    expect(wrapper.findAll('h3').map(h => h.text())).toEqual(['In a block', 'Waiting for a block']);
    expect(wrapper.findAll('.coin').map(c => c.find('.coin__amount').text())).toEqual(['1.5 XPI', '69 XPI']);
    expect(wrapper.find('.coin').findAll('dt').map(dt => dt.text())).toEqual(['Block', 'Expires at block', 'Output']);
    expect(wrapper.findAll('.coin')[1]!.text()).toContain('Frozen by Snowstorm');
    expect(wrapper.find('a[href="/output/' + txid + '/0"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('says when nothing matches', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(env(page([], { unconfirmed_items: [] })))));
    const wrapper = await open(BranchesPage, '/branches?root=' + root, '/branches');
    expect(wrapper.text()).toContain('No outputs match.');
    wrapper.unmount();
  });
});

describe('address page', () => {
  it('shows the balance, the whole address and each payment', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(env(page([{ record: coin(), matching_positions: ['0'] }], { unconfirmed_items: [] })))));
    const own = rootAddress(root, nativeHrp());
    const wrapper = await open(AddressPage, '/address/' + own, '/address/:addr');
    expect(useExplorer().state.notice).toBeNull();
    const hero = labels(wrapper.findAll('[data-testid="address-hero"] .fact').map(f => ({ label: f.find('dt').text(), value: f.find('dd').text() })));
    expect(hero).toMatchObject({ 'Current balance': '1.5 XPI', 'Total received': '1.5 XPI', 'Unspent outputs': '1', Address: own });
    const activity = wrapper.find('[data-testid="address-activity"]');
    expect(activity.findAll('.coin')).toHaveLength(1);
    expect(activity.find('a[href="/tx/' + txid + '"]').attributes('aria-label')).toBe('Transaction ' + txid);
    expect(activity.find('a[href="/block/1200"]').text()).toBe('1,200');
    wrapper.unmount();
  });

  const confirmed = coin(), waiting = (tx: string, value: string, over: object = {}) => coin({ txid: tx, value, creation: null, tx_status: 'unconfirmed', expiry_height: undefined, ...over });
  const spentBy = (tx: string) => ({ unconfirmed_spend: { txid: tx, input_index: '0', tx_status: 'unconfirmed' }, expiry_height: undefined });
  it.each([
    ['nothing waiting', [confirmed], [], { 'Total received': '1.5 XPI', 'Unspent outputs': '1' }],
    ['a waiting receive', [confirmed], [waiting(spender, '1744000000')],
      { 'Total received': '1.5 XPI+1,744 XPI waiting', 'Unspent outputs': '1+1 waiting', 'Balance with waiting payments': '1,745.5 XPI+1,744 XPI' }],
    ['a waiting spend', [{ ...confirmed, ...spentBy(spender) }], [],
      { 'Total received': '1.5 XPI', 'Unspent outputs': '1−1 waiting', 'Balance with waiting payments': '0 XPI−1.5 XPI' }],
    ['a waiting spend with change', [{ ...confirmed, ...spentBy(spender) }], [waiting(spender, '1000000')],
      { 'Total received': '1.5 XPI+1 XPI waiting', 'Unspent outputs': '1no change', 'Balance with waiting payments': '1 XPI−0.5 XPI' }],
    // The first receives two coins and the second spends one of them, with change.
    ['a chain of two', [confirmed], [waiting(spender, '3000000', spentBy(token)), waiting(spender, '5000000', { out_idx: '1' }), waiting(token, '2000000')],
      { 'Total received': '1.5 XPI+10 XPI waiting', 'Unspent outputs': '1+2 waiting', 'Balance with waiting payments': '8.5 XPI+7 XPI' }],
  ])('counts %s under the confirmed totals', async (_name, items, unconfirmed, expected) => {
    const matches = (records: unknown[]) => records.map(record => ({ record, matching_positions: ['0'] }));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(env(page(matches(items), { unconfirmed_items: matches(unconfirmed) })))));
    const wrapper = await open(AddressPage, '/address/' + rootAddress(root, nativeHrp()), '/address/:addr');
    expect(useExplorer().state.notice).toBeNull();
    const hero = labels(wrapper.findAll('[data-testid="address-hero"] .fact').map(f => ({ label: f.find('dt').text(), value: f.find('dd').text() })));
    expect(hero).toMatchObject(expected);
    if (!unconfirmed.length && !('Balance with waiting payments' in expected)) expect(wrapper.text()).not.toContain('waiting');
    wrapper.unmount();
  });
});
