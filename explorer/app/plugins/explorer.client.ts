import { initExplorer } from '~/composables/useExplorer';
import { isSpaPath, legacyToPath } from '~/utils/routes';

// Boots runtime configuration from the server-injected index.html markers and
// keeps legacy `#/...` links working: old bookmarks, shared links, and the hash
// links emitted by the reused record renderers in `src/` all resolve to the
// Nuxt path routes.
export default defineNuxtPlugin(nuxtApp => {
  initExplorer();
  const router = nuxtApp.$router as import('vue-router').Router;

  const legacyTarget = (hash: string) => hash.startsWith('#/') ? legacyToPath(hash.slice(1)) : null;

  // Covers the initial load (`/#/blocks/1`) and any later navigation that
  // carries a legacy fragment.
  router.beforeEach(to => {
    const target = legacyTarget(to.hash);
    return target ?? true;
  });

  window.addEventListener('hashchange', () => {
    const target = legacyTarget(window.location.hash);
    if (target) void router.replace(target);
  });

  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>('a[href^="#/"], .explorer-records a[href^="/"]')
      : null;
    if (!anchor || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
    const rawHref = anchor.getAttribute('href') ?? '';
    if (rawHref.startsWith('#/')) {
      const target = legacyTarget(rawHref);
      if (!target) return;
      event.preventDefault();
      void router.push(target);
      return;
    }
    const qIdx = rawHref.indexOf('?');
    const pathOnly = qIdx < 0 ? rawHref : rawHref.slice(0, qIdx);
    if (isSpaPath(pathOnly)) {
      event.preventDefault();
      void router.push(rawHref);
    }
  });
});
