<script setup>
const lp = useLocalizedHref()
import { useI18n } from 'vue-i18n'
import LotusButton from '../../components/ui/LotusButton.vue'
import LotusCard from '../../components/ui/LotusCard.vue'
import CitizenTierGallery from '../../review/CitizenTierGallery.vue'

const { t } = useI18n({ useScope: 'global' })
const config = useRuntimeConfig().public
const localReview = useLocalReview()
const canJoin = computed(() => config.publicCitizens || (localReview.value && config.memberPilot))

useHead({
  title: () => t('communityPage.metaTitle'),
  meta: [{
    name: 'description',
    content: () => t('communityPage.metaDescription'),
  }],
})
</script>

<template>
  <main id="content" tabindex="-1" class="article community">
    <p class="eyebrow">{{ t('communityPage.eyebrow') }}</p>
    <h1>{{ canJoin ? t('communityPage.headingJoin') : t('communityPage.headingWelcome') }}</h1>
    <p class="community-lead">
      {{ t('communityPage.communityLead') }}
    </p>
    <p class="lead">
      {{ t('communityPage.lead') }}
    </p>

    <div v-if="canJoin" class="hero-actions">
      <LotusButton to="/citizens/" variant="primary">{{ t('communityPage.actions.createCitizens') }}</LotusButton>
      <LotusButton to="/citizens/?signin=1" variant="secondary">{{ t('communityPage.actions.signIn') }}</LotusButton>
      <NuxtLink class="text-link" :to="lp('/rapture/')">{{ t('communityPage.actions.exploreRapture') }}</NuxtLink>
    </div>
    <div v-else class="hero-actions">
      <LotusButton to="/rapture/" variant="primary">{{ t('communityPage.actions.joinRapture') }}</LotusButton>
      <LotusButton to="/updates/" variant="secondary">{{ t('communityPage.actions.followUpdates') }}</LotusButton>
      <a class="text-link" href="/updates/feed.xml">{{ t('communityPage.actions.subscribeRss') }}</a>
    </div>

    <LotusCard v-if="canJoin" as="div" tone="tinted" padding="compact" class="citizens-note">
      <p>
        {{ t('communityPage.citizensNote') }}
      </p>
    </LotusCard>

    <section aria-labelledby="get-involved">
      <h2 id="get-involved">{{ t('communityPage.getInvolved.heading') }}</h2>
      <div class="hub-grid">
        <LotusCard class="hub-card">
          <h3>{{ t('communityPage.getInvolved.rapture.title') }}</h3>
          <p>
            {{ t('communityPage.getInvolved.rapture.body') }}
          </p>
          <p class="hub-links"><NuxtLink :to="lp('/rapture/')">{{ t('communityPage.getInvolved.rapture.link') }}</NuxtLink></p>
        </LotusCard>

        <LotusCard class="hub-card">
          <h3>{{ t('communityPage.getInvolved.gameplan.title') }}</h3>
          <p>
            {{ t('communityPage.getInvolved.gameplan.body') }}
          </p>
          <p class="hub-links">
            <NuxtLink :to="lp('/gameplan/#lotusia')">{{ t('communityPage.getInvolved.gameplan.whatIsLotusia') }}</NuxtLink> ·
            <NuxtLink :to="lp('/gameplan/')">{{ t('communityPage.getInvolved.gameplan.readGameplan') }}</NuxtLink>
          </p>
        </LotusCard>

        <LotusCard class="hub-card">
          <h3>{{ t('communityPage.getInvolved.payment.title') }}</h3>
          <p>
            {{ t('communityPage.getInvolved.payment.body') }}
          </p>
          <p class="hub-links">
            <NuxtLink :to="lp('/learn/payment/')">{{ t('communityPage.getInvolved.payment.inspect') }}</NuxtLink> ·
            <NuxtLink :to="lp('/wallets/#vase')">{{ t('communityPage.getInvolved.payment.openVase') }}</NuxtLink>
          </p>
        </LotusCard>

        <LotusCard class="hub-card">
          <h3>{{ t('communityPage.getInvolved.stickers.title') }}</h3>
          <p>
            {{ t('communityPage.getInvolved.stickers.body') }}
          </p>
          <p class="hub-links">
            <NuxtLink :to="lp('/community/flyers/')">{{ t('flyersPage.flyersCta') }}</NuxtLink> ·
            <NuxtLink :to="lp('/community/stickers/')">{{ t('communityPage.getInvolved.stickers.sheet') }}</NuxtLink> ·
            <a href="/assets/lotus-primary.png" download>{{ t('communityPage.getInvolved.stickers.wordmark') }}</a> ·
            <a href="/assets/lotus-icon.png" download>{{ t('communityPage.getInvolved.stickers.icon') }}</a>
          </p>
        </LotusCard>

        <LotusCard class="hub-card">
          <h3>{{ t('communityPage.getInvolved.social.title') }}</h3>
          <p>
            {{ t('communityPage.getInvolved.social.body') }}
          </p>
          <p class="hub-links">
            <a href="https://discord.gg/KECbh3JEmm" target="_blank" rel="noopener noreferrer">{{ t('communityPage.getInvolved.social.discord') }}</a> ·
            <a href="https://t.me/TheLotusNetwork" target="_blank" rel="noopener noreferrer">{{ t('communityPage.getInvolved.social.telegram') }}</a> ·
            <a href="https://www.reddit.com/r/lotusproject/" target="_blank" rel="noopener noreferrer">{{ t('communityPage.getInvolved.social.reddit') }}</a>
          </p>
        </LotusCard>

        <LotusCard class="hub-card">
          <h3>{{ t('communityPage.getInvolved.patreon.title') }}</h3>
          <p>
            {{ t('communityPage.getInvolved.patreon.body') }}
          </p>
          <p class="hub-links">
            <a href="https://www.patreon.com/c/lotusnet" target="_blank" rel="noopener noreferrer">{{ t('communityPage.getInvolved.patreon.link') }}</a>
          </p>
        </LotusCard>
      </div>
    </section>

    <CitizenTierGallery initial-tier="citizen" />

    <p v-if="localReview && config.integratedReview">
      <NuxtLink to="/review/merch/" external>{{ t('communityPage.previewMerch') }}</NuxtLink>
    </p>

    <LotusCard as="section" tone="tinted" padding="spacious" aria-labelledby="for-developers" class="dev-band">
      <h2 id="for-developers">{{ t('communityPage.developers.heading') }}</h2>
      <p>
        {{ t('communityPage.developers.body') }}
      </p>
      <div class="dev-links">
        <NuxtLink :to="lp('/developers/')">{{ t('communityPage.developers.portal') }}</NuxtLink>
        <a href="https://github.com/givelotus/lotus/issues">{{ t('communityPage.developers.issues') }}</a>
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
.community-lead {
  font-size: clamp(1.3rem, 3.2vw, 1.75rem);
  font-weight: 750;
  line-height: 1.24;
  color: var(--purple);
  margin: 0.35rem 0 0.85rem;
}
.community .lead {
  font-size: clamp(1.04rem, 1.45vw, 1.18rem);
  line-height: 1.62;
  max-width: 62ch;
}
.hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem 1.2rem;
  margin: 1.4rem 0 1.8rem;
}
.text-link {
  font-weight: 650;
}
.citizens-note p {
  margin: 0;
}
.hub-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
  gap: 1.1rem;
  margin: 1.15rem 0 2.2rem;
}
.hub-card h3 {
  margin: 0 0 0.5rem;
  font-size: 1.12rem;
  color: var(--purple);
}
.hub-card p {
  margin: 0 0 0.75rem;
  font-size: 0.95rem;
  line-height: 1.55;
}
.hub-card .hub-links {
  margin: 0;
  line-height: 1.7;
}
.hub-card .hub-links a {
  white-space: nowrap;
}
.dev-band {
  margin-top: 2rem;
}
.dev-band h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.5rem;
  color: var(--purple);
}
.dev-band p {
  margin: 0 0 0.95rem;
}
.dev-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1.5rem;
  font-weight: 700;
}
</style>
