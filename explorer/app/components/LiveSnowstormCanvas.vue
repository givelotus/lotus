<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { MAX_WAITING_TXS, type LiveBlockItem, type LiveTxItem, type LiveTxMeta, type LiveTxState } from '~/composables/useLiveFeed';

export interface CanvasSelection {
  kind: 'tx';
  txid: string;
  state: LiveTxState;
}

const props = defineProps<{
  paused: boolean;
  calmMode: boolean;
  elapsedSeconds: number | null;
}>();

const emit = defineEmits<{
  select: [selection: CanvasSelection];
}>();

interface Particle {
  txid: string;
  state: LiveTxState;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  rotation: number;
  spin: number;
  alpha: number;
  dissolving: boolean;
  harvesting: boolean;
  whale: boolean;
  hasToken: boolean;
  hasCovenant: boolean;
}

interface AmbientSpeck {
  x: number;
  y: number;
  vy: number;
  vx: number;
  r: number;
  alpha: number;
}

interface BloomWave {
  radius: number;
  maxRadius: number;
  alpha: number;
  height: string;
}

const WHALE_ATOMS = 100_000_000_000n; // 100,000 XPI (6 decimals)

const canvasRef = ref<HTMLCanvasElement | null>(null);
const containerRef = ref<HTMLDivElement | null>(null);
const hovered = ref<{ txid: string; state: LiveTxState; x: number; y: number } | null>(null);

const particles = new Map<string, Particle>();
const ambientSpecks: AmbientSpeck[] = [];
const bloomWaves: BloomWave[] = [];

let width = 800;
let height = 420;
let rafId: number | null = null;
let lastFrameMs = 0;
let hoverPaused = false;
let hiddenPaused = false;
let resizeObserver: ResizeObserver | null = null;
let resizeFrame = 0;

function hashFraction(seed: string, offset: number): number {
  const slice = seed.slice(offset, offset + 4);
  const val = Number.parseInt(slice || '8000', 16);
  return Number.isFinite(val) ? (val % 1000) / 1000 : 0.5;
}

function radiusForAtoms(atomsStr?: string): { radius: number; whale: boolean } {
  if (!atomsStr) return { radius: 6, whale: false };
  try {
    const atoms = BigInt(atomsStr);
    const whale = atoms >= WHALE_ATOMS;
    if (whale) return { radius: 13, whale: true };
    const xpi = Number(atoms) / 1_000_000;
    const scaled = 5.5 + Math.min(6, Math.log10(Math.max(1, xpi)) * 1.35);
    return { radius: scaled, whale: false };
  } catch {
    return { radius: 6, whale: false };
  }
}

function initAmbient() {
  ambientSpecks.length = 0;
  for (let i = 0; i < 34; i++) {
    ambientSpecks.push({
      x: Math.random() * width,
      y: Math.random() * height * 0.85,
      vy: 6 + Math.random() * 10,
      vx: -4 + Math.random() * 8,
      r: 1.2 + Math.random() * 1.1,
      alpha: 0.12 + Math.random() * 0.16,
    });
  }
}

function pruneOverflow() {
  while (particles.size > MAX_WAITING_TXS) {
    const oldest = particles.keys().next().value;
    if (!oldest) break;
    particles.delete(oldest);
  }
}

/** Shows exactly these transactions, given newest first. */
function setWaiting(items: LiveTxItem[]) {
  const waiting = new Set(items.map(item => item.txid));
  for (const p of particles.values()) {
    if (!waiting.has(p.txid) && !p.harvesting) p.dissolving = true;
  }
  for (const item of [...items].reverse()) {
    placeTx(item);
    if (item.meta) applyMeta(item.meta);
    applyState(item.txid, item.state);
  }
  pruneOverflow();
  redrawCalm();
}

/** Calm mode has no animation: what leaves is gone at once. */
function redrawCalm() {
  if (!props.calmMode) return;
  for (const [txid, p] of particles) {
    if (p.dissolving || p.harvesting) particles.delete(txid);
  }
  renderFrame(0);
}

function addTx(item: LiveTxItem) {
  placeTx(item);
  pruneOverflow();
  redrawCalm();
}

function placeTx(item: LiveTxItem) {
  const existing = particles.get(item.txid);
  if (existing) {
    existing.dissolving = false;
    existing.alpha = 0.95;
    return;
  }
  const { radius, whale } = radiusForAtoms(item.meta?.total_output_atoms);
  const xFrac = 0.08 + hashFraction(item.txid, 0) * 0.84;
  const yStart = 18 + hashFraction(item.txid, 4) * 36;
  particles.set(item.txid, {
    txid: item.txid,
    state: item.state,
    x: xFrac * width,
    y: item.state === 'snowstorm' ? height * (0.42 + hashFraction(item.txid, 8) * 0.24) : yStart,
    vx: (hashFraction(item.txid, 12) - 0.5) * 18,
    vy: 16 + hashFraction(item.txid, 16) * 18,
    radius,
    rotation: hashFraction(item.txid, 20) * Math.PI * 2,
    spin: (hashFraction(item.txid, 24) - 0.5) * 1.1,
    alpha: 0.95,
    dissolving: false,
    harvesting: false,
    whale,
    hasToken: Boolean(item.meta?.has_token),
    hasCovenant: Boolean(item.meta?.has_covenant),
  });
}

function updateTxStatus(txid: string, state: LiveTxState) {
  placeTx({ txid, state });
  applyState(txid, state);
  pruneOverflow();
  redrawCalm();
}

function applyState(txid: string, state: LiveTxState) {
  const p = particles.get(txid);
  if (!p) return;
  p.state = state;
  if (state === 'snowstorm') {
    // Accelerate into the swirling middle snowstorm band.
    p.vx = 55 + hashFraction(txid, 6) * 65;
    p.spin = 1.6 + hashFraction(txid, 10) * 1.4;
  }
}

/** The bloom draws in the transactions the block confirmed; the rest stay. */
function harvestTxs(txids: string[]) {
  for (const txid of txids) {
    const p = particles.get(txid);
    if (!p) continue;
    p.state = 'confirmed';
    p.harvesting = true;
  }
  redrawCalm();
}

function updateTxMeta(meta: LiveTxMeta) {
  applyMeta(meta);
  redrawCalm();
}

function applyMeta(meta: LiveTxMeta) {
  const p = particles.get(meta.txid);
  if (!p) return;
  const { radius, whale } = radiusForAtoms(meta.total_output_atoms);
  p.radius = radius;
  p.whale = whale;
  p.hasToken = meta.has_token;
  p.hasCovenant = meta.has_covenant;
}

function dissolveTx(txid: string) {
  const p = particles.get(txid);
  if (!p) return;
  p.dissolving = true;
  redrawCalm();
}

function triggerBlockBloom(block: LiveBlockItem) {
  bloomWaves.push({
    radius: 26,
    maxRadius: Math.max(width, height) * 0.95,
    alpha: 0.9,
    height: block.height,
  });
  redrawCalm();
}

function drawSnowflake(ctx: CanvasRenderingContext2D, p: Particle) {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.rotation);
  ctx.globalAlpha = Math.max(0, Math.min(1, p.alpha));

  // Optional aura for whale / token / covenant / Snowstorm.
  if (p.whale) {
    ctx.beginPath();
    ctx.arc(0, 0, p.radius * 1.7, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(245, 185, 66, 0.24)';
    ctx.fill();
  } else if (p.hasToken) {
    ctx.beginPath();
    ctx.arc(0, 0, p.radius * 1.55, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(192, 132, 252, 0.22)';
    ctx.fill();
  } else if (p.hasCovenant) {
    ctx.beginPath();
    ctx.arc(0, 0, p.radius * 1.55, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(52, 211, 153, 0.22)';
    ctx.fill();
  } else if (p.state === 'snowstorm') {
    ctx.beginPath();
    ctx.arc(0, 0, p.radius * 1.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.20)';
    ctx.fill();
  }

  const stroke = p.whale
    ? '#ffd97d'
    : p.hasToken
      ? '#d8b4fe'
      : p.hasCovenant
        ? '#6ee7b7'
        : p.state === 'snowstorm'
          ? '#7dd3fc'
          : '#e2e8f0';

  ctx.strokeStyle = stroke;
  ctx.lineWidth = p.state === 'snowstorm' || p.whale ? 1.8 : 1.3;
  ctx.lineCap = 'round';

  const spokes = 6;
  for (let i = 0; i < spokes; i++) {
    const angle = (i * Math.PI * 2) / spokes;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(cos * p.radius, sin * p.radius);
    ctx.stroke();

    // Small crystalline barbs for Snowstorm or larger flakes.
    if (p.state === 'snowstorm' || p.radius >= 7) {
      const bx = cos * p.radius * 0.62;
      const by = sin * p.radius * 0.62;
      const barb = p.radius * 0.3;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(angle + 0.7) * barb, by + Math.sin(angle + 0.7) * barb);
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(angle - 0.7) * barb, by + Math.sin(angle - 0.7) * barb);
      ctx.stroke();
    }
  }

  // Hover ring
  if (hovered.value?.txid === p.txid) {
    ctx.beginPath();
    ctx.arc(0, 0, p.radius + 6, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffd97d';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  ctx.restore();
}

function drawLotusAnchor(ctx: CanvasRenderingContext2D) {
  const cx = width / 2;
  const cy = height - 34;
  const activeBloom = bloomWaves.length > 0;
  const progress = props.elapsedSeconds !== null ? Math.min(1, props.elapsedSeconds / 120) : 0.25;
  const glowRadius = activeBloom ? 64 : 28 + progress * 18;

  const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, glowRadius);
  grad.addColorStop(0, activeBloom ? 'rgba(255, 217, 125, 0.55)' : 'rgba(245, 185, 66, 0.24)');
  grad.addColorStop(1, 'rgba(245, 185, 66, 0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, glowRadius, 0, Math.PI * 2);
  ctx.fill();

  // Stylized geometric 5-petal Lotus blossom
  ctx.save();
  ctx.translate(cx, cy);
  const petals = [-0.85, -0.42, 0, 0.42, 0.85];
  for (const angle of petals) {
    ctx.save();
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, 6);
    ctx.quadraticCurveTo(-9, -8, 0, -24);
    ctx.quadraticCurveTo(9, -8, 0, 6);
    ctx.fillStyle = activeBloom ? 'rgba(255, 217, 125, 0.85)' : 'rgba(245, 185, 66, 0.42)';
    ctx.strokeStyle = activeBloom ? '#fef08a' : '#f5b942';
    ctx.lineWidth = 1.2;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function renderFrame(dtSec: number) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Background gradient
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, '#090d16');
  bg.addColorStop(0.45, '#0d1626');
  bg.addColorStop(0.82, '#111b2e');
  bg.addColorStop(1, '#161b26');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // 3-tier zone lines & subtle labels
  const tier1Y = height * 0.38;
  const tier2Y = height * 0.76;

  // Snowstorm band subtle icy tint
  const bandGrad = ctx.createLinearGradient(0, tier1Y, 0, tier2Y);
  bandGrad.addColorStop(0, 'rgba(56, 189, 248, 0.02)');
  bandGrad.addColorStop(0.5, 'rgba(56, 189, 248, 0.08)');
  bandGrad.addColorStop(1, 'rgba(56, 189, 248, 0.02)');
  ctx.fillStyle = bandGrad;
  ctx.fillRect(0, tier1Y, width, tier2Y - tier1Y);

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.setLineDash([4, 6]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, tier1Y);
  ctx.lineTo(width, tier1Y);
  ctx.moveTo(0, tier2Y);
  ctx.lineTo(width, tier2Y);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.font = '600 11px system-ui, -apple-system, sans-serif';
  ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
  ctx.fillText('MEMPOOL DRIFT (UNCONFIRMED)', 14, 20);
  ctx.fillStyle = 'rgba(125, 211, 252, 0.65)';
  ctx.fillText('SNOWSTORM BAND (PRE-CONSENSUS AGREEMENT · NOT FINALITY)', 14, tier1Y + 18);
  ctx.fillStyle = 'rgba(245, 185, 66, 0.7)';
  ctx.fillText('POW BLOCK HARVEST (~2 MIN · INCLUSION)', 14, tier2Y + 18);

  // Faint non-interactive ambient drift (omitted in Calm mode)
  if (!props.calmMode) {
    ctx.fillStyle = '#cbd5e1';
    for (const s of ambientSpecks) {
      if (!props.paused && !hoverPaused) {
        s.x += s.vx * dtSec;
        s.y += s.vy * dtSec;
        if (s.y > tier2Y) { s.y = 4; s.x = Math.random() * width; }
        if (s.x < 0) s.x = width;
        if (s.x > width) s.x = 0;
      }
      ctx.globalAlpha = s.alpha;
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // Bloom waves on PoW block confirmation
  const cx = width / 2;
  const cy = height - 34;
  for (let i = bloomWaves.length - 1; i >= 0; i--) {
    const wave = bloomWaves[i]!;
    if (!props.paused) {
      wave.radius += 260 * dtSec;
      wave.alpha = Math.max(0, 0.9 * (1 - wave.radius / wave.maxRadius));
    }
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, wave.radius, Math.PI, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 217, 125, ${wave.alpha.toFixed(3)})`;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
    if (wave.radius >= wave.maxRadius || wave.alpha <= 0.02) {
      bloomWaves.splice(i, 1);
    }
  }

  // Update & draw real transaction snowflakes
  const animateMotion = !props.paused && !hoverPaused && !props.calmMode;
  for (const [txid, p] of particles) {
    if (animateMotion) {
      if (p.dissolving) {
        p.alpha -= 1.8 * dtSec;
      } else if (p.harvesting) {
        const dx = cx - p.x;
        const dy = cy - p.y;
        p.x += dx * Math.min(1, 3.6 * dtSec);
        p.y += dy * Math.min(1, 3.6 * dtSec);
        p.alpha -= 1.1 * dtSec;
      } else if (p.state === 'snowstorm') {
        const targetY = tier1Y + (tier2Y - tier1Y) * (0.2 + hashFraction(txid, 8) * 0.6);
        p.y += (targetY - p.y) * Math.min(1, 2.2 * dtSec) + Math.sin(p.rotation * 2) * 14 * dtSec;
        p.x += Math.max(45, p.vx) * dtSec;
        if (p.x > width + 18) p.x = -18;
      } else {
        p.x += p.vx * dtSec;
        p.y += p.vy * dtSec;
        if (p.y > tier1Y - 12) {
          p.y = tier1Y - 12;
          p.vy = 0;
          p.vx = (hashFraction(txid, 14) - 0.5) * 12;
        }
        if (p.x < 16) { p.x = 16; p.vx = Math.abs(p.vx); }
        if (p.x > width - 16) { p.x = width - 16; p.vx = -Math.abs(p.vx); }
      }
      p.rotation += p.spin * dtSec;
    }

    if (p.alpha <= 0.03) {
      particles.delete(txid);
      continue;
    }
    drawSnowflake(ctx, p);
  }

  drawLotusAnchor(ctx);
}

function tick(nowMs: number) {
  if (hiddenPaused || props.calmMode) {
    rafId = null;
    return;
  }
  const dt = lastFrameMs ? Math.min(0.05, (nowMs - lastFrameMs) / 1000) : 0.016;
  lastFrameMs = nowMs;
  renderFrame(dt);
  rafId = window.requestAnimationFrame(tick);
}

function startLoop() {
  if (rafId !== null || hiddenPaused || props.calmMode) return;
  lastFrameMs = 0;
  rafId = window.requestAnimationFrame(tick);
}

function stopLoop() {
  if (rafId !== null) {
    window.cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function hitTest(clientX: number, clientY: number): Particle | null {
  const canvas = canvasRef.value;
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  let best: Particle | null = null;
  let bestDist = Infinity;
  for (const p of particles.values()) {
    if (p.dissolving) continue;
    const dist = Math.hypot(p.x - x, p.y - y);
    const hitRadius = p.radius + 14;
    if (dist <= hitRadius && dist < bestDist) {
      best = p;
      bestDist = dist;
    }
  }
  return best;
}

function onPointerMove(e: PointerEvent) {
  const hit = hitTest(e.clientX, e.clientY);
  if (hit) {
    hoverPaused = true;
    hovered.value = { txid: hit.txid, state: hit.state, x: hit.x, y: hit.y };
  } else {
    hoverPaused = false;
    hovered.value = null;
  }
  if (props.calmMode) renderFrame(0);
}

function onPointerLeave() {
  hoverPaused = false;
  hovered.value = null;
  if (props.calmMode) renderFrame(0);
}

function onClick(e: MouseEvent) {
  const hit = hitTest(e.clientX, e.clientY);
  if (hit) {
    emit('select', { kind: 'tx', txid: hit.txid, state: hit.state });
  }
}

function handleVisibilityChange() {
  hiddenPaused = document.hidden;
  if (hiddenPaused) stopLoop();
  else startLoop();
}

function updateSize() {
  const el = containerRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width > 0) {
    width = Math.round(rect.width);
    height = Math.max(320, Math.min(440, Math.round(rect.width * 0.45)));
    initAmbient();
    renderFrame(0);
  }
}

watch(() => props.calmMode, calm => {
  if (calm) {
    stopLoop();
    redrawCalm();
  } else {
    startLoop();
  }
});

onMounted(() => {
  updateSize();
  document.addEventListener('visibilitychange', handleVisibilityChange);
  if (typeof ResizeObserver !== 'undefined' && containerRef.value) {
    // Redraw on the next frame: resizing the canvas inside the observer's own
    // callback makes the browser report a resize loop.
    resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(updateSize);
    });
    resizeObserver.observe(containerRef.value);
  }
  if (!props.calmMode) startLoop();
  else renderFrame(0);
});

onBeforeUnmount(() => {
  stopLoop();
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  resizeObserver?.disconnect();
  cancelAnimationFrame(resizeFrame);
});

defineExpose({
  setWaiting,
  harvestTxs,
  addTx,
  updateTxStatus,
  updateTxMeta,
  dissolveTx,
  triggerBlockBloom,
  /** How many transactions are drawn in each band. */
  drawn: () => {
    const shown = [...particles.values()].filter(p => !p.dissolving && !p.harvesting);
    const snowstorm = shown.filter(p => p.state === 'snowstorm').length;
    return { mempool: shown.length - snowstorm, snowstorm };
  },
});
</script>

<template>
  <div ref="containerRef" class="live-canvas-wrap">
    <canvas
      ref="canvasRef"
      class="live-canvas"
      :class="{ 'live-canvas--interactive': Boolean(hovered) }"
      role="img"
      aria-label="Live Lotus mempool drift, Snowstorm pre-consensus band, and Proof-of-Work block bloom visualizer"
      @pointermove="onPointerMove"
      @pointerleave="onPointerLeave"
      @click="onClick"
    />
    <div v-if="hovered" class="live-canvas__tooltip" aria-live="polite">
      <span class="live-canvas__tooltip-id">{{ hovered.txid.slice(0, 10) }}…{{ hovered.txid.slice(-6) }}</span>
      <span class="live-canvas__tooltip-state">{{ hovered.state === 'snowstorm' ? 'Snowstorm' : hovered.state === 'confirmed' ? 'Confirmed' : 'Mempool' }} · Click to inspect</span>
    </div>
  </div>
</template>

<style scoped>
.live-canvas-wrap {
  position: relative;
  width: 100%;
  overflow: hidden;
  border-radius: var(--lotus-radius-md, 10px);
  border: 1px solid var(--lotus-border, rgba(148, 163, 184, 0.2));
  background: #090d16;
}

.live-canvas {
  display: block;
  width: 100%;
  height: auto;
  min-height: 320px;
  max-height: 440px;
}

.live-canvas--interactive {
  cursor: pointer;
}

.live-canvas__tooltip {
  position: absolute;
  bottom: 12px;
  right: 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(9, 13, 22, 0.9);
  border: 1px solid rgba(245, 185, 66, 0.45);
  font-size: 12px;
  pointer-events: none;
}

.live-canvas__tooltip-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #f8fafc;
}

.live-canvas__tooltip-state {
  color: #94a3b8;
}
</style>
