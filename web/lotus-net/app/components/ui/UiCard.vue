<script setup lang="ts">
const props = withDefaults(defineProps<{
  as?: 'div' | 'section' | 'article'
  title?: string
  titleId?: string
  titleTag?: 'h2' | 'h3' | 'h4' | 'p'
  tone?: 'default' | 'tinted'
  padding?: 'default' | 'compact'
}>(), {
  as: 'div',
  titleTag: 'h3',
  tone: 'default',
  padding: 'default',
})

const slots = useSlots()
const hasHeader = computed(() => Boolean(props.title || slots.header || slots.actions))
</script>

<template>
  <component
    :is="props.as"
    class="ui-card"
    :class="[`ui-card--${props.tone}`, `ui-card--${props.padding}`]"
  >
    <div v-if="hasHeader" class="ui-card-header">
      <div class="ui-card-heading">
        <slot name="header">
          <component
            :is="props.titleTag"
            v-if="props.title"
            :id="props.titleId"
            class="ui-card-title"
          >
            {{ props.title }}
          </component>
        </slot>
      </div>
      <div v-if="slots.actions" class="ui-card-actions">
        <slot name="actions" />
      </div>
    </div>
    <div class="ui-card-body">
      <slot />
    </div>
    <div v-if="slots.footer" class="ui-card-footer">
      <slot name="footer" />
    </div>
  </component>
</template>

<style scoped>
.ui-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 0.9rem;
  min-inline-size: 0;
  border: 1px solid #e4d7e7;
  border-radius: 0.85rem;
  background: #ffffff;
  box-shadow: 0 1px 2px rgba(34, 28, 37, 0.04), 0 8px 20px -14px rgba(84, 36, 78, 0.22);
}

.ui-card--tinted {
  background: #faf6fb;
  border-color: #dfd0e3;
}

.ui-card--default {
  padding: 1.15rem 1.25rem;
}

.ui-card--compact {
  padding: 0.95rem 1.05rem;
}

.ui-card-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.85rem;
  border-bottom: 0;
}

.ui-card-heading {
  min-inline-size: 0;
}

.ui-card-title {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 800;
  line-height: 1.25;
  letter-spacing: -0.015em;
  color: var(--ink, #221c25);
  overflow-wrap: anywhere;
}

.ui-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}

.ui-card-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.8rem;
  min-inline-size: 0;
}

.ui-card-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem;
  padding-block-start: 0.8rem;
  border-block-start: 1px solid #ece2ee;
  background: transparent;
}
</style>
