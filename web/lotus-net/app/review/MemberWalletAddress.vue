<script setup>
import MemberPayoutHistory from './MemberPayoutHistory.vue'
import MemberMining from './MemberMining.vue'

const props = defineProps({ email: { type: String, required: true }, separateMining: Boolean, showWallet: Boolean, showMining: Boolean })
const emit = defineEmits(['session-changed', 'mining-capability', 'mining-active'])
const endpoint = '/api/member/wallet-address'
const { publicWallet, reviewPeerWallet } = useRuntimeConfig().public
const walletURL = publicWallet || reviewPeerWallet
const saved = shallowRef(null)
const address = ref('')
const input = ref(null)
const editingAddress = ref(false)
const changeAddressButton = ref(null)
const miningPanel = ref(null)
defineExpose({ stopMiningFromShell: () => miningPanel.value?.stopMiningFromShell() })
const addressHeading = ref(null)
const busy = ref(false)
const retrying = ref(false)
const message = ref('')
const error = ref('')
const lifetime = new AbortController()
const miningReceipt = ref(null)
const requestNotice = ref('')
const showRequestText = ref(false)
const requestField = ref(null)
const copyingRequest = ref(false)
const paymentRequest = computed(() => {
  if (!saved.value?.address) return ''
  const { address, profile } = saved.value
  return [
    'Could you send me test XPI in Vase?',
    'Lotus testnet: ' + profile.id,
    'Block-one checkpoint: ' + profile.checkpoint,
    'Receiving address: ' + address,
  ].join('\n')
})

function resetAccount() {
  saved.value = null
  address.value = ''
  editingAddress.value = false
  emit('session-changed')
}

function sessionChanged(failure) {
  if (failure.statusCode !== 401) return false
  resetAccount()
  return true
}

function useAddressState(next) {
  if (lifetime.signal.aborted) return false
  if (next.email !== props.email) {
    resetAccount()
    return false
  }
  if (next.scope !== saved.value?.scope) miningReceipt.value = null
  saved.value = next
  editingAddress.value = false
  return true
}

async function load() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const request = new AbortController()
  const abort = () => request.abort()
  lifetime.signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 10_000)
  try {
    useAddressState(await $fetch(endpoint, { signal: request.signal, retry: 0 }))
  } catch (failure) {
    if (!lifetime.signal.aborted && !sessionChanged(failure)) error.value = 'Could not load the receiving address. Try again.'
  } finally {
    clearTimeout(timeout)
    lifetime.signal.removeEventListener('abort', abort)
    busy.value = false
  }
}

async function retryLoad(event) {
  if (busy.value) return
  const retryButton = event.currentTarget
  const retryHadFocus = document.activeElement === retryButton
  retrying.value = true
  try {
    await load()
    if (saved.value && retryHadFocus) {
      await nextTick()
      if (document.activeElement === retryButton ||
          (!retryButton.isConnected && document.activeElement === document.body)) {
        const control = input.value ?? changeAddressButton.value
        control?.focus()
      }
    }
  } finally {
    retrying.value = false
  }
}

async function editAddress() {
  if (busy.value || editingAddress.value) return
  editingAddress.value = true
  address.value = ''
  error.value = ''
  message.value = ''
  await nextTick()
  input.value?.focus()
}

async function cancelAddressEdit() {
  if (busy.value) return
  editingAddress.value = false
  address.value = ''
  error.value = ''
  await nextTick()
  changeAddressButton.value?.focus()
}

async function fetchPayouts(path, options) {
  const scope = saved.value?.scope
  try {
    const page = await $fetch(path, options)
    if (page.scope !== scope || saved.value?.scope !== scope) {
      throw { data: { error: 'The saved Vase address changed. Refresh your account.' } }
    }
    return page
  } catch (failure) {
    if (!options.signal?.aborted) sessionChanged(failure)
    throw failure
  }
}

async function save(value) {
  if (!saved.value || busy.value || (value !== null && !value.trim())) return
  const scope = saved.value.scope
  busy.value = true
  message.value = ''
  error.value = ''
  try {
    const next = await $fetch(endpoint, {
      method: 'PUT', body: { address: value, scope }, signal: lifetime.signal,
    })
    if (!useAddressState(next)) return
    address.value = ''
    message.value = saved.value.address ? 'Receiving address saved.' : 'Receiving address removed.'
    await nextTick()
    if (value === null) input.value?.focus()
    else addressHeading.value?.focus({ preventScroll: true })
  } catch (failure) {
    if (lifetime.signal.aborted || sessionChanged(failure)) return
    if (failure.statusCode === 409) {
      saved.value = null
      address.value = ''
      busy.value = false
      await load()
      if (saved.value) {
        error.value = 'The saved address changed. Check the current address before trying again.'
        await nextTick()
        const control = input.value ?? changeAddressButton.value
        control?.focus()
      }
      return
    }
    error.value = failure.statusCode === 400
      ? 'Paste the testnet receiving address shown in Vase.' : 'Could not save the receiving address. Try again.'
  } finally {
    busy.value = false
  }
}

async function copyPaymentRequest() {
  if (copyingRequest.value || busy.value || !paymentRequest.value) return
  const text = paymentRequest.value
  copyingRequest.value = true
  requestNotice.value = ''
  try {
    await navigator.clipboard.writeText(text)
    if (paymentRequest.value === text) requestNotice.value = 'Test payment request copied.'
  } catch {
    if (paymentRequest.value !== text) return
    showRequestText.value = true
    requestNotice.value = 'Select and copy this test payment request.'
    await nextTick()
    requestField.value?.focus()
    requestField.value?.select()
  } finally {
    copyingRequest.value = false
  }
}

watch(paymentRequest, () => {
  requestNotice.value = ''
  showRequestText.value = false
})
watch(saved, value => {
  emit('mining-capability', value?.miningWorker ? { addressSaved: Boolean(value.address) } : null)
})
onMounted(load)
onBeforeUnmount(() => lifetime.abort())
</script>

<template>
  <section v-show="!separateMining || showWallet" class="wallet-link" aria-labelledby="vase-address">
    <h2 id="vase-address" ref="addressHeading" tabindex="-1">Vase receiving address</h2>
    <p v-if="!saved?.address">Open Receive in Vase, then paste your testnet address here.</p>
    <p role="alert">{{ error }}</p>
    <p role="status">{{ message }}</p>
    <template v-if="saved">
      <div v-if="saved.address" class="saved-wallet">
        <div class="saved-address">
          <div class="saved-address-header">
            <p><strong>Saved address</strong></p>
            <div class="wallet-link-actions">
              <button v-if="!editingAddress" ref="changeAddressButton" type="button" :aria-disabled="busy"
                @click="editAddress">Change address</button>
              <button class="remove-address" type="button" :aria-disabled="busy" aria-label="Remove receiving address"
                @click="save(null)"><span aria-hidden="true">×</span> Remove</button>
            </div>
          </div>
          <code>{{ saved.address }}</code>
        </div>
        <div class="wallet-link-actions">
          <button class="primary" type="button" :aria-disabled="copyingRequest || busy" @click="copyPaymentRequest">Copy test payment request</button>
          <a v-if="walletURL" class="wallet-launch" :href="walletURL" target="_blank" rel="noopener noreferrer">Open Vase on testnet (new tab)</a>
        </div>
        <textarea v-if="showRequestText" ref="requestField" :value="paymentRequest"
          aria-label="Test payment request" rows="5" readonly></textarea>
        <p role="status">{{ requestNotice }}</p>
        <NuxtLink v-if="separateMining && saved.miningWorker" class="wallet-launch" to="#member-mining-heading">Go to Mining Pool</NuxtLink>
      </div>
      <p v-else-if="walletURL"><a class="wallet-launch" :href="walletURL" target="_blank" rel="noopener noreferrer">Open Vase on testnet (new tab)</a></p>
      <form v-if="!saved.address || editingAddress" class="address-settings" :class="{ 'address-settings-existing': saved.address }" @submit.prevent="save(address)">
        <label for="vase-address-input">{{ saved.address ? 'New testnet receiving address' : 'Testnet receiving address' }}</label>
        <input id="vase-address-input" ref="input" v-model="address" spellcheck="false"
          autocapitalize="none" autocomplete="off" required>
        <div class="wallet-link-actions">
          <button :class="{ primary: !saved.address }" type="submit" :aria-disabled="busy">{{ saved.address ? 'Update receiving address' : 'Save receiving address' }}</button>
          <button v-if="saved.address" type="button" :aria-disabled="busy" @click="cancelAddressEdit">Cancel</button>
        </div>
      </form>
    </template>
    <button v-else-if="error || retrying" type="button" :aria-disabled="busy" @click="retryLoad">Try again</button>
    <p v-else>Loading receiving address…</p>
  </section>
  <div v-show="!separateMining || showMining" class="wallet-mining">
    <h2 v-if="separateMining" id="member-mining-heading" class="wallet-mining-title" tabindex="-1">Mining Pool</h2>
    <section v-if="separateMining && (!saved?.address || !saved.miningWorker)" class="wallet-link" aria-labelledby="member-mining-heading">
      <p v-if="!saved && error">{{ error }}</p>
      <p v-else-if="!saved">Loading mining availability…</p>
      <p v-else-if="!saved.miningWorker">Browser mining is unavailable for this account.</p>
      <template v-else>
        <p>Save your Vase receiving address to mine test XPI and track payouts.</p>
        <NuxtLink class="wallet-launch" to="#vase-address">Save a receiving address</NuxtLink>
      </template>
    </section>
    <MemberMining v-if="saved?.address && saved.miningWorker" ref="miningPanel" :key="'miner-' + saved.scope" :linked-wallet="saved" :compact-heading="separateMining" :active="!separateMining || showMining"
      @session-changed="resetAccount" @payout="miningReceipt = $event" @mining-active="emit('mining-active', $event)" />
    <MemberPayoutHistory v-if="saved?.address && saved.miningPayouts" :key="saved.scope" :receipt="miningReceipt" :fetch-page="fetchPayouts" />
  </div>
</template>

<style scoped>
.wallet-link, form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .65rem;
}
.wallet-link {
  max-inline-size: 39rem;
}
.wallet-link h2, .wallet-mining-title { margin-block: 0 .7rem; padding: 0; border: 0; }
.saved-wallet {
  display: grid;
  gap: .7rem;
  padding: 1rem;
  border: 1px solid #e4d7e7;
  border-radius: .7rem;
  background: #faf6fb;
}
.saved-address { display: grid; gap: .2rem; }
.saved-address-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: .35rem .75rem;
}
.saved-address code { font-size: .95em; }
.address-settings-existing {
  margin-block-start: .25rem;
  padding-block-start: .9rem;
  border-block-start: 1px solid #e4d7e7;
}
.wallet-launch { display: inline-flex; align-items: center; min-block-size: 44px; justify-self: start; }
:is(h2, p, label, button, code) { overflow-wrap: anywhere; }
:is(h2, p) { margin: 0; }
p:empty { position: absolute; }
input, button {
  min-inline-size: 0;
  min-block-size: 44px;
  font: inherit;
  padding: .6rem;
}
.wallet-link-actions {
  display: flex;
  flex-wrap: wrap;
  gap: .5rem;
}
button {
  justify-self: start;
  max-inline-size: 100%;
  border: 1px solid #674668;
  border-radius: .5rem;
  background: #fff;
  color: #54244e;
}
button.remove-address { border-color: transparent; background: transparent; text-decoration: underline; }
button.primary { background: #54244e; border-color: #54244e; color: #fff; }
textarea {
  box-sizing: border-box;
  inline-size: 100%;
  padding: .6rem;
  font: inherit;
  overflow-wrap: anywhere;
}
button[aria-disabled="true"] { opacity: .65; }
</style>
