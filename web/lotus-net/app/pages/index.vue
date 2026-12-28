<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import { TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import NetworkPulse from '../components/NetworkPulse.vue'

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const router = useRouter()
const config = useRuntimeConfig().public
const vaseUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/')
const vaseMineUrl = computed(() => `${vaseUrl.value}#mine`)

// Winter Solstice mainnet launch: 2026-12-21T20:50:00Z (Unix 1797886200)
const SOLSTICE_LAUNCH_MS = 1797886200 * 1000
const solsticeParts = ref({ d: '--', h: '--', m: '--', s: '--' })
const solsticeLaunched = ref(false)
const launchBannerLines = computed(() => {
  const raw = t('home.hero.launchBanner')
  const sep = ' · '
  const idx = raw.lastIndexOf(sep)
  if (idx === -1) return { primary: raw, secondary: '' }
  return { primary: raw.slice(0, idx), secondary: raw.slice(idx + sep.length) }
})
let solsticeTimer = null
function updateSolsticeCountdown() {
  const diff = SOLSTICE_LAUNCH_MS - Date.now()
  if (diff <= 0) {
    solsticeLaunched.value = true
    if (solsticeTimer) {
      clearInterval(solsticeTimer)
      solsticeTimer = null
    }
    return
  }
  const totalSeconds = Math.floor(diff / 1000)
  solsticeParts.value = {
    d: String(Math.floor(totalSeconds / 86400)),
    h: String(Math.floor((totalSeconds % 86400) / 3600)).padStart(2, '0'),
    m: String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0'),
    s: String(totalSeconds % 60).padStart(2, '0'),
  }
}
onMounted(() => {
  updateSolsticeCountdown()
  solsticeTimer = setInterval(updateSolsticeCountdown, 1000)
})
onBeforeUnmount(() => {
  if (solsticeTimer) {
    clearInterval(solsticeTimer)
    solsticeTimer = null
  }
})
const VALID_LENSES = ['everyone', 'global', 'communities', 'builders']
function normalizeLens(val) {
  const s = Array.isArray(val) ? val[0] : val
  return VALID_LENSES.includes(s) ? s : 'everyone'
}
const activeLens = ref(normalizeLens(route.query.for))
watch(() => route.query.for, (q) => {
  const next = normalizeLens(q)
  if (next !== activeLens.value) activeLens.value = next
})
function onSelectLens(next) {
  const valid = normalizeLens(next)
  activeLens.value = valid
  const nextQuery = { ...route.query }
  if (valid === 'everyone') {
    delete nextQuery.for
  } else {
    nextQuery.for = valid
  }
  void router.replace({ query: nextQuery })
}

const LENS_CONFIG = {
  everyone: {
    topQuote: { key: 'satoshi2008', wiki: 'https://en.wikipedia.org/wiki/Satoshi_Nakamoto' },
    closingQuote: { key: 'hayek1984', wiki: 'https://en.wikipedia.org/wiki/Friedrich_Hayek' },
  },
  builders: {
    topQuote: { key: 'satoshi2008', wiki: 'https://en.wikipedia.org/wiki/Satoshi_Nakamoto' },
    closingQuote: { key: 'hayek1984', wiki: 'https://en.wikipedia.org/wiki/Friedrich_Hayek' },
  },
  communities: {
    topQuote: { key: 'maurin', wiki: 'https://en.wikipedia.org/wiki/Peter_Maurin' },
    closingQuote: { key: 'keynes1919', wiki: 'https://en.wikipedia.org/wiki/John_Maynard_Keynes' },
  },
  global: {
    topQuote: { key: 'keynes1919', wiki: 'https://en.wikipedia.org/wiki/John_Maynard_Keynes' },
    closingQuote: { key: 'hughes1993', wiki: 'https://en.wikipedia.org/wiki/Eric_Hughes_(cypherpunk)' },
  },
  christians: {
    topQuote: { key: 'maurin', wiki: 'https://en.wikipedia.org/wiki/Peter_Maurin' },
    closingQuote: { key: 'keynes1919', wiki: 'https://en.wikipedia.org/wiki/John_Maynard_Keynes' },
  },
}
const currentLensMeta = computed(() => LENS_CONFIG[activeLens.value] || LENS_CONFIG.everyone)
const homepage = 'https://lotus.net/'
const canonicalUrl = computed(() => {
  const path = route.path.endsWith('/') ? route.path : `${route.path}/`
  return `https://lotus.net${path}`
})
const title = computed(() => t('home.metaTitle'))
const description = computed(() => t('home.metaDescription'))
const shareImage = homepage + 'assets/lotus-share-card.png'
const shareImageAlt = 'Lotus flower mark beside the words “Money is what we make it.”'

useHead({
  title: () => t('home.metaTitle'),
  titleTemplate: null,
})
useSeoMeta({
  description,
  ogTitle: title,
  ogDescription: description,
  ogSiteName: 'Lotus',
  ogType: 'website',
  ogUrl: canonicalUrl,
  ogImage: shareImage,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageType: 'image/png',
  ogImageAlt: shareImageAlt,
  twitterCard: 'summary_large_image',
  twitterTitle: title,
  twitterDescription: description,
  twitterImage: shareImage,
  twitterImageAlt: shareImageAlt,
})
</script>

<template>
  <main id="content" tabindex="-1" class="home">
    <section class="hero">
      <div class="lens-bar-wrap">
        <TabsRoot :model-value="activeLens" class="lens-bar" @update:model-value="onSelectLens">
          <span class="lens-bar-label">{{ t('home.lenses.forLabel') }}</span>
          <TabsList class="lens-bar-list" :aria-label="t('home.lenses.ariaLabel')">
            <TabsTrigger
              v-for="lens in VALID_LENSES"
              :key="lens"
              :value="lens"
              class="lens-pill"
            >
              {{ t(`home.lenses.${lens}.label`) }}
            </TabsTrigger>
          </TabsList>
        </TabsRoot>
      </div>
      <div class="hero-stage">
        <div class="hero-text">
          <div class="solstice-banner">
            <div class="solstice-banner__head">
              <span class="solstice-banner__dot" aria-hidden="true" />
              <div class="solstice-banner__lines">
                <p class="solstice-banner__primary">{{ launchBannerLines.primary }}</p>
                <p v-if="launchBannerLines.secondary" class="solstice-banner__secondary">{{ launchBannerLines.secondary }}</p>
              </div>
            </div>
            <div v-if="!solsticeLaunched" class="solstice-countdown" aria-live="off">
              <span class="solstice-unit"><strong>{{ solsticeParts.d }}</strong>{{ t('home.hero.countdownUnits.d') }}</span>
              <span class="solstice-sep" aria-hidden="true">:</span>
              <span class="solstice-unit"><strong>{{ solsticeParts.h }}</strong>{{ t('home.hero.countdownUnits.h') }}</span>
              <span class="solstice-sep" aria-hidden="true">:</span>
              <span class="solstice-unit"><strong>{{ solsticeParts.m }}</strong>{{ t('home.hero.countdownUnits.m') }}</span>
              <span class="solstice-sep" aria-hidden="true">:</span>
              <span class="solstice-unit"><strong>{{ solsticeParts.s }}</strong>{{ t('home.hero.countdownUnits.s') }}</span>
            </div>
          </div>
          <p class="eyebrow hero-eyebrow">{{ t(`home.lenses.${activeLens}.eyebrow`) }}</p>
          <h1>{{ t('home.hero.headingPrefix') }}<em>{{ t('home.hero.headingEmphasis') }}</em></h1>
          <p class="hero-tagline">{{ t(`home.lenses.${activeLens}.tagline`) }}</p>
          <div class="actions">
            <NuxtLink
              v-if="activeLens === 'builders'"
              class="button"
              :to="lp('/developers/')"
            >{{ t('home.lenses.builders.primaryCta') }}</NuxtLink>
            <NuxtLink
              v-else-if="activeLens === 'communities'"
              class="button"
              :to="lp('/community/flyers/')"
            >{{ t('home.lenses.communities.primaryCta') }}</NuxtLink>
            <NuxtLink
              v-else-if="activeLens === 'global'"
              class="button"
              :to="lp('/wallets/#vase')"
            >{{ t('home.lenses.global.primaryCta') }}</NuxtLink>
            <a
              v-else
              class="button"
              :href="vaseMineUrl"
              target="_blank"
              rel="noopener noreferrer"
            >{{ t('home.closing.ctaMine') }}</a>
            <NuxtLink class="text-cta" :to="lp('/tour/')">{{ t('home.hero.ctaTour') }}</NuxtLink>
          </div>
        </div>
        <div class="hero-brand-art" aria-hidden="true">
          <img src="/assets/lotus-hero-editorial.jpg" alt="" width="1024" height="768" fetchpriority="high" />
        </div>
      </div>
      <figure class="historical-quote">
        <blockquote>“{{ t(`home.quotes.${currentLensMeta.topQuote.key}.text`) }}”</blockquote>
        <figcaption><a :href="currentLensMeta.topQuote.wiki" target="_blank" rel="noopener noreferrer"><strong>{{ t(`home.quotes.${currentLensMeta.topQuote.key}.author`) }}</strong></a> · {{ t(`home.quotes.${currentLensMeta.topQuote.key}.source`) }}</figcaption>
      </figure>
    </section>

    <NetworkPulse />

    <section class="next protocol-stack" aria-labelledby="protocol-stack-heading">
      <p class="eyebrow stack-eyebrow">{{ t('home.stack.eyebrow') }}</p>
      <div class="section-head">
        <h2 id="protocol-stack-heading">{{ t('home.stack.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/research/')">{{ t('home.stack.more') }}</NuxtLink>
      </div>
      <p class="why-intro">{{ t('home.stack.intro') }}</p>
      <div class="why-grid stack-grid">
        <article class="why-card stack-card">
          <div class="stack-chips">
            <span class="stack-chip">{{ t('home.stack.execution.badge1') }}</span>
            <span class="stack-chip">{{ t('home.stack.execution.badge2') }}</span>
            <span class="stack-chip">{{ t('home.stack.execution.badge3') }}</span>
          </div>
          <h3>{{ t('home.stack.execution.title') }}</h3>
          <i18n-t keypath="home.stack.execution.body" tag="p" class="stack-body">
            <template #utxo>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Unspent_transaction_output" target="_blank" rel="noopener noreferrer">{{ t('home.stack.execution.terms.utxo') }}</a>
            </template>
          </i18n-t>
          <div class="stack-links">
            <a href="/research/papers/snowstorm-0.3.1.pdf" target="_blank" rel="noopener noreferrer">{{ t('home.stack.execution.linkSnowstormPaper') }}</a>
            <NuxtLink :to="lp('/research/#snowstorm')">{{ t('home.stack.execution.linkBenchmarks') }}</NuxtLink>
            <a href="https://github.com/givelotus/lotus" target="_blank" rel="noopener noreferrer">{{ t('home.stack.execution.linkSource') }}</a>
          </div>
        </article>

        <article class="why-card stack-card">
          <div class="stack-chips">
            <span class="stack-chip">{{ t('home.stack.consensus.badge1') }}</span>
            <span class="stack-chip">{{ t('home.stack.consensus.badge2') }}</span>
            <span class="stack-chip">{{ t('home.stack.consensus.badge3') }}</span>
          </div>
          <h3>{{ t('home.stack.consensus.title') }}</h3>
          <i18n-t keypath="home.stack.consensus.body" tag="p" class="stack-body">
            <template #pos>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Proof_of_stake" target="_blank" rel="noopener noreferrer">{{ t('home.stack.consensus.terms.pos') }}</a>
            </template>
            <template #pow>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Proof_of_work" target="_blank" rel="noopener noreferrer">{{ t('home.stack.consensus.terms.pow') }}</a>
            </template>
            <template #exothermic>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Exothermic_process" target="_blank" rel="noopener noreferrer">{{ t('home.stack.consensus.terms.exothermic') }}</a>
            </template>
            <template #extrinsic>
              <a class="jargon-link" href="https://vitalik.eth.limo/general/2020/11/06/pos2020.html" target="_blank" rel="noopener noreferrer">{{ t('home.stack.consensus.terms.extrinsic') }}</a>
            </template>
            <template #lyapunov>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Lyapunov_stability" target="_blank" rel="noopener noreferrer">{{ t('home.stack.consensus.terms.lyapunov') }}</a>
            </template>
          </i18n-t>
          <div class="stack-links">
            <a href="/research/papers/adaptive-pow-en.pdf" target="_blank" rel="noopener noreferrer">{{ t('home.stack.consensus.linkAdaptivePaper') }}</a>
            <a href="/research/papers/consensus-energy-en.pdf" target="_blank" rel="noopener noreferrer">{{ t('home.stack.consensus.linkEnergyPaper') }}</a>
            <NuxtLink :to="lp('/currency-competition/')">{{ t('home.stack.consensus.linkLabs') }}</NuxtLink>
          </div>
        </article>

        <article class="why-card stack-card">
          <div class="stack-chips">
            <span class="stack-chip">{{ t('home.stack.contracts.badge1') }}</span>
            <span class="stack-chip">{{ t('home.stack.contracts.badge2') }}</span>
            <span class="stack-chip">{{ t('home.stack.contracts.badge3') }}</span>
          </div>
          <h3>{{ t('home.stack.contracts.title') }}</h3>
          <i18n-t keypath="home.stack.contracts.body" tag="p" class="stack-body">
            <template #mast>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Merkle_tree" target="_blank" rel="noopener noreferrer">{{ t('home.stack.contracts.terms.mast') }}</a>
            </template>
            <template #zk>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Zero-knowledge_proof" target="_blank" rel="noopener noreferrer">{{ t('home.stack.contracts.terms.zk') }}</a>
            </template>
            <template #pq>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Post-quantum_cryptography" target="_blank" rel="noopener noreferrer">{{ t('home.stack.contracts.terms.pq') }}</a>
            </template>
            <template #stealth>
              <a class="jargon-link" href="https://vitalik.eth.limo/general/2023/01/20/stealth.html" target="_blank" rel="noopener noreferrer">{{ t('home.stack.contracts.terms.stealth') }}</a>
            </template>
            <template #entropy>
              <a class="jargon-link" href="https://en.wikipedia.org/wiki/Entropy_(information_theory)" target="_blank" rel="noopener noreferrer">{{ t('home.stack.contracts.terms.entropy') }}</a>
            </template>
          </i18n-t>
          <div class="stack-links">
            <a href="/developers/specs/scripts/">{{ t('home.stack.contracts.linkVmSpec') }}</a>
            <a href="/developers/specs/lotus-language/">{{ t('home.stack.contracts.linkLangSpec') }}</a>
            <a href="https://github.com/givelotus/lotus/blob/main/docs/lotus/research/pq-hash-signatures-design.md" target="_blank" rel="noopener noreferrer">{{ t('home.stack.contracts.linkPqDesign') }}</a>
          </div>
        </article>

        <article class="why-card stack-card">
          <div class="stack-chips">
            <span class="stack-chip">{{ t('home.stack.products.badge1') }}</span>
            <span class="stack-chip">{{ t('home.stack.products.badge2') }}</span>
            <span class="stack-chip">{{ t('home.stack.products.badge3') }}</span>
          </div>
          <h3>{{ t('home.stack.products.title') }}</h3>
          <p class="stack-body">{{ t('home.stack.products.body') }}</p>
          <div class="stack-links">
            <a :href="vaseUrl" target="_blank" rel="noopener noreferrer">{{ t('home.stack.products.linkVase') }}</a>
            <a href="https://samples.lotus.net/" target="_blank" rel="noopener noreferrer">{{ t('home.stack.products.linkDemos') }}</a>
            <NuxtLink :to="lp('/ecosystem/')">{{ t('home.stack.products.linkEcosystem') }}</NuxtLink>
          </div>
        </article>
      </div>
    </section>

    <section class="next why-strip" aria-labelledby="why-lotus-heading">
      <div class="section-head">
        <h2 id="why-lotus-heading">{{ t('home.why.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/why-lotus/')">{{ t('home.why.more') }}</NuxtLink>
      </div>
      <p class="why-intro">{{ t('home.why.intro') }}</p>
      <div class="why-grid">
        <article class="why-card">
          <h3>{{ t('home.why.card1.title') }}</h3>
          <p>{{ t('home.why.card1.body') }}</p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.why.card2.title') }}</h3>
          <p>{{ t('home.why.card2.body') }}</p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.why.card3.title') }}</h3>
          <p>{{ t('home.why.card3.body') }}</p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.why.card4.title') }}</h3>
          <p>{{ t('home.why.card4.body') }}</p>
        </article>
      </div>
    </section>

    <section class="next labs-strip" aria-labelledby="labs-strip-heading">
      <div class="section-head">
        <h2 id="labs-strip-heading">{{ t('home.labs.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/currency-competition/')">{{ t('home.labs.more') }}</NuxtLink>
      </div>
      <p class="labs-intro">{{ t('home.labs.intro') }}</p>
      <div class="labs-grid">
        <article class="lab-card">
          <p class="lab-eyebrow">{{ t('home.labs.credit.eyebrow') }}</p>
          <h3><NuxtLink class="card-title-link" :to="lp('/credit-money/')">{{ t('home.labs.credit.title') }}</NuxtLink></h3>
          <p class="lab-body">{{ t('home.labs.credit.body') }}</p>
        </article>
        <article class="lab-card">
          <p class="lab-eyebrow">{{ t('home.labs.bitcoin.eyebrow') }}</p>
          <h3><NuxtLink class="card-title-link" :to="lp('/bitcoin-economics/')">{{ t('home.labs.bitcoin.title') }}</NuxtLink></h3>
          <p class="lab-body">{{ t('home.labs.bitcoin.body') }}</p>
        </article>
        <article class="lab-card lab-card--featured">
          <p class="lab-eyebrow">{{ t('home.labs.competition.eyebrow') }}</p>
          <h3><NuxtLink class="card-title-link" :to="lp('/currency-competition/')">{{ t('home.labs.competition.title') }}</NuxtLink></h3>
          <p class="lab-body">{{ t('home.labs.competition.body') }}</p>
        </article>
      </div>
    </section>

    <section class="next product-paths" aria-labelledby="wallet-paths">
      <h2 id="wallet-paths">{{ t('home.products.heading') }}</h2>
      <div class="product-links">
        <article>
          <div class="card-head">
            <h3><a :href="vaseUrl" target="_blank" rel="noopener noreferrer">Vase ↗</a></h3>
            <p class="card-subtitle">{{ t('home.products.vase.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.products.vase.body') }}</p>
        </article>
        <article>
          <div class="card-head">
            <h3><a href="https://rapture.im/" target="_blank" rel="noopener noreferrer">Rapture ↗</a></h3>
            <p class="card-subtitle">{{ t('home.products.rapture.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.products.rapture.body') }}</p>
        </article>
      </div>
    </section>

    <section class="next ecosystem-section" aria-labelledby="ecosystem-heading">
      <div class="section-head">
        <h2 id="ecosystem-heading">{{ t('home.ecosystem.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/ecosystem/')">{{ t('home.ecosystem.more') }}</NuxtLink>
      </div>
      <p class="ecosystem-intro">{{ t('home.ecosystem.intro') }}</p>
      <div class="ecosystem-grid">
        <article class="ecosystem-card">
          <div class="card-head">
            <h3><a class="card-title-link" href="https://learngains.com" target="_blank" rel="noopener noreferrer">LearnGains ↗</a></h3>
            <p class="card-subtitle">{{ t('home.ecosystem.learngains.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.ecosystem.learngains.body') }}</p>
        </article>
        <article class="ecosystem-card">
          <div class="card-head">
            <h3>Lotus Top Up</h3>
            <p class="card-subtitle">{{ t('home.ecosystem.topup.subtitle') }}</p>
          </div>
          <p class="card-body">{{ t('home.ecosystem.topup.body') }}</p>
          <span class="card-status">{{ t('home.ecosystem.topup.cta') }}</span>
        </article>
      </div>
    </section>

    <section class="next mission-statement" aria-labelledby="mission-heading">
      <h2 id="mission-heading">{{ t(`home.lenses.${activeLens}.missionHeading`) }}</h2>
      <p class="mission-p">{{ t(`home.lenses.${activeLens}.promise`) }}</p>
      <p class="mission-p">{{ t(`home.lenses.${activeLens}.promise2`) }}</p>
    </section>

    <section class="next what-comes-strip" aria-labelledby="what-comes-heading">
      <div class="section-head">
        <h2 id="what-comes-heading">{{ t('home.whatComes.heading') }}</h2>
        <NuxtLink class="section-more" :to="lp('/vision/')">{{ t('home.whatComes.more') }}</NuxtLink>
      </div>
      <p class="why-intro">{{ t('home.whatComes.intro') }}</p>
      <div class="why-grid">
        <article class="why-card">
          <h3>{{ t('home.whatComes.card1.title') }}</h3>
          <p>{{ t('home.whatComes.card1.body') }}</p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.whatComes.card2.title') }}</h3>
          <p>{{ t('home.whatComes.card2.body') }}</p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.whatComes.card3.title') }}</h3>
          <p>{{ t('home.whatComes.card3.body') }}</p>
        </article>
        <article class="why-card">
          <h3>{{ t('home.whatComes.card4.title') }}</h3>
          <p>{{ t('home.whatComes.card4.body') }}</p>
        </article>
      </div>
      <p class="what-comes-join">
        <strong>{{ t('home.whatComes.joinLine') }}</strong>
      </p>
      <figure class="historical-quote">
        <blockquote>“{{ t(`home.quotes.${currentLensMeta.closingQuote.key}.text`) }}”</blockquote>
        <figcaption><a :href="currentLensMeta.closingQuote.wiki" target="_blank" rel="noopener noreferrer"><strong>{{ t(`home.quotes.${currentLensMeta.closingQuote.key}.author`) }}</strong></a> · {{ t(`home.quotes.${currentLensMeta.closingQuote.key}.source`) }}</figcaption>
      </figure>
    </section>

    <section class="next closing-manifesto" aria-labelledby="closing-manifesto-heading">
      <h2 id="closing-manifesto-heading">{{ t('home.closing.line') }}</h2>
      <p class="closing-sub">{{ t('home.closing.sub') }}</p>
      <div class="actions closing-actions">
        <a class="button" :href="vaseMineUrl" target="_blank" rel="noopener noreferrer">{{ t('home.closing.ctaMine') }}</a>
        <NuxtLink class="text-cta" :to="lp('/tour/')">{{ t('home.hero.ctaTour') }}</NuxtLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
.home {
  container: lotus-home / inline-size;
}

.hero {
  gap: 1.15rem;
  padding-top: 1.15rem;
  padding-bottom: clamp(1.15rem, 3vw, 2.75rem);
}

.lens-bar-wrap {
  display: flex;
  justify-content: center;
  margin-bottom: 0;
}

.lens-bar {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.45rem 0.65rem;
  padding: 0.4rem 0.65rem 0.4rem 1.05rem;
  border-radius: 999px;
  border: 1px solid #e4d7e7;
  background: #ffffff;
  box-shadow: 0 0.45rem 1.2rem -0.7rem #54244e26;
}

.lens-bar-label {
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--muted);
}

.solstice-banner {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
  margin: 0 0 1rem;
  padding: 0.7rem 0.95rem;
  border-radius: 0.85rem;
  border: 1px solid #e2cfe8;
  background: linear-gradient(135deg, #fcf9fe 0%, #f5eaf9 100%);
  box-shadow: 0 2px 10px -4px rgba(107, 0, 128, 0.12);
  max-width: 100%;
}

.solstice-banner__head {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
}

.solstice-banner__lines {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
}

.solstice-banner__primary {
  margin: 0;
  color: #3d184d;
  font-size: 0.85rem;
  font-weight: 700;
  line-height: 1.35;
}

.solstice-banner__secondary {
  margin: 0;
  color: #6b5571;
  font-size: 0.82rem;
  font-weight: 600;
  line-height: 1.35;
}

.solstice-banner__dot {
  flex: none;
  width: 0.5rem;
  height: 0.5rem;
  margin-top: 0.34rem;
  border-radius: 999px;
  background: var(--purple);
  box-shadow: 0 0 0 3px rgba(107, 0, 128, 0.16);
}

.solstice-countdown {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-variant-numeric: tabular-nums;
}

.solstice-unit {
  display: inline-flex;
  align-items: baseline;
  gap: 0.1rem;
  min-width: 2.35rem;
  justify-content: center;
  padding: 0.18rem 0.45rem;
  border-radius: 0.45rem;
  border: 1px solid #dec9e6;
  background: #ffffff;
  color: #6b5571;
  font-size: 0.76rem;
  font-weight: 600;
  line-height: 1.2;
}

.solstice-unit strong {
  color: var(--purple);
  font-size: 0.88rem;
  font-weight: 800;
}

.solstice-sep {
  color: #b79bc2;
  font-weight: 700;
  font-size: 0.8rem;
}

.closing-manifesto {
  margin-top: clamp(2.5rem, 5vw, 3.75rem);
  margin-bottom: clamp(2.5rem, 5vw, 3.75rem);
  padding: clamp(2rem, 4vw, 3rem);
  border-radius: 1.25rem;
  border: 1px solid #d9c0e0;
  background: linear-gradient(155deg, #fbf6fd 0%, #f3e4f8 100%);
  text-align: center;
}

.closing-manifesto h2 {
  margin: 0 auto 0.75rem;
  max-width: 30ch;
  font-size: clamp(1.45rem, 2.8vw, 2.15rem);
  line-height: 1.22;
  text-wrap: balance;
  color: #2f1137;
}

.closing-sub {
  margin: 0 auto 1.5rem;
  max-width: 54ch;
  font-size: 1rem;
  line-height: 1.58;
  text-wrap: balance;
  color: #4b3a52;
}

.closing-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 0.75rem 1.25rem;
}

.closing-actions a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
}

.closing-actions .button {
  padding: 0.65em 1.35em;
  border-radius: 999px;
}

.closing-actions .text-cta {
  padding-inline: 0.35em;
  font-weight: 650;
}

.lens-bar-list {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.lens-pill {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 2.75rem;
  min-inline-size: 2.75rem;
  border: 0;
  border-radius: 999px;
  padding: 0.48rem 1rem;
  font: inherit;
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--ink);
  background: #f5eef7;
  cursor: pointer;
  transition: background-color 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}

.lens-pill:hover {
  background: #ebdced;
}

.lens-pill[data-state="active"] {
  background: var(--purple, #6b1d7e);
  color: #ffffff;
  box-shadow: 0 0.25rem 0.7rem -0.25rem #6b1d7e80;
}

.lens-pill:focus-visible {
  outline: 2px solid var(--purple, #6b1d7e);
  outline-offset: 2px;
}

.hero-stage {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, .85fr);
  overflow: hidden;
  border: 1px solid #e4d7e7;
  border-radius: clamp(1rem, 2vw, 2rem);
  background: linear-gradient(150deg, #fff 22%, #faf2fc);
  box-shadow: 0 1rem 2.5rem -.9rem #54244e35;
}

.hero-text {
  align-self: center;
  min-inline-size: 0;
  padding: clamp(1.25rem, 4.7vw, 4.5rem);
  overflow-wrap: anywhere;
}

.hero-eyebrow {
  margin: 0 0 0.6rem;
}

.hero-tagline {
  font-size: clamp(1.06rem, 1.45vw, 1.2rem);
  line-height: 1.5;
  min-height: 3em;
  max-width: 32rem;
  color: var(--muted);
  margin: 0.75rem 0 0;
}

.mission-statement h2 {
  font-size: clamp(1.65rem, 2.8vw, 2.25rem);
  line-height: 1.18;
  color: var(--ink);
  margin: 0 0 1.15rem;
}

.mission-p {
  max-width: 52rem;
  font-size: clamp(1.05rem, 1.3vw, 1.15rem);
  line-height: 1.72;
  color: var(--ink);
  margin: 0 0 1.1rem;
}

.mission-p:last-child {
  margin-bottom: 0;
}

.hero .actions {
  gap: 0.75rem 1.15rem;
}

.hero .actions a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: .65em 1.25em;
  border-radius: 2em;
  text-align: center;
}

@media (max-width: 640px) {
  .lens-bar {
    display: flex;
    flex-direction: column;
    width: 100%;
    padding: 0.65rem 0.85rem;
    border-radius: 1.15rem;
    gap: 0.45rem;
  }

  .lens-bar-list {
    justify-content: center;
  }

  .lens-pill {
    min-block-size: 2.75rem;
    min-inline-size: 2.75rem;
    padding: 0.5rem 0.85rem;
    font-size: 0.86rem;
  }

  .hero .actions .button {
    font-size: 0.93rem;
    padding: 0.65em 1.05em;
  }
}

.secondary-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  padding: .65em 1.25em;
  border-radius: 2em;
  border: 1px solid var(--purple);
  background: #fff;
  color: var(--purple);
  font-weight: 650;
  text-decoration: none;
}

.secondary-cta:hover {
  background: #f6edf8;
  text-decoration: underline;
}

.hero .text-cta {
  padding-inline: 0.35em;
  font-weight: 650;
}

.hero-brand-art {
  isolation: isolate;
  position: relative;
  min-block-size: clamp(16rem, 30vw, 24rem);
  overflow: hidden;
  background: #230d2e;
}

.hero-brand-art img {
  display: block;
  inline-size: 100%;
  block-size: 100%;
  object-fit: cover;
  object-position: center;
}

.hero .founder {
  min-inline-size: 0;
  max-width: none;
  align-items: center;
  padding: .9rem clamp(.9rem, 2vw, 1.5rem);
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: #faf6fb;
  overflow-wrap: anywhere;
}

.hero .founder-photo {
  flex-basis: clamp(2.6rem, 5vw, 3.75rem);
}

.founder-copy {
  min-inline-size: 0;
  display: grid;
  justify-items: start;
  gap: 0.5rem;
}

.founder-source {
  display: inline-block;
  margin-top: 0.4rem;
}

.next-quote {
  min-block-size: 2.75rem;
  margin-top: 0.15rem;
  padding: .45rem 0;
  border: 0;
  background: transparent;
  color: var(--purple);
  font: inherit;
  font-weight: 650;
  text-decoration: underline;
  cursor: pointer;
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem 1.5rem;
}

.section-more {
  font-weight: 700;
  font-size: 1.02rem;
}

.why-intro {
  margin: 0.7rem 0 0;
  max-inline-size: 62ch;
  color: var(--muted);
  font-size: 1.05rem;
  line-height: 1.55;
}

.why-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.15rem;
  margin-block-start: 1.5rem;
}

.why-card {
  display: flex;
  flex-direction: column;
  padding: clamp(1.1rem, 2.2vw, 1.6rem);
  border: 1px solid var(--line);
  border-radius: 1rem;
  background: #fcf9fd;
}

.why-card h3 {
  font-size: 1.22rem;
  color: var(--purple);
  margin-bottom: 0.6rem;
}

.why-card p {
  margin: 0;
  font-size: 0.97rem;
  line-height: 1.56;
}

.stack-eyebrow {
  margin: 0 0 0.35rem;
  font-size: 0.82rem;
  font-weight: 800;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--purple);
}

.stack-card {
  gap: 0.55rem;
}

.stack-card h3 {
  margin-bottom: 0.15rem;
}

.stack-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  margin: 0 0 0.1rem;
}

.stack-chip {
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
  padding: 0.18rem 0.52rem;
  border-radius: 0.45rem;
  border: 1px solid #e2cfe8;
  background: #f6edf8;
  color: #4f1c63;
  font-size: 0.76rem;
  font-weight: 700;
  line-height: 1.3;
}

.stack-body {
  flex: 1;
}

.jargon-link {
  color: inherit;
  text-decoration: underline;
  text-decoration-style: dotted;
  text-decoration-color: #9e6eb0;
  text-underline-offset: 0.18em;
  text-decoration-thickness: 1.5px;
}

.jargon-link:hover,
.jargon-link:focus-visible {
  color: var(--purple);
  text-decoration-style: solid;
  text-decoration-color: currentColor;
}

.stack-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.85rem;
  margin-top: auto;
  padding-top: 0.75rem;
  border-top: 1px solid #ece3ee;
  font-size: 0.84rem;
  font-weight: 700;
}

.stack-links a {
  color: var(--purple);
  text-decoration: none;
  white-space: nowrap;
}

.stack-links a:hover,
.stack-links a:focus-visible {
  text-decoration: underline;
}

.what-comes-join {
  margin: 1.5rem 0 0;
  font-size: clamp(1.05rem, 1.4vw, 1.18rem);
  color: var(--ink);
  line-height: 1.5;
}

.what-comes-actions {
  margin-block-start: 1rem;
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1.15rem;
  align-items: center;
}

.quote-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.15rem;
  margin-block-start: 1.5rem;
}

.quote-pair .historical-quote {
  margin: 0;
}

.historical-quote {
  display: flex;
  flex-direction: column;
  margin: 1.75rem 0 0;
  padding: 0.35rem 0 0.35rem 1.25rem;
  border: 0;
  border-inline-start: 3px solid var(--purple);
  border-radius: 0;
  background: transparent;
}

.historical-quote blockquote {
  margin: 0;
  font-family: Georgia, 'Times New Roman', serif;
  font-size: clamp(1rem, 1.25vw, 1.08rem);
  line-height: 1.62;
  color: var(--ink);
  font-style: italic;
}

.historical-quote figcaption {
  margin-block-start: auto;
  padding-top: 0.7rem;
  font-size: 0.88rem;
  color: var(--muted);
}

.historical-quote figcaption strong {
  color: var(--purple);
}

.product-links {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
  margin-block-start: 1.5rem;
}

.product-links article {
  display: grid;
  grid-template-rows: auto 1fr auto;
  padding: clamp(1rem, 2vw, 1.5rem);
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: linear-gradient(160deg, #fff 32%, #faf6fb);
  box-shadow: 0 .55rem 1rem -.7rem #54244e45;
}

.card-head {
  margin-bottom: 0.7rem;
}

.product-links h3 {
  font-size: 1.28rem;
  line-height: 1.15;
  color: #3b1644;
  margin: 0;
  white-space: nowrap;
}

.product-links h3 a {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: #c5aac9;
  text-underline-offset: 0.16em;
  text-decoration-thickness: 1.5px;
}

.product-links h3 a:hover,
.product-links h3 a:focus-visible {
  color: var(--purple);
  text-decoration-color: currentColor;
}

.card-subtitle {
  margin: 0.2rem 0 0;
  font-size: 0.88rem;
  font-weight: 700;
  color: var(--purple);
  line-height: 1.25;
  white-space: nowrap;
}

.card-body {
  margin: 0 0 1rem;
  font-size: 0.96rem;
  line-height: 1.52;
}

.card-status {
  font-size: 0.94rem;
  font-weight: 700;
  color: #6b5571;
}

.bridge-grid {
  gap: 1.25rem;
  padding: 1.75rem 0 2.25rem;
}

.bridge-card {
  display: grid;
  align-content: start;
  padding: clamp(1.2rem, 2.6vw, 1.9rem);
  border: 1px solid #d9c0e0;
  border-radius: 1rem;
  background: #f6edf8;
}

.bridge-card:last-child {
  border-color: var(--line);
  background: #fcf9fd;
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.8rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.4rem;
}

.bridge-card h3 {
  margin: 0 0 0.6rem;
}

.bridge-card p {
  margin: 0 0 1.2rem;
}

.bridge-links {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1.2rem;
  margin-top: auto;
  padding-top: 1.15rem;
}

.ecosystem-intro {
  max-width: 62ch;
  margin: 0.5rem 0 1.4rem;
}

.ecosystem-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1.1rem;
}

.ecosystem-card {
  display: flex;
  flex-direction: column;
  padding: 1.3rem 1.4rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}

.ecosystem-card .eyebrow {
  margin: 0 0 0.35rem;
}

.ecosystem-card h3 {
  margin: 0;
  font-size: 1.24rem;
  line-height: 1.15;
  color: #3b1644;
  white-space: nowrap;
}

.ecosystem-card .card-body {
  margin: 0 0 1rem;
  font-size: 0.95rem;
  line-height: 1.5;
  flex: 1;
}

.ecosystem-card a {
  font-weight: 700;
  align-self: flex-start;
}

.labs-intro {
  margin: 0 0 1.25rem;
  max-width: 68ch;
  color: #4b4252;
  line-height: 1.55;
}

.labs-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1.1rem;
}

.lab-card {
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
  padding: 1.3rem 1.35rem;
  border-radius: 1rem;
  border: 1px solid #e4d7e7;
  background: #ffffff;
}

.lab-card--featured {
  border-color: #c59cd1;
  background: linear-gradient(160deg, #ffffff 30%, #faf2fc);
}

.lab-eyebrow {
  margin: 0;
  font-size: 0.78rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #6b0080;
}

.lab-card h3 {
  margin: 0;
  font-size: 1.12rem;
  line-height: 1.3;
  color: #221c25;
}

.card-title-link {
  color: inherit;
  text-decoration: underline;
  text-decoration-color: #c5aac9;
  text-underline-offset: 0.16em;
  text-decoration-thickness: 1.5px;
}

.card-title-link:hover,
.card-title-link:focus-visible {
  color: var(--purple);
  text-decoration-color: currentColor;
}

.lab-body {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.52;
  color: #4b4252;
  flex: 1;
}

.lab-cta {
  display: inline-flex;
  align-items: center;
  font-weight: 700;
  font-size: 0.92rem;
  color: #6b0080;
  text-decoration: none;
  margin-top: 0.35rem;
}

.lab-cta:hover {
  text-decoration: underline;
}

@container lotus-home (max-width: 46rem) {
  .hero-stage,
  .quote-pair,
  .why-grid,
  .product-links,
  .ecosystem-grid,
  .labs-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .hero-brand-art {
    min-block-size: clamp(11rem, 48vw, 16rem);
  }

  .hero-brand-art img {
    inline-size: 100%;
    block-size: 100%;
  }

  .hero .actions {
    gap: .55rem;
  }
}
</style>
