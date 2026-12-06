<script setup>
import { useI18n } from 'vue-i18n'
import { createSharedAccountClient, supportsPasskey } from './shared-account.mjs'

const props = defineProps({ email: { type: String, required: true }, emailChangeToken: { type: String, default: '' } })
const emit = defineEmits(['session-changed', 'email-changed', 'dismiss-email-change', 'current-session-revoked'])
const { t, locale } = useI18n({ useScope: 'global' })
const client = createSharedAccountClient()
const account = ref(null)
const passkeys = ref([])
const passkeyAvailable = ref(false)
const busy = ref(false)
const status = ref('')
const error = ref('')
const label = ref('')
const currentPassword = ref('')
const removeId = ref('')
const newEmail = ref('')
const emailPassword = ref('')
const emailStatus = ref('')
const removalPassword = ref('')
const sessionPassword = ref('')
const sessions = ref(null)
const sessionsNeedAuth = ref(false)
const sessionToRevoke = ref('')
const sessionSelection = computed(() => sessions.value?.find(item => item.sessionId === sessionToRevoke.value))
function sessionDisambiguator(item) {
  return formatSessionDate(item.authenticatedAt) + ' · ' + item.sessionId.slice(-8)
}
function formatSessionDate(value) {
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value))
}

async function sessionIdentity() {
  const next = await client.account()
  if (next.email.toLowerCase() !== props.email.toLowerCase() || (account.value && account.value.accountId !== next.accountId)) {
    throw Object.assign(new Error('Account changed'), { statusCode: 401 })
  }
  account.value = next
}
async function refresh() {
  await sessionIdentity()
  passkeys.value = account.value.opaqueCredentialId ? await client.listPasskeys() : []
}
async function perform(operation) {
  if (busy.value) return
  status.value = ''
  error.value = ''
  busy.value = true
  try { await operation() }
  catch (failure) {
    if (failure.statusCode === 401) {
      // A failed reauthentication alone is not evidence of a session switch.
      try { await sessionIdentity(); error.value = t('accountSecurity.operationFailed') }
      catch { emit('session-changed') }
    } else error.value = t('accountSecurity.operationFailed')
  } finally {
    currentPassword.value = ''
    emailPassword.value = ''
    removalPassword.value = ''
    sessionPassword.value = ''
    busy.value = false
  }
}
onMounted(() => {
  passkeyAvailable.value = supportsPasskey()
  void perform(refresh)
})
async function reauthenticate(password = currentPassword.value) {
  if (!account.value) throw new Error('Account unavailable')
  const expected = account.value.accountId
  const session = await client.loginOpaque(props.email, password)
  session.exportKey.fill(0)
  if (session.accountId !== expected) throw Object.assign(new Error('Account changed'), { statusCode: 401 })
  await sessionIdentity()
}
async function fetchSessions() {
  await sessionIdentity()
  try {
    sessions.value = await client.listSessions()
    sessionsNeedAuth.value = false
  } catch (failure) {
    sessions.value = null
    sessionToRevoke.value = ''
    // Listing is sensitive even though read-only: stale strong sessions must
    // reauthenticate instead of loading a list with old authority.
    if (failure.statusCode === 401 || failure.statusCode === 403) {
      await sessionIdentity()
      sessionsNeedAuth.value = true
    } else throw failure
  }
}
async function loadSessions() {
  await perform(fetchSessions)
}
async function verifySessions(usePasskey) {
  await perform(async () => {
    if (usePasskey) {
      const expectedAccount = account.value.accountId
      const result = await client.loginPasskey()
      result.prfKey?.fill(0)
      if (result.accountId !== expectedAccount) {
        try { await client.logout() } catch {}
        throw Object.assign(new Error('Account changed'), { statusCode: 401 })
      }
      await sessionIdentity()
    } else {
      await reauthenticate(sessionPassword.value)
    }
    await fetchSessions()
  })
}
async function revokeSelectedSession() {
  await perform(async () => {
    const selected = sessionSelection.value
    if (!selected) return
    await sessionIdentity()
    let result
    try { result = await client.revokeSession(selected.sessionId) }
    catch (failure) {
      if (failure.statusCode === 401 || failure.statusCode === 403) {
        sessions.value = null
        sessionToRevoke.value = ''
        await sessionIdentity()
        sessionsNeedAuth.value = true
        return
      }
      throw failure
    }
    sessionToRevoke.value = ''
    if (result.current) {
      sessions.value = null
      emit('current-session-revoked')
      return
    }
    await fetchSessions()
    status.value = t('accountSecurity.sessionRevoked')
  })
}
async function migrateExistingAccount() {
  await perform(async () => {
    const session = await client.migrateLegacy(props.email, currentPassword.value, account.value.accountId)
    session.exportKey.fill(0)
    await refresh()
    status.value = t('accountSecurity.enrolled')
  })
}
async function addPasskey() {
  await perform(async () => {
    await reauthenticate()
    const result = await client.registerPasskey(label.value.trim())
    result.prfKey?.fill(0)
    if (result.accountId !== account.value.accountId) throw Object.assign(new Error('Account changed'), { statusCode: 401 })
    label.value = ''
    await refresh()
    status.value = t('accountSecurity.passkeyAdded')
  })
}
async function removePasskey() {
  await perform(async () => {
    if (!passkeys.value.some(item => item.credentialId === removeId.value)) throw new Error('Passkey unavailable')
    await reauthenticate(removalPassword.value)
    await client.removePasskey(removeId.value)
    removeId.value = ''
    // The authority revokes older sessions on credential changes; require a
    // fresh sign-in rather than continuing with stale membership state.
    emit('session-changed')
  })
}
async function requestEmailChange() {
  await perform(async () => {
    await reauthenticate(emailPassword.value)
    await client.startEmailChange(newEmail.value.trim())
    newEmail.value = ''
    emailStatus.value = t('accountSecurity.emailRequested')
  })
}
async function confirmEmailChange() {
  await perform(async () => {
    const token = props.emailChangeToken
    if (!token) throw new Error('Email change unavailable')
    await reauthenticate(emailPassword.value)
    const result = await client.finishEmailChange(token)
    if (result.accountId !== account.value.accountId) throw Object.assign(new Error('Account changed'), { statusCode: 401 })
    emit('email-changed')
  })
}
</script>

<template>
  <section class="security-panel" aria-labelledby="account-security">
    <h2 id="account-security" tabindex="-1">{{ t('accountSecurity.heading') }}</h2>
    <p>{{ t('accountSecurity.sharedAccount') }}</p>
    <p>{{ t('accountSecurity.walletWarning') }}</p>
    <p v-if="status" role="status">{{ status }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="busy && !account" role="status">{{ t('accountSecurity.loading') }}</p>
    <template v-if="account">
      <form v-if="account.hasLegacyPassword && !account.opaqueCredentialId" class="security-card security-form" @submit.prevent="migrateExistingAccount">
        <p>{{ t('accountSecurity.legacyWarning') }}</p>
        <label>{{ t('accountSecurity.currentPassword') }}
          <input v-model="currentPassword" type="password" autocomplete="current-password" required :disabled="busy">
        </label>
        <button type="submit" :disabled="busy">{{ t('accountSecurity.migrate') }}</button>
      </form>
      <section class="security-card" aria-labelledby="security-password">
        <h3 id="security-password">{{ t('accountSecurity.passwordHeading') }}</h3>
        <p>{{ t('accountSecurity.changeInVase') }}</p>
        <a href="https://wallet.lotus.net/live.html" rel="noopener noreferrer">{{ t('accountSecurity.openVase') }}</a>
      </section>
      <section v-if="account.opaqueCredentialId" class="security-card" aria-labelledby="security-email">
        <h3 id="security-email">{{ t('accountSecurity.emailHeading') }}</h3>
        <p>{{ account.email }}</p>
        <p v-if="emailStatus" role="status">{{ emailStatus }}</p>
        <form v-if="emailChangeToken" class="security-form" @submit.prevent="confirmEmailChange">
          <p>{{ t('accountSecurity.emailConfirmNotice') }}</p>
          <label>{{ t('accountSecurity.currentPassword') }}
            <input v-model="emailPassword" type="password" autocomplete="current-password" required :disabled="busy">
          </label>
          <button type="submit" :disabled="busy">{{ t('accountSecurity.confirmEmailChange') }}</button>
          <button type="button" :disabled="busy" @click="emit('dismiss-email-change'); emailPassword = ''">{{ t('accountSecurity.cancel') }}</button>
        </form>
        <form v-else class="security-form" @submit.prevent="requestEmailChange">
          <label>{{ t('accountSecurity.newEmail') }}
            <input v-model="newEmail" type="email" autocomplete="email" required :disabled="busy">
          </label>
          <label>{{ t('accountSecurity.currentPassword') }}
            <input v-model="emailPassword" type="password" autocomplete="current-password" required :disabled="busy">
          </label>
          <button type="submit" :disabled="busy">{{ t('accountSecurity.requestEmailChange') }}</button>
        </form>
      </section>
      <section v-if="account.opaqueCredentialId" class="security-card" aria-labelledby="security-passkeys">
        <h3 id="security-passkeys">{{ t('accountSecurity.passkeys') }}</h3>
        <p>{{ t('accountSecurity.passkeyExplanation') }}</p>
        <p v-if="!passkeyAvailable">{{ t('accountSecurity.passkeyUnsupported') }}</p>
        <p v-if="passkeys.length === 0">{{ t('accountSecurity.noPasskeys') }}</p>
        <ul v-else class="credential-list">
          <li v-for="credential in passkeys" :key="credential.credentialId">
            <strong>{{ credential.label || t('accountSecurity.unnamedPasskey') }}</strong>
            <button type="button" :disabled="busy" @click="removeId = credential.credentialId">{{ t('accountSecurity.removePasskey') }}</button>
          </li>
        </ul>
        <form v-if="removeId" class="security-form" @submit.prevent="removePasskey">
          <p>{{ t('accountSecurity.removeWarning') }}</p>
          <label>{{ t('accountSecurity.currentPassword') }}
            <input v-model="removalPassword" type="password" autocomplete="current-password" required :disabled="busy">
          </label>
          <button type="submit" :disabled="busy">{{ t('accountSecurity.confirmRemove') }}</button>
          <button type="button" :disabled="busy" @click="removeId = ''; removalPassword = ''">{{ t('accountSecurity.cancel') }}</button>
        </form>
        <form v-else-if="passkeyAvailable && account.opaqueCredentialId" class="security-form" @submit.prevent="addPasskey">
          <label>{{ t('accountSecurity.passkeyLabel') }}
            <input v-model="label" type="text" maxlength="80" autocomplete="off" required :disabled="busy">
          </label>
          <label>{{ t('accountSecurity.currentPassword') }}
            <input v-model="currentPassword" type="password" autocomplete="current-password" required :disabled="busy">
          </label>
          <button type="submit" :disabled="busy">{{ t('accountSecurity.addPasskey') }}</button>
        </form>
      </section>
      <section v-if="account.opaqueCredentialId" class="security-card" aria-labelledby="security-sessions">
        <h3 id="security-sessions">{{ t('accountSecurity.sessionsHeading') }}</h3>
        <p>{{ t('accountSecurity.sessionsExplanation') }}</p>
        <template v-if="sessionsNeedAuth">
          <p role="status">{{ t('accountSecurity.sessionsReauth') }}</p>
          <form class="security-form" @submit.prevent="verifySessions(false)">
            <label>{{ t('accountSecurity.currentPassword') }}
              <input v-model="sessionPassword" type="password" autocomplete="current-password" required :disabled="busy">
            </label>
            <button type="submit" :disabled="busy">{{ t('accountSecurity.sessionsVerify') }}</button>
          </form>
          <button v-if="passkeyAvailable && passkeys.length" type="button" :disabled="busy" @click="verifySessions(true)">{{ t('accountSecurity.sessionsVerifyPasskey') }}</button>
        </template>
        <template v-else-if="sessions">
          <ul class="session-list">
            <li v-for="item in sessions" :key="item.sessionId" class="session-entry">
              <div>
                <strong>{{ t(item.current ? 'accountSecurity.sessionCurrent' : 'accountSecurity.sessionOther') }} <small>{{ item.sessionId.slice(-8) }}</small></strong>
                <p>{{ t('accountSecurity.sessionAuthenticated') }}: <time :datetime="item.authenticatedAt">{{ formatSessionDate(item.authenticatedAt) }}</time></p>
                <p>{{ t('accountSecurity.sessionExpires') }}: <time :datetime="item.expiresAt">{{ formatSessionDate(item.expiresAt) }}</time></p>
              </div>
              <button type="button" :disabled="busy || !!sessionToRevoke" @click="sessionToRevoke = item.sessionId"
                :aria-label="t(item.current ? 'accountSecurity.sessionRevokeCurrent' : 'accountSecurity.sessionRevokeOther', { when: sessionDisambiguator(item) })">
                {{ t(item.current ? 'accountSecurity.sessionSignOut' : 'accountSecurity.sessionRevoke') }}
              </button>
            </li>
          </ul>
          <form v-if="sessionSelection" class="security-form" @submit.prevent="revokeSelectedSession">
            <p>{{ t(sessionSelection.current ? 'accountSecurity.sessionConfirmCurrent' : 'accountSecurity.sessionConfirmOther', { when: sessionDisambiguator(sessionSelection) }) }}</p>
            <button type="submit" :disabled="busy">{{ t('accountSecurity.sessionConfirm') }}</button>
            <button type="button" :disabled="busy" @click="sessionToRevoke = ''">{{ t('accountSecurity.cancel') }}</button>
          </form>
          <button type="button" :disabled="busy || !!sessionToRevoke" @click="loadSessions">{{ t('accountSecurity.sessionsRefresh') }}</button>
          <button type="button" :disabled="busy" @click="sessions = null; sessionToRevoke = ''">{{ t('accountSecurity.sessionsHide') }}</button>
        </template>
        <button v-else type="button" :disabled="busy" @click="loadSessions">{{ t('accountSecurity.sessionsShow') }}</button>
      </section>
    </template>
  </section>
</template>

<style scoped>
.security-panel { display: grid; gap: 1rem; }
.security-panel p { margin: 0; }
.security-card { display: grid; gap: .8rem; padding: 1rem; border: 1px solid var(--border, #ddd); border-radius: .7rem; min-inline-size: 0; }
.security-card h3 { margin: 0; }
.security-form { display: grid; gap: .7rem; max-inline-size: 30rem; }
.security-form label { display: grid; gap: .3rem; }
.security-form input { padding: .6rem; min-inline-size: 0; width: 100%; font: inherit; min-block-size: 44px; }
.credential-list { list-style: none; margin: 0; padding: 0; display: grid; gap: .7rem; }
.session-list { list-style: none; margin: 0; padding: 0; display: grid; gap: .7rem; }
.session-entry { display: flex; flex-wrap: wrap; align-items: start; justify-content: space-between; gap: .6rem; border-block-end: 1px solid var(--border, #ddd); padding-block-end: .6rem; }
.credential-list li { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; overflow-wrap: anywhere; }
button { justify-self: start; min-height: 44px; font: inherit; white-space: normal; }
</style>
