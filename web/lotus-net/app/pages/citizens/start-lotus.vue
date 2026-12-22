<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGenesisMiner, type CandidateSort } from '../../composables/useGenesisMiner'

const { t, locale } = useI18n({ useScope: 'global' })

useHead({
  title: () => t('genesisPage.metaTitle'),
  meta: [
    { name: 'description', content: () => t('genesisPage.metaDescription') },
    { name: 'robots', content: 'noindex' },
  ],
})

const {
  loading,
  signedIn,
  job,
  account,
  best,
  leaderboard,
  totals,
  candidates,
  candidatesTotal,
  candidatesSort,
  candidatesQuery,
  candidatesLoading,
  candidatesLoadingMore,
  candidatesHasMore,
  candidatesError,
  running,
  pausedByTab,
  pauseWhenHidden,
  intensity,
  mode,
  speed,
  accountBestId,
  displayAccountHashes,
  displayAccountShares,
  statusCode,
  errorKey,
  remainingMs,
  isJobOpen,
  isJobClosed,
  startMining,
  stopMining,
  setIntensity,
  refreshCandidates,
  loadMoreCandidates,
  setCandidatesSort,
  setCandidatesQuery,
} = useGenesisMiner()

const statusBadgeVariant = computed(() => {
  if (statusCode.value === 'mining') return 'success'
  if (statusCode.value === 'paused_tab' || statusCode.value === 'reconnecting') return 'warning'
  if (statusCode.value === 'error') return 'danger'
  if (statusCode.value === 'closed') return 'info'
  return 'neutral'
})

const statusLabel = computed(() => {
  switch (statusCode.value) {
    case 'starting': return t('genesisPage.status.starting')
    case 'mining': return t('genesisPage.status.running')
    case 'paused_tab': return t('genesisPage.status.pausedTab')
    case 'reconnecting': return t('genesisPage.status.reconnecting')
    case 'closed': return t('genesisPage.status.closed')
    case 'waiting': return t('genesisPage.status.waiting')
    case 'error': return t('genesisPage.status.error')
    default: return t('genesisPage.status.ready')
  }
})

const modeLabel = computed(() => {
  if (mode.value === 'gpu') return t('genesisPage.mode.gpu')
  if (mode.value === 'cpu') return t('genesisPage.mode.cpu')
  return t('genesisPage.mode.idle')
})

const countdownParts = computed(() => {
  const totalSec = Math.floor(remainingMs.value / 1000)
  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  return { days, hours, minutes, seconds }
})

const countdownText = computed(() => {
  if (!job.value) return t('genesisPage.countdown.notScheduled')
  if (isJobClosed.value) return t('genesisPage.countdown.ended')
  const { days, hours, minutes, seconds } = countdownParts.value
  const pad = (n: number) => String(n).padStart(2, '0')
  if (days > 0) {
    return t('genesisPage.countdown.daysFormat', {
      days,
      hours: pad(hours),
      minutes: pad(minutes),
      seconds: pad(seconds),
    })
  }
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
})

function formatCompactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  try {
    return new Intl.NumberFormat(locale.value || 'en', {
      notation: value >= 10_000 ? 'compact' : 'standard',
      maximumFractionDigits: value >= 10_000 ? 1 : 0,
    }).format(value)
  } catch {
    return String(Math.round(value))
  }
}

function formatInteger(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  try {
    return new Intl.NumberFormat(locale.value || 'en').format(Math.round(value))
  } catch {
    return String(Math.round(value))
  }
}

function toDisplayHashHex(id: string | null | undefined): string {
  if (!id) return ''
  const clean = id.trim()
  if (clean.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(clean)) return clean
  let out = ''
  for (let i = clean.length - 2; i >= 0; i -= 2) {
    out += clean.slice(i, i + 2)
  }
  return out.toLowerCase()
}

function formatResultId(id: string | null | undefined): string {
  if (!id) return t('genesisPage.metrics.noneYet')
  const display = toDisplayHashHex(id)
  if (display.length <= 16) return display
  return `${display.slice(0, 14)}…`
}

function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  try {
    return new Intl.DateTimeFormat(locale.value || 'en', {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date)
  } catch {
    return date.toLocaleString()
  }
}

const errorMessage = computed(() => {
  if (!errorKey.value) return ''
  if (errorKey.value === 'workerFailed') return t('genesisPage.errors.workerFailed')
  return t('genesisPage.errors.startFailed')
})

const winningBestId = computed(() => job.value?.chosen_id || best.value?.block_id || null)

const searchInput = ref('')
const copiedBlockId = ref<string | null>(null)
const scrollContainerRef = ref<HTMLElement | null>(null)
const scrollSentinelRef = ref<HTMLElement | null>(null)
let copyTimer: ReturnType<typeof setTimeout> | null = null
let searchDebounceTimer: ReturnType<typeof setTimeout> | null = null
let candidatesObserver: IntersectionObserver | null = null

const VALID_HEX_SEARCH_RE = /^(?:0[xX])?[0-9a-fA-F]+$/

function parseCandidateSearchHex(raw: string): { valid: boolean; normalized: string } {
  const compact = raw.trim().replace(/\s+/g, '')
  if (!compact) return { valid: true, normalized: '' }
  if (!VALID_HEX_SEARCH_RE.test(compact)) return { valid: false, normalized: '' }
  return {
    valid: true,
    normalized: compact.replace(/^0[xX]/, '').slice(0, 64).toLowerCase(),
  }
}

const parsedCandidateSearch = computed(() => parseCandidateSearchHex(searchInput.value))
const hasInvalidHexChars = computed(() => !parsedCandidateSearch.value.valid)
const displayedCandidates = computed(() =>
  hasInvalidHexChars.value ? [] : candidates.value,
)
const emptyCandidatesLabel = computed(() => {
  if (hasInvalidHexChars.value) {
    return t('genesisPage.candidates.emptySearch', { query: searchInput.value.trim() })
  }
  if (candidatesQuery.value) {
    return t('genesisPage.candidates.emptySearch', { query: candidatesQuery.value })
  }
  return t('genesisPage.candidates.empty')
})

function cancelSearchDebounce() {
  if (searchDebounceTimer) {
    clearTimeout(searchDebounceTimer)
    searchDebounceTimer = null
  }
}

function teardownCandidatesObserver() {
  if (candidatesObserver) {
    candidatesObserver.disconnect()
    candidatesObserver = null
  }
}

function resetCandidatesScroll() {
  if (scrollContainerRef.value) {
    scrollContainerRef.value.scrollTop = 0
  }
}

watch(searchInput, (val) => {
  cancelSearchDebounce()
  const parsed = parseCandidateSearchHex(val)
  if (!parsed.valid) return
  if (parsed.normalized === candidatesQuery.value) return
  searchDebounceTimer = setTimeout(() => {
    searchDebounceTimer = null
    resetCandidatesScroll()
    setCandidatesQuery(parsed.normalized)
  }, 300)
})

watch(
  [scrollContainerRef, scrollSentinelRef, candidatesHasMore, hasInvalidHexChars],
  ([container, sentinel, hasMore, invalidSearch]) => {
    teardownCandidatesObserver()
    if (typeof IntersectionObserver === 'undefined') return
    if (!container || !sentinel || !hasMore || invalidSearch) return
    candidatesObserver = new IntersectionObserver(
      (entries) => {
        if (
          entries.some((entry) => entry.isIntersecting) &&
          candidatesHasMore.value &&
          !hasInvalidHexChars.value &&
          !candidatesLoading.value &&
          !candidatesLoadingMore.value
        ) {
          void loadMoreCandidates()
        }
      },
      {
        root: container,
        rootMargin: '200px',
      },
    )
    candidatesObserver.observe(sentinel)
  },
  { flush: 'post' },
)

function formatCandidateId(id: string): string {
  if (!id) return ''
  if (id.length <= 24) return id
  return `${id.slice(0, 18)}…${id.slice(-6)}`
}

function handleIntensityInput(event: Event) {
  const target = event.target as HTMLInputElement | null
  if (!target) return
  setIntensity(Number(target.value))
}

function handleSortChange(nextSort: CandidateSort) {
  if (candidatesSort.value === nextSort) return
  resetCandidatesScroll()
  setCandidatesSort(nextSort)
}

function toggleColumnSort(column: 'rank' | 'finder' | 'time') {
  if (column === 'rank') {
    handleSortChange(candidatesSort.value === 'best' ? 'worst' : 'best')
    return
  }
  if (column === 'finder') {
    handleSortChange(candidatesSort.value === 'finder_asc' ? 'finder_desc' : 'finder_asc')
    return
  }
  handleSortChange(candidatesSort.value === 'recent' ? 'oldest' : 'recent')
}

const isRankSortActive = computed(() => candidatesSort.value === 'best' || candidatesSort.value === 'worst')
const isFinderSortActive = computed(() => candidatesSort.value === 'finder_asc' || candidatesSort.value === 'finder_desc')
const isTimeSortActive = computed(() => candidatesSort.value === 'recent' || candidatesSort.value === 'oldest')

const rankAriaSort = computed<'ascending' | 'descending' | 'none'>(() => {
  if (candidatesSort.value === 'best') return 'ascending'
  if (candidatesSort.value === 'worst') return 'descending'
  return 'none'
})

const finderAriaSort = computed<'ascending' | 'descending' | 'none'>(() => {
  if (candidatesSort.value === 'finder_asc') return 'ascending'
  if (candidatesSort.value === 'finder_desc') return 'descending'
  return 'none'
})

const timeAriaSort = computed<'ascending' | 'descending' | 'none'>(() => {
  if (candidatesSort.value === 'recent') return 'descending'
  if (candidatesSort.value === 'oldest') return 'ascending'
  return 'none'
})

const rankSortIndicator = computed(() => {
  if (candidatesSort.value === 'best') return '↑'
  if (candidatesSort.value === 'worst') return '↓'
  return '↕'
})

const finderSortIndicator = computed(() => {
  if (candidatesSort.value === 'finder_asc') return '↑'
  if (candidatesSort.value === 'finder_desc') return '↓'
  return '↕'
})

const timeSortIndicator = computed(() => {
  if (candidatesSort.value === 'recent') return '↓'
  if (candidatesSort.value === 'oldest') return '↑'
  return '↕'
})

function handleRefreshCandidates() {
  resetCandidatesScroll()
  void refreshCandidates({ resetOffset: true })
}

function submitCandidateSearch() {
  cancelSearchDebounce()
  const parsed = parseCandidateSearchHex(searchInput.value)
  if (!parsed.valid) return
  searchInput.value = parsed.normalized
  resetCandidatesScroll()
  setCandidatesQuery(parsed.normalized)
}

function clearCandidateSearch() {
  cancelSearchDebounce()
  searchInput.value = ''
  resetCandidatesScroll()
  setCandidatesQuery('')
}

async function copyBlockId(id: string) {
  if (!id || typeof navigator === 'undefined' || !navigator.clipboard) return
  try {
    await navigator.clipboard.writeText(id)
    copiedBlockId.value = id
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      if (copiedBlockId.value === id) copiedBlockId.value = null
    }, 2000)
  } catch {
    // Ignore clipboard permission errors.
  }
}

onBeforeUnmount(() => {
  if (copyTimer) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
  cancelSearchDebounce()
  teardownCandidatesObserver()
})
</script>

<template>
  <main id="content" tabindex="-1" class="gl-page">
    <div class="gl-wrap">
      <nav class="gl-breadcrumb" :aria-label="t('genesisPage.backAria')">
        <NuxtLink to="/citizens/" class="gl-back-link">
          <span aria-hidden="true">←</span>
          {{ t('genesisPage.backToCitizens') }}
        </NuxtLink>
      </nav>

      <header class="gl-hero">
        <div class="gl-hero-badges">
          <LotusBadge variant="accent">{{ t('genesisPage.eyebrow') }}</LotusBadge>
          <LotusBadge v-if="!loading" :variant="statusBadgeVariant" dot>
            {{ statusLabel }}
          </LotusBadge>
        </div>
        <h1 class="gl-title">{{ t('genesisPage.title') }}</h1>
        <p class="gl-lead">{{ t('genesisPage.subtitle') }}</p>
      </header>

      <div v-if="loading" class="gl-loading" role="status">
        <p class="gl-loading-label">{{ t('genesisPage.loading') }}</p>
        <div class="gl-skeleton-grid" aria-hidden="true">
          <div class="gl-skeleton-card" />
          <div class="gl-skeleton-card" />
          <div class="gl-skeleton-card" />
        </div>
        <div class="gl-skeleton-panel gl-skeleton-panel--md" aria-hidden="true" />
        <div class="gl-skeleton-panel gl-skeleton-panel--lg" aria-hidden="true" />
        <div class="gl-skeleton-panel gl-skeleton-panel--xl" aria-hidden="true" />
      </div>

      <template v-else>
        <!-- Countdown & overall summary -->
        <section class="gl-summary-grid" :aria-label="t('genesisPage.summaryAria')">
          <LotusCard as="div" padding="md" variant="subtle">
            <span class="gl-stat-label">{{ t('genesisPage.countdown.label') }}</span>
            <strong class="gl-stat-value gl-mono">{{ countdownText }}</strong>
            <span v-if="job?.closes_at && isJobOpen" class="gl-stat-sub">
              {{ t('genesisPage.countdown.closesAt', { time: formatTimestamp(job.closes_at) }) }}
            </span>
          </LotusCard>

          <LotusCard as="div" padding="md">
            <span class="gl-stat-label">{{ t('genesisPage.best.overallLabel') }}</span>
            <strong class="gl-stat-value gl-mono" :title="toDisplayHashHex(winningBestId) || undefined">
              {{ formatResultId(winningBestId) }}
            </strong>
            <span v-if="best?.display_name" class="gl-stat-sub">
              {{ t('genesisPage.best.foundBy', { name: best.display_name }) }}
            </span>
            <span v-else class="gl-stat-sub">{{ t('genesisPage.best.waitingForFirst') }}</span>
          </LotusCard>

          <LotusCard as="div" padding="md">
            <span class="gl-stat-label">{{ t('genesisPage.community.contributorsLabel') }}</span>
            <strong class="gl-stat-value">{{ formatInteger(totals.contributor_count) }}</strong>
            <span class="gl-stat-sub">
              {{ t('genesisPage.community.totalContributions', { count: formatInteger(totals.total_shares) }) }}
            </span>
          </LotusCard>
        </section>

        <!-- Waiting for launch (no active job yet) -->
        <LotusCard v-if="!job" as="section" padding="lg" class="gl-panel">
          <h2 class="gl-section-title">{{ t('genesisPage.waiting.title') }}</h2>
          <p class="gl-copy">{{ t('genesisPage.waiting.body') }}</p>
          <div v-if="!signedIn" class="gl-actions">
            <LotusButton href="/citizens/" variant="primary">{{ t('genesisPage.auth.createAccount') }}</LotusButton>
            <LotusButton href="/citizens/?signin=1" variant="secondary">{{ t('genesisPage.auth.signIn') }}</LotusButton>
          </div>
        </LotusCard>

        <!-- Closed / Final Result -->
        <LotusCard v-else-if="isJobClosed" as="section" padding="lg" variant="subtle" class="gl-panel">
          <h2 class="gl-section-title">{{ t('genesisPage.closed.title') }}</h2>
          <p class="gl-copy">{{ t('genesisPage.closed.body') }}</p>
          <div v-if="winningBestId" class="gl-final-box">
            <div>
              <span class="gl-stat-label">{{ t('genesisPage.closed.winningResult') }}</span>
              <code class="gl-final-id">{{ toDisplayHashHex(winningBestId) }}</code>
            </div>
            <p v-if="best?.display_name" class="gl-final-finder">
              {{ t('genesisPage.closed.foundBy', { name: best.display_name }) }}
            </p>
          </div>
        </LotusCard>

        <!-- Open job: Signed-out prompt -->
        <LotusCard v-else-if="!signedIn" as="section" padding="lg" class="gl-panel">
          <h2 class="gl-section-title">{{ t('genesisPage.auth.title') }}</h2>
          <p class="gl-copy">{{ t('genesisPage.auth.body') }}</p>
          <div class="gl-actions">
            <LotusButton href="/citizens/?signin=1" variant="primary">{{ t('genesisPage.auth.signIn') }}</LotusButton>
            <LotusButton href="/citizens/" variant="secondary">{{ t('genesisPage.auth.createAccount') }}</LotusButton>
          </div>
        </LotusCard>

        <!-- Open job: Signed-in mining controls & live metrics -->
        <LotusCard v-else as="section" padding="lg" class="gl-panel">
          <div class="gl-panel-head">
            <div>
              <h2 class="gl-section-title">{{ t('genesisPage.controls.title') }}</h2>
              <p v-if="account?.display_name" class="gl-signed-as">
                {{ t('genesisPage.controls.signedInAs', { name: account.display_name }) }}
              </p>
            </div>
            <LotusBadge :variant="mode === 'gpu' ? 'accent' : 'neutral'">
              {{ modeLabel }}
            </LotusBadge>
          </div>

          <UiAlert v-if="errorMessage" tone="danger" class="gl-alert">
            {{ errorMessage }}
          </UiAlert>
          <UiAlert v-else-if="pausedByTab" tone="warning" class="gl-alert">
            {{ t('genesisPage.controls.pausedNotice') }}
          </UiAlert>

          <div class="gl-actions">
            <LotusButton
              v-if="!running"
              variant="primary"
              @click="startMining"
            >
              {{ t('genesisPage.controls.start') }}
            </LotusButton>
            <LotusButton
              v-else
              variant="secondary"
              @click="stopMining('idle')"
            >
              {{ t('genesisPage.controls.stop') }}
            </LotusButton>
          </div>

          <div class="gl-intensity-row">
            <div class="gl-intensity-head">
              <label for="genesis-mining-intensity" class="gl-intensity-label">
                {{ t('genesisPage.controls.intensityLabel') }}
              </label>
              <span class="gl-intensity-value">
                {{ t('genesisPage.controls.intensityValue', { value: intensity }) }}
              </span>
            </div>
            <input
              id="genesis-mining-intensity"
              type="range"
              min="10"
              max="100"
              step="5"
              :value="intensity"
              :aria-valuetext="t('genesisPage.controls.intensityValueText', { value: intensity })"
              class="gl-intensity-slider"
              @input="handleIntensityInput"
            />
            <p class="gl-intensity-desc">
              {{ t('genesisPage.controls.intensityDesc') }}
            </p>
          </div>

          <div class="gl-toggle-row">
            <LotusSwitch
              v-model="pauseWhenHidden"
              :label="t('genesisPage.controls.pauseHiddenLabel')"
              :description="t('genesisPage.controls.pauseHiddenDesc')"
            />
          </div>

          <div class="gl-metrics-grid">
            <div class="gl-metric">
              <span class="gl-stat-label">{{ t('genesisPage.metrics.deviceSpeed') }}</span>
              <strong class="gl-metric-value">
                {{ speed > 0 ? t('genesisPage.metrics.speedValue', { rate: formatCompactCount(speed) }) : t('genesisPage.metrics.stopped') }}
              </strong>
            </div>

            <div class="gl-metric">
              <span class="gl-stat-label">{{ t('genesisPage.metrics.yourWork') }}</span>
              <strong class="gl-metric-value">
                {{ t('genesisPage.metrics.workValue', { count: formatCompactCount(displayAccountHashes) }) }}
              </strong>
            </div>

            <div class="gl-metric">
              <span class="gl-stat-label">{{ t('genesisPage.metrics.yourContributions') }}</span>
              <strong class="gl-metric-value">{{ formatInteger(displayAccountShares) }}</strong>
            </div>

            <div class="gl-metric">
              <span class="gl-stat-label">{{ t('genesisPage.metrics.yourBest') }}</span>
              <strong class="gl-metric-value gl-mono" :title="toDisplayHashHex(accountBestId) || undefined">
                {{ formatResultId(accountBestId) }}
              </strong>
            </div>
          </div>
        </LotusCard>

        <!-- How it works (plain English) -->
        <LotusCard as="section" padding="lg" class="gl-panel">
          <h2 class="gl-section-title">{{ t('genesisPage.howItWorks.title') }}</h2>
          <p class="gl-copy">{{ t('genesisPage.howItWorks.body') }}</p>
        </LotusCard>

        <!-- Public Leaderboard -->
        <LotusCard as="section" padding="lg" class="gl-panel gl-leaderboard-panel">
          <div class="gl-panel-head">
            <h2 class="gl-section-title">{{ t('genesisPage.leaderboard.title') }}</h2>
            <span v-if="totals.total_hashes > 0" class="gl-stat-sub">
              {{ t('genesisPage.leaderboard.totalWork', { count: formatCompactCount(totals.total_hashes) }) }}
            </span>
          </div>

          <div class="gl-leaderboard-body">
            <p v-if="leaderboard.length === 0" class="gl-empty">
              {{ t('genesisPage.leaderboard.empty') }}
            </p>

            <div v-else class="gl-table-wrap">
              <table class="gl-table">
                <thead>
                  <tr>
                    <th scope="col">{{ t('genesisPage.leaderboard.colRank') }}</th>
                    <th scope="col">{{ t('genesisPage.leaderboard.colCitizen') }}</th>
                    <th scope="col" class="gl-num">{{ t('genesisPage.leaderboard.colContributions') }}</th>
                    <th scope="col" class="gl-num">{{ t('genesisPage.leaderboard.colWork') }}</th>
                    <th scope="col" class="gl-num">{{ t('genesisPage.leaderboard.colBest') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="entry in leaderboard" :key="`${entry.rank}-${entry.display_name}`">
                    <td class="gl-rank">#{{ entry.rank }}</td>
                    <td class="gl-citizen">{{ entry.display_name }}</td>
                    <td class="gl-num">{{ formatInteger(entry.shares) }}</td>
                    <td class="gl-num">{{ formatCompactCount(entry.hashes_reported) }}</td>
                    <td class="gl-num gl-mono" :title="toDisplayHashHex(entry.best_id) || undefined">
                      {{ formatResultId(entry.best_id) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </LotusCard>

        <!-- Found Candidates (public, whenever a job exists) -->
        <LotusCard v-if="job" as="section" padding="lg" class="gl-panel gl-candidates-panel">
          <div class="gl-panel-head">
            <div class="gl-panel-head-text">
              <div class="gl-candidates-heading">
                <h2 class="gl-section-title">{{ t('genesisPage.candidates.title') }}</h2>
                <LotusBadge v-if="!candidatesLoading || candidatesTotal > 0" variant="neutral" size="sm">
                  {{ formatInteger(candidatesTotal) }}
                </LotusBadge>
              </div>
              <p class="gl-signed-as">{{ t('genesisPage.candidates.subtitle') }}</p>
            </div>
            <LotusButton
              size="sm"
              variant="outline"
              :loading="candidatesLoading"
              @click="handleRefreshCandidates"
            >
              {{ t('genesisPage.candidates.refresh') }}
            </LotusButton>
          </div>

          <div class="gl-candidates-controls">
            <div class="gl-candidates-toolbar">
              <div class="gl-sort-group" role="group" :aria-label="t('genesisPage.candidates.sortAria')">
                <LotusButton
                  size="sm"
                  :variant="candidatesSort === 'best' ? 'primary' : 'secondary'"
                  :aria-pressed="candidatesSort === 'best'"
                  @click="handleSortChange('best')"
                >
                  {{ t('genesisPage.candidates.sortBest') }}
                </LotusButton>
                <LotusButton
                  size="sm"
                  :variant="candidatesSort === 'recent' ? 'primary' : 'secondary'"
                  :aria-pressed="candidatesSort === 'recent'"
                  @click="handleSortChange('recent')"
                >
                  {{ t('genesisPage.candidates.sortRecent') }}
                </LotusButton>
              </div>

              <form class="gl-candidates-search" @submit.prevent="submitCandidateSearch">
                <label class="gl-sr-only" for="genesis-candidate-search">
                  {{ t('genesisPage.candidates.searchLabel') }}
                </label>
                <input
                  id="genesis-candidate-search"
                  v-model="searchInput"
                  type="search"
                  inputmode="text"
                  autocomplete="off"
                  spellcheck="false"
                  maxlength="64"
                  class="gl-search-input gl-mono"
                  :aria-invalid="hasInvalidHexChars ? 'true' : undefined"
                  :aria-describedby="hasInvalidHexChars ? 'genesis-candidate-search-hint' : undefined"
                  :placeholder="t('genesisPage.candidates.searchPlaceholder')"
                />
                <LotusButton type="submit" size="sm" variant="secondary">
                  {{ t('genesisPage.candidates.searchSubmit') }}
                </LotusButton>
                <LotusButton
                  type="button"
                  size="sm"
                  variant="ghost"
                  class="gl-search-clear-btn"
                  :class="{ 'is-hidden': !(searchInput || candidatesQuery) }"
                  :disabled="!(searchInput || candidatesQuery)"
                  :tabindex="!(searchInput || candidatesQuery) ? -1 : undefined"
                  :aria-hidden="!(searchInput || candidatesQuery) ? 'true' : undefined"
                  @click="clearCandidateSearch"
                >
                  {{ t('genesisPage.candidates.searchClear') }}
                </LotusButton>
              </form>
            </div>

            <p
              id="genesis-candidate-search-hint"
              class="gl-search-hint"
              :class="{ 'is-visible': hasInvalidHexChars }"
              :aria-hidden="!hasInvalidHexChars ? 'true' : undefined"
            >
              {{ t('genesisPage.candidates.searchHint') }}
            </p>
          </div>

          <div class="gl-candidates-body">
            <UiAlert v-if="candidatesError" tone="warning" class="gl-alert">
              {{ t('genesisPage.candidates.loadError') }}
            </UiAlert>

            <p v-else-if="candidatesLoading && candidates.length === 0 && !candidatesQuery && !hasInvalidHexChars" class="gl-empty" role="status">
              {{ t('genesisPage.candidates.loading') }}
            </p>

            <div v-else ref="scrollContainerRef" class="gl-candidates-scroll">
            <table class="gl-table gl-candidates-table">
              <thead>
                <tr>
                  <th scope="col" :aria-sort="rankAriaSort">
                    <button
                      type="button"
                      class="gl-th-sort"
                      :class="{ 'gl-th-sort--active': isRankSortActive }"
                      @click="toggleColumnSort('rank')"
                    >
                      <span>{{ t('genesisPage.candidates.colRank') }}</span>
                      <span
                        class="gl-sort-indicator"
                        :class="{ 'gl-sort-indicator--inactive': !isRankSortActive }"
                        aria-hidden="true"
                      >{{ rankSortIndicator }}</span>
                    </button>
                  </th>
                  <th scope="col" :aria-sort="rankAriaSort">
                    <button
                      type="button"
                      class="gl-th-sort"
                      :class="{ 'gl-th-sort--active': isRankSortActive }"
                      @click="toggleColumnSort('rank')"
                    >
                      <span>{{ t('genesisPage.candidates.colBlockId') }}</span>
                      <span
                        class="gl-sort-indicator"
                        :class="{ 'gl-sort-indicator--inactive': !isRankSortActive }"
                        aria-hidden="true"
                      >{{ rankSortIndicator }}</span>
                    </button>
                  </th>
                  <th scope="col" :aria-sort="finderAriaSort">
                    <button
                      type="button"
                      class="gl-th-sort"
                      :class="{ 'gl-th-sort--active': isFinderSortActive }"
                      @click="toggleColumnSort('finder')"
                    >
                      <span>{{ t('genesisPage.candidates.colFinder') }}</span>
                      <span
                        class="gl-sort-indicator"
                        :class="{ 'gl-sort-indicator--inactive': !isFinderSortActive }"
                        aria-hidden="true"
                      >{{ finderSortIndicator }}</span>
                    </button>
                  </th>
                  <th scope="col" class="gl-num" :aria-sort="timeAriaSort">
                    <button
                      type="button"
                      class="gl-th-sort gl-th-sort--num"
                      :class="{ 'gl-th-sort--active': isTimeSortActive }"
                      @click="toggleColumnSort('time')"
                    >
                      <span>{{ t('genesisPage.candidates.colTime') }}</span>
                      <span
                        class="gl-sort-indicator"
                        :class="{ 'gl-sort-indicator--inactive': !isTimeSortActive }"
                        aria-hidden="true"
                      >{{ timeSortIndicator }}</span>
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="displayedCandidates.length === 0">
                  <td colspan="4" class="gl-empty-cell">
                    {{ emptyCandidatesLabel }}
                  </td>
                </tr>
                <tr
                  v-for="candidate in displayedCandidates"
                  :key="candidate.block_id"
                >
                  <td class="gl-rank">#{{ candidate.rank }}</td>
                  <td>
                    <div class="gl-candidate-id-cell">
                      <button
                        type="button"
                        class="gl-id-copy gl-mono"
                        :title="candidate.block_id_display"
                        :aria-label="t('genesisPage.candidates.copyAria', { id: candidate.block_id_display })"
                        @click="copyBlockId(candidate.block_id_display)"
                      >
                        {{ formatCandidateId(candidate.block_id_display) }}
                      </button>
                      <LotusBadge variant="accent" size="sm">
                        {{ t('genesisPage.candidates.zeroBits', { count: candidate.leading_zero_bits }) }}
                      </LotusBadge>
                      <LotusBadge
                        v-if="copiedBlockId === candidate.block_id_display"
                        variant="success"
                        size="sm"
                      >
                        {{ t('genesisPage.candidates.copied') }}
                      </LotusBadge>
                    </div>
                  </td>
                  <td class="gl-citizen">{{ candidate.display_name }}</td>
                  <td class="gl-num gl-time">{{ formatTimestamp(candidate.submitted_at) }}</td>
                </tr>
              </tbody>
            </table>
            <div
              v-if="candidatesHasMore && !hasInvalidHexChars"
              ref="scrollSentinelRef"
              class="gl-scroll-sentinel"
              aria-hidden="true"
            />
          </div>

          <div v-if="candidatesTotal > 0 || candidates.length > 0" class="gl-candidates-footer">
            <span class="gl-stat-sub gl-footer-count">
              {{
                t('genesisPage.candidates.showingLoaded', {
                  count: formatInteger(displayedCandidates.length),
                  total: formatInteger(hasInvalidHexChars ? 0 : candidatesTotal),
                })
              }}
            </span>
            <div class="gl-footer-actions">
              <span v-if="candidatesLoadingMore && !hasInvalidHexChars" class="gl-stat-sub gl-loading-more" role="status">
                {{ t('genesisPage.candidates.loadingMore') }}
              </span>
              <LotusButton
                v-else-if="candidatesHasMore && !hasInvalidHexChars"
                size="sm"
                variant="secondary"
                @click="loadMoreCandidates"
              >
                {{ t('genesisPage.candidates.loadMore') }}
              </LotusButton>
              <span v-else class="gl-stat-sub gl-all-loaded">
                {{ t('genesisPage.candidates.allLoaded') }}
              </span>
            </div>
          </div>
          </div>
        </LotusCard>
      </template>
    </div>
  </main>
</template>

<style scoped>
.gl-page {
  max-width: 56rem;
  min-height: calc(100vh - 4.25rem);
  min-block-size: max(56rem, calc(100svh - 4.25rem));
  margin: 0 auto;
  padding: clamp(1.25rem, 3.5vw, 2.5rem) 1.1rem 4rem;
  box-sizing: border-box;
}

.gl-wrap {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.25rem;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-wrap > * {
  min-width: 0;
  max-width: 100%;
}

.gl-breadcrumb {
  display: flex;
  align-items: center;
}

.gl-page :deep(.lotus-btn) {
  min-block-size: 44px;
  min-inline-size: 44px;
}

.gl-back-link {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding-block: 0.25rem;
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--purple, #6b0080);
  text-decoration: none;
  box-sizing: border-box;
}

.gl-back-link:hover {
  text-decoration: underline;
}

.gl-hero {
  display: grid;
  gap: 0.75rem;
  padding-bottom: 0.5rem;
}

.gl-hero-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  min-block-size: 1.6rem;
}

.gl-title {
  margin: 0;
  letter-spacing: -0.01em;
  word-spacing: normal;
  font-size: clamp(1.75rem, 4vw, 2.4rem);
  line-height: 1.15;
  color: #1f1426;
}

.gl-lead {
  margin: 0;
  font-size: 1.05rem;
  line-height: 1.55;
  color: #4a3b56;
  max-width: 44rem;
}

.gl-loading {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 1.25rem;
  min-block-size: max(46rem, calc(100svh - 15rem));
  color: #5c4d66;
}

.gl-loading-label {
  margin: 0;
  font-size: 0.95rem;
  color: #5c4d66;
}

.gl-skeleton-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: 0.9rem;
}

.gl-skeleton-card,
.gl-skeleton-panel {
  border-radius: 1rem;
  border: 1px solid #eadfeb;
  background: linear-gradient(160deg, #faf6fc 20%, #f3ebf6 80%);
}

.gl-skeleton-card {
  min-block-size: 6.25rem;
}

.gl-skeleton-panel--md {
  min-block-size: 10.5rem;
}

.gl-skeleton-panel--lg {
  min-block-size: 15rem;
}

.gl-skeleton-panel--xl {
  min-block-size: 28rem;
}

.gl-leaderboard-body {
  min-block-size: 12rem;
}

.gl-candidates-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 1rem;
  min-block-size: 28rem;
  min-width: 0;
}

.gl-summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: 0.9rem;
}

.gl-stat-label {
  display: block;
  font-size: 0.78rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #63536e;
  margin-bottom: 0.25rem;
}

.gl-stat-value {
  display: block;
  font-size: 1.35rem;
  font-weight: 800;
  color: #1f1426;
  line-height: 1.25;
}

.gl-stat-sub {
  display: block;
  margin-top: 0.25rem;
  font-size: 0.82rem;
  color: #5d4d68;
}

.gl-panel {
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-panel :deep(.lotus-card__body) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-panel :deep(.lotus-card__body) > * {
  min-width: 0;
  max-width: 100%;
}

.gl-summary-grid :deep(.lotus-card__body) {
  display: grid;
  gap: 0.2rem;
  align-content: start;
}

.gl-actions {
  margin-top: 0.25rem;
}

.gl-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-panel-head-text {
  min-width: 0;
  flex: 1 1 14rem;
}

.gl-candidates-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

.gl-section-title {
  margin: 0;
  letter-spacing: -0.005em;
  word-spacing: normal;
  font-size: 1.2rem;
  color: #1f1426;
}

.gl-signed-as {
  margin: 0.2rem 0 0;
  font-size: 0.88rem;
  color: #5d4d68;
}

.gl-copy {
  margin: 0;
  font-size: 0.96rem;
  line-height: 1.55;
  color: #3d2f47;
}

.gl-alert {
  margin: 0;
}

.gl-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem;
}

.gl-intensity-row {
  display: grid;
  gap: 0.35rem;
  padding-top: 0.75rem;
  border-top: 1px solid #eadfeb;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-intensity-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  min-width: 0;
  max-width: 100%;
}

.gl-intensity-label {
  font-size: 0.94rem;
  font-weight: 700;
  color: #1f1426;
}

.gl-intensity-value {
  font-size: 0.92rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
  color: var(--purple, #6b0080);
}

.gl-intensity-slider {
  inline-size: 100%;
  max-width: 100%;
  min-block-size: 44px;
  margin: 0;
  accent-color: var(--purple, #6b0080);
  cursor: pointer;
}

.gl-intensity-desc {
  margin: 0;
  font-size: 0.84rem;
  line-height: 1.45;
  color: #5d4d68;
}

.gl-toggle-row {
  padding-top: 0.45rem;
  border-top: 1px solid #eadfeb;
}

.gl-toggle-row :deep(.lotus-switch-row) {
  align-items: center;
}

.gl-toggle-row :deep(.lotus-switch) {
  box-sizing: border-box;
  width: 3.75rem;
  height: 2.75rem;
  padding: 0 0.25rem;
  margin: -0.5rem 0 -0.5rem -0.5rem;
  border: 8px solid transparent;
  background-clip: padding-box;
  box-shadow: inset 0 0 0 1px var(--lotus-border-strong, #beb2c4);
}

.gl-toggle-row :deep(.lotus-switch[data-state="checked"]) {
  box-shadow: none;
}

.gl-toggle-row :deep(.lotus-switch__thumb) {
  width: 1.25rem;
  height: 1.25rem;
}

.gl-toggle-row :deep(.lotus-switch[data-state="checked"] .lotus-switch__thumb) {
  transform: translateX(1rem);
}

.gl-toggle-row :deep(.lotus-switch__label) {
  display: inline-flex;
  align-items: center;
  min-block-size: 28px;
}

.gl-metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.85rem;
  padding-top: 0.5rem;
  border-top: 1px solid #eadfeb;
}

.gl-metric {
  padding: 0.75rem 0.9rem;
  border-radius: 0.75rem;
  background: #faf6fc;
  border: 1px solid #e6d8eb;
}

.gl-metric-value {
  display: block;
  font-size: 1.1rem;
  font-weight: 800;
  color: #24162c;
}

.gl-final-box {
  padding: 0.9rem 1rem;
  border-radius: 0.75rem;
  background: #ffffff;
  border: 1px solid #d9c0e0;
  display: grid;
  gap: 0.45rem;
}

.gl-final-id {
  display: block;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.82rem;
  word-break: break-all;
  color: #2c1a36;
}

.gl-final-finder {
  margin: 0;
  font-size: 0.92rem;
  font-weight: 700;
  color: var(--purple, #6b0080);
}

.gl-empty {
  margin: 0;
  font-size: 0.94rem;
  color: #5d4d68;
}

.gl-table-wrap {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  overflow-x: auto;
}

.gl-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.92rem;
}

.gl-table th,
.gl-table td {
  padding: 0.65rem 0.75rem;
  text-align: left;
  border-bottom: 1px solid #eadfeb;
}

.gl-table th {
  font-size: 0.76rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #63536e;
}

.gl-table tbody tr:last-child td {
  border-bottom: none;
}

.gl-rank {
  font-weight: 800;
  color: var(--purple, #6b0080);
  width: 3.5rem;
}

.gl-citizen {
  font-weight: 700;
  color: #1f1426;
}

.gl-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.gl-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.88em;
}

.gl-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.gl-candidates-controls {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.35rem;
  min-width: 0;
  max-width: 100%;
}

.gl-candidates-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-sort-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  min-width: 0;
}

.gl-candidates-search {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  flex: 1 1 18rem;
  justify-content: flex-end;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-search-input {
  flex: 1 1 10rem;
  max-width: 18rem;
  min-width: 0;
  min-block-size: 44px;
  box-sizing: border-box;
  padding: 0.5rem 0.75rem;
  border-radius: 0.55rem;
  border: 1px solid #d9c0e0;
  background: #ffffff;
  color: #1f1426;
  font-size: 1rem;
  line-height: 1.3;
}

.gl-search-input:focus {
  outline: 2px solid var(--purple, #6b0080);
  outline-offset: 1px;
  border-color: var(--purple, #6b0080);
}

.gl-search-clear-btn.is-hidden {
  visibility: hidden;
  pointer-events: none;
}

.gl-search-hint {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.35;
  color: #6b4b7a;
  visibility: hidden;
  pointer-events: none;
}

.gl-search-hint.is-visible {
  visibility: visible;
  pointer-events: auto;
}

@media (max-width: 640px) {
  .gl-candidates-search {
    flex-basis: 100%;
    justify-content: flex-start;
  }

  .gl-search-input {
    flex: 1 1 100%;
    max-width: 100%;
  }
}

.gl-candidates-scroll {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
  block-size: 28rem;
  overflow-y: auto;
  overflow-x: auto;
  border: 1px solid #eadfeb;
  border-radius: 0.65rem;
  background: #ffffff;
}

.gl-empty-cell {
  padding: 2rem 1rem !important;
  text-align: center !important;
  font-size: 0.94rem;
  color: #5d4d68;
}

.gl-candidates-table {
  border-collapse: separate;
  border-spacing: 0;
}

.gl-candidates-table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 0.15rem 0.35rem;
  background: #faf6fc;
  box-shadow: inset 0 -1px 0 #eadfeb;
  border-bottom: none;
  white-space: nowrap;
}

.gl-th-sort {
  appearance: none;
  border: none;
  background: transparent;
  min-block-size: 44px;
  min-inline-size: 44px;
  inline-size: 100%;
  padding: 0.5rem 0.45rem;
  margin: 0;
  font: inherit;
  font-size: inherit;
  font-weight: inherit;
  text-transform: inherit;
  letter-spacing: inherit;
  color: inherit;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  cursor: pointer;
  border-radius: 0.35rem;
  box-sizing: border-box;
  transition: color 0.15s ease;
}

.gl-th-sort--num {
  justify-content: flex-end;
}

.gl-th-sort:hover,
.gl-th-sort:focus-visible {
  color: var(--purple, #6b0080);
  outline: 2px solid var(--purple, #6b0080);
  outline-offset: 2px;
}

.gl-th-sort:hover:not(:focus-visible) {
  outline: none;
}

.gl-th-sort--active {
  color: var(--purple, #6b0080);
}

.gl-sort-indicator {
  font-size: 0.9em;
  line-height: 1;
}

.gl-sort-indicator--inactive {
  opacity: 0.4;
}

.gl-scroll-sentinel {
  height: 1px;
  width: 100%;
}

.gl-candidate-id-cell {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
}

.gl-id-copy {
  appearance: none;
  border: 1px solid transparent;
  background: #faf6fc;
  color: #24162c;
  padding: 0.2rem 0.45rem;
  border-radius: 0.4rem;
  cursor: pointer;
  text-align: left;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: background-color 0.15s ease, border-color 0.15s ease;
}

.gl-id-copy:hover,
.gl-id-copy:focus-visible {
  background: #f1e6f7;
  border-color: #cda6dc;
  outline: none;
}

@media (max-width: 767px) {
  .gl-id-copy {
    display: inline-flex;
    align-items: center;
    min-block-size: 44px;
    min-inline-size: 44px;
    padding: 0.35rem 0.6rem;
    box-sizing: border-box;
  }
}

.gl-time {
  white-space: nowrap;
  color: #5d4d68;
  font-size: 0.86rem;
}

.gl-candidates-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-top: 0.5rem;
  border-top: 1px solid #eadfeb;
  min-width: 0;
  max-width: 100%;
  box-sizing: border-box;
}

.gl-footer-count,
.gl-loading-more,
.gl-all-loaded {
  margin-top: 0;
}

.gl-footer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
</style>
