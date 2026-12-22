<script setup>
import { useI18n } from 'vue-i18n'
import { encode as encodeQr } from 'uqr'
import LotusiaCard from '../../review/LotusiaCard.vue'

const { t } = useI18n({ useScope: 'global' })

const route = useRoute()

const loading = ref(true)
const notFound = ref(false)
const profile = ref(null)
const showPayQr = ref(false)

const tipMode = ref('') // '' | '100' | '1000' | '5000' | 'custom'
const customTip = ref('')
const TIP_PRESETS = [
  { value: '100', label: '100' },
  { value: '1000', label: '1,000' },
  { value: '5000', label: '5,000' },
]
const TIP_AMOUNT_RE = /^\d+(?:\.\d{1,6})?$/
const CITIZEN_HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,22}[a-z0-9]$/
const SAFE_AT_SEGMENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i

function readPrehydrationAtHandle() {
  if (typeof window === 'undefined') return ''
  const pathMatch = String(window.location.pathname || '').match(/^\/citizens\/@([^/?#]+)\/?$/)
  if (pathMatch?.[1]) {
    try {
      return decodeURIComponent(pathMatch[1]).trim().replace(/^@/, '')
    } catch {
      return pathMatch[1].trim().replace(/^@/, '')
    }
  }
  if (typeof document !== 'undefined') {
    const fromDataAttr = document.documentElement.getAttribute('data-citizen-handle') || ''
    if (fromDataAttr.trim()) return fromDataAttr.trim().replace(/^@/, '')
    const metaEl = document.querySelector('meta[name="lotus-citizen-handle"]')
    const fromMeta = metaEl?.getAttribute('content') || ''
    if (fromMeta.trim()) return fromMeta.trim().replace(/^@/, '')
  }
  return ''
}

// Capture any `/citizens/@<handle>` path or injected edge meta synchronously before Nuxt hydration overwrites pathname.
const initialAtHandleRaw = readPrehydrationAtHandle()
let consumedInitialAtHandle = false

function restoreAtPathnameIfClobbered(rawCandidate) {
  if (typeof window === 'undefined' || !rawCandidate) return
  if (!SAFE_AT_SEGMENT_RE.test(rawCandidate)) return
  if (new URLSearchParams(window.location.search).has('handle')) return
  const currentPath = window.location.pathname || ''
  if (currentPath === '/citizens/profile' || currentPath === '/citizens/profile/') {
    const targetPath = `/citizens/@${rawCandidate.toLowerCase()}`
    window.history.replaceState(
      window.history.state,
      '',
      `${targetPath}${window.location.search}${window.location.hash}`,
    )
  }
}

useHead({
  title: () => profile.value
    ? t('citizenProfilePage.metaTitleNamed', { name: profile.value.displayName || '@' + profile.value.handle })
    : t('citizenProfilePage.metaTitleDefault'),
  meta: [{ name: 'robots', content: 'noindex' }],
  script: [
    {
      key: 'lotus-citizen-handle-init',
      tagPosition: 'head',
      tagPriority: 'critical',
      innerHTML: "(function(){try{var m=location.pathname.match(/^\\/citizens\\/@([^/?#]+)\\/?$/);if(m&&m[1]){var h=m[1];try{h=decodeURIComponent(h)}catch(_){}document.documentElement.setAttribute('data-citizen-handle',h)}}catch(_){}})()",
    },
  ],
})

const handle = ref('')
const profileUrl = computed(() => handle.value ? `https://lotus.net/citizens/@${handle.value}` : 'https://lotus.net/citizens/')

const xpiUnit = computed(() => {
  const addr = String(profile.value?.receiveAddress || '')
  return addr.startsWith('txpi1') ? t('citizenProfilePage.testXpiUnit') : 'XPI'
})

const rawTipInput = computed(() => (tipMode.value === 'custom' ? customTip.value.trim() : tipMode.value))
const validTipAmount = computed(() => {
  const raw = rawTipInput.value
  if (!raw || !TIP_AMOUNT_RE.test(raw)) return ''
  return Number(raw) > 0 ? raw : ''
})
const customTipInvalid = computed(() => tipMode.value === 'custom' && Boolean(customTip.value.trim()) && !validTipAmount.value)

const vasePayUrl = computed(() => {
  const addr = profile.value?.receiveAddress
  if (!addr) return 'https://wallet.lotus.net/'
  const base = `https://wallet.lotus.net/#pay=${encodeURIComponent(addr)}`
  return validTipAmount.value ? `${base}&amount=${encodeURIComponent(validTipAmount.value)}` : base
})

// Keep lotus: URI without ?amount= to avoid Vase mobile atom-unit mismatch.
const lotusUri = computed(() => profile.value?.receiveAddress ? `lotus:${profile.value.receiveAddress}` : '')

const payQrPayload = computed(() => {
  if (!profile.value?.receiveAddress) return ''
  return validTipAmount.value ? vasePayUrl.value : profile.value.receiveAddress
})

const payQr = computed(() => {
  if (!payQrPayload.value) return null
  const { size, data } = encodeQr(payQrPayload.value, { ecc: 'M' })
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y][x]) d += `M${x} ${y}h1v1h-1z`
    }
  }
  return { size, d }
})

const earnedStamps = computed(() =>
  (Array.isArray(profile.value?.stamps) ? profile.value.stamps : [])
    .map((s, idx) => {
      if (typeof s === 'string') return { key: `${s}-${idx}`, label: s.trim(), icon: '' }
      return {
        key: s?.id || `${s?.label || s?.name || idx}`,
        label: String(s?.label || s?.name || '').trim(),
        icon: String(s?.icon || '').trim(),
      }
    })
    .filter(s => s.label),
)

function selectTip(mode) {
  if (tipMode.value === mode && mode !== 'custom') {
    tipMode.value = ''
    return
  }
  tipMode.value = mode
}

function normalizeValidHandle(raw) {
  const clean = String(raw || '').trim().replace(/^@/, '').toLowerCase()
  return CITIZEN_HANDLE_RE.test(clean) ? clean : ''
}

function extractHandle() {
  const param = Array.isArray(route.params?.handle) ? route.params.handle[0] : route.params?.handle
  if (param) return normalizeValidHandle(param)

  const pathname = typeof window !== 'undefined' ? window.location.pathname : route.path
  const pathMatch = String(pathname || '').match(/^\/citizens\/@([^/?#]+)\/?$/)
  if (pathMatch?.[1]) {
    let decoded = pathMatch[1]
    try {
      decoded = decodeURIComponent(decoded)
    } catch {
      // Keep raw segment if malformed.
    }
    return normalizeValidHandle(decoded)
  }

  const qParam = Array.isArray(route.query?.handle) ? route.query.handle[0] : route.query?.handle
  if (qParam) return normalizeValidHandle(qParam)
  if (typeof window !== 'undefined') {
    const q = new URLSearchParams(window.location.search).get('handle') || ''
    if (q) return normalizeValidHandle(q)
  }

  if (!consumedInitialAtHandle) {
    const fallbackRaw = initialAtHandleRaw || readPrehydrationAtHandle()
    if (fallbackRaw) {
      restoreAtPathnameIfClobbered(fallbackRaw)
      return normalizeValidHandle(fallbackRaw)
    }
  }

  return ''
}

function escapeVcardText(value) {
  return String(value || '')
    .replace(/\r\n|\r/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n')
}

function downloadVcard() {
  if (!profile.value || typeof document === 'undefined') return
  const fnRaw = profile.value.displayName?.trim() || `@${profile.value.handle}`
  const fn = escapeVcardText(fnRaw)
  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `N:;${fn};;;`,
    `FN:${fn}`,
    `NICKNAME:${escapeVcardText('@' + profile.value.handle)}`,
  ]
  if (profile.value.city?.trim()) {
    lines.push(`ADR:;;;${escapeVcardText(profile.value.city.trim())};;;`)
  }
  lines.push(`URL:${profileUrl.value}`)
  if (profile.value.bio?.trim()) {
    lines.push(`NOTE:${escapeVcardText(profile.value.bio.trim())}`)
  }
  lines.push('END:VCARD', '')

  const vcf = lines.join('\r\n')
  const blob = new Blob([vcf], { type: 'text/vcard;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${profile.value.handle || 'lotusia-citizen'}.vcf`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const { fetch: citizensFetch } = useCitizensApi()
let loadSeq = 0
const verifiedBinding = ref(null)

async function loadVerified(h, seq) {
  verifiedBinding.value = null
  try {
    const res = await citizensFetch(`/api/v1/citizens/handles/${encodeURIComponent(h)}`, { retry: 0 })
    if (seq === loadSeq && res?.verified) verifiedBinding.value = res
  } catch {
    // 404 means the handle is not bound to a wallet.
  }
}

async function loadProfile() {
  const seq = ++loadSeq
  loading.value = true
  notFound.value = false
  profile.value = null
  showPayQr.value = false
  tipMode.value = ''
  customTip.value = ''

  handle.value = extractHandle()
  if (!handle.value) {
    notFound.value = true
    loading.value = false
    return
  }
  try {
    const res = await citizensFetch(`/api/citizens/profile?handle=${encodeURIComponent(handle.value)}`, { retry: 0 })
    if (seq !== loadSeq) return
    profile.value = res
    void loadVerified(handle.value, seq)
  } catch {
    if (seq !== loadSeq) return
    notFound.value = true
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

onMounted(() => {
  if (!consumedInitialAtHandle) {
    restoreAtPathnameIfClobbered(initialAtHandleRaw || readPrehydrationAtHandle())
  }
  void loadProfile()
})
onNuxtReady(() => {
  if (!consumedInitialAtHandle) {
    restoreAtPathnameIfClobbered(initialAtHandleRaw || readPrehydrationAtHandle())
  }
})
onBeforeUnmount(() => {
  if (typeof document !== 'undefined') {
    document.documentElement.removeAttribute('data-citizen-handle')
  }
})
watch(() => route.fullPath, () => {
  consumedInitialAtHandle = true
  if (typeof document !== 'undefined') {
    document.documentElement.removeAttribute('data-citizen-handle')
  }
  void loadProfile()
})
</script>

<template>
  <main id="content" tabindex="-1" class="cp-page">
    <div v-if="loading" class="cp-state">
      <p>{{ t('citizenProfilePage.loading') }}</p>
    </div>

    <div v-else-if="notFound || !profile" class="cp-state">
      <h1>{{ t('citizenProfilePage.notFoundTitle') }}</h1>
      <p>{{ t('citizenProfilePage.notFoundBody') }}</p>
      <NuxtLink class="cp-cta" to="/citizens/">{{ t('citizenProfilePage.notFoundCta') }}</NuxtLink>
    </div>

    <div v-else class="cp-wrap">
      <div class="cp-card-host">
        <LotusiaCard
          :recognition="profile.cardTitle || ''"
          :entitled-cents="profile.entitledCents || 0"
          :show-title="Boolean(profile.showTitle)"
          :tier="profile.showTitle ? (profile.preferredEdition || '') : 'citizen'"
          :display-name="profile.displayName || `@${profile.handle}`"
          :city="profile.city || ''"
          :member-label="`@${profile.handle}`"
          :cohort-year="profile.cohortYear || '2026'"
          :qr-url="profileUrl"
          :qr-caption="`@${profile.handle}`"
          :avatar-url="profile.avatarUrl || ''"
          :back-mode="profile.backMode || 'standard'"
          :card-tagline="profile.cardTagline || ''"
          :accepts-xpi="Boolean(profile.acceptsXpi)"
          :stamps="profile.stamps || []"
        />
      </div>

      <h1 class="cp-name">{{ profile.displayName || '@' + profile.handle }}</h1>

      <p v-if="profile.bio" class="cp-bio">{{ profile.bio }}</p>

      <div v-if="verifiedBinding" class="cp-badges">
        <LotusBadge variant="accent" :title="verifiedBinding.address">{{ t('citizenHandleBinding.verifiedBadge') }}</LotusBadge>
      </div>

      <div v-if="profile.acceptsXpi || earnedStamps.length" class="cp-badges" :aria-label="t('citizenProfilePage.badgesAria')">
        <LotusBadge v-if="profile.acceptsXpi" variant="accent" class="cp-accepts-badge">{{ t('citizenProfilePage.acceptsXpi') }}</LotusBadge>
        <span v-for="stamp in earnedStamps" :key="stamp.key" class="cp-stamp-pill">
          <span v-if="stamp.icon" aria-hidden="true">{{ stamp.icon }}</span>
          {{ stamp.label }}
        </span>
      </div>

      <div class="cp-contact-row">
        <LotusButton variant="secondary" @click="downloadVcard">{{ t('citizenProfilePage.saveContact') }}</LotusButton>
      </div>

      <section v-if="profile.receiveAddress" class="cp-pay" :aria-label="t('citizenProfilePage.payAria')">
        <h2>{{ t('citizenProfilePage.payTitle') }}</h2>

        <div class="cp-tip-row" role="group" :aria-label="t('citizenProfilePage.quickTipAria', { unit: xpiUnit })">
          <button
            v-for="preset in TIP_PRESETS"
            :key="preset.value"
            type="button"
            class="cp-tip-pill"
            :class="{ active: tipMode === preset.value }"
            :aria-pressed="tipMode === preset.value"
            @click="selectTip(preset.value)"
          >{{ preset.label }} {{ xpiUnit }}</button>
          <button
            type="button"
            class="cp-tip-pill"
            :class="{ active: tipMode === 'custom' }"
            :aria-pressed="tipMode === 'custom'"
            @click="selectTip('custom')"
          >{{ t('citizenProfilePage.tipCustom') }}</button>
        </div>

        <div v-if="tipMode === 'custom'" class="cp-custom-tip">
          <label>
            <span>{{ t('citizenProfilePage.customAmountLabel', { unit: xpiUnit }) }}</span>
            <input
              v-model="customTip"
              type="text"
              inputmode="decimal"
              :placeholder="t('citizenProfilePage.customAmountPlaceholder')"
              maxlength="16"
            >
          </label>
          <p v-if="customTipInvalid" class="cp-tip-err" role="alert">
            {{ t('citizenProfilePage.customAmountError') }}
          </p>
        </div>

        <div class="cp-pay-actions">
          <a class="cp-btn-primary" :href="vasePayUrl" target="_blank" rel="noopener noreferrer">
            {{ validTipAmount ? t('citizenProfilePage.openInVaseAmount', { amount: validTipAmount, unit: xpiUnit }) : t('citizenProfilePage.openInVase') }}
          </a>
          <a class="cp-btn" :href="lotusUri">{{ t('citizenProfilePage.payWithWallet') }}</a>
          <LotusButton variant="secondary" @click="showPayQr = true">{{ t('citizenProfilePage.showPayQr') }}</LotusButton>
        </div>
        <div class="cp-addr">
          <LotusAddress
            :address="profile.receiveAddress"
            :truncate="false"
            copyable
            deep-link
            :copy-label="t('citizenProfilePage.copyAddress')"
            :copied-label="t('citizenProfilePage.addressCopied')"
          />
        </div>
        <LotusDialog
          v-if="payQr"
          v-model:open="showPayQr"
          size="sm"
          :title="t('citizenProfilePage.payTitle')"
          :close-label="t('citizensUi.close')"
        >
          <div class="cp-pay-qr">
            <svg :viewBox="`-4 -4 ${payQr.size + 8} ${payQr.size + 8}`" role="img" :aria-label="validTipAmount ? t('citizenProfilePage.payQrAmountAria', { amount: validTipAmount, unit: xpiUnit }) : t('citizenProfilePage.payQrScanNote', { unit: xpiUnit })">
              <rect :x="-4" :y="-4" :width="payQr.size + 8" :height="payQr.size + 8" fill="#fff" rx="2" />
              <path :d="payQr.d" fill="#1b1122" />
            </svg>
            <p class="cp-qr-note">
              {{ validTipAmount ? t('citizenProfilePage.payQrAmountNote', { amount: validTipAmount, unit: xpiUnit }) : t('citizenProfilePage.payQrScanNote', { unit: xpiUnit }) }}
            </p>
          </div>
        </LotusDialog>
      </section>

      <section v-if="profile.links?.length" class="cp-links" :aria-label="t('citizenProfilePage.linksAria')">
        <a
          v-for="(item, i) in profile.links"
          :key="`${item.url}-${i}`"
          class="cp-link-pill"
          :href="item.url"
          target="_blank"
          rel="noopener noreferrer ugc"
        >
          <span>{{ item.label }}</span>
          <span class="cp-arrow" aria-hidden="true">↗</span>
        </a>
      </section>

      <div class="cp-foot">
        <p>{{ t('citizenProfilePage.footerPrompt') }}</p>
        <NuxtLink to="/citizens/">{{ t('citizenProfilePage.footerCta') }}</NuxtLink>
      </div>
    </div>
  </main>
</template>

<style scoped>
.cp-page {
  max-width: 38rem;
  min-height: calc(100vh - 4.25rem);
  min-block-size: max(38rem, calc(100svh - 4.25rem));
  margin: 0 auto;
  padding: clamp(1.5rem, 4vw, 2.8rem) 1.1rem 4rem;
}
.cp-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.85rem;
  min-block-size: 22rem;
  text-align: center;
  padding: 3rem 1rem;
}
.cp-state p {
  margin: 0;
}
.cp-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1.25rem;
}
.cp-card-host {
  width: 100%;
  display: flex;
  justify-content: center;
}
.cp-bio {
  margin: 0;
  text-align: center;
  max-width: 32rem;
  font-size: 1.02rem;
  line-height: 1.5;
  color: #362940;
}
.cp-badges {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.45rem;
  max-width: 31.5rem;
}
.cp-accepts-badge {
  display: inline-flex;
  align-items: center;
  padding: 0.28rem 0.78rem;
  border-radius: 999px;
  background: #ede0f5;
  border: 1px solid #b68bd1;
  color: #4a0e68;
  font-size: 0.8rem;
  font-weight: 800;
  letter-spacing: 0.02em;
}
.cp-stamp-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.28rem 0.72rem;
  border-radius: 999px;
  background: #fff;
  border: 1px solid #d9cbe0;
  color: #3f2f4d;
  font-size: 0.78rem;
  font-weight: 700;
}
.cp-contact-row {
  display: flex;
  justify-content: center;
}
.cp-contact-row :deep(.lotus-btn),
.cp-pay-actions :deep(.lotus-btn) {
  min-block-size: 44px;
  min-inline-size: 44px;
}
.cp-pay {
  width: 100%;
  max-width: 31.5rem;
  padding: 1.05rem 1.15rem;
  border: 1px solid #d9cbe0;
  border-radius: 1rem;
  background: #faf6fc;
}
.cp-pay h2 {
  margin: 0 0 0.7rem;
  font-size: 0.85rem;
  font-weight: 800;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--purple, #6b0080);
}
.cp-tip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-bottom: 0.7rem;
}
.cp-tip-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: 0.45rem 0.9rem;
  border-radius: 999px;
  border: 1.5px solid #cbbad4;
  background: #fff;
  color: #362242;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}
.cp-tip-pill.active {
  background: var(--purple, #6b0080);
  border-color: var(--purple, #6b0080);
  color: #fff;
}
.cp-custom-tip {
  margin-bottom: 0.7rem;
}
.cp-custom-tip label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.82rem;
  font-weight: 700;
  color: #3a2a44;
}
.cp-custom-tip input {
  width: 9rem;
  min-block-size: 44px;
  padding: 0.5rem 0.65rem;
  border: 1px solid #cbbad4;
  border-radius: 0.5rem;
  background: #fff;
  color: #201428;
  font: inherit;
  font-size: 1rem;
  font-weight: 500;
  box-sizing: border-box;
}
.cp-tip-err {
  margin: 0.35rem 0 0;
  font-size: 0.78rem;
  font-weight: 700;
  color: #8f162c;
}
.cp-pay-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.48rem;
}
.cp-btn-primary,
.cp-btn,
.cp-cta {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: 0.55rem 1.05rem;
  border-radius: 999px;
  font: inherit;
  font-size: 0.88rem;
  font-weight: 700;
  text-decoration: none;
  cursor: pointer;
  box-sizing: border-box;
}
.cp-btn-primary,
.cp-cta {
  background: var(--purple, #6b0080);
  border: 1.5px solid var(--purple, #6b0080);
  color: #fff;
}
.cp-btn {
  background: #fff;
  border: 1.5px solid #cbbad4;
  color: #2f1f3a;
}
.cp-btn:hover {
  border-color: var(--purple, #6b0080);
}
.cp-addr {
  margin: 0.65rem 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.75rem;
  color: #5c4d66;
  word-break: break-all;
}
.cp-addr :deep(:is(button, a)) {
  min-block-size: 44px;
  min-inline-size: 44px;
}
.cp-pay-qr {
  margin-top: 0.85rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
}
.cp-pay-qr svg {
  width: 11.5rem;
  height: 11.5rem;
  border: 1px solid #dfd2e6;
  border-radius: 0.6rem;
}
.cp-qr-note {
  margin: 0;
  font-size: 0.76rem;
  font-weight: 600;
  color: #5c4d66;
}
.cp-links {
  width: 100%;
  max-width: 31.5rem;
  display: grid;
  gap: 0.6rem;
}
.cp-link-pill {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-block-size: 44px;
  padding: 0.85rem 1.15rem;
  border: 1.5px solid #d5c5de;
  border-radius: 0.85rem;
  background: #fff;
  color: #24162c;
  font-weight: 700;
  text-decoration: none;
  box-sizing: border-box;
  transition: border-color 0.15s, transform 0.12s;
}
.cp-link-pill:hover {
  border-color: var(--purple, #6b0080);
  transform: translateY(-1px);
}
.cp-arrow {
  color: var(--purple, #6b0080);
}
.cp-foot {
  margin-top: 1rem;
  text-align: center;
  font-size: 0.9rem;
  color: #5c4d66;
}
.cp-foot p {
  margin: 0 0 0.25rem;
}
.cp-foot a {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-block-size: 44px;
  min-inline-size: 44px;
  padding: 0.25rem 0.6rem;
  color: var(--purple, #6b0080);
  font-weight: 800;
}

.cp-name { margin: .75rem 0 .25rem; font-size: 1.5rem; text-align: center; overflow-wrap: anywhere; }
</style>
