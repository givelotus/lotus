<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import LotusButton from './ui/LotusButton.vue'
import LotusCard from './ui/LotusCard.vue'

type StepId = 'preview' | 'sign' | 'snowstorm' | 'confirmed'
type SimState = 'idle' | 'running' | 'done'

const STEPS: readonly StepId[] = ['preview', 'sign', 'snowstorm', 'confirmed']
const FINALITY_MS = 842
const STEP_MS_MAP: Record<StepId, number> = {
  preview: 0,
  sign: 240,
  snowstorm: 560,
  confirmed: FINALITY_MS,
}

// The preview step's amounts, in atoms (1 XPI = 1,000,000 atoms). The fee is
// what a node asks of the standard 1-in/2-out payment, 940 cu
// (docs/lotus/costs-and-fees.md), at mainnet's relay rate of 20,224 atoms per
// 1,000 cu (Chronik /status fee_rate.atoms_per_kcu at height 14):
// ceil(940 * 20,224 / 1,000) = 19,011 atoms. The change is what is left.
const STANDARD_PAYMENT_CU = 940
const RELAY_RATE_ATOMS_PER_KCU = 20_224
const INPUT_ATOMS = 1_250_000
const AMOUNT_ATOMS = 1_000_000
const FEE_ATOMS = Math.ceil((STANDARD_PAYMENT_CU * RELAY_RATE_ATOMS_PER_KCU) / 1000)
const xpi = (atoms: number) => (atoms / 1_000_000).toFixed(6)
const PREVIEW_AMOUNTS = {
  input: xpi(INPUT_ATOMS),
  amount: xpi(AMOUNT_ATOMS),
  change: xpi(INPUT_ATOMS - AMOUNT_ATOMS - FEE_ATOMS),
  fee: xpi(FEE_ATOMS),
}

const { t } = useI18n({ useScope: 'global' })
const config = useRuntimeConfig().public
const explorerUrl = computed(() => config.publicExplorer || 'https://explorer.lotus.net/')
const walletUrl = computed(() => config.publicWallet || 'https://wallet.lotus.net/')

const activeStep = ref<StepId>('preview')
const simState = ref<SimState>('idle')
const elapsedMs = ref<number>(0)

let timerId: ReturnType<typeof setInterval> | null = null

function stopTimer() {
  if (timerId !== null) {
    clearInterval(timerId)
    timerId = null
  }
}

function stepForElapsed(ms: number): StepId {
  if (ms >= FINALITY_MS) return 'confirmed'
  if (ms >= 480) return 'snowstorm'
  if (ms >= 220) return 'sign'
  return 'preview'
}

function startSimulation() {
  stopTimer()
  simState.value = 'running'
  elapsedMs.value = 0
  activeStep.value = 'preview'

  const startedAt = Date.now()
  timerId = setInterval(() => {
    const nextMs = Math.min(FINALITY_MS, Date.now() - startedAt)
    elapsedMs.value = nextMs
    activeStep.value = stepForElapsed(nextMs)
    if (nextMs >= FINALITY_MS) {
      stopTimer()
      simState.value = 'done'
    }
  }, 32)
}

function onSelectStep(value: string | number) {
  const step = String(value) as StepId
  if (!STEPS.includes(step)) return
  stopTimer()
  activeStep.value = step
  elapsedMs.value = STEP_MS_MAP[step]
  simState.value = step === 'confirmed' ? 'done' : 'idle'
}

const progressPercent = computed(() => Math.round((elapsedMs.value / FINALITY_MS) * 100))

const timerDisplay = computed(() => {
  if (simState.value === 'running') {
    return t('paymentWalkthrough.timerRunning', { ms: elapsedMs.value })
  }
  if (simState.value === 'done') {
    return t('paymentWalkthrough.timerFinalized', { ms: elapsedMs.value })
  }
  return t('paymentWalkthrough.timerIdle', { ms: elapsedMs.value })
})

const snowstormObservedMs = computed(() => {
  return elapsedMs.value >= 480 ? elapsedMs.value : FINALITY_MS
})

const buttonLabel = computed(() => {
  if (simState.value === 'running') return t('paymentWalkthrough.simulatingCta')
  if (simState.value === 'done') return t('paymentWalkthrough.replayCta')
  return t('paymentWalkthrough.simulateCta')
})

onBeforeUnmount(() => {
  stopTimer()
})
</script>

<template>
  <LotusCard as="section" tone="tinted" padding="spacious" class="walkthrough-card" aria-labelledby="walkthrough-heading">
    <div class="walkthrough-top">
      <div class="walkthrough-intro">
        <p class="walkthrough-eyebrow">{{ t('paymentWalkthrough.eyebrow') }}</p>
        <h2 id="walkthrough-heading">{{ t('paymentWalkthrough.heading') }}</h2>
        <p class="walkthrough-lead">{{ t('paymentWalkthrough.lead') }}</p>
      </div>

      <div class="walkthrough-controls">
        <LotusButton
          type="button"
          variant="primary"
          :disabled="simState === 'running'"
          @click="startSimulation"
        >
          {{ buttonLabel }}
        </LotusButton>

        <div class="timer-pill" :class="`is-${simState}`" aria-live="polite">
          <span class="timer-label">{{ t('paymentWalkthrough.timerLabel') }}</span>
          <strong class="timer-value lotus-tabular">{{ timerDisplay }}</strong>
        </div>
      </div>
    </div>

    <div
      class="progress-track"
      role="progressbar"
      :aria-label="t('paymentWalkthrough.progressAria')"
      :aria-valuemin="0"
      :aria-valuemax="100"
      :aria-valuenow="progressPercent"
    >
      <div class="progress-fill" :style="{ width: `${progressPercent}%` }" />
    </div>

    <TabsRoot :model-value="activeStep" class="walkthrough-tabs" @update:model-value="onSelectStep">
      <TabsList class="step-tablist" :aria-label="t('paymentWalkthrough.tabsAria')">
        <TabsTrigger
          v-for="step in STEPS"
          :key="step"
          :value="step"
          class="step-tab"
        >
          {{ t(`paymentWalkthrough.steps.${step}.short`) }}
        </TabsTrigger>
      </TabsList>

      <TabsContent v-for="step in STEPS" :key="step" :value="step" class="step-panel-wrap">
        <LotusCard as="div" tone="default" padding="default" class="step-panel">
          <div class="panel-head">
            <h3>{{ t(`paymentWalkthrough.steps.${step}.title`) }}</h3>
            <span class="panel-badge">{{ t(`paymentWalkthrough.steps.${step}.badge`) }}</span>
          </div>

          <p class="panel-summary">{{ t(`paymentWalkthrough.steps.${step}.summary`) }}</p>

          <dl class="panel-facts">
            <div class="panel-fact">
              <dt>{{ t(`paymentWalkthrough.steps.${step}.field1Label`) }}</dt>
              <dd class="lotus-tabular">{{ t(`paymentWalkthrough.steps.${step}.field1Value`, PREVIEW_AMOUNTS) }}</dd>
            </div>
            <div class="panel-fact">
              <dt>{{ t(`paymentWalkthrough.steps.${step}.field2Label`) }}</dt>
              <dd class="lotus-tabular">
                {{
                  step === 'snowstorm'
                    ? t('paymentWalkthrough.steps.snowstorm.field2Value', { ms: snowstormObservedMs })
                    : t(`paymentWalkthrough.steps.${step}.field2Value`, PREVIEW_AMOUNTS)
                }}
              </dd>
            </div>
            <div class="panel-fact">
              <dt>{{ t(`paymentWalkthrough.steps.${step}.field3Label`) }}</dt>
              <dd class="lotus-tabular">{{ t(`paymentWalkthrough.steps.${step}.field3Value`, PREVIEW_AMOUNTS) }}</dd>
            </div>
          </dl>

          <div class="panel-actions">
            <LotusButton :href="walletUrl" external variant="secondary">
              {{ t('paymentWalkthrough.openVaseCta') }}
            </LotusButton>
            <a class="explorer-link" :href="explorerUrl" target="_blank" rel="noopener noreferrer">
              {{ t('paymentWalkthrough.explorerCta') }}
            </a>
          </div>
        </LotusCard>
      </TabsContent>
    </TabsRoot>
  </LotusCard>
</template>

<style scoped>
.walkthrough-card {
  margin: 1.75rem 0 2rem;
  gap: 1.15rem;
}

.walkthrough-top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem 1.5rem;
}

.walkthrough-intro {
  flex: 1 1 22rem;
}

.walkthrough-eyebrow {
  margin: 0 0 0.35rem;
  font-size: 0.78rem;
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--purple, #6b0080);
}

.walkthrough-intro h2 {
  border-top: 0;
  padding-top: 0;
  margin: 0 0 0.45rem;
  font-size: clamp(1.35rem, 2.2vw, 1.75rem);
  color: var(--ink, #221c25);
}

.walkthrough-lead {
  margin: 0;
  color: #4b4252;
  font-size: 0.98rem;
  line-height: 1.55;
  max-width: 56ch;
}

.walkthrough-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1rem;
}

.walkthrough-controls :deep(button:disabled) {
  opacity: 0.78;
  cursor: wait;
}

.timer-pill {
  display: grid;
  gap: 0.1rem;
  min-inline-size: 13.5rem;
  padding: 0.45rem 0.9rem;
  border-radius: 0.75rem;
  border: 1px solid #decce2;
  background: #ffffff;
}

.timer-pill.is-done {
  border-color: #b7dbc9;
  background: #eaf4ef;
}

.timer-label {
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #62586a;
}

.timer-value {
  font-size: 0.92rem;
  color: #221c25;
}

.timer-pill.is-done .timer-value {
  color: #1f513b;
}

.lotus-tabular {
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.progress-track {
  inline-size: 100%;
  block-size: 0.42rem;
  border-radius: 999px;
  background: #e4d7e7;
  overflow: hidden;
}

.progress-fill {
  block-size: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #6b0080, #2d6a4f);
  transition: width 0.08s linear;
}

.walkthrough-tabs {
  display: grid;
  gap: 0.9rem;
}

.step-tablist {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.5rem;
}

.step-tab {
  appearance: none;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  text-align: start;
  min-block-size: 2.75rem;
  padding: 0.55rem 0.8rem;
  border-radius: 0.7rem;
  border: 1px solid #d9c0e0;
  background: #ffffff;
  color: #221c25;
  font: inherit;
  font-size: 0.86rem;
  font-weight: 700;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}

.step-tab:hover {
  background: #faf6fb;
  border-color: #6b0080;
}

.step-tab[data-state="active"] {
  background: #69007f;
  border-color: #69007f;
  color: #ffffff;
}

.step-tab:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}

.step-panel {
  gap: 0.9rem;
  min-block-size: 15.5rem;
}

.panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
}

.panel-head h3 {
  margin: 0;
  font-size: 1.18rem;
  color: #221c25;
}

.panel-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.22rem 0.65rem;
  border-radius: 999px;
  background: #f6eef7;
  border: 1px solid #d9c0e0;
  color: #510063;
  font-size: 0.78rem;
  font-weight: 700;
}

.panel-summary {
  margin: 0;
  font-size: 0.96rem;
  line-height: 1.55;
  color: #4b4252;
  max-width: 66ch;
}

.panel-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 0;
  padding: 0.85rem;
  border-radius: 0.75rem;
  border: 1px solid #eae4ed;
  background: #faf6fb;
}

.panel-fact {
  display: grid;
  gap: 0.2rem;
  align-content: start;
}

.panel-fact dt {
  font-size: 0.76rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #62586a;
}

.panel-fact dd {
  margin: 0;
  font-size: 0.88rem;
  font-weight: 700;
  color: #221c25;
  overflow-wrap: anywhere;
}

.panel-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1.25rem;
  margin-top: auto;
}

.explorer-link {
  display: inline-flex;
  align-items: center;
  min-block-size: 2.75rem;
  font-size: 0.92rem;
  font-weight: 700;
}

@media (max-width: 46rem) {
  .step-tablist {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .panel-facts {
    grid-template-columns: minmax(0, 1fr);
  }

  .step-panel {
    min-block-size: 0;
  }
}

@media (max-width: 28rem) {
  .step-tablist {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
