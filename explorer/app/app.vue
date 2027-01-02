<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { RouterView, useRoute, useRouter } from 'vue-router';
import { RouteProvider } from '#app/components/route-provider';
import { connect, setNotice, useExplorer } from '~/composables/useExplorer';

const explorer = useExplorer();
const route = useRoute();
const router = useRouter();
onMounted(() => { explorer.state.started = true; });
const nuxtApp = useNuxtApp();
/** Tells Nuxt and the scroll position (router.options.ts) that the next page is on the screen. */
function pageShown() {
  nuxtApp._route.sync?.();
  void nuxtApp.callHook('page:finish');
  void nuxtApp.callHook('page:loading:end');
}
const config = computed(() => explorer.state.config);
const notice = computed(() => explorer.state.notice);
const base = ref(explorer.state.apiBase);

// A chart page belongs to the section its chart comes from. (Named here so the
// first load does not carry the chart code.)
const section = computed(() => {
  const path = route.path.replace(/\/+$/, '') || '/';
  if (!path.startsWith('/charts/')) return path;
  return ['/charts/usd', '/charts/avu'].includes(path) ? '/economics' : '/';
});
const nav = computed(() => [
  { to: '/', label: 'Network', match: ['/', '/stats', '/history', '/addresses', '/pool', '/nodes'] },
  ...(config.value.liveTraffic ? [{ to: '/live', label: 'Live', match: ['/live'] }] : []),
  { to: '/economics', label: 'Economics', match: ['/economics'] },
  { to: '/blocks', label: 'Blocks', match: ['/blocks', '/block'] },
  { to: '/transactions', label: 'Transactions', match: ['/transactions', '/tx', '/output'] },
  { to: '/tokens', label: 'Tokens', match: ['/tokens', '/token'] },
  { to: '/mining', label: 'Mining', match: ['/mining'] },
  { to: '/watches', label: 'Watches', match: ['/watches'] },
  { to: '/branches', label: 'Branches', match: ['/branches'] },
  { to: '/status', label: 'Index status', match: ['/status'] },
]);

function isActive(match: string[]): boolean {
  const path = section.value;
  return match.some(prefix => prefix === '/' ? path === '/' : path === prefix || path.startsWith(prefix + '/'));
}

function submitConnect() {
  try {
    connect(base.value);
    setNotice(null);
    void router.push('/blocks');
  } catch (error) {
    setNotice({ message: error instanceof Error ? error.message : String(error), error: true });
  }
}
</script>

<template>
  <div class="explorer-app" :class="{ 'is-stale': explorer.state.stale }">
    <a class="explorer-skip" href="#explorer-main">Skip to records</a>
    <UiHeader class="explorer-header" bordered>
      <div class="explorer-header__bar">
        <NuxtLink to="/" class="explorer-brand" aria-label="Lotus Explorer home">
          <img src="/favicon.png" alt="" width="28" height="28">
          <span>Lotus Explorer</span>
        </NuxtLink>
        <UiBadge class="explorer-network" :label="config.networkLabel" outline rounded data-testid="network-label" />
        <NetworkSelector />
        <ExplorerSearch />
        <UiButton class="explorer-support" href="https://lotus.net/donate/" outline rounded no-caps aria-label="Support Lotus">
          ♥<span class="explorer-support__text">&nbsp;Support Lotus</span>
        </UiButton>
      </div>
      <nav class="explorer-nav" aria-label="Primary">
        <NuxtLink
          v-for="item in nav"
          :key="item.to"
          :to="item.to"
          class="explorer-nav__link"
          :aria-current="isActive(item.match) ? 'page' : undefined"
        >
          {{ item.label }}
        </NuxtLink>
      </nav>
      <form v-if="!config.pinned" class="explorer-connect" @submit.prevent="submitConnect">
        <UiInput v-model="base" type="url" label="Configured Chronik API origin" dense hide-bottom-space />
        <UiButton type="submit" outline rounded no-caps label="Connect" />
      </form>
      <!-- The page before stays until the next one is ready, and this says so. -->
      <div class="explorer-loading" :class="{ 'is-busy': explorer.state.busy }" role="status" data-testid="explorer-loading">
        <span v-if="explorer.state.busy">Loading…</span>
      </div>
    </UiHeader>

    <main id="explorer-main" class="explorer-main" tabindex="-1" :aria-busy="explorer.state.busy ? 'true' : undefined">
      <UiBanner
        v-if="notice"
        :key="`${notice.error}-${Boolean(notice.retry)}-${notice.action?.label ?? ''}`"
        class="explorer-notice"
        :tone="notice.error ? 'error' : 'neutral'"
        rounded
        dense
        inline-actions
        role="status"
        data-testid="explorer-notice"
      >
        {{ notice.message }}
        <template v-if="notice.retry || notice.action" #action>
          <UiButton v-if="notice.retry" flat dense no-caps label="Retry" @click="notice.retry()" />
          <UiButton v-if="notice.action" flat dense no-caps :label="notice.action.label" @click="notice.action.run()" />
        </template>
      </UiBanner>
      <!-- What NuxtPage does, but it empties the screen when the target changes while a page
           loads. Here the last whole page stays until the final target is ready. -->
      <RouterView v-slot="{ Component, route: target }">
        <Suspense suspensible @resolve="pageShown">
          <RouteProvider v-if="Component" :key="target.path" :render-key="target.path" :vnode="Component" :route="target" />
        </Suspense>
      </RouterView>
    </main>

    <footer class="explorer-footer">
      <div class="explorer-footer__links">
        <a href="https://lotus.net/donate/">Support Lotus</a>
        <a href="https://lotus.net/">Back to Lotus.net</a>
        <a href="https://wallet.lotus.net/live.html">Vase wallet</a>
      </div>
    </footer>
  </div>
</template>
