<script setup lang="ts">
import { computed } from "vue";
import { formatXpi } from "../../src/utils/format";

const props = withDefaults(
  defineProps<{
    /** Amount in raw atoms (1 XPI = 1,000,000 atoms). Preferred to avoid floating-point drift. */
    atoms?: bigint | number | string;
    /** Amount already in XPI units. Ignored when `atoms` is provided. */
    xpi?: number | string;
    /** Maximum fractional digits (0..6). */
    maxDecimals?: number;
    /** Minimum fractional digits (0..6). */
    minDecimals?: number;
    /** Whether to append the `XPI` unit suffix. */
    showUnit?: boolean;
    /** Whether to show a leading `+` for positive amounts. */
    showSign?: boolean;
    /** BCP 47 locale tag for number formatting. */
    locale?: string;
  }>(),
  {
    atoms: undefined,
    xpi: undefined,
    maxDecimals: 6,
    minDecimals: 0,
    showUnit: true,
    showSign: false,
    locale: "en-US",
  },
);

const formattedNumber = computed(() =>
  formatXpi({
    atoms: props.atoms,
    xpi: props.xpi,
    maxDecimals: props.maxDecimals,
    minDecimals: props.minDecimals,
    showUnit: false,
    showSign: props.showSign,
    locale: props.locale,
  }),
);
</script>

<template>
  <span class="lotus-amount lotus-tabular">
    <span class="lotus-amount__value">{{ formattedNumber }}</span>
    <span v-if="showUnit" class="lotus-amount__unit">XPI</span>
  </span>
</template>

<style scoped>
.lotus-amount {
  display: inline-flex;
  align-items: baseline;
  gap: 0.28em;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.lotus-amount__unit {
  font-size: 0.85em;
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
}
</style>
