<script setup lang="ts">
import { object, type ObjectValue } from '~~/src/client';
import type { Fact } from '~/components/FactList.vue';
import { usePageLoad } from '~/composables/usePageLoad';
import { useRecordPages } from '~/composables/useRecordPages';
import { grouped } from '~/utils/coin-facts';

useHead({ title: 'Tokens · Lotus Explorer' });
const route = useRoute();
const pages = useRecordPages('tokens');
const assets = () => '/assets' + route.fullPath.slice(route.path.length);
const load = usePageLoad(assets, ({ pinned }) => pages.start(pinned, assets()), pages.reset);

const facts = (token: ObjectValue): Fact[] => {
  const first = object(token.first_seen);
  return [
    { label: 'First seen in block', value: grouped(first.height), to: '/block/' + String(first.block_id) },
    { label: 'Events', value: grouped(token.event_count) },
    { label: 'Outputs', value: grouped(token.output_count) },
  ];
};

await load.settled;
</script>

<template>
  <div class="explorer-page record-page">
    <h2 class="explorer-page__title">Native tokens</h2>
    <LotusEmptyState v-if="load.ready.value && !pages.items.value.length" title="No tokens or assets indexed yet." />
    <UiCard v-else-if="pages.items.value.length" class="explorer-panel" bordered flat data-testid="tokens">
      <ul class="record-list">
        <li v-for="token in pages.items.value" :key="String(token.token_id)" class="coin">
          <HashValue :value="String(token.token_id)" label="Token ID" :to="'/token/' + token.token_id" />
          <FactList :facts="facts(token)" layout="line" />
        </li>
      </ul>
      <MoreButton :pages="pages" />
    </UiCard>
  </div>
</template>
