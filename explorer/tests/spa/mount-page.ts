import { mount } from '@vue/test-utils';
import { defineComponent, h, Suspense, type Component, type Plugin } from 'vue';

/** Mounts a page as NuxtPage does: inside a Suspense, which waits for its setup. */
export function mountPage(page: Component, options: { global: { plugins: Plugin[] } }) {
  return mount(defineComponent({ render: () => h(Suspense, null, { default: () => h(page) }) }), options);
}
