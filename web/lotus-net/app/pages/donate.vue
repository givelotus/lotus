<script setup>
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import LotusCard from '../components/ui/LotusCard.vue'
import { CITIZEN_TIERS } from '../review/citizen-tiers.js'

const { t } = useI18n({ useScope: 'global' })
const patreonUrl = 'https://www.patreon.com/c/lotusnet'
const paidTiers = CITIZEN_TIERS.filter(tier => tier.minCents > 0)
const reasons = ['bills', 'market', 'treasury', 'time']

useHead(() => ({
  title: t('donatePage.metaTitle'),
  meta: [{ name: 'description', content: t('donatePage.metaDescription') }],
}))
</script>

<template>
  <main id="content" tabindex="-1" class="article donate-page">
    <p class="eyebrow">{{ t('donatePage.eyebrow') }}</p>
    <h1>{{ t('donatePage.heading') }}</h1>
    <p class="lead">{{ t('donatePage.lead') }}</p>

    <section aria-labelledby="donate-why">
      <h2 id="donate-why">{{ t('donatePage.whyHeading') }}</h2>
      <div class="donate-reasons">
        <LotusCard v-for="reason in reasons" :key="reason" as="div" class="donate-reason">
          <h3>{{ t(`donatePage.reasons.${reason}.title`) }}</h3>
          <p>{{ t(`donatePage.reasons.${reason}.body`) }}</p>
        </LotusCard>
      </div>
    </section>

    <section aria-labelledby="donate-tiers">
      <h2 id="donate-tiers">{{ t('donatePage.tiersHeading') }}</h2>
      <ul class="donate-tiers">
        <li v-for="tier in paidTiers" :key="tier.id">
          <LotusCard as="div" class="donate-tier">
            <h3>
              {{ t(`citizenTiers.tiers.${tier.id}.name`) }}
              <LotusBadge variant="accent">{{ t(`citizenTiers.tiers.${tier.id}.priceLabel`) }}</LotusBadge>
            </h3>
            <p>{{ t(`citizenTiers.tiers.${tier.id}.summary`) }}</p>
            <div class="donate-tier-action">
              <LotusButton
                :href="patreonUrl"
                external
                :variant="tier.id === 'patron' ? 'primary' : 'secondary'"
                :aria-label="t('citizenTiers.joinPatreon', { tier: t(`citizenTiers.tiers.${tier.id}.name`), price: t(`citizenTiers.tiers.${tier.id}.priceLabel`) })"
              >
                {{ t('donatePage.join') }}
              </LotusButton>
            </div>
          </LotusCard>
        </li>
      </ul>
    </section>

    <p class="donate-closing">{{ t('donatePage.closing') }}</p>
  </main>
</template>

<style scoped>
.donate-page {
  width: min(88%, 54rem);
  margin: 0 auto;
  padding-block: clamp(1.5rem, 4vw, 3rem) clamp(3rem, 6vw, 4.5rem);
}

.eyebrow {
  text-transform: uppercase;
  letter-spacing: 0.08em;
  font-size: 0.82rem;
  font-weight: 800;
  color: var(--purple);
  margin: 0 0 0.35rem;
}

.lead {
  font-size: clamp(1.04rem, 1.4vw, 1.18rem);
  line-height: 1.55;
  margin-bottom: 1.75rem;
}

.donate-reasons {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
  margin-bottom: 1.5rem;
}

.donate-tiers {
  list-style: none;
  padding: 0;
  margin: 0 0 1.5rem;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
}

.donate-tiers li {
  display: grid;
}

@media (max-width: 40rem) {
  .donate-reasons,
  .donate-tiers {
    grid-template-columns: 1fr;
  }
}

.donate-reason,
.donate-tier {
  gap: 0.5rem;
}

.donate-tier {
  grid-template-rows: auto 1fr auto;
}

.donate-reason h3,
.donate-tier h3 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: 1.12rem;
  color: #3b1644;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.donate-reason p,
.donate-tier p {
  margin: 0;
  line-height: 1.55;
  max-width: none;
}

.donate-tier-action {
  margin-top: 0.35rem;
}

.donate-closing {
  font-size: clamp(1.04rem, 1.4vw, 1.18rem);
  font-weight: 700;
  color: #3b1644;
}
</style>
