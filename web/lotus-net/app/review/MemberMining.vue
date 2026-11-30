<script setup>
import MemberPayoutHistory from './MemberPayoutHistory.vue'
import { BrowserPoolMiner } from '../../../../wallets/node-pwa/src/lib/browser-pool-miner.js'
import { decodeTyped, XpiAddrError } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const props = defineProps({ session: String, linkedWallet: Object })
const emit = defineEmits(['session-changed', 'payout'])
const endpoint = '/api/member/mining'
const { memberPoolWallet, memberPoolExplorer, reviewWallet, hostedReview } = useRuntimeConfig().public
const link = ref(props.linkedWallet ? { ...props.linkedWallet, poolAvailable: true } : null)
const peerTestnet = computed(() => link.value?.profile.network === 'test')
const address = ref('')
const loading = ref(!props.linkedWallet)
const busy = ref(false)
const message = ref('')
const error = ref('')
const poolEndpoint = endpoint + '/pool'
const reviewed = ref(null)
const running = ref(false)
const poolBusy = ref(false)
const reserving = ref(false)
const canceling = ref(false)
const canStop = computed(() => running.value || (reviewed.value && poolBusy.value && !canceling.value))
const releaseState = ref('idle')
const poolStatus = ref('')
const poolStatusElement = ref(null)
const payoutLink = ref(null)
const stopControl = ref(null)
const startControl = ref(null)
const reviewControl = ref(null)
const retryControl = ref(null)
const poolError = ref('')
const accepted = ref(null)
const estimate = ref(null)
const payout = ref(null)
const payoutStatus = ref(null)
const atomicUnits = ref('1')
const gpu = ref(false)
let epoch = 0
let poolSession = null
let sessionToRelease = null
let miner = null
let accountActive = true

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
  estimate.value = null
}

async function stopFromControl() {
  stopMining(reserving.value ? 'Mining canceled before it started.' : 'Mining stopped.')
  await nextTick()
  poolStatusElement.value?.focus({ preventScroll: true })
  poolStatusElement.value?.scrollIntoView({ block: 'center', behavior: 'instant' })
}

function whenHidden() {
  if (document.hidden && (running.value || poolBusy.value)) stopMining('Mining stopped when you left this tab.')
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

async function reviewPool() {
  reviewed.value = null
  const attempt = ++epoch
  poolBusy.value = true
  poolError.value = ''
  poolStatus.value = ''
  try {
    const response = props.linkedWallet ? await poolAction({ action: 'review' }) : await requestMining(poolEndpoint)
    if (attempt === epoch) reviewed.value = response
  } catch (failure) {
    if (attempt === epoch) poolError.value = failure.data?.error || 'The mining pool could not be reached.'
  } finally {
    if (attempt === epoch) poolBusy.value = false
  }
}

async function reserveSession(attempt) {
  reserving.value = true
  try {
    const session = await poolAction({ action: 'start', ...reviewed.value })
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
  if (!reviewed.value || poolBusy.value || reserving.value || releaseState.value !== 'idle' ||
      running.value || document.hidden || !gpu.value) return
  const attempt = ++epoch
  const hadFocus = document.activeElement === event.currentTarget
  poolBusy.value = true
  poolError.value = ''
  poolStatus.value = 'Requesting a mining session…'
  accepted.value = null
  payout.value = null
  payoutStatus.value = null
  estimate.value = null
  try {
    const reservation = reserveSession(attempt)
    if (hadFocus) {
      await nextTick()
      if (document.activeElement === document.body && attempt === epoch) stopControl.value?.focus()
    }
    const session = await reservation
    if (!session || attempt !== epoch) return
    atomicUnits.value = session.atomicUnitsPerCoin
    miner = new BrowserPoolMiner({
      rpc: {
        call(action, params, { signal }) {
          const body = { action, sessionId: session.sessionId }
          if (action === 'submitminingshare') {
            body.jobId = params[0]
            body.nonce = params[2]
          }
          return poolAction(body, { signal }).catch((failure) => {
            throw new Error(failure.data?.error || 'The mining pool could not be reached.')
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
        if (/^[0-9]+$/.test(state.poolJob?.estimatedAtoms ?? '')) estimate.value = state.poolJob.estimatedAtoms
        if (state.shareResult?.block_found) {
          payout.value = state.shareResult.payout ?? null
          if (payout.value) emit('payout', payout.value.txid)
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
              if (epoch === stopped && document.activeElement === document.body) reviewControl.value?.focus()
            })
          }
        }
      },
      async onBlock() {
        if (attempt !== epoch) return
        const hadFocus = document.activeElement === stopControl.value
        const status = {
          confirmed: 'The node confirmed a test payout. Mining stopped after one block.',
          none: 'The node accepted your work. This block did not pay your address. Your share can count toward a later block.',
          unavailable: 'The node found a block. Check payout history for the reward and review the pool terms before starting again.',
          'node-changed': 'The node accepted a block before it changed. Check payout history for the reward and review the pool terms before starting again.',
        }
        stopMining(status[payoutStatus.value] ?? status.unavailable)
        const stopped = epoch
        if (hadFocus) {
          await nextTick()
          if (epoch === stopped && document.activeElement === document.body) {
            const target = payoutLink.value ?? poolStatusElement.value
            target?.focus({ preventScroll: true })
            target?.scrollIntoView({ block: 'center', behavior: 'instant' })
          }
        }
      },
    })
    await miner.start(session.workerId, session.descriptor, session.terms)
  } catch (failure) {
    if (attempt === epoch) {
      reviewed.value = null
      stopMining('Mining could not start.')
      poolError.value = failure.data?.error || 'The mining pool could not be reached.'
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
  document.addEventListener('visibilitychange', whenHidden)
  window.addEventListener('pagehide', whenPageHides)
  if (!props.linkedWallet) load()
})
onBeforeUnmount(() => {
  accountActive = false
  document.removeEventListener('visibilitychange', whenHidden)
  window.removeEventListener('pagehide', whenPageHides)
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
  payout.value = null
  payoutStatus.value = null
  accepted.value = null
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
    <h2 id="member-mining-heading" tabindex="-1">Mining and payouts</h2>
    <template v-if="link?.poolAvailable">
      <p>You can mine for your first test XPI on {{ peerTestnet ? 'Lotus testnet' : 'private regtest' }}. Test XPI has no cash value.</p>
      <p v-if="!gpu" role="status">Mining needs WebGPU. You can still open Receive in Vase and ask someone to send you test XPI on the same network.</p>
      <p v-else-if="!link.address">You can make a receiving address in Vase with an empty wallet. Link that address here, review the pool terms, and choose when to start mining.</p>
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
        <p>Mining uses your graphics processor and can drain your battery. Mining stops if you leave this tab or if this tab finds a block. The pool can still pay for accepted work after you stop.</p>
        <div class="actions">
          <button ref="reviewControl" type="button" class="secondary-action" :disabled="busy || poolBusy || reserving || running"
            @click="reviewPool">Review pool terms</button>
          <button v-if="reviewed && !canStop" ref="startControl" type="button"
            :disabled="busy || poolBusy || reserving || releaseState !== 'idle' || !gpu"
            @click="startMining">Start mining</button>
          <button v-if="canStop" ref="stopControl" type="button" @click="stopFromControl">Stop mining</button>
        </div>
        <p v-if="poolStatus" ref="poolStatusElement" tabindex="-1" role="status">{{ poolStatus }}</p>
        <template v-if="releaseState === 'failed'">
          <p role="alert">Mining has stopped here. The pool did not confirm that it released this session.</p>
          <button ref="retryControl" type="button" class="secondary-action" @click="retryRelease">Retry releasing session</button>
        </template>
        <p v-if="reviewed">Pool fee {{ reviewed.terms.feeBps / 100 }}%. Rewards are split using the pool’s most recent
          {{ reviewed.terms.window }} shares. Accepted work earns a share of a block reward only if the work is still in that window when the pool finds a block. If the test node restarts, the share count resets and unpaid work can be lost.</p>
        <p v-if="poolError" role="alert">{{ poolError }}</p>
        <dl v-if="accepted !== null">
          <div><dt>Shares accepted for this worker</dt><dd>{{ accepted }}</dd></div>
          <div v-if="estimate !== null"><dt>Estimated reward on the current job</dt><dd>{{ formatAmount(estimate) }} test XPI</dd></div>
          <div><dt>Payout in the block this tab found</dt><dd>{{ payout ? formatAmount(payout.atoms) + ' test XPI' : payoutStatus === 'unavailable' ? 'Could not verify' : 'None yet' }}</dd></div>
          <div v-if="payout">
            <dt>Reward transaction at block {{ payout.height }}</dt>
            <dd>
              <a v-if="memberPoolExplorer" ref="payoutLink" class="payout-link"
                :href="memberPoolExplorer + '/#/transactions/by-id/' + payout.txid"
                target="_blank" rel="noopener noreferrer">View this payout in the explorer (new tab)</a>
              <code>{{ payout.txid }}</code>
            </dd>
          </div>
        </dl>
        <p v-if="payout">A confirmed mining reward needs more blocks before you can spend it. <template v-if="linkedWallet?.miningPayouts || (!linkedWallet && link.historyAvailable)">Refresh payouts below to check how many blocks remain.</template><template v-else-if="!peerTestnet">Check Payments in Vase for other payouts.</template></p>
      </section>
      <MemberPayoutHistory v-if="link.address && link.historyAvailable" :key="link.address" :receipt="payout?.txid" :testnet="peerTestnet && !hostedReview" :fetch-page="requestMining" />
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
