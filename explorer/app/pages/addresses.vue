<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { rootAddress } from '~~/src/address-codec';
import { nativeHrp, nativeTicker, networkBase } from '~~/src/network-base';
import { nativeAmount } from '~~/src/records';
import { useExplorer } from '~/composables/useExplorer';

useHead({ title: 'Addresses · Lotus Explorer' });

/** GET /api/v1/explorer/addresses/top `data` (stats/addresses.go). */
interface Holding { branch: string; atoms: string; mined_atoms: string; immature_atoms: string; treasury: boolean }
interface Finder { kind: 'address' | 'shared' | 'unknown' | 'others'; branch?: string; recent: number; all: number }
interface Ranking {
  as_of: { block_id: string; height: string };
  tip_height: string;
  replaced: boolean;
  stopped: boolean;
  complete: boolean;
  addresses: string;
  total_atoms: string;
  other_atoms: string;
  top: Holding[];
  recent_blocks: number;
  blocks: number;
  finders: Finder[];
}

const REFRESH_MS = 30_000;
const ONE = 1_000_000n;
const FINDERS = {
  shared: ['Pool payouts', 'Blocks that paid several addresses at once'],
  unknown: ['Not known', 'The block does not show one payee'],
  others: ['All other addresses', ''],
} as const;

const explorer = useExplorer();
const ticker = nativeTicker();
const ranking = ref<Ranking | null>(null);
const state = ref<'loading' | 'ready' | 'unavailable'>('loading');
/** How old the list shown is, when it is not that of the newest block. */
const age = computed(() => {
  const r = ranking.value;
  if (!r?.complete) return '';
  const behind = Number(r.tip_height) - Number(r.as_of.height);
  return [
    ...(behind > 0 ? ['This list is ' + grouped(behind) + (behind === 1 ? ' block' : ' blocks') + ' behind.'] : []),
    ...(r.replaced ? ['This list still counts blocks that other blocks have replaced. It corrects itself soon.'] : []),
    ...(state.value === 'unavailable' ? ['It could not be refreshed just now.'] : []),
  ].join(' ');
});

const addressOf = (branch: string) => rootAddress(branch, nativeHrp(), explorer.state.config.hashOrder);
const grouped = (value: string | number | bigint) => BigInt(value).toLocaleString('en-US');
/** Whole coins, and every digit of less than one; the cell's title has the exact amount. */
const coins = (atoms: bigint) => atoms >= ONE ? grouped(atoms / ONE) : nativeAmount(atoms.toString()).split(' ')[0]!;
function percent(part: bigint | number, whole: bigint | number): string {
  const hundredths = Number(whole) ? Number(part) / Number(whole) * 100 : 0;
  return hundredths > 0 && hundredths < 0.01 ? '< 0.01%' : hundredths.toFixed(2) + '%';
}

const total = computed(() => BigInt(ranking.value?.total_atoms || 0));
const sum = (rows: Holding[]) => rows.reduce((all, row) => all + BigInt(row.atoms), 0n);

function source(row: Holding): string {
  const atoms = BigInt(row.atoms), mined = BigInt(row.mined_atoms);
  const share = Number(mined * 1000n / atoms) / 10;
  return mined === atoms ? 'Mined' : mined === 0n ? 'Sent to it' : share + '% mined, the rest sent to it';
}
const holders = computed(() => (ranking.value?.top ?? []).map((row, index) => ({
  rank: index + 1, address: addressOf(row.branch), treasury: row.treasury, atoms: BigInt(row.atoms),
  share: percent(BigInt(row.atoms), total.value), source: source(row), immature: BigInt(row.immature_atoms),
})));
/** What the list leaves out, so that it adds up to the supply. */
const rest = computed(() => {
  const r = ranking.value;
  if (!r) return [];
  const other = BigInt(r.other_atoms), below = total.value - other - sum(r.top), count = Number(r.addresses) - r.top.length;
  return [
    ...(count > 0 ? [{ label: 'The other ' + grouped(count) + (count === 1 ? ' address' : ' addresses'), atoms: below }] : []),
    ...(other > 0n ? [{ label: 'Coins without a single address, such as coins that need more than one key', atoms: other }] : []),
    { label: 'All ' + ticker + ' in circulation', atoms: total.value },
  ];
});
const finders = computed(() => (ranking.value?.finders ?? []).map(row => ({
  ...row, address: row.branch ? addressOf(row.branch) : '', name: row.kind === 'address' ? '' : FINDERS[row.kind][0],
  note: row.kind === 'address' ? '' : FINDERS[row.kind][1],
  treasury: ranking.value!.top.some(holding => holding.treasury && holding.branch === row.branch),
})));
const windows = computed(() => [
  { key: 'recent' as const, label: 'Last ' + grouped(ranking.value!.recent_blocks) + ' blocks', blocks: ranking.value!.recent_blocks },
  { key: 'all' as const, label: 'All ' + grouped(ranking.value!.blocks) + ' blocks', blocks: ranking.value!.blocks },
]);

const holderColumns = [
  { key: 'rank', label: '#', numeric: true }, { key: 'address', label: 'Address' },
  { key: 'atoms', label: 'Balance (' + ticker + ')', numeric: true }, { key: 'share', label: 'Share of supply', numeric: true },
  { key: 'source', label: 'Mined or sent' },
];
const finderColumns = computed(() => [{ key: 'finder', label: 'Paid to' }, ...windows.value.map(w => ({ key: w.key, label: w.label }))]);

let controller: AbortController | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

async function refresh() {
  controller?.abort();
  const own = controller = new AbortController();
  try {
    const response = await fetch(networkBase() + '/api/v1/explorer/addresses/top', { signal: own.signal, headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = (await response.json() as { data?: Ranking }).data;
    if (!data || !Array.isArray(data.top) || !Array.isArray(data.finders)) throw new Error('Invalid address list');
    ranking.value = data;
    state.value = 'ready';
  } catch {
    if (own.signal.aborted) return;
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
  <ExplorerPage title="Addresses" tabs>
    <UiBanner tone="neutral" rounded dense data-testid="addresses-note">
      An address is not a person. One person can use many addresses, and a pool or an exchange can hold coins for many people.
    </UiBanner>
    <p v-if="state === 'loading'" class="explorer-muted">Loading…</p>
    <p v-else-if="!ranking" class="explorer-muted" data-testid="addresses-state">Unavailable</p>
    <p v-else-if="ranking.stopped" class="explorer-muted" data-testid="addresses-state">
      Unavailable: the balances did not add up to the coins in circulation, so the count has stopped.
    </p>
    <p v-else-if="!ranking.complete" class="explorer-muted" data-testid="addresses-state">
      Counting the balances: {{ grouped(Math.max(0, Number(ranking.as_of.height))) }} of {{ grouped(ranking.tip_height) }} blocks read. The list appears when all are read.
    </p>
    <template v-else>
      <UiBanner v-if="age" tone="warning" rounded dense data-testid="addresses-age">{{ age }}</UiBanner>
      <div class="stat-grid stat-grid--glance">
        <StatTile label="Addresses with coins" :value="grouped(ranking.addresses)" />
        <StatTile label="Held by the 10 largest" :value="percent(sum(ranking.top.slice(0, 10)), total)" />
        <StatTile :label="'In circulation (' + ticker + ')'" :value="coins(total)" :detail="'At block ' + grouped(ranking.as_of.height)" :detail-to="'/block/' + ranking.as_of.height" />
      </div>

      <UiCard class="explorer-panel addresses-panel" bordered flat>
        <h3 class="explorer-panel__title">Who finds the blocks</h3>
        <LotusTable class="addresses-finders" :columns="finderColumns" :rows="finders" empty-text="No blocks yet.">
          <template #cell-finder="{ row }">
            <span v-if="row.address" class="addresses-address">
              <NuxtLink :to="'/address/' + row.address" class="mono tail-hash" :title="String(row.address)"><span class="tail-hash__start">{{ String(row.address).slice(0, -8) }}</span><span>{{ String(row.address).slice(-8) }}</span></NuxtLink>
              <UiBadge v-if="row.treasury" label="Treasury" outline rounded />
            </span>
            <template v-else>{{ row.name }}<span v-if="row.note" class="explorer-muted addresses-note">{{ row.note }}</span></template>
          </template>
          <template v-for="w in windows" :key="w.key" #[`cell-${w.key}`]="{ value }">
            <span class="addresses-share lotus-tabular">
              <span class="addresses-window">{{ w.label }}</span>
              <span class="addresses-bar" aria-hidden="true"><span :style="{ inlineSize: (Number(value) / (w.blocks || 1) * 100) + '%' }" /></span>
              <span>{{ grouped(Number(value)) }}</span><span>{{ percent(Number(value), w.blocks) }}</span>
            </span>
          </template>
        </LotusTable>
        <p class="explorer-muted addresses-foot">
          Each block also pays the treasury a quarter of its reward, which is not counted here. A block does not name the pool that found it.
        </p>
      </UiCard>

      <UiCard class="explorer-panel addresses-panel" bordered flat>
        <h3 class="explorer-panel__title">Largest addresses</h3>
        <LotusTable class="addresses-holders" :columns="holderColumns" :rows="holders" row-key="address" empty-text="No address holds coins yet.">
          <template #cell-address="{ row }">
            <span class="addresses-address">
              <NuxtLink :to="'/address/' + row.address" class="mono tail-hash" :title="String(row.address)"><span class="tail-hash__start">{{ String(row.address).slice(0, -8) }}</span><span>{{ String(row.address).slice(-8) }}</span></NuxtLink>
              <UiBadge v-if="row.treasury" label="Treasury" outline rounded />
            </span>
          </template>
          <template #cell-atoms="{ row }"><span :title="nativeAmount(String(row.atoms))">{{ coins(row.atoms as bigint) }}</span></template>
          <template #cell-source="{ row }">
            {{ row.source }}<span v-if="row.immature" class="explorer-muted addresses-note">{{ coins(row.immature as bigint) }} too new to spend</span>
          </template>
        </LotusTable>
        <dl class="addresses-rest">
          <div v-for="line in rest" :key="line.label">
            <dt>{{ line.label }}</dt>
            <dd class="lotus-tabular"><span :title="nativeAmount(String(line.atoms))">{{ coins(line.atoms) }}</span><span>{{ percent(line.atoms, total) }}</span></dd>
          </div>
        </dl>
        <p class="explorer-muted addresses-foot">Mined coins came straight from a block reward and can be spent 100 blocks later.</p>
      </UiCard>
    </template>
  </ExplorerPage>
</template>

<style scoped>
.addresses-panel :deep(.lotus-table-wrap) { border: 0; }
.addresses-panel :deep(.lotus-table__th), .addresses-panel :deep(.lotus-table__td) { padding: .45rem .75rem; }
.addresses-panel :deep(.lotus-table__th:first-child), .addresses-panel :deep(.lotus-table__td:first-child) { padding-inline-start: .5rem; }
.addresses-address { display: flex; align-items: center; gap: .5rem; min-inline-size: 0; }
.addresses-address .tail-hash { min-inline-size: 0; }
.addresses-note { display: inline-block; margin-inline-start: .6rem; font-size: .8rem; }
.addresses-foot { margin-block-start: .6rem; }
.addresses-share { display: grid; grid-template-columns: minmax(3rem, 1fr) 4rem 4.5rem; align-items: center; gap: .6rem; text-align: end; }
.addresses-window { display: none; }
.addresses-bar { block-size: .5rem; border-radius: 999px; background: var(--ui-border-default); overflow: hidden; }
.addresses-bar > span { display: block; block-size: 100%; border-radius: inherit; background: var(--ui-accent-text); }
.addresses-rest { display: grid; gap: .35rem; margin: .75rem .5rem 0; font-size: .9rem; }
.addresses-rest > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .1rem 1rem; }
.addresses-rest > div:last-child { padding-block-start: .35rem; border-block-start: 1px solid var(--ui-border-default); font-weight: 650; }
.addresses-rest dd { display: flex; gap: 1rem; margin: 0 0 0 auto; }
@media (min-width: 64rem) {
  .addresses-finders :deep(th:not(:first-child)) { inline-size: 27%; }
}
/* A narrow screen stacks each row instead of scrolling sideways. The table sets its alignment inline. */
@media (max-width: 64rem) {
  .addresses-finders :deep(thead), .addresses-holders :deep(thead) { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
  .addresses-finders :deep(table), .addresses-finders :deep(tbody), .addresses-holders :deep(table), .addresses-holders :deep(tbody) { display: block; }
  .addresses-panel :deep(.lotus-table__td), .addresses-panel :deep(.lotus-table__td:first-child) { padding: 0; border: 0; text-align: start !important; min-inline-size: 0; }
  .addresses-panel :deep(.lotus-table__row) { display: grid; gap: .25rem .75rem; align-items: baseline; padding-block: .6rem; border-block-end: 1px solid var(--ui-border-default); }
  .addresses-holders :deep(.lotus-table__row) { grid-template-columns: 1.75rem minmax(0, 1fr) auto; }
  .addresses-holders :deep(.lotus-table__td:nth-child(2)) { grid-column: 2 / -1; }
  .addresses-holders :deep(.lotus-table__td:nth-child(3)) { grid-column: 2; }
  .addresses-holders :deep(.lotus-table__td:nth-child(5)) { grid-column: 2 / -1; color: var(--ui-ink-muted); font-size: .82rem; }
  .addresses-window { display: block; color: var(--ui-ink-muted); text-align: start; font-size: .82rem; }
  .addresses-share { grid-template-columns: 7.5rem minmax(2rem, 1fr) 2.5rem 4rem; }
  .addresses-rest { margin-inline: 0; }
  .addresses-finders .addresses-note { display: block; margin: 0; }
}
</style>
