import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type RouteLocationNormalized } from 'vue-router';
import StatsPage from '~/pages/stats.vue';
import routerOptions from '~/router.options';
import { connect, resetExplorerForTests } from '~/composables/useExplorer';
import { envelope, history, stats } from '../analytics-fixtures.mjs';

beforeEach(() => {
  resetExplorerForTests();
  connect('http://127.0.0.1:9000', false);
});
afterEach(() => vi.unstubAllGlobals());

describe('chart range changes', () => {
  it('keep the scroll position on pages that redraw in place', () => {
    const at = (path: string, keep: boolean) => ({ path, hash: '', meta: keep ? { keepScrollOnQuery: true } : {} }) as unknown as RouteLocationNormalized;
    const scroll = routerOptions.scrollBehavior!;
    expect(scroll(at('/stats', true), at('/stats', true), null)).toBe(false);
    expect(scroll(at('/stats', true), at('/blocks', false), null)).toEqual({ top: 0 });
    expect(scroll(at('/blocks', false), at('/blocks', false), null)).toEqual({ top: 0 });
  });

  it('update the chart in place without rebuilding the page or refetching current figures', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      const path = url.pathname.replace('/api/v1/explorer', '');
      calls.push(path);
      if (path === '/stats') return Response.json(envelope(stats));
      if (path === '/stats/history') return Response.json(envelope(history(url)));
      throw new Error('Unexpected route ' + path);
    }));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/stats', component: StatsPage }] });
    await router.push('/stats?metric=difficulty&range=7d');
    await router.isReady();
    const wrapper = mount(StatsPage, { global: { plugins: [router] } });
    await vi.waitFor(() => expect(wrapper.findAll('.analytics-table tbody tr')).toHaveLength(7));
    const section = wrapper.findAll('.analytics-panel')[1]!.element;
    expect(wrapper.find('.analytics-hero-label').text()).toBe('Difficulty');
    expect(calls.filter(path => path === '/stats')).toHaveLength(1);

    await router.push('/stats?metric=difficulty&range=24h');
    await flushPromises();
    // The previous chart stays in place while the new range loads.
    expect(wrapper.element.contains(section)).toBe(true);
    await vi.waitFor(() => expect(wrapper.findAll('.analytics-table tbody tr')).toHaveLength(24));
    expect(wrapper.element.contains(section)).toBe(true);
    expect(wrapper.find('.analytics-ranges [aria-current]').text()).toBe('24 hours');
    expect(calls.filter(path => path === '/stats')).toHaveLength(1);
    expect(wrapper.find('.analytics-observed').text()).toMatch(/^UTC range: \d{4}-\d{2}-\d{2} \d{2}:00 to \d{4}-\d{2}-\d{2} \d{2}:00 UTC \(end exclusive\) · Through block 1000\.$/);
    // The date inputs show the UTC days of the range on the chart.
    const [from, to] = wrapper.findAll('.analytics-dates-inline input').map(input => (input.element as HTMLInputElement).value);
    const end = Math.floor(Date.now() / 3_600_000) * 3_600_000 + 3_600_000;
    expect(from).toBe(new Date(Math.floor((end - 86_400_000) / 86_400_000) * 86_400_000).toISOString().slice(0, 10));
    expect(to).toBe(new Date(Math.ceil(end / 86_400_000) * 86_400_000).toISOString().slice(0, 10));

    await router.push('/stats?metric=hashrate&range=24h');
    await vi.waitFor(() => expect(wrapper.find('.analytics-hero-label').text()).toBe('Estimated hashrate'));
    expect(wrapper.element.contains(section)).toBe(true);
    expect(calls.filter(path => path === '/stats')).toHaveLength(2);
    wrapper.unmount();
  });
});
