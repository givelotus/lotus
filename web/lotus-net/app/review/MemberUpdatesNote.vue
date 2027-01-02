<script setup>
import { useI18n } from 'vue-i18n'

// What came of the last press, next to the button that was pressed. Both
// regions stay in the page, or a screen reader would miss what appears in them.
defineProps({ problem: { type: String, default: '' }, notice: { type: String, default: '' } })
const emit = defineEmits(['sign-in-again'])
const { t } = useI18n({ useScope: 'global' })
</script>

<template>
  <div class="post-note">
    <div role="alert">
      <template v-if="problem">{{ t(`adminArea.post.problem.${problem}`) }}
        <LotusButton v-if="problem === 'signInAgain'" size="sm" @click="emit('sign-in-again')">{{ t('adminArea.post.signInAgain') }}</LotusButton>
      </template>
    </div>
    <div role="status">{{ notice }}</div>
  </div>
</template>

<style scoped>
.post-note { font-weight: 600; }
</style>
