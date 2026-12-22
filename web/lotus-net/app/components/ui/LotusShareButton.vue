<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n({ useScope: "global" });
const copied = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | null = null;

async function shareCurrentPage() {
  if (typeof window === "undefined") return;
  const url = window.location.href;
  const title = document.title || "Lotus (XPI)";
  try {
    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      await navigator.share({ title, url });
      return;
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") return;
  }
  try {
    await navigator.clipboard.writeText(url);
    copied.value = true;
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copied.value = false;
    }, 2200);
  } catch {
    // Clipboard unavailable in restricted contexts.
  }
}

onBeforeUnmount(() => {
  if (resetTimer) clearTimeout(resetTimer);
});
</script>

<template>
  <button
    type="button"
    class="lotus-share-btn"
    :class="{ 'lotus-share-btn--copied': copied }"
    :aria-label="copied ? t('raptureInfographic.highlight.shared') : t('raptureInfographic.highlight.shareCta')"
    :title="copied ? t('raptureInfographic.highlight.shared') : t('raptureInfographic.highlight.shareCta')"
    @click="shareCurrentPage"
  >
    <svg
      v-if="copied"
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      stroke-width="2.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
    <svg
      v-else
      viewBox="0 0 24 24"
      width="17"
      height="17"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
      <polyline points="16 6 12 2 8 6" />
      <line x1="12" y1="2" x2="12" y2="15" />
    </svg>
  </button>
</template>

<style scoped>
.lotus-share-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--lotus-border, #ddd5e0);
  background: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
}

.lotus-share-btn:hover {
  background: var(--lotus-accent-bg, #f7eefa);
  border-color: rgba(107, 0, 128, 0.28);
  color: var(--lotus-accent-text, #6b0080);
}

.lotus-share-btn--copied {
  background: #edf9f4;
  border-color: #9ad8c1;
  color: #007a59;
}

.lotus-share-btn:focus-visible {
  outline: var(--lotus-focus-ring, 2px solid #1768a1);
  outline-offset: 2px;
}
</style>
