<script setup>
import { decodeTyped, XpiAddrError } from '../../../../wallets/node-pwa/src/lib/xpiaddr.js'

const endpoint = '/api/member/mining'
const vaseUrl = useRuntimeConfig().public.reviewWallet
const link = ref(null)
const address = ref('')
const loading = ref(true)
const busy = ref(false)
const message = ref('')
const error = ref('')

function showLink(value) {
  link.value = value
  address.value = value.address ?? ''
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    showLink(await $fetch(endpoint))
  } catch {
    error.value = 'Your mining address could not be loaded.'
  } finally {
    loading.value = false
  }
}

onMounted(load)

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
  busy.value = true
  try {
    showLink(await $fetch(endpoint, {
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
    <h2 id="member-mining-heading">Mining payout address</h2>
    <p>Linking a receiving address is optional. Mining controls are unavailable in this member pilot.</p>
    <p v-if="vaseUrl"><a :href="vaseUrl" target="_blank" rel="noopener noreferrer">Open private Vase Web (new tab)</a></p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="loading" role="status">Loading mining profile…</p>
    <button v-else-if="!link" type="button" class="secondary-action" @click="load">Retry</button>
    <template v-else>
      <dl>
        <div><dt>Profile</dt><dd><code>{{ link.profile.id }}</code></dd></div>
        <div><dt>Network</dt><dd>{{ link.profile.network }} · <code>{{ link.profile.caip2 }}</code></dd></div>
        <div><dt>Genesis block</dt><dd><code>{{ link.profile.genesis }}</code></dd></div>
        <div><dt>Signing ChainID</dt><dd><code>{{ link.profile.signingChainId }}</code></dd></div>
      </dl>
      <p id="member-mining-hint">Copy the <code>{{ link.profile.addressHrp }}1…</code> receiving address from a Vase wallet you control.</p>
      <p v-if="link.address">Linked address <code>{{ link.address }}</code></p>
      <p v-else>No receiving address linked.</p>
      <form @submit.prevent="save(address.trim())">
        <label for="member-mining-address">Vase receiving address</label>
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
  </section>
</template>

<style scoped>
.member-mining { margin-block: 1.5rem; max-inline-size: 36rem; }
form, dl { display: grid; gap: .5rem; }
dt { font-weight: 600; }
dd { margin: 0; }
code { overflow-wrap: anywhere; }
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
