<script setup>
// The specification pages. scripts/specs.mjs renders the Markdown in docs/lotus/ into
// app/data/specs/ (nav.json and one file per page) before the site is built; this page shows
// them inside the site's own header and footer.
import { useI18n } from 'vue-i18n'
import nav from '../../../data/specs/nav.json'
import developerSections from '../../../data/developer-sections.json'
import { enhanceSdkTabs, katexStylesheet, renderMath, scrollSpy } from '../../../utils/specEnhance.js'
import '../../../assets/spec-page.css'

const loaders = import.meta.glob('../../../data/specs/pages/*.json', { import: 'default' })
const loaderFor = key => loaders[`../../../data/specs/pages/${key}.json`]

definePageMeta({
  key: route => `spec-${route.params.slug || 'index'}`,
  validate: route => nav.groups.some(group => group.pages.some(item => item.key === (route.params.slug || 'index'))),
})

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const key = route.params.slug || 'index'
const page = await loaderFor(key)()

const groupKey = { Protocol: 'specPage.groups.protocol', 'Building on Lotus': 'specPage.groups.building', Conformance: 'specPage.groups.conformance' }
const sectionKeyByHref = {
  '/developers/': 'developersPage.sections.overview',
  '/developers/specs/': 'developersPage.sections.spec',
  '/developers/docs/': 'developersPage.sections.search',
}
const sections = developerSections.map(section => ({ ...section, label: sectionKeyByHref[section.href] ? t(sectionKeyByHref[section.href]) : section.label }))

// The sidebar: each page, and under it its h2 sections with their h3 subsections.
const tree = nav.groups.map(group => ({
  ...group,
  pages: group.pages.map(item => {
    const branches = []
    for (const heading of item.headings) {
      if (heading.level === 2) branches.push({ ...heading, children: [] })
      else branches.at(-1)?.children.push(heading)
    }
    return { ...item, branches, current: item.key === key }
  }),
}))

const canonical = 'https://lotus.net' + page.route
useHead({
  title: `${page.title} · ${t('specPage.titleSuffix')}`,
  meta: [
    { name: 'description', content: page.description },
    { property: 'og:type', content: 'article' },
    { property: 'og:title', content: page.title },
    { property: 'og:description', content: page.description },
    { property: 'og:url', content: canonical },
  ],
  link: [
    { rel: 'canonical', href: canonical },
    { rel: 'stylesheet', href: '/developer-sections.css' },
    katexStylesheet,
  ],
})

const root = ref(null)
const article = ref(null)
let cleanups = []
onMounted(() => {
  cleanups = [renderMath(article.value), enhanceSdkTabs(article.value), scrollSpy(root.value, article.value)]
})
onBeforeUnmount(() => cleanups.forEach(cleanup => cleanup()))
</script>

<template>
  <div ref="root" class="spec-page">
    <details class="spec-menu">
      <summary>{{ t('specPage.contents') }}</summary>
      <SpecTree :tree="tree" where="menu" :group-label="name => groupKey[name] ? t(groupKey[name]) : name" :nav-label="t('specPage.navLabel')" />
    </details>
    <div class="spec-shell">
      <aside class="spec-sidebar">
        <SpecTree :tree="tree" where="side" :group-label="name => groupKey[name] ? t(groupKey[name]) : name" :nav-label="t('specPage.navLabel')" />
      </aside>
      <main id="content" tabindex="-1" class="spec-main">
        <nav class="developer-sections" :aria-label="t('developersPage.sectionsAria')">
          <a v-for="section in sections" :key="section.href" :href="section.href"
            :aria-current="section.href === '/developers/specs/' ? 'page' : undefined">{{ section.label }}</a>
        </nav>
        <article ref="article" class="spec-article" v-html="page.article" />
        <p class="spec-meta">
          <a :href="page.source">{{ t('specPage.source') }}</a> ·
          <a href="/developers/specs/vectors/index.json">{{ t('specPage.vectors') }}</a> ·
          <a href="/developers/docs/spec/">{{ t('specPage.singlePage') }}</a>
        </p>
        <nav class="spec-pager" :aria-label="t('specPage.pager')">
          <a v-if="page.prev" rel="prev" :href="page.prev.route"><small>{{ t('specPage.previous') }}</small>{{ page.prev.label }}</a>
          <span v-else />
          <a v-if="page.next" rel="next" :href="page.next.route"><small>{{ t('specPage.next') }}</small>{{ page.next.label }}</a>
        </nav>
      </main>
    </div>
  </div>
</template>
