import { initExplorer } from '~/composables/useExplorer';
import { isSpaPath, legacyToPath } from '~/utils/routes';
import { networkBase } from '~~/src/network-base';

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
  const base = networkBase();
  router.beforeEach(to => {
    // Nuxt resolves the first route from the address bar without the history
    // base (router.options.ts), so the network's path prefix is still on it.
    if (base && (to.path === base || to.path.startsWith(base + '/'))) {
      const rest = to.fullPath.slice(base.length);
      return rest.startsWith('/') ? rest : '/' + rest;
    }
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
    let rawHref = anchor.getAttribute('href') ?? '';
    if (rawHref.startsWith('#/')) {
      const target = legacyTarget(rawHref);
      if (!target) return;
      event.preventDefault();
      void router.push(target);
      return;
    }
    // Record links carry the network's path prefix; the router adds it itself.
    if (base && (rawHref === base || rawHref.startsWith(base + '/') || rawHref.startsWith(base + '?'))) rawHref = rawHref.slice(base.length) || '/';
    const qIdx = rawHref.indexOf('?');
    const pathOnly = qIdx < 0 ? rawHref : rawHref.slice(0, qIdx);
    if (isSpaPath(pathOnly)) {
      event.preventDefault();
      void router.push(rawHref);
    }
  });
});
