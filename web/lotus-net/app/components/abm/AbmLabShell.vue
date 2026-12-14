<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();
const route = useRoute();
const lp = useLocalizedHref();

const economicsLabs = computed(() => [
  {
    slug: "/credit-money",
    href: lp("/credit-money/"),
    title: t("abmSwitcher.creditTitle"),
    desc: t("abmSwitcher.creditDesc"),
  },
  {
    slug: "/bitcoin-economics",
    href: lp("/bitcoin-economics/"),
    title: t("abmSwitcher.bitcoinTitle"),
    desc: t("abmSwitcher.bitcoinDesc"),
  },
  {
    slug: "/currency-competition",
    href: lp("/currency-competition/"),
    title: t("abmSwitcher.competitionTitle"),
    desc: t("abmSwitcher.competitionDesc"),
  },
]);

function isActiveLab(slug: string): boolean {
  return route.path.includes(slug);
}

export interface AbmPreset {
  id: string;
  label: string;
}

export interface AbmKpi {
  label: string;
  value: string;
  delta?: string;
  tone?: "neutral" | "danger" | "success" | "warning";
}

const props = defineProps<{
  eyebrow: string;
  title: string;
  lead: string;
  challengeTitle: string;
  challengeBody: string;
  monthLabel: string;
  playing: boolean;
  compareLotus: boolean;
  compareLabel: string;
  presets: AbmPreset[];
  empiricalPresets?: AbmPreset[];
  activePreset: string;
  kpis: AbmKpi[];
  playLabel: string;
  pauseLabel: string;
  stepLabel: string;
  resetLabel: string;
  speed?: number;
  shareCopied?: boolean;
  equationsTitle: string;
  equationsIntro: string;
  equationsCode: string;
  sourceHref: string;
  sourceLabel: string;
}>();

const emit = defineEmits<{
  "select-preset": [id: string];
  "toggle-play": [];
  step: [];
  reset: [];
  "update:speed": [value: number];
  "update:compareLotus": [value: boolean];
  share: [];
}>();

const SPEED_OPTIONS = [1, 2, 4, 10] as const;

const equationsAccordionItems = computed(() => [
  {
    value: "equations",
    title: props.equationsTitle,
  },
]);

function kpiBadgeVariant(tone?: AbmKpi["tone"]) {
  if (tone === "danger") return "danger" as const;
  if (tone === "success") return "success" as const;
  if (tone === "warning") return "warning" as const;
  return "neutral" as const;
}
</script>

<template>
  <article class="abm-shell">
    <nav class="abm-shell__switcher" :aria-label="t('abmSwitcher.ariaLabel')">
      <NuxtLink
        v-for="lab in economicsLabs"
        :key="lab.slug"
        :to="lab.href"
        class="abm-shell__switch-card"
        :class="{ 'abm-shell__switch-card--active': isActiveLab(lab.slug) }"
        :aria-current="isActiveLab(lab.slug) ? 'page' : undefined"
      >
        <span class="abm-shell__switch-title">{{ lab.title }}</span>
        <span class="abm-shell__switch-desc">{{ lab.desc }}</span>
      </NuxtLink>
    </nav>

    <header class="abm-shell__hero">
      <LotusBadge variant="accent" size="md">{{ eyebrow }}</LotusBadge>
      <h1 class="abm-shell__title">{{ title }}</h1>
      <p class="abm-shell__lead">{{ lead }}</p>
    </header>

    <section class="abm-shell__toolbar" :aria-label="title">
      <div class="abm-shell__transport">
        <LotusButton
          :variant="playing ? 'secondary' : 'primary'"
          size="md"
          :aria-pressed="playing"
          class="abm-shell__btn"
          @click="emit('toggle-play')"
        >
          <svg
            v-if="!playing"
            class="abm-shell__icon"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M4 2.8v10.4L13 8 4 2.8Z" />
          </svg>
          <svg
            v-else
            class="abm-shell__icon"
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="currentColor"
            aria-hidden="true"
          >
            <rect x="3.5" y="2.8" width="3.2" height="10.4" rx="0.8" />
            <rect x="9.3" y="2.8" width="3.2" height="10.4" rx="0.8" />
          </svg>
          <span>{{ playing ? pauseLabel : playLabel }}</span>
        </LotusButton>

        <LotusButton
          variant="secondary"
          size="md"
          class="abm-shell__btn"
          @click="emit('step')"
        >
          {{ stepLabel }}
        </LotusButton>

        <LotusButton
          variant="secondary"
          size="md"
          class="abm-shell__btn"
          @click="emit('reset')"
        >
          {{ resetLabel }}
        </LotusButton>

        <div
          v-if="speed !== undefined"
          class="abm-shell__speed"
          role="group"
          :aria-label="t('abmSwitcher.speedAriaLabel')"
        >
          <LotusButton
            v-for="opt in SPEED_OPTIONS"
            :key="opt"
            :variant="speed === opt ? 'primary' : 'secondary'"
            size="sm"
            :aria-pressed="speed === opt"
            class="abm-shell__speed-btn"
            @click="emit('update:speed', opt)"
          >
            {{ opt }}×
          </LotusButton>
        </div>

        <LotusBadge variant="accent" size="md" dot class="abm-shell__month">
          {{ monthLabel }}
        </LotusBadge>
      </div>

      <div class="abm-shell__compare">
        <LotusSwitch
          :model-value="compareLotus"
          :label="compareLabel"
          @update:model-value="emit('update:compareLotus', $event)"
        />
        <LotusButton
          variant="outline"
          size="sm"
          class="abm-shell__share-btn"
          aria-live="polite"
          @click="emit('share')"
        >
          <svg
            class="abm-shell__icon"
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M6.5 9.5l3-3" />
            <path d="M8.5 5l1.2-1.2a2.5 2.5 0 0 1 3.5 3.5L12 8.5" />
            <path d="M7.5 11l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L4 7.5" />
          </svg>
          <span>{{ shareCopied ? t("abmSwitcher.shareCopied") : t("abmSwitcher.shareLink") }}</span>
        </LotusButton>
      </div>
    </section>

    <div v-if="presets.length > 0" class="abm-shell__presets" role="group">
      <LotusButton
        v-for="preset in presets"
        :key="preset.id"
        :variant="activePreset === preset.id ? 'primary' : 'outline'"
        size="sm"
        :aria-pressed="activePreset === preset.id"
        class="abm-shell__preset-btn"
        @click="emit('select-preset', preset.id)"
      >
        {{ preset.label }}
      </LotusButton>
    </div>

    <div
      v-if="empiricalPresets && empiricalPresets.length > 0"
      class="abm-shell__empirical-row"
      role="group"
      :aria-label="t('abmSwitcher.empiricalRowLabel')"
    >
      <span class="abm-shell__empirical-label">{{
        t("abmSwitcher.empiricalRowLabel")
      }}</span>
      <LotusButton
        v-for="preset in empiricalPresets"
        :key="preset.id"
        :variant="activePreset === preset.id ? 'primary' : 'outline'"
        size="sm"
        :aria-pressed="activePreset === preset.id"
        class="abm-shell__preset-btn abm-shell__empirical-btn"
        @click="emit('select-preset', preset.id)"
      >
        {{ preset.label }}
      </LotusButton>
    </div>

    <div class="abm-shell__workbench">
      <LotusCard
        variant="default"
        padding="md"
        as="aside"
        class="abm-shell__controls"
      >
        <div class="abm-shell__controls-stack">
          <slot name="controls" />
        </div>
      </LotusCard>

      <div class="abm-shell__stage">
        <div v-if="kpis.length > 0" class="abm-shell__kpis">
          <div
            v-for="(kpi, idx) in kpis"
            :key="`${kpi.label}-${idx}`"
            class="abm-shell__kpi"
            :class="`abm-shell__kpi--${kpi.tone ?? 'neutral'}`"
          >
            <span class="abm-shell__kpi-label">{{ kpi.label }}</span>
            <span class="abm-shell__kpi-value">{{ kpi.value }}</span>
            <LotusBadge
              v-if="kpi.delta"
              :variant="kpiBadgeVariant(kpi.tone)"
              size="sm"
              class="abm-shell__kpi-delta"
            >
              {{ kpi.delta }}
            </LotusBadge>
          </div>
        </div>

        <LotusCard variant="default" padding="md" as="div" class="abm-shell__views">
          <slot name="views" />
        </LotusCard>
      </div>
    </div>

    <section class="abm-shell__equations">
      <LotusAccordion :items="equationsAccordionItems" type="single" collapsible>
        <template #item-equations>
          <p class="abm-shell__equations-intro">{{ equationsIntro }}</p>
          <pre class="abm-shell__code"><code>{{ equationsCode }}</code></pre>
          <p v-if="sourceHref && sourceLabel" class="abm-shell__source">
            <a :href="sourceHref" target="_blank" rel="noopener noreferrer">
              {{ sourceLabel }}
            </a>
          </p>
        </template>
      </LotusAccordion>
    </section>

    <div v-if="$slots.after" class="abm-shell__after">
      <slot name="after" />
    </div>
  </article>
</template>

<style scoped>
.abm-shell {
  width: min(92%, 78rem);
  margin-inline: auto;
  padding-block: clamp(1.75rem, 4vw, 3.25rem) clamp(3rem, 6vw, 5rem);
  display: flex;
  flex-direction: column;
  gap: clamp(1.25rem, 2.5vw, 1.85rem);
  min-width: 0;
  font-family: var(--lotus-font-sans, sans-serif);
}

.abm-shell__switcher {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.abm-shell__switch-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 0.2rem;
  min-width: 0;
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  color: var(--lotus-ink, #221c25);
  text-decoration: none;
  transition: border-color 0.16s ease, background-color 0.16s ease, box-shadow 0.16s ease;
}

.abm-shell__switch-card:hover {
  border-color: var(--lotus-accent, var(--purple, #6b0080));
  background-color: var(--lotus-surface-subtle, #f6f3f8);
}

.abm-shell__switch-card--active {
  border-color: var(--lotus-accent, var(--purple, #6b0080));
  background-color: color-mix(in srgb, var(--lotus-accent, #6b0080) 8%, var(--lotus-surface, #ffffff));
  box-shadow: inset 0 0 0 1px var(--lotus-accent, var(--purple, #6b0080));
}

.abm-shell__switch-title {
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  line-height: 1.25;
  color: var(--lotus-ink, #221c25);
  overflow-wrap: break-word;
  hyphens: auto;
}

.abm-shell__switch-card--active .abm-shell__switch-title {
  color: var(--lotus-accent-text, var(--purple, #6b0080));
}

.abm-shell__switch-desc {
  font-size: var(--lotus-text-xs, 0.75rem);
  line-height: 1.35;
  color: var(--lotus-ink-muted, #62586a);
  overflow-wrap: anywhere;
}

@media (max-width: 40rem) {
  .abm-shell__switcher {
    gap: 0.4rem;
  }

  .abm-shell__switch-card {
    padding: 0.55rem 0.5rem;
    border-radius: var(--lotus-radius-md, 0.625rem);
    text-align: center;
  }

  .abm-shell__switch-title {
    font-size: 0.78rem;
    line-height: 1.2;
  }

  .abm-shell__switch-desc {
    display: none;
  }
}

.abm-shell__hero {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.abm-shell__title {
  margin: 0;
  font-family: var(--lotus-font-display, var(--sans, sans-serif));
  font-size: clamp(2rem, 4.4vw, 3.35rem);
  font-weight: var(--lotus-weight-black, 900);
  line-height: 1.08;
  letter-spacing: -0.04em;
  color: var(--lotus-ink, #221c25);
  overflow-wrap: anywhere;
}

.abm-shell__lead {
  margin: 0;
  max-width: 52rem;
  font-size: clamp(1rem, 1.4vw, 1.15rem);
  line-height: var(--lotus-leading-relaxed, 1.65);
  color: var(--lotus-ink-secondary, #4b4252);
}

.abm-shell__challenge {
  margin-top: var(--lotus-space-2, 0.5rem);
  border-left: 4px solid var(--lotus-accent, var(--purple, #6b0080));
}

.abm-shell__challenge-title {
  margin: 0 0 0.25rem;
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-bold, 700);
  color: var(--lotus-accent-text, var(--purple, #6b0080));
}

.abm-shell__challenge-body {
  margin: 0;
  font-size: var(--lotus-text-sm, 0.875rem);
  line-height: 1.55;
  color: var(--lotus-ink-secondary, #4b4252);
}

.abm-shell__toolbar {
  position: -webkit-sticky;
  position: sticky;
  top: var(--site-header-height, 4.9rem);
  z-index: 30;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--lotus-space-3, 0.75rem) var(--lotus-space-5, 1.25rem);
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-lg, 0.875rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: rgba(246, 243, 248, 0.94);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  box-shadow: 0 4px 16px rgba(28, 16, 38, 0.06);
  min-width: 0;
}

@media (max-width: 48rem) {
  .abm-shell__toolbar {
    position: static;
    top: auto;
  }
}

.abm-shell__transport {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--lotus-space-2, 0.5rem);
  min-width: 0;
}

.abm-shell__btn {
  min-height: 2.75rem;
}

.abm-shell__speed {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}

.abm-shell__speed-btn {
  min-width: 2.5rem;
  min-height: 2.35rem;
  padding-inline: 0.55rem;
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-variant-numeric: tabular-nums;
}

.abm-shell__icon {
  flex-shrink: 0;
}

.abm-shell__month {
  align-self: center !important;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.abm-shell__compare {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

.abm-shell__share-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  white-space: nowrap;
}

.abm-shell__presets {
  display: flex;
  flex-wrap: wrap;
  gap: var(--lotus-space-2, 0.5rem);
  min-width: 0;
}

.abm-shell__preset-btn {
  min-height: 2.5rem;
  white-space: normal;
  text-align: center;
}

.abm-shell__empirical-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--lotus-space-2, 0.5rem);
  padding: 0.5rem 0.75rem;
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid #99f6e4;
  background-color: #f0fdfa;
  min-width: 0;
}

.abm-shell__empirical-label {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-bold, 700);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #0f766e;
  margin-right: 0.25rem;
}

.abm-shell__empirical-btn {
  border-color: #0f766e !important;
}

.abm-shell__workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--lotus-space-5, 1.25rem);
  align-items: start;
  min-width: 0;
}

@media (min-width: 64rem) {
  .abm-shell__workbench {
    grid-template-columns: minmax(17.5rem, 21.5rem) minmax(0, 1fr);
  }
}

.abm-shell__controls {
  min-width: 0;
}

.abm-shell__controls-stack {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

.abm-shell__stage {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-4, 1rem);
  min-width: 0;
}

.abm-shell__kpis {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--lotus-space-3, 0.75rem);
  min-width: 0;
}

@media (min-width: 82rem) {
  .abm-shell__kpis {
    grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
  }
}

@media (max-width: 81.999rem) {
  .abm-shell__kpi:last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
}

.abm-shell__kpi {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface, #ffffff);
  min-width: 0;
}

.abm-shell__kpi--danger {
  border-color: var(--lotus-danger-border, #fca5a5);
  background-color: var(--lotus-danger-bg, #fee2e2);
}

.abm-shell__kpi--success {
  border-color: var(--lotus-success-border, #b7dbc9);
  background-color: var(--lotus-success-bg, #eaf4ef);
}

.abm-shell__kpi--warning {
  border-color: var(--lotus-warning-border, #f59e0b);
  background-color: var(--lotus-warning-bg, #fef3c7);
}

.abm-shell__kpi-label {
  font-size: var(--lotus-text-xs, 0.75rem);
  font-weight: var(--lotus-weight-semibold, 600);
  color: var(--lotus-ink-muted, #62586a);
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.abm-shell__kpi-value {
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: clamp(1.1rem, 2vw, 1.35rem);
  font-weight: var(--lotus-weight-bold, 700);
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
  color: var(--lotus-ink, #221c25);
  line-height: 1.2;
  overflow-wrap: anywhere;
}

.abm-shell__kpi--danger .abm-shell__kpi-value {
  color: var(--lotus-danger-text, #991b1b);
}

.abm-shell__kpi--success .abm-shell__kpi-value {
  color: var(--lotus-success-text, #1f513b);
}

.abm-shell__kpi--warning .abm-shell__kpi-value {
  color: var(--lotus-warning-text, #92400e);
}

.abm-shell__kpi-delta {
  margin-top: 0.1rem;
  max-width: 100%;
  white-space: normal !important;
  overflow-wrap: anywhere;
  text-align: left;
  height: auto;
  line-height: 1.35;
  border-radius: 0.65rem !important;
  padding: 0.25rem 0.65rem !important;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.abm-shell__views {
  min-width: 0;
  scroll-margin-top: 10rem;
}

.abm-shell__views :deep([role="tabpanel"]),
.abm-shell__views :deep([id]),
.abm-shell__after :deep([id]) {
  scroll-margin-top: 10rem;
}

.abm-shell__equations {
  min-width: 0;
  scroll-margin-top: 10rem;
}

.abm-shell__equations-intro {
  margin: 0 0 var(--lotus-space-3, 0.75rem);
  line-height: 1.6;
}

.abm-shell__code {
  margin: 0;
  padding: var(--lotus-space-3, 0.75rem) var(--lotus-space-4, 1rem);
  border-radius: var(--lotus-radius-md, 0.625rem);
  border: 1px solid var(--lotus-border, #ddd5e0);
  background-color: var(--lotus-surface-subtle, #f6f3f8);
  color: var(--lotus-ink, #221c25);
  font-family: var(--lotus-font-mono, ui-monospace, monospace);
  font-size: 0.8125rem;
  line-height: 1.55;
  max-width: 100%;
  overflow-x: auto;
  white-space: pre;
}

.abm-shell__source {
  margin: var(--lotus-space-3, 0.75rem) 0 0;
  font-size: var(--lotus-text-sm, 0.875rem);
}

.abm-shell__after {
  display: flex;
  flex-direction: column;
  gap: var(--lotus-space-6, 1.5rem);
  min-width: 0;
}

@media (max-width: 30rem) {
  .abm-shell {
    width: min(94%, 78rem);
  }

  .abm-shell__toolbar {
    padding: var(--lotus-space-3, 0.75rem);
  }

  .abm-shell__kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
