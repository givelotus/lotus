<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useGenesisMiner } from '../../composables/useGenesisMiner'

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
  candidatesLimit,
  candidatesOffset,
  candidatesSort,
  candidatesQuery,
  candidatesLoading,
  candidatesError,
  running,
  pausedByTab,
  pauseWhenHidden,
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
  refreshCandidates,
  setCandidatesSort,
  setCandidatesQuery,
  nextCandidatesPage,
  prevCandidatesPage,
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
let copyTimer: ReturnType<typeof setTimeout> | null = null

const hasInvalidHexChars = computed(() => /[^0-9a-fA-F\s]/.test(searchInput.value))

const candidatesPageStart = computed(() => {
  if (candidatesTotal.value === 0 || candidates.value.length === 0) return 0
  return candidatesOffset.value + 1
})

const candidatesPageEnd = computed(() => {
  if (candidatesTotal.value === 0 || candidates.value.length === 0) return 0
  return Math.min(candidatesOffset.value + candidates.value.length, candidatesTotal.value)
})

const canPrevCandidates = computed(() => candidatesOffset.value > 0 && !candidatesLoading.value)
const canNextCandidates = computed(
  () => candidatesOffset.value + candidatesLimit.value < candidatesTotal.value && !candidatesLoading.value,
)

function formatCandidateId(id: string): string {
  if (!id) return ''
  if (id.length <= 24) return id
  return `${id.slice(0, 18)}…${id.slice(-6)}`
}

function submitCandidateSearch() {
  const cleaned = searchInput.value.replace(/[^0-9a-fA-F]/g, '').slice(0, 64).toLowerCase()
  searchInput.value = cleaned
  setCandidatesQuery(cleaned)
}

function clearCandidateSearch() {
  searchInput.value = ''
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
        <p>{{ t('genesisPage.loading') }}</p>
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
        <LotusCard as="section" padding="lg" class="gl-panel">
          <div class="gl-panel-head">
            <h2 class="gl-section-title">{{ t('genesisPage.leaderboard.title') }}</h2>
            <span v-if="totals.total_hashes > 0" class="gl-stat-sub">
              {{ t('genesisPage.leaderboard.totalWork', { count: formatCompactCount(totals.total_hashes) }) }}
            </span>
          </div>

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
        </LotusCard>

        <!-- Found Candidates (public, whenever a job exists) -->
        <LotusCard v-if="job" as="section" padding="lg" class="gl-panel">
          <div class="gl-panel-head">
            <div>
              <h2 class="gl-section-title">{{ t('genesisPage.candidates.title') }}</h2>
              <p class="gl-signed-as">{{ t('genesisPage.candidates.subtitle') }}</p>
            </div>
            <LotusButton
              size="sm"
              variant="outline"
              :loading="candidatesLoading"
              @click="refreshCandidates()"
            >
              {{ t('genesisPage.candidates.refresh') }}
            </LotusButton>
          </div>

          <div class="gl-candidates-toolbar">
            <div class="gl-sort-group" role="group" :aria-label="t('genesisPage.candidates.sortAria')">
              <LotusButton
                size="sm"
                :variant="candidatesSort === 'best' ? 'primary' : 'secondary'"
                :aria-pressed="candidatesSort === 'best'"
                @click="setCandidatesSort('best')"
              >
                {{ t('genesisPage.candidates.sortBest') }}
              </LotusButton>
              <LotusButton
                size="sm"
                :variant="candidatesSort === 'recent' ? 'primary' : 'secondary'"
                :aria-pressed="candidatesSort === 'recent'"
                @click="setCandidatesSort('recent')"
              >
                {{ t('genesisPage.candidates.sortRecent') }}
              </LotusButton>
            </div>

            <form class="gl-search-form" @submit.prevent="submitCandidateSearch">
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
                :placeholder="t('genesisPage.candidates.searchPlaceholder')"
              />
              <LotusButton type="submit" size="sm" variant="secondary">
                {{ t('genesisPage.candidates.searchSubmit') }}
              </LotusButton>
              <LotusButton
                v-if="searchInput || candidatesQuery"
                type="button"
                size="sm"
                variant="ghost"
                @click="clearCandidateSearch"
              >
                {{ t('genesisPage.candidates.searchClear') }}
              </LotusButton>
            </form>
          </div>

          <p v-if="hasInvalidHexChars" class="gl-search-hint">
            {{ t('genesisPage.candidates.searchHint') }}
          </p>

          <UiAlert v-if="candidatesError" tone="warning" class="gl-alert">
            {{ t('genesisPage.candidates.loadError') }}
          </UiAlert>

          <p v-else-if="candidatesLoading && candidates.length === 0" class="gl-empty" role="status">
            {{ t('genesisPage.candidates.loading') }}
          </p>

          <p v-else-if="candidates.length === 0" class="gl-empty">
            {{
              candidatesQuery
                ? t('genesisPage.candidates.emptySearch', { query: candidatesQuery })
                : t('genesisPage.candidates.empty')
            }}
          </p>

          <div v-else class="gl-table-wrap">
            <table class="gl-table">
              <thead>
                <tr>
                  <th scope="col">{{ t('genesisPage.candidates.colRank') }}</th>
                  <th scope="col">{{ t('genesisPage.candidates.colBlockId') }}</th>
                  <th scope="col">{{ t('genesisPage.candidates.colFinder') }}</th>
                  <th scope="col" class="gl-num">{{ t('genesisPage.candidates.colTime') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="candidate in candidates"
                  :key="`${candidate.rank}-${candidate.block_id}`"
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
          </div>

          <div v-if="candidatesTotal > 0" class="gl-pagination">
            <span class="gl-stat-sub">
              {{
                t('genesisPage.candidates.showing', {
                  start: formatInteger(candidatesPageStart),
                  end: formatInteger(candidatesPageEnd),
                  total: formatInteger(candidatesTotal),
                })
              }}
            </span>
            <div class="gl-pagination-actions">
              <LotusButton
                size="sm"
                variant="secondary"
                :disabled="!canPrevCandidates"
                @click="prevCandidatesPage"
              >
                {{ t('genesisPage.candidates.previous') }}
              </LotusButton>
              <LotusButton
                size="sm"
                variant="secondary"
                :disabled="!canNextCandidates"
                @click="nextCandidatesPage"
              >
                {{ t('genesisPage.candidates.next') }}
              </LotusButton>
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
  margin: 0 auto;
  padding: clamp(1.25rem, 3.5vw, 2.5rem) 1.1rem 4rem;
}

.gl-wrap {
  display: grid;
  gap: 1.25rem;
}

.gl-breadcrumb {
  display: flex;
  align-items: center;
}

.gl-back-link {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.9rem;
  font-weight: 700;
  color: var(--purple, #6b0080);
  text-decoration: none;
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
  text-align: center;
  padding: 2.5rem 1rem;
  color: #5c4d66;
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

.gl-panel :deep(.lotus-card__body) {
  display: grid;
  gap: 1rem;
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

.gl-toggle-row {
  padding-top: 0.25rem;
  border-top: 1px solid #eadfeb;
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

.gl-candidates-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.gl-sort-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
}

.gl-search-form {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  flex: 1 1 16rem;
  justify-content: flex-end;
}

.gl-search-input {
  flex: 1 1 11rem;
  max-width: 18rem;
  min-width: 0;
  padding: 0.45rem 0.7rem;
  border-radius: 0.55rem;
  border: 1px solid #d9c0e0;
  background: #ffffff;
  color: #1f1426;
  font-size: 0.88rem;
  line-height: 1.3;
}

.gl-search-input:focus {
  outline: 2px solid var(--purple, #6b0080);
  outline-offset: 1px;
  border-color: var(--purple, #6b0080);
}

.gl-search-hint {
  margin: -0.4rem 0 0;
  font-size: 0.82rem;
  color: #6b4b7a;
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

.gl-time {
  white-space: nowrap;
  color: #5d4d68;
  font-size: 0.86rem;
}

.gl-pagination {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-top: 0.5rem;
  border-top: 1px solid #eadfeb;
}

.gl-pagination-actions {
  display: flex;
  gap: 0.5rem;
}
</style>
