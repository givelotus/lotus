import { onMounted, ref, shallowRef } from 'vue';
import { ApiError, PinnedView, object, type Json, type ObjectValue, type RecordView } from '~~/src/client';
import { describeLoadError } from '~/utils/legacy-render';

/** Reads the page at a cursor; null is the first. */
type ReadPage = (view: RecordView, cursor: string | null) => Promise<ObjectValue>;

/** What has been read of a list, from its start. */
interface Listed {
  rows: ObjectValue[];
  /** The answer that began the list, which can hold more than its rows. */
  first: ObjectValue | null;
  following: string | null;
  from: RecordView;
}

/** How many rows each list had, by the entry in the browser's history, for the way back to it. */
const lengths = new Map<string, number>();
function historyKey(name: string): string {
  const state = window.history.state as { visit?: string } | null;
  const visit = state?.visit ?? Math.random().toString(36);
  if (!state?.visit) window.history.replaceState({ ...state, visit }, '');
  return [visit, window.location.pathname, name].join(' ');
}

/**
 * A list the API answers in pages, read one page at a time. MoreButton asks
 * for the next. With a name, unique on its page, the list comes back as long
 * as it was when the reader returns to the page.
 */
export function useRecordPages(name?: string) {
  const items = shallowRef<ObjectValue[]>([]);
  const first = shallowRef<ObjectValue | null>(null);
  const next = ref<string | null>(null);
  const loading = ref(false);
  /** Why the last page asked for did not come. */
  const failed = ref<string | null>(null);
  let view: RecordView;
  let read: ReadPage;
  let turn = 0; // Counts the starts: an answer for an earlier one is dropped.

  const key = name === undefined ? null : historyKey(name);
  let before = key === null ? 0 : lengths.get(key) ?? 0;
  if (key !== null) onMounted(() => { before = 0; });

  async function readOn({ rows, first: head, following: cursor, from }: Listed): Promise<Listed> {
    const data = await read(from, cursor);
    const following = data.next_cursor;
    if (typeof data.exhausted !== 'boolean' || !(following === null || typeof following === 'string') || (!data.exhausted && following === null)) {
      throw new Error('Invalid page continuation');
    }
    if (following !== null && following === cursor) throw new Error('Nonadvancing cursor');
    return { rows: [...rows, ...(data.items as Json[]).map(object)], first: head ?? data, following, from };
  }
  async function readTo(list: Listed, count: number): Promise<Listed> {
    while (list.following !== null && list.rows.length < count) list = await readOn(list);
    return list;
  }
  const begin = (from: RecordView) => readOn({ rows: [], first: null, following: null, from });

  /**
   * The list with one page more. A cursor holds only while the chain stands
   * still: after a new block the list is read again from its start, as far as
   * it was, and one page on.
   */
  async function longer(): Promise<Listed> {
    try {
      return await readOn({ rows: items.value, first: first.value, following: next.value, from: view });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409 && view instanceof PinnedView) || view.signal.aborted) throw error;
      return readTo(await begin(new PinnedView(view.client, view.signal)), items.value.length + 1);
    }
  }

  function show(list: Listed) {
    view = list.from;
    first.value = list.first;
    items.value = list.rows;
    next.value = list.following;
    if (key !== null) lengths.set(key, list.rows.length);
  }

  return {
    items, first, next, loading, failed,
    /** Reads the first page of a route, or of what `source` reads. */
    async start(from: RecordView, source: string | ReadPage) {
      const own = ++turn;
      read = typeof source === 'string' ? (at, cursor) => at.get(withCursor(source, cursor)).then(env => env.data) : source;
      // The cursor belongs to the list before this one.
      next.value = null;
      loading.value = false;
      failed.value = null;
      let list = await begin(from);
      try {
        if (own === turn) list = await readTo(list, before);
      } catch (error) {
        // The first page is there: the rest can still come from the button.
        if (from.signal.aborted || (error instanceof ApiError && error.status === 409)) throw error;
      }
      if (own === turn) show(list);
    },
    async more() {
      if (next.value === null || loading.value || view.signal.aborted) return;
      const own = turn;
      loading.value = true;
      failed.value = null;
      try {
        const list = await longer();
        if (own === turn) show(list);
      } catch (error) {
        if (own === turn && !view.signal.aborted) failed.value = describeLoadError(error, { route: '', hasPrevious: false }).message;
      } finally {
        if (own === turn) loading.value = false;
      }
    },
    reset() { items.value = []; first.value = null; next.value = null; failed.value = null; },
  };
}

function withCursor(route: string, cursor: string | null): string {
  if (cursor === null) return route;
  const url = new URL(route, 'http://local');
  url.searchParams.set('cursor', cursor);
  return url.pathname + url.search;
}
