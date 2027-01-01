import { beforeEach, describe, expect, it } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { usePageLoad } from '~/composables/usePageLoad';
import { connect, resetExplorerForTests, useExplorer } from '~/composables/useExplorer';
import { mountPage } from './mount-page';

beforeEach(() => {
  resetExplorerForTests();
  connect('http://127.0.0.1:9000', false);
});

describe('a page that is being left', () => {
  async function open() {
    const loads: { signal: AbortSignal; done: () => void; fail: (error: Error) => void }[] = [];
    let page!: ReturnType<typeof usePageLoad>;
    const component = defineComponent({
      setup() {
        page = usePageLoad(() => 'key', ({ signal }) => new Promise<void>((done, fail) => { loads.push({ signal, done, fail }); }));
        return () => h('p');
      },
    });
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:any(.*)*', component }] });
    await router.push('/one');
    const wrapper = mountPage(component, { global: { plugins: [router] } });
    return { loads, page, router, wrapper, state: useExplorer().state };
  }

  it('stops its load, starts no other, and leaves the shared sign and notice alone', async () => {
    const { loads, page, router, wrapper, state } = await open();
    expect(state.busy).toBe(true);
    await router.push('/two');
    await flushPromises();
    expect(loads[0]!.signal.aborted).toBe(true);
    // The next page takes over.
    state.busy = true;
    loads[0]!.fail(new Error('late'));
    await flushPromises();
    await page.reload();
    page.reportSecondary(new Error('late'));
    wrapper.unmount();
    expect(loads).toHaveLength(1);
    expect(state.busy).toBe(true);
    expect(state.notice).toBeNull();
  });

  it('keeps working when the navigation is refused, and loads again when it is undone', async () => {
    const { loads, page, router, wrapper, state } = await open();
    const allow = router.beforeEach(() => false);
    await router.push('/two');
    allow();
    expect(loads[0]!.signal.aborted).toBe(false);
    loads[0]!.done();
    await flushPromises();
    expect(page.ready.value).toBe(true);
    expect(state.busy).toBe(false);
    await router.push('/two');
    await flushPromises();
    await router.push('/one');
    await flushPromises();
    expect(loads).toHaveLength(2);
    expect(state.busy).toBe(true);
    loads[1]!.done();
    await flushPromises();
    expect(state.busy).toBe(false);
    wrapper.unmount();
  });
});
