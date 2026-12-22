<script setup>
import { computed } from 'vue';
import { computeBalanceDiff } from './balance-diff.js';

const props = defineProps({
  kind: { type: String, required: true }, // 'send' | 'gift-claim' | 'gift-refund'
  amountAtoms: { type: [BigInt, Number, String], required: true },
  feeAtoms: { type: [BigInt, Number, String], default: null },
  heading: { type: String, default: '' },
});

const diff = computed(() => {
  try {
    return computeBalanceDiff({
      kind: props.kind,
      amountAtoms: props.amountAtoms,
      feeAtoms: props.feeAtoms,
    });
  } catch {
    return null;
  }
});
</script>

<template>
  <section
    v-if="diff"
    class="balance-diff-card"
    :class="`balance-diff-card--${diff.kind}`"
    aria-label="Pre-sign balance impact"
    data-testid="balance-diff-card"
  >
    <p class="balance-diff-heading">{{ heading || diff.heading }}</p>
    <dl class="balance-diff-rows">
      <div v-for="row in diff.rows" :key="row.id" class="balance-diff-row">
        <dt>{{ row.label }}</dt>
        <dd class="balance-diff-value" :class="`is-${row.tone}`" :data-testid="`balance-diff-${row.id}`">
          {{ row.formatted }}
        </dd>
      </div>
      <div class="balance-diff-row balance-diff-row--net">
        <dt>{{ diff.net.label }}</dt>
        <dd class="balance-diff-value" :class="`is-${diff.net.tone}`" data-testid="balance-diff-net">
          {{ diff.net.formatted }}
        </dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.balance-diff-card {
  margin: 0 0 .85rem;
  padding: .85rem 1rem;
  border-radius: 14px;
  background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.24);
  display: grid;
  gap: .55rem;
}
.balance-diff-card--send {
  border-color: rgba(244, 114, 182, 0.34);
  background: linear-gradient(180deg, rgba(232, 93, 153, 0.08) 0%, rgba(15, 23, 42, 0.85) 100%);
}
.balance-diff-card--gift-claim,
.balance-diff-card--gift-refund {
  border-color: rgba(52, 211, 153, 0.36);
  background: linear-gradient(180deg, rgba(52, 211, 153, 0.1) 0%, rgba(15, 23, 42, 0.85) 100%);
}
.balance-diff-heading {
  margin: 0;
  font-size: .74rem;
  font-weight: 700;
  letter-spacing: .04em;
  text-transform: uppercase;
  color: var(--text-secondary, #94a3b8);
}
.balance-diff-rows {
  margin: 0;
  display: grid;
  gap: .4rem;
}
.balance-diff-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: .75rem;
}
.balance-diff-row dt {
  font-size: .86rem;
  font-weight: 500;
  color: var(--text-secondary, #94a3b8);
}
.balance-diff-row dd {
  margin: 0;
}
.balance-diff-row--net {
  margin-top: .25rem;
  padding-top: .55rem;
  border-top: 1px solid rgba(148, 163, 184, 0.2);
}
.balance-diff-row--net dt {
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
.balance-diff-value {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: .9rem;
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}
.balance-diff-value.is-credit,
.balance-diff-value.is-positive {
  color: #34d399;
}
.balance-diff-value.is-debit,
.balance-diff-value.is-negative {
  color: #fda4af;
}
.balance-diff-value.is-fee {
  color: #cbd5e1;
  font-weight: 600;
}
.balance-diff-value.is-neutral {
  color: var(--text-primary, #f8fafc);
}
.balance-diff-row--net .balance-diff-value {
  font-size: .98rem;
}
</style>
