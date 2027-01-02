<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import gifting from '../data/gifting-rule.json'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'

const { t, locale } = useI18n({ useScope: 'global' })
const config = useRuntimeConfig().public
const localReview = useLocalReview()
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))

const giftingScenario = ref('monthly')
const giftingTabItems = computed(() => [
  { value: 'hoard', label: t('gameplanPage.giftingRule.tabs.hoard') },
  { value: 'quarterly', label: t('gameplanPage.giftingRule.tabs.quarterly') },
  {
    value: 'monthly',
    label: t('gameplanPage.giftingRule.tabs.monthly'),
    badge: t('gameplanPage.giftingRule.recommendedBadge'),
  },
  { value: 'heavy', label: t('gameplanPage.giftingRule.tabs.heavy') },
])
const giftingScenarios = ['hoard', 'quarterly', 'monthly', 'heavy']
// Written by scripts/economic-rapture-data.mjs. Two entries: the two ends of "1 to 2 a month".
const giftingNumbers = computed(() => Object.fromEntries(giftingScenarios.map((name) => {
  const ends = gifting[name]
  const number = n => n.toLocaleString(locale.value, { maximumFractionDigits: 4 })
  const range = values => [...new Set(values)].join('–')
  const small = ends.every(end => end.year10Avu < 1e-4)
  return [name, {
    tipping: ends.every(end => end.year) ? `~${range(ends.map(end => end.year))}` : t('raptureInfographic.adoption.never', { year: 2087 }),
    runs: range(ends.map(end => end.takeoffPct).sort((a, b) => a - b)),
    yr10: small ? `< ${number(1e-4)} AVU` : `~${range(ends.map(end => end.year10Avu).sort((a, b) => a - b).map(number))} AVU`,
  }]
})))
const giftingText = computed(() => ({
  from: gifting.monthly[0].year,
  to: gifting.monthly[1].year,
  year: gifting.quarterly[0].year,
  runs: gifting.quarterly[0].takeoffPct,
  value: giftingNumbers.value.hoard.yr10,
  years: (gifting.monthly[0].yearsFromLaunch - gifting.heavy[0].yearsFromLaunch).toLocaleString(locale.value, { maximumFractionDigits: 1 }),
}))

useHead({
  title: () => t('gameplanPage.meta.title'),
  meta: [{
    name: 'description',
    content: () => t('gameplanPage.meta.description'),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article gameplan">
    <p class="eyebrow">{{ t('gameplanPage.hero.eyebrow') }}</p>
    <h1>{{ t('gameplanPage.hero.title') }}</h1>
    <p class="opening">{{ t('gameplanPage.hero.opening') }}</p>
    <p class="lead">
      {{ t('gameplanPage.hero.lead') }}
    </p>
    <div class="hero-actions">
      <NuxtLink class="btn-primary" :to="canJoin ? '/citizens/' : '/community/'">
        {{ canJoin ? t('gameplanPage.hero.joinLotusia') : t('gameplanPage.hero.meetCommunity') }}
      </NuxtLink>
      <NuxtLink class="btn-secondary" :to="lp('/why-lotus/')">{{ t('gameplanPage.hero.whyLotus') }}</NuxtLink>
      <NuxtLink class="btn-secondary" :to="lp('/vision/')">{{ t('gameplanPage.hero.readVision') }}</NuxtLink>
    </div>

    <section aria-labelledby="try-today">
      <h2 id="try-today">{{ t('gameplanPage.tryToday.heading') }}</h2>
      <ul class="join-paths">
        <li>
          <h3>{{ t('gameplanPage.tryToday.testXpi.title') }}</h3>
          <p>
            {{ t('gameplanPage.tryToday.testXpi.body') }}
          </p>
          <NuxtLink :to="lp('/get-started/')">{{ t('gameplanPage.tryToday.testXpi.link') }}</NuxtLink>
        </li>
        <li>
          <h3>{{ t('gameplanPage.tryToday.neighborhood.title') }}</h3>
          <p>{{ t('gameplanPage.tryToday.neighborhood.body') }}</p>
          <NuxtLink :to="lp('/community/')">{{ t('gameplanPage.tryToday.neighborhood.link') }}</NuxtLink>
        </li>
        <li>
          <h3>{{ t('gameplanPage.tryToday.follow.title') }}</h3>
          <p>{{ t('gameplanPage.tryToday.follow.body') }}</p>
          <NuxtLink :to="lp('/updates/')">{{ t('gameplanPage.tryToday.follow.updatesLink') }}</NuxtLink> · <NuxtLink :to="lp('/rapture/')">{{ t('gameplanPage.tryToday.follow.raptureLink') }}</NuxtLink>
        </li>
      </ul>
    </section>

    <section aria-labelledby="gifting-rule-heading" id="gifting-rule" class="gifting-rule-section">
      <p class="eyebrow">{{ t('gameplanPage.giftingRule.eyebrow') }}</p>
      <h2 id="gifting-rule-heading">{{ t('gameplanPage.giftingRule.heading') }}</h2>
      <p>{{ t('gameplanPage.giftingRule.intro') }}</p>
      <p>{{ t('gameplanPage.giftingRule.whyItWorks', giftingText) }}</p>

      <LotusTabs
        v-model="giftingScenario"
        :items="giftingTabItems"
        :aria-label="t('gameplanPage.giftingRule.tabsAria')"
        class="gifting-tabs"
      >
        <template v-for="sc in giftingScenarios" :key="sc" #[`tab-${sc}`]>
          <LotusCard as="div" padding="compact" class="gifting-panel">
            <div class="gifting-kpis">
              <div class="gifting-kpi">
                <span class="gifting-kpi-label">{{ t('gameplanPage.giftingRule.kpi.tipping') }}</span>
                <strong class="gifting-kpi-val">{{ giftingNumbers[sc].tipping }}</strong>
              </div>
              <div class="gifting-kpi">
                <span class="gifting-kpi-label">{{ t('gameplanPage.giftingRule.kpi.runs') }}</span>
                <strong class="gifting-kpi-val">{{ giftingNumbers[sc].runs }}</strong>
              </div>
              <div class="gifting-kpi">
                <span class="gifting-kpi-label">{{ t('gameplanPage.giftingRule.kpi.yr10') }}</span>
                <strong class="gifting-kpi-val">{{ giftingNumbers[sc].yr10 }}</strong>
              </div>
            </div>
            <p class="gifting-panel-title">{{ t(`gameplanPage.giftingRule.scenarios.${sc}.title`) }}</p>
            <p class="gifting-panel-body">{{ t(`gameplanPage.giftingRule.scenarios.${sc}.body`, giftingText) }}</p>
          </LotusCard>
        </template>
      </LotusTabs>

      <p class="gifting-footnote">
        {{ t('gameplanPage.giftingRule.footnote') }}
        <NuxtLink :to="lp('/economic-rapture/')">{{ t('gameplanPage.giftingRule.simLink') }} →</NuxtLink>
      </p>
    </section>

    <section aria-labelledby="lotusia" class="lotusia-card">
      <p class="eyebrow">{{ t('gameplanPage.lotusia.eyebrow') }}</p>
      <h2 id="lotusia">{{ t('gameplanPage.lotusia.heading') }}</h2>
      <p>
        {{ t('gameplanPage.lotusia.p1') }}
      </p>
      <p>
        {{ t('gameplanPage.lotusia.p2') }}
      </p>
      <figure class="spotlight-quote">
        <blockquote>{{ t('gameplanPage.lotusia.quote') }}</blockquote>
        <figcaption>
          {{ t('gameplanPage.lotusia.quoteAuthor') }} ·
          <NuxtLink :to="lp('/writing/money-allegiance-and-the-kingdom/')">{{ t('gameplanPage.lotusia.quoteLink') }}</NuxtLink>
        </figcaption>
      </figure>
    </section>

    <section aria-labelledby="real-world-flywheel" class="flywheel-section">
      <p class="eyebrow">{{ t('gameplanPage.flywheel.eyebrow') }}</p>
      <h2 id="real-world-flywheel">{{ t('gameplanPage.flywheel.heading') }}</h2>
      <p>
        {{ t('gameplanPage.flywheel.intro') }}
      </p>

      <figure class="flywheel-figure">
        <picture>
          <source srcset="/assets/gameplan/lotus-real-world-flywheel.avif" type="image/avif" />
          <source srcset="/assets/gameplan/lotus-real-world-flywheel.webp" type="image/webp" />
          <img
            src="/assets/gameplan/lotus-real-world-flywheel.jpg"
            :alt="t('gameplanPage.flywheel.diagramAlt')"
            width="1376"
            height="768"
            loading="lazy"
            decoding="async"
          />
        </picture>
        <figcaption>
          {{ t('gameplanPage.flywheel.diagramCaption') }}
        </figcaption>
      </figure>

      <details class="flywheel-transcript">
        <summary>{{ t('gameplanPage.flywheel.transcriptSummary') }}</summary>
        <ol>
          <li>
            <strong>{{ t('gameplanPage.flywheel.transcript.step1Label') }}</strong> {{ t('gameplanPage.flywheel.transcript.step1Body') }}
          </li>
          <li>
            <strong>{{ t('gameplanPage.flywheel.transcript.step2Label') }}</strong> {{ t('gameplanPage.flywheel.transcript.step2Body') }}
          </li>
          <li>
            <strong>{{ t('gameplanPage.flywheel.transcript.step3Label') }}</strong> {{ t('gameplanPage.flywheel.transcript.step3Body') }}
          </li>
          <li>
            <strong>{{ t('gameplanPage.flywheel.transcript.step4Label') }}</strong> {{ t('gameplanPage.flywheel.transcript.step4BeforeCode') }}<code>x402</code>{{ t('gameplanPage.flywheel.transcript.step4AfterCode') }}
          </li>
        </ol>
      </details>

      <ol class="flywheel-cards">
        <li>
          <div class="flywheel-card-head">
            <h3>{{ t('gameplanPage.flywheel.cards.earn.title') }}</h3>
            <span class="status-pill status-live">{{ t('gameplanPage.flywheel.status.live') }}</span>
          </div>
          <p>
            <a href="https://learngains.com" rel="noopener noreferrer">LearnGains</a> {{ t('gameplanPage.flywheel.cards.earn.afterLink') }}
          </p>
        </li>
        <li>
          <div class="flywheel-card-head">
            <h3>{{ t('gameplanPage.flywheel.cards.hold.title') }}</h3>
            <span class="status-pill status-live">{{ t('gameplanPage.flywheel.status.live') }}</span>
          </div>
          <p>
            <strong>Lotus Vase</strong> {{ t('gameplanPage.flywheel.cards.hold.betweenVaseAndRapture') }} <NuxtLink :to="lp('/rapture/')">Rapture</NuxtLink> {{ t('gameplanPage.flywheel.cards.hold.betweenRaptureAndExplorer') }} <a href="https://explorer.lotus.net/" target="_blank" rel="noopener noreferrer">Explorer</a> {{ t('gameplanPage.flywheel.cards.hold.afterExplorer') }}
          </p>
        </li>
        <li>
          <div class="flywheel-card-head">
            <h3>{{ t('gameplanPage.flywheel.cards.spend.title') }}</h3>
            <span class="status-pill status-roadmap">{{ t('gameplanPage.flywheel.status.roadmap') }}</span>
          </div>
          <p>
            {{ t('gameplanPage.flywheel.cards.spend.body') }}
          </p>
        </li>
        <li>
          <div class="flywheel-card-head">
            <h3>{{ t('gameplanPage.flywheel.cards.commerce.title') }}</h3>
            <span class="status-pill status-mixed">{{ t('gameplanPage.flywheel.status.mixed') }}</span>
          </div>
          <p>
            {{ t('gameplanPage.flywheel.cards.commerce.beforeBidEnvelope') }}
            <a href="https://bidenvelope.com" rel="noopener noreferrer">BidEnvelope</a>
            {{ t('gameplanPage.flywheel.cards.commerce.betweenBidEnvelopeAndCode') }} <code>browser-connect/1</code>{{ t('gameplanPage.flywheel.cards.commerce.betweenCodeAndFairGazette') }}
            <a href="https://fairgazette.com" rel="noopener noreferrer">FairGazette</a>
            {{ t('gameplanPage.flywheel.cards.commerce.betweenFairGazetteAndClassifieds') }}
            <strong>FairClassifieds</strong>
            {{ t('gameplanPage.flywheel.cards.commerce.betweenClassifiedsAndX402') }}
            <strong><code>x402</code> {{ t('gameplanPage.flywheel.cards.commerce.x402Label') }}</strong>
            {{ t('gameplanPage.flywheel.cards.commerce.afterX402') }}
          </p>
        </li>
      </ol>

      <p class="honest-limit">
        <strong>{{ t('gameplanPage.flywheel.honestLimitsLabel') }}</strong> {{ t('gameplanPage.flywheel.honestLimitsBody') }}
      </p>
    </section>

    <section aria-labelledby="adoption-wedges" class="wedges-section">
      <p class="eyebrow">{{ t('gameplanPage.wedges.eyebrow') }}</p>
      <h2 id="adoption-wedges">{{ t('gameplanPage.wedges.heading') }}</h2>
      <p>{{ t('gameplanPage.wedges.intro') }}</p>
      <div class="wedge-grid">
        <LotusCard as="article" padding="compact" class="wedge-card">
          <h3>{{ t('gameplanPage.wedges.cards.corridors.title') }}</h3>
          <p>{{ t('gameplanPage.wedges.cards.corridors.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="compact" class="wedge-card">
          <h3>{{ t('gameplanPage.wedges.cards.mutualAid.title') }}</h3>
          <p>{{ t('gameplanPage.wedges.cards.mutualAid.body') }}</p>
        </LotusCard>
        <LotusCard as="article" padding="compact" class="wedge-card">
          <h3>{{ t('gameplanPage.wedges.cards.merchants.title') }}</h3>
          <p>{{ t('gameplanPage.wedges.cards.merchants.body') }}</p>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="help-more-people-join">
      <h2 id="help-more-people-join">{{ t('gameplanPage.stages.heading') }}</h2>
      <ol class="stages">
        <li>
          <h3 id="email-and-messaging">{{ t('gameplanPage.stages.stage1.title') }}</h3>
          <p>
            {{ t('gameplanPage.stages.stage1.body') }}
          </p>
        </li>
        <li>
          <h3 id="ads">{{ t('gameplanPage.stages.stage2.title') }}</h3>
          <p>
            {{ t('gameplanPage.stages.stage2.body') }}
          </p>
        </li>
        <li>
          <h3 id="sheaslist">{{ t('gameplanPage.stages.stage3.title') }}</h3>
          <p>
            {{ t('gameplanPage.stages.stage3.body') }}
          </p>
        </li>
        <li>
          <h3 id="xpi-auctions">{{ t('gameplanPage.stages.stage4.title') }}</h3>
          <p>
            {{ t('gameplanPage.stages.stage4.body') }}
          </p>
        </li>
        <li>
          <h3>{{ t('gameplanPage.stages.stage5.title') }}</h3>
          <p>
            {{ t('gameplanPage.stages.stage5.body') }}
          </p>
          <p class="stage-lab-note">
            {{ t('gameplanPage.stages.stage5.labBefore') }}
            <NuxtLink :to="lp('/currency-competition/')">{{ t('gameplanPage.stages.stage5.currencyCompLink') }}</NuxtLink>{{ t('gameplanPage.stages.stage5.labBetween') }}
            <NuxtLink :to="lp('/bitcoin-economics/')">{{ t('gameplanPage.stages.stage5.bitcoinEconLink') }}</NuxtLink>{{ t('gameplanPage.stages.stage5.labAfter') }}
          </p>
        </li>
        <li>
          <h3>{{ t('gameplanPage.stages.stage6.title') }}</h3>
          <p>
            {{ t('gameplanPage.stages.stage6.body') }}
          </p>
        </li>
      </ol>
    </section>

    <section aria-labelledby="other-uses">
      <h2 id="other-uses">{{ t('gameplanPage.otherUses.heading') }}</h2>
      <p>
        {{ t('gameplanPage.otherUses.body') }}
      </p>
    </section>

    <section aria-labelledby="browser-connect-checkout">
      <h2 id="browser-connect-checkout">{{ t('gameplanPage.browserConnect.heading') }}</h2>
      <p>
        {{ t('gameplanPage.browserConnect.body') }}
      </p>
      <p><NuxtLink :to="lp('/developers/#wallet-connection')">{{ t('gameplanPage.browserConnect.link') }}</NuxtLink></p>
    </section>

    <hr class="section-divider" />

    <section aria-labelledby="membership" class="sustainability">
      <p class="eyebrow">{{ t('gameplanPage.sustainability.eyebrow') }}</p>
      <h2 id="membership">{{ t('gameplanPage.sustainability.heading') }}</h2>
      <p>
        {{ t('gameplanPage.sustainability.intro') }}
      </p>
      <ul class="supporter-options">
        <li><strong>{{ t('gameplanPage.sustainability.tiers.individualLabel') }}</strong> {{ t('gameplanPage.sustainability.tiers.individualBody') }}</li>
        <li><strong>{{ t('gameplanPage.sustainability.tiers.powerLabel') }}</strong> {{ t('gameplanPage.sustainability.tiers.powerBody') }}</li>
        <li><strong>{{ t('gameplanPage.sustainability.tiers.businessLabel') }}</strong> {{ t('gameplanPage.sustainability.tiers.businessBody') }}</li>
      </ul>
      <p>
        {{ t('gameplanPage.sustainability.blockReward') }}
      </p>
      <p>
        {{ t('gameplanPage.sustainability.resilience') }}
      </p>
      <p>
        {{ t('gameplanPage.sustainability.governance') }}
      </p>
      <p v-if="localReview && config.memberPilot"><NuxtLink to="/review/account/#support-title" external>{{ t('gameplanPage.sustainability.previewSponsorship') }}</NuxtLink></p>
      <p v-if="localReview && config.integratedReview"><NuxtLink to="/review/membership/" external>{{ t('gameplanPage.sustainability.previewMembership') }}</NuxtLink></p>
    </section>

    <LotusCard as="section" tone="tinted" padding="spacious" class="gameplan-cta" aria-labelledby="gameplan-cta-heading">
      <h2 id="gameplan-cta-heading">{{ t('gameplanPage.cta.heading') }}</h2>
      <p>
        {{ t('gameplanPage.cta.body') }}
      </p>
      <div class="gameplan-cta-actions">
        <LotusButton to="/get-started/" variant="primary">{{ t('gameplanPage.cta.getStarted') }}</LotusButton>
        <LotusButton to="/community/stickers/" variant="secondary">{{ t('gameplanPage.cta.printStickers') }}</LotusButton>
        <LotusButton to="/vision/" variant="secondary">{{ t('gameplanPage.cta.readVision') }}</LotusButton>
      </div>
    </LotusCard>
  </main>
</template>

<style scoped>
.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin-bottom: 0.35rem;
}
.opening {
  font-size: clamp(1.3rem, 3.6vw, 1.85rem);
  font-weight: 750;
  line-height: 1.24;
  color: var(--purple);
  margin: 0.35rem 0 0.9rem;
}
.gameplan .lead {
  font-size: clamp(1.06rem, 1.5vw, 1.2rem);
  line-height: 1.62;
  max-width: 62ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.15rem;
  margin: 1.4rem 0 2.2rem;
}
.btn-primary,
.btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0.7rem 1.35rem;
  border-radius: 2rem;
  font-weight: 700;
  text-decoration: none;
  line-height: 1.2;
}
.btn-primary {
  background: var(--purple);
  color: #fff;
  border: 1px solid var(--purple);
}
.btn-primary:hover {
  filter: brightness(1.12);
}
.btn-secondary {
  background: transparent;
  color: var(--purple);
  border: 1px solid var(--purple);
}
.btn-secondary:hover {
  background: #f6edf8;
}
.lotusia-card {
  margin: 2rem 0 2.5rem;
  padding: clamp(1.25rem, 3.5vw, 2rem);
  border-radius: 1rem;
  border: 1px solid #d9c0e0;
  background: #fcf9fd;
}
.lotusia-card h2 {
  margin-top: 0;
  color: var(--purple);
}
.spotlight-quote {
  margin: 1.4rem 0 0;
  padding: 1.2rem 1.4rem;
  border-inline-start: 4px solid var(--purple);
  background: #f6edf8;
  border-radius: 0 0.85rem 0.85rem 0;
}
.spotlight-quote blockquote {
  margin: 0 0 0.5rem;
  font-size: clamp(1.15rem, 2vw, 1.45rem);
  font-weight: 800;
  line-height: 1.3;
  color: var(--ink);
}
.spotlight-quote figcaption {
  font-size: 0.92rem;
}
.join-paths {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1rem;
  margin-block: 1.2rem 2.2rem;
  padding: 0;
  list-style: none;
}
@media (max-width: 52rem) {
  .join-paths {
    grid-template-columns: 1fr;
  }
}
.join-paths li {
  min-width: 0;
  margin: 0;
  padding: 1.1rem 1.2rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.join-paths h3 {
  margin: 0 0 0.45rem;
  font-size: 1.1rem;
  color: var(--purple);
}
.join-paths p {
  margin: 0 0 0.65rem;
  font-size: 0.95rem;
  line-height: 1.5;
}
.stages,
.supporter-options {
  padding-inline-start: 1.4rem;
}
.stages li {
  padding-inline-start: 0.45rem;
}
.stages li + li {
  margin-block-start: 1.55rem;
}
.stages li::marker {
  color: var(--purple);
  font-weight: 800;
}
.stages h3 {
  margin-bottom: 0.45rem;
}
.section-divider {
  border: 0;
  border-top: 1px solid var(--line);
  margin: 2.8rem 0 2.3rem;
}
.sustainability h2 {
  margin-top: 0;
}
.flywheel-section {
  margin: 2.2rem 0 2.6rem;
}
.flywheel-section h2 {
  margin-top: 0;
}
.flywheel-figure {
  margin: 1.25rem 0 0.85rem;
}
.flywheel-figure picture {
  display: block;
}
.flywheel-figure img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: 0.9rem;
  border: 1px solid var(--line);
  background: #0f172a;
}
.flywheel-figure figcaption {
  margin-top: 0.55rem;
  font-size: 0.9rem;
  line-height: 1.48;
  color: var(--ink);
  opacity: 0.85;
}
.flywheel-transcript {
  margin: 0.65rem 0 1.45rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--line);
  border-radius: 0.75rem;
  background: #fcf9fd;
  font-size: 0.92rem;
}
.flywheel-transcript summary {
  cursor: pointer;
  font-weight: 700;
  color: var(--purple);
}
.flywheel-transcript ol {
  margin: 0.75rem 0 0.15rem;
  padding-inline-start: 1.3rem;
}
.flywheel-transcript li + li {
  margin-top: 0.45rem;
}
.flywheel-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 17.5rem), 1fr));
  gap: 1rem;
  margin: 1.1rem 0 1.35rem;
  padding: 0;
  list-style: none;
}
.flywheel-cards li {
  min-width: 0;
  margin: 0;
  padding: 1.1rem 1.2rem;
  border: 1px solid var(--line);
  border-radius: 0.9rem;
  background: #fcf9fd;
}
.flywheel-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.45rem 0.6rem;
  margin-bottom: 0.5rem;
}
.flywheel-cards h3 {
  margin: 0;
  font-size: 1.05rem;
  line-height: 1.3;
  color: var(--purple);
}
.flywheel-cards p {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.52;
  overflow-wrap: anywhere;
}
.status-pill {
  display: inline-block;
  padding: 0.18rem 0.58rem;
  border-radius: 999px;
  font-size: 0.74rem;
  font-weight: 800;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  white-space: nowrap;
}
.status-live {
  background: #e6f6ec;
  color: #14532d;
  border: 1px solid #a7dfc0;
}
.status-roadmap {
  background: #f3e8ff;
  color: #581c87;
  border: 1px solid #d8b4fe;
}
.status-mixed {
  background: #e0f2fe;
  color: #0c4a6e;
  border: 1px solid #bae6fd;
}
.honest-limit {
  margin: 0;
  padding: 0.9rem 1.1rem;
  border-inline-start: 4px solid var(--purple);
  background: #f6edf8;
  border-radius: 0 0.75rem 0.75rem 0;
  font-size: 0.91rem;
  line-height: 1.5;
}
.gameplan-cta {
  margin-top: 2.5rem;
  gap: 0.75rem;
}
.gameplan-cta h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0;
  font-size: 1.45rem;
  color: var(--purple);
}
.gameplan-cta p {
  margin: 0;
}
.gameplan-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.35rem;
}
.wedges-section {
  margin: 2.2rem 0 2.5rem;
}
.wedges-section h2 {
  margin-top: 0;
}
.wedge-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1rem;
  margin-top: 1.15rem;
}
.wedge-card h3 {
  margin: 0 0 0.45rem;
  font-size: 1.05rem;
  line-height: 1.3;
  color: var(--purple);
}
.wedge-card p {
  margin: 0;
  font-size: 0.94rem;
  line-height: 1.52;
}
.stage-lab-note {
  margin-top: 0.5rem;
  font-size: 0.93rem;
  color: #5b4660;
}
.gifting-rule-section {
  margin: 2.2rem 0 2.5rem;
}
.gifting-rule-section h2 {
  margin-top: 0;
}
.gifting-tabs {
  margin-top: 1.15rem;
}
.gifting-panel {
  display: grid;
  gap: 0.85rem;
}
.gifting-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem;
}
.gifting-kpi {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.75rem 0.85rem;
  border-radius: 0.65rem;
  background: #f8f2fa;
  border: 1px solid #e7d8ec;
}
.gifting-kpi-label {
  font-size: 0.76rem;
  font-weight: 600;
  color: #5b4660;
}
.gifting-kpi-val {
  font-size: 1.15rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--purple);
  white-space: nowrap;
}
.gifting-panel-title {
  margin: 0;
  font-weight: 700;
  font-size: 1.02rem;
  color: var(--purple);
}
.gifting-panel-body {
  margin: 0;
  font-size: 0.95rem;
  line-height: 1.55;
}
.gifting-footnote {
  margin-top: 0.9rem;
  font-size: 0.89rem;
  line-height: 1.5;
  color: #5b4660;
}
@media (max-width: 640px) {
  .gifting-kpis {
    grid-template-columns: 1fr;
  }
}
</style>
