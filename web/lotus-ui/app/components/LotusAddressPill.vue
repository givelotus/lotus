<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { truncateAddress } from "../../src/utils/format";
import { detectLotusAddressKind, type LotusAddressKind } from "../../src/utils/wallet";
import LotusBadge from "./LotusBadge.vue";

const props = withDefaults(
  defineProps<{
    value: string;
    kind?: LotusAddressKind;
    startChars?: number;
    endChars?: number;
    expandable?: boolean;
    copyable?: boolean;
    addressLabel?: string;
    paymentCodeLabel?: string;
    copyLabel?: string;
    copiedLabel?: string;
    expandLabel?: string;
    collapseLabel?: string;
  }>(),
  {
    kind: undefined,
    startChars: 12,
    endChars: 8,
    expandable: true,
    copyable: true,
    addressLabel: "Address",
    paymentCodeLabel: "Payment code",
    copyLabel: "Copy",
    copiedLabel: "Copied ✓",
    expandLabel: "Show full",
    collapseLabel: "Hide full",
  },
);

const emit = defineEmits<{
  copied: [value: string];
}>();

const expanded = ref(false);
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

const trimmedValue = computed(() => props.value.trim());

const resolvedKind = computed<LotusAddressKind>(
  () => props.kind ?? detectLotusAddressKind(trimmedValue.value),
);

const badgeText = computed(() =>
  resolvedKind.value === "payment-code" ? props.paymentCodeLabel : props.addressLabel,
);

const truncated = computed(() =>
  truncateAddress(trimmedValue.value, props.startChars, props.endChars),
);

const isTruncatable = computed(() => truncated.value !== trimmedValue.value);

async function copyValue() {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(trimmedValue.value);
    }
    copied.value = true;
    emit("copied", trimmedValue.value);
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copied.value = false;
    }, 2000);
  } catch {
    copied.value = false;
  }
}

onBeforeUnmount(() => {
  if (resetTimer) clearTimeout(resetTimer);
});
</script>

<template>
  <div class="lotus-address-pill" :class="{ 'lotus-address-pill--expanded': expanded }">
    <div class="lotus-address-pill__row">
      <LotusBadge
        :variant="resolvedKind === 'payment-code' ? 'accent' : 'neutral'"
        size="sm"
        class="lotus-address-pill__badge"
      >
        {{ badgeText }}
      </LotusBadge>

      <code class="lotus-address-pill__code" :title="trimmedValue">
        {{ expanded ? trimmedValue : truncated }}
      </code>

      <div class="lotus-address-pill__actions">
        <button
          v-if="expandable && isTruncatable"
          type="button"
          class="lotus-address-pill__btn lotus-address-pill__expand"
          :aria-expanded="expanded"
          :aria-label="expanded ? collapseLabel : expandLabel"
          @click="expanded = !expanded"
        >
          {{ expanded ? collapseLabel : expandLabel }}
        </button>

        <button
          v-if="copyable"
          type="button"
          class="lotus-address-pill__btn lotus-address-pill__copy"
          :class="{ 'lotus-address-pill__copy--done': copied }"
          :aria-label="copied ? copiedLabel : copyLabel"
          @click="copyValue"
        >
          {{ copied ? copiedLabel : copyLabel }}
        </button>
      </div>
    </div>

    <span class="lotus-sr-only" role="status" aria-live="polite">
      {{ copied ? copiedLabel : "" }}
    </span>
  </div>
</template>

<style scoped>
.lotus-address-pill {
  display: inline-flex;
  flex-direction: column;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: var(--lotus-space-2, 0.5rem) var(--lotus-space-3, 0.75rem);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border-default, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  font-family: var(--lotus-font-sans, sans-serif);
}

.lotus-address-pill__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--lotus-space-2, 0.5rem);
  min-width: 0;
}

.lotus-address-pill__badge {
  flex-shrink: 0;
}

.lotus-address-pill__code {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--lotus-font-mono, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink-primary, #221c25);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lotus-address-pill--expanded .lotus-address-pill__code {
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.lotus-address-pill__actions {
  display: inline-flex;
  align-items: center;
  gap: var(--lotus-space-1, 0.25rem);
  flex-shrink: 0;
  margin-left: auto;
}

.lotus-address-pill__btn {
  padding: 0.2rem 0.55rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface-paper, #ffffff);
  color: var(--lotus-ink-primary, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.lotus-address-pill__btn:hover {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent-primary, var(--ui-primary));
  color: var(--lotus-accent-text, var(--ui-accent-text));
}

.lotus-address-pill__btn:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-address-pill__copy--done {
  background-color: var(--lotus-success-bg, #eaf4ef);
  border-color: var(--lotus-success-border, #b7dbc9);
  color: var(--lotus-success-text, #1f513b);
}
</style>
