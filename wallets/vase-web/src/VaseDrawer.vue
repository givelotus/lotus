<script setup>
defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  titleId: { type: String, default: undefined },
  ariaLabel: { type: String, default: undefined },
  closeLabel: { type: String, default: 'Close' },
  testId: { type: String, default: undefined },
  contentTestId: { type: String, default: undefined },
});

const emit = defineEmits(['close']);
</script>

<template>
  <div
    v-if="open"
    class="vase-drawer-backdrop"
    role="dialog"
    aria-modal="true"
    :aria-labelledby="titleId || undefined"
    :aria-label="!titleId ? (ariaLabel || title) : undefined"
    :data-testid="testId || undefined"
    @click.self="emit('close')"
    @keydown.esc="emit('close')"
  >
    <aside class="vase-drawer" :data-testid="contentTestId || undefined">
      <header class="vase-drawer-header">
        <div class="vase-drawer-heading">
          <h2 :id="titleId || undefined">{{ title }}</h2>
          <p v-if="subtitle" class="small muted vase-drawer-subtitle">{{ subtitle }}</p>
        </div>
        <div class="vase-drawer-header-actions">
          <slot name="header-actions" />
          <button
            type="button"
            class="icon-action-btn"
            :aria-label="closeLabel"
            @click="emit('close')"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>
      </header>
      <div class="vase-drawer-body">
        <slot />
      </div>
    </aside>
  </div>
</template>

<style scoped>
.vase-drawer-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: rgba(6, 8, 12, 0.62);
  display: flex;
  justify-content: flex-end;
  align-items: stretch;
}
.vase-drawer {
  position: relative;
  z-index: 910;
  width: min(420px, 100vw);
  height: 100%;
  background: var(--bg-surface, #151821);
  border-left: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.1));
  display: flex;
  flex-direction: column;
  padding: 1rem 1.1rem;
  gap: .85rem;
  overflow-y: auto;
}
.vase-drawer-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: .5rem;
  flex: 0 0 auto;
}
.vase-drawer-heading {
  display: grid;
  gap: .2rem;
  min-width: 0;
}
.vase-drawer-header h2 {
  margin: 0;
  font-size: 1.1rem;
}
.vase-drawer-subtitle {
  margin: 0;
}
.vase-drawer-header-actions {
  display: flex;
  align-items: center;
  gap: .35rem;
  flex: 0 0 auto;
}
.vase-drawer-body {
  display: flex;
  flex-direction: column;
  gap: .85rem;
  flex: 1 1 auto;
}
</style>
