<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { networkBase } from '~~/src/network-base';
import { formatRelativeAge } from '~~/src/records';

useHead({ title: 'Nodes · Lotus Explorer' });

/** GET /api/v1/explorer/nodes `data`: the nodes this network's seed knows. */
interface NetworkNode { address: string; name?: string; version?: string; connected_since?: number; country?: string }
interface NodeList { observed_at: number; nodes: NetworkNode[] }

const REFRESH_MS = 60_000;
const list = ref<NodeList | null>(null);
const state = ref<'loading' | 'ready' | 'unavailable'>('loading');

const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = (code?: string) => code ? regions.of(code) ?? code : 'Unknown';
/** The two regional-indicator letters that draw a country's flag. */
const flag = (code?: string) => code ? String.fromCodePoint(...[...code].map(c => 0x1f1a5 + c.charCodeAt(0))) : '';
const version = (node: NetworkNode) => node.version?.replace(':', ' ') ?? 'Unknown';
/** The seed itself has a version and no connection; a node it only knows of has neither. */
const connected = (node: NetworkNode) => node.connected_since
  ? formatRelativeAge(node.connected_since, list.value!.observed_at * 1000)
  : node.version ? 'Seed' : 'Not connected';

function tally(values: string[]) {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
const nodes = computed(() => list.value?.nodes ?? []);
const countries = computed(() => tally(nodes.value.filter(n => n.country).map(n => countryName(n.country))));
const versions = computed(() => tally(nodes.value.filter(n => n.version).map(version)));
const summary = (counts: [string, number][]) => [
  ...counts.slice(0, 3).map(([name, n]) => name + ' × ' + n),
  ...(counts.length > 3 ? ['+' + (counts.length - 3) + ' more'] : []),
].join(' · ');

let controller: AbortController | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

async function refresh() {
  controller?.abort();
  const own = controller = new AbortController();
  try {
    const response = await fetch(networkBase() + '/api/v1/explorer/nodes', { signal: own.signal, headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = (await response.json() as { data?: NodeList }).data;
    if (!data || !Array.isArray(data.nodes)) throw new Error('Invalid node list');
    list.value = data;
    state.value = 'ready';
  } catch {
    if (own.signal.aborted) return;
    list.value = null;
    state.value = 'unavailable';
  }
}

onMounted(() => {
  void refresh();
  timer = setInterval(() => void refresh(), REFRESH_MS);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  controller?.abort();
});
</script>

<template>
  <div class="explorer-page">
    <h2 class="explorer-page__title">Nodes</h2>
    <NetworkTabs />
    <p v-if="state === 'loading'" class="explorer-muted">Loading…</p>
    <p v-else-if="state === 'unavailable'" class="explorer-muted" data-testid="nodes-state">Unavailable</p>
    <template v-else>
      <div class="stat-grid">
        <StatTile label="Nodes" :value="String(nodes.length)" />
        <StatTile label="Countries" :value="String(countries.length)" :detail="summary(countries)" />
        <StatTile label="Versions" :value="String(versions.length)" :detail="summary(versions)" />
      </div>
      <UiCard class="explorer-panel nodes-panel" bordered flat>
        <table class="nodes-table">
          <thead><tr><th scope="col">Country</th><th scope="col">Version</th><th scope="col">IP address</th><th scope="col">Connected</th></tr></thead>
          <tbody>
            <tr v-for="node in nodes" :key="node.address">
              <td data-label="Country"><span><span aria-hidden="true">{{ flag(node.country) }}</span> {{ countryName(node.country) }}</span></td>
              <td data-label="Version">{{ version(node) }}</td>
              <td data-label="IP address"><code>{{ node.address }}</code><span v-if="node.name" class="explorer-muted nodes-name">{{ node.name }}</span></td>
              <td data-label="Connected">{{ connected(node) }}</td>
            </tr>
          </tbody>
        </table>
      </UiCard>
      <p class="explorer-muted">
        Nodes connected to this network's seed, and others it has heard of. A node the seed has not heard of is not listed.
        <a href="https://db-ip.com">IP Geolocation by DB-IP</a>
      </p>
    </template>
  </div>
</template>

<style scoped>
/* The text starts where the tiles' text does, and every row is one line high. */
.nodes-panel { padding: .45rem 1rem; }
.nodes-table { inline-size: 100%; table-layout: fixed; border-collapse: collapse; }
.nodes-table th { color: var(--ui-ink-muted); font-size: .82rem; font-weight: 600; text-align: start; }
.nodes-table th, .nodes-table td { padding: .65rem .75rem .65rem 0; border-block-end: 1px solid var(--ui-border-default); }
.nodes-table tbody tr:last-child td { border-block-end: 0; }
.nodes-table code { overflow-wrap: anywhere; }
.nodes-name { margin-inline-start: .6rem; font-size: .82rem; }
@media (max-width: 40rem) {
  .nodes-table thead { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
  .nodes-table tr { display: grid; padding-block: .5rem; border-block-end: 1px solid var(--ui-border-default); }
  .nodes-table tbody tr:last-child { border-block-end: 0; }
  .nodes-table td { display: grid; grid-template-columns: 6.5rem minmax(0, 1fr); padding: .2rem 0; border: 0; }
  .nodes-table td::before { content: attr(data-label); color: var(--ui-ink-muted); font-size: .82rem; }
  .nodes-table td > * { grid-column: 2; }
  .nodes-name { margin-inline-start: 0; }
}
</style>
