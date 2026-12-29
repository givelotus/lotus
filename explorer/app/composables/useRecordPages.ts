import { ref, shallowRef } from 'vue';
import { object, type Json, type ObjectValue } from '~~/src/client';

/** A list the API answers in pages, read one page at a time. */
export function useRecordPages() {
  const items = shallowRef<ObjectValue[]>([]);
  const next = ref<string | null>(null);
  const loading = ref(false);
  let read: (cursor: string | null) => Promise<ObjectValue>;

  async function page(cursor: string | null) {
    const from = read, data = await from(cursor);
    if (from !== read) return; // The list was started again meanwhile.
    const following = data.next_cursor;
    if (typeof data.exhausted !== 'boolean' || !(following === null || typeof following === 'string') || (!data.exhausted && following === null)) {
      throw new Error('Invalid page continuation');
    }
    if (following !== null && following === cursor) throw new Error('Nonadvancing cursor');
    const added = (data.items as Json[]).map(object);
    items.value = cursor === null ? added : [...items.value, ...added];
    next.value = following;
  }
  return {
    items, next, loading,
    /** Reads the first page; `source` answers the page at a cursor. */
    start(source: typeof read) { read = source; loading.value = false; return page(null); },
    async more(onError: (error: unknown) => void) {
      if (next.value === null || loading.value) return;
      const from = read;
      loading.value = true;
      try { await page(next.value); }
      catch (error) { if (from === read) onError(error); }
      finally { if (from === read) loading.value = false; }
    },
    reset() { items.value = []; next.value = null; },
  };
}

export function withCursor(route: string, cursor: string | null): string {
  return cursor === null ? route : route + (route.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(cursor);
}
