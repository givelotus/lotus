<script setup>
const endpoint = '/api/member/distribution-address'
const saved = ref(null)
const address = ref('')
const busy = ref(false)
const visible = ref(false)
const message = ref('')
const error = ref('')
const field = ref(null)

async function read() {
  const state = await $fetch(endpoint, { cache: 'no-store', retry: 0 })
  saved.value = state
  address.value = state.address ?? ''
}

function hideIfUnavailable(failure) {
  if (failure.statusCode !== 404 && failure.statusCode !== 401) return false
  visible.value = false
  saved.value = null
  address.value = ''
  return true
}

function clearWalletLink() {
  if (saved.value) saved.value = { ...saved.value, wallet: null }
}

async function refresh() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await read()
    visible.value = true
  } catch (failure) {
    if (!hideIfUnavailable(failure)) {
      clearWalletLink()
      visible.value = true
      error.value = 'Could not load your test receiving address. Try again.'
    }
  } finally {
    busy.value = false
  }
}

async function save(nextAddress, event) {
  if (busy.value || !saved.value || (nextAddress !== null && !saved.value.wallet)) return
  const control = event.currentTarget
  busy.value = true
  message.value = ''
  error.value = ''
  try {
    const { profile, revision } = saved.value
    const next = await $fetch(endpoint, {
      method: 'PUT', retry: 0, body: { profileId: profile.id, checkpoint: profile.checkpoint, revision, address: nextAddress },
    })
    saved.value = { ...next, wallet: saved.value.wallet }
    address.value = next.address ?? ''
    message.value = next.address ? 'Test receiving address saved.' : 'Test receiving address removed.'
    if (nextAddress === null && (document.activeElement === control || document.activeElement === document.body)) {
      await nextTick()
      field.value?.focus()
    }
  } catch (failure) {
    if (!hideIfUnavailable(failure)) {
      if ([409, 503].includes(failure.statusCode) || !failure.statusCode) clearWalletLink()
      error.value = failure.data?.error ?? 'Could not save this choice. Try again.'
    }
  } finally {
    busy.value = false
  }
}

onMounted(refresh)
</script>

<template>
  <section v-if="visible" class="member-form distribution-form" aria-labelledby="distribution-heading">
    <h2 id="distribution-heading">Receiving address for test distributions</h2>
    <p>Optional. If we send test funds, we can send them to this address.
      This does not subscribe you to email or change your mining address.</p>
    <p>Open Vase, choose Receive, and copy your test address. Keep your recovery words and password with you.</p>
    <a v-if="saved?.wallet" :href="saved.wallet" target="_blank" rel="noopener noreferrer">Open Vase for this test (new tab)</a>
    <p v-else-if="saved">The test wallet’s network could not be verified. Check again before saving an address.</p>
    <p role="status">{{ message }}</p>
    <p role="alert">{{ error }}</p>
    <form v-if="saved" class="distribution-form" @submit.prevent="save(address, $event)">
      <details>
        <summary>Which test network?</summary>
        <p>Private regtest · Block 1 <code>{{ saved.profile.checkpoint }}</code></p>
      </details>
      <label>
        Test distribution address
        <input ref="field" v-model="address" type="text" required maxlength="96" :readonly="busy"
          autocomplete="off" autocapitalize="off" spellcheck="false">
      </label>
      <button type="submit" :aria-disabled="busy || !saved.wallet">Save test receiving address</button>
      <button v-if="saved.address" class="secondary-action" type="button" :aria-disabled="busy"
        @click="save(null, $event)">Remove test receiving address</button>
    </form>
    <button type="button" class="secondary-action" :aria-disabled="busy" @click="refresh">Check saved address</button>
  </section>
</template>

<style scoped>
.distribution-form { min-width: 0; overflow-wrap: anywhere; display: grid; grid-template-columns: minmax(0, 1fr); gap: .6rem; }
p:empty { position: absolute; margin: 0; }
label { display: grid; grid-template-columns: minmax(0, 1fr); gap: .25rem; }
input { width: 100%; min-width: 0; min-height: 44px; padding: .65rem; font: inherit; }
button {
  justify-self: start;
  min-height: 44px;
  max-width: 100%;
  padding: .6rem .9rem;
  border: 1px solid #54244e;
  border-radius: .4rem;
  background: #54244e;
  color: white;
  font: inherit;
  overflow-wrap: anywhere;
}
button.secondary-action { background: transparent; color: #54244e; }
button[aria-disabled="true"] { opacity: .6; }
a, code { overflow-wrap: anywhere; }
</style>
