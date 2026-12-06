<script setup lang="ts">
const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost'
  to?: string
  href?: string
  external?: boolean
  type?: 'button' | 'submit' | 'reset'
  disabled?: boolean
}>(), {
  variant: 'secondary',
  type: 'button',
  disabled: false,
})

const root = ref<HTMLElement | { $el?: HTMLElement } | null>(null)

function focus(options?: FocusOptions) {
  const target = root.value && '$el' in root.value ? root.value.$el : root.value
  target?.focus?.(options)
}

defineExpose({ focus })
</script>

<template>
  <NuxtLink
    v-if="props.to"
    ref="root"
    :to="props.to"
    :external="props.external"
    class="ui-btn"
    :class="`ui-btn--${props.variant}`"
  >
    <slot />
  </NuxtLink>
  <a
    v-else-if="props.href"
    ref="root"
    :href="props.href"
    :target="props.external ? '_blank' : undefined"
    :rel="props.external ? 'noopener noreferrer' : undefined"
    class="ui-btn"
    :class="`ui-btn--${props.variant}`"
  >
    <slot />
  </a>
  <button
    v-else
    ref="root"
    :type="props.type"
    :disabled="props.disabled"
    class="ui-btn"
    :class="`ui-btn--${props.variant}`"
  >
    <slot />
  </button>
</template>

<style scoped>
.ui-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  min-inline-size: 0;
  max-inline-size: 100%;
  min-block-size: 44px;
  padding: 0.55rem 1rem;
  border-radius: 0.55rem;
  border: 1px solid transparent;
  font: inherit;
  font-size: 0.94rem;
  font-weight: 700;
  line-height: 1.25;
  text-decoration: none;
  text-align: center;
  white-space: normal;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
}

.ui-btn--primary {
  background: #54244e;
  border-color: #54244e;
  color: #ffffff;
}

.ui-btn--primary:hover:not(:disabled):not([aria-disabled="true"]) {
  background: #41163c;
  border-color: #41163c;
}

.ui-btn--secondary {
  background: #ffffff;
  border-color: #c5afc9;
  color: #54244e;
}

.ui-btn--secondary:hover:not(:disabled):not([aria-disabled="true"]) {
  background: #f6eef7;
  border-color: #674668;
}

.ui-btn--ghost {
  background: transparent;
  border-color: transparent;
  color: #54244e;
}

.ui-btn--ghost:hover:not(:disabled):not([aria-disabled="true"]) {
  background: #f6eef7;
}

.ui-btn--danger {
  background: #9f1239;
  border-color: #9f1239;
  color: #ffffff;
}

.ui-btn--danger:hover:not(:disabled):not([aria-disabled="true"]) {
  background: #881337;
  border-color: #881337;
}

.ui-btn--danger-ghost {
  background: transparent;
  border-color: transparent;
  color: #9f1239;
}

.ui-btn--danger-ghost:hover:not(:disabled):not([aria-disabled="true"]) {
  background: #fff1f2;
  border-color: #fecdd3;
}

.ui-btn:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}

.ui-btn:disabled,
.ui-btn[aria-disabled="true"] {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>
