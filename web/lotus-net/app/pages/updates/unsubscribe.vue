<script setup>
import { useI18n } from 'vue-i18n'
import LotusButton from '../../components/ui/LotusButton.vue'

// Every Lotus Updates email links here. The part after # says whose updates
// to turn off, and so never reaches a server log on the way.
const { t } = useI18n({ useScope: 'global' })
const { url } = useCitizensApi()
const state = ref('ready')

async function unsubscribe() {
  state.value = 'busy'
  const token = location.hash.slice(1)
  try {
    await $fetch(url(`/api/v1/updates/unsubscribe/${encodeURIComponent(token || '-')}`), {
      method: 'POST', body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }), retry: 0,
    })
    state.value = 'done'
  } catch (failure) {
    state.value = failure.statusCode === 404 ? 'invalid' : 'failed'
  }
}

useHead({
  title: () => t('updatesPage.unsubscribe.heading'),
  meta: [{ name: 'robots', content: 'noindex' }, { name: 'referrer', content: 'no-referrer' }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>{{ t('updatesPage.unsubscribe.heading') }}</h1>
    <p v-if="state === 'done'" role="status">{{ t('updatesPage.unsubscribe.done') }}</p>
    <template v-else>
      <p>{{ t('updatesPage.unsubscribe.body') }}</p>
      <p v-if="state === 'invalid' || state === 'failed'" role="alert">{{ t(`updatesPage.unsubscribe.${state}`) }}</p>
      <LotusButton :disabled="state === 'busy'" @click="unsubscribe">{{ t('updatesPage.unsubscribe.button') }}</LotusButton>
    </template>
  </main>
</template>
