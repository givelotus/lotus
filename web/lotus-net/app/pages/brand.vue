<script setup>
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const lp = useLocalizedHref()
const { t } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('brand.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('brand.metaDescription'),
  }],
})

const copiedId = ref('')
let copyTimer = null

async function copyText(id, value) {
  if (typeof navigator === 'undefined' || !navigator.clipboard) return
  try {
    await navigator.clipboard.writeText(value)
    copiedId.value = id
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      if (copiedId.value === id) copiedId.value = ''
    }, 2200)
  } catch {
    // Clipboard access may be blocked in non-secure contexts
  }
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})

const LOGOS = computed(() => [
  {
    id: 'primary',
    title: t('brand.logos.items.primary.title'),
    description: t('brand.logos.items.primary.description'),
    src: '/assets/lotus-primary.png',
    href: '/assets/lotus-primary.png',
    filename: 'lotus-primary.png',
    format: 'PNG',
    wide: true,
  },
  {
    id: 'markSvg',
    title: t('brand.logos.items.markSvg.title'),
    description: t('brand.logos.items.markSvg.description'),
    src: '/assets/lotus-mark.svg',
    href: '/assets/lotus-mark.svg',
    filename: 'lotus-mark.svg',
    format: 'SVG',
    wide: false,
  },
  {
    id: 'iconPng',
    title: t('brand.logos.items.iconPng.title'),
    description: t('brand.logos.items.iconPng.description'),
    src: '/assets/lotus-icon.png',
    href: '/assets/lotus-icon.png',
    filename: 'lotus-icon.png',
    format: 'PNG',
    wide: false,
  },
  {
    id: 'icon512',
    title: t('brand.logos.items.icon512.title'),
    description: t('brand.logos.items.icon512.description'),
    src: '/citizens/icon-512.png',
    href: '/citizens/icon-512.png',
    filename: 'lotus-icon-512.png',
    format: 'PNG · 512×512',
    wide: false,
  },
  {
    id: 'shareCard',
    title: t('brand.logos.items.shareCard.title'),
    description: t('brand.logos.items.shareCard.description'),
    src: '/assets/lotus-share-card.png',
    href: '/assets/lotus-share-card.png',
    filename: 'lotus-share-card.png',
    format: 'PNG · 1200×630',
    wide: true,
    singleDark: true,
  },
])

const SWATCHES = computed(() => [
  {
    id: 'purple',
    name: t('brand.palette.swatches.purple.name'),
    role: t('brand.palette.swatches.purple.role'),
    hex: '#6b0080',
    lightText: true,
  },
  {
    id: 'plum',
    name: t('brand.palette.swatches.plum.name'),
    role: t('brand.palette.swatches.plum.role'),
    hex: '#54244e',
    lightText: true,
  },
  {
    id: 'ink',
    name: t('brand.palette.swatches.ink.name'),
    role: t('brand.palette.swatches.ink.role'),
    hex: '#221c25',
    lightText: true,
  },
  {
    id: 'tint',
    name: t('brand.palette.swatches.tint.name'),
    role: t('brand.palette.swatches.tint.role'),
    hex: '#faf6fb',
    lightText: false,
  },
  {
    id: 'paper',
    name: t('brand.palette.swatches.paper.name'),
    role: t('brand.palette.swatches.paper.role'),
    hex: '#ffffff',
    lightText: false,
  },
])

const BOILERPLATE = computed(() => [
  {
    id: 'oneSentence',
    title: t('brand.press.items.oneSentence.title'),
    body: t('brand.press.items.oneSentence.body'),
  },
  {
    id: 'shortParagraph',
    title: t('brand.press.items.shortParagraph.title'),
    body: t('brand.press.items.shortParagraph.body'),
  },
  {
    id: 'technicalSummary',
    title: t('brand.press.items.technicalSummary.title'),
    body: t('brand.press.items.technicalSummary.body'),
  },
])
</script>

<template>
  <main id="content" tabindex="-1" class="article brand-page">
    <p class="eyebrow">{{ t('brand.eyebrow') }}</p>
    <h1>{{ t('brand.heading') }}</h1>
    <p class="brand-lead">{{ t('brand.lead') }}</p>

    <div class="hero-actions">
      <LotusButton
        href="/downloads/lotus-brand-kit.zip"
        download="lotus-brand-kit.zip"
        variant="primary"
      >
        {{ t('brand.downloadKitCta') }}
      </LotusButton>
      <LotusButton to="/community/stickers/" variant="secondary">
        {{ t('brand.stickersCta') }}
      </LotusButton>
    </div>

    <section aria-labelledby="brand-logos">
      <h2 id="brand-logos">{{ t('brand.logos.heading') }}</h2>
      <p>{{ t('brand.logos.intro') }}</p>

      <div class="logo-grid">
        <LotusCard
          v-for="item in LOGOS"
          :key="item.id"
          class="logo-card"
          :class="{ 'is-wide': item.wide }"
        >
          <div v-if="item.singleDark" class="preview-single-dark">
            <img :src="item.src" :alt="item.title" loading="lazy">
          </div>
          <div v-else class="preview-split">
            <div class="preview-tile is-light">
              <span class="preview-label">{{ t('brand.logos.lightPreview') }}</span>
              <img :src="item.src" :alt="item.title" loading="lazy">
            </div>
            <div class="preview-tile is-dark">
              <span class="preview-label">{{ t('brand.logos.darkPreview') }}</span>
              <img :src="item.src" :alt="item.title" loading="lazy">
            </div>
          </div>

          <div class="logo-meta">
            <div class="logo-title-row">
              <h3>{{ item.title }}</h3>
              <span class="format-badge">{{ item.format }}</span>
            </div>
            <p>{{ item.description }}</p>
            <div class="logo-actions">
              <LotusButton
                :href="item.href"
                :download="item.filename"
                variant="secondary"
              >
                {{ t('brand.logos.downloadAsset', { format: item.format.split(' · ')[0] }) }}
              </LotusButton>
            </div>
          </div>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="brand-palette">
      <h2 id="brand-palette">{{ t('brand.palette.heading') }}</h2>
      <p>{{ t('brand.palette.intro') }}</p>

      <div class="swatch-grid">
        <LotusCard
          v-for="swatch in SWATCHES"
          :key="swatch.id"
          padding="compact"
          class="swatch-card"
        >
          <div
            class="swatch-chip"
            :class="{ 'has-light-text': swatch.lightText }"
            :style="{ backgroundColor: swatch.hex }"
          >
            <span class="swatch-hex">{{ swatch.hex }}</span>
          </div>
          <div class="swatch-info">
            <h3>{{ swatch.name }}</h3>
            <p class="swatch-role">{{ swatch.role }}</p>
            <LotusButton
              type="button"
              variant="ghost"
              class="copy-btn"
              @click="copyText(`swatch-${swatch.id}`, swatch.hex)"
            >
              {{ copiedId === `swatch-${swatch.id}` ? t('brand.copied') : t('brand.palette.copyHex', { hex: swatch.hex }) }}
            </LotusButton>
          </div>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="brand-rules">
      <h2 id="brand-rules">{{ t('brand.rules.heading') }}</h2>
      <p>{{ t('brand.rules.intro') }}</p>

      <div class="rules-grid">
        <LotusCard tone="tinted" padding="compact">
          <h3>{{ t('brand.rules.namingTitle') }}</h3>
          <ul class="rules-list">
            <li>{{ t('brand.rules.namingAlways') }}</li>
            <li>{{ t('brand.rules.namingNever') }}</li>
            <li>{{ t('brand.rules.namingUntranslated') }}</li>
          </ul>
        </LotusCard>

        <LotusCard padding="compact">
          <h3>{{ t('brand.rules.trademarkTitle') }}</h3>
          <p>{{ t('brand.rules.trademarkBody') }}</p>
          <p class="rules-note">{{ t('brand.rules.usageNote') }}</p>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="brand-press">
      <h2 id="brand-press">{{ t('brand.press.heading') }}</h2>
      <p>{{ t('brand.press.intro') }}</p>

      <div class="press-list">
        <LotusCard
          v-for="item in BOILERPLATE"
          :key="item.id"
          class="press-card"
        >
          <div class="press-header">
            <h3>{{ item.title }}</h3>
            <LotusButton
              type="button"
              variant="secondary"
              @click="copyText(`press-${item.id}`, item.body)"
            >
              {{ copiedId === `press-${item.id}` ? t('brand.copied') : t('brand.press.copyButton') }}
            </LotusButton>
          </div>
          <p class="press-body">{{ item.body }}</p>
        </LotusCard>
      </div>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" class="stickers-callout" aria-labelledby="brand-stickers">
      <h2 id="brand-stickers">{{ t('brand.stickersCallout.heading') }}</h2>
      <p>{{ t('brand.stickersCallout.body') }}</p>
      <div class="hero-actions">
        <LotusButton :to="lp('/community/stickers/')" variant="primary">
          {{ t('brand.stickersCallout.cta') }}
        </LotusButton>
        <LotusButton :to="lp('/community/')" variant="ghost">
          {{ t('brand.stickersCallout.communityCta') }}
        </LotusButton>
      </div>
    </LotusCard>

    <span class="sr-only" aria-live="polite">
      {{ copiedId ? t('brand.copiedAnnouncement') : '' }}
    </span>
  </main>
</template>

<style scoped>
.brand-page {
  width: min(90%, 66rem);
}

.eyebrow {
  margin: 0 0 0.55rem;
  font-size: 0.85rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--purple);
}

.brand-lead {
  font-size: 1.18rem;
  line-height: 1.5;
  max-width: 58ch;
}

.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem;
  margin-top: 1.4rem;
}

.logo-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.25rem;
  margin-top: 1.4rem;
}

.logo-card {
  gap: 1rem;
}

.logo-card.is-wide {
  grid-column: span 2;
}

.preview-split {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-radius: 0.75rem;
  overflow: hidden;
  border: 1px solid #e4d7e7;
}

.preview-tile {
  position: relative;
  display: grid;
  place-items: center;
  min-height: 9.5rem;
  padding: 2rem 1.25rem 1.25rem;
}

.preview-tile.is-light {
  background: #ffffff;
  color: #221c25;
}

.preview-tile.is-dark {
  background: #221c25;
  color: #ffffff;
}

.preview-tile img {
  max-width: 100%;
  max-height: 5.5rem;
  width: auto;
  height: auto;
  object-fit: contain;
}

.preview-label {
  position: absolute;
  top: 0.55rem;
  left: 0.7rem;
  font-size: 0.72rem;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  opacity: 0.7;
}

.preview-single-dark {
  border-radius: 0.75rem;
  overflow: hidden;
  border: 1px solid #e4d7e7;
  background: #221c25;
}

.preview-single-dark img {
  /* Show the whole card: cropping it hid the wordmark and the address. */
  display: block;
  width: 100%;
  max-width: 48rem;
  height: auto;
  aspect-ratio: 1200 / 630;
  margin: 0 auto;
}

.logo-meta {
  display: grid;
  gap: 0.5rem;
}

.logo-meta p {
  margin: 0;
  font-size: 0.96rem;
}

.logo-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.logo-title-row h3 {
  margin: 0;
  font-size: 1.25rem;
}

.format-badge {
  font-size: 0.78rem;
  font-weight: 700;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  background: #f6eef7;
  color: var(--purple);
  border: 1px solid #d9c0e0;
}

.logo-actions {
  margin-top: 0.35rem;
}

.swatch-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11.5rem, 1fr));
  gap: 1rem;
  margin-top: 1.4rem;
}

.swatch-card {
  gap: 0.85rem;
}

.swatch-chip {
  display: flex;
  align-items: flex-end;
  min-height: 5.5rem;
  padding: 0.7rem 0.85rem;
  border-radius: 0.65rem;
  border: 1px solid rgba(34, 28, 37, 0.14);
  color: #221c25;
}

.swatch-chip.has-light-text {
  color: #ffffff;
}

.swatch-hex {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9rem;
  font-weight: 700;
}

.swatch-info {
  display: grid;
  gap: 0.3rem;
}

.swatch-info h3 {
  margin: 0;
  font-size: 1.08rem;
}

.swatch-role {
  margin: 0;
  font-size: 0.88rem;
  opacity: 0.85;
}

.copy-btn {
  justify-self: start;
  padding-inline: 0.65rem;
  margin-left: -0.65rem;
}

.rules-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.25rem;
  margin-top: 1.4rem;
}

.rules-grid h3 {
  margin: 0 0 0.65rem;
  font-size: 1.22rem;
}

.rules-list {
  margin: 0;
  padding-left: 1.25rem;
}

.rules-note {
  margin-bottom: 0;
  font-size: 0.94rem;
}

.press-list {
  display: grid;
  gap: 1rem;
  margin-top: 1.4rem;
}

.press-card {
  gap: 0.75rem;
}

.press-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.press-header h3 {
  margin: 0;
  font-size: 1.22rem;
}

.press-body {
  margin: 0;
  max-width: none;
  font-size: 1rem;
  line-height: 1.6;
}

.stickers-callout {
  margin-top: 3rem;
  gap: 0.6rem;
}

.stickers-callout h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0;
}

.stickers-callout p {
  margin: 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (max-width: 760px) {
  .logo-grid,
  .rules-grid,
  .preview-split {
    grid-template-columns: 1fr;
  }

  .logo-card.is-wide {
    grid-column: auto;
  }
}
</style>
