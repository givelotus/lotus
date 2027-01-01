import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { h } from 'vue';
import ExplorerPage from '~/components/ExplorerPage.vue';

const pages = import.meta.glob<string>('../../app/pages/**/*.vue', { query: '?raw', import: 'default', eager: true });

describe('content area', () => {
  it('has the title first, then the tabs or the way back, then the content', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:rest(.*)*', component: { render: () => h('div') } }] });
    await router.push('/nodes');
    const wrapper = mount(ExplorerPage, {
      props: { title: 'Nodes', tabs: true }, global: { plugins: [router] },
      slots: { controls: () => h('button'), back: () => h('a'), default: () => h('section') },
    });
    expect([...wrapper.element.children].map(el => el.tagName)).toEqual(['DIV', 'NAV', 'A', 'SECTION']);
    expect(wrapper.get('h2').text()).toBe('Nodes');
  });

  it('is the same one on every page', () => {
    expect(Object.keys(pages).length).toBeGreaterThan(15);
    for (const [name, source] of Object.entries(pages)) {
      expect(source, name).toMatch(/\n<template>\n {2}<ExplorerPage[\s>]/);
      expect(source, name).not.toMatch(/explorer-page__title|<NetworkTabs/);
    }
  });
});
