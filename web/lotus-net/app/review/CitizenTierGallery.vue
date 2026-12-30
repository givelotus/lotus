<script setup>
import { useI18n } from 'vue-i18n'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import LotusiaCard from './LotusiaCard.vue'
import { CITIZEN_TIERS, TIER_BY_ID } from './citizen-tiers.js'

const { t } = useI18n({ useScope: 'global' })

const props = defineProps({
  initialTier: { type: String, default: 'patron' },
  activeTierId: { type: String, default: '' },
  compact: Boolean,
})

const selectedId = ref(TIER_BY_ID[props.initialTier] ? props.initialTier : 'citizen')
const selectedTier = computed(() => TIER_BY_ID[selectedId.value] || CITIZEN_TIERS[0])
const selectedPerks = computed(() => [
  t(`citizenTiers.tiers.${selectedTier.value.id}.perk1`),
  t(`citizenTiers.tiers.${selectedTier.value.id}.perk2`),
  t(`citizenTiers.tiers.${selectedTier.value.id}.perk3`),
])

const SWATCHES = {
  citizen: 'linear-gradient(135deg, #4b2d5e, #c59b6d)',
  supporter: 'linear-gradient(135deg, #465063, #d2dfee)',
  steward: 'linear-gradient(135deg, #5e3522, #e5a36f)',
  patron: 'linear-gradient(135deg, #571b78, #f2ce6b)',
  benefactor: 'linear-gradient(135deg, #1b1b22, #b49cff, #7ae8d2)',
}
</script>

<template>
  <section class="ctg" :class="{ 'ctg-compact': compact }" aria-labelledby="ctg-heading">
    <div class="ctg-head">
      <p class="ctg-eyebrow">{{ t('citizenTiers.eyebrow') }}</p>
      <h3 id="ctg-heading">{{ t('citizenTiers.heading') }}</h3>
      <p class="ctg-lead">
        {{ t('citizenTiers.leadBefore') }}<code>lotusd</code>{{ t('citizenTiers.leadAfter') }}
      </p>
    </div>

    <TabsRoot v-model="selectedId" class="ctg-stage">
      <div class="ctg-card-col">
        <LotusiaCard :tier="selectedTier.id" :specimen="activeTierId !== selectedTier.id" />
        <TabsList class="ctg-tabs" :aria-label="t('citizenTiers.tabsAria')">
          <TabsTrigger
            v-for="tier in CITIZEN_TIERS"
            :key="tier.id"
            :value="tier.id"
            class="ctg-tab"
            :class="{ active: selectedId === tier.id, current: activeTierId === tier.id }"
          >
            <i class="ctg-swatch" :style="{ background: SWATCHES[tier.id] }" aria-hidden="true"></i>
            <span class="ctg-tab-name">{{ t(`citizenTiers.tiers.${tier.id}.name`) }}</span>
            <span class="ctg-tab-price">{{ t(`citizenTiers.tiers.${tier.id}.priceLabel`) }}</span>
          </TabsTrigger>
        </TabsList>
      </div>
      <TabsContent :value="selectedId" class="ctg-info-col">
        <p class="ctg-edition-label">{{ t('citizenTiers.editionHeading', { edition: t(`citizenTiers.tiers.${selectedTier.id}.edition`) }) }}</p>
        <h4>
          {{ t(`citizenTiers.tiers.${selectedTier.id}.name`) }}
          <LotusBadge variant="accent" class="ctg-price-pill">{{ t(`citizenTiers.tiers.${selectedTier.id}.priceLabel`) }}</LotusBadge>
          <LotusBadge v-if="activeTierId === selectedTier.id" variant="success" class="ctg-current-pill">{{ t('citizenTiers.yourTier') }}</LotusBadge>
        </h4>
        <p class="ctg-summary">{{ t(`citizenTiers.tiers.${selectedTier.id}.summary`) }}</p>
        <ul class="ctg-perks">
          <li v-for="(perk, idx) in selectedPerks" :key="idx">{{ perk }}</li>
        </ul>
        <p class="ctg-privacy-note">
          {{ t('citizenTiers.privacyNote') }}
        </p>
        <div class="ctg-cta-row">
          <LotusButton
            v-if="selectedTier.minCents > 0"
            class="ctg-cta"
            href="https://www.patreon.com/c/lotusnet"
            external
          >
            {{ t('citizenTiers.joinPatreon', { tier: t(`citizenTiers.tiers.${selectedTier.id}.name`), price: t(`citizenTiers.tiers.${selectedTier.id}.priceLabel`) }) }}
          </LotusButton>
          <span v-else class="ctg-free-note">{{ t('citizenTiers.freeNote') }}</span>
        </div>
      </TabsContent>
    </TabsRoot>
  </section>
</template>

<style scoped>
.ctg {
  container-type: inline-size;
  margin-block: 1.4rem;
  padding: clamp(1rem, 3vw, 1.5rem);
  border: 1px solid #d9cbe0;
  border-radius: 1rem;
  background: linear-gradient(180deg, #fbf8fd 0%, #f5eff9 100%);
}
.ctg-head h3 {
  margin: 0.25rem 0 0.45rem;
  font-size: clamp(1.25rem, 3vw, 1.55rem);
  color: #24162c;
}
.ctg-eyebrow {
  margin: 0;
  font-size: 0.75rem;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--purple, #6b0080);
}
.ctg-lead {
  margin: 0;
  max-width: 56rem;
  font-size: 0.94rem;
  line-height: 1.5;
  color: #4b3e54;
}
.ctg-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.42rem;
  margin: 0.9rem 0 0;
}
.ctg-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  min-height: 44px;
  min-width: 44px;
  padding: 0.5rem 0.85rem;
  border: 1.5px solid #d5c5de;
  border-radius: 999px;
  background: #fff;
  color: #2c1d35;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
  box-sizing: border-box;
  transition: border-color 0.15s, background 0.15s, transform 0.12s;
}
.ctg-tab:hover {
  border-color: var(--purple, #6b0080);
}
.ctg-tab.active {
  background: var(--purple, #6b0080);
  border-color: var(--purple, #6b0080);
  color: #fff;
}
.ctg-tab-price {
  font-weight: 600;
  opacity: 0.82;
  font-size: 0.8rem;
}
.ctg-swatch {
  display: inline-block;
  width: 0.85rem;
  height: 0.85rem;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.7);
  box-shadow: 0 0 0 1px rgba(34, 18, 44, 0.18);
}
.ctg-stage {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 1.4rem 1.8rem;
  align-items: start;
  margin-top: 1.1rem;
}
@container (max-width: 46rem) {
  .ctg-stage {
    grid-template-columns: minmax(0, 1fr);
  }
}
.ctg-card-col,
.ctg-info-col {
  min-width: 0;
  width: 100%;
}
.ctg-edition-label {
  margin: 0;
  font-size: 0.76rem;
  font-weight: 800;
  letter-spacing: 0.11em;
  text-transform: uppercase;
  color: var(--purple, #6b0080);
}
.ctg-info-col h4 {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin: 0.25rem 0 0.5rem;
  font-size: 1.35rem;
  color: #201328;
}
.ctg-price-pill {
  padding: 0.18rem 0.6rem;
  border-radius: 999px;
  background: #ede1f3;
  color: var(--purple, #6b0080);
  font-size: 0.82rem;
  font-weight: 800;
}
.ctg-current-pill {
  padding: 0.18rem 0.6rem;
  border-radius: 999px;
  background: #dff4ee;
  color: #0b6650;
  font-size: 0.76rem;
  font-weight: 800;
}
.ctg-summary {
  margin: 0 0 0.7rem;
  font-size: 0.94rem;
  color: #3a2d43;
}
.ctg-perks {
  margin: 0 0 0.85rem;
  padding-inline-start: 1.15rem;
  display: grid;
  gap: 0.3rem;
  font-size: 0.9rem;
  color: #2b2033;
}
.ctg-perks li {
  margin: 0;
}
.ctg-privacy-note {
  margin: 0 0 0.9rem;
  font-size: 0.83rem;
  color: #62536c;
}
.ctg-cta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.6rem;
}
.ctg-cta-row :deep(.lotus-btn.ctg-cta),
.ctg-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  padding: 0.6rem 1.15rem;
  border-radius: 999px;
  background: var(--purple, #6b0080);
  color: #fff;
  font-weight: 800;
  font-size: 0.9rem;
  text-decoration: none;
  box-sizing: border-box;
}
.ctg-cta:hover {
  filter: brightness(1.08);
}
.ctg-free-note {
  font-size: 0.88rem;
  font-weight: 700;
  color: #4a3b54;
}
</style>
