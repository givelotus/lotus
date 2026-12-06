<script setup>
import { useI18n } from 'vue-i18n'
import { createSharedAccountClient, supportsPasskey } from './shared-account.mjs'
import UiAlert from '../components/ui/UiAlert.vue'
import UiButton from '../components/ui/UiButton.vue'
import UiCard from '../components/ui/UiCard.vue'
import UiFormField from '../components/ui/UiFormField.vue'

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
const migrateError = ref('')
const emailError = ref('')
const passkeyError = ref('')
const removePasskeyError = ref('')
const sessionVerifyError = ref('')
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

function clearErrors() {
  error.value = ''
  migrateError.value = ''
  emailError.value = ''
  passkeyError.value = ''
  removePasskeyError.value = ''
  sessionVerifyError.value = ''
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
async function perform(operation, errorTarget = error) {
  if (busy.value) return
  status.value = ''
  clearErrors()
  busy.value = true
  try { await operation() }
  catch (failure) {
    if (failure.statusCode === 401) {
      // A failed reauthentication alone is not evidence of a session switch.
      try { await sessionIdentity(); errorTarget.value = t('accountSecurity.operationFailed') }
      catch { emit('session-changed') }
    } else errorTarget.value = t('accountSecurity.operationFailed')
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
  }, usePasskey ? error : sessionVerifyError)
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
  }, migrateError)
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
  }, passkeyError)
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
  }, removePasskeyError)
}
async function requestEmailChange() {
  await perform(async () => {
    await reauthenticate(emailPassword.value)
    await client.startEmailChange(newEmail.value.trim())
    newEmail.value = ''
    emailStatus.value = t('accountSecurity.emailRequested')
  }, emailError)
}
async function confirmEmailChange() {
  await perform(async () => {
    const token = props.emailChangeToken
    if (!token) throw new Error('Email change unavailable')
    await reauthenticate(emailPassword.value)
    const result = await client.finishEmailChange(token)
    if (result.accountId !== account.value.accountId) throw Object.assign(new Error('Account changed'), { statusCode: 401 })
    emit('email-changed')
  }, emailError)
}
</script>

<template>
  <section class="security-panel" aria-labelledby="account-security">
    <h2 id="account-security" tabindex="-1">{{ t('accountSecurity.heading') }}</h2>
    <p>{{ t('accountSecurity.sharedAccount') }}</p>
    <p>{{ t('accountSecurity.walletWarning') }}</p>
    <UiAlert v-if="status" tone="success" role="status">{{ status }}</UiAlert>
    <UiAlert v-if="error" tone="danger">{{ error }}</UiAlert>
    <UiAlert v-if="busy && !account" tone="info" role="status">{{ t('accountSecurity.loading') }}</UiAlert>
    <template v-if="account">
      <UiCard v-if="account.hasLegacyPassword && !account.opaqueCredentialId" tone="tinted">
        <form class="security-form" @submit.prevent="migrateExistingAccount">
          <p>{{ t('accountSecurity.legacyWarning') }}</p>
          <UiFormField
            id="security-migrate-password"
            :label="t('accountSecurity.currentPassword')"
            :error="migrateError"
          >
            <template #default="{ describedBy, invalid }">
              <input
                id="security-migrate-password"
                v-model="currentPassword"
                type="password"
                autocomplete="current-password"
                required
                :disabled="busy"
                :aria-invalid="invalid ? 'true' : undefined"
                :aria-describedby="describedBy"
                @input="migrateError = ''"
              >
            </template>
          </UiFormField>
          <div class="security-actions">
            <UiButton variant="primary" type="submit" :disabled="busy">{{ t('accountSecurity.migrate') }}</UiButton>
          </div>
        </form>
      </UiCard>

      <UiCard
        as="section"
        aria-labelledby="security-password"
        :title="t('accountSecurity.passwordHeading')"
        title-id="security-password"
        title-tag="h3"
      >
        <p>{{ t('accountSecurity.changeInVase') }}</p>
        <div class="security-actions">
          <UiButton variant="secondary" href="https://wallet.lotus.net/live.html" rel="noopener noreferrer">
            {{ t('accountSecurity.openVase') }}
          </UiButton>
        </div>
      </UiCard>

      <UiCard
        v-if="account.opaqueCredentialId"
        as="section"
        aria-labelledby="security-email"
        :title="t('accountSecurity.emailHeading')"
        title-id="security-email"
        title-tag="h3"
      >
        <p class="account-email-value">{{ account.email }}</p>
        <UiAlert v-if="emailStatus" tone="success" role="status">{{ emailStatus }}</UiAlert>
        <form v-if="emailChangeToken" class="security-form" @submit.prevent="confirmEmailChange">
          <p>{{ t('accountSecurity.emailConfirmNotice') }}</p>
          <UiFormField
            id="security-email-confirm-password"
            :label="t('accountSecurity.currentPassword')"
            :error="emailError"
          >
            <template #default="{ describedBy, invalid }">
              <input
                id="security-email-confirm-password"
                v-model="emailPassword"
                type="password"
                autocomplete="current-password"
                required
                :disabled="busy"
                :aria-invalid="invalid ? 'true' : undefined"
                :aria-describedby="describedBy"
                @input="emailError = ''"
              >
            </template>
          </UiFormField>
          <div class="security-actions">
            <UiButton variant="primary" type="submit" :disabled="busy">{{ t('accountSecurity.confirmEmailChange') }}</UiButton>
            <UiButton
              variant="secondary"
              :disabled="busy"
              @click="emit('dismiss-email-change'); emailPassword = ''; emailError = ''"
            >{{ t('accountSecurity.cancel') }}</UiButton>
          </div>
        </form>
        <form v-else class="security-form" @submit.prevent="requestEmailChange">
          <UiFormField
            id="security-new-email"
            :label="t('accountSecurity.newEmail')"
          >
            <input
              id="security-new-email"
              v-model="newEmail"
              type="email"
              autocomplete="email"
              required
              :disabled="busy"
              @input="emailError = ''"
            >
          </UiFormField>
          <UiFormField
            id="security-email-password"
            :label="t('accountSecurity.currentPassword')"
            :error="emailError"
          >
            <template #default="{ describedBy, invalid }">
              <input
                id="security-email-password"
                v-model="emailPassword"
                type="password"
                autocomplete="current-password"
                required
                :disabled="busy"
                :aria-invalid="invalid ? 'true' : undefined"
                :aria-describedby="describedBy"
                @input="emailError = ''"
              >
            </template>
          </UiFormField>
          <div class="security-actions">
            <UiButton variant="primary" type="submit" :disabled="busy">{{ t('accountSecurity.requestEmailChange') }}</UiButton>
          </div>
        </form>
      </UiCard>

      <UiCard
        v-if="account.opaqueCredentialId"
        as="section"
        aria-labelledby="security-passkeys"
        :title="t('accountSecurity.passkeys')"
        title-id="security-passkeys"
        title-tag="h3"
      >
        <p>{{ t('accountSecurity.passkeyExplanation') }}</p>
        <p v-if="!passkeyAvailable">{{ t('accountSecurity.passkeyUnsupported') }}</p>
        <p v-if="passkeys.length === 0">{{ t('accountSecurity.noPasskeys') }}</p>
        <ul v-else class="credential-list">
          <li v-for="credential in passkeys" :key="credential.credentialId">
            <strong>{{ credential.label || t('accountSecurity.unnamedPasskey') }}</strong>
            <UiButton
              variant="danger-ghost"
              :disabled="busy"
              @click="removeId = credential.credentialId; removePasskeyError = ''"
            >{{ t('accountSecurity.removePasskey') }}</UiButton>
          </li>
        </ul>
        <form v-if="removeId" class="security-form" @submit.prevent="removePasskey">
          <p>{{ t('accountSecurity.removeWarning') }}</p>
          <UiFormField
            id="security-remove-password"
            :label="t('accountSecurity.currentPassword')"
            :error="removePasskeyError"
          >
            <template #default="{ describedBy, invalid }">
              <input
                id="security-remove-password"
                v-model="removalPassword"
                type="password"
                autocomplete="current-password"
                required
                :disabled="busy"
                :aria-invalid="invalid ? 'true' : undefined"
                :aria-describedby="describedBy"
                @input="removePasskeyError = ''"
              >
            </template>
          </UiFormField>
          <div class="security-actions">
            <UiButton variant="danger" type="submit" :disabled="busy">{{ t('accountSecurity.confirmRemove') }}</UiButton>
            <UiButton
              variant="secondary"
              :disabled="busy"
              @click="removeId = ''; removalPassword = ''; removePasskeyError = ''"
            >{{ t('accountSecurity.cancel') }}</UiButton>
          </div>
        </form>
        <form v-else-if="passkeyAvailable && account.opaqueCredentialId" class="security-form" @submit.prevent="addPasskey">
          <UiFormField
            id="security-passkey-label"
            :label="t('accountSecurity.passkeyLabel')"
          >
            <input
              id="security-passkey-label"
              v-model="label"
              type="text"
              maxlength="80"
              autocomplete="off"
              required
              :disabled="busy"
              @input="passkeyError = ''"
            >
          </UiFormField>
          <UiFormField
            id="security-passkey-password"
            :label="t('accountSecurity.currentPassword')"
            :error="passkeyError"
          >
            <template #default="{ describedBy, invalid }">
              <input
                id="security-passkey-password"
                v-model="currentPassword"
                type="password"
                autocomplete="current-password"
                required
                :disabled="busy"
                :aria-invalid="invalid ? 'true' : undefined"
                :aria-describedby="describedBy"
                @input="passkeyError = ''"
              >
            </template>
          </UiFormField>
          <div class="security-actions">
            <UiButton variant="primary" type="submit" :disabled="busy">{{ t('accountSecurity.addPasskey') }}</UiButton>
          </div>
        </form>
      </UiCard>

      <UiCard
        v-if="account.opaqueCredentialId"
        as="section"
        aria-labelledby="security-sessions"
        :title="t('accountSecurity.sessionsHeading')"
        title-id="security-sessions"
        title-tag="h3"
      >
        <p>{{ t('accountSecurity.sessionsExplanation') }}</p>
        <template v-if="sessionsNeedAuth">
          <UiAlert tone="info" role="status">{{ t('accountSecurity.sessionsReauth') }}</UiAlert>
          <form class="security-form" @submit.prevent="verifySessions(false)">
            <UiFormField
              id="security-session-password"
              :label="t('accountSecurity.currentPassword')"
              :error="sessionVerifyError"
            >
              <template #default="{ describedBy, invalid }">
                <input
                  id="security-session-password"
                  v-model="sessionPassword"
                  type="password"
                  autocomplete="current-password"
                  required
                  :disabled="busy"
                  :aria-invalid="invalid ? 'true' : undefined"
                  :aria-describedby="describedBy"
                  @input="sessionVerifyError = ''"
                >
              </template>
            </UiFormField>
            <div class="security-actions">
              <UiButton variant="primary" type="submit" :disabled="busy">{{ t('accountSecurity.sessionsVerify') }}</UiButton>
              <UiButton
                v-if="passkeyAvailable && passkeys.length"
                variant="secondary"
                :disabled="busy"
                @click="verifySessions(true)"
              >{{ t('accountSecurity.sessionsVerifyPasskey') }}</UiButton>
            </div>
          </form>
        </template>
        <template v-else-if="sessions">
          <ul class="session-list">
            <li v-for="item in sessions" :key="item.sessionId" class="session-entry">
              <div>
                <strong>{{ t(item.current ? 'accountSecurity.sessionCurrent' : 'accountSecurity.sessionOther') }} <small>{{ item.sessionId.slice(-8) }}</small></strong>
                <p>{{ t('accountSecurity.sessionAuthenticated') }}: <time :datetime="item.authenticatedAt">{{ formatSessionDate(item.authenticatedAt) }}</time></p>
                <p>{{ t('accountSecurity.sessionExpires') }}: <time :datetime="item.expiresAt">{{ formatSessionDate(item.expiresAt) }}</time></p>
              </div>
              <UiButton
                variant="danger-ghost"
                :disabled="busy || !!sessionToRevoke"
                :aria-label="t(item.current ? 'accountSecurity.sessionRevokeCurrent' : 'accountSecurity.sessionRevokeOther', { when: sessionDisambiguator(item) })"
                @click="sessionToRevoke = item.sessionId"
              >
                {{ t(item.current ? 'accountSecurity.sessionSignOut' : 'accountSecurity.sessionRevoke') }}
              </UiButton>
            </li>
          </ul>
          <form v-if="sessionSelection" class="security-form" @submit.prevent="revokeSelectedSession">
            <p>{{ t(sessionSelection.current ? 'accountSecurity.sessionConfirmCurrent' : 'accountSecurity.sessionConfirmOther', { when: sessionDisambiguator(sessionSelection) }) }}</p>
            <div class="security-actions">
              <UiButton variant="danger" type="submit" :disabled="busy">{{ t('accountSecurity.sessionConfirm') }}</UiButton>
              <UiButton variant="secondary" :disabled="busy" @click="sessionToRevoke = ''">{{ t('accountSecurity.cancel') }}</UiButton>
            </div>
          </form>
          <div class="security-actions">
            <UiButton variant="secondary" :disabled="busy || !!sessionToRevoke" @click="loadSessions">{{ t('accountSecurity.sessionsRefresh') }}</UiButton>
            <UiButton variant="ghost" :disabled="busy" @click="sessions = null; sessionToRevoke = ''">{{ t('accountSecurity.sessionsHide') }}</UiButton>
          </div>
        </template>
        <div v-else class="security-actions">
          <UiButton variant="secondary" :disabled="busy" @click="loadSessions">{{ t('accountSecurity.sessionsShow') }}</UiButton>
        </div>
      </UiCard>
    </template>
  </section>
</template>

<style scoped>
.security-panel {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 1rem;
  max-inline-size: 42rem;
}

.security-panel p {
  margin: 0;
  overflow-wrap: anywhere;
}

.account-email-value {
  font-weight: 600;
}

.security-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.8rem;
  max-inline-size: 30rem;
}

.security-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.55rem;
}

.credential-list,
.session-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.7rem;
}

.credential-list li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding-block-end: 0.6rem;
  border-block-end: 1px solid #ece2ee;
  overflow-wrap: anywhere;
}

.credential-list li:last-child {
  padding-block-end: 0;
  border-block-end: 0;
}

.session-entry {
  display: flex;
  flex-wrap: wrap;
  align-items: start;
  justify-content: space-between;
  gap: 0.6rem;
  border-block-end: 1px solid #ece2ee;
  padding-block-end: 0.7rem;
}

.session-entry:last-child {
  padding-block-end: 0;
  border-block-end: 0;
}
</style>
