<script setup>
import { useI18n } from 'vue-i18n'
import MemberPayoutHistory from './MemberPayoutHistory.vue'
import UiAlert from '../components/ui/UiAlert.vue'
import UiButton from '../components/ui/UiButton.vue'
import UiCard from '../components/ui/UiCard.vue'
import UiFormField from '../components/ui/UiFormField.vue'

const props = defineProps({ email: { type: String, required: true }, separateMining: Boolean, showWallet: Boolean, showMining: Boolean, miningUrl: String })
const emit = defineEmits(['session-changed'])
const { t } = useI18n({ useScope: 'global' })
const { fetch: citizensFetch } = useCitizensApi()
const { network, choose: chooseNetwork, explorerBase, withNetwork } = useCitizensNetwork()
const endpoint = '/api/member/wallet-address'
const networkTabs = computed(() => [
  { value: 'mainnet', label: t('citizensNetwork.mainnet') },
  { value: 'testnet', label: t('citizensNetwork.testnet') },
])
const networkName = computed(() => t('citizensNetwork.' + network.value))
// The account service says which network a saved address is on.
const onTestnet = computed(() => saved.value?.profile.network === 'test')
const { publicWallet, reviewPeerWallet } = useRuntimeConfig().public
const walletURL = publicWallet || reviewPeerWallet
const saved = shallowRef(null)
const address = ref('')
const input = ref(null)
const editingAddress = ref(false)
const changeAddressButton = ref(null)
const addressHeading = ref(null)
const busy = ref(false)
const retrying = ref(false)
const message = ref('')
const loadError = ref('')
const formError = ref('')
const lifetime = new AbortController()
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

function useAddressState(next, asked) {
  if (lifetime.signal.aborted || asked !== network.value) return false
  if (next.email !== props.email) {
    resetAccount()
    return false
  }
  // An account service that does not serve this network yet answers for
  // the one it has. Never show that address under this network's name.
  if (next.profile?.network !== (asked === 'testnet' ? 'test' : 'main')) {
    saved.value = null
    loadError.value = t('citizensNetwork.unavailable', { network: networkName.value })
    return false
  }
  saved.value = next
  editingAddress.value = false
  return true
}

// The network whose address is on screen or being fetched.
let shownNetwork = ''

// A request that was in flight when the member switched network is dropped;
// load the network they are on now.
function settle(asked) {
  busy.value = false
  if (asked !== network.value && !lifetime.signal.aborted) void load()
}

async function load() {
  if (busy.value) return
  busy.value = true
  loadError.value = ''
  const request = new AbortController()
  const abort = () => request.abort()
  lifetime.signal.addEventListener('abort', abort, { once: true })
  const timeout = setTimeout(abort, 10_000)
  const asked = network.value
  shownNetwork = asked
  try {
    useAddressState(await citizensFetch(withNetwork(endpoint), { signal: request.signal, retry: 0 }), asked)
  } catch (failure) {
    if (lifetime.signal.aborted || asked !== network.value || sessionChanged(failure)) return
    loadError.value = failure.statusCode === 404
      ? t('citizensNetwork.unavailable', { network: networkName.value })
      : 'Could not load the receiving address. Try again.'
  } finally {
    clearTimeout(timeout)
    lifetime.signal.removeEventListener('abort', abort)
    settle(asked)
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
    const page = await citizensFetch(withNetwork(path), options)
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
  const asked = network.value
  busy.value = true
  message.value = ''
  loadError.value = ''
  formError.value = ''
  try {
    const next = await citizensFetch(withNetwork(endpoint), {
      method: 'PUT', body: { address: value, scope }, signal: lifetime.signal,
    })
    if (!useAddressState(next, asked)) return
    address.value = ''
    message.value = saved.value.address ? 'Receiving address saved.' : 'Receiving address removed.'
    await nextTick()
    if (value === null) input.value?.focus()
    else addressHeading.value?.focus({ preventScroll: true })
  } catch (failure) {
    if (lifetime.signal.aborted || asked !== network.value || sessionChanged(failure)) return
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
      ? t('citizensNetwork.invalidAddress', { network: networkName.value, prefix: saved.value.profile.addressHrp + '1' })
      : 'Could not save the receiving address. Try again.'
    if (value === null) loadError.value = text
    else formError.value = text
  } finally {
    settle(asked)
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
// Each network has its own saved address: show the one just chosen.
watch(network, (next) => {
  if (next === shownNetwork) return
  saved.value = null
  address.value = ''
  editingAddress.value = false
  message.value = ''
  formError.value = ''
  loadError.value = ''
  void load()
})
onMounted(load)
onBeforeUnmount(() => lifetime.abort())
</script>

<template>
  <section v-show="!separateMining || showWallet" class="wallet-link" aria-labelledby="vase-address">
    <h2 id="vase-address" ref="addressHeading" tabindex="-1">Vase receiving address</h2>
    <LotusTabs class="wallet-network" :items="networkTabs" :model-value="network"
      :aria-label="t('citizensNetwork.label')" @update:model-value="chooseNetwork" />
    <p v-if="saved && !saved.address">{{ t('citizensNetwork.pasteHint', { network: networkName }) }}</p>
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
            v-if="onTestnet"
            variant="primary"
            :aria-disabled="copyingRequest || busy"
            @click="copyPaymentRequest"
          >Copy test payment request</UiButton>
          <UiButton
            v-if="walletURL"
            variant="secondary"
            :href="walletURL"
            external
          >{{ t('citizensNetwork.openVase') }}</UiButton>
          <UiButton
            v-if="separateMining"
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
        <UiButton variant="secondary" :href="walletURL" external>{{ t('citizensNetwork.openVase') }}</UiButton>
      </div>
      <UiCard v-if="!saved.address || editingAddress">
        <form class="address-settings" @submit.prevent="save(address)">
          <UiFormField
            id="vase-address-input"
            :label="t(saved.address ? 'citizensNetwork.newAddressLabel' : 'citizensNetwork.addressLabel', { network: networkName })"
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
    <div v-if="separateMining" class="wallet-link-actions">
      <UiButton variant="primary" :href="miningUrl" external>{{ t('memberMining.openVase') }}</UiButton>
      <UiButton v-if="saved && !saved.address" variant="secondary" to="#vase-address">Save a receiving address</UiButton>
    </div>
    <UiAlert v-if="separateMining && !saved && loadError" tone="danger">{{ loadError }}</UiAlert>
    <MemberPayoutHistory v-if="saved?.address && saved.miningPayouts" :key="saved.scope" :fetch-page="fetchPayouts"
      :test-coins="onTestnet" :explorer-base="explorerBase" />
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
