<script setup>
import { useI18n } from 'vue-i18n'

// Lotus Updates as the account service renders them: finished HTML, in which
// dates and links within the site still have to follow the reader's language.
const props = defineProps({ html: { type: String, required: true } })
const { locale } = useI18n({ useScope: 'global' })
const lp = useLocalizedHref()
const area = ref(null)

function localize() {
  for (const time of area.value.querySelectorAll('time')) {
    time.textContent = new Date(time.dateTime).toLocaleDateString(locale.value, { dateStyle: 'long', timeZone: 'UTC' })
    time.lang = locale.value
  }
  for (const link of area.value.querySelectorAll('a[href^="/"]')) {
    link.dataset.path ??= link.getAttribute('href')
    link.href = lp(link.dataset.path)
  }
}
onMounted(localize)
watch([() => props.html, locale], localize, { flush: 'post' })
</script>

<template>
  <!-- The edge looks for data-update-posts and puts the newest posts in it. -->
  <!-- eslint-disable-next-line vue/no-v-html -- the account service lets no raw HTML of a post through -->
  <div ref="area" data-update-posts v-html="html" />
</template>

<style scoped>
:deep(.update-entry) {
  padding: 1.25rem 0;
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
:deep(h3) {
  margin: 0 0 0.3rem;
  font-size: 1.3rem;
}
:deep(.date) {
  min-block-size: 1.65rem;
  line-height: 1.5;
  color: #655a65;
  margin-top: 0;
  font-size: 0.92rem;
}
:deep(img) { max-width: 100%; height: auto; }
:deep(pre) { white-space: pre-wrap; }
</style>
