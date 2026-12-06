<script setup lang="ts">
const props = defineProps<{
  id: string
  label: string
  hint?: string
  error?: string
}>()

const hintId = computed(() => (props.hint ? `${props.id}-hint` : undefined))
const errorId = computed(() => (props.error ? `${props.id}-error` : undefined))
const describedBy = computed(() => {
  const ids = [hintId.value, errorId.value].filter(Boolean)
  return ids.length ? ids.join(' ') : undefined
})
</script>

<template>
  <div class="ui-field" :class="{ 'ui-field--error': Boolean(props.error) }">
    <label :for="props.id" class="ui-field-label">{{ props.label }}</label>
    <div class="ui-field-control">
      <slot
        :id="props.id"
        :error-id="errorId"
        :hint-id="hintId"
        :described-by="describedBy"
        :invalid="Boolean(props.error)"
      />
    </div>
    <p v-if="props.hint" :id="hintId" class="ui-field-hint">{{ props.hint }}</p>
    <p v-if="props.error" :id="errorId" role="alert" class="ui-field-error">{{ props.error }}</p>
  </div>
</template>

<style scoped>
.ui-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.35rem;
  min-inline-size: 0;
}

.ui-field-label {
  font-size: 0.94rem;
  font-weight: 700;
  line-height: 1.3;
  color: var(--ink, #221c25);
  overflow-wrap: anywhere;
}

.ui-field-control {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  min-inline-size: 0;
}

.ui-field-control :deep(input),
.ui-field-control :deep(textarea) {
  box-sizing: border-box;
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 44px;
  padding: 0.6rem 0.78rem;
  border: 1px solid #c9b8ce;
  border-radius: 0.55rem;
  background: #ffffff;
  color: var(--ink, #221c25);
  font: inherit;
  line-height: 1.35;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.ui-field-control :deep(input:focus-visible),
.ui-field-control :deep(textarea:focus-visible) {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
  border-color: #54244e;
}

.ui-field-control :deep(input:disabled),
.ui-field-control :deep(textarea:disabled) {
  background: #f6f3f7;
  color: #6b5e70;
  cursor: not-allowed;
}

.ui-field--error .ui-field-control :deep(input),
.ui-field--error .ui-field-control :deep(textarea) {
  border-color: #be123c;
  background: #fffafb;
}

.ui-field-hint {
  margin: 0;
  font-size: 0.87rem;
  line-height: 1.4;
  color: #5c5161;
  overflow-wrap: anywhere;
}

.ui-field-error {
  margin: 0;
  font-size: 0.9rem;
  font-weight: 600;
  line-height: 1.4;
  color: #9f1239;
  overflow-wrap: anywhere;
}
</style>
