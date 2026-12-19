<script setup>
import { useI18n } from 'vue-i18n'
import { encode as encodeQr } from 'uqr'
import { resolveTier, TIER_BY_ID } from './citizen-tiers.js'

const { t } = useI18n({ useScope: 'global' })

const props = defineProps({
  specimen: Boolean,
  recognition: { type: String, default: '' },
  entitledCents: { type: Number, default: 0 },
  showTitle: { type: Boolean, default: true },
  // Optional explicit edition override (e.g. for tier gallery preview or downward finish choice).
  tier: { type: String, default: '' },
  // Optional display name / handle & city shown on the card.
  displayName: { type: String, default: '' },
  city: { type: String, default: '' },
  // Optional member identifier shown subtly on the card (handle or masked email).
  memberLabel: { type: String, default: '' },
  // Target URL or lotus: URI encoded in the scannable QR on the back of the card.
  qrUrl: { type: String, default: 'https://lotus.net/citizens/' },
  qrCaption: { type: String, default: '' },
  cohortYear: { type: String, default: '2026' },
  compact: Boolean,
  avatarUrl: { type: String, default: '' },
  backMode: { type: String, default: 'standard' },
  cardTagline: { type: String, default: '' },
  acceptsXpi: Boolean,
  stamps: { type: Array, default: () => [] },
  // Only show PNG / MOO print-pack export controls in the signed-in owner portal.
  showExports: { type: Boolean, default: false },
})

const titleId = useId()
const flipped = ref(false)
const downloading = ref(false)
const tiltStyle = ref({})
const avatarFailed = ref(false)

watch(() => props.avatarUrl, () => {
  avatarFailed.value = false
})

const effectiveAvatar = computed(() => {
  if (avatarFailed.value) return ''
  const raw = String(props.avatarUrl || '').trim()
  return raw || ''
})

const isHandout = computed(() => props.backMode === 'handout')

const standardTagline = computed(() => String(props.cardTagline || '').trim() || t('citizenCard.defaultStandardTagline'))
const handoutTagline = computed(() => String(props.cardTagline || '').trim() || t('citizenCard.defaultHandoutTagline'))

const visibleStamps = computed(() =>
  (Array.isArray(props.stamps) ? props.stamps : [])
    .map(s => (typeof s === 'string' ? s.trim() : String(s?.label || s?.name || '').trim()))
    .filter(Boolean)
    .slice(0, 2),
)

const qrTarget = computed(() => (props.qrUrl && props.qrUrl.trim()) || 'https://lotus.net/citizens/')
const qrLabel = computed(() => {
  if (props.qrCaption) return props.qrCaption
  return qrTarget.value.replace(/^https?:\/\//, '').replace(/\/$/, '')
})
const qrMatrix = computed(() => {
  const { size, data } = encodeQr(qrTarget.value, { ecc: 'M' })
  let d = ''
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y][x]) d += `M${x} ${y}h1v1h-1z`
    }
  }
  return { size, d, data }
})

const activeTier = computed(() => {
  if (props.tier && TIER_BY_ID[props.tier]) return TIER_BY_ID[props.tier]
  return resolveTier({
    recognition: props.recognition,
    entitledCents: props.entitledCents,
    showTitle: props.showTitle,
  })
})

const tierName = computed(() => t(`citizenTiers.tiers.${activeTier.value.id}.name`))
const tierEdition = computed(() => t(`citizenTiers.tiers.${activeTier.value.id}.edition`))
const tierSealLabel = computed(() => t(`citizenTiers.tiers.${activeTier.value.id}.sealLabel`))
const tierAltMaterial = computed(() => t(`citizenTiers.tiers.${activeTier.value.id}.altMaterial`))

const endorsementLabel = computed(() => {
  if (!props.showTitle && !props.tier) return ''
  if (activeTier.value.id === 'citizen') return ''
  if (props.recognition && !props.tier) return props.recognition
  return tierName.value
})

const mrzLine = computed(() => {
  const role = activeTier.value.mrzCode
  const tag = props.specimen ? 'SPECIMEN' : 'LOTUSIA'
  const raw = `LOTUSIA<<${role}<<${props.cohortYear}<<${tag}`
  return raw.padEnd(42, '<').slice(0, 42)
})

// Mathematical SVG guilloché generators (deterministic, unique geometry per tier).
function spiroPath(cx, cy, R, r, d, steps = 360) {
  let path = ''
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2 * 3
    const x = cx + (R - r) * Math.cos(t) + d * Math.cos(((R - r) / r) * t)
    const y = cy + (R - r) * Math.sin(t) - d * Math.sin(((R - r) / r) * t)
    path += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
  }
  return path + 'Z'
}

function rosettePath(cx, cy, rBase, amp, petals, phase = 0, steps = 240) {
  let path = ''
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * Math.PI * 2
    const r = rBase + amp * Math.cos(petals * t + phase)
    const x = cx + r * Math.cos(t)
    const y = cy + r * Math.sin(t)
    path += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`
  }
  return path + 'Z'
}

function waveRibbon(yBase, amp, freq, phase) {
  let path = ''
  for (let x = 0; x <= 506; x += 6) {
    const y = yBase + amp * Math.sin((x / 506) * Math.PI * 2 * freq + phase)
    path += `${x ? 'L' : 'M'}${x} ${y.toFixed(1)}`
  }
  return path
}

const GUILLOCHE = {
  citizen: [
    rosettePath(410, 210, 128, 16, 12, 0),
    rosettePath(410, 210, 108, 13, 12, Math.PI / 12),
    rosettePath(410, 210, 86, 10, 12, 0),
    rosettePath(410, 210, 62, 7, 12, Math.PI / 12),
  ],
  supporter: [0, 1, 2, 3, 4, 5, 6].map(i =>
    waveRibbon(74 + i * 28, 15 + (i % 2) * 5, 2.5, i * 0.65),
  ),
  steward: [
    spiroPath(395, 195, 138, 46, 36, 360),
    spiroPath(395, 195, 104, 34, 24, 300),
    rosettePath(395, 195, 152, 9, 18, 0),
  ],
  patron: [
    rosettePath(398, 185, 146, 18, 16, 0),
    rosettePath(398, 185, 124, 15, 16, Math.PI / 16),
    rosettePath(398, 185, 98, 12, 8, 0),
    spiroPath(398, 185, 114, 38, 28, 320),
  ],
  benefactor: [
    ...Array.from({ length: 7 }, (_, i) => waveRibbon(55 + i * 36, 18, 3.5, i * 0.5)),
    rosettePath(380, 175, 132, 14, 20, 0),
    rosettePath(380, 175, 100, 10, 20, Math.PI / 20),
  ],
}

const activeGuilloche = computed(() => GUILLOCHE[activeTier.value.id] || GUILLOCHE.citizen)

function onPointerMove(ev) {
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  const rect = ev.currentTarget.getBoundingClientRect()
  const px = (ev.clientX - rect.left) / rect.width
  const py = (ev.clientY - rect.top) / rect.height
  const rx = (0.5 - py) * 9
  const ry = (px - 0.5) * 11
  tiltStyle.value = {
    '--rx': `${rx.toFixed(2)}deg`,
    '--ry': `${ry.toFixed(2)}deg`,
    '--gx': `${(px * 100).toFixed(1)}%`,
    '--gy': `${(py * 100).toFixed(1)}%`,
    '--sheen': '1',
  }
}

function onPointerLeave() {
  tiltStyle.value = { '--rx': '0deg', '--ry': '0deg', '--gx': '50%', '--gy': '50%', '--sheen': '0' }
}

const PNG_PALETTES = {
  citizen: { bg1: '#352042', bg2: '#22142b', border: '#c49b6c', stroke: '#f0cc9638', text: '#fff5e4', muted: '#dfb8d6', accent: '#e7c18a' },
  supporter: { bg1: '#3a4252', bg2: '#1f2530', border: '#b8c4d4', stroke: '#dce6f533', text: '#f4f7fb', muted: '#b6c4d6', accent: '#d8e3f0' },
  steward: { bg1: '#4c2c1d', bg2: '#26140c', border: '#d49464', stroke: '#f3b78436', text: '#fff2e4', muted: '#dfb594', accent: '#efb17c' },
  patron: { bg1: '#461860', bg2: '#1d0b29', border: '#e8c468', stroke: '#f6d8873c', text: '#fff9ec', muted: '#e2c5f0', accent: '#f5d47b' },
  benefactor: { bg1: '#1d1d22', bg2: '#0c0c10', border: '#c8b6e2', stroke: '#d8c8ff2e', text: '#f7f5fc', muted: '#b8b2c8', accent: '#e6d6ff' },
}

function loadImageWithTimeout(src, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    const timer = setTimeout(() => {
      img.onload = null
      img.onerror = null
      reject(new Error('Image load timeout'))
    }, timeoutMs)
    img.onload = () => {
      clearTimeout(timer)
      resolve(img)
    }
    img.onerror = (err) => {
      clearTimeout(timer)
      reject(err)
    }
    img.src = src
  })
}

function wrapCanvasText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 3) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean)
  if (!words.length) return y
  const lines = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (ctx.measureText(candidate).width <= maxWidth || !line) {
      line = candidate
    } else {
      lines.push(line)
      line = word
      if (lines.length === maxLines - 1) break
    }
  }
  if (line && lines.length < maxLines) lines.push(line)
  let cy = y
  for (let i = 0; i < lines.length; i++) {
    let out = lines[i]
    if (i === maxLines - 1 && words.length > lines.join(' ').split(/\s+/).length) {
      while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1)
      out = `${out}…`
    }
    ctx.fillText(out, x, cy)
    cy += lineHeight
  }
  return cy
}

function drawPill(ctx, text, x, y, { fill, stroke, ink, font = '700 18px "Avenir Next", "Segoe UI", system-ui, sans-serif', padX = 16, height = 34 }) {
  ctx.save()
  ctx.font = font
  const w = Math.ceil(ctx.measureText(text).width) + padX * 2
  const r = height / 2
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + w - r, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + r)
  ctx.lineTo(x + w, y + height - r)
  ctx.quadraticCurveTo(x + w, y + height, x + w - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
  ctx.fillStyle = fill
  ctx.fill()
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = 2
    ctx.stroke()
  }
  ctx.fillStyle = ink
  ctx.textBaseline = 'middle'
  ctx.fillText(text, x + padX, y + height / 2 + 1)
  ctx.restore()
  return w
}

function drawCanvasQr(ctx, { size, data }, { qrTargetPx, boxX, boxY, caption }) {
  // ISO 18004: integer pixel module size (floor, never ceil) and 4-module quiet zone.
  const cell = Math.max(2, Math.floor(qrTargetPx / size))
  const qrPx = cell * size
  const pad = cell * 4
  const boxW = qrPx + pad * 2
  const captionBand = 34
  const boxH = qrPx + pad * 2 + captionBand
  const x0 = Math.round(boxX)
  const y0 = Math.round(boxY)

  ctx.fillStyle = '#ffffff'
  ctx.fillRect(x0, y0, boxW, boxH)
  ctx.fillStyle = '#1b1122'
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y][x]) ctx.fillRect(x0 + pad + x * cell, y0 + pad + y * cell, cell, cell)
    }
  }
  ctx.fillStyle = '#2b1838'
  ctx.textAlign = 'center'
  ctx.font = '700 17px ui-monospace, SFMono-Regular, Menlo, monospace'
  ctx.fillText(String(caption || '').slice(0, 26), x0 + boxW / 2, y0 + qrPx + pad * 2 + 20)
  ctx.textAlign = 'left'
  return { boxW, boxH }
}

async function renderFaceBlob(side, { mooBleed = false } = {}) {
  // Screen export: 1012x638 (2x CR80, rounded corners).
  // MOO US Business Card 300 DPI full-bleed: 3.62" x 2.12" = 1086x636 (square corners, bleed to edge).
  const W = mooBleed ? 1086 : 1012
  const H = mooBleed ? 636 : 638
  const bleed = mooBleed ? 18 : 0 // 0.06" @ 300 DPI per side
  const safe = 54 // 0.18" total safe zone from bleed edge
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  const pal = PNG_PALETTES[activeTier.value.id] || PNG_PALETTES.citizen

  if (!mooBleed) {
    const r = 34
    ctx.beginPath()
    ctx.moveTo(r, 0); ctx.lineTo(W - r, 0); ctx.quadraticCurveTo(W, 0, W, r)
    ctx.lineTo(W, H - r); ctx.quadraticCurveTo(W, H, W - r, H)
    ctx.lineTo(r, H); ctx.quadraticCurveTo(0, H, 0, H - r)
    ctx.lineTo(0, r); ctx.quadraticCurveTo(0, 0, r, 0); ctx.closePath()
    ctx.clip()
  }

  // Base gradient (extends all the way to full bleed edge)
  const bg = ctx.createLinearGradient(0, 0, W, H)
  bg.addColorStop(0, pal.bg1)
  bg.addColorStop(1, pal.bg2)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, W, H)

  // Holographic kinegram strip for Benefactor
  if (activeTier.value.id === 'benefactor') {
    const holo = ctx.createLinearGradient(W - 110, 0, W - 40, H)
    holo.addColorStop(0, 'rgba(130, 230, 255, 0.35)')
    holo.addColorStop(0.28, 'rgba(220, 145, 255, 0.42)')
    holo.addColorStop(0.55, 'rgba(255, 215, 130, 0.38)')
    holo.addColorStop(0.8, 'rgba(110, 240, 195, 0.36)')
    holo.addColorStop(1, 'rgba(160, 170, 255, 0.35)')
    ctx.fillStyle = holo
    ctx.fillRect(W - 96 - bleed, 28 + bleed, 44, H - (56 + bleed * 2))
  }

  // Guilloché paths scaled to card (reduced opacity on back for crisp print contrast)
  ctx.save()
  if (side === 'back') ctx.globalAlpha = 0.15
  ctx.scale(W / 506, H / 319)
  ctx.strokeStyle = pal.stroke
  ctx.lineWidth = 1.15
  for (const d of activeGuilloche.value) {
    ctx.stroke(new Path2D(d))
  }
  ctx.restore()

  // Double border inside trim safe zone
  const bIn = 18 + bleed
  ctx.strokeStyle = pal.border
  ctx.lineWidth = 3
  ctx.strokeRect(bIn, bIn, W - bIn * 2, H - bIn * 2)
  ctx.globalAlpha = 0.45
  ctx.lineWidth = 1
  ctx.strokeRect(bIn + 10, bIn + 10, W - (bIn + 10) * 2, H - (bIn + 10) * 2)
  ctx.globalAlpha = 1

  const left = Math.max(safe, 56 + (mooBleed ? 4 : 0))
  const rightPad = Math.max(safe, activeTier.value.id === 'benefactor' ? 120 + bleed : left)

  if (side === 'back' && isHandout.value) {
    // Leave-Behind / Handout back: bold headline, tagline, optional Accepts XPI pill, oversized QR
    const { size, data } = qrMatrix.value
    const qrTargetPx = 270
    const cell = Math.max(2, Math.floor(qrTargetPx / size))
    const boxW = cell * size + cell * 8
    const boxH = boxW + 34
    const boxX = W - rightPad - boxW
    const boxY = Math.max(safe, Math.round((H - boxH) / 2))

    drawCanvasQr(ctx, { size, data }, { qrTargetPx, boxX, boxY, caption: qrLabel.value })

    const copyMaxW = Math.max(240, boxX - left - 36)
    ctx.fillStyle = pal.accent
    ctx.font = '800 20px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    ctx.fillText(t('citizenCard.kingdomOfLotus').toUpperCase(), left, Math.max(safe + 24, 92))

    ctx.fillStyle = pal.text
    ctx.font = '800 36px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    let cursorY = wrapCanvasText(ctx, t('citizenCard.handoutHeadline'), left, 168, copyMaxW, 46, 3)

    ctx.fillStyle = pal.muted
    ctx.font = '500 24px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    cursorY = wrapCanvasText(ctx, handoutTagline.value, left, cursorY + 14, copyMaxW, 34, 3)

    if (props.acceptsXpi) {
      drawPill(ctx, t('citizenCard.acceptsXpi'), left, Math.min(H - safe - 44, cursorY + 18), {
        fill: 'rgba(255, 255, 255, 0.14)',
        stroke: pal.accent,
        ink: pal.text,
        font: '800 20px "Avenir Next", "Segoe UI", system-ui, sans-serif',
        padX: 18,
        height: 40,
      })
    }
  } else if (side === 'back') {
    // Standard Citizen back
    const topY = Math.max(safe + 24, 86)
    ctx.fillStyle = pal.accent
    ctx.font = '800 22px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    ctx.fillText(t('citizenCard.backEyebrow', { edition: tierEdition.value }).toUpperCase(), left, topY)

    ctx.strokeStyle = pal.border
    ctx.globalAlpha = 0.45
    ctx.beginPath(); ctx.moveTo(left, topY + 26); ctx.lineTo(W - rightPad, topY + 26); ctx.stroke()
    ctx.globalAlpha = 1

    // Crisp QR box on the right (ISO 4-module quiet zone, integer modules)
    const { size, data } = qrMatrix.value
    const qrTargetPx = 216
    const cell = Math.max(2, Math.floor(qrTargetPx / size))
    const boxW = cell * size + cell * 8
    const boxX = W - rightPad - boxW
    const boxY = topY + 48
    drawCanvasQr(ctx, { size, data }, { qrTargetPx, boxX, boxY, caption: qrLabel.value })

    const copyMaxW = Math.max(240, boxX - left - 32)
    ctx.fillStyle = pal.text
    ctx.font = '700 28px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    let cursorY = wrapCanvasText(ctx, standardTagline.value, left, topY + 86, copyMaxW, 38, 3)

    let pillY = cursorY + 10
    if (props.acceptsXpi) {
      drawPill(ctx, t('citizenCard.acceptsXpi'), left, pillY, {
        fill: 'rgba(255, 255, 255, 0.14)',
        stroke: pal.accent,
        ink: pal.text,
        font: '700 18px "Avenir Next", "Segoe UI", system-ui, sans-serif',
        padX: 16,
        height: 34,
      })
      pillY += 50
    }

    const statusY = Math.max(pillY + 22, 336)
    ctx.fillStyle = pal.accent
    ctx.font = '700 21px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    ctx.fillText(endorsementLabel.value ? t('citizenCard.canvasStatusEndorsed', { endorsement: endorsementLabel.value.toUpperCase() }) : t('citizenCard.canvasStatusCitizen'), left, statusY)
    ctx.fillStyle = pal.muted
    ctx.font = '600 20px ui-monospace, SFMono-Regular, Menlo, monospace'
    ctx.fillText(t('citizenCard.canvasCohort', { year: props.cohortYear }), left, statusY + 36)

    if (visibleStamps.value.length) {
      ctx.fillStyle = pal.muted
      ctx.font = '600 18px "Avenir Next", "Segoe UI", system-ui, sans-serif'
      ctx.fillText(visibleStamps.value.join('  ·  '), left, Math.min(H - safe - 50, statusY + 72))
    }

    ctx.fillStyle = pal.muted
    ctx.font = '500 18px ui-monospace, SFMono-Regular, Menlo, monospace'
    ctx.fillText(mrzLine.value, left, H - safe - 6)
  } else {
    // Front face
    const topY = Math.max(safe + 24, 86)
    ctx.fillStyle = pal.accent
    ctx.font = '700 26px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    ctx.fillText(t('citizenCard.kingdomOfLotus').toUpperCase(), left, topY)
    ctx.textAlign = 'right'
    ctx.font = '700 20px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    ctx.fillStyle = pal.muted
    const badgeText = props.specimen ? t('citizenCard.specimenBadge', { edition: tierEdition.value }).toUpperCase() : tierEdition.value.toUpperCase()
    ctx.fillText(badgeText, W - rightPad, topY - 2)
    ctx.textAlign = 'left'

    // Divider
    ctx.strokeStyle = pal.border
    ctx.globalAlpha = 0.45
    ctx.beginPath(); ctx.moveTo(left, topY + 26); ctx.lineTo(W - rightPad, topY + 26); ctx.stroke()
    ctx.globalAlpha = 1

    // Seal circle + avatar (CORS-safe circular cover crop) or lotus icon fallback
    const sx = left + 72, sy = H / 2 - 24, sr = 66
    const sealGrad = ctx.createRadialGradient(sx - 12, sy - 12, 8, sx, sy, sr)
    sealGrad.addColorStop(0, '#fff7e2')
    sealGrad.addColorStop(1, pal.border)
    ctx.fillStyle = sealGrad
    ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill()

    let drewAvatar = false
    if (effectiveAvatar.value) {
      try {
        const avatarImg = await loadImageWithTimeout(effectiveAvatar.value, 3000)
        const sw = avatarImg.naturalWidth || avatarImg.width
        const sh = avatarImg.naturalHeight || avatarImg.height
        if (sw > 0 && sh > 0) {
          const sideLen = Math.min(sw, sh)
          const ox = (sw - sideLen) / 2
          const oy = (sh - sideLen) / 2
          ctx.save()
          ctx.beginPath()
          ctx.arc(sx, sy, sr - 2, 0, Math.PI * 2)
          ctx.clip()
          ctx.drawImage(avatarImg, ox, oy, sideLen, sideLen, sx - sr, sy - sr, sr * 2, sr * 2)
          ctx.restore()
          drewAvatar = true
        }
      } catch {
        // Fall back to Lotus seal icon below
      }
    }
    if (!drewAvatar) {
      try {
        const img = await loadImageWithTimeout('/assets/lotus-icon.png', 3000)
        ctx.drawImage(img, sx - 42, sy - 42, 84, 84)
      } catch {
        // Proceed cleanly if icon fails to load
      }
    }

    ctx.strokeStyle = pal.accent
    ctx.lineWidth = 4
    ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.stroke()

    // Main title & endorsement
    const tx = left + 172
    const citizenLabel = t('citizenCard.defaultDisplayName')
    ctx.fillStyle = pal.text
    ctx.font = '800 52px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    ctx.fillText(props.displayName || citizenLabel, tx, sy - 10)
    if (endorsementLabel.value) {
      ctx.fillStyle = pal.accent
      ctx.font = '700 27px "Avenir Next", "Segoe UI", system-ui, sans-serif'
      ctx.fillText(`${endorsementLabel.value} · ${props.displayName ? citizenLabel : tierEdition.value}`, tx, sy + 36)
    } else {
      ctx.fillStyle = pal.muted
      ctx.font = '600 24px "Avenir Next", "Segoe UI", system-ui, sans-serif'
      ctx.fillText(props.displayName ? `${citizenLabel} · ${tierSealLabel.value}` : tierSealLabel.value, tx, sy + 34)
    }
    const subMeta = [props.city, props.memberLabel].filter(Boolean).join(' · ')
    if (subMeta) {
      ctx.fillStyle = pal.muted
      ctx.font = '500 21px ui-monospace, SFMono-Regular, Menlo, monospace'
      ctx.fillText(subMeta, tx, sy + 72)
    }

    // Footer motto & MRZ (strictly inside 54px safe zone)
    ctx.strokeStyle = pal.border
    ctx.globalAlpha = 0.45
    ctx.beginPath(); ctx.moveTo(left, H - safe - 92); ctx.lineTo(W - rightPad, H - safe - 92); ctx.stroke()
    ctx.globalAlpha = 1

    ctx.fillStyle = pal.text
    ctx.font = '600 24px "Avenir Next", "Segoe UI", system-ui, sans-serif'
    ctx.fillText(t('citizenCard.motto'), left, H - safe - 46)
    ctx.fillStyle = pal.muted
    ctx.font = '500 18px ui-monospace, SFMono-Regular, Menlo, monospace'
    ctx.fillText(mrzLine.value, left, H - safe - 6)
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error('PNG export failed'))), 'image/png')
  })
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.download = filename
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function downloadPng() {
  if (typeof document === 'undefined' || downloading.value) return
  downloading.value = true
  try {
    const side = flipped.value ? 'back' : 'front'
    const blob = await renderFaceBlob(side, { mooBleed: false })
    triggerBlobDownload(blob, `lotusia-citizen-${activeTier.value.id}-${side}.png`)
  } finally {
    downloading.value = false
  }
}

async function downloadMooPack() {
  if (typeof document === 'undefined' || downloading.value) return
  downloading.value = true
  try {
    const front = await renderFaceBlob('front', { mooBleed: true })
    triggerBlobDownload(front, `lotusia-citizen-${activeTier.value.id}-moo-front-300dpi.png`)
    await new Promise(r => setTimeout(r, 180))
    const back = await renderFaceBlob('back', { mooBleed: true })
    triggerBlobDownload(back, `lotusia-citizen-${activeTier.value.id}-moo-back-300dpi.png`)
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <div class="lc-wrap" :class="{ 'lc-compact': compact }">
    <div
      class="lc-stage"
      :class="[`lc-tier-${activeTier.id}`, { 'lc-flipped': flipped }]"
      :style="tiltStyle"
      @pointermove="onPointerMove"
      @pointerleave="onPointerLeave"
    >
      <div class="lc-flipper">
        <!-- FRONT FACE -->
        <section
          class="lc-face lc-front"
          :aria-labelledby="titleId"
          :aria-label="t('citizenCard.frontAria', { edition: tierEdition, material: tierAltMaterial })"
        >
          <svg class="lc-guilloche" viewBox="0 0 506 319" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
            <path v-for="(d, i) in activeGuilloche" :key="i" :d="d" />
          </svg>
          <div v-if="activeTier.id === 'benefactor'" class="lc-kinegram" aria-hidden="true"></div>
          <div class="lc-sheen" aria-hidden="true"></div>

          <div class="lc-top">
            <span class="lc-kingdom">{{ t('citizenCard.kingdomOfLotus') }}</span>
            <span class="lc-edition">
              {{ specimen ? t('citizenCard.specimenBadge', { edition: tierEdition }) : tierEdition }}
            </span>
          </div>

          <div class="lc-body">
            <div class="lc-seal" :class="{ 'lc-seal-avatar': Boolean(effectiveAvatar) }" aria-hidden="true">
              <img
                v-if="effectiveAvatar"
                :src="effectiveAvatar"
                class="lc-avatar"
                alt=""
                width="64"
                height="64"
                crossorigin="anonymous"
                referrerpolicy="no-referrer"
                @error="avatarFailed = true"
              />
              <img v-else src="/assets/lotus-icon.png" alt="" width="48" height="48" />
            </div>
            <div class="lc-identity">
              <h2 :id="titleId">{{ displayName || t('citizenCard.defaultDisplayName') }}</h2>
              <p v-if="endorsementLabel" class="lc-tier-badge">
                <strong>{{ endorsementLabel }}</strong>
                <span> · {{ displayName ? t('citizenCard.defaultDisplayName') : tierEdition }}</span>
              </p>
              <p v-else class="lc-seal-sub">{{ displayName ? `${t('citizenCard.defaultDisplayName')} · ${tierSealLabel}` : tierSealLabel }}</p>
              <p v-if="city || memberLabel" class="lc-member">
                {{ [city, memberLabel].filter(Boolean).join(' · ') }}
              </p>
            </div>
          </div>

          <div class="lc-foot">
            <p class="lc-motto">{{ t('citizenCard.motto') }}</p>
            <p class="lc-mrz" aria-hidden="true">{{ mrzLine }}</p>
          </div>
        </section>

        <!-- BACK FACE -->
        <section class="lc-face lc-back" :class="{ 'lc-back-handout': isHandout }" :aria-label="t('citizenCard.backAria')">
          <svg class="lc-guilloche lc-guilloche-back" viewBox="0 0 506 319" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
            <path v-for="(d, i) in activeGuilloche" :key="`b${i}`" :d="d" />
          </svg>
          <div v-if="isHandout" class="lc-back-inner lc-handout-inner">
            <div class="lc-handout-grid">
              <div class="lc-handout-copy">
                <p class="lc-handout-eyebrow">{{ t('citizenCard.kingdomOfLotus') }}</p>
                <p class="lc-handout-headline">{{ t('citizenCard.handoutHeadline') }}</p>
                <p class="lc-handout-tagline">{{ handoutTagline }}</p>
                <span v-if="acceptsXpi" class="lc-accepts-pill">{{ t('citizenCard.acceptsXpi') }}</span>
              </div>
              <div class="lc-qr-box lc-qr-box-handout" :title="t('citizenCard.qrScanTitle', { target: qrTarget })">
                <svg
                  class="lc-qr lc-qr-handout"
                  :viewBox="`-4 -4 ${qrMatrix.size + 8} ${qrMatrix.size + 8}`"
                  role="img"
                  :aria-label="t('citizenCard.qrAria', { label: qrLabel })"
                >
                  <rect :x="-4" :y="-4" :width="qrMatrix.size + 8" :height="qrMatrix.size + 8" fill="#ffffff" rx="2" />
                  <path :d="qrMatrix.d" fill="#1b1122" />
                </svg>
                <span class="lc-qr-caption">{{ qrLabel }}</span>
              </div>
            </div>
          </div>
          <div v-else class="lc-back-inner">
            <p class="lc-back-eyebrow">{{ t('citizenCard.backEyebrow', { edition: tierEdition }) }}</p>
            <div class="lc-back-grid">
              <div class="lc-back-copy">
                <p class="lc-back-tagline">{{ standardTagline }}</p>
                <div v-if="acceptsXpi || visibleStamps.length" class="lc-back-badges">
                  <span v-if="acceptsXpi" class="lc-accepts-pill">{{ t('citizenCard.acceptsXpi') }}</span>
                  <span v-for="(stamp, idx) in visibleStamps" :key="`${stamp}-${idx}`" class="lc-stamp-chip">{{ stamp }}</span>
                </div>
                <dl class="lc-back-meta">
                  <div>
                    <dt>{{ t('citizenCard.statusLabel') }}</dt>
                    <dd>{{ endorsementLabel ? t('citizenCard.statusEndorsed', { endorsement: endorsementLabel }) : t('citizenCard.defaultDisplayName') }}</dd>
                  </div>
                  <div>
                    <dt>{{ t('citizenCard.cohortLabel') }}</dt>
                    <dd>{{ cohortYear }}</dd>
                  </div>
                </dl>
              </div>
              <div class="lc-qr-box" :title="t('citizenCard.qrScanTitle', { target: qrTarget })">
                <svg
                  class="lc-qr"
                  :viewBox="`-4 -4 ${qrMatrix.size + 8} ${qrMatrix.size + 8}`"
                  role="img"
                  :aria-label="t('citizenCard.qrAria', { label: qrLabel })"
                >
                  <rect :x="-4" :y="-4" :width="qrMatrix.size + 8" :height="qrMatrix.size + 8" fill="#ffffff" rx="2" />
                  <path :d="qrMatrix.d" fill="#1b1122" />
                </svg>
                <span class="lc-qr-caption">{{ qrLabel }}</span>
              </div>
            </div>
            <p class="lc-mrz" aria-hidden="true">{{ mrzLine }}</p>
          </div>
        </section>
      </div>
    </div>

    <div v-if="!compact" class="lc-actions">
      <button type="button" class="lc-btn" :aria-pressed="flipped" @click="flipped = !flipped">
        {{ flipped ? t('citizenCard.showFront') : t('citizenCard.flipCard') }}
      </button>
      <template v-if="showExports">
        <button type="button" class="lc-btn" :disabled="downloading" @click="downloadPng">
          {{ downloading ? t('citizenCard.saving') : t('citizenCard.downloadPng') }}
        </button>
        <button type="button" class="lc-btn" :disabled="downloading" :title="t('citizenCard.mooTitle')" @click="downloadMooPack">
          {{ downloading ? t('citizenCard.exporting') : t('citizenCard.mooPrintPack') }}
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.lc-wrap {
  max-width: 31.5rem;
}
.lc-stage {
  --rx: 0deg;
  --ry: 0deg;
  --gx: 50%;
  --gy: 50%;
  --sheen: 0;
  perspective: 1100px;
}
.lc-flipper {
  position: relative;
  width: 100%;
  aspect-ratio: 1.586 / 1;
  min-height: 14.5rem;
  transform-style: preserve-3d;
  transition: transform 0.55s cubic-bezier(0.22, 1, 0.36, 1);
  transform: rotateX(var(--rx)) rotateY(var(--ry));
}
.lc-stage.lc-flipped .lc-flipper {
  transform: rotateY(180deg);
}
.lc-face {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: clamp(0.95rem, 3.2vw, 1.35rem) clamp(1.05rem, 3.6vw, 1.5rem);
  border-radius: 0.95rem;
  border: 1.5px solid var(--lc-border);
  background: var(--lc-bg);
  color: var(--lc-ink);
  box-shadow:
    inset 0 0 0 0.28rem var(--lc-inset-dark),
    inset 0 0 0 0.34rem var(--lc-border-soft),
    0 0.9rem 2.2rem rgba(24, 12, 34, 0.26);
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.lc-front {
  transform: rotateY(0deg) translateZ(1px);
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition: opacity 0.12s ease 0.14s, visibility 0s linear 0s;
}
.lc-back {
  transform: rotateY(180deg) translateZ(1px);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.12s ease, visibility 0s linear 0.14s;
}
.lc-stage.lc-flipped .lc-front {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.12s ease, visibility 0s linear 0.14s;
}
.lc-stage.lc-flipped .lc-back {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition: opacity 0.12s ease 0.14s, visibility 0s linear 0s;
}

/* Tier Material Palettes */
.lc-tier-citizen {
  --lc-bg:
    radial-gradient(ellipse at 85% 95%, rgba(164, 106, 152, 0.42), transparent 62%),
    linear-gradient(135deg, #362044 0%, #22142c 100%);
  --lc-border: #c59b6d;
  --lc-border-soft: rgba(197, 155, 109, 0.52);
  --lc-inset-dark: rgba(25, 14, 33, 0.72);
  --lc-ink: #fff6e6;
  --lc-muted: #e3bedb;
  --lc-accent: #ecc690;
  --lc-guilloche: rgba(240, 204, 150, 0.2);
  --lc-seal-bg: radial-gradient(circle at 35% 30%, #fff7e2, #d8b58a);
}
.lc-tier-supporter {
  --lc-bg:
    repeating-linear-gradient(112deg, rgba(255, 255, 255, 0.035) 0 2px, transparent 2px 6px),
    radial-gradient(ellipse at 18% 12%, rgba(212, 226, 244, 0.26), transparent 55%),
    linear-gradient(135deg, #3e4758 0%, #242b38 52%, #191f29 100%);
  --lc-border: #b8c6d9;
  --lc-border-soft: rgba(184, 198, 217, 0.55);
  --lc-inset-dark: rgba(20, 25, 34, 0.72);
  --lc-ink: #f4f8fd;
  --lc-muted: #b7c6db;
  --lc-accent: #dde8f7;
  --lc-guilloche: rgba(220, 232, 248, 0.2);
  --lc-seal-bg: radial-gradient(circle at 35% 30%, #ffffff, #a9b9ce);
}
.lc-tier-steward {
  --lc-bg:
    radial-gradient(ellipse at 82% 85%, rgba(226, 148, 92, 0.36), transparent 58%),
    radial-gradient(ellipse at 12% 15%, rgba(242, 188, 134, 0.2), transparent 52%),
    linear-gradient(135deg, #523020 0%, #341d12 52%, #211009 100%);
  --lc-border: #da9968;
  --lc-border-soft: rgba(218, 153, 104, 0.58);
  --lc-inset-dark: rgba(28, 14, 8, 0.72);
  --lc-ink: #fff4e8;
  --lc-muted: #e2b898;
  --lc-accent: #f3b884;
  --lc-guilloche: rgba(245, 186, 134, 0.22);
  --lc-seal-bg: radial-gradient(circle at 35% 30%, #fff1df, #cf8956);
}
.lc-tier-patron {
  --lc-bg:
    radial-gradient(ellipse at 80% 18%, rgba(245, 206, 106, 0.26), transparent 52%),
    radial-gradient(ellipse at 20% 90%, rgba(164, 72, 214, 0.38), transparent 60%),
    linear-gradient(135deg, #4d1969 0%, #2d0d40 55%, #190724 100%);
  --lc-border: #ecc86a;
  --lc-border-soft: rgba(236, 200, 106, 0.65);
  --lc-inset-dark: rgba(22, 6, 33, 0.75);
  --lc-ink: #fffaf0;
  --lc-muted: #e3c8f2;
  --lc-accent: #f8d87c;
  --lc-guilloche: rgba(248, 216, 124, 0.24);
  --lc-seal-bg: radial-gradient(circle at 35% 30%, #fff8dc, #dfb34d);
}
.lc-tier-benefactor {
  --lc-bg:
    radial-gradient(ellipse at 15% 15%, rgba(164, 132, 255, 0.16), transparent 50%),
    radial-gradient(ellipse at 80% 85%, rgba(102, 232, 210, 0.14), transparent 55%),
    linear-gradient(135deg, #212128 0%, #111116 55%, #09090d 100%);
  --lc-border: #cbb9e8;
  --lc-border-soft: rgba(203, 185, 232, 0.52);
  --lc-inset-dark: rgba(8, 8, 12, 0.85);
  --lc-ink: #f8f6fd;
  --lc-muted: #bcb6cc;
  --lc-accent: #e8daff;
  --lc-guilloche: rgba(214, 198, 255, 0.18);
  --lc-seal-bg: radial-gradient(circle at 35% 30%, #ffffff, #b9a4dc);
}

.lc-guilloche {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.lc-guilloche path {
  fill: none;
  stroke: var(--lc-guilloche);
  stroke-width: 1.05;
}
.lc-guilloche-back path {
  opacity: 0.35;
}

/* Holographic iridescent kinegram security strip for Benefactor */
.lc-kinegram {
  position: absolute;
  top: 0.7rem;
  bottom: 0.7rem;
  right: 1.15rem;
  width: 1.45rem;
  border-radius: 3px;
  background: linear-gradient(
    180deg,
    rgba(116, 234, 255, 0.42) 0%,
    rgba(218, 134, 255, 0.48) 26%,
    rgba(255, 214, 120, 0.44) 52%,
    rgba(104, 240, 192, 0.44) 76%,
    rgba(154, 168, 255, 0.46) 100%
  );
  background-size: 100% 220%;
  background-position: 0 var(--gy);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.28);
  mix-blend-mode: screen;
  pointer-events: none;
  z-index: 1;
}
.lc-tier-benefactor .lc-top,
.lc-tier-benefactor .lc-body,
.lc-tier-benefactor .lc-foot {
  padding-inline-end: 2.2rem;
}

.lc-sheen {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    circle at var(--gx) var(--gy),
    rgba(255, 255, 255, 0.2) 0%,
    rgba(255, 255, 255, 0.04) 36%,
    transparent 65%
  );
  opacity: var(--sheen);
  transition: opacity 0.25s ease;
  pointer-events: none;
  z-index: 2;
}

.lc-top,
.lc-body,
.lc-foot,
.lc-back-inner {
  position: relative;
  z-index: 3;
}
.lc-top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.4rem 0.75rem;
  padding-bottom: 0.48rem;
  border-bottom: 1px solid var(--lc-border-soft);
}
.lc-kingdom {
  font-size: clamp(0.76rem, 2.3vw, 0.92rem);
  font-weight: 800;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--lc-accent);
}
.lc-edition {
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--lc-muted);
}

.lc-body {
  display: flex;
  align-items: center;
  gap: clamp(0.75rem, 2.8vw, 1.15rem);
  margin: 0.55rem 0;
}
.lc-seal {
  flex: none;
  display: grid;
  place-items: center;
  width: clamp(3.3rem, 10vw, 4.1rem);
  height: clamp(3.3rem, 10vw, 4.1rem);
  border-radius: 50%;
  border: 2px solid var(--lc-border);
  background: var(--lc-seal-bg);
  box-shadow: 0 0 0 3px var(--lc-inset-dark), 0 0 0 4px var(--lc-border-soft);
  overflow: hidden;
}
.lc-seal img {
  width: 76%;
  height: 76%;
  object-fit: contain;
}
.lc-seal img.lc-avatar {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: 50%;
}
.lc-identity h2 {
  margin: 0;
  padding: 0;
  border: 0;
  color: var(--lc-ink);
  font-size: clamp(1.35rem, 4.2vw, 1.85rem);
  line-height: 1.08;
  letter-spacing: -0.015em;
}
.lc-tier-badge,
.lc-seal-sub,
.lc-member {
  margin: 0.25rem 0 0;
  font-size: 0.86rem;
  line-height: 1.25;
}
.lc-tier-badge strong {
  color: var(--lc-accent);
  font-weight: 800;
}
.lc-tier-badge span,
.lc-seal-sub {
  color: var(--lc-muted);
}
.lc-member {
  color: var(--lc-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.74rem;
}

.lc-foot {
  padding-top: 0.45rem;
  border-top: 1px solid var(--lc-border-soft);
}
.lc-motto {
  margin: 0;
  font-size: 0.86rem;
  font-weight: 600;
  color: var(--lc-ink);
}
.lc-mrz {
  margin: 0.2rem 0 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: clamp(0.56rem, 1.55vw, 0.68rem);
  letter-spacing: 0.08em;
  color: var(--lc-muted);
  opacity: 0.85;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Back face */
.lc-back-inner {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;
  gap: 0.5rem;
}
.lc-back-eyebrow {
  margin: 0;
  font-size: 0.72rem;
  font-weight: 800;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--lc-accent);
  padding-bottom: 0.4rem;
  border-bottom: 1px solid var(--lc-border-soft);
}
.lc-back-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.85rem;
  align-items: center;
}
.lc-back-copy {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
}
.lc-back-tagline {
  margin: 0;
  font-size: 0.88rem;
  font-weight: 700;
  line-height: 1.32;
  color: var(--lc-ink);
}
.lc-back-badges {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
}
.lc-accepts-pill {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  padding: 0.14rem 0.5rem;
  border-radius: 999px;
  border: 1px solid var(--lc-accent);
  background: rgba(255, 255, 255, 0.14);
  color: var(--lc-ink);
  font-size: 0.66rem;
  font-weight: 800;
  letter-spacing: 0.04em;
  line-height: 1.3;
  white-space: nowrap;
}
.lc-stamp-chip {
  display: inline-flex;
  align-items: center;
  padding: 0.12rem 0.42rem;
  border-radius: 999px;
  border: 1px solid var(--lc-border-soft);
  background: rgba(0, 0, 0, 0.18);
  color: var(--lc-muted);
  font-size: 0.62rem;
  font-weight: 700;
  line-height: 1.3;
  white-space: nowrap;
}
.lc-handout-inner {
  justify-content: center;
}
.lc-handout-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.9rem;
  align-items: center;
}
.lc-handout-copy {
  display: flex;
  flex-direction: column;
  gap: 0.42rem;
}
.lc-handout-eyebrow {
  margin: 0;
  font-size: 0.68rem;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--lc-accent);
}
.lc-handout-headline {
  margin: 0;
  font-size: clamp(1rem, 3.1vw, 1.24rem);
  font-weight: 800;
  line-height: 1.15;
  color: var(--lc-ink);
}
.lc-handout-tagline {
  margin: 0;
  font-size: 0.8rem;
  line-height: 1.32;
  color: var(--lc-muted);
}
.lc-qr-handout {
  width: clamp(5.8rem, 19vw, 6.8rem);
  height: clamp(5.8rem, 19vw, 6.8rem);
}
.lc-back-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45rem;
  margin: 0;
  padding-top: 0.4rem;
  border-top: 1px solid var(--lc-border-soft);
}
.lc-qr-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.22rem;
  padding: 0.28rem;
  border-radius: 0.45rem;
  background: rgba(255, 255, 255, 0.96);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.25);
}
.lc-qr {
  display: block;
  width: clamp(4.6rem, 15vw, 5.8rem);
  height: clamp(4.6rem, 15vw, 5.8rem);
}
.lc-qr-caption {
  max-width: 6.4rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.54rem;
  font-weight: 700;
  color: #2b1838;
}
.lc-back-meta dt {
  font-size: 0.65rem;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--lc-muted);
}
.lc-back-meta dd {
  margin: 0.12rem 0 0;
  font-size: 0.78rem;
  font-weight: 700;
  color: var(--lc-ink);
}

.lc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.7rem;
}
.lc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 44px;
  padding: 0.5rem 1rem;
  border: 1.5px solid var(--purple, #6b0080);
  border-radius: 999px;
  background: transparent;
  color: var(--purple, #6b0080);
  font: inherit;
  font-size: 0.86rem;
  font-weight: 700;
  cursor: pointer;
  box-sizing: border-box;
}
.lc-btn:hover:not(:disabled) {
  background: var(--purple, #6b0080);
  color: #fff;
}
.lc-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

@media (prefers-reduced-motion: reduce) {
  .lc-flipper {
    transform: none !important;
    transition: none;
  }
  .lc-stage.lc-flipped .lc-flipper {
    transform: rotateY(180deg) !important;
  }
  .lc-sheen {
    display: none;
  }
}
</style>
