<script setup>
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import { createSharedAccountClient } from './shared-account.mjs'
const { t } = useI18n({useScope:'global'})
const { sharedAccountAuth } = useRuntimeConfig().public
const accountClient = createSharedAccountClient()
useHead({
  title: 'Reset your Lotus password',
  meta: [{ name: 'referrer', content: 'no-referrer' }],
})

let token = ''
const ready = ref(false)
const validLink = ref(false)
const password = ref('')
const confirmation = ref('')
const recoveryAcknowledged = ref(false)
const busy = ref(false)
const done = ref(false)
const error = ref('')
const signInPath = useRuntimeConfig().public.publicCitizens ? '/citizens/' : '/review/account/'

function openResetLink() {
  if (busy.value || (ready.value && !location.hash)) return
  const hash = location.hash
  token = new URLSearchParams(hash.slice(1)).get('reset') ?? ''
  validLink.value = /^(?:[a-zA-Z0-9]{24}|[a-zA-Z0-9_-]{43})$/.test(token)
  done.value = false
  error.value = ''
  password.value = ''
  confirmation.value = ''
  recoveryAcknowledged.value = false
  if (hash) history.replaceState(history.state, '', location.pathname)
  ready.value = true
}

onNuxtReady(() => {
  openResetLink()
  window.addEventListener('hashchange', openResetLink)
})
onBeforeUnmount(() => window.removeEventListener('hashchange', openResetLink))

async function resetPassword() {
  if (busy.value || !validLink.value || (sharedAccountAuth && !recoveryAcknowledged.value)) return
  error.value = ''
  if (password.value !== confirmation.value) {
    error.value = 'The passwords must match.'
    return
  }
  busy.value = true
  try {
    if (sharedAccountAuth) {
      const session = await accountClient.registerOpaque(password.value, { purpose: 'reset', token, recoveryAcknowledged: true })
      session.exportKey.fill(0)
    } else {
      await $fetch('/api/auth/reset-password', {
        method: 'POST',
        body: { token, newPassword: password.value },
      })
    }
    token = ''
    password.value = ''
    confirmation.value = ''
    done.value = true
  } catch (failure) {
    if (failure.data?.code === 'INVALID_TOKEN') {
      token = ''
      password.value = ''
      confirmation.value = ''
      validLink.value = false
    } else {
      error.value = 'The password could not be saved. Try again shortly.'
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main id="content" tabindex="-1" class="article">
    <h1>Reset your Lotus password</h1>
    <p v-if="!ready" role="status">Opening the reset form…</p>
    <p v-else-if="done" role="status">Password updated. Sign in with your new password.</p>
    <p v-else-if="!validLink" role="alert">This reset link can’t be used. Go back to sign in and request a new one.</p>
    <form v-else class="reset-form" @submit.prevent="resetPassword">
      <p>Use at least 12 characters. Changing your password signs you out on other devices.</p>
      <label v-if="sharedAccountAuth" class="recovery-check">
        <input v-model="recoveryAcknowledged" type="checkbox" required :disabled="busy">
        {{ t('accountSecurity.resetWarning') }}
      </label>
      <label>New password
        <input v-model="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required :disabled="busy">
      </label>
      <label>Confirm new password
        <input v-model="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="128" required :disabled="busy">
      </label>
      <p v-if="error" role="alert">{{ error }}</p>
      <button class="button" :disabled="busy || (sharedAccountAuth && !recoveryAcknowledged)">Save new password</button>
    </form>
    <p class="reset-actions">
      <LotusButton :to="`${signInPath}?signin=1`" variant="primary">Go to sign in</LotusButton>
    </p>
  </main>
</template>

<style scoped>
.reset-form {
  display: grid;
  gap: .8rem;
  grid-template-columns: minmax(0, 1fr);
  max-inline-size: 30rem;
}
.reset-form p { margin: 0; }
h1, p, label, button { overflow-wrap: anywhere; }
label { display: grid; gap: .35rem; }
.recovery-check { display: flex; align-items: center; gap: .5rem; }
.recovery-check input { width: 1.25rem; min-block-size: 1.25rem; flex-shrink: 0; }
input {
  min-inline-size: 0;
  min-block-size: 44px;
  padding: .6rem;
  font: inherit;
}
button { justify-self: start; white-space: normal; font: inherit; }
.reset-actions { margin-top: 1.25rem; }
</style>
