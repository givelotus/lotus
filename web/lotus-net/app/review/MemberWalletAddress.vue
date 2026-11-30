<script setup>
import MemberPayoutHistory from './MemberPayoutHistory.vue'
import MemberMining from './MemberMining.vue'

const props = defineProps({ email: { type: String, required: true } })
const emit = defineEmits(['session-changed', 'mining-capability'])
const endpoint = '/api/member/wallet-address'
const { reviewPeerWallet } = useRuntimeConfig().public
const saved = shallowRef(null)
const address = ref('')
const input = ref(null)
const busy = ref(false)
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
const shortened = computed(() => {
  const value = saved.value?.address
  return value ? value.slice(0, 12) + '…' + value.slice(-8) : ''
})

function resetAccount() {
  saved.value = null
  address.value = ''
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
  return true
}

async function load() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    useAddressState(await $fetch(endpoint, { signal: lifetime.signal }))
  } catch (failure) {
    if (!lifetime.signal.aborted && !sessionChanged(failure)) error.value = 'Could not load the receiving address. Try again.'
  } finally {
    busy.value = false
  }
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
    if (value === null) {
      await nextTick()
      input.value?.focus()
    }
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
        input.value?.focus()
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
  <section class="wallet-link" aria-labelledby="vase-address">
    <h2 id="vase-address" tabindex="-1">Vase receiving address</h2>
    <p>Save where you want to receive test XPI. In Vase, open Receive and copy the address from your testnet wallet.</p>
    <p v-if="saved?.miningWorker && !saved.address">An empty Vase wallet can receive mining rewards. Save its address here, then use a browser with WebGPU to mine. You can also ask someone to send you test XPI on the same network.</p>
    <p v-if="reviewPeerWallet && saved"><a :href="reviewPeerWallet" target="_blank" rel="noopener noreferrer">Open Vase on testnet (new tab)</a></p>
    <p role="alert">{{ error }}</p>
    <p role="status">{{ message }}</p>
    <template v-if="saved">
      <div v-if="saved.address">
        <p>Saved address <code>{{ shortened }}</code></p>
        <details>
          <summary>Show full receiving address</summary>
          <code>{{ saved.address }}</code>
        </details>
        <p>Ask someone who already has test XPI to send some to this address on the same testnet.</p>
        <button type="button" :aria-disabled="copyingRequest || busy" @click="copyPaymentRequest">Copy test payment request</button>
        <textarea v-if="showRequestText" ref="requestField" :value="paymentRequest"
          aria-label="Test payment request" rows="5" readonly></textarea>
        <p role="status">{{ requestNotice }}</p>
      </div>
      <p v-else>No receiving address saved.</p>
      <form @submit.prevent="save(address)">
        <label for="vase-address-input">{{ saved.address ? 'New testnet receiving address' : 'Testnet receiving address' }}</label>
        <input id="vase-address-input" ref="input" v-model="address" spellcheck="false"
          autocapitalize="none" autocomplete="off" required>
        <div class="wallet-link-actions">
          <button type="submit" :aria-disabled="busy">{{ saved.address ? 'Update receiving address' : 'Save receiving address' }}</button>
          <button v-if="saved.address" type="button" :aria-disabled="busy" @click="save(null)">Remove receiving address</button>
        </div>
      </form>
      <MemberMining v-if="saved.address && saved.miningWorker" :key="'miner-' + saved.scope" :linked-wallet="saved"
        @session-changed="resetAccount" @payout="miningReceipt = $event" />
      <MemberPayoutHistory v-if="saved.address && saved.miningPayouts" :key="saved.scope" :receipt="miningReceipt" :fetch-page="fetchPayouts" />
    </template>
    <button v-else-if="error" type="button" :aria-disabled="busy" @click="load">Try again</button>
    <p v-else>Loading receiving address…</p>
  </section>
</template>

<style scoped>
.wallet-link, form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: .65rem;
}
.wallet-link {
  max-inline-size: 30rem;
  margin-block: 1.5rem;
}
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
button { max-inline-size: 100%; }
textarea {
  box-sizing: border-box;
  inline-size: 100%;
  padding: .6rem;
  font: inherit;
  overflow-wrap: anywhere;
}
button[aria-disabled="true"] { opacity: .65; }
</style>
