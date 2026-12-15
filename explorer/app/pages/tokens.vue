<script setup lang="ts">
import { shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { assetList } from '~~/src/records';
import { usePageLoad } from '~/composables/usePageLoad';
import { loadSection } from '~/utils/legacy-render';

useHead({ title: 'Tokens · Lotus Explorer' });
const route = useRoute();
const nodes = shallowRef<Node[]>([]);

const load = usePageLoad(() => '/assets' + route.fullPath.slice(route.path.length), async ({ pinned }) => {
  const { element } = await loadSection(pinned, 'Indexed assets', '/assets' + route.fullPath.slice(route.path.length), {
    presentation: assetList,
    onError: error => load.reportSecondary(error),
  });
  nodes.value = [element];
}, () => { nodes.value = []; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Native tokens</h2>
    <RecordMount :nodes="nodes" />
  </div>
</template>
