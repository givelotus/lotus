<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusButton from '../../components/ui/LotusButton.vue'
import LotusCard from '../../components/ui/LotusCard.vue'

const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('flyersPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('flyersPage.metaDescription'),
  }],
})

const FLYER_EDITIONS = computed(() => [
  {
    value: 'broadsheet',
    label: t('flyersPage.editions.broadsheet.tab'),
    bestFor: t('flyersPage.editions.broadsheet.bestFor'),
    svg: '/assets/lotus-flyer-broadsheet.svg',
    pdf: '/assets/lotus-flyer-broadsheet.pdf',
    alt: t('flyersPage.editions.broadsheet.alt'),
  },
  {
    value: 'commons',
    label: t('flyersPage.editions.commons.tab'),
    bestFor: t('flyersPage.editions.commons.bestFor'),
    svg: '/assets/lotus-flyer-commons.svg',
    pdf: '/assets/lotus-flyer-commons.pdf',
    alt: t('flyersPage.editions.commons.alt'),
  },
  {
    value: 'cypherpunk',
    label: t('flyersPage.editions.cypherpunk.tab'),
    bestFor: t('flyersPage.editions.cypherpunk.bestFor'),
    svg: '/assets/lotus-flyer-cypherpunk.svg',
    pdf: '/assets/lotus-flyer-cypherpunk.pdf',
    alt: t('flyersPage.editions.cypherpunk.alt'),
  },
])

const selectedFlyer = ref('broadsheet')
const flyerTabItems = computed(() =>
  FLYER_EDITIONS.value.map(ed => ({ value: ed.value, label: ed.label })),
)
</script>

<template>
  <main id="content" tabindex="-1" class="article flyers-page">
    <NuxtLink :to="lp('/community/')">{{ t('flyersPage.backToCommunity') }}</NuxtLink>
    <p class="eyebrow flyers-eyebrow">{{ t('flyersPage.eyebrow') }}</p>
    <h1>{{ t('flyersPage.heading') }}</h1>
    <p class="flyers-lead">{{ t('flyersPage.lead') }}</p>

    <LotusTabs
      v-model="selectedFlyer"
      :items="flyerTabItems"
      :aria-label="t('flyersPage.tabsAria')"
      class="flyer-tabs"
    >
      <template v-for="ed in FLYER_EDITIONS" :key="ed.value" #[`tab-${ed.value}`]>
        <LotusCard as="div" padding="spacious" class="flyer-panel">
          <div class="flyer-panel-grid">
            <div class="flyer-preview-frame">
              <img :src="ed.svg" :alt="ed.alt" width="850" height="1100" />
            </div>
            <div class="flyer-meta">
              <h2>{{ ed.label }}</h2>
              <p class="flyer-best-for">{{ ed.bestFor }}</p>
              <p class="flyer-print-tip">{{ t('flyersPage.printTip') }}</p>
              <div class="flyer-actions">
                <a class="button" :href="ed.pdf" download>{{ t('flyersPage.downloadPdf') }}</a>
                <a class="secondary-cta" :href="ed.svg" download>{{ t('flyersPage.downloadSvg') }}</a>
              </div>
            </div>
          </div>
        </LotusCard>
      </template>
    </LotusTabs>

    <LotusCard as="section" tone="tinted" padding="spacious" class="flyers-next">
      <h2>{{ t('flyersPage.nextHeading') }}</h2>
      <p>{{ t('flyersPage.nextBody') }}</p>
      <div class="flyer-actions">
        <LotusButton :to="lp('/community/stickers/')" variant="primary">{{ t('flyersPage.stickersCta') }}</LotusButton>
        <LotusButton :to="lp('/gameplan/')" variant="secondary">{{ t('flyersPage.gameplanCta') }}</LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.flyers-page {
  max-width: 60rem;
}

.flyers-eyebrow {
  margin: 1rem 0 0.25rem;
}

.flyers-lead {
  font-size: clamp(1.06rem, 1.4vw, 1.18rem);
  color: var(--muted);
  line-height: 1.55;
  margin-bottom: 1.5rem;
}

.flyer-tabs {
  margin-top: 0.75rem;
}

.flyer-panel {
  margin-top: 0.9rem;
}

.flyer-panel-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
  gap: 1.75rem;
  align-items: center;
}

.flyer-preview-frame {
  border: 1px solid #d8c8de;
  border-radius: 0.6rem;
  overflow: hidden;
  background: #fcf9fd;
  box-shadow: 0 0.9rem 2rem -0.9rem #3d164340;
}

.flyer-preview-frame img {
  display: block;
  width: 100%;
  height: auto;
}

.flyer-meta h2 {
  margin: 0 0 0.6rem;
  font-size: 1.35rem;
  color: var(--ink);
}

.flyer-best-for {
  margin: 0 0 0.8rem;
  line-height: 1.58;
  color: var(--ink);
}

.flyer-print-tip {
  margin: 0 0 1.3rem;
  font-size: 0.92rem;
  color: #554759;
  line-height: 1.5;
}

.flyer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  align-items: center;
}

.flyers-next {
  margin-top: 2.25rem;
  display: grid;
  gap: 0.6rem;
}

.flyers-next h2,
.flyers-next p {
  margin: 0;
}

@media (max-width: 48rem) {
  .flyer-panel-grid {
    grid-template-columns: 1fr;
  }
}
</style>
