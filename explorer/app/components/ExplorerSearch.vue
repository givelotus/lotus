<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import type { SearchKind } from '~~/src/client';
import {
  DEFAULT_SEARCH_HINT, SEARCH_KIND_CHOICES, SEARCH_OPTIONS, detectAutoSearchKind, resolveSearch,
  type SearchSelection,
} from '~/utils/search';
import { useExplorer } from '~/composables/useExplorer';
import { nativeHrp } from '~~/src/network-base';

const router = useRouter();
const explorer = useExplorer();
const kind = ref<SearchSelection>('auto');
const query = ref('');
const error = ref('');
const input = ref<{ focus: () => void; select: () => void; blur: () => void } | null>(null);

const label = computed(() => kind.value === 'auto' ? 'Search Explorer' : SEARCH_OPTIONS[kind.value as SearchKind][0]);
const hint = computed(() => kind.value === 'auto' ? DEFAULT_SEARCH_HINT : SEARCH_OPTIONS[kind.value as SearchKind][1]);
const addressPrefix = computed(() => explorer.state.config.watchHrp || nativeHrp());
const detected = computed(() => kind.value === 'auto' ? detectAutoSearchKind(query.value.trim()) : null);
const kindOptions = SEARCH_KIND_CHOICES.map(choice => ({ value: choice.value, label: choice.label }));

watch([kind, query], () => { error.value = ''; });

function submit() {
  const outcome = resolveSearch(kind.value, query.value, {
    addressWatches: explorer.addressWatches,
    resetBranch: explorer.state.config.resetBranch,
    hashOrder: explorer.state.config.hashOrder,
  });
  if (!outcome.ok) {
    error.value = outcome.message;
    input.value?.focus();
    return;
  }
  error.value = '';
  void router.push(outcome.path).catch(() => {});
}

function isEditable(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: unknown; isContentEditable?: unknown; closest?: (s: string) => unknown };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable === true) return true;
  return typeof el.closest === 'function' && el.closest('[contenteditable=""], [contenteditable="true"]') !== null;
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (isEditable(document.activeElement) || isEditable(event.target)) return;
    event.preventDefault();
    input.value?.focus();
    input.value?.select();
  }
}

function onInputKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    error.value = '';
    input.value?.blur();
  }
}

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));
</script>

<template>
  <form class="explorer-search" role="search" aria-label="Explorer search" data-testid="explorer-search" @submit.prevent="submit">
    <UiSelect
      v-model="kind"
      class="explorer-search__kind"
      :options="kindOptions"
      aria-label="Search type"
      trigger-class="explorer-search__kind-trigger"
    />
    <UiInput
      ref="input"
      v-model="query"
      class="explorer-search__query"
      type="search"
      :aria-label="label"
      :placeholder="'Search height, txid, block hash, or ' + addressPrefix + '1… address'"
      autocomplete="off"
      dense
      rounded
      hide-bottom-space
      :error="Boolean(error)"
      :error-message="error"
      data-testid="explorer-search-input"
      @keydown="onInputKeydown"
    >
      <template #append>
        <UiBadge v-if="detected" class="explorer-search__detect" :label="detected.badge" rounded outline data-testid="explorer-search-detect" />
        <kbd v-else-if="!query" class="explorer-search__kbd" aria-hidden="true">/</kbd>
      </template>
    </UiInput>
    <UiButton type="submit" color="primary" unelevated rounded no-caps label="Search" />
    <p class="visually-hidden" aria-live="polite">{{ hint }}</p>
  </form>
</template>

<style scoped>
.explorer-search {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex: 1 1 32rem;
  min-inline-size: 0;
  max-inline-size: 46rem;
}
.explorer-search__kind { flex: 0 0 auto; min-width: 8.5rem; min-inline-size: 8.5rem; }
.explorer-search__query { position: relative; flex: 1 1 auto; min-inline-size: 0; }
.explorer-search :deep(.ui-input--dense .ui-input__control) { min-block-size: 40px; }
.explorer-search :deep(.ui-input__bottom) {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  z-index: 30;
  min-height: 0;
  padding: 0.45rem 0.75rem;
  border-radius: var(--ui-radius-md, 0.625rem);
  background: var(--ui-surface-elevated);
  border: 1px solid var(--ui-danger-border);
  box-shadow: var(--ui-shadow-md);
}
.explorer-search :deep(.ui-input__error) {
  color: var(--ui-danger-text);
  font-weight: 500;
}
.explorer-search :deep(.ui-btn) { flex: 0 0 auto; white-space: nowrap; min-block-size: 40px; }
.explorer-search__kbd {
  font: 600 0.75rem/1 var(--ui-font-mono, ui-monospace, monospace);
  color: var(--ui-ink-muted);
  border: 1px solid var(--ui-border-strong);
  border-radius: 0.35rem;
  padding: 0.15rem 0.4rem;
}
@media (max-width: 48rem) {
  .explorer-search { flex-wrap: wrap; flex-basis: 100%; }
  .explorer-search__kind {
    min-width: 5.5rem;
    min-inline-size: 5.5rem;
    max-inline-size: 8.75rem;
    min-block-size: 44px;
  }
  .explorer-search :deep(.ui-select__value) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .explorer-search__query { flex: 1 1 9.5rem; }
  .explorer-search :deep(.ui-input--dense .ui-input__control) { min-block-size: 44px; }
  .explorer-search :deep(.ui-btn) { min-block-size: 44px; min-inline-size: 44px; }
}
@media (max-width: 40rem) {
  .explorer-search__query { position: static; }
  .explorer-search__kbd { display: none; }
}
</style>
