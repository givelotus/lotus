import { onBeforeUnmount, ref, watch, type WatchSource } from 'vue';
import { ApiError, type Client, type PinnedView } from '~~/src/client';
import { useExplorer } from './useExplorer';

export interface LoadContext {
  pinned: PinnedView;
  client: Client;
  signal: AbortSignal;
}

/**
 * Runs a page loader whenever `source` changes, mirroring the vanilla
 * navigate(): abort the previous observation, pin a fresh snapshot, retry once
 * on a 409 snapshot change, keep the previous result visible on a 503, and
 * surface every other failure in the shared notice with a Retry action.
 */
export function usePageLoad(source: WatchSource<string>, load: (ctx: LoadContext) => Promise<void>, onReset?: () => void) {
  const explorer = useExplorer();
  const ready = ref(false);
  const loading = ref(false);
  let controller: AbortController | undefined;
  let currentKey = '';

  async function run(key: string, retry = 0): Promise<void> {
    controller?.abort();
    const own = controller = new AbortController();
    currentKey = key;
    loading.value = true;
    explorer.state.busy = true;
    explorer.setNotice(null);
    try {
      const client = explorer.requireClient();
      const pinned = explorer.pinnedView(own.signal);
      await load({ pinned, client, signal: own.signal });
      own.signal.throwIfAborted();
      ready.value = true;
      explorer.state.stale = false;
      explorer.setNotice(null);
    } catch (error) {
      if (own.signal.aborted) return;
      if (error instanceof ApiError && error.status === 409 && retry < 1) {
        return run(key, retry + 1);
      }
      const hasPrevious = ready.value;
      if (!(error instanceof ApiError && error.status === 503)) {
        ready.value = false;
        onReset?.();
      }
      explorer.reportError(error, key, hasPrevious, () => void run(currentKey));
    } finally {
      if (controller === own) {
        loading.value = false;
        explorer.state.busy = false;
      }
    }
  }

  // A page reads its route with Nuxt's useRoute, which stays at the page's own
  // address while the next page loads, so leaving does not load it again.
  let first: Promise<void> | undefined;
  watch(source, key => { const loaded = run(key); first ??= loaded; }, { immediate: true });
  onBeforeUnmount(() => {
    controller?.abort();
    if (loading.value) explorer.state.busy = false;
  });

  return {
    /**
     * Pages end their setup with `await load.settled`: NuxtPage then keeps the
     * page before it on the screen until this one has loaded or failed, and
     * swaps them in one go. Nothing is there to keep when the site opens, so
     * its first page shows at once.
     */
    settled: explorer.state.started ? first : undefined,
    ready,
    loading,
    reload: () => run(currentKey),
    /** Shows a paging/secondary-load failure without clearing the page. */
    reportSecondary(error: unknown) {
      if (controller?.signal.aborted) return;
      explorer.reportError(error, currentKey, true, () => void run(currentKey));
    },
  };
}
