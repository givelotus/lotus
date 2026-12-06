<script setup lang="ts">
const props = withDefaults(defineProps<{
  as?: 'article' | 'div' | 'section' | 'li'
  tone?: 'default' | 'tinted'
  padding?: 'default' | 'compact' | 'spacious'
}>(), {
  as: 'article',
  tone: 'default',
  padding: 'default',
})
</script>

<template>
  <component
    :is="props.as"
    class="lotus-card"
    :class="[`tone-${props.tone}`, `padding-${props.padding}`]"
  >
    <slot />
  </component>
</template>

<style scoped>
.lotus-card {
  display: grid;
  align-content: start;
  border-radius: 1rem;
  border: 1px solid #e4d7e7;
}

li.lotus-card {
  margin: 0;
  max-width: none;
}

.lotus-card.padding-default {
  padding: 1.35rem 1.45rem;
}

.lotus-card.padding-compact {
  padding: 1.05rem 1.15rem;
}

.lotus-card.padding-spacious {
  padding: clamp(1.3rem, 3.5vw, 2rem);
}

.lotus-card.tone-default {
  background: linear-gradient(160deg, #ffffff 32%, #faf6fb);
  box-shadow: 0 0.45rem 1rem -0.75rem rgba(84, 36, 78, 0.22);
}

.lotus-card.tone-tinted {
  background: #f6eef7;
  border-color: #d9c0e0;
}
</style>
