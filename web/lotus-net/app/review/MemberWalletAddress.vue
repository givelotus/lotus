<script setup>
import MemberPayoutHistory from './MemberPayoutHistory.vue'
import MemberMining from './MemberMining.vue'
import UiAlert from '../components/ui/UiAlert.vue'
import UiButton from '../components/ui/UiButton.vue'
import UiCard from '../components/ui/UiCard.vue'
import UiFormField from '../components/ui/UiFormField.vue'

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
const loadError = ref('')
const formError = ref('')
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
  loadError.value = ''
  formError.value = ''
  message.value = ''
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
  loadError.value = ''
  const request = new AbortController()
  const abort = () => request.abort()
  lifetime.signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 10_000)
  try {
    useAddressState(await $fetch(endpoint, { signal: request.signal, retry: 0 }))
  } catch (failure) {
    if (!lifetime.signal.aborted && !sessionChanged(failure)) loadError.value = 'Could not load the receiving address. Try again.'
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
  loadError.value = ''
  formError.value = ''
  message.value = ''
  await nextTick()
  input.value?.focus()
}

async function cancelAddressEdit() {
  if (busy.value) return
  editingAddress.value = false
  address.value = ''
  formError.value = ''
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
  loadError.value = ''
  formError.value = ''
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
        loadError.value = 'The saved address changed. Check the current address before trying again.'
        await nextTick()
        const control = input.value ?? changeAddressButton.value
        control?.focus()
      }
      return
    }
    const text = failure.statusCode === 400
      ? 'Paste the testnet receiving address shown in Vase.'
      : 'Could not save the receiving address. Try again.'
    if (value === null) loadError.value = text
    else formError.value = text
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
    <UiAlert v-if="loadError" tone="danger">{{ loadError }}</UiAlert>
    <UiAlert v-if="message" tone="success">{{ message }}</UiAlert>
    <template v-if="saved">
      <UiCard v-if="saved.address" tone="tinted" title="Saved address" title-tag="p">
        <template #actions>
          <UiButton
            v-if="!editingAddress"
            ref="changeAddressButton"
            variant="secondary"
            :aria-disabled="busy"
            @click="editAddress"
          >Change address</UiButton>
          <UiButton
            variant="danger-ghost"
            :aria-disabled="busy"
            aria-label="Remove receiving address"
            @click="save(null)"
          ><span aria-hidden="true">×</span> Remove</UiButton>
        </template>
        <code class="saved-address-pill">{{ saved.address }}</code>
        <div class="wallet-link-actions">
          <UiButton
            variant="primary"
            :aria-disabled="copyingRequest || busy"
            @click="copyPaymentRequest"
          >Copy test payment request</UiButton>
          <UiButton
            v-if="walletURL"
            variant="secondary"
            :href="walletURL"
            external
          >Open Vase on testnet (new tab)</UiButton>
          <UiButton
            v-if="separateMining && saved.miningWorker"
            variant="secondary"
            to="#member-mining-heading"
          >Go to Mining Pool</UiButton>
        </div>
        <textarea
          v-if="showRequestText"
          ref="requestField"
          class="request-textarea"
          :value="paymentRequest"
          aria-label="Test payment request"
          rows="5"
          readonly
        ></textarea>
        <UiAlert v-if="requestNotice" tone="info" role="status">{{ requestNotice }}</UiAlert>
      </UiCard>
      <div v-else-if="walletURL" class="wallet-link-actions">
        <UiButton variant="secondary" :href="walletURL" external>Open Vase on testnet (new tab)</UiButton>
      </div>
      <UiCard v-if="!saved.address || editingAddress">
        <form class="address-settings" @submit.prevent="save(address)">
          <UiFormField
            id="vase-address-input"
            :label="saved.address ? 'New testnet receiving address' : 'Testnet receiving address'"
            :error="formError"
          >
            <template #default="{ describedBy, invalid }">
              <input
                id="vase-address-input"
                ref="input"
                v-model="address"
                spellcheck="false"
                autocapitalize="none"
                autocomplete="off"
                required
                :aria-invalid="invalid ? 'true' : undefined"
                :aria-describedby="describedBy"
                @input="formError = ''"
              >
            </template>
          </UiFormField>
          <div class="wallet-link-actions">
            <UiButton variant="primary" type="submit" :aria-disabled="busy">
              {{ saved.address ? 'Update receiving address' : 'Save receiving address' }}
            </UiButton>
            <UiButton
              v-if="saved.address"
              variant="secondary"
              :aria-disabled="busy"
              @click="cancelAddressEdit"
            >Cancel</UiButton>
          </div>
        </form>
      </UiCard>
    </template>
    <div v-else-if="loadError || retrying" class="wallet-link-actions">
      <UiButton variant="secondary" :aria-disabled="busy" @click="retryLoad">Try again</UiButton>
    </div>
    <p v-else>Loading receiving address…</p>
  </section>
  <div v-show="!separateMining || showMining" class="wallet-mining">
    <h2 v-if="separateMining" id="member-mining-heading" class="wallet-mining-title" tabindex="-1">Mining Pool</h2>
    <section v-if="separateMining && (!saved?.address || !saved.miningWorker)" class="wallet-link" aria-labelledby="member-mining-heading">
      <UiAlert v-if="!saved && loadError" tone="danger">{{ loadError }}</UiAlert>
      <p v-else-if="!saved">Loading mining availability…</p>
      <p v-else-if="!saved.miningWorker">Browser mining is unavailable for this account.</p>
      <template v-else>
        <p>Save your Vase receiving address to mine test XPI and track payouts.</p>
        <div class="wallet-link-actions">
          <UiButton variant="secondary" to="#vase-address">Save a receiving address</UiButton>
        </div>
      </template>
    </section>
    <MemberMining v-if="saved?.address && saved.miningWorker" ref="miningPanel" :key="'miner-' + saved.scope" :linked-wallet="saved" :compact-heading="separateMining" :active="!separateMining || showMining"
      @session-changed="resetAccount" @payout="miningReceipt = $event" @mining-active="emit('mining-active', $event)" />
    <MemberPayoutHistory v-if="saved?.address && saved.miningPayouts" :key="saved.scope" :receipt="miningReceipt" :fetch-page="fetchPayouts" />
  </div>
</template>

<style scoped>
.wallet-link,
.address-settings {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.85rem;
}

.wallet-link {
  max-inline-size: 40rem;
}

.wallet-link h2,
.wallet-mining-title {
  margin-block: 0 0.25rem;
  padding: 0;
  border: 0;
}

.saved-address-pill {
  display: block;
  padding: 0.7rem 0.85rem;
  border: 1px solid #e4d7e7;
  border-radius: 0.55rem;
  background: #ffffff;
  color: var(--ink, #221c25);
  font-size: 0.93rem;
  line-height: 1.45;
  overflow-wrap: anywhere;
  user-select: all;
}

.wallet-link-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem;
}

.request-textarea {
  box-sizing: border-box;
  inline-size: 100%;
  padding: 0.65rem 0.78rem;
  border: 1px solid #c9b8ce;
  border-radius: 0.55rem;
  background: #ffffff;
  font: inherit;
  overflow-wrap: anywhere;
}

:is(h2, p) {
  margin: 0;
  overflow-wrap: anywhere;
}
</style>
