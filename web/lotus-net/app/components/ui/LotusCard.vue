<script setup lang="ts">
const props = withDefaults(defineProps<{
  as?: 'article' | 'div' | 'section'
  tone?: 'default' | 'tinted'
}>(), {
  as: 'article',
  tone: 'default',
})
</script>

<template>
  <component :is="props.as" class="lotus-card" :class="`tone-${props.tone}`">
    <slot />
  </component>
</template>

<style scoped>
.lotus-card {
  display: grid;
  align-content: start;
  padding: 1.35rem 1.45rem;
  border-radius: 1rem;
  border: 1px solid #e4d7e7;
}

.lotus-card.tone-default {
  background: linear-gradient(160deg, #ffffff 32%, #faf6fb);
  box-shadow: 0 0.45rem 1rem -0.75rem rgba(84, 36, 78, 0.22);
}

.lotus-card.tone-tinted {
  background: #f6eef7;
}
</style>
