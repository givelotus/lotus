<script setup>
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
const publicEnabled = ref(false)
const showReceiveAddress = ref(false)
const links = ref([{ label: '', url: '' }])
const publicUrl = ref('')

const avatarMode = ref('seal') // 'seal' | 'gravatar' | 'upload'
const avatarData = ref('')
const serverAvatarMode = ref('seal')
const serverAvatarUrl = ref('')
const gravatarUrl = ref('')
const backMode = ref('standard') // 'standard' | 'handout'
const cardTagline = ref('')
const acceptsXpi = ref(false)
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
  handle.value = res?.handle || ''
  displayName.value = res?.displayName || ''
  city.value = res?.city || ''
  bio.value = res?.bio || ''
  publicEnabled.value = Boolean(res?.publicEnabled)
  showReceiveAddress.value = Boolean(res?.showReceiveAddress)
  publicUrl.value = res?.publicUrl || ''
  links.value = res?.links?.length ? res.links.map(l => ({ label: l.label, url: l.url })) : [{ label: '', url: '' }]

  const mode = ['seal', 'gravatar', 'upload'].includes(res?.avatarMode) ? res.avatarMode : 'seal'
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
  acceptsXpi.value = Boolean(res?.acceptsXpi)
  showStamps.value = Boolean(res?.showStamps)
  stamps.value = Array.isArray(res?.stamps) ? res.stamps : []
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
      el.onerror = () => reject(new Error('Could not decode image'))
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
    throw new Error('Image is too large even after compression. Try a simpler image.')
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

async function onAvatarFile(event) {
  avatarError.value = ''
  const file = event.target?.files?.[0]
  if (!file) return
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    avatarError.value = 'Choose a PNG, JPEG, or WebP image.'
    return
  }
  try {
    avatarData.value = await compressAvatarFile(file)
    avatarMode.value = 'upload'
    emitCurrent()
  } catch (err) {
    avatarError.value = err?.message || 'Could not process image.'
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
    const res = await $fetch('/api/member/profile', { retry: 0 })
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
    const res = await $fetch('/api/member/profile', {
      method: 'PUT',
      body,
      retry: 0,
    })
    applyResponse(res)
    statusMessage.value = publicEnabled.value && publicUrl.value
      ? `Saved! Scanning your card QR now opens ${publicUrl.value}`
      : 'Citizen profile saved.'
    emitCurrent()
  } catch (err) {
    errorMessage.value = err?.data?.error || 'Could not save your Citizen link profile.'
  } finally {
    saving.value = false
  }
}

onMounted(loadProfile)
</script>

<template>
  <section v-if="!loading && configured" class="cpe" aria-labelledby="cpe-heading">
    <h3 id="cpe-heading">Citizen card QR &amp; public link page</h3>
    <p class="cpe-intro">
      Claim an optional <code>lotus.net/citizens/@handle</code> page so scanning the QR code on the back
      of your card lets people pay you in XPI, open Vase, and visit your links. Private until you publish.
    </p>

    <p v-if="statusMessage" class="cpe-ok" role="status">{{ statusMessage }}</p>
    <p v-if="errorMessage" class="cpe-err" role="alert">{{ errorMessage }}</p>

    <form class="cpe-form" @submit.prevent="saveProfile">
      <div class="cpe-grid">
        <label>Handle (3–24 chars)
          <input v-model="handle" placeholder="e.g. shammah" maxlength="25" @input="emitCurrent">
        </label>
        <label>Display name on card
          <input v-model="displayName" placeholder="Lotusia Citizen" maxlength="60" @input="emitCurrent">
        </label>
        <label>City or local chapter
          <input v-model="city" placeholder="e.g. Austin Chapter" maxlength="60" @input="emitCurrent">
        </label>
      </div>

      <fieldset class="cpe-fieldset">
        <legend>Card avatar</legend>
        <div class="cpe-seg" role="radiogroup" aria-label="Avatar source">
          <button
            type="button"
            class="cpe-seg-btn"
            :class="{ active: avatarMode === 'seal' }"
            :aria-pressed="avatarMode === 'seal'"
            @click="selectAvatarMode('seal')"
          >Lotus Seal</button>
          <button
            type="button"
            class="cpe-seg-btn"
            :class="{ active: avatarMode === 'gravatar' }"
            :aria-pressed="avatarMode === 'gravatar'"
            @click="selectAvatarMode('gravatar')"
          >Gravatar (opt-in)</button>
          <button
            type="button"
            class="cpe-seg-btn"
            :class="{ active: avatarMode === 'upload' }"
            :aria-pressed="avatarMode === 'upload'"
            @click="selectAvatarMode('upload')"
          >Custom Upload</button>
        </div>

        <p v-if="avatarMode === 'gravatar'" class="cpe-hint">
          Opt-in only: loads your Gravatar image for your account email when saved, falling back to the Lotus Seal if unavailable.
        </p>

        <div v-if="avatarMode === 'upload'" class="cpe-upload-row">
          <div class="cpe-avatar-preview" aria-hidden="true">
            <img v-if="previewAvatarUrl" :src="previewAvatarUrl" alt="">
            <img v-else src="/assets/lotus-icon.png" class="cpe-avatar-fallback" alt="">
          </div>
          <div class="cpe-upload-controls">
            <label class="cpe-file-label">
              Choose image (PNG, JPEG, or WebP)
              <input type="file" accept="image/png,image/jpeg,image/webp" @change="onAvatarFile">
            </label>
            <p class="cpe-hint">Center-cropped square and compressed to fit 64 KB automatically.</p>
          </div>
        </div>
        <p v-if="avatarError" class="cpe-err" role="alert">{{ avatarError }}</p>
      </fieldset>

      <fieldset class="cpe-fieldset">
        <legend>Back of card</legend>
        <div class="cpe-seg" role="radiogroup" aria-label="Back of card layout">
          <button
            type="button"
            class="cpe-seg-btn"
            :class="{ active: backMode === 'standard' }"
            :aria-pressed="backMode === 'standard'"
            @click="selectBackMode('standard')"
          >Standard Citizen</button>
          <button
            type="button"
            class="cpe-seg-btn"
            :class="{ active: backMode === 'handout' }"
            :aria-pressed="backMode === 'handout'"
            @click="selectBackMode('handout')"
          >Leave-Behind Handout</button>
        </div>
        <p class="cpe-hint">
          {{ backMode === 'handout'
            ? 'Oversized high-contrast QR and bold headline for coffee shops, meetups, and bulletin boards.'
            : 'Classic Citizen reverse with tagline, status, cohort, and scannable QR.' }}
        </p>
      </fieldset>

      <label>
        <span class="cpe-label-row">
          <span>Card tagline (optional, shown on back)</span>
          <span class="cpe-counter">{{ cardTagline.length }} / 90</span>
        </span>
        <input
          v-model="cardTagline"
          type="text"
          maxlength="90"
          :placeholder="backMode === 'handout' ? 'Peer-to-peer digital cash' : 'We decide what counts.'"
          @input="emitCurrent"
        >
      </label>

      <label>Short bio (optional)
        <textarea v-model="bio" rows="2" maxlength="220" placeholder="What you build, sell, or care about in Lotusia"></textarea>
      </label>

      <fieldset class="cpe-links">
        <legend>Your links (up to 8, https:// only)</legend>
        <div v-for="(item, idx) in links" :key="idx" class="cpe-link-row">
          <input v-model="item.label" placeholder="Label (e.g. Rapture, Website, X)" maxlength="40">
          <input v-model="item.url" type="url" placeholder="https://..." maxlength="300">
          <button type="button" class="cpe-rm" aria-label="Remove link" @click="removeLink(idx)">×</button>
        </div>
        <button v-if="links.length < 8" type="button" class="cpe-add" @click="addLink">+ Add link</button>
      </fieldset>

      <label class="cpe-check">
        <input v-model="acceptsXpi" type="checkbox" @change="emitCurrent">
        Accepts Lotus (XPI) — adds an “Accepts XPI” badge on the back of your card and public page
      </label>

      <label class="cpe-check">
        <input v-model="showStamps" type="checkbox" @change="emitCurrent">
        Show earned stamps on my card and public profile (opt-in)
      </label>

      <label class="cpe-check">
        <input v-model="publicEnabled" type="checkbox" @change="emitCurrent">
        Publish my Citizen link page at <code>lotus.net/citizens/@{{ handle.trim().replace(/^@/, '').toLowerCase() || 'handle' }}</code>
      </label>

      <label class="cpe-check">
        <input v-model="showReceiveAddress" type="checkbox">
        Show my linked Lotus receiving address (Pay in XPI &amp; Open in Vase buttons)
      </label>

      <div class="cpe-actions">
        <button type="submit" :disabled="saving">{{ saving ? 'Saving…' : 'Save link page' }}</button>
        <a v-if="publicEnabled && publicUrl" :href="publicUrl" target="_blank" rel="noopener noreferrer" class="cpe-open">
          Open my public page ↗
        </a>
      </div>
    </form>
  </section>
</template>

<style scoped>
.cpe {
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
  gap: 0.8rem;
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
  margin: 0;
  padding: 0.75rem;
  border: 1px solid #dfd2e6;
  border-radius: 0.65rem;
  display: grid;
  gap: 0.55rem;
}
.cpe-fieldset legend,
.cpe-links legend {
  padding: 0 0.35rem;
  font-size: 0.82rem;
  font-weight: 700;
  color: #4f3d5c;
}
.cpe-seg {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.cpe-seg-btn {
  padding: 0.38rem 0.82rem;
  border: 1.5px solid #cbbad4;
  border-radius: 999px;
  background: #fff;
  color: #362242;
  font: inherit;
  font-size: 0.82rem;
  font-weight: 700;
  cursor: pointer;
}
.cpe-seg-btn.active {
  background: var(--purple, #6b0080);
  border-color: var(--purple, #6b0080);
  color: #fff;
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
  cursor: pointer;
}
.cpe-form label.cpe-check {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-weight: 600;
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
