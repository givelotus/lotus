<script setup>
import { useI18n } from 'vue-i18n'

const props = defineProps({
  // Bumped by the parent after each profile save so binding state is reloaded.
  reloadKey: { type: Number, default: 0 },
})

const { t } = useI18n({ useScope: 'global' })

const loading = ref(true)
const unavailable = ref(false)
const busy = ref(false)
const errorMessage = ref('')
const statusMessage = ref('')

const handle = ref('')
const network = ref('')
const addressHrp = ref('')
const binding = ref(null)

const rebinding = ref(false)
const addressInput = ref('')
const challenge = ref(null)
const signature = ref('')
const walletHint = ref('')

const showFlow = computed(() => !binding.value || rebinding.value)
const placeholderAddress = computed(() => `${addressHrp.value || 'xpi'}1…`)

function apply(res) {
  handle.value = res?.handle || ''
  network.value = res?.network || ''
  addressHrp.value = res?.address_hrp || ''
  binding.value = res?.binding || null
}

function resetFlow() {
  challenge.value = null
  signature.value = ''
  walletHint.value = ''
  addressInput.value = ''
  rebinding.value = false
}

function apiError(err, fallbackKey) {
  return err?.data?.error || t(fallbackKey)
}

async function api(path, options = {}) {
  const init = { retry: 0, credentials: 'same-origin', ...options }
  if (init.method && init.method !== 'GET') {
    init.headers = { 'Content-Type': 'application/json', ...(init.headers || {}) }
  }
  return $fetch(`/api/v1/citizens/handles/${path}`, init)
}

async function load() {
  loading.value = true
  errorMessage.value = ''
  try {
    apply(await api('me'))
    unavailable.value = false
  } catch {
    unavailable.value = true
  } finally {
    loading.value = false
  }
}

async function requestChallenge() {
  if (busy.value) return
  busy.value = true
  errorMessage.value = ''
  statusMessage.value = ''
  walletHint.value = ''
  signature.value = ''
  try {
    challenge.value = await api('me/challenge', {
      method: 'POST',
      body: JSON.stringify({ address: addressInput.value.trim() }),
    })
  } catch (err) {
    challenge.value = null
    errorMessage.value = apiError(err, 'citizenHandleBinding.errors.challengeFailed')
  } finally {
    busy.value = false
  }
}

async function signWithExtension() {
  walletHint.value = ''
  const provider = typeof window !== 'undefined' ? window.lotus : undefined
  if (!provider || typeof provider.request !== 'function') {
    walletHint.value = t('citizenHandleBinding.walletNotDetected')
    return
  }
  try {
    const res = await provider.request({
      method: 'wallet_signMessage',
      params: { address: challenge.value.address, message: challenge.value.message },
    })
    const sig = typeof res === 'string' ? res : res?.signature
    if (typeof sig !== 'string' || !sig.trim()) throw new Error('empty signature')
    signature.value = sig.trim()
  } catch {
    walletHint.value = t('citizenHandleBinding.walletSignFailed')
  }
}

async function submitBind() {
  if (busy.value || !challenge.value) return
  busy.value = true
  errorMessage.value = ''
  statusMessage.value = ''
  try {
    const res = await api('me/bind', {
      method: 'POST',
      body: JSON.stringify({
        challenge_id: challenge.value.challenge_id,
        signature: signature.value.trim(),
      }),
    })
    apply(res)
    resetFlow()
    statusMessage.value = t('citizenHandleBinding.status.bound')
  } catch (err) {
    errorMessage.value = apiError(err, 'citizenHandleBinding.errors.bindFailed')
  } finally {
    busy.value = false
  }
}

async function removeBinding() {
  if (busy.value) return
  busy.value = true
  errorMessage.value = ''
  statusMessage.value = ''
  try {
    apply(await api('me/bind', { method: 'DELETE' }))
    resetFlow()
    statusMessage.value = t('citizenHandleBinding.status.removed')
  } catch (err) {
    errorMessage.value = apiError(err, 'citizenHandleBinding.errors.removeFailed')
  } finally {
    busy.value = false
  }
}

function startRebind() {
  resetFlow()
  rebinding.value = true
  statusMessage.value = ''
  errorMessage.value = ''
}

function formatDate(value) {
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? String(value || '') : d.toLocaleString()
}

onMounted(load)
watch(() => props.reloadKey, () => {
  resetFlow()
  statusMessage.value = ''
  load()
})
</script>

<template>
  <section v-if="!loading && !unavailable && handle" class="chb" :aria-label="t('citizenHandleBinding.heading')">
    <h4>{{ t('citizenHandleBinding.heading') }}</h4>
    <p class="chb-intro">{{ t('citizenHandleBinding.intro', { handle: '@' + handle }) }}</p>
    <p class="chb-warn">{{ t('citizenHandleBinding.handleChangeWarning') }}</p>
    <p class="chb-warn chb-public-notice" role="note">{{ t('citizenHandleBinding.publicLookupNotice', { handle: '@' + handle }) }}</p>
    <p v-if="statusMessage" class="chb-ok" role="status">{{ statusMessage }}</p>
    <p v-if="errorMessage" class="chb-err" role="alert">{{ errorMessage }}</p>

    <div v-if="binding" class="chb-bound">
      <LotusBadge variant="accent">{{ t('citizenHandleBinding.verifiedBadge') }}</LotusBadge>
      <dl class="chb-facts">
        <dt>{{ t('citizenHandleBinding.addressLabel') }}</dt>
        <dd>
          <LotusCopyField :value="binding.address" truncate :copy-label="t('citizenHandleBinding.copy')"
            :copied-label="t('citizenHandleBinding.copied')" />
        </dd>
        <dt>{{ t('citizenHandleBinding.ownerPkhLabel') }}</dt>
        <dd>
          <LotusCopyField :value="binding.owner_pkh" truncate :copy-label="t('citizenHandleBinding.copy')"
            :copied-label="t('citizenHandleBinding.copied')" />
        </dd>
        <dt>{{ t('citizenHandleBinding.verifiedAtLabel') }}</dt>
        <dd>{{ formatDate(binding.verified_at) }}</dd>
      </dl>
      <div v-if="!rebinding" class="chb-actions">
        <LotusButton variant="secondary" :disabled="busy" @click="startRebind">{{ t('citizenHandleBinding.rebind') }}</LotusButton>
        <LotusButton variant="secondary" :disabled="busy" @click="removeBinding">{{ t('citizenHandleBinding.remove') }}</LotusButton>
      </div>
    </div>

    <div v-if="showFlow" class="chb-flow">
      <p v-if="rebinding" class="chb-hint">{{ t('citizenHandleBinding.rebindHint') }}</p>
      <form class="chb-step" @submit.prevent="requestChallenge">
        <label>
          <span>{{ t('citizenHandleBinding.addressInputLabel', { network }) }}</span>
          <input v-model="addressInput" type="text" autocomplete="off" spellcheck="false" :placeholder="placeholderAddress"
            :disabled="busy">
        </label>
        <div class="chb-actions">
          <LotusButton type="submit" :disabled="busy || !addressInput.trim()">{{ t('citizenHandleBinding.getChallenge') }}</LotusButton>
          <LotusButton v-if="rebinding" variant="secondary" :disabled="busy" @click="resetFlow">{{ t('citizenHandleBinding.cancel') }}</LotusButton>
        </div>
      </form>

      <div v-if="challenge" class="chb-step">
        <LotusCopyField class="chb-message" :value="challenge.message" :label="t('citizenHandleBinding.messageLabel')"
          :copy-label="t('citizenHandleBinding.copy')" :copied-label="t('citizenHandleBinding.copied')" />
        <p class="chb-hint">{{ t('citizenHandleBinding.signInstructions') }}</p>
        <p class="chb-hint"><code>lotus-cli signmessage {{ challenge.address }} "…"</code></p>
        <div class="chb-actions">
          <LotusButton variant="secondary" :disabled="busy" @click="signWithExtension">{{ t('citizenHandleBinding.signWithWallet') }}</LotusButton>
        </div>
        <p v-if="walletHint" class="chb-hint" role="status">{{ walletHint }}</p>
        <label>
          <span>{{ t('citizenHandleBinding.signatureLabel') }}</span>
          <textarea v-model="signature" rows="3" spellcheck="false" autocomplete="off"
            :placeholder="t('citizenHandleBinding.signaturePlaceholder')" />
        </label>
        <div class="chb-actions">
          <LotusButton :disabled="busy || !signature.trim()" @click="submitBind">{{ t('citizenHandleBinding.verifyButton') }}</LotusButton>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.chb {
  margin-top: 1.4rem;
  padding: 1rem 1.1rem;
  border: 1px solid #dfd2e6;
  border-radius: 0.8rem;
  background: #fff;
  display: grid;
  gap: 0.7rem;
}
.chb h4 { margin: 0; font-size: 1rem; color: #361942; }
.chb-intro, .chb-hint, .chb-warn { margin: 0; font-size: 0.85rem; color: #53445d; }
.chb-warn { color: #7a4a00; }
.chb-ok, .chb-err { margin: 0; padding: 0.5rem 0.7rem; border-radius: 0.5rem; font-size: 0.86rem; font-weight: 700; }
.chb-ok { background: #e3f6ef; color: #0b5d47; }
.chb-err { background: #fde8ec; color: #8f162c; }
.chb-bound, .chb-flow, .chb-step { display: grid; gap: 0.6rem; }
.chb-facts { display: grid; grid-template-columns: max-content 1fr; gap: 0.35rem 0.8rem; margin: 0; align-items: center; font-size: 0.85rem; }
.chb-facts dt { font-weight: 700; color: #3a2a44; }
.chb-facts dd { margin: 0; min-width: 0; }
.chb label { display: grid; gap: 0.28rem; font-size: 0.84rem; font-weight: 700; color: #3a2a44; }
.chb input, .chb textarea {
  font: inherit; font-weight: 400; padding: 0.48rem 0.65rem; border: 1px solid #cbbad4;
  border-radius: 0.5rem; background: #fff; color: #201428;
}
.chb textarea { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.8rem; }
.chb-actions { display: flex; flex-wrap: wrap; gap: 0.6rem; }
.chb-message :deep(code) { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
