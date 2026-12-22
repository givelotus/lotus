import type { RouterConfig } from '@nuxt/schema';
import { createWebHistory } from 'vue-router';
import { networkBase } from '~~/src/network-base';

export default {
  // When one host serves several networks, the pages of every network but the
  // default live under that network's path prefix (`/testnet/blocks`).
  history: base => createWebHistory(networkBase() || base),
  // Legacy `#/route` fragments are not element IDs; never try to scroll to them.
  scrollBehavior(to, _from, savedPosition) {
    if (savedPosition) return savedPosition;
    if (to.hash && !to.hash.startsWith('#/') && /^#[A-Za-z][\w-]*$/.test(to.hash)) return { el: to.hash };
    return { top: 0 };
  },
} satisfies RouterConfig;
