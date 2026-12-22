<script setup lang="ts">
const props = withDefaults(defineProps<{
  tone?: 'info' | 'success' | 'warning' | 'danger'
  role?: 'alert' | 'status'
}>(), {
  tone: 'info',
})

const resolvedRole = computed(() => props.role ?? (props.tone === 'danger' || props.tone === 'warning' ? 'alert' : 'status'))
</script>

<template>
  <div
    :role="resolvedRole"
    class="ui-alert"
    :class="`ui-alert--${props.tone}`"
  >
    <slot />
  </div>
</template>

<style scoped>
.ui-alert {
  padding: 0.72rem 0.95rem;
  border: 1px solid transparent;
  border-inline-start-width: 3px;
  border-radius: 0.55rem;
  font-size: 0.94rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.ui-alert--info {
  background: #f6f1fa;
  border-color: #e0cde6;
  border-inline-start-color: #6b0080;
  color: #32193d;
}

.ui-alert--success {
  background: #f0fdf4;
  border-color: #bbf7d0;
  border-inline-start-color: #15803d;
  color: #14532d;
}

.ui-alert--warning {
  background: #fffbeb;
  border-color: #fde68a;
  border-inline-start-color: #b45309;
  color: #78350f;
}

.ui-alert--danger {
  background: #fff1f2;
  border-color: #fecdd3;
  border-inline-start-color: #be123c;
  color: #881337;
}
</style>
