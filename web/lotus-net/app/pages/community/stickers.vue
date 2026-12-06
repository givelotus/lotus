<script setup>
import LotusButton from '../../components/ui/LotusButton.vue'
import LotusCard from '../../components/ui/LotusCard.vue'
import LotusSelect from '../../components/ui/LotusSelect.vue'
import { STICKER_QRS } from '../../data/sticker-qrs.js'

useHead({
  title: 'Printable Lotus (XPI) QR Stickers',
  meta: [{
    name: 'description',
    content: 'Print a free sheet of 24 scannable Lotus (XPI) QR stickers—six high-contrast designs for laptops, storefronts, and local meetups.',
  }],
})

const STICKER_DESIGNS = [
  {
    id: 'money-we-make',
    headline: 'Money is what we make it.',
    urlLabel: 'lotus.net',
    qr: STICKER_QRS.home,
    variant: 'accent',
  },
  {
    id: 'nobody-printer',
    headline: 'Nobody controls the printer.',
    urlLabel: 'lotus.net/why-lotus/',
    qr: STICKER_QRS.whyLotus,
    variant: 'bold',
  },
  {
    id: 'accepted-here',
    headline: 'Lotus (XPI) Accepted Here',
    urlLabel: 'lotus.net/get-started/',
    qr: STICKER_QRS.getStarted,
    variant: 'merchant',
  },
  {
    id: 'digital-cash',
    headline: 'Digital cash. Zero banks. Zero blind signing.',
    urlLabel: 'lotus.net',
    qr: STICKER_QRS.home,
    variant: 'clean',
  },
  {
    id: 'giving-not-dumping',
    headline: 'Started by giving, not dumping.',
    urlLabel: 'lotus.net/gameplan/',
    qr: STICKER_QRS.gameplan,
    variant: 'tinted',
  },
  {
    id: 'honest-money',
    headline: 'Scan for honest money.',
    urlLabel: 'lotus.net',
    qr: STICKER_QRS.home,
    variant: 'dark',
  },
]

const packOptions = [
  { value: 'mixed', label: 'Mixed Pack — 4× of all 6 designs (24 stickers)' },
  ...STICKER_DESIGNS.map(design => ({
    value: design.id,
    label: `24× "${design.headline}"`,
  })),
]

const selectedPack = ref('mixed')

const sheetStickers = computed(() => {
  if (selectedPack.value === 'mixed') {
    return Array.from({ length: 24 }, (_, index) => STICKER_DESIGNS[index % STICKER_DESIGNS.length])
  }
  const match = STICKER_DESIGNS.find(design => design.id === selectedPack.value) ?? STICKER_DESIGNS[0]
  return Array.from({ length: 24 }, () => match)
})

function printSheet() {
  window.print()
}
</script>

<template>
  <main id="content" tabindex="-1" class="article sticker-page">
    <div class="instructions">
      <NuxtLink to="/community/">← Back to Community</NuxtLink>
      <h1>Printable Lotus QR stickers</h1>
      <p class="sticker-lead">
        Put Lotus (XPI) in the real world—every sticker includes a scannable QR code that lands directly on lotus.net, built for laptops, storefronts, and local meetups.
      </p>
      <p>
        Pick a mixed variety sheet or 24× of a single design (like a storefront badge), print at 100% scale on sticker paper, and cut along the dotted lines.
      </p>

      <div class="sticker-controls">
        <div class="pack-picker">
          <label for="sticker-pack-select" class="pack-label">Sticker sheet layout</label>
          <LotusSelect
            id="sticker-pack-select"
            v-model="selectedPack"
            :options="packOptions"
            aria-label="Choose sticker sheet layout"
            tone="light"
            full-width
          />
        </div>
        <LotusButton variant="primary" @click="printSheet">Print 24-sticker sheet</LotusButton>
      </div>

      <p class="pdf-note">
        Prefer the classic wordmark-only sheet?
      </p>
      <ul class="sticker-downloads" aria-label="Classic wordmark sticker sheet downloads">
        <li><a href="/assets/lotus-stickers-letter.pdf" download>US Letter PDF</a></li>
        <li><a href="/assets/lotus-stickers-a4.pdf" download>A4 PDF</a></li>
      </ul>
    </div>

    <ul class="sticker-sheet" aria-label="Printable Lotus QR stickers">
      <li
        v-for="(sticker, index) in sheetStickers"
        :key="`${selectedPack}-${index}`"
        class="sticker-cell"
        :class="{ 'more-stickers': index >= 6 }"
      >
        <div class="sticker-card" :class="`variant-${sticker.variant}`">
          <div class="sticker-copy">
            <div class="sticker-brand">
              <img
                class="sticker-icon"
                src="/assets/lotus-icon.png"
                alt=""
                width="20"
                height="20"
              />
              <span class="sticker-brand-name">Lotus · XPI</span>
            </div>
            <p class="sticker-headline">{{ sticker.headline }}</p>
            <p class="sticker-url">{{ sticker.urlLabel }}</p>
          </div>
          <div class="sticker-qr-frame">
            <svg
              class="sticker-qr"
              :viewBox="sticker.qr.viewBox"
              shape-rendering="crispEdges"
              role="img"
              :aria-label="`QR code for ${sticker.qr.url}`"
            >
              <rect width="100%" height="100%" fill="#ffffff" />
              <path :d="sticker.qr.path" stroke="#1e0b24" stroke-width="1" fill="none" />
            </svg>
          </div>
        </div>
      </li>
    </ul>

    <LotusCard as="section" tone="tinted" padding="spacious" class="sticker-cta" aria-labelledby="sticker-cta-heading">
      <h2 id="sticker-cta-heading">Ready to share Lotus locally?</h2>
      <p>
        Try a test XPI payment in Vase Web, or connect with neighbors and builders across Lotusia.
      </p>
      <div class="sticker-cta-actions">
        <LotusButton to="/get-started/" variant="primary">Get started</LotusButton>
        <LotusButton to="/community/" variant="secondary">Back to Community</LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.sticker-lead {
  font-size: clamp(1.08rem, 1.5vw, 1.24rem);
  font-weight: 600;
  color: var(--purple);
  line-height: 1.45;
  margin-bottom: 0.65rem;
}

.sticker-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.85rem 1rem;
  margin: 1.25rem 0 1rem;
}

.pack-picker {
  display: grid;
  gap: 0.35rem;
  flex: 1 1 18rem;
  max-width: 26rem;
}

.pack-label {
  font-size: 0.88rem;
  font-weight: 700;
  color: var(--purple);
}

.pdf-note {
  margin: 0.75rem 0 0.15rem;
  font-size: 0.92rem;
  color: #554759;
}

.sticker-downloads {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1.25rem;
  list-style: none;
  padding: 0;
  margin: 0 0 1.5rem;
}

.sticker-downloads li {
  margin: 0;
}

.sticker-downloads a {
  display: inline-grid;
  align-items: center;
  min-height: 44px;
  font-weight: 650;
}

.sticker-sheet {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 2.4in), 2.55in));
  gap: 0.18in;
  list-style: none;
  padding: 0;
  margin: 1rem 0 0;
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}

.sticker-cell {
  margin: 0;
  padding: 0;
  border: 1px dotted #8a798f;
  border-radius: 0.14in;
  overflow: hidden;
  break-inside: avoid;
}

.sticker-card {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.1in;
  width: 100%;
  min-height: 1.05in;
  padding: 0.1in 0.11in;
  border-radius: 0.13in;
  background: #ffffff;
  color: #1e0b24;
  print-color-adjust: exact;
  -webkit-print-color-adjust: exact;
}

.sticker-copy {
  display: grid;
  gap: 0.04in;
  min-width: 0;
}

.sticker-brand {
  display: inline-flex;
  align-items: center;
  gap: 0.045in;
}

.sticker-icon {
  width: 0.15in;
  height: 0.15in;
  display: block;
  flex: none;
}

.sticker-brand-name {
  font-size: 7.5pt;
  font-weight: 800;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #69007f;
  line-height: 1;
}

.sticker-headline {
  margin: 0;
  font-size: 9.2pt;
  font-weight: 800;
  line-height: 1.15;
  color: #1e0b24;
  letter-spacing: -0.01em;
}

.sticker-url {
  margin: 0;
  font-size: 7.2pt;
  font-weight: 700;
  color: #5b2e66;
  line-height: 1.1;
  word-break: break-word;
}

.sticker-qr-frame {
  flex: none;
  width: 0.72in;
  height: 0.72in;
  padding: 0.025in;
  box-sizing: border-box;
  border-radius: 0.06in;
  background: #ffffff;
  border: 1px solid #e4d7e7;
  display: grid;
  place-items: center;
}

.sticker-qr {
  width: 100%;
  height: 100%;
  display: block;
}

/* Variant 1: Light card with purple left accent bar */
.variant-accent {
  background: #ffffff;
  border-left: 0.06in solid #69007f;
}

/* Variant 2: Light card with extra-bold headline */
.variant-bold {
  background: #fffdff;
  border: 1.5px solid #2e1536;
}

.variant-bold .sticker-headline {
  font-size: 9.6pt;
  font-weight: 900;
}

/* Variant 3: Storefront / merchant badge with purple border */
.variant-merchant {
  background: #fdf9fe;
  border: 2px solid #69007f;
}

.variant-merchant .sticker-brand-name {
  background: #69007f;
  color: #ffffff;
  padding: 0.015in 0.045in;
  border-radius: 0.04in;
  font-size: 6.8pt;
}

.variant-merchant .sticker-headline {
  color: #3b1644;
}

/* Variant 4: Clean white card */
.variant-clean {
  background: #ffffff;
  border: 1px solid #d8c8dc;
}

.variant-clean .sticker-headline {
  font-size: 8.6pt;
}

/* Variant 5: Light tinted card */
.variant-tinted {
  background: #f5ebf7;
  border: 1px solid #d4b7dc;
}

.variant-tinted .sticker-qr-frame {
  border-color: #d4b7dc;
}

/* Variant 6: High-contrast dark purple sticker with crisp white QR box */
.variant-dark {
  background: #3b1644;
  color: #ffffff;
  border: 1px solid #3b1644;
}

.variant-dark .sticker-brand-name {
  color: #f0c9f7;
}

.variant-dark .sticker-headline {
  color: #ffffff;
  font-size: 9.5pt;
}

.variant-dark .sticker-url {
  color: #e6c6ee;
}

.variant-dark .sticker-qr-frame {
  background: #ffffff;
  border-color: #ffffff;
}

.sticker-cta {
  margin-top: 2.25rem;
  gap: 0.75rem;
}

.sticker-cta h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0;
  font-size: 1.45rem;
  color: var(--purple);
}

.sticker-cta p {
  margin: 0;
}

.sticker-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.35rem;
}

@media screen {
  .sticker-sheet .more-stickers {
    display: none;
  }
}

@media print {
  :global(body:has(.sticker-page) header),
  :global(body:has(.sticker-page) footer),
  :global(body:has(.sticker-page) .skip),
  .instructions,
  .sticker-cta {
    display: none;
  }

  .sticker-page {
    margin: 0;
    padding: 0;
    width: auto;
    max-width: none;
  }

  .sticker-sheet {
    display: grid;
    grid-template-columns: repeat(3, 2.2in);
    gap: 0.14in;
    margin: 0;
    padding: 0;
    print-color-adjust: exact;
    -webkit-print-color-adjust: exact;
  }

  .sticker-cell {
    width: 2.2in;
    height: 0.95in;
    box-sizing: border-box;
  }

  .sticker-card {
    width: 100%;
    height: 100%;
    min-height: 0;
    padding: 0.08in 0.09in;
    gap: 0.08in;
  }

  .sticker-headline {
    font-size: 8.6pt;
  }

  .variant-clean .sticker-headline {
    font-size: 8pt;
  }

  .sticker-qr-frame {
    width: 0.68in;
    height: 0.68in;
  }
}
</style>
