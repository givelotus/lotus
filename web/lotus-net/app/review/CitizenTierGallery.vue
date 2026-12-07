<script setup>
import LotusiaCard from './LotusiaCard.vue'
import { CITIZEN_TIERS, TIER_BY_ID } from './citizen-tiers.js'

const props = defineProps({
  initialTier: { type: String, default: 'patron' },
  activeTierId: { type: String, default: '' },
  compact: Boolean,
})

const selectedId = ref(TIER_BY_ID[props.initialTier] ? props.initialTier : 'citizen')
const selectedTier = computed(() => TIER_BY_ID[selectedId.value] || CITIZEN_TIERS[0])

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
      <p class="ctg-eyebrow">Lotusia Citizens · Card Editions</p>
      <h3 id="ctg-heading">Everyone in Lotusia is a Citizen</h3>
      <p class="ctg-lead">
        Membership is free—your Citizen card, browser mining, and local groups never require a payment,
        and every Citizen has the same voice. Optional monthly patronage on Patreon funds open-source
        development (<code>lotusd</code>, Vase, Explorer, and the compiler), includes engineering build
        notes (never early market alpha), and unlocks distinct engraved editions of your Citizen ID card.
      </p>
    </div>

    <div class="ctg-stage" role="tabpanel">
      <div class="ctg-card-col">
        <LotusiaCard :tier="selectedTier.id" :specimen="activeTierId !== selectedTier.id" />
        <div class="ctg-tabs" role="tablist" aria-label="Citizen card tiers">
          <button
            v-for="tier in CITIZEN_TIERS"
            :key="tier.id"
            type="button"
            role="tab"
            class="ctg-tab"
            :class="{ active: selectedId === tier.id, current: activeTierId === tier.id }"
            :aria-selected="selectedId === tier.id"
            @click="selectedId = tier.id"
          >
            <i class="ctg-swatch" :style="{ background: SWATCHES[tier.id] }" aria-hidden="true"></i>
            <span class="ctg-tab-name">{{ tier.name }}</span>
            <span class="ctg-tab-price">{{ tier.priceLabel }}</span>
          </button>
        </div>
      </div>
      <div class="ctg-info-col">
        <p class="ctg-edition-label">{{ selectedTier.edition }} Edition</p>
        <h4>
          {{ selectedTier.name }}
          <span class="ctg-price-pill">{{ selectedTier.priceLabel }}</span>
          <span v-if="activeTierId === selectedTier.id" class="ctg-current-pill">Your tier</span>
        </h4>
        <p class="ctg-summary">{{ selectedTier.summary }}</p>
        <ul class="ctg-perks">
          <li v-for="perk in selectedTier.perks" :key="perk">{{ perk }}</li>
        </ul>
        <p class="ctg-privacy-note">
          Paid tiers can wear any unlocked edition or hide patronage completely so your card looks
          identical to every other Citizen’s.
        </p>
        <div class="ctg-cta-row">
          <a
            v-if="selectedTier.minCents > 0"
            class="ctg-cta"
            href="https://www.patreon.com/c/lotusnet"
            target="_blank"
            rel="noopener noreferrer"
          >
            Join {{ selectedTier.name }} on Patreon ({{ selectedTier.priceLabel }}) ↗
          </a>
          <span v-else class="ctg-free-note">Included free with every Citizens account.</span>
        </div>
      </div>
    </div>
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
  gap: 0.4rem;
  padding: 0.4rem 0.72rem;
  border: 1.5px solid #d5c5de;
  border-radius: 999px;
  background: #fff;
  color: #2c1d35;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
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
    grid-template-columns: 1fr;
  }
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
.ctg-cta {
  display: inline-flex;
  align-items: center;
  padding: 0.55rem 1.1rem;
  border-radius: 999px;
  background: var(--purple, #6b0080);
  color: #fff;
  font-weight: 800;
  font-size: 0.9rem;
  text-decoration: none;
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
