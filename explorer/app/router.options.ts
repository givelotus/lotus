import type { RouterConfig } from '@nuxt/schema';
import { createWebHistory } from 'vue-router';
import { networkBase } from '~~/src/network-base';

export default {
  // When one host serves several networks, the pages of every network but the
  // default live under that network's path prefix (`/testnet/blocks`).
  history: base => createWebHistory(networkBase() || base),
  // Legacy `#/route` fragments are not element IDs; never try to scroll to them.
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition;
    // Pages that redraw in place for a new query (a chart's range) keep the
    // reader where they are.
    if (to.meta.keepScrollOnQuery && to.path === from.path) return false;
    if (to.hash && !to.hash.startsWith('#/') && /^#[A-Za-z][\w-]*$/.test(to.hash)) return { el: to.hash };
    return { top: 0 };
  },
} satisfies RouterConfig;
