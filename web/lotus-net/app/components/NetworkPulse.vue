<script setup lang="ts">
import { useI18n } from 'vue-i18n'

interface NetworkPulsePayload {
  live: boolean
  height: number | null
  hashrate: number | null
  blockSeconds: number | null
  transactions: number | null
  updatedAt: string | null
}

declare global {
  interface Window {
    __LOTUS_PULSE__?: Partial<NetworkPulsePayload>
  }
}

const POLL_INTERVAL_MS = 30_000
const VISIBILITY_STALE_MS = 15_000
const FETCH_TIMEOUT_MS = 3_000

const DEFAULT_PULSE: NetworkPulsePayload = {
  live: false,
  height: null,
  hashrate: null,
  blockSeconds: null,
  transactions: null,
  updatedAt: null,
}

const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

function normalizePulsePayload(data: unknown): NetworkPulsePayload | null {
  if (!data || typeof data !== 'object') return null
  const raw = data as Record<string, unknown>
  return {
    live: raw.live === true,
    height: typeof raw.height === 'number' && Number.isSafeInteger(raw.height) && raw.height >= 0
      ? raw.height
      : null,
    hashrate: positive(raw.hashrate),
    blockSeconds: positive(raw.blockSeconds),
    transactions: typeof raw.transactions === 'number' && Number.isSafeInteger(raw.transactions) && raw.transactions >= 0
      ? raw.transactions
      : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  }
}

function readSeededPulse(): NetworkPulsePayload | null {
  if (typeof window === 'undefined') return null
  return normalizePulsePayload(window.__LOTUS_PULSE__)
}

const { t, locale } = useI18n({ useScope: 'global' })
const config = useRuntimeConfig().public
const explorerUrl = computed(() => config.publicExplorer || 'https://explorer.lotus.net/')

const seededPulse = readSeededPulse()
const pulse = ref<NetworkPulsePayload>(seededPulse ?? { ...DEFAULT_PULSE })

const heightTemplate = computed(() => t('pulse.heightValue', { height: '{height}' }))

const number = (value: number, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale.value || 'en', options).format(value)
const formattedHeight = computed(() => pulse.value.height === null ? '' : number(pulse.value.height))

// The figures read as they do in the Explorer: "68.45 GH/s" and "13m 39s".
const hashrateText = computed(() => {
  const value = pulse.value.hashrate
  if (value === null) return ''
  const step = Math.min(Math.max(Math.floor(Math.log10(value) / 3), 0), 7)
  return number(value / 1000 ** step, { maximumSignificantDigits: 4 }) + ' ' + ['', 'k', 'M', 'G', 'T', 'P', 'E', 'Z'][step] + 'H/s'
})
const blockTimeText = computed(() => {
  if (pulse.value.blockSeconds === null) return ''
  const seconds = Math.round(pulse.value.blockSeconds)
  if (seconds < 3600) return (seconds >= 60 ? Math.floor(seconds / 60) + 'm ' : '') + seconds % 60 + 's'
  return Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds / 60) % 60 + 'm'
})
const metrics = computed(() => [
  { label: t('pulse.hashrateLabel'), value: hashrateText.value },
  { label: t('pulse.blockTimeLabel'), value: blockTimeText.value },
  { label: t('pulse.transactionsLabel'), value: pulse.value.transactions === null ? '' : number(pulse.value.transactions) },
])

let activeController: AbortController | null = null
let activeTimer: ReturnType<typeof setTimeout> | null = null
let pollInterval: ReturnType<typeof setInterval> | null = null
let inFlight = false
let lastUpdatedAt = seededPulse?.live && seededPulse.height !== null ? Date.now() : 0

async function fetchPulse() {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return
  if (inFlight) return

  inFlight = true
  const controller = new AbortController()
  activeController = controller
  activeTimer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  try {
    const res = await fetch('/api/network-pulse', {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) return
    const contentType = res.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
    if (contentType !== 'application/json') return

    const normalized = normalizePulsePayload(await res.json())
    if (!normalized) return

    pulse.value = normalized
    lastUpdatedAt = Date.now()
  } catch {
    // Keep what is shown; an offline preview has no figures.
  } finally {
    inFlight = false
    if (activeTimer !== null) {
      clearTimeout(activeTimer)
      activeTimer = null
    }
    if (activeController === controller) {
      activeController = null
    }
  }
}

function handleVisibilityChange() {
  if (typeof document === 'undefined') return
  if (document.visibilityState === 'visible' && Date.now() - lastUpdatedAt > VISIBILITY_STALE_MS) {
    void fetchPulse()
  }
}

onMounted(() => {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return

  const lateSeed = readSeededPulse()
  if (lateSeed && lateSeed.live && lateSeed.height !== null && !pulse.value.live) {
    pulse.value = lateSeed
    lastUpdatedAt = Date.now()
  }

  if (!pulse.value.live || pulse.value.height === null) {
    void fetchPulse()
  }

  pollInterval = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
    void fetchPulse()
  }, POLL_INTERVAL_MS)

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
})

onBeforeUnmount(() => {
  if (pollInterval !== null) {
    clearInterval(pollInterval)
    pollInterval = null
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
  if (activeTimer !== null) {
    clearTimeout(activeTimer)
    activeTimer = null
  }
  activeController?.abort()
  activeController = null
  inFlight = false
})
</script>

<template>
  <section class="network-pulse" :aria-label="t('pulse.ariaLabel')">
    <div
      class="pulse-status"
      :class="{ 'is-live': pulse.live }"
      data-pulse-status
      aria-live="polite"
    >
      <span class="pulse-dot" aria-hidden="true" />
      <span
        class="pulse-status-text"
        data-pulse-status-text
        :data-live-label="t('pulse.liveLabel')"
      >
        {{ pulse.live ? t('pulse.liveLabel') : t('pulse.fallbackLabel') }}
      </span>
    </div>

    <dl class="pulse-metrics">
      <div class="pulse-metric pulse-metric--height">
        <dt>{{ t('pulse.heightLabel') }}</dt>
        <dd
          class="lotus-tabular"
          data-pulse-height
          :data-height-template="heightTemplate"
        >
          {{ formattedHeight ? t('pulse.heightValue', { height: formattedHeight }) : t('pulse.heightFallback') }}
        </dd>
      </div>
      <div v-for="metric in metrics" :key="metric.label" class="pulse-metric">
        <dt>{{ metric.label }}</dt>
        <dd class="lotus-tabular" data-allow-mismatch="text">{{ metric.value || '–' }}</dd>
      </div>
    </dl>

    <a
      class="pulse-link"
      :href="explorerUrl"
      target="_blank"
      rel="noopener noreferrer"
    >
      {{ t('pulse.explorerLink') }}
    </a>
  </section>
</template>

<style scoped>
.network-pulse {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem 1.25rem;
  min-block-size: 3.75rem;
  margin: 0 0 clamp(1.25rem, 3vw, 2rem);
  padding: 0.75rem 1.15rem;
  border: 1px solid #e4d7e7;
  border-radius: 1rem;
  background: linear-gradient(150deg, #ffffff 30%, #faf6fb);
  box-shadow: 0 0.45rem 1.2rem -0.85rem rgba(84, 36, 78, 0.22);
}

.pulse-status {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  min-inline-size: 9.25rem;
  padding: 0.35rem 0.75rem;
  border-radius: 999px;
  border: 1px solid #d9c0e0;
  background: #f6eef7;
  color: #510063;
  font-size: 0.84rem;
  font-weight: 700;
  white-space: nowrap;
}

.pulse-status.is-live {
  border-color: #b7dbc9;
  background: #eaf4ef;
  color: #1f513b;
}

.pulse-dot {
  flex: 0 0 auto;
  inline-size: 0.5rem;
  block-size: 0.5rem;
  border-radius: 50%;
  background: #6b0080;
}

.pulse-status.is-live .pulse-dot {
  background: #2d6a4f;
  box-shadow: 0 0 0 3px rgba(45, 106, 79, 0.18);
}

.pulse-metrics {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.65rem 1.65rem;
  margin: 0;
  flex: 1 1 auto;
}

.pulse-metric {
  display: inline-flex;
  align-items: baseline;
  gap: 0.45rem;
  margin: 0;
}

.pulse-metric dt {
  font-size: 0.84rem;
  font-weight: 600;
  color: #4b4252;
  white-space: nowrap;
}

.pulse-metric dd {
  margin: 0;
  font-size: 0.94rem;
  font-weight: 800;
  color: #221c25;
  white-space: nowrap;
}

.lotus-tabular {
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}

.pulse-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 2.75rem;
  padding: 0.35rem 0.75rem;
  border-radius: 999px;
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--purple, #6b0080);
  text-decoration: none;
  white-space: nowrap;
}

.pulse-link:hover {
  background: #f6eef7;
  text-decoration: underline;
}

.pulse-link:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: 2px;
}

@media (max-width: 46rem) {
  .network-pulse {
    align-items: flex-start;
    padding: 0.85rem 1rem;
  }

  .pulse-metrics {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.65rem 1rem;
    inline-size: 100%;
  }

  .pulse-metric {
    flex-direction: column;
    gap: 0.1rem;
  }

  .pulse-metric dt {
    white-space: normal;
  }

  .pulse-link {
    padding-inline: 0.25rem;
  }
}
</style>
