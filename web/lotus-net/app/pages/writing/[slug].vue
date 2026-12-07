<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import essays from '../../data/writings.generated.json'

definePageMeta({
  key: route => route.params.slug,
  validate: route => essays.some(essay => essay.slug === route.params.slug),
})

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const essay = essays.find(item => item.slug === route.params.slug)
if (!essay) throw createError({ statusCode: 404, statusMessage: t('writingPage.article.notFound') })

useHead({
  title: () => essay.title || t('writingPage.metaTitle'),
  meta: [
    { name: 'description', content: () => essay.summary || t('writingPage.metaDescription') },
    { name: 'author', content: essay.author },
    { property: 'og:type', content: 'article' },
    { property: 'article:published_time', content: essay.published },
  ],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article essay">
    <NuxtLink :to="lp('/writing/')">{{ t('writingPage.article.allWriting') }}</NuxtLink>
    <article>
      <h1>{{ essay.title }}</h1>
      <p class="byline">{{ essay.author }} · <time :datetime="essay.published">{{ essay.publishedLabel }}</time></p>
      <p v-if="essay.archiveNote" class="archive-note">{{ essay.archiveNote }}</p>
      <div class="essay-body" v-html="essay.html" />
      <footer v-if="essay.original" class="essay-source">
        <a :href="essay.original">{{ essay.sourceLabel || t('writingPage.article.originalSource') }}</a>
      </footer>
    </article>
  </main>
</template>

<style scoped>
.essay { max-width: 44rem; }
.essay h1 { font-size: clamp(2rem, 5vw, 3.75rem); margin: .85rem 0; }
.byline { color: #655a65; }
.archive-note { padding: .7rem .95rem; border-inline-start: 3px solid var(--purple); background: #f6edf8; }
.essay-body { font-size: clamp(1rem, 2.4vw, 1.15rem); overflow-wrap: anywhere; }
.essay-body :deep(blockquote) { border-inline-start: 3px solid var(--line); margin-inline: 0; padding-inline-start: 1rem; }
.essay-body :deep(img) { max-width: 100%; height: auto; }
.essay-source { background: transparent; border-top: 1px solid var(--line); margin-top: 2rem; padding-top: 1rem; }
.essay-source a { color: var(--purple); }
</style>
