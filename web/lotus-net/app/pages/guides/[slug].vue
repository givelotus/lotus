<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import guides from '../../data/guides.generated.json'

definePageMeta({
  key: route => route.params.slug,
  validate: route => guides.some(guide => guide.slug === route.params.slug),
})

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const guide = guides.find(item => item.slug === route.params.slug)
if (!guide) throw createError({ statusCode: 404, statusMessage: t('guidesPage.article.notFound') })

useHead({
  title: () => guide.title || t('guidesPage.metaTitle'),
  meta: [
    { name: 'description', content: () => guide.summary || t('guidesPage.metaDescription') },
    { property: 'og:type', content: 'article' },
    { property: 'article:modified_time', content: guide.updated },
  ],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article essay">
    <NuxtLink :to="lp('/guides/')">{{ t('guidesPage.article.allGuides') }}</NuxtLink>
    <article>
      <h1>{{ guide.title }}</h1>
      <p class="byline">
        {{ guide.audience }} · {{ guide.readTime }} ·
        {{ t('guidesPage.article.updated') }} <time :datetime="guide.updated">{{ guide.updatedLabel }}</time>
      </p>
      <div class="essay-body" v-html="guide.html" />
    </article>
  </main>
</template>

<style scoped>
.essay { max-width: 48rem; }
.essay h1 { font-size: clamp(2rem, 5vw, 3.25rem); margin: .85rem 0; }
.byline { color: #655a65; }
.essay-body { font-size: clamp(1rem, 2.2vw, 1.12rem); overflow-wrap: anywhere; }
.essay-body :deep(blockquote) { border-inline-start: 3px solid var(--line); margin-inline: 0; padding-inline-start: 1rem; }
.essay-body :deep(img) { max-width: 100%; height: auto; }
.essay-body :deep(pre) { overflow-x: auto; padding: 1rem 1.1rem; border-radius: .6rem; background: #1e1921; color: #f6edf8; font-size: .9rem; line-height: 1.5; }
.essay-body :deep(pre code) { background: transparent; color: inherit; padding: 0; }
.essay-body :deep(table) { width: 100%; border-collapse: collapse; margin-block: 1.25rem; font-size: .95rem; }
.essay-body :deep(th),
.essay-body :deep(td) { text-align: start; padding: .6rem .75rem; border-bottom: 1px solid #e4d7e7; }
.essay-body :deep(th) { font-weight: 700; background: #faf6fb; }
</style>
