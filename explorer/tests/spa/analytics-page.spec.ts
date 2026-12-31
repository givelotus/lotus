import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createMemoryHistory, createRouter, type RouteLocationNormalized } from 'vue-router';
import ChartPage from '~/pages/charts/[id].vue';
import StatsPage from '~/pages/stats.vue';
import routerOptions from '~/router.options';
import { connect, resetExplorerForTests } from '~/composables/useExplorer';
import { envelope, history, stats } from '../analytics-fixtures.mjs';
import { mountPage } from './mount-page';

beforeEach(() => {
  resetExplorerForTests();
  connect('http://127.0.0.1:9000', false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('chart range changes', () => {
  it('keep the scroll position on pages that redraw in place', () => {
    const at = (path: string, keep: boolean) => ({ path, hash: '', meta: keep ? { keepScrollOnQuery: true } : {} }) as unknown as RouteLocationNormalized;
    const scroll = routerOptions.scrollBehavior!;
    expect(scroll(at('/stats', true), at('/stats', true), null)).toBe(false);
    expect(scroll(at('/stats', true), at('/blocks', false), null)).toEqual({ top: 0 });
    expect(scroll(at('/blocks', false), at('/blocks', false), null)).toEqual({ top: 0 });
  });

  // In the last hour of a UTC day the last 24 hours are that whole day, so the page
  // names the days alone. The clock is fixed: the text must not depend on when this runs.
  it.each([
    ['during a day', '2026-12-29T14:28:47Z', 'UTC range: 2026-12-28 15:00 to 2026-12-29 15:00 UTC (end exclusive) · Through block 1000.', ['2026-12-28', '2026-12-30']],
    ['in the last hour of a day', '2026-12-29T23:28:47Z', 'UTC range: 2026-12-29 to 2026-12-30 (end exclusive) · Through block 1000.', ['2026-12-29', '2026-12-30']],
  ])('update the chart in place without rebuilding the page or refetching current figures, %s', async (_, now, rangeText, days) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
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
    const wrapper = mountPage(StatsPage, { global: { plugins: [router] } });
    await vi.waitFor(() => expect(wrapper.find('.analytics-plot-area').attributes('aria-valuemax')).toBe('5'));
    const section = wrapper.findAll('.analytics-panel')[1]!.element;
    // The page ends with the chart: no dump of the API's fields, only a link to them.
    const footer = wrapper.find('.analytics-footer');
    expect(section.nextElementSibling).toBe(footer.element);
    expect(footer.text()).toBe('Raw data');
    expect(footer.find('a').attributes('href')).toBe('/api/v1/explorer/stats');
    expect(wrapper.text()).not.toMatch(/Technical details|Canonical snapshot|Index coverage/);
    expect(wrapper.find('.analytics-hero-label').text()).toBe('Difficulty');
    expect(calls.filter(path => path === '/stats')).toHaveLength(1);

    await router.push('/stats?metric=difficulty&range=24h');
    await flushPromises();
    // The previous chart stays in place while the new range loads.
    expect(wrapper.element.contains(section)).toBe(true);
    await vi.waitFor(() => expect(wrapper.find('.analytics-plot-area').attributes('aria-valuemax')).toBe('22'));
    expect(wrapper.element.contains(section)).toBe(true);
    expect(wrapper.find('.analytics-ranges [aria-current]').text()).toBe('24 hours');
    expect(calls.filter(path => path === '/stats')).toHaveLength(1);
expect(wrapper.find('.analytics-observed').text()).toBe(rangeText);
    // The date inputs show the UTC days of the range on the chart.
    expect(wrapper.findAll('.analytics-dates-inline input').map(input => (input.element as HTMLInputElement).value)).toEqual(days);

    await router.push('/stats?metric=hashrate&range=24h');
    await vi.waitFor(() => expect(wrapper.find('.analytics-hero-label').text()).toBe('Estimated hashrate'));
    expect(wrapper.element.contains(section)).toBe(true);
    expect(calls.filter(path => path === '/stats')).toHaveLength(2);
    wrapper.unmount();
  });

  it('draw the issuance of each block under the running total, over the same range', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (!url.pathname.endsWith('/history')) return Response.json(envelope({ ...stats, rewards: { ...stats.rewards, height: '999', total_subsidy_atoms: '10702713423447' } }));
      asked.push([url.searchParams.get('interval'), url.searchParams.get('from'), url.searchParams.get('to')].join(' '));
      return Response.json(envelope(history(url)));
    }));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/stats', component: StatsPage }] });
    const range = '&range=custom&from=2026-11-01&to=2026-11-08';
    await router.push('/stats?metric=issuance' + range);
    await router.isReady();
    const wrapper = mountPage(StatsPage, { global: { plugins: [router] } });
    const panels = () => wrapper.findAll('.analytics-panel');
    await vi.waitFor(() => expect(panels()[2]?.find('.analytics-plot-area').exists()).toBe(true));
    const below = panels()[2]!;
    expect(panels()[1]!.element.nextElementSibling).toBe(below.element);
    expect(below.element.nextElementSibling).toBe(wrapper.find('.analytics-footer').element);
    expect(below.find('h3').text()).toBe('Issuance per block history');
    expect(below.find('.analytics-hero').text()).toMatch(/^Issuance, latest block10.*XPIBlock 999\.$/);
    expect(below.find('.analytics-controls').exists()).toBe(false);
    expect(below.find('.analytics-observed').text()).toContain('2026-11-01 to 2026-11-08');
    expect(asked).toEqual(['1d 2026-11-01 2026-11-08', 'block 2026-11-01 2026-11-08']);

    // Another range changes both charts; another metric has no second one.
    await router.push('/stats?metric=issuance&range=custom&from=2026-11-02&to=2026-11-05');
    await vi.waitFor(() => expect(panels()[2]!.find('.analytics-observed').text()).toContain('2026-11-02 to 2026-11-05'));
    await router.push('/stats?metric=block-issuance' + range);
    await vi.waitFor(() => expect(panels()[1]!.find('h3').text()).toBe('Issuance per block history'));
    expect(panels()).toHaveLength(2);
    const names = wrapper.findAll('#analytics-metric-select option').map(option => option.text());
    expect(names).toEqual(expect.arrayContaining(['Issuance per block', 'Gross issuance per hour or day', 'Net issuance per hour or day']));
    await router.push('/stats?metric=issuance' + range);
    await vi.waitFor(() => expect(panels()[2]?.find('.analytics-observed').text()).toContain('2026-11-01 to 2026-11-08'));
    wrapper.unmount();
  });

  it('give a chart its own page with its values, and a way back at the range chosen there', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => Response.json(envelope(history(new URL(input))))));
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/charts/:id', component: ChartPage }, { path: '/:rest(.*)*', component: StatsPage }] });
    await router.push('/charts/difficulty?range=7d');
    await router.isReady();
    const wrapper = mountPage(ChartPage, { global: { plugins: [router] } });
    await vi.waitFor(() => expect(wrapper.findAll('.analytics-table tbody tr')).toHaveLength(6));
    expect(wrapper.find('h2').text()).toBe('Difficulty');
    expect(wrapper.findAll('.analytics-table thead th').map(th => th.text())).toEqual(['Block', 'Value', 'Time (UTC)']);
    expect(wrapper.find('.analytics-table tbody a').attributes('href')).toBe('/block/7');
    expect(wrapper.find('.analytics-table tbody td:last-child').text()).toMatch(/ 00:37:21$/);
    expect(wrapper.find('.analytics-meta-row').text()).toContain('Each point is one block, at that block’s time.');
    expect(wrapper.find('.chart-page__back').text()).toBe('← Network statistics');
    await router.push('/charts/difficulty?range=24h');
    await vi.waitFor(() => expect(wrapper.findAll('.analytics-table tbody tr')).toHaveLength(23));
    expect(wrapper.find('.chart-page__back').attributes('href')).toBe('/stats?metric=difficulty&range=24h');
    wrapper.unmount();

    await router.push('/charts/nope');
    const unknown = mountPage(ChartPage, { global: { plugins: [router] } });
    await flushPromises();
    expect(unknown.text()).toContain('Unknown chart');
    unknown.unmount();
  });
});
