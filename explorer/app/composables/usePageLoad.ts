import { onBeforeUnmount, ref, watch, type WatchSource } from 'vue';
import { useRoute } from 'vue-router';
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
    const progress = setTimeout(() => {
      if (!own.signal.aborted && controller === own) explorer.setNotice({ message: 'Loading records…', error: false });
    }, 250);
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
        clearTimeout(progress);
        return run(key, retry + 1);
      }
      const hasPrevious = ready.value;
      if (!(error instanceof ApiError && error.status === 503)) {
        ready.value = false;
        onReset?.();
      }
      explorer.reportError(error, key, hasPrevious, () => void run(currentKey));
    } finally {
      clearTimeout(progress);
      if (controller === own) {
        loading.value = false;
        explorer.state.busy = false;
      }
    }
  }

  // NuxtPage remounts pages per path; ignore the source change that fires while
  // this page is leaving for another path.
  const route = useRoute();
  const ownPath = route?.path;
  watch(source, key => {
    if (route && route.path !== ownPath) return;
    void run(key);
  }, { immediate: true });
  onBeforeUnmount(() => {
    controller?.abort();
    explorer.state.busy = false;
  });

  return {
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
