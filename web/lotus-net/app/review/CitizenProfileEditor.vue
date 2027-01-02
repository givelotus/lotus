<script setup>
import { useI18n } from 'vue-i18n'
import CitizenHandleBinding from './CitizenHandleBinding.vue'

const { t } = useI18n({ useScope: 'global' })
const { fetch: citizensFetch } = useCitizensApi()

const props = defineProps({
  preferredEdition: { type: String, default: '' },
})
const emit = defineEmits(['updated'])

const MAX_AVATAR_BYTES = 65536

const loading = ref(true)
const saving = ref(false)
const configured = ref(true)
const statusMessage = ref('')
const errorMessage = ref('')
const avatarError = ref('')

const handle = ref('')
const displayName = ref('')
const city = ref('')
const bio = ref('')
const publicEnabled = ref(true)
const showReceiveAddress = ref(true)
const links = ref([{ label: '', url: '' }])
const publicUrl = ref('')
const bindingReloadKey = ref(0)

const avatarMode = ref('lotus') // 'lotus' | 'gravatar' | 'upload'
const avatarData = ref('')
const serverAvatarMode = ref('lotus')
const serverAvatarUrl = ref('')
const gravatarUrl = ref('')
const avatarTabs = computed(() => [
  { value: 'lotus', label: t('citizenProfileEditor.avatarSeal') },
  { value: 'gravatar', label: t('citizenProfileEditor.avatarGravatar') },
  { value: 'upload', label: t('citizenProfileEditor.avatarUpload') },
])
const backTabs = computed(() => [
  { value: 'standard', label: t('citizenProfileEditor.backStandard') },
  { value: 'handout', label: t('citizenProfileEditor.backHandout') },
])
const backMode = ref('standard') // 'standard' | 'handout'
const cardTagline = ref('')
const acceptsXpi = ref(true)
const showStamps = ref(false)
const stamps = ref([])

const previewAvatarUrl = computed(() => {
  if (avatarMode.value === 'upload') {
    return avatarData.value || (serverAvatarMode.value === 'upload' ? serverAvatarUrl.value : '')
  }
  if (avatarMode.value === 'gravatar') {
    return gravatarUrl.value || (serverAvatarMode.value === 'gravatar' ? serverAvatarUrl.value : '')
  }
  return ''
})

function emitCurrent() {
  emit('updated', {
    handle: handle.value.trim().replace(/^@/, '').toLowerCase(),
    displayName: displayName.value.trim(),
    city: city.value.trim(),
    bio: bio.value.trim(),
    publicEnabled: publicEnabled.value,
    showReceiveAddress: showReceiveAddress.value,
    publicUrl: publicUrl.value,
    preferredEdition: props.preferredEdition,
    avatarMode: avatarMode.value,
    avatarUrl: previewAvatarUrl.value,
    backMode: backMode.value,
    cardTagline: cardTagline.value.trim(),
    acceptsXpi: acceptsXpi.value,
    showStamps: showStamps.value,
    stamps: showStamps.value ? stamps.value : [],
  })
}

function applyResponse(res) {
  const hasSavedProfile = Boolean(res?.handle || res?.displayName || res?.updatedAt)
  handle.value = res?.handle || ''
  displayName.value = res?.displayName || ''
  city.value = res?.city || ''
  bio.value = res?.bio || ''
  publicEnabled.value = hasSavedProfile ? Boolean(res?.publicEnabled) : true
  showReceiveAddress.value = hasSavedProfile ? Boolean(res?.showReceiveAddress) : true
  publicUrl.value = res?.publicUrl || ''
  links.value = res?.links?.length ? res.links.map(l => ({ label: l.label, url: l.url })) : [{ label: '', url: '' }]

  const rawMode = res?.avatarMode === 'seal' ? 'lotus' : res?.avatarMode
  const mode = ['lotus', 'gravatar', 'upload'].includes(rawMode) ? rawMode : 'lotus'
  avatarMode.value = mode
  serverAvatarMode.value = mode
  serverAvatarUrl.value = res?.avatarUrl || ''
  if (res?.gravatarUrl) gravatarUrl.value = res.gravatarUrl
  if (mode === 'upload' && res?.avatarData) {
    avatarData.value = res.avatarData
  } else if (mode !== 'upload') {
    avatarData.value = ''
  }

  backMode.value = res?.backMode === 'handout' ? 'handout' : 'standard'
  cardTagline.value = res?.cardTagline || ''
  acceptsXpi.value = hasSavedProfile ? Boolean(res?.acceptsXpi) : true
  showStamps.value = Boolean(res?.showStamps)
  stamps.value = Array.isArray(res?.stamps) ? res.stamps : []
}

const linkPresets = [
  { label: 'X', url: 'https://x.com/' },
  { label: 'LinkedIn', url: 'https://www.linkedin.com/in/' },
  { label: 'GitHub', url: 'https://github.com/' },
  { label: 'Rapture', url: 'https://rapture.im/' },
]

function addPresetLink(preset) {
  const emptyIdx = links.value.findIndex(item => !item.label.trim() && !item.url.trim())
  if (emptyIdx >= 0) {
    links.value[emptyIdx] = { label: preset.label, url: preset.url }
    return
  }
  if (links.value.length < 8) {
    links.value.push({ label: preset.label, url: preset.url })
  }
}

function dataUrlByteLength(dataUrl) {
  const comma = String(dataUrl || '').indexOf(',')
  if (comma < 0) return Infinity
  const b64 = dataUrl.slice(comma + 1)
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0
  return Math.floor((b64.length * 3) / 4) - pad
}

function renderCroppedSquare(img, size, mime, quality) {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  const sw = img.naturalWidth || img.width
  const sh = img.naturalHeight || img.height
  const side = Math.min(sw, sh)
  const ox = (sw - side) / 2
  const oy = (sh - side) / 2
  ctx.drawImage(img, ox, oy, side, side, 0, 0, size, size)
  return quality === undefined ? canvas.toDataURL(mime) : canvas.toDataURL(mime, quality)
}

async function compressAvatarFile(file) {
  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error(t('citizenProfileEditor.errors.decodeImage')))
      el.src = objectUrl
    })

    const attempts = [
      [256, 'image/webp', 0.84],
      [256, 'image/webp', 0.72],
      [256, 'image/webp', 0.60],
      [192, 'image/png', undefined],
      [192, 'image/jpeg', 0.78],
      [144, 'image/png', undefined],
    ]

    for (const [size, mime, quality] of attempts) {
      const candidate = renderCroppedSquare(img, size, mime, quality)
      if (dataUrlByteLength(candidate) <= MAX_AVATAR_BYTES) {
        return candidate
      }
    }
    throw new Error(t('citizenProfileEditor.errors.imageTooLarge'))
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

async function onAvatarFile(event) {
  avatarError.value = ''
  const file = event.target?.files?.[0]
  if (!file) return
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    avatarError.value = t('citizenProfileEditor.errors.invalidImageType')
    return
  }
  try {
    avatarData.value = await compressAvatarFile(file)
    avatarMode.value = 'upload'
    emitCurrent()
  } catch (err) {
    avatarError.value = err?.message || t('citizenProfileEditor.errors.processImage')
  } finally {
    if (event.target) event.target.value = ''
  }
}

function selectAvatarMode(mode) {
  avatarError.value = ''
  avatarMode.value = mode
  emitCurrent()
}

function selectBackMode(mode) {
  backMode.value = mode
  emitCurrent()
}

async function loadProfile() {
  loading.value = true
  try {
    const res = await citizensFetch('/api/member/profile', { retry: 0 })
    configured.value = res?.configured !== false
    applyResponse(res)
    emitCurrent()
  } catch {
    configured.value = false
  } finally {
    loading.value = false
  }
}

function addLink() {
  if (links.value.length < 8) links.value.push({ label: '', url: '' })
}

function removeLink(idx) {
  links.value.splice(idx, 1)
  if (!links.value.length) links.value.push({ label: '', url: '' })
}

async function saveProfile() {
  if (saving.value) return
  saving.value = true
  statusMessage.value = ''
  errorMessage.value = ''
  avatarError.value = ''
  try {
    const body = {
      handle: handle.value,
      displayName: displayName.value,
      city: city.value,
      bio: bio.value,
      preferredEdition: props.preferredEdition,
      publicEnabled: publicEnabled.value,
      showReceiveAddress: showReceiveAddress.value,
      avatarMode: avatarMode.value,
      avatarData: avatarMode.value === 'upload' ? avatarData.value : '',
      backMode: backMode.value,
      cardTagline: cardTagline.value,
      acceptsXpi: acceptsXpi.value,
      showStamps: showStamps.value,
      links: links.value.filter(l => l.label.trim() || l.url.trim()),
    }
    const res = await citizensFetch('/api/member/profile', {
      method: 'PUT',
      body,
      retry: 0,
    })
    applyResponse(res)
    statusMessage.value = publicEnabled.value && publicUrl.value
      ? t('citizenProfileEditor.status.savedPublic', { url: publicUrl.value })
      : t('citizenProfileEditor.status.savedPrivate')
    emitCurrent()
    bindingReloadKey.value += 1
  } catch (err) {
    errorMessage.value = err?.data?.error || t('citizenProfileEditor.errors.saveFailed')
  } finally {
    saving.value = false
  }
}

onMounted(loadProfile)
</script>

<template>
  <section v-if="!loading && configured" class="cpe" aria-labelledby="cpe-heading">
    <h3 id="cpe-heading">{{ t('citizenProfileEditor.heading') }}</h3>
    <p class="cpe-intro">
      {{ t('citizenProfileEditor.introBefore') }}<code>lotus.net/citizens/@handle</code>{{ t('citizenProfileEditor.introAfter') }}
    </p>

    <p v-if="statusMessage" class="cpe-ok" role="status">{{ statusMessage }}</p>
    <p v-if="errorMessage" class="cpe-err" role="alert">{{ errorMessage }}</p>

    <form class="cpe-form" @submit.prevent="saveProfile">
      <div class="cpe-grid">
        <label>{{ t('citizenProfileEditor.handleLabel') }}
          <input v-model="handle" :placeholder="t('citizenProfileEditor.handlePlaceholder')" maxlength="25" @input="emitCurrent">
        </label>
        <label>{{ t('citizenProfileEditor.displayNameLabel') }}
          <input v-model="displayName" :placeholder="t('citizenProfileEditor.displayNamePlaceholder')" maxlength="60" @input="emitCurrent">
        </label>
        <label>{{ t('citizenProfileEditor.cityLabel') }}
          <input v-model="city" :placeholder="t('citizenProfileEditor.cityPlaceholder')" maxlength="60" @input="emitCurrent">
        </label>
      </div>

      <div class="cpe-groups">
        <section class="cpe-group" aria-labelledby="cpe-card-group">
          <h4 id="cpe-card-group">{{ t('citizenProfileEditor.cardGroup') }}</h4>
          <fieldset class="cpe-fieldset">
            <legend>{{ t('citizenProfileEditor.avatarLegend') }}</legend>
            <LotusTabs class="cpe-seg" :items="avatarTabs" :model-value="avatarMode"
              :aria-label="t('citizenProfileEditor.avatarSourceAria')" @update:model-value="selectAvatarMode" />

            <p v-if="avatarMode === 'gravatar'" class="cpe-hint">
              {{ t('citizenProfileEditor.avatarGravatarHint') }}
            </p>

            <div v-if="avatarMode === 'upload'" class="cpe-upload-row">
              <div class="cpe-avatar-preview" aria-hidden="true">
                <img v-if="previewAvatarUrl" :src="previewAvatarUrl" alt="">
                <img v-else src="/assets/lotus-icon.png" class="cpe-avatar-fallback" alt="">
              </div>
              <div class="cpe-upload-controls">
                <label class="cpe-file-label">
                  {{ t('citizenProfileEditor.avatarChooseFile') }}
                  <input type="file" accept="image/png,image/jpeg,image/webp" @change="onAvatarFile">
                </label>
                <p class="cpe-hint">{{ t('citizenProfileEditor.avatarUploadHint') }}</p>
              </div>
            </div>
            <p v-if="avatarError" class="cpe-err" role="alert">{{ avatarError }}</p>
          </fieldset>
          <fieldset class="cpe-fieldset">
            <legend>{{ t('citizenProfileEditor.backLegend') }}</legend>
            <LotusTabs class="cpe-seg" :items="backTabs" :model-value="backMode"
              :aria-label="t('citizenProfileEditor.backLayoutAria')" @update:model-value="selectBackMode" />
            <p class="cpe-hint">
              {{ backMode === 'handout'
                ? t('citizenProfileEditor.backHandoutHint')
                : t('citizenProfileEditor.backStandardHint') }}
            </p>
          </fieldset>
          <label>
            <span class="cpe-label-row">
              <span>{{ t('citizenProfileEditor.taglineLabel') }}</span>
              <span class="cpe-counter">{{ cardTagline.length }} / 90</span>
            </span>
            <input
              v-model="cardTagline"
              type="text"
              maxlength="90"
              :placeholder="backMode === 'handout' ? t('citizenProfileEditor.taglineHandoutPlaceholder') : t('citizenProfileEditor.taglineStandardPlaceholder')"
              @input="emitCurrent"
            >
          </label>
          <LotusSwitch :model-value="acceptsXpi" :label="t('citizenProfileEditor.acceptsXpiLabel')"
            @update:model-value="(v) => { acceptsXpi = v; emitCurrent() }" />
          <LotusSwitch :model-value="showStamps" :label="t('citizenProfileEditor.showStampsLabel')"
            @update:model-value="(v) => { showStamps = v; emitCurrent() }" />
        </section>
        <section class="cpe-group" aria-labelledby="cpe-page-group">
          <h4 id="cpe-page-group">{{ t('citizenProfileEditor.pageGroup') }}</h4>
          <LotusSwitch :model-value="publicEnabled" :label="`${t('citizenProfileEditor.publishPrefix')}lotus.net/citizens/@${handle.trim().replace(/^@/, '').toLowerCase() || 'handle'}`"
            @update:model-value="(v) => { publicEnabled = v; emitCurrent() }" />
          <LotusSwitch :model-value="showReceiveAddress" :label="t('citizenProfileEditor.showReceiveAddressLabel')"
            @update:model-value="(v) => { showReceiveAddress = v }" />
          <label>{{ t('citizenProfileEditor.bioLabel') }}
            <textarea v-model="bio" rows="3" maxlength="220" :placeholder="t('citizenProfileEditor.bioPlaceholder')"></textarea>
          </label>
          <fieldset class="cpe-links">
            <legend>{{ t('citizenProfileEditor.linksLegend') }}</legend>
            <div v-for="(item, idx) in links" :key="idx" class="cpe-link-row">
              <input v-model="item.label" :placeholder="t('citizenProfileEditor.linkLabelPlaceholder')" maxlength="40">
              <input v-model="item.url" type="url" :placeholder="t('citizenProfileEditor.linkUrlPlaceholder')" maxlength="300">
              <button type="button" class="cpe-rm" :aria-label="t('citizenProfileEditor.removeLinkAria')" @click="removeLink(idx)">×</button>
            </div>
            <div class="cpe-link-actions">
              <button v-if="links.length < 8" type="button" class="cpe-add" @click="addLink">{{ t('citizenProfileEditor.addLink') }}</button>
              <button
                v-for="preset in linkPresets"
                v-show="links.length < 8 || links.some(item => !item.label.trim() && !item.url.trim())"
                :key="preset.label"
                type="button"
                class="cpe-add cpe-preset"
                @click="addPresetLink(preset)"
              >+ {{ preset.label }}</button>
            </div>
          </fieldset>
        </section>
      </div>

      <div class="cpe-actions">
        <LotusButton type="submit" :disabled="saving">{{ saving ? t('citizenProfileEditor.saving') : t('citizenProfileEditor.saveButton') }}</LotusButton>
        <a v-if="publicEnabled && publicUrl" :href="publicUrl" target="_blank" rel="noopener noreferrer" class="cpe-open">
          {{ t('citizenProfileEditor.openPublicPage') }}
        </a>
      </div>
    </form>

    <CitizenHandleBinding v-if="handle" :reload-key="bindingReloadKey" />
  </section>
</template>

<style scoped>
.cpe {
  container-type: inline-size;
  max-inline-size: 67rem;
  margin-block: 1.35rem;
  padding: 1.15rem 1.25rem;
  border: 1px solid #d9cbe0;
  border-radius: 1rem;
  background: #fbf8fd;
}
.cpe h3 {
  margin: 0 0 0.35rem;
  font-size: 1.08rem;
  color: #361942;
}
.cpe-intro {
  margin: 0 0 0.9rem;
  font-size: 0.9rem;
  color: #53445d;
}
.cpe-ok {
  margin: 0 0 0.75rem;
  padding: 0.55rem 0.75rem;
  border-radius: 0.55rem;
  background: #e3f6ef;
  color: #0b5d47;
  font-size: 0.88rem;
  font-weight: 700;
}
.cpe-err {
  margin: 0 0 0.75rem;
  padding: 0.55rem 0.75rem;
  border-radius: 0.55rem;
  background: #fde8ec;
  color: #8f162c;
  font-size: 0.88rem;
  font-weight: 700;
}
.cpe-form {
  display: grid;
  gap: 1.1rem;
}
/* What the card shows, and what the public page shows: side by side when there
   is room for two readable columns. */
.cpe-groups {
  display: grid;
  gap: 1.1rem;
}
@container (width >= 46rem) {
  .cpe-groups {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.cpe-group {
  display: grid;
  align-content: start;
  gap: 1rem;
  min-inline-size: 0;
  padding: 1rem;
  border: 1px solid #dfd2e6;
  border-radius: 0.75rem;
  background: #fff;
}
.cpe-group h4 {
  margin: 0;
  font-size: 0.98rem;
  color: #361942;
}
.cpe-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: 0.7rem;
}
.cpe-form label {
  display: grid;
  gap: 0.28rem;
  font-size: 0.84rem;
  font-weight: 700;
  color: #3a2a44;
}
.cpe-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
}
.cpe-counter {
  white-space: nowrap;
  font-size: 0.76rem;
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #6c5978;
}
.cpe-form input[type="text"],
.cpe-form input[type="url"],
.cpe-form input:not([type]),
.cpe-form textarea {
  font: inherit;
  font-weight: 400;
  padding: 0.48rem 0.65rem;
  border: 1px solid #cbbad4;
  border-radius: 0.5rem;
  background: #fff;
  color: #201428;
}
.cpe-fieldset,
.cpe-links {
  min-inline-size: 0;
  margin: 0;
  padding: 0;
  border: 0;
  display: grid;
  gap: 0.55rem;
}
.cpe-fieldset legend,
.cpe-links legend {
  padding: 0 0 0.4rem;
  font-size: 0.84rem;
  font-weight: 700;
  color: #3a2a44;
}
.cpe-seg {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.cpe-hint {
  margin: 0;
  font-size: 0.8rem;
  font-weight: 400;
  color: #5b4b66;
}
.cpe-upload-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.85rem;
}
.cpe-avatar-preview {
  flex: none;
  width: 3.5rem;
  height: 3.5rem;
  border-radius: 50%;
  border: 2px solid #cbbad4;
  background: #f2eaf6;
  display: grid;
  place-items: center;
  overflow: hidden;
}
.cpe-avatar-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.cpe-avatar-preview img.cpe-avatar-fallback {
  width: 72%;
  height: 72%;
  object-fit: contain;
}
.cpe-upload-controls {
  display: grid;
  gap: 0.25rem;
  min-width: 0;
}
.cpe-file-label {
  font-size: 0.82rem;
}
.cpe-file-label input[type="file"] {
  font-size: 0.8rem;
  max-width: 100%;
}
.cpe-link-row {
  font-size: 0.84rem;
  display: grid;
  grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.4fr) auto;
  gap: 0.45rem;
}
@media (max-width: 32rem) {
  .cpe-link-row {
    grid-template-columns: minmax(0, 1fr);
  }
  .cpe-rm {
    justify-self: end;
    padding: 0.25rem 0.75rem;
  }
}
.cpe-rm {
  padding: 0 0.65rem;
  border: 1px solid #d5c5de;
  border-radius: 0.45rem;
  background: #fff;
  color: #6b0080;
  font-size: 1.1rem;
  cursor: pointer;
}
.cpe-add {
  justify-self: start;
  padding: 0.32rem 0.75rem;
  border: 1.5px solid #cbbad4;
  border-radius: 999px;
  background: #fff;
  color: #462357;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
}
.cpe-link-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  align-items: center;
}
.cpe-preset {
  border-style: dashed;
  color: #5a376c;
}
  cursor: pointer;
}
.cpe-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}
.cpe-actions button {
  padding: 0.52rem 1.05rem;
  border: 0;
  border-radius: 999px;
  background: var(--purple, #6b0080);
  color: #fff;
  font: inherit;
  font-size: 0.9rem;
  font-weight: 800;
  cursor: pointer;
}
.cpe-open {
  color: var(--purple, #6b0080);
  font-weight: 800;
  font-size: 0.9rem;
}
</style>
