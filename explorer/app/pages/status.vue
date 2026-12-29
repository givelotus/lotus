<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import type { Json, ObjectValue } from '~~/src/client';
import { capabilityLabel, statusReasonLabel } from '~~/src/records';
import type { Fact } from '~/components/FactList.vue';
import { usePageLoad } from '~/composables/usePageLoad';
import { formatBytes } from '~/utils/format';

useHead({ title: 'Index status · Lotus Explorer' });
const status = shallowRef<ObjectValue | null>(null);
const { loading } = usePageLoad(() => 'status', async ({ client, signal }) => {
  status.value = await client.status(signal);
}, () => { status.value = null; });

const part = (value: Json | undefined) => (value ?? null) as ObjectValue | null;
const count = (value: Json | undefined) => new Intl.NumberFormat('en-US').format(BigInt(String(value)));

const view = computed(() => {
  const s = status.value;
  if (!s) return null;
  const indexed = part(s.indexed_anchor), node = part(s.authoritative_anchor), coverage = part(s.coverage);
  const binding = part(s.binding)!, limits = part(s.limits)!, blockSize = part(s.block_size_limit);
  const behind = indexed && node ? BigInt(String(node.height)) - BigInt(String(indexed.height)) : null;
  const sync = !node ? 'Node height unknown'
    : behind === null ? 'Node is at block ' + count(node.height) + ', nothing indexed yet'
    : behind > 0n ? count(String(behind)) + (behind === 1n ? ' block' : ' blocks') + ' behind the node'
    : indexed!.block_id === node!.block_id ? 'Up to date with the node' : 'On a different block than the node';
  const technical: Fact[] = [
    ...(indexed ? [{ label: 'Latest block hash', value: String(indexed.block_id), mono: true }] : []),
    ...(node && node.block_id !== indexed?.block_id
      ? [{ label: 'Node height', value: count(node.height) }, { label: 'Node block hash', value: String(node.block_id), mono: true }] : []),
    { label: 'Index profile', value: String(binding.profile_id), mono: true },
    { label: 'Service epoch', value: String(s.service_epoch), mono: true },
    { label: 'Generation', value: s.generation === null ? 'Unknown' : count(s.generation) },
  ];
  return {
    ready: s.ready === true ? 'Ready' : 'Not ready',
    readyDetail: s.ready === true ? sync : statusReasonLabel(String(s.reason)) + ' · ' + sync,
    height: indexed ? count(indexed.height) : 'Unknown',
    heightTo: indexed ? '/block/' + String(indexed.block_id) : undefined,
    history: coverage ? (coverage.complete === true ? 'Complete' : 'Incomplete') : 'Unknown',
    historyDetail: coverage ? 'Blocks ' + count(coverage.from_height) + '–' + count(coverage.through_height) : undefined,
    blockSize: blockSize ? formatBytes(blockSize.limit) : undefined,
    blockSizeDetail: blockSize ? count(blockSize.limit) + ' bytes' : undefined,
    genesis: String(binding.genesis),
    network: [
      { label: 'Chain ID', value: String(binding.chain_id), mono: true },
      { label: 'Genesis hash', value: String(binding.genesis), mono: true },
    ] satisfies Fact[],
    features: Object.entries(part(s.capabilities)!).map(([key, on]) => ({ label: capabilityLabel(key), on: on === true }))
      .sort((a, b) => Number(b.on) - Number(a.on)),
    technical,
    limits: [
      { label: 'Request', value: count(limits.request_bytes) + ' bytes' },
      { label: 'Response', value: count(limits.response_bytes) + ' bytes' },
      { label: 'Page', value: count(limits.page_size) + ' records' },
      { label: 'Page cursor', value: count(limits.cursor_bytes) + ' bytes' },
      { label: 'Raw transaction chunk', value: count(limits.wire_chunk_bytes) + ' bytes' },
      { label: 'Records read per request', value: count(limits.examined_records) },
      { label: 'Key reads per request', value: count(limits.key_reads) },
    ] satisfies Fact[],
  };
});
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Index status</h2>
    <p v-if="!view && loading" class="explorer-muted" data-testid="status-loading">Loading…</p>
    <template v-if="view">
      <div class="stat-grid">
        <StatTile label="Status" :value="view.ready" :detail="view.readyDetail" />
        <StatTile label="Latest block" :value="view.height" :to="view.heightTo" />
        <StatTile label="History" :value="view.history" :detail="view.historyDetail" />
        <StatTile v-if="view.blockSize" label="Next block can hold" :value="view.blockSize" :detail="view.blockSizeDetail" />
      </div>
      <UiCard class="explorer-panel" bordered flat>
        <h3 class="explorer-panel__title">Network</h3>
        <FactList :facts="view.network" />
        <UiButton :to="'/block/' + view.genesis" flat no-caps label="Genesis block →" />
      </UiCard>
      <UiCard class="explorer-panel" bordered flat>
        <h3 class="explorer-panel__title">What this Explorer serves</h3>
        <ul class="status-features">
          <li v-for="feature in view.features" :key="feature.label" class="status-feature" :class="{ 'status-feature--off': !feature.on }">
            {{ feature.label }}<template v-if="!feature.on"> · off</template>
          </li>
        </ul>
      </UiCard>
      <section class="explorer-panel explorer-technical record-details" data-testid="status-details">
        <h3 class="explorer-panel__title">Details for developers</h3>
        <FactList :facts="view.technical" />
        <h4>API limits</h4>
        <FactList :facts="view.limits" />
      </section>
    </template>
  </div>
</template>
