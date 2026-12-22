import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import LivePage from '~/pages/live.vue';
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
      mempool_tx_count: 2,
      mempool_bytes: 512,
      min_fee_per_kb_atoms: '1000',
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
});
