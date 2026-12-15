import type { RouterConfig } from '@nuxt/schema';

export default {
  // Legacy `#/route` fragments are not element IDs; never try to scroll to them.
  scrollBehavior(to, _from, savedPosition) {
    if (savedPosition) return savedPosition;
    if (to.hash && !to.hash.startsWith('#/') && /^#[A-Za-z][\w-]*$/.test(to.hash)) return { el: to.hash };
    return { top: 0 };
  },
} satisfies RouterConfig;
