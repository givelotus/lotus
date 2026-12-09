<script setup lang="ts">
import { useI18n } from 'vue-i18n'

interface NetworkPulsePayload {
  live: boolean
  height: number | null
  finalityLabel: string
  headerBytes: number
  updatedAt: string | null
}

const { t, locale } = useI18n({ useScope: 'global' })
const config = useRuntimeConfig().public
const explorerUrl = computed(() => config.publicExplorer || 'https://explorer.lotus.net/')

const pulse = ref<NetworkPulsePayload>({
  live: false,
  height: null,
  finalityLabel: '<1s',
  headerBytes: 134,
  updatedAt: null,
})

const formattedHeight = computed(() => {
  if (!pulse.value.live || pulse.value.height === null) return ''
  try {
    return new Intl.NumberFormat(locale.value || 'en').format(pulse.value.height)
  } catch {
    return String(pulse.value.height)
  }
})

let activeController: AbortController | null = null
let activeTimer: ReturnType<typeof setTimeout> | null = null

onMounted(async () => {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return
  const controller = new AbortController()
  activeController = controller
  activeTimer = setTimeout(() => controller.abort(), 3000)

  try {
    const res = await fetch('/api/network-pulse', {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) return
    const contentType = res.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
    if (contentType !== 'application/json') return

    const data = await res.json()
    if (!data || typeof data !== 'object') return

    pulse.value = {
      live: data.live === true,
      height: typeof data.height === 'number' && Number.isSafeInteger(data.height) && data.height >= 0
        ? data.height
        : null,
      finalityLabel: typeof data.finalityLabel === 'string' && data.finalityLabel.trim()
        ? data.finalityLabel.trim()
        : '<1s',
      headerBytes: typeof data.headerBytes === 'number' && Number.isSafeInteger(data.headerBytes) && data.headerBytes > 0
        ? data.headerBytes
        : 134,
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null,
    }
  } catch {
    // Preserve verified protocol fallback silently on offline/static previews.
  } finally {
    if (activeTimer !== null) {
      clearTimeout(activeTimer)
      activeTimer = null
    }
    if (activeController === controller) {
      activeController = null
    }
  }
})

onBeforeUnmount(() => {
  if (activeTimer !== null) {
    clearTimeout(activeTimer)
    activeTimer = null
  }
  activeController?.abort()
  activeController = null
})
</script>

<template>
  <section class="network-pulse" :aria-label="t('pulse.ariaLabel')">
    <div class="pulse-status" :class="{ 'is-live': pulse.live }" aria-live="polite">
      <span class="pulse-dot" aria-hidden="true" />
      <span class="pulse-status-text">
        {{ pulse.live ? t('pulse.liveLabel') : t('pulse.fallbackLabel') }}
      </span>
    </div>

    <dl class="pulse-metrics">
      <div class="pulse-metric pulse-metric--height">
        <dt>{{ t('pulse.heightLabel') }}</dt>
        <dd class="lotus-tabular">
          {{ formattedHeight ? t('pulse.heightValue', { height: formattedHeight }) : t('pulse.heightFallback') }}
        </dd>
      </div>
      <div class="pulse-metric">
        <dt>{{ t('pulse.finalityLabel') }}</dt>
        <dd class="lotus-tabular">{{ pulse.finalityLabel || t('pulse.finalityValue') }}</dd>
      </div>
      <div class="pulse-metric">
        <dt>{{ t('pulse.headerLabel') }}</dt>
        <dd class="lotus-tabular">{{ t('pulse.headerValue', { bytes: pulse.headerBytes }) }}</dd>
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

.pulse-metric--height {
  min-inline-size: 11.5rem;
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

  .pulse-metric--height {
    min-inline-size: 0;
  }

  .pulse-link {
    padding-inline: 0.25rem;
  }
}
</style>
