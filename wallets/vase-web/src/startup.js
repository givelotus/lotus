// Runs before the wallet's own files, under a name that never changes, and
// notices when one of them does not load: during an update a page can ask a
// server that does not have its version. Until the wallet is on screen nothing
// can be lost, so the page reloads itself, once. After that it only says so.
(() => {
  const mark = 'vase:reloaded-for-missing-file';
  let started = false;
  let handled = false;

  function reloadOnce() {
    try {
      if (sessionStorage.getItem(mark)) return false;
      sessionStorage.setItem(mark, '1');
    } catch {
      return false; // Without storage there is no telling whether it has reloaded before.
    }
    location.reload();
    return true;
  }

  function explain() {
    // The page's own "Opening Vase" and its link say less than the message.
    if (!started) document.querySelectorAll('.wallet-startup p, .wallet-startup a').forEach(element => element.remove());
    const place = document.createElement('aside');
    place.className = 'missing-file';
    document.body.prepend(place);
    const message = document.createElement('p');
    message.setAttribute('role', 'alert');
    message.textContent = 'Vase could not load all of its files. Check your connection, then reload.';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Reload Vase';
    button.addEventListener('click', () => location.reload());
    place.append(message, button);
  }

  function missing() {
    if (handled) return;
    handled = true;
    if (!started && reloadOnce()) return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', explain, { once: true });
    else explain();
  }

  addEventListener('vite:preloadError', missing);
  addEventListener('error', ({ target }) => {
    const url = target instanceof HTMLScriptElement ? target.src
      : target instanceof HTMLLinkElement && target.rel === 'stylesheet' ? target.href : '';
    // A browser extension can add a script of its own to the page; the wallet runs without it.
    if (url.startsWith(`${location.origin}/assets/`)) missing();
  }, true);
  addEventListener('vase:started', () => {
    started = true;
    try { sessionStorage.removeItem(mark); } catch { /* It was never set. */ }
  });
})();
