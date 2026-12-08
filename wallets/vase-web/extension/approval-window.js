/**
 * Single focused approval window for browser-connect/1 requests
 * (`wallet_fulfillIntent` and `wallet_authenticate`).
 * Every pending request shares this window; a new request focuses it instead
 * of opening another. Closing the window rejects all waiting requests.
 */

export const APPROVAL_PAGE_PATH = 'index.html?extMode=approval';
export const APPROVAL_WINDOW_WIDTH = 400;
export const APPROVAL_WINDOW_HEIGHT = 620;

export function createApprovalWindow({ api, pagePath = APPROVAL_PAGE_PATH, onClosedByUser }) {
  let open = null;
  let opening = null;
  let shows = 0;

  const url =
    typeof api?.runtime?.getURL === 'function'
      ? String(api.runtime.getURL(pagePath))
      : pagePath;

  const onWindowRemoved = (windowId) => {
    if (open?.kind === 'window' && open.id === windowId) {
      open = null;
      onClosedByUser?.();
    }
  };
  const onTabRemoved = (tabId) => {
    if (open?.kind === 'tab' && open.id === tabId) {
      open = null;
      onClosedByUser?.();
    }
  };

  api?.windows?.onRemoved?.addListener?.(onWindowRemoved);
  api?.tabs?.onRemoved?.addListener?.(onTabRemoved);

  async function focusExisting() {
    if (!open) return false;
    try {
      if (open.kind === 'window') {
        await api.windows.update(open.id, { focused: true });
      } else {
        await api.tabs.update(open.id, { active: true });
      }
      return true;
    } catch {
      open = null;
      return false;
    }
  }

  async function create() {
    if (typeof api?.windows?.create === 'function') {
      const win = await api.windows.create({
        url,
        type: 'popup',
        width: APPROVAL_WINDOW_WIDTH,
        height: APPROVAL_WINDOW_HEIGHT,
        focused: true,
      });
      if (typeof win?.id === 'number') {
        open = { kind: 'window', id: win.id };
      }
      return;
    }
    if (typeof api?.tabs?.create === 'function') {
      const tab = await api.tabs.create({ url, active: true });
      if (typeof tab?.id === 'number') {
        open = { kind: 'tab', id: tab.id };
      }
    }
  }

  return {
    owns(sender) {
      if (!open || !sender) return false;
      return open.kind === 'window'
        ? sender.windowId === open.id
        : sender.id === open.id;
    },
    show() {
      shows += 1;
      if (!opening) {
        opening = (async () => {
          if (!(await focusExisting())) await create();
        })().finally(() => {
          opening = null;
        });
      }
      return opening;
    },
    async close() {
      const showsAtClose = shows;
      if (opening) await opening.catch(() => undefined);
      if (shows !== showsAtClose) return;
      const current = open;
      open = null;
      if (!current) return;
      try {
        if (current.kind === 'window') {
          await api.windows.remove(current.id);
        } else {
          await api.tabs.remove(current.id);
        }
      } catch {
        // Already closed.
      }
    },
  };
}
