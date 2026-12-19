<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { hash } from '~~/src/client';
import { usePageLoad } from '~/composables/usePageLoad';
import { ValidationError, loadSection } from '~/utils/legacy-render';

const route = useRoute();
const id = computed(() => String(route.params.id ?? ''));
useHead(() => ({ title: 'Token ' + id.value.slice(0, 12) + '… · Lotus Explorer' }));
const nodes = shallowRef<Node[]>([]);

const load = usePageLoad(() => id.value, async ({ pinned }) => {
  if (!/^[0-9a-f]{64}$/.test(id.value)) throw new ValidationError('Enter the 64-character token ID.');
  const container = document.createElement('div');
  const onError = (error: unknown) => load.reportSecondary(error);
  const { env } = await loadSection(pinned, 'Registry detail', '/assets/' + id.value, { onError }, container);
  const tokenId = hash(env.data.token_id);
  await loadSection(pinned, 'Events', '/assets/' + tokenId + '/events', { onError }, container);
  await loadSection(pinned, 'Output history including burns', '/assets/' + tokenId + '/outputs?view=history', { onError }, container);
  await loadSection(pinned, 'Unspent outputs', '/assets/' + tokenId + '/outputs?view=unspent', { onError }, container);
  nodes.value = [...container.childNodes];
}, () => { nodes.value = []; });
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Native token</h2>
    <template v-if="nodes.length">
      <UiBanner tone="info" rounded dense>
        Integer units; decimals, issuer, mint cap and supply unknown. First observed occurrence is not a unique genesis or issuer proof.
      </UiBanner>
      <LotusCopyField label="Token ID" :value="id" monospace />
      <RecordMount :nodes="nodes" />
    </template>
  </div>
</template>
