<script setup>
import { useI18n } from 'vue-i18n'
import LotusButton from '../components/ui/LotusButton.vue'
import './citizens-theme.css'
import { createSharedAccountClient } from './shared-account.mjs'
const { t } = useI18n({ useScope: 'global' })
const { sharedAccountAuth } = useRuntimeConfig().public
const { fetch: citizensFetch } = useCitizensApi()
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
      await citizensFetch('/api/auth/reset-password', {
        method: 'POST',
        body: { token, newPassword: password.value },
      })
    }
    token = ''
    password.value = ''
    confirmation.value = ''
    done.value = true
  } catch (failure) {
    const code = failure?.code || failure?.data?.code
    const status = failure?.status || failure?.statusCode || failure?.response?.status
    const serverMessage = typeof failure?.data?.error === 'string'
      ? failure.data.error.trim()
      : typeof failure?.data?.message === 'string'
        ? failure.data.message.trim()
        : ''
    if (code === 'INVALID_TOKEN' || /reset link/i.test(serverMessage)) {
      token = ''
      password.value = ''
      confirmation.value = ''
      validLink.value = false
    } else if (status === 429) {
      error.value = 'Too many attempts. Wait a minute and try again.'
    } else if (serverMessage) {
      error.value = serverMessage
    } else {
      error.value = 'The password could not be saved. Your reset link may have expired — request a new link and try again.'
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main id="content" tabindex="-1" class="article reset-page" data-ui-theme="lotus-dark">
    <div class="reset-card">
      <h1>Reset your Lotus password</h1>
      <p v-if="!ready" role="status" class="reset-status">Opening the reset form…</p>
      <template v-else-if="done">
        <UiBanner tone="positive" rounded class="reset-banner">Password updated. Sign in with your new password.</UiBanner>
        <div class="reset-actions">
          <LotusButton :to="`${signInPath}?signin=1`" variant="primary" class="reset-full-btn">Go to sign in</LotusButton>
        </div>
      </template>
      <template v-else-if="!validLink">
        <UiBanner tone="error" rounded role="alert" class="reset-banner">This reset link has expired or was already used. Go back to sign in and request a new one.</UiBanner>
        <div class="reset-actions">
          <LotusButton :to="`${signInPath}?signin=1`" variant="primary" class="reset-full-btn">Go to sign in</LotusButton>
        </div>
      </template>
      <form v-else class="reset-form" @submit.prevent="resetPassword">
        <p class="reset-lead">Use at least 12 characters. Resetting signs you out on other devices.</p>
        <label>New password
          <input v-model="password" name="new-password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required :disabled="busy">
          <UiPasswordStrength :password="password" :min-length="12" />
        </label>
        <label>
          <span class="field-header-row">
            <span>Confirm new password</span>
            <span
              v-if="confirmation.length > 0"
              class="pw-match-badge"
              :class="password === confirmation ? 'is-match' : 'is-mismatch'"
            >{{ password === confirmation ? '✓ Passwords match' : 'Passwords don’t match' }}</span>
          </span>
          <input v-model="confirmation" name="confirm-password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required :disabled="busy">
        </label>
        <label v-if="sharedAccountAuth" class="recovery-check">
          <input v-model="recoveryAcknowledged" type="checkbox" required :disabled="busy">
          <span>{{ t('accountSecurity.resetCheckbox') }}</span>
        </label>
        <UiBanner v-if="error" tone="error" rounded role="alert" class="reset-banner">{{ error }}</UiBanner>
        <div class="reset-form-actions">
          <button type="submit" class="button reset-submit-btn" :disabled="busy || (sharedAccountAuth && !recoveryAcknowledged)">
            {{ busy ? 'Saving…' : 'Save new password' }}
          </button>
          <NuxtLink :to="`${signInPath}?signin=1`" class="reset-back-link">Back to sign in</NuxtLink>
        </div>
      </form>
    </div>
  </main>
</template>

<style scoped>
.reset-page {
  padding-block-start: 1.25rem;
  padding-inline: 0.75rem;
  padding-block-end: max(4rem, calc(env(safe-area-inset-bottom) + 2.5rem));
}
.reset-card {
  box-sizing: border-box;
  inline-size: 100%;
  max-inline-size: 29.5rem;
  margin: 0.5rem auto 1rem;
  padding: clamp(1.4rem, 4vw, 2.15rem);
  border: 1px solid var(--ui-border, #e4dbe8);
  border-radius: 14px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1.05rem;
}
.reset-card h1 {
  margin: 0;
  padding: 0;
  border: 0;
  font-size: clamp(1.45rem, 3vw, 1.78rem);
  line-height: 1.2;
  letter-spacing: -0.02em;
}
.reset-lead {
  margin: 0;
  color: var(--ink-muted, #52525b);
  font-size: 0.95rem;
}
.reset-form {
  display: grid;
  gap: 0.95rem;
  grid-template-columns: minmax(0, 1fr);
}
.reset-form p { margin: 0; }
h1, p, label, button { overflow-wrap: anywhere; }
label {
  display: grid;
  gap: 0.35rem;
  font-weight: 500;
}
.recovery-check {
  display: flex;
  align-items: flex-start;
  gap: 0.6rem;
  font-weight: 400;
  font-size: 0.9rem;
  line-height: 1.4;
  padding: 0.7rem 0.8rem;
  border-radius: 0.65rem;
  background: rgba(147, 51, 234, 0.06);
  border: 1px solid rgba(147, 51, 234, 0.18);
}
.recovery-check input {
  width: 1.15rem;
  height: 1.15rem;
  min-block-size: 1.15rem;
  margin-top: 0.15rem;
  flex-shrink: 0;
  accent-color: var(--ui-accent-primary, #e85d99);
}
input:not([type="checkbox"]) {
  inline-size: 100%;
  box-sizing: border-box;
  min-block-size: 2.75rem;
  padding: 0.55rem 0.75rem;
  border-radius: 0.55rem;
  border: 1px solid var(--border-strong, #d4d4d8);
  font: inherit;
}
.reset-banner {
  margin: 0;
  padding: 0.75rem 0.9rem;
  border-radius: 0.65rem;
  font-size: 0.92rem;
  line-height: 1.4;
}
.reset-banner-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}
.reset-banner-ok {
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #065f46;
}
.reset-form-actions,
.reset-actions {
  display: grid;
  gap: 0.75rem;
  margin-top: 0.25rem;
}
.reset-submit-btn {
  inline-size: 100%;
  min-block-size: 2.9rem;
  justify-content: center;
  font-weight: 600;
}
.reset-full-btn {
  inline-size: 100%;
  justify-content: center;
}
.reset-back-link {
  text-align: center;
  font-size: 0.92rem;
  padding: 0.4rem;
  color: var(--ink-muted, #52525b);
  text-decoration: underline;
}
.field-header-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.5rem;
}
.pw-match-badge {
  font-size: 0.8rem;
  font-weight: 600;
}
.pw-match-badge.is-match { color: #047857; }
.pw-match-badge.is-mismatch { color: #b91c1c; }
</style>
