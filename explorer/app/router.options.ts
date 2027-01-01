import type { RouterConfig } from '@nuxt/schema';
import { createWebHistory } from 'vue-router';
import { networkBase } from '~~/src/network-base';
import { useExplorer } from '~/composables/useExplorer';

const position: NonNullable<RouterConfig['scrollBehavior']> = (to, from, savedPosition) => {
  if (savedPosition) return savedPosition;
  // Pages that redraw in place for a new query (a chart's range) keep the
  // reader where they are.
  if (to.meta.keepScrollOnQuery && to.path === from.path) return false;
  if (to.hash && !to.hash.startsWith('#/') && /^#[A-Za-z][\w-]*$/.test(to.hash)) return { el: to.hash };
  return { top: 0 };
};

export default {
  // When one host serves several networks, the pages of every network but the
  // default live under that network's path prefix (`/testnet/blocks`).
  history: base => createWebHistory(networkBase() || base),
  // Legacy `#/route` fragments are not element IDs; never try to scroll to them.
  scrollBehavior(to, from, savedPosition) {
    const place = position(to, from, savedPosition);
    if (to.path === from.path || !useExplorer().state.started) return place;
    // The page before stays on the screen until the next one is ready: move with the change.
    const app = useNuxtApp(), router = useRouter();
    return new Promise(resolve => {
      app.hooks.hookOnce('page:loading:end', () => resolve(router.currentRoute.value.fullPath === to.fullPath && place));
    });
  },
} satisfies RouterConfig;
