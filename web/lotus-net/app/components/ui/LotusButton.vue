<script setup lang="ts">
const props = withDefaults(defineProps<{
  variant?: 'primary' | 'secondary' | 'ghost'
  to?: string
  href?: string
  external?: boolean
  type?: 'button' | 'submit' | 'reset'
}>(), {
  variant: 'primary',
  type: 'button',
})
</script>

<template>
  <NuxtLink
    v-if="props.to"
    :to="props.to"
    :external="props.external"
    class="lotus-btn"
    :class="`variant-${props.variant}`"
  >
    <slot />
  </NuxtLink>
  <a
    v-else-if="props.href"
    :href="props.href"
    :target="props.external ? '_blank' : undefined"
    :rel="props.external ? 'noopener noreferrer' : undefined"
    class="lotus-btn"
    :class="`variant-${props.variant}`"
  >
    <slot />
  </a>
  <button
    v-else
    :type="props.type"
    class="lotus-btn"
    :class="`variant-${props.variant}`"
  >
    <slot />
  </button>
</template>

<style scoped>
.lotus-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  min-block-size: 2.75rem;
  padding: 0.55rem 1.25rem;
  border-radius: 999px;
  font: inherit;
  font-size: 0.95rem;
  font-weight: 700;
  line-height: 1.2;
  text-decoration: none;
  cursor: pointer;
  border: 1.5px solid transparent;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.lotus-btn.variant-primary {
  background: #69007f;
  color: #ffffff;
}

.lotus-btn.variant-primary:hover {
  background: #530065;
}

.lotus-btn.variant-secondary {
  background: #ffffff;
  color: #69007f;
  border-color: #69007f;
}

.lotus-btn.variant-secondary:hover {
  background: #f6eef7;
}

.lotus-btn.variant-ghost {
  background: transparent;
  color: #69007f;
}

.lotus-btn.variant-ghost:hover {
  background: #f1e5f2;
}

.lotus-btn:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}
</style>
