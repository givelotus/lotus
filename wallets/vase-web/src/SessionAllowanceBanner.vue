<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { formatGroupedExactXpi } from './display-xpi.js';
import { defaultSessionAllowanceStore } from './session-allowance.js';

const allowances = ref([]);
let unsubscribe = null;

function refresh() {
  allowances.value = defaultSessionAllowanceStore.listActiveAllowances();
}

function revoke(entry) {
  defaultSessionAllowanceStore.revokeAllowance(entry.origin, entry.scopeKey);
}

onMounted(() => {
  refresh();
  unsubscribe = defaultSessionAllowanceStore.subscribe((next) => {
    allowances.value = next;
  });
});

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = null;
});
</script>

<template>
  <section
    v-if="allowances.length > 0"
    class="session-allowance-banner"
    aria-label="Active session allowances"
  >
    <div
      v-for="entry in allowances"
      :key="entry.scopeKey || entry.origin"
      class="session-allowance-item"
      data-testid="session-allowance-item"
    >
      <div class="session-allowance-info">
        <div class="session-allowance-title">
          <strong>{{ entry.grant?.label || 'Active session budget' }}</strong>
          <span class="mono small muted">{{ entry.origin }}</span>
        </div>
        <div class="small muted">
          <span>
            Spent {{ formatGroupedExactXpi(entry.spentTotalAtoms) }} /
            {{ formatGroupedExactXpi(entry.grant.maxTotalAtoms) }}
          </span>
          <span> · {{ entry.txCount }} tx</span>
        </div>
      </div>
      <button
        type="button"
        class="secondary session-allowance-revoke"
        data-testid="session-allowance-revoke"
        @click="revoke(entry)"
      >
        Revoke
      </button>
    </div>
  </section>
</template>

<style scoped>
.session-allowance-banner {
  display: grid;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}
.session-allowance-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.65rem 0.85rem;
  border-radius: 0.65rem;
  border: 1px solid var(--border-subtle, rgba(127, 127, 127, 0.28));
  background: var(--surface-subtle, rgba(127, 127, 127, 0.08));
}
.session-allowance-info {
  display: grid;
  gap: 0.15rem;
  min-width: 0;
}
.session-allowance-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.4rem;
}
.session-allowance-revoke {
  flex-shrink: 0;
  padding: 0.35rem 0.7rem;
  font-size: 0.85rem;
}
</style>
