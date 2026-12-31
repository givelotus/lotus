import { ref, shallowRef } from 'vue';
import { ApiError, PinnedView, object, type Json, type ObjectValue, type RecordView } from '~~/src/client';
import { describeLoadError } from '~/utils/legacy-render';

/** Reads the page at a cursor; null is the first. */
type ReadPage = (view: RecordView, cursor: string | null) => Promise<ObjectValue>;

/** A list the API answers in pages, read one page at a time. MoreButton asks for the next. */
export function useRecordPages() {
  const items = shallowRef<ObjectValue[]>([]);
  const next = ref<string | null>(null);
  const loading = ref(false);
  /** Why the last page asked for did not come. */
  const failed = ref<string | null>(null);
  let view: RecordView;
  let read: ReadPage;

  async function page(from: RecordView, cursor: string | null) {
    const data = await read(from, cursor);
    const following = data.next_cursor;
    if (typeof data.exhausted !== 'boolean' || !(following === null || typeof following === 'string') || (!data.exhausted && following === null)) {
      throw new Error('Invalid page continuation');
    }
    if (following !== null && following === cursor) throw new Error('Nonadvancing cursor');
    return { rows: (data.items as Json[]).map(object), following };
  }

  /**
   * The rows with one page more. A cursor holds only while the chain stands
   * still: after a new block the list is read again from its start, as far as
   * it was, and one page on.
   */
  async function longer() {
    try {
      const { rows, following } = await page(view, next.value);
      return { rows: [...items.value, ...rows], following, from: view };
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409 && view instanceof PinnedView) || view.signal.aborted) throw error;
      const from = new PinnedView(view.client, view.signal), shown = items.value.length;
      let { rows, following } = await page(from, null);
      while (following !== null && rows.length <= shown) {
        const more = await page(from, following);
        rows = [...rows, ...more.rows];
        following = more.following;
      }
      return { rows, following, from };
    }
  }

  return {
    items, next, loading, failed,
    /** Reads the first page of a route, or of what `source` reads. */
    async start(from: RecordView, source: string | ReadPage) {
      const own: ReadPage = read = typeof source === 'string' ? (at, cursor) => at.get(withCursor(source, cursor)).then(env => env.data) : source;
      view = from;
      loading.value = false;
      failed.value = null;
      const { rows, following } = await page(from, null);
      if (own !== read) return; // The list was started again meanwhile.
      items.value = rows;
      next.value = following;
    },
    async more() {
      if (next.value === null || loading.value || view.signal.aborted) return;
      const own = read;
      loading.value = true;
      failed.value = null;
      try {
        const { rows, following, from } = await longer();
        if (own !== read) return;
        view = from;
        items.value = rows;
        next.value = following;
      } catch (error) {
        if (own === read && !view.signal.aborted) failed.value = describeLoadError(error, { route: '', hasPrevious: false }).message;
      } finally {
        if (own === read) loading.value = false;
      }
    },
    reset() { items.value = []; next.value = null; failed.value = null; },
  };
}

function withCursor(route: string, cursor: string | null): string {
  if (cursor === null) return route;
  const url = new URL(route, 'http://local');
  url.searchParams.set('cursor', cursor);
  return url.pathname + url.search;
}
