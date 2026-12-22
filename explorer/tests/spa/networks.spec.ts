import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { defineComponent, h as render } from 'vue';
import NetworkSelector from '~/components/NetworkSelector.vue';
import { ApiError } from '~~/src/client';
import { networkBase } from '~~/src/network-base';
import { WatchEvents } from '~~/src/watch-events';
import { initExplorer, resetExplorerForTests, useExplorer } from '~/composables/useExplorer';

const h = '12'.repeat(32);
const list = [{ id: 'mainnet', name: 'Mainnet', base: '' }, { id: 'testnet', name: 'Testnet', base: '/testnet' }];

/** A page as the server writes it for one network of a host that serves `networks`. */
function page(base: string, networks: unknown[] = list) {
  document.body.dataset.networks = JSON.stringify(networks);
  document.body.dataset.networkBase = base;
  document.body.innerHTML = '<div id="explorer-boot" hidden><p class="network-label">LOTUS</p><form id="connect" hidden></form></div>';
  resetExplorerForTests();
  initExplorer(document, 'https://explorer.lotus.net' + base + '/', undefined);
}

async function selector(path: string) {
  const Blank = defineComponent({ render: () => render('div') });
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:rest(.*)*', component: Blank }] });
  await router.push(path);
  const wrapper = mount(NetworkSelector, { global: { plugins: [router] } });
  await flushPromises();
  return wrapper.findAll('[data-testid="network-selector"] a').map(a => ({
    name: a.text(), href: a.attributes('href'), current: a.attributes('aria-current') === 'true',
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.body.dataset.networks;
  delete document.body.dataset.networkBase;
  resetExplorerForTests();
});

describe('network selector', () => {
  it('shows mainnet as the current network on the default pages and links to the same view on testnet', async () => {
    page('');
    expect(await selector('/blocks')).toEqual([
      { name: 'Mainnet', href: '/blocks', current: true },
      { name: 'Testnet', href: '/testnet/blocks', current: false },
    ]);
    expect(useExplorer().state.apiBase).toBe('https://explorer.lotus.net');
  });

  it('shows testnet as the current network under its path and links back', async () => {
    page('/testnet');
    expect(await selector('/tx/' + h)).toEqual([
      { name: 'Mainnet', href: '/transactions', current: false },
      { name: 'Testnet', href: '/testnet/transactions', current: true },
    ]);
    expect(useExplorer().state.apiBase).toBe('https://explorer.lotus.net/testnet');
    expect(networkBase()).toBe('/testnet');
  });

  it('is absent when the host serves one network', async () => {
    page('', []);
    expect(await selector('/blocks')).toEqual([]);
    page('', [list[0]]);
    expect(await selector('/blocks')).toEqual([]);
  });
});

describe('requests stay on the page\'s network', () => {
  it('opens the watch stream under the network path', () => {
    page('/testnet');
    const opened: string[] = [];
    vi.stubGlobal('EventSource', class { constructor(url: string) { opened.push(url); } close() {} });
    window.EventSource = globalThis.EventSource;
    const events = new WatchEvents(new AbortController().signal);
    events.track(() => undefined, () => undefined)({ txids: [h] });
    expect(opened).toEqual(['/testnet/api/v1/explorer/watch-events?txid=' + h]);
  });
});

describe('a record missing on this network', () => {
  it('offers the other network, at the same address', () => {
    page('');
    const assign = vi.fn();
    vi.stubGlobal('location', { pathname: '/tx/' + h, search: '?by=hash', assign });
    const explorer = useExplorer();
    explorer.reportError(new ApiError(404, 'not_in_covered_chain', 'Not found'), '/tx/' + h, false);
    expect(explorer.state.notice?.action?.label).toBe('Look on Testnet');
    explorer.state.notice?.action?.run();
    expect(assign).toHaveBeenCalledWith('/testnet/tx/' + h + '?by=hash');
  });

  it('offers nothing for a list page or on a single-network host', () => {
    page('');
    vi.stubGlobal('location', { pathname: '/economics', search: '', assign: vi.fn() });
    const explorer = useExplorer();
    explorer.reportError(new ApiError(404, 'not_found', 'Not found'), '/price', false);
    expect(explorer.state.notice?.action).toBeUndefined();
    page('', []);
    vi.stubGlobal('location', { pathname: '/tx/' + h, search: '', assign: vi.fn() });
    explorer.reportError(new ApiError(404, 'not_found', 'Not found'), '/tx/' + h, false);
    expect(explorer.state.notice?.action).toBeUndefined();
  });
});
