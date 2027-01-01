<script setup lang="ts">
import type { Json } from '~~/src/client';
import { usePageLoad } from '~/composables/usePageLoad';
import { useRecordPages } from '~/composables/useRecordPages';
import { blockTimeUtc, formatBytes } from '~/utils/format';

useHead({ title: 'Blocks · Lotus Explorer' });

const columns = [
  { key: 'height', label: 'Height', numeric: true },
  { key: 'time', label: 'Time (UTC)' },
  { key: 'tx_count', label: 'Txs', numeric: true },
  { key: 'size', label: 'Size', numeric: true },
  { key: 'block_id', label: 'Block hash' },
];

const pages = useRecordPages('blocks');
const load = usePageLoad(() => 'blocks', ({ pinned }) => pages.start(pinned, '/blocks?page_size=25'), pages.reset);

await load.settled;
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Blocks</h2>
    <UiCard class="explorer-panel block-page" bordered flat>
      <p v-if="load.loading.value && !pages.items.value.length" class="explorer-muted explorer-table-loading" role="status">Loading blocks…</p>
      <LotusTable v-else :columns="columns" :rows="pages.items.value" row-key="block_id" empty-text="No indexed blocks are available.">
        <template #cell-height="{ row }">
          <NuxtLink :to="'/block/' + row.block_id" :aria-label="'Block ' + row.height">{{ row.height }}</NuxtLink>
        </template>
        <template #cell-block_id="{ row }">
          <NuxtLink :to="'/block/' + row.block_id" class="mono tail-hash" :title="String(row.block_id)"><span class="tail-hash__start">{{ String(row.block_id).slice(0, -8) }}</span><span>{{ String(row.block_id).slice(-8) }}</span></NuxtLink>
        </template>
        <!-- A phone leaves out the year and the seconds; the block's page has them. -->
        <template #cell-time="{ row }"><span class="wide-only">{{ blockTimeUtc(row.time as Json).slice(0, 5) }}</span>{{ blockTimeUtc(row.time as Json).slice(5, 16) }}<span class="wide-only">{{ blockTimeUtc(row.time as Json).slice(16, 19) }}</span></template>
        <template #cell-size="{ row }">{{ formatBytes(row.size as Json) }}</template>
      </LotusTable>
      <MoreButton :pages="pages" />
    </UiCard>
  </div>
</template>
