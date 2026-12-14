<script setup>
import MemberPayoutHistory from './MemberPayoutHistory.vue'
import { useI18n } from 'vue-i18n'
import { BrowserPoolMiner, RetryablePoolWorkError } from '../../../../wallets/node-pwa/src/lib/browser-pool-miner.js'
import { POOL_JOB_RETRY, poolUnpaidWeight, poolWorkerPayout } from '../../../../wallets/node-pwa/src/lib/pool-mining.js'
import { decodeTyped, XpiAddrError } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const props = defineProps({
  session: String,
  linkedWallet: Object,
  compactHeading: Boolean,
  active: { type: Boolean, default: true },
})
const emit = defineEmits(['session-changed', 'payout', 'mining-active'])
const { t } = useI18n({ useScope: 'global' })
const endpoint = '/api/member/mining'
const { memberPoolWallet, memberPoolExplorer, reviewWallet, hostedReview: previewHosted, publicMining } = useRuntimeConfig().public
const hostedReview = previewHosted || publicMining
const link = ref(props.linkedWallet ? { ...props.linkedWallet, poolAvailable: true } : null)
const peerTestnet = computed(() => link.value?.profile.network === 'test')
const address = ref('')
const loading = ref(!props.linkedWallet)
const busy = ref(false)
const message = ref('')
const error = ref('')
const poolEndpoint = endpoint + '/pool'
const reviewed = ref(null)
const termsLoading = ref(false)
const termsError = ref('')
let termsRequest
const running = ref(false)
const poolBusy = ref(false)
const reserving = ref(false)
const canceling = ref(false)
const canStop = computed(() => running.value || (reviewed.value && poolBusy.value && !canceling.value))
const releaseState = ref('idle')
const poolStatus = ref('')
const poolStatusElement = ref(null)
const stopControl = ref(null)
const startControl = ref(null)
const poolErrorElement = ref(null)
const retryControl = ref(null)
const poolError = ref('')
const accepted = ref(null)
const nextPayout = ref(null)
const blockHeld = ref(false)
const unpaidWeight = ref(null)
const payout = ref(null)
const payoutStatus = ref(null)
const atomicUnits = ref('1')
const gpu = ref(false)
const intensity = ref(50)

function setIntensity(event) {
  intensity.value = event.currentTarget.valueAsNumber
  miner?.setIntensity(intensity.value)
}
const termsAddress = computed(() => {
  if (!props.active || !gpu.value || !link.value?.poolAvailable || busy.value ||
      running.value || poolBusy.value || reserving.value || releaseState.value !== 'idle') return ''
  return link.value.address ?? ''
})
// Renew between jobs with a margin before the backend's ten-minute lease expires.
const renewAfterMs = 9 * 60 * 1000
let epoch = 0
let poolSession = null
let sessionToRelease = null
let miner = null
let accountActive = true
let profileRequested = false

async function requestMining(path, options = {}) {
  try {
    return await $fetch(path, {
      cache: 'no-store', retry: 0,
      ...options,
      headers: props.linkedWallet || props.session ? { 'x-lotus-mining-session': props.linkedWallet?.scope ?? props.session } : undefined,
    })
  } catch (failure) {
    if (accountActive && (failure.statusCode === 401 || (props.linkedWallet && failure.data?.code === 'mining-scope-changed'))) {
      accountActive = false
      stopMining()
      emit('session-changed')
    }
    throw failure
  }
}

function poolRpcError(action, failure) {
  const status = failure.statusCode ?? failure.status
  const { error, code } = failure.data ?? {}
  const tipRace = !code && ((status === 409 && (
    error === 'The mining tip changed. Request a job on the verified tip.' ||
    error === 'The chain changed. Reload payout history.'
  )) || (status === 503 && error === 'The payout index and mining node are on different chain tips.'))
  const workRead = ['getminingjob', 'getpoolinfo', 'getpoolworker'].includes(action)
  const temporaryRead = workRead && !code && (
    !status || [429, 502, 504].includes(status) ||
    (status === 409 && error === 'The previous mining request is still active.') ||
    (status === 503 && (!error || ['The private mining node could not answer.', 'Payout history is temporarily unavailable.'].includes(error)))
  )
  if (tipRace || temporaryRead || (action === 'getminingjob' && code === POOL_JOB_RETRY)) {
    return new RetryablePoolWorkError(error || 'The mining pool could not supply fresh work.')
  }
  if (action === 'submitminingshare' && (!status || status >= 500) && !code &&
      (!error || error === 'The private mining node could not answer.' || error === 'The member service is unavailable.')) {
    return new Error('The pool did not confirm the share. Check payout history before restarting.')
  }
  return new Error(error || 'The mining pool could not be reached.')
}

function poolAction(body, options = {}) {
  return requestMining(poolEndpoint, { method: 'POST', body, ...options })
}

async function releaseSession(sessionId) {
  if (!sessionId) return
  sessionToRelease = sessionId
  releaseState.value = 'releasing'
  try {
    await poolAction({ action: 'stop', sessionId }, { keepalive: true })
    sessionToRelease = null
    releaseState.value = 'idle'
  } catch {
    releaseState.value = 'failed'
  }
}

async function retryRelease(event) {
  if (releaseState.value !== 'failed') return
  const hadFocus = document.activeElement === event.currentTarget
  await releaseSession(sessionToRelease)
  await nextTick()
  if (hadFocus && document.activeElement === document.body) {
    (retryControl.value ?? startControl.value ?? poolStatusElement.value)?.focus()
  }
}

function stopMining(status = 'Mining stopped.') {
  ++epoch
  const session = poolSession
  poolSession = null
  const activeMiner = miner
  miner = null
  activeMiner?.stop()
  void releaseSession(session)
  if (reserving.value) canceling.value = true
  running.value = false
  poolBusy.value = false
  poolStatus.value = status
  nextPayout.value = null
  blockHeld.value = false
  unpaidWeight.value = null
}

function stopMiningFromShell() {
  stopMining(reserving.value ? 'Mining canceled before it started.' : 'Mining stopped.')
}
defineExpose({ stopMiningFromShell })
watch(canStop, active => emit('mining-active', Boolean(active)))

async function stopFromControl() {
  stopMiningFromShell()
  await nextTick()
  poolStatusElement.value?.focus({ preventScroll: true })
  poolStatusElement.value?.scrollIntoView({ block: 'center', behavior: 'instant' })
}

function whenPageHides() {
  if (running.value || poolBusy.value) stopMining()
}

function formatAmount(value) {
  const atoms = BigInt(value)
  const units = BigInt(atomicUnits.value)
  const fraction = (atoms % units).toString().padStart(atomicUnits.value.length - 1, '0').replace(/0+$/, '')
  return (atoms / units).toString() + (fraction ? '.' + fraction : '')
}

async function loadPoolTerms() {
  if (!termsAddress.value || termsLoading.value || reviewed.value) return
  const request = new AbortController()
  termsRequest = request
  termsLoading.value = true
  termsError.value = ''
  try {
    const options = { signal: request.signal }
    const response = props.linkedWallet ? await poolAction({ action: 'review' }, options) : await requestMining(poolEndpoint, options)
    if (!request.signal.aborted) reviewed.value = response
  } catch (failure) {
    if (!request.signal.aborted) termsError.value = failure.data?.error || 'The mining pool could not be reached.'
  } finally {
    if (termsRequest === request) {
      termsRequest = undefined
      termsLoading.value = false
    }
  }
}

watch([termsAddress, reviewed], ([address, terms], [previousAddress]) => {
  if (address !== previousAddress && termsRequest) {
    termsRequest.abort()
    termsRequest = undefined
    termsLoading.value = false
  }
  if (address && !terms && !termsError.value) void loadPoolTerms()
})

async function reserveSession(attempt) {
  reserving.value = true
  try {
    const session = await poolAction({ action: 'start', ...reviewed.value })
      .catch(failure => { throw poolRpcError('start', failure) })
    if (attempt !== epoch) {
      await releaseSession(session.sessionId)
      return null
    }
    poolSession = session.sessionId
    if (session.awaitingActivation) {
      await poolAction({ action: 'activate', sessionId: session.sessionId })
      if (attempt !== epoch) return null
    }
    return session
  } finally {
    reserving.value = false
    canceling.value = false
  }
}

async function startMining(event) {
  if (!props.active || !reviewed.value || poolBusy.value || reserving.value || releaseState.value !== 'idle' ||
      running.value || document.hidden || !gpu.value) return
  const attempt = ++epoch
  const hadFocus = document.activeElement === event.currentTarget
  poolBusy.value = true
  poolError.value = ''
  poolStatus.value = 'Requesting a mining session…'
  accepted.value = null
  payout.value = null
  payoutStatus.value = null
  nextPayout.value = null
  blockHeld.value = false
  try {
    let sessionStarted = performance.now()
    const reservation = reserveSession(attempt)
    if (hadFocus) {
      await nextTick()
      if (document.activeElement === document.body && attempt === epoch) stopControl.value?.focus()
    }
    let session = await reservation
    if (!session || attempt !== epoch) return
    atomicUnits.value = session.atomicUnitsPerCoin
    async function renewSession(previousEnded) {
      if (attempt !== epoch) return
      const previous = poolSession
      poolSession = null
      if (!previousEnded) {
        await releaseSession(previous)
        if (attempt !== epoch) return
        if (releaseState.value !== 'idle') throw new Error('Release the previous pool session before mining again.')
      }
      const replacementStarted = performance.now()
      const replacement = await reserveSession(attempt)
      if (!replacement || attempt !== epoch) return
      if (replacement.workerId !== session.workerId || replacement.atomicUnitsPerCoin !== session.atomicUnitsPerCoin) {
        throw new Error('The pool worker changed. Review pool terms and start again.')
      }
      session = replacement
      sessionStarted = replacementStarted
    }
    miner = new BrowserPoolMiner({
      async beforeJob() {
        if (performance.now() - sessionStarted >= renewAfterMs) await renewSession(false)
      },
      rpc: {
        call(action, params, { signal }) {
          const body = { action, sessionId: session.sessionId }
          if (action === 'submitminingshare') {
            body.jobId = params[0]
            body.nonce = params[2]
          }
          return poolAction(body, { signal }).catch((failure) => {
            throw poolRpcError(action, failure)
          })
        },
      },
      onState(state) {
        if (attempt !== epoch) return
        if (state.running) {
          running.value = true
          poolStatus.value = state.status
        }
        if ((state.workerStats || state.shareResult) && Number.isSafeInteger(state.acceptedShares)) {
          accepted.value = state.acceptedShares
        }
        if (state.workerStats) {
          unpaidWeight.value = poolUnpaidWeight(state.workerStats)
          nextPayout.value = poolWorkerPayout(state.workerStats)
        }
        if (state.poolInfo) blockHeld.value = state.poolInfo.block_held === true
        if (state.shareResult?.block_found) {
          if (state.shareResult.payout) {
            payout.value = state.shareResult.payout
            emit('payout', payout.value.txid)
          }
          payoutStatus.value = state.shareResult.payoutStatus
          if (payoutStatus.value === 'node-changed' || payoutStatus.value === 'unavailable') {
            reviewed.value = null
            accepted.value = null
          }
        }
        // BrowserPoolMiner.start resets its own state before starting a worker.
        if (state.running === false && running.value) {
          const hadFocus = document.activeElement === stopControl.value
          stopMining()
          if (state.status !== 'Stopped') {
            reviewed.value = null
            accepted.value = null
            poolError.value = state.status
            const stopped = epoch
            if (hadFocus) void nextTick(() => {
              if (epoch === stopped && props.active && !document.hidden && document.hasFocus() &&
                  document.activeElement === document.body) poolErrorElement.value?.focus()
            })
          }
        }
      },
      async onBlock() {
        if (attempt !== epoch) return
        const status = payoutStatus.value
        if (status === 'confirmed' || status === 'none') {
          poolStatus.value = 'Block found. Getting new mining work…'
          await renewSession(true)
          return
        }
        const hadFocus = document.activeElement === stopControl.value
        stopMining('Mining stopped. Check payout history and review pool terms before restarting.')
        if (hadFocus) {
          await nextTick()
          if (props.active && !document.hidden && document.hasFocus() && document.activeElement === document.body) {
            poolStatusElement.value?.focus()
          }
        }
      },
    })
    miner.setIntensity(intensity.value)
    await miner.start(session.workerId, session.descriptor, session.terms)
  } catch (failure) {
    if (attempt === epoch) {
      reviewed.value = null
      stopMining('Mining could not start.')
      poolError.value = failure.data?.error || failure.message || 'The mining pool could not be reached.'
    }
  } finally {
    if (attempt === epoch) poolBusy.value = false
  }
}


function showLink(value) {
  link.value = value
  address.value = value.address ?? ''
}

async function load() {
  profileRequested = true
  loading.value = true
  error.value = ''
  try {
    showLink(await requestMining(endpoint))
  } catch {
    error.value = 'Your mining address could not be loaded.'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  gpu.value = Boolean(navigator.gpu)
  window.addEventListener('pagehide', whenPageHides)
  if (props.active && !props.linkedWallet) void load()
})
watch(() => props.active, active => {
  if (active && !props.linkedWallet && !profileRequested) void load()
})
onBeforeUnmount(() => {
  accountActive = false
  termsRequest?.abort()
  window.removeEventListener('pagehide', whenPageHides)
  if (canStop.value) emit('mining-active', false)
  stopMining()
})

async function save(value) {
  if (busy.value || !link.value) return
  message.value = ''
  error.value = ''
  if (value !== null) {
    try {
      decodeTyped(value, link.value.profile.addressHrp)
    } catch (failure) {
      if (!(failure instanceof XpiAddrError)) throw failure
      error.value = 'Enter a valid native Vase receiving address for this profile.'
      return
    }
  }
  stopMining('')
  reviewed.value = null
  termsError.value = ''
  payout.value = null
  payoutStatus.value = null
  accepted.value = null
  unpaidWeight.value = null
  busy.value = true
  try {
    showLink(await requestMining(endpoint, {
      method: 'PUT',
      body: { profileId: link.value.profile.id, address: value },
    }))
    message.value = value === null ? 'Receiving address unlinked.' : 'Receiving address linked.'
  } catch (failure) {
    error.value = failure.statusCode === 400 && failure.data?.error
      ? failure.data.error
      : 'Your mining address could not be saved. Try again.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="member-mining" aria-labelledby="member-mining-heading">
    <h2 v-if="!compactHeading" id="member-mining-heading" tabindex="-1">Mining and payouts</h2>
    <template v-if="link?.poolAvailable">
      <p>You can mine for your first test XPI on {{ peerTestnet ? 'Lotus testnet' : 'private regtest' }}. Test XPI has no cash value.</p>
      <p v-if="!gpu" role="status">Mining needs WebGPU. You can still open Receive in Vase and ask someone to send you test XPI on the same network.</p>
      <p v-else-if="!link.address">Open Receive in Vase and link the address here. Then review the pool terms and choose when to start mining.</p>
    </template>
    <p v-else-if="!loading && link">Linking a receiving address is optional. Browser mining is unavailable in this preview.</p>
    <p v-if="!linkedWallet && (memberPoolWallet || (!link?.poolAvailable && reviewWallet))"><a :href="memberPoolWallet || reviewWallet" target="_blank" rel="noopener noreferrer">{{ hostedReview ? 'Open Vase on testnet (new tab)' : (peerTestnet && memberPoolWallet) ? 'Check Vase testnet status (new tab)' : 'Open private Vase Web (new tab)' }}</a></p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">Loading mining profile…</p>
    <button v-else-if="!link" type="button" class="secondary-action" @click="load">Retry</button>
    <template v-else>
      <template v-if="!linkedWallet">
        <details class="network-details">
          <summary>Network details</summary>
          <dl>
            <div><dt>Profile</dt><dd><code>{{ link.profile.id }}</code></dd></div>
            <div><dt>Network</dt><dd>{{ link.profile.network }} · <code>{{ link.profile.caip2 }}</code></dd></div>
            <div><dt>Genesis block</dt><dd><code>{{ link.profile.genesis }}</code></dd></div>
            <div><dt>Signing ChainID</dt><dd><code>{{ link.profile.signingChainId }}</code></dd></div>
          </dl>
        </details>
        <p id="member-mining-hint">
          <template v-if="peerTestnet">You need an existing <code>{{ link.profile.addressHrp }}1…</code> receiving address from a wallet you control on this testnet.</template>
          <template v-else>Copy the <code>{{ link.profile.addressHrp }}1…</code> receiving address from a Vase wallet you control.</template>
        </p>
        <p v-if="link.address">Linked address <code :title="link.address" :aria-label="link.address">{{ link.address.slice(0, 12) }}…{{ link.address.slice(-8) }}</code></p>
        <p v-else>No receiving address linked.</p>
        <form @submit.prevent="save(address.trim())">
          <label for="member-mining-address">{{ peerTestnet ? 'Testnet receiving address' : 'Vase receiving address' }}</label>
          <input id="member-mining-address" v-model="address" type="text" autocomplete="off"
            autocapitalize="none" spellcheck="false" aria-describedby="member-mining-hint" required :disabled="busy">
          <div class="actions">
            <button type="submit" :disabled="busy || !address.trim() || address.trim() === link.address">
              {{ link.address ? 'Update receiving address' : 'Link receiving address' }}
            </button>
            <button v-if="link.address" type="button" class="secondary-action" :disabled="busy" @click="save(null)">
              Unlink receiving address
            </button>
          </div>
        </form>
      </template>
      <section v-if="link.address && link.poolAvailable" aria-labelledby="member-pool-heading" class="mining-controls">
        <h3 id="member-pool-heading">Browser mining</h3>
        <p>Mining stays on while this page is open. Lower intensity leaves more time for other GPU work.</p>
        <div class="intensity">
          <label for="gpu-intensity">GPU intensity</label>
          <span aria-hidden="true">{{ intensity }}%</span>
          <input id="gpu-intensity" type="range" min="10" max="100" step="5"
            :value="intensity" :aria-valuetext="intensity + '% mining intensity'" @input="setIntensity">
        </div>
        <p v-if="reviewed">{{ t('memberMining.terms', { fee: reviewed.terms.feeBps / 100 }) }}</p>
        <p v-else-if="termsLoading" role="status">Loading pool terms…</p>
        <p v-if="termsError" role="alert">{{ termsError }}</p>
        <div class="actions">
          <button v-if="termsError" type="button" class="secondary-action" :disabled="termsLoading" @click="loadPoolTerms">Retry loading terms</button>
          <button v-if="!canStop" ref="startControl" type="button"
            :disabled="!reviewed || busy || poolBusy || reserving || releaseState !== 'idle' || !gpu"
            @click="startMining">Start mining</button>
          <button v-if="canStop" ref="stopControl" type="button" @click="stopFromControl">Stop mining</button>
        </div>
        <p v-if="poolStatus" ref="poolStatusElement" tabindex="-1" role="status">{{ poolStatus }}</p>
        <p v-if="running && blockHeld" role="status">{{ t('memberMining.heldBlock') }}</p>
        <template v-if="releaseState === 'failed'">
          <p role="alert">Mining has stopped here. The pool did not confirm that it released this session.</p>
          <button ref="retryControl" type="button" class="secondary-action" @click="retryRelease">Retry releasing session</button>
        </template>
        <p v-if="poolError" ref="poolErrorElement" role="alert" tabindex="-1">{{ poolError }}</p>
        <dl v-if="accepted !== null || payout || unpaidWeight !== null || nextPayout">
          <div v-if="accepted !== null"><dt>Shares accepted for this worker</dt><dd>{{ accepted }}</dd></div>
          <div v-if="unpaidWeight !== null"><dt>{{ t('memberMining.unpaid') }}</dt><dd>{{ unpaidWeight }}</dd></div>
          <div v-if="nextPayout">
            <dt>{{ t('memberMining.estimate') }}</dt>
            <dd v-if="nextPayout.eligible">{{ formatAmount(nextPayout.atoms) }} test XPI</dd>
            <dd v-else>{{ t('memberMining.noExpectedPayment') }}</dd>
          </div>
          <div><dt>Latest payout from this tab</dt><dd>{{ payout ? formatAmount(payout.atoms) + ' test XPI' : payoutStatus === 'unavailable' ? 'Could not verify' : 'None yet' }}</dd></div>
          <div v-if="payout">
            <dt>Reward transaction at block {{ payout.height }}</dt>
            <dd>
              <a v-if="memberPoolExplorer" class="payout-link"
                :href="memberPoolExplorer + '/#/transactions/by-id/' + payout.txid"
                target="_blank" rel="noopener noreferrer">View this payout in the explorer (new tab)</a>
              <code v-else>{{ payout.txid }}</code>
            </dd>
          </div>
        </dl>
        <p v-if="payout">A mining reward can be confirmed before it is ready to spend in Vase. <template v-if="!peerTestnet">Check Payments in Vase for other payouts.</template></p>
      </section>
      <MemberPayoutHistory v-if="!linkedWallet && link.address && link.historyAvailable" :key="link.address" :receipt="payout?.txid" :testnet="peerTestnet && !hostedReview" :fetch-page="requestMining" />
    </template>
  </section>
</template>

<style scoped>
.mining-controls { margin-block-start: 1.5rem; }
.member-mining { margin-block: 1.5rem; max-inline-size: 36rem; }
.network-details summary { min-block-size: 44px; align-content: center; cursor: pointer; }
form, dl { display: grid; gap: .5rem; }
dt { font-weight: 600; }
dd { margin: 0; }
code { overflow-wrap: anywhere; }
.payout-link { display: flex; align-items: center; min-block-size: 44px; }
.intensity {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  column-gap: .75rem;
  max-inline-size: 26rem;
  margin-block: 1rem;
}
.intensity input {
  grid-column: 1 / -1;
  inline-size: 100%;
  margin: 0;
  padding: 0;
  accent-color: #54244e;
}
.intensity span { font-variant-numeric: tabular-nums; }
input, button {
  min-block-size: 44px;
  padding: .6rem .9rem;
  font: inherit;
}
input { min-inline-size: 0; }
.actions { display: flex; flex-wrap: wrap; gap: .5rem; }
button {
  border: 1px solid #54244e;
  border-radius: .4rem;
  background: #54244e;
  color: white;
}
button.secondary-action { background: transparent; color: #54244e; }
button:disabled { opacity: .6; }
</style>
