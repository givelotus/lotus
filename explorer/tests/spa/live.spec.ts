import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import LivePage from '~/pages/live.vue';
import LiveSnowstormCanvas from '~/components/LiveSnowstormCanvas.vue';
import { resetExplorerForTests, useExplorer } from '~/composables/useExplorer';
import { ApiError } from '~~/src/client';

class FakeEventSource extends EventTarget {
  static instances: FakeEventSource[] = [];
  url: string;
  readyState = 1;
  closed = false;
  constructor(url: string) {
    super();
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(type: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

const TX1 = 'ab'.repeat(32);
const BLK1 = 'cd'.repeat(32);

describe('/live page', () => {
  const originalEventSource = globalThis.EventSource;

  afterEach(() => {
    FakeEventSource.instances = [];
    globalThis.EventSource = originalEventSource;
    resetExplorerForTests();
  });

  it('renders clean unavailable state and opens no stream when liveTraffic is disabled', () => {
    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
    const explorer = useExplorer();
    explorer.state.config.liveTraffic = false;

    const wrapper = mount(LivePage);
    expect(wrapper.find('[data-testid="live-disabled-state"]').exists()).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(0);
    wrapper.unmount();
  });

  it('connects to SSE, renders live tx/block activity, toggles controls, and falls back pending -> confirmed on 404', async () => {
    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
    const explorer = useExplorer();
    explorer.state.config.liveTraffic = true;
    const getSpy = vi.fn(async (path: string) => {
      if (path.endsWith('/pending')) throw new ApiError('Not found', 404, path);
      return {
        api_version: '1',
        data: {
          total_output_atoms: '2500000',
          fee_atoms: '1000',
          size: 210,
          has_token: true,
          has_covenant: false,
          block_height: '55',
        },
      };
    });
    explorer.client.value = { get: getSpy } as unknown as typeof explorer.client.value;

    const wrapper = mount(LivePage);
    await nextTick();
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0]!.url).toBe('/api/v1/explorer/live-events');

    const es = FakeEventSource.instances[0]!;
    es.emit('snapshot', {
      height: '54',
      block_id: BLK1,
      block_time: Math.floor(Date.now() / 1000) - 30,
      mempool: { tx_count: 2, bytes: 512 },
      tps_10s: 0.4,
      sampled: false,
      server_time_ms: Date.now(),
    });
    es.emit('tx', { kind: 'tx', type: 'added', txid: TX1 });
    es.emit('tx', { kind: 'tx', type: 'status', txid: TX1, status: 'frozen' });
    es.emit('tx_meta', {
      txid: TX1,
      total_output_atoms: '2500000',
      fee_atoms: '1000',
      size: 210,
      has_token: true,
      has_covenant: false,
      is_coinbase: false,
      tx_status: 'frozen',
    });
    await nextTick();

    expect(wrapper.text()).toContain('54');
    expect(wrapper.text()).toContain(TX1.slice(0, 12));
    expect(wrapper.text()).toContain('Snowstorm (pre-consensus)');

    // Toggle legend and pause
    await wrapper.find('[data-testid="live-legend-btn"]').trigger('click');
    expect(wrapper.find('[data-testid="live-legend-card"]').exists()).toBe(true);
    await wrapper.find('[data-testid="live-pause-btn"]').trigger('click');
    expect(wrapper.find('[data-testid="live-status-badge"]').text()).toContain('Paused');

    // Click recent activity item -> triggers pending -> confirmed 404 fallback
    await wrapper.find('.live-activity__btn').trigger('click');
    await nextTick();
    await nextTick();
    expect(getSpy).toHaveBeenCalledWith(`/transactions/by-id/${TX1}/pending`, expect.any(AbortSignal));
    expect(getSpy).toHaveBeenCalledWith(`/transactions/by-id/${TX1}`, expect.any(AbortSignal));

    // Block arrival updates recent blocks
    es.emit('block', { kind: 'block', type: 'connected', block_id: BLK1, height: '55', timestamp: Math.floor(Date.now() / 1000) });
    await nextTick();
    expect(wrapper.text()).toContain('#55');

    wrapper.unmount();
    expect(es.closed).toBe(true);
  });

  function openLive() {
    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
    useExplorer().state.config.liveTraffic = true;
    const wrapper = mount(LivePage);
    const es = FakeEventSource.instances[0]!;
    const canvas = wrapper.findComponent(LiveSnowstormCanvas);
    return {
      wrapper,
      es,
      drawn: () => (canvas.vm as unknown as { drawn: () => { mempool: number; snowstorm: number } }).drawn(),
      rows: () => wrapper.findAll('.live-activity__txid').map(row => row.text().slice(0, 4)),
      tile: () => wrapper.findAll('.stat-tile').find(tile => tile.text().includes('Mempool'))!.text(),
    };
  }
  const id = (n: number) => n.toString(16).padStart(4, '0').repeat(16);
  const snapshot = (mempool: { tx_count: number; bytes: number } | null) => ({
    height: '109', block_id: BLK1, block_time: 1, mempool, tps_10s: 0, sampled: false, server_time_ms: Date.now(),
  });
  const waiting = (n: number, tx_status = 'unconfirmed') => ({
    txid: id(n), total_output_atoms: '2000', fee_atoms: '1000', size: 694, has_token: false, has_covenant: false, is_coinbase: false, tx_status,
  });

  it('shows what was already waiting, once, until it is mined or dropped', async () => {
    const { wrapper, es, drawn, rows, tile } = openLive();
    await nextTick();
    expect(tile()).toContain('Loading…');

    // The stream reconnects every few minutes and sends the list again.
    for (let i = 0; i < 2; i++) {
      es.emit('snapshot', snapshot({ tx_count: 1, bytes: 694 }));
      es.emit('waiting', { txs: [waiting(1)] });
      await nextTick();
      expect(tile()).toMatch(/1 tx(?!s)/);
      expect(rows()).toEqual([id(1).slice(0, 4)]);
      expect(drawn()).toEqual({ mempool: 1, snowstorm: 0 });
      expect(wrapper.text()).not.toContain('Quiet network');
      expect(wrapper.find('[data-testid="live-partial-note"]').exists()).toBe(false);
    }

    es.emit('waiting', { txs: [waiting(3), waiting(2, 'frozen'), waiting(1)] });
    await nextTick();
    expect(drawn()).toEqual({ mempool: 2, snowstorm: 1 });
    expect(wrapper.findAll('.live-activity__item')[1]!.text()).toContain('Snowstorm');

    // The inspector shows what the list already says about it.
    await wrapper.findAll('.live-activity__btn')[2]!.trigger('click');
    await vi.waitFor(() => expect(document.body.textContent).toContain('694 B'));
    expect(document.body.textContent).toContain('0.002 ');

    // A block takes only what it includes.
    es.emit('block', { kind: 'block', type: 'connected', block_id: BLK1, height: '110', timestamp: 2 });
    await nextTick();
    expect(rows()).toHaveLength(3);
    es.emit('mined', { txids: [id(2)], mempool: { tx_count: 2, bytes: 1388 } });
    await nextTick();
    expect(rows()).toEqual([id(3).slice(0, 4), id(1).slice(0, 4)]);
    expect(drawn()).toEqual({ mempool: 2, snowstorm: 0 });
    expect(tile()).toContain('2 txs');

    es.emit('tx', { kind: 'tx', type: 'removed', txid: id(3), mempool: { tx_count: 1, bytes: 694 } });
    // Left while the page was disconnected.
    es.emit('waiting', { txs: [] });
    es.emit('stats', snapshot({ tx_count: 0, bytes: 0 }));
    await nextTick();
    expect(rows()).toEqual([]);
    expect(drawn()).toEqual({ mempool: 0, snowstorm: 0 });
    expect(wrapper.text()).toContain('Quiet network');
    wrapper.unmount();
  });

  it('says in the picture that nothing is frozen, and what the last block took', async () => {
    const { wrapper, es } = openLive();
    const empty = () => wrapper.find('[data-testid="live-storm-empty"]');
    // Not before the page knows what is waiting.
    expect(empty().exists()).toBe(false);
    es.emit('snapshot', snapshot({ tx_count: 2, bytes: 1388 }));
    await nextTick();
    expect(empty().exists()).toBe(false);
    es.emit('waiting', { txs: [waiting(2), waiting(1)] });
    await nextTick();
    expect(empty().text()).toContain('Snowstorm runs only when enough nodes take part.');
    expect(wrapper.get('.live-canvas').attributes('aria-label')).toBe('2 transactions blowing in the mempool, 0 frozen together by Snowstorm');
    es.emit('tx', { kind: 'tx', type: 'status', txid: id(1), status: 'frozen' });
    await nextTick();
    expect(empty().exists()).toBe(false);
    es.emit('block', { kind: 'block', type: 'connected', block_id: BLK1, height: '110', timestamp: 2 });
    es.emit('mined', { txids: [id(1)], mempool: { tx_count: 1, bytes: 694 } });
    await nextTick();
    expect(wrapper.get('.live-canvas-wrap').text()).toContain('Block 110 took in 1 of these');
    expect(empty().exists()).toBe(true);
    wrapper.unmount();
  });

  it('lets the keyboard go from flake to flake and open one', async () => {
    const { wrapper, es } = openLive();
    es.emit('snapshot', snapshot({ tx_count: 3, bytes: 2000 }));
    es.emit('waiting', { txs: [waiting(3), waiting(2), waiting(1)] });
    await nextTick();
    const keys = wrapper.get('[data-testid="live-scene-keys"]');
    const named = () => wrapper.get('.live-canvas__tooltip').text().slice(0, 4);
    await keys.trigger('focus');
    expect(named()).toBe('0003');
    await keys.trigger('keydown', { key: 'ArrowRight' });
    expect(named()).toBe('0002');
    expect(keys.attributes('aria-label')).toContain('waiting in the mempool');
    await keys.trigger('keydown', { key: 'End' });
    expect(named()).toBe('0001');
    await keys.trigger('click');
    await vi.waitFor(() => expect(document.body.textContent).toContain(id(1)));
    // It left while the keyboard was on it.
    es.emit('tx', { kind: 'tx', type: 'removed', txid: id(1) });
    await nextTick();
    expect(wrapper.find('.live-canvas__tooltip').exists()).toBe(false);
    wrapper.unmount();
  });

  /** Counts what the page draws: every picture, and every image in the last one. */
  function countDrawing() {
    const seen = { pictures: 0, images: 0 };
    const context = new Proxy({}, {
      get: (_, name) => {
        if (name === 'drawImage') return () => { seen.images++; };
        if (String(name).startsWith('create')) return () => ({ addColorStop() {} });
        return () => undefined;
      },
      set: () => true,
    });
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      if (this.classList.contains('live-canvas')) {
        seen.pictures++;
        seen.images = 0;
      }
      return context as never;
    });
    return { seen, restore: () => spy.mockRestore() };
  }

  it('keeps nothing of what left while it is paused', async () => {
    const { seen, restore } = countDrawing();
    const { wrapper, es } = openLive();
    try {
      await wrapper.get('[data-testid="live-pause-btn"]').trigger('click');
      for (let block = 0; block < 10; block++) {
        const txs = Array.from({ length: 50 }, (_, i) => waiting(1 + block * 50 + i));
        es.emit('waiting', { txs });
        es.emit('mined', { txids: txs.slice(1).map(tx => tx.txid), mempool: null });
        es.emit('tx', { kind: 'tx', type: 'removed', txid: txs[0]!.txid });
      }
      es.emit('waiting', { txs: [waiting(999)] });
      expect(seen.pictures).toBeGreaterThan(10);
      expect(seen.images).toBeLessThan(5);
    } finally {
      wrapper.unmount();
      restore();
    }
  });

  it('draws nothing in a hidden tab, and the current state when it is shown', async () => {
    const { seen, restore } = countDrawing();
    const { wrapper, es, drawn } = openLive();
    const show = (hidden: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      await wrapper.get('[data-testid="live-pause-btn"]').trigger('click');
      show(true);
      const before = seen.pictures;
      es.emit('waiting', { txs: [waiting(2), waiting(1)] });
      es.emit('mined', { txids: [id(1)], mempool: null });
      expect(drawn()).toEqual({ mempool: 1, snowstorm: 0 });
      expect(seen.pictures).toBe(before);
      show(false);
      expect(seen.pictures).toBe(before + 1);
    } finally {
      Reflect.deleteProperty(document, 'hidden');
      wrapper.unmount();
      restore();
    }
  });

  it('does no animation work while hidden, paused or calm', async () => {
    let frames = 0;
    vi.stubGlobal('requestAnimationFrame', () => ++frames);
    const { wrapper, es, drawn } = openLive();
    const seen = (hidden: boolean) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      expect(frames).toBe(1);
      seen(true);
      es.emit('waiting', { txs: [waiting(2), waiting(1)] });
      expect(drawn()).toEqual({ mempool: 2, snowstorm: 0 });
      await wrapper.get('[data-testid="live-pause-btn"]').trigger('click');
      seen(false);
      expect(frames).toBe(1);
      await wrapper.get('[data-testid="live-calm-btn"]').trigger('click');
      await wrapper.get('[data-testid="live-pause-btn"]').trigger('click');
      expect(frames).toBe(1);
      await wrapper.get('[data-testid="live-calm-btn"]').trigger('click');
      expect(frames).toBe(2);
    } finally {
      Reflect.deleteProperty(document, 'hidden');
      wrapper.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('says how many are waiting when it cannot show them all', async () => {
    const { wrapper, es, drawn, rows } = openLive();
    es.emit('snapshot', snapshot({ tx_count: 4312, bytes: 1_000_000 }));
    es.emit('waiting', { txs: Array.from({ length: 250 }, (_, i) => waiting(4312 - i)) });
    await nextTick();
    expect(rows()).toHaveLength(28);
    expect(drawn().mempool).toBe(250);
    const note = () => wrapper.get('[data-testid="live-partial-note"]').text();
    expect(note()).toBe('Listing the newest 28 of 4,312 waiting transactions; the scene above shows the newest 250.');
    const label = () => wrapper.get('.live-canvas').attributes('aria-label');
    const empty = () => wrapper.get('[data-testid="live-storm-empty"]').text();
    expect(label()).toBe('The newest 250 of 4,312 waiting transactions: 250 blowing in the mempool, 0 frozen together by Snowstorm');
    expect(empty()).toContain('None of the newest 250 transactions are frozen together right now.');
    es.emit('snapshot', snapshot({ tx_count: 40, bytes: 1000 }));
    es.emit('waiting', { txs: Array.from({ length: 40 }, (_, i) => waiting(40 - i)) });
    await nextTick();
    expect(note()).toBe('Listing the newest 28 of 40 waiting transactions; the scene above shows them all.');
    expect(label()).toBe('40 transactions blowing in the mempool, 0 frozen together by Snowstorm');
    expect(empty()).toContain('No transactions are frozen together right now.');
    wrapper.unmount();
  });

  it('says the count is unavailable instead of calling the network quiet', async () => {
    const { wrapper, es, tile } = openLive();
    es.emit('snapshot', snapshot(null));
    await nextTick();
    expect(tile()).toContain('Unavailable right now');
    expect(wrapper.text()).not.toContain('Quiet network');
    expect(wrapper.text()).not.toContain('Cached every');
    wrapper.unmount();
  });

  describe('when the server refuses the stream', () => {
    let code = 503;
    const probe = vi.fn<(url: string, init: RequestInit) => Promise<{ status: number }>>(async () => ({ status: code }));

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      vi.stubGlobal('fetch', probe);
      probe.mockClear();
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    const badge = (wrapper: ReturnType<typeof openLive>['wrapper']) => wrapper.get('[data-testid="live-status-badge"]').text();
    const refuse = (es: FakeEventSource) => {
      es.readyState = 2;
      es.dispatchEvent(new Event('error'));
    };

    it('keeps retrying, spaced out, and recovers without a reload', async () => {
      code = 503;
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const { wrapper, es, rows } = openLive();
      refuse(es);
      await nextTick();
      expect(badge(wrapper)).toBe('Reconnecting…');
      expect(wrapper.text()).toContain('Reconnecting to the live stream…');
      const waits = [];
      for (let i = 0, last = Date.now(); i < 6; i++) {
        while (probe.mock.calls.length === i) await vi.advanceTimersByTimeAsync(1000);
        waits.push(Date.now() - last);
        last = Date.now();
      }
      expect(waits).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
      expect(badge(wrapper)).toBe('Reconnecting…');

      code = 200;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(probe.mock.calls.at(-1)![1].signal!.aborted).toBe(true);
      expect(FakeEventSource.instances).toHaveLength(2);
      const next = FakeEventSource.instances[1]!;
      next.emit('snapshot', snapshot({ tx_count: 1, bytes: 694 }));
      next.emit('waiting', { txs: [waiting(1)] });
      await nextTick();
      expect(badge(wrapper)).toBe('Connected');
      expect(rows()).toHaveLength(1);

      // A dropped stream comes back too, and the waits start over.
      next.readyState = 0;
      next.dispatchEvent(new Event('error'));
      expect(next.closed).toBe(true);
      await vi.advanceTimersByTimeAsync(5000);
      expect(FakeEventSource.instances).toHaveLength(3);

      refuse(FakeEventSource.instances[2]!);
      wrapper.unmount();
      const asked = probe.mock.calls.length;
      await vi.advanceTimersByTimeAsync(120_000);
      expect(probe.mock.calls).toHaveLength(asked);
      expect(FakeEventSource.instances).toHaveLength(3);
    });

    it('does not retry at the same moment on every page', async () => {
      const wait = async (random: number) => {
        probe.mockClear();
        FakeEventSource.instances = [];
        vi.spyOn(Math, 'random').mockReturnValue(random);
        const { wrapper, es } = openLive();
        const started = Date.now();
        refuse(es);
        while (!probe.mock.calls.length) await vi.advanceTimersByTimeAsync(100);
        wrapper.unmount();
        return Date.now() - started;
      };
      expect([await wait(0), await wait(0.5), await wait(0.98)]).toEqual([5000, 3800, 2600]);
    });

    it('says so when the instance has no live stream, and recovers if it gets one', async () => {
      code = 404;
      const { wrapper, es } = openLive();
      refuse(es);
      await nextTick();
      expect(badge(wrapper)).toBe('Reconnecting…');
      await vi.advanceTimersByTimeAsync(5000);
      expect(probe).toHaveBeenCalledTimes(1);
      expect(badge(wrapper)).toBe('No live stream');
      expect(wrapper.text()).toContain('This explorer is not serving a live stream.');
      code = 200;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(FakeEventSource.instances).toHaveLength(2);
      FakeEventSource.instances[1]!.emit('snapshot', snapshot({ tx_count: 0, bytes: 0 }));
      await nextTick();
      expect(badge(wrapper)).toBe('Connected');
      wrapper.unmount();
    });

    it('does not present old transactions as current', async () => {
      const { wrapper, es, rows, drawn } = openLive();
      es.emit('snapshot', snapshot({ tx_count: 1, bytes: 694 }));
      es.emit('waiting', { txs: [waiting(1)] });
      await nextTick();
      expect(wrapper.find('[data-testid="live-stale-note"]').exists()).toBe(false);
      es.readyState = 0;
      es.dispatchEvent(new Event('error'));
      await nextTick();
      expect(wrapper.get('[data-testid="live-stale-note"]').text()).toContain('Not live');
      await vi.advanceTimersByTimeAsync(5000);

      // Connected again, but the mempool cannot be read.
      FakeEventSource.instances[1]!.emit('snapshot', snapshot(null));
      await nextTick();
      expect(badge(wrapper)).toBe('Connected');
      expect(rows()).toEqual([]);
      expect(drawn()).toEqual({ mempool: 0, snowstorm: 0 });
      expect(wrapper.text()).toContain('The waiting transactions are unavailable right now.');
      wrapper.unmount();
    });
  });
});
