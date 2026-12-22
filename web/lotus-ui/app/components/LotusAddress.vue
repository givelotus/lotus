<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { buildLotusUri, truncateAddress } from "../../src/utils/format";

const props = withDefaults(
  defineProps<{
    address: string;
    truncate?: boolean;
    startChars?: number;
    endChars?: number;
    copyable?: boolean;
    deepLink?: boolean;
    amountXpi?: number | string;
    copyLabel?: string;
    copiedLabel?: string;
  }>(),
  {
    truncate: true,
    startChars: 12,
    endChars: 6,
    copyable: true,
    deepLink: true,
    amountXpi: undefined,
    copyLabel: "Copy address",
    copiedLabel: "Copied",
  },
);

const emit = defineEmits<{
  copied: [address: string];
}>();

const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

const displayAddress = computed(() =>
  props.truncate
    ? truncateAddress(props.address, props.startChars, props.endChars)
    : props.address.trim(),
);

const lotusHref = computed(() =>
  buildLotusUri(props.address, props.amountXpi),
);

async function copyAddress() {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(props.address.trim());
    }
    copied.value = true;
    emit("copied", props.address.trim());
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
  <span class="lotus-address">
    <a
      v-if="deepLink"
      :href="lotusHref"
      class="lotus-address__code lotus-address__link"
      :title="address"
    >
      {{ displayAddress }}
    </a>
    <code v-else class="lotus-address__code" :title="address">
      {{ displayAddress }}
    </code>

    <button
      v-if="copyable"
      type="button"
      class="lotus-address__copy"
      :aria-label="copied ? copiedLabel : copyLabel"
      @click="copyAddress"
    >
      {{ copied ? copiedLabel : copyLabel }}
    </button>

    <span class="lotus-sr-only" role="status" aria-live="polite">
      {{ copied ? copiedLabel : "" }}
    </span>
  </span>
</template>

<style scoped>
.lotus-address {
  display: inline-flex;
  align-items: center;
  gap: var(--lotus-space-2, 0.5rem);
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 0.25rem 0.45rem 0.25rem 0.6rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.lotus-address__code {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--lotus-font-mono, monospace);
  font-size: var(--lotus-text-sm, 0.875rem);
  color: var(--lotus-ink, #221c25);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lotus-address__link {
  color: var(--lotus-accent-text, var(--ui-accent-text));
  text-decoration: none;
}

.lotus-address__link:hover {
  text-decoration: underline;
}

.lotus-address__link:focus-visible,
.lotus-address__copy:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: var(--lotus-focus-offset, 2px);
}

.lotus-address__copy {
  flex-shrink: 0;
  padding: 0.15rem 0.5rem;
  border-radius: var(--lotus-radius-sm, 0.375rem);
  border: 1px solid var(--lotus-border-strong, #beb2c4);
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.lotus-address__copy:hover {
  background-color: var(--lotus-accent-bg, #f7eefa);
  border-color: var(--lotus-accent, var(--ui-accent));
  color: var(--lotus-accent-text, var(--ui-accent-text));
}
</style>
