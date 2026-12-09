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
    pdfLetter: '/assets/lotus-flyer-broadsheet.pdf',
    pdfA4: '/assets/lotus-flyer-broadsheet-a4.pdf',
    alt: t('flyersPage.editions.broadsheet.alt'),
  },
  {
    value: 'commons',
    label: t('flyersPage.editions.commons.tab'),
    bestFor: t('flyersPage.editions.commons.bestFor'),
    svg: '/assets/lotus-flyer-commons.svg',
    pdfLetter: '/assets/lotus-flyer-commons.pdf',
    pdfA4: '/assets/lotus-flyer-commons-a4.pdf',
    alt: t('flyersPage.editions.commons.alt'),
  },
  {
    value: 'cypherpunk',
    label: t('flyersPage.editions.cypherpunk.tab'),
    bestFor: t('flyersPage.editions.cypherpunk.bestFor'),
    svg: '/assets/lotus-flyer-cypherpunk.svg',
    pdfLetter: '/assets/lotus-flyer-cypherpunk.pdf',
    pdfA4: '/assets/lotus-flyer-cypherpunk-a4.pdf',
    alt: t('flyersPage.editions.cypherpunk.alt'),
  },
])

const selectedFlyer = ref('broadsheet')
const paperSize = ref('letter')
const flyerTabItems = computed(() =>
  FLYER_EDITIONS.value.map(ed => ({ value: ed.value, label: ed.label })),
)

function detectRegionalPaperSize() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
    const lang = (navigator.language || '').toUpperCase()
    const letterTz = /^(America\/(New_York|Detroit|Chicago|Indiana|Kentucky|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Adak|Toronto|Montreal|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Mexico_City|Monterrey|Tijuana|Cancun|Guatemala|Managua|Tegucigalpa|El_Salvador|Costa_Rica|Panama|Santo_Domingo|Puerto_Rico)|Pacific\/Honolulu|Asia\/Manila)/
    if (letterTz.test(tz)) return 'letter'
    if (/-US$|-CA$|-MX$|-PH$/.test(lang)) return 'letter'
    return 'a4'
  } catch {
    return 'letter'
  }
}

onMounted(() => {
  paperSize.value = detectRegionalPaperSize()
})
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
              <div class="paper-size-toggle" role="group" aria-label="Paper size">
                <button
                  type="button"
                  class="paper-pill"
                  :class="{ 'paper-pill--active': paperSize === 'letter' }"
                  @click="paperSize = 'letter'"
                >
                  US Letter (8.5 × 11 in)
                </button>
                <button
                  type="button"
                  class="paper-pill"
                  :class="{ 'paper-pill--active': paperSize === 'a4' }"
                  @click="paperSize = 'a4'"
                >
                  A4 (210 × 297 mm)
                </button>
              </div>
              <div class="flyer-actions">
                <a class="button" :href="paperSize === 'a4' ? ed.pdfA4 : ed.pdfLetter" download>{{ t('flyersPage.downloadPdf') }} ({{ paperSize === 'a4' ? 'A4' : 'Letter' }})</a>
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

.paper-size-toggle {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-bottom: 1rem;
}

.paper-pill {
  padding: 0.36rem 0.8rem;
  border-radius: 999px;
  border: 1px solid #d5c5dc;
  background: #fff;
  color: #42354c;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}

.paper-pill--active {
  background: var(--purple, #6b0080);
  border-color: var(--purple, #6b0080);
  color: #fff;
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
