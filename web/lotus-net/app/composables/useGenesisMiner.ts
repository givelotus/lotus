import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

export interface GenesisJob {
  id: number | string
  network: string
  header_hex?: string
  body_hash_hex?: string
  nonce_offset?: number
  nonce_width?: number
  id_function?: string
  header_digest?: string
  share_target_hex?: string
  lotusd_commit?: string
  lotusd_tree?: string
  opened_at: string
  closes_at: string
  status: string
  chosen_nonce?: string | null
  chosen_id?: string | null
  total_shares?: number
  total_hashes?: number
  contributor_count?: number
}

export interface GenesisAccount {
  display_name: string
  shares: number
  hashes_reported: number
  best_id: string | null
  best_nonce: string | null
}

export interface GenesisBest {
  block_id: string
  nonce: string
  display_name: string
  found_at: string
}

export interface GenesisLeaderboardEntry {
  rank: number
  display_name: string
  shares: number
  hashes_reported: number
  best_id: string | null
  best_nonce: string | null
}

export interface GenesisCandidate {
  rank: number
  nonce: string
  block_id: string
  block_id_display: string
  leading_zero_bits: number
  display_name: string
  submitted_at: string
}

export type CandidateSort = 'best' | 'worst' | 'recent' | 'oldest' | 'finder_asc' | 'finder_desc'

interface CandidatesResponse {
  job_id: number | string
  total: number
  limit: number
  offset: number
  sort: CandidateSort
  q: string
  candidates: GenesisCandidate[]
}

interface JobResponse {
  job: GenesisJob | null
  account: GenesisAccount | null
  best: GenesisBest | null
}

interface LeaderboardResponse {
  job: GenesisJob | null
  best: GenesisBest | null
  entries: GenesisLeaderboardEntry[]
}

interface SharesResponse {
  accepted: number
  rejected: number
  best_id: string | null
  best_nonce: string | null
  account_shares: number
  account_hashes: number
  account_best_id?: string | null
  account_best_nonce?: string | null
  share_target_hex?: string
}

export type MinerStatusCode =
  | 'idle'
  | 'starting'
  | 'mining'
  | 'paused_tab'
  | 'reconnecting'
  | 'closed'
  | 'waiting'
  | 'error'

const RETRY_DELAYS_MS = [250, 750, 1500, 3000, 6000, 15_000]
const HASH_FLUSH_INTERVAL_MS = 30_000
const LEADERBOARD_POLL_INTERVAL_MS = 15_000
const SHARE_FLUSH_INTERVAL_MS = 3000
const SHARE_FLUSH_IMMEDIATE_THRESHOLD = 128
const SHARE_MAX_BATCH_SIZE = 256
const POST_SHARE_REFRESH_INTERVAL_MS = 10_000
const CANDIDATES_PAGE_SIZE = 50
const PAUSE_STORAGE_KEY = 'lotus.genesis.pauseWhenHidden'
const INTENSITY_STORAGE_KEY = 'lotus.citizens.genesis.intensity'
const DEFAULT_INTENSITY = 50
const MIN_INTENSITY = 10
const MAX_INTENSITY = 100
const API_BASE = '/api/v1/citizens/genesis'

function clampIntensity(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return DEFAULT_INTENSITY
  return Math.max(MIN_INTENSITY, Math.min(MAX_INTENSITY, Math.round(num)))
}

function isTransientError(err: unknown): boolean {
  const e = err as { statusCode?: number; status?: number; name?: string } | null
  const status = e?.statusCode ?? e?.status
  if (!status) return true
  return status === 429 || status === 502 || status === 503 || status === 504
}

function isAuthError(err: unknown): boolean {
  const e = err as { statusCode?: number; status?: number } | null
  const status = e?.statusCode ?? e?.status
  return status === 401 || status === 403
}

function errorStatusAndCode(err: unknown): { status?: number; code?: string } {
  const e = err as {
    statusCode?: number
    status?: number
    data?: { code?: string }
    response?: { _data?: { code?: string } }
  } | null
  const status = e?.statusCode ?? e?.status
  const code = e?.data?.code ?? e?.response?._data?.code
  return { status, code }
}

function isClosedError(err: unknown): boolean {
  const { status, code } = errorStatusAndCode(err)
  return status === 410 || code === 'job_closed'
}

function isRateLimitError(err: unknown): boolean {
  const { status } = errorStatusAndCode(err)
  return status === 429
}

function parseRetryAfterMs(err: unknown): number {
  const e = err as {
    response?: { headers?: { get?: (name: string) => string | null } }
  } | null
  const raw = e?.response?.headers?.get?.('retry-after')
  if (!raw) return 0
  const trimmed = raw.trim()
  if (!trimmed) return 0
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds * 1000)
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now())
  }
  return 0
}

function compareHexIdLower(aHex: string, bHex: string): boolean {
  if (aHex.length !== 64 || bHex.length !== 64) return false
  for (let i = 62; i >= 0; i -= 2) {
    const aByte = Number.parseInt(aHex.slice(i, i + 2), 16)
    const bByte = Number.parseInt(bHex.slice(i, i + 2), 16)
    if (aByte !== bByte) return aByte < bByte
  }
  return false
}

export function useGenesisMiner() {
  const loading = ref(true)
  const signedIn = ref(false)
  const job = ref<GenesisJob | null>(null)
  const account = ref<GenesisAccount | null>(null)
  const best = ref<GenesisBest | null>(null)
  const leaderboard = ref<GenesisLeaderboardEntry[]>([])
  const totals = ref({
    total_shares: 0,
    total_hashes: 0,
    contributor_count: 0,
  })
  const candidates = ref<GenesisCandidate[]>([])
  const candidatesTotal = ref(0)
  const candidatesLimit = ref(CANDIDATES_PAGE_SIZE)
  const candidatesOffset = ref(0)
  const candidatesSort = ref<CandidateSort>('best')
  const candidatesQuery = ref('')
  const candidatesLoading = ref(false)
  const candidatesLoadingMore = ref(false)
  const candidatesError = ref(false)
  const candidatesHasMore = computed(() => candidates.value.length < candidatesTotal.value)

  const running = ref(false)
  const pausedByTab = ref(false)
  const pauseWhenHidden = ref(true)
  const intensity = ref<number>(DEFAULT_INTENSITY)
  const mode = ref<'idle' | 'gpu' | 'cpu'>('idle')
  const speed = ref(0)
  const sessionHashes = ref(0)
  const sessionShares = ref(0)
  const localBestId = ref<string | null>(null)
  const localBestNonce = ref<string | null>(null)
  const statusCode = ref<MinerStatusCode>('idle')
  const errorKey = ref<string | null>(null)
  const nowMs = ref(Date.now())

  let worker: Worker | null = null
  let sessionEpoch = 0
  let lastWorkerHashes = 0
  let unreportedHashes = 0
  let pendingShares: Array<{ nonce: string }> = []
  let flushingShares = false
  let shareFlushTimer: ReturnType<typeof setTimeout> | null = null
  let lastPostShareRefreshAt = 0
  let hashFlushTimer: ReturnType<typeof setInterval> | null = null
  let leaderboardTimer: ReturnType<typeof setInterval> | null = null
  let clockTimer: ReturnType<typeof setInterval> | null = null
  let candidatesRequestSeq = 0

  const closesAtMs = computed(() => {
    if (!job.value?.closes_at) return null
    const parsed = Date.parse(job.value.closes_at)
    return Number.isFinite(parsed) ? parsed : null
  })

  const remainingMs = computed(() => {
    if (closesAtMs.value === null) return 0
    return Math.max(0, closesAtMs.value - nowMs.value)
  })

  const isJobOpen = computed(() => {
    if (!job.value) return false
    if (job.value.status !== 'open') return false
    if (closesAtMs.value !== null && remainingMs.value <= 0) return false
    return true
  })

  const isJobClosed = computed(() => {
    if (!job.value) return false
    return !isJobOpen.value
  })

  const accountBestId = computed(() => {
    const serverBest = account.value?.best_id || null
    const localBest = localBestId.value
    if (serverBest && localBest) {
      return compareHexIdLower(localBest, serverBest) ? localBest : serverBest
    }
    return serverBest || localBest
  })

  const displayAccountHashes = computed(() => {
    const serverHashes = account.value?.hashes_reported ?? 0
    return Math.max(serverHashes, sessionHashes.value)
  })

  const displayAccountShares = computed(() => {
    const serverShares = account.value?.shares ?? 0
    return Math.max(serverShares, sessionShares.value)
  })

  const { fetch: citizensFetch } = useCitizensApi()

  function apiFetch<T>(path: string, options: Record<string, unknown> = {}): Promise<T> {
    return citizensFetch<T>(`${API_BASE}${path}`, {
      cache: 'no-store',
      retry: 0,
      credentials: 'include',
      ...options,
    })
  }

  function applyShareTargetHex(nextHex: string | undefined) {
    if (!nextHex || nextHex.length !== 64) return
    if (job.value && job.value.share_target_hex === nextHex) return
    if (job.value) {
      job.value = {
        ...job.value,
        share_target_hex: nextHex,
      }
    }
    if (running.value && worker) {
      worker.postMessage({ type: 'target', shareTargetHex: nextHex })
    }
  }

  async function refreshLeaderboard() {
    try {
      const data = await apiFetch<LeaderboardResponse>('/leaderboard')
      leaderboard.value = Array.isArray(data.entries) ? data.entries : []
      if (data.best) best.value = data.best
      if (data.job) {
        totals.value = {
          total_shares: data.job.total_shares ?? 0,
          total_hashes: data.job.total_hashes ?? 0,
          contributor_count: data.job.contributor_count ?? 0,
        }
        if (!job.value) {
          job.value = data.job
        } else {
          job.value = {
            ...job.value,
            status: data.job.status,
            closes_at: data.job.closes_at,
            chosen_id: data.job.chosen_id ?? job.value.chosen_id,
            chosen_nonce: data.job.chosen_nonce ?? job.value.chosen_nonce,
            total_shares: data.job.total_shares,
            total_hashes: data.job.total_hashes,
            contributor_count: data.job.contributor_count,
          }
          applyShareTargetHex(data.job.share_target_hex)
        }
      } else if (!signedIn.value) {
        job.value = null
      }
    } catch {
      // Keep last known leaderboard state if a transient poll fails.
    }
  }

  async function probeMemberSession(): Promise<boolean> {
    try {
      await citizensFetch('/api/member', {
        cache: 'no-store',
        retry: 0,
        credentials: 'include',
      })
      return true
    } catch (err) {
      if (isAuthError(err)) {
        signedIn.value = false
        account.value = null
        if (running.value) {
          await stopMining('idle')
        }
        return false
      }
      return true
    }
  }

  async function refreshJob() {
    try {
      const data = await apiFetch<JobResponse>('/job')
      const hasAccount = data.account !== null && data.account !== undefined
      signedIn.value = hasAccount
      job.value = data.job
      account.value = data.account ?? null
      if (data.best) best.value = data.best
      if (!hasAccount && running.value) {
        await stopMining('idle')
      } else if (data.job) {
        if (data.job.status !== 'open' && running.value) {
          await stopMining('closed')
        }
      } else if (running.value) {
        await stopMining('waiting')
      }
    } catch (err) {
      if (isAuthError(err)) {
        signedIn.value = false
        account.value = null
        if (running.value) {
          await stopMining('idle')
        }
      }
    }
  }

  async function refreshCandidates(opts?: { resetOffset?: boolean }) {
    if (opts?.resetOffset) {
      candidatesOffset.value = 0
    }
    if (!job.value) {
      candidates.value = []
      candidatesTotal.value = 0
      candidatesOffset.value = 0
      candidatesError.value = false
      candidatesLoading.value = false
      candidatesLoadingMore.value = false
      return
    }

    const seq = ++candidatesRequestSeq
    candidatesLoading.value = true
    candidatesLoadingMore.value = false
    candidatesError.value = false

    const params = new URLSearchParams({
      limit: String(candidatesLimit.value),
      offset: '0',
      sort: candidatesSort.value,
    })
    if (candidatesQuery.value) {
      params.set('q', candidatesQuery.value)
    }

    try {
      const data = await apiFetch<CandidatesResponse>(`/candidates?${params.toString()}`)
      if (seq !== candidatesRequestSeq) return
      const list = Array.isArray(data.candidates) ? data.candidates : []
      candidates.value = list
      candidatesTotal.value = typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : 0
      candidatesLimit.value = typeof data.limit === 'number' && data.limit > 0 ? data.limit : CANDIDATES_PAGE_SIZE
      candidatesOffset.value = list.length
    } catch {
      if (seq !== candidatesRequestSeq) return
      candidatesError.value = true
    } finally {
      if (seq === candidatesRequestSeq) {
        candidatesLoading.value = false
      }
    }
  }

  async function loadMoreCandidates() {
    if (!job.value) return
    if (candidatesLoading.value || candidatesLoadingMore.value) return
    if (!candidatesHasMore.value) return

    const seq = ++candidatesRequestSeq
    const nextOffset = candidates.value.length
    candidatesLoadingMore.value = true
    candidatesError.value = false

    const params = new URLSearchParams({
      limit: String(candidatesLimit.value),
      offset: String(nextOffset),
      sort: candidatesSort.value,
    })
    if (candidatesQuery.value) {
      params.set('q', candidatesQuery.value)
    }

    try {
      const data = await apiFetch<CandidatesResponse>(`/candidates?${params.toString()}`)
      if (seq !== candidatesRequestSeq) return
      const incoming = Array.isArray(data.candidates) ? data.candidates : []
      const seen = new Set(candidates.value.map((c) => c.block_id))
      const uniqueIncoming = incoming.filter((c) => !seen.has(c.block_id))
      if (uniqueIncoming.length > 0) {
        candidates.value = [...candidates.value, ...uniqueIncoming]
      }
      const serverTotal =
        typeof data.total === 'number' && Number.isFinite(data.total) ? data.total : candidatesTotal.value
      candidatesTotal.value = incoming.length === 0 ? candidates.value.length : serverTotal
      candidatesLimit.value = typeof data.limit === 'number' && data.limit > 0 ? data.limit : CANDIDATES_PAGE_SIZE
      candidatesOffset.value = candidates.value.length
    } catch {
      if (seq !== candidatesRequestSeq) return
      candidatesError.value = true
    } finally {
      if (seq === candidatesRequestSeq) {
        candidatesLoadingMore.value = false
      }
    }
  }

  function setIntensity(value: number) {
    intensity.value = clampIntensity(value)
  }

  function setCandidatesSort(nextSort: CandidateSort) {
    if (candidatesSort.value === nextSort) return
    candidatesSort.value = nextSort
    void refreshCandidates({ resetOffset: true })
  }

  function setCandidatesQuery(nextQuery: string) {
    const compact = nextQuery.trim().replace(/\s+/g, '')
    if (compact !== '' && !/^(?:0[xX])?[0-9a-fA-F]+$/.test(compact)) {
      return
    }
    const normalized = compact.replace(/^0[xX]/, '').slice(0, 64).toLowerCase()
    if (candidatesQuery.value === normalized) return
    candidatesQuery.value = normalized
    void refreshCandidates({ resetOffset: true })
  }

  async function refreshAll() {
    const [, hasSession] = await Promise.all([refreshLeaderboard(), probeMemberSession()])
    if (hasSession) {
      await refreshJob()
    }
    if (job.value) {
      await refreshCandidates()
    } else {
      candidates.value = []
      candidatesTotal.value = 0
    }
    if (!running.value) {
      if (!job.value) statusCode.value = 'waiting'
      else if (isJobClosed.value) statusCode.value = 'closed'
      else if (statusCode.value !== 'error') statusCode.value = 'idle'
    }
  }

  function clearShareFlushTimer() {
    if (shareFlushTimer !== null) {
      clearTimeout(shareFlushTimer)
      shareFlushTimer = null
    }
  }

  function scheduleShareFlush(epoch: number) {
    if (epoch !== sessionEpoch || !running.value) return
    if (pendingShares.length >= SHARE_FLUSH_IMMEDIATE_THRESHOLD) {
      clearShareFlushTimer()
      void flushShares(epoch)
      return
    }
    if (shareFlushTimer !== null) return
    shareFlushTimer = setTimeout(() => {
      shareFlushTimer = null
      if (epoch === sessionEpoch && running.value) {
        void flushShares(epoch)
      }
    }, SHARE_FLUSH_INTERVAL_MS)
  }

  async function flushShares(epoch: number, final = false) {
    if (flushingShares || (pendingShares.length === 0 && unreportedHashes <= 0)) return
    flushingShares = true
    let transientAttempt = 0
    try {
      while ((pendingShares.length > 0 || unreportedHashes > 0) && (final || epoch === sessionEpoch)) {
        const batch: Array<{ nonce: string }> = []
        while (pendingShares.length > 0 && batch.length < SHARE_MAX_BATCH_SIZE) {
          batch.push(pendingShares.shift()!)
        }
        const hashesDelta = unreportedHashes
        unreportedHashes = 0
        try {
          const res = await apiFetch<SharesResponse>('/shares', {
            method: 'POST',
            body: {
              shares: batch,
              hashes_delta: hashesDelta,
            },
          })
          transientAttempt = 0
          applyShareTargetHex(res.share_target_hex)
          sessionShares.value += res.accepted
          if (account.value) {
            account.value = {
              ...account.value,
              shares: res.account_shares,
              hashes_reported: Math.max(account.value.hashes_reported, res.account_hashes),
              best_id: res.account_best_id || account.value.best_id,
              best_nonce: res.account_best_nonce || account.value.best_nonce,
            }
          }
          if (res.accepted > 0) {
            const now = Date.now()
            if (now - lastPostShareRefreshAt >= POST_SHARE_REFRESH_INTERVAL_MS) {
              lastPostShareRefreshAt = now
              void refreshLeaderboard()
              if (candidates.value.length <= candidatesLimit.value && !candidatesLoadingMore.value) {
                void refreshCandidates({ resetOffset: true })
              }
            }
          }
        } catch (err) {
          if (isAuthError(err)) {
            signedIn.value = false
            pendingShares = []
            unreportedHashes = 0
            await stopMining('idle')
            return
          }
          if (isClosedError(err)) {
            pendingShares = []
            unreportedHashes = 0
            await stopMining('closed')
            await refreshAll()
            return
          }
          if (isTransientError(err)) {
            unreportedHashes += hashesDelta
            if (final && (epoch !== sessionEpoch || !running.value)) {
              return
            }
            for (let i = batch.length - 1; i >= 0; i--) {
              pendingShares.unshift(batch[i])
            }
            const backoffMs = RETRY_DELAYS_MS[Math.min(transientAttempt, RETRY_DELAYS_MS.length - 1)]
            transientAttempt += 1
            const retryAfterMs = isRateLimitError(err) ? parseRetryAfterMs(err) : 0
            const delay = Math.max(retryAfterMs, backoffMs, 1500)
            await new Promise((resolve) => setTimeout(resolve, delay))
          }
        }
      }
    } finally {
      flushingShares = false
    }
  }

  function terminateWorker() {
    if (worker) {
      try {
        worker.postMessage({ type: 'stop' })
      } catch {
        // Worker may already be terminating.
      }
      worker.terminate()
      worker = null
    }
    if (hashFlushTimer) {
      clearInterval(hashFlushTimer)
      hashFlushTimer = null
    }
  }

  async function stopMining(nextStatus: MinerStatusCode = 'idle') {
    const wasRunning = running.value
    const epoch = sessionEpoch
    clearShareFlushTimer()
    sessionEpoch += 1
    running.value = false
    pausedByTab.value = false
    speed.value = 0
    mode.value = 'idle'
    statusCode.value = nextStatus
    terminateWorker()
    lastWorkerHashes = 0

    if (nextStatus === 'closed' || !signedIn.value) {
      pendingShares = []
      unreportedHashes = 0
    } else if (wasRunning && (pendingShares.length > 0 || unreportedHashes > 0)) {
      void flushShares(epoch, true)
    }
  }

  async function startMining() {
    if (running.value) return
    errorKey.value = null

    if (!signedIn.value || !job.value || !isJobOpen.value) {
      await refreshAll()
      if (!signedIn.value || !job.value || !isJobOpen.value) return
    }
    if (!job.value.header_hex || !job.value.body_hash_hex || !job.value.share_target_hex) {
      errorKey.value = 'startFailed'
      statusCode.value = 'error'
      return
    }

    const epoch = ++sessionEpoch
    running.value = true
    pausedByTab.value = false
    statusCode.value = 'starting'
    speed.value = 0
    lastWorkerHashes = 0
    unreportedHashes = 0
    pendingShares = []
    clearShareFlushTimer()
    lastPostShareRefreshAt = 0

    worker = new Worker('/mining/genesis-worker.js?v=4', { type: 'module' })

    worker.onmessage = ({ data }) => {
      if (epoch !== sessionEpoch || !running.value) return
      if (!data || typeof data !== 'object') return

      if (data.type === 'ready') {
        mode.value = data.mode === 'gpu' ? 'gpu' : 'cpu'
        statusCode.value = pausedByTab.value ? 'paused_tab' : 'mining'
      } else if (data.type === 'progress' || data.type === 'shares') {
        if (typeof data.hashesDone === 'number' && data.hashesDone > lastWorkerHashes) {
          const delta = data.hashesDone - lastWorkerHashes
          lastWorkerHashes = data.hashesDone
          sessionHashes.value += delta
          unreportedHashes += delta
        }
        if (typeof data.speed === 'number' && Number.isFinite(data.speed)) {
          speed.value = pausedByTab.value ? 0 : data.speed
        }
        if (data.bestBlockIdHex) {
          if (!localBestId.value || compareHexIdLower(data.bestBlockIdHex, localBestId.value)) {
            localBestId.value = data.bestBlockIdHex
            localBestNonce.value = data.bestNonce ?? null
          }
        }
        if (data.type === 'shares' && Array.isArray(data.shares) && data.shares.length > 0) {
          for (const share of data.shares) {
            pendingShares.push({ nonce: String(share.nonce) })
          }
          scheduleShareFlush(epoch)
        }
      } else if (data.type === 'error') {
        errorKey.value = 'workerFailed'
        void stopMining('error')
      }
    }

    worker.onerror = () => {
      if (epoch !== sessionEpoch) return
      errorKey.value = 'workerFailed'
      void stopMining('error')
    }

    worker.postMessage({
      type: 'start',
      intensity: intensity.value,
      job: {
        headerHex: job.value.header_hex,
        bodyHashHex: job.value.body_hash_hex,
        shareTargetHex: job.value.share_target_hex,
      },
    })

    if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && pauseWhenHidden.value) {
      pausedByTab.value = true
      statusCode.value = 'paused_tab'
      worker.postMessage({ type: 'pause' })
    }

    hashFlushTimer = setInterval(() => {
      if (epoch !== sessionEpoch || !running.value) return
      if (unreportedHashes > 0 && pendingShares.length === 0) {
        void flushShares(epoch)
      }
    }, HASH_FLUSH_INTERVAL_MS)
  }

  function handleVisibilityChange() {
    if (typeof document === 'undefined') return
    const hidden = document.visibilityState === 'hidden'
    if (!running.value || !worker) return
    if (hidden && pauseWhenHidden.value) {
      pausedByTab.value = true
      speed.value = 0
      statusCode.value = 'paused_tab'
      worker.postMessage({ type: 'pause' })
    } else if (!hidden && pausedByTab.value) {
      pausedByTab.value = false
      if (isJobOpen.value) {
        statusCode.value = 'mining'
        worker.postMessage({ type: 'resume' })
      } else {
        void stopMining('closed')
        void refreshAll()
      }
    }
  }

  watch(intensity, (val) => {
    const clamped = clampIntensity(val)
    if (clamped !== val) {
      intensity.value = clamped
      return
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(INTENSITY_STORAGE_KEY, String(clamped))
      } catch {
        // Ignore storage errors in restricted browsing contexts.
      }
    }
    if (running.value && worker) {
      worker.postMessage({ type: 'intensity', value: clamped })
    }
  })

  watch(pauseWhenHidden, (val) => {
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(PAUSE_STORAGE_KEY, val ? '1' : '0')
      } catch {
        // Ignore storage errors in restricted browsing contexts.
      }
    }
    if (!val && pausedByTab.value && running.value && worker) {
      pausedByTab.value = false
      statusCode.value = 'mining'
      worker.postMessage({ type: 'resume' })
    }
  })

  watch(isJobClosed, (closed) => {
    if (closed && running.value) {
      void stopMining('closed')
      void refreshAll()
    } else if (closed && !running.value && job.value) {
      statusCode.value = 'closed'
    }
  })

  onMounted(async () => {
    if (typeof localStorage !== 'undefined') {
      try {
        const saved = localStorage.getItem(PAUSE_STORAGE_KEY)
        if (saved === '0') pauseWhenHidden.value = false
        const savedIntensity = localStorage.getItem(INTENSITY_STORAGE_KEY)
        if (savedIntensity !== null) intensity.value = clampIntensity(savedIntensity)
      } catch {
        // Ignore storage errors in restricted browsing contexts.
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }

    clockTimer = setInterval(() => {
      nowMs.value = Date.now()
    }, 1000)

    leaderboardTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void refreshLeaderboard()
      if (signedIn.value && !running.value) {
        void refreshJob()
      }
    }, LEADERBOARD_POLL_INTERVAL_MS)

    await refreshAll()
    loading.value = false
  })

  onBeforeUnmount(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
    if (clockTimer) clearInterval(clockTimer)
    if (leaderboardTimer) clearInterval(leaderboardTimer)
    void stopMining('idle')
  })

  return {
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
    candidatesLoadingMore,
    candidatesHasMore,
    candidatesError,
    running,
    pausedByTab,
    pauseWhenHidden,
    intensity,
    mode,
    speed,
    sessionHashes,
    sessionShares,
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
    refreshAll,
    refreshCandidates,
    loadMoreCandidates,
    setCandidatesSort,
    setCandidatesQuery,
  }
}
