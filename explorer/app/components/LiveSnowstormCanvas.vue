<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { MAX_WAITING_TXS, type LiveBlockItem, type LiveTxItem, type LiveTxMeta, type LiveTxState } from '~/composables/useLiveFeed';
import { SnowScene, TILT, seededRandom, type Flake } from '~/utils/snowScene';

export interface CanvasSelection {
  kind: 'tx';
  txid: string;
  state: LiveTxState;
}

const props = defineProps<{
  paused: boolean;
  calmMode: boolean;
  elapsedSeconds: number | null;
  /** The page has the current list of waiting transactions. */
  current: boolean;
  /** Every waiting transaction, drawn or not; null when unknown. */
  total: number | null;
  lastBlock?: LiveBlockItem;
}>();

const emit = defineEmits<{
  select: [selection: CanvasSelection];
}>();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const containerRef = ref<HTMLDivElement | null>(null);
/** The flake under the pointer and the one the keyboard is on: both are held still. */
const hovered = ref<string | null>(null);
const focused = ref<string | null>(null);
const height = ref(430);
/** The crystal just left: it may still be on its way down into the block. */
const leaving = ref(false);
const counts = reactive({ mempool: 0, snowstorm: 0 });
const pointed = ref<{ txid: string; state: LiveTxState; x: number; y: number; below: boolean } | null>(null);

const scene = new SnowScene(Math.floor(Math.random() * 2 ** 32), MAX_WAITING_TXS);
let rafId: number | null = null;
let lastFrameMs = 0;
let hidden = false;
let resizeObserver: ResizeObserver | null = null;
let resizeFrame = 0;

const agreed = (f: Flake) => f.phase === 'swirl' || f.phase === 'frozen';
const stateOf = (f: Flake): LiveTxState => agreed(f) ? 'snowstorm' : 'mempool';
const running = () => !props.paused && !props.calmMode && !hidden;

const blockNote = computed(() => {
  const block = props.lastBlock;
  if (!block) return '';
  return block.harvestedCount
    ? `Block ${block.height} took in ${block.harvestedCount.toLocaleString('en-US')} of these`
    : `Latest block: ${block.height}`;
});
/** Which of the waiting transactions are drawn, when that is not all of them. */
const newest = computed(() => {
  const drawn = counts.mempool + counts.snowstorm;
  return props.total !== null && props.total > drawn ? drawn.toLocaleString('en-US') : null;
});
/** The picture says something about what is waiting: not when it counts some and shows none. */
const known = computed(() => props.current && (counts.mempool + counts.snowstorm > 0 || !props.total));
const sceneLabel = computed(() => known.value
  ? (newest.value ? `The newest ${newest.value} of ${props.total!.toLocaleString('en-US')} waiting transactions: ` : '')
    + `${counts.mempool}${newest.value ? '' : ' transactions'} blowing in the mempool, ${counts.snowstorm} frozen together by Snowstorm`
  : 'Live picture of the mempool, Snowstorm and the newest block');

/** After every change: what is counted and named, and a picture if none is coming. */
function changed() {
  if (props.calmMode || hidden) scene.settle();
  else if (props.paused) scene.clearDeparted();
  const waiting = scene.waiting();
  const frozen = waiting.filter(agreed).length;
  if (frozen !== counts.snowstorm) leaving.value = !frozen;
  counts.snowstorm = frozen;
  counts.mempool = waiting.length - counts.snowstorm;
  point();
  if (!running()) draw();
}

function setWaiting(items: LiveTxItem[]) { scene.setWaiting(items); changed(); }
function addTx(item: LiveTxItem) { scene.add(item); changed(); }
function updateTxStatus(txid: string, state: LiveTxState) { scene.add({ txid, state }); changed(); }
function updateTxMeta(meta: LiveTxMeta) { scene.setMeta(meta); changed(); }
function harvestTxs(txids: string[]) { scene.mine(txids); changed(); }
function dissolveTx(txid: string) { scene.drop(txid); changed(); }
function triggerBlockBloom() { scene.bloom(); changed(); }

/** Names the flake pointed at, or lets go of one that is leaving. */
function point() {
  for (const held of [hovered, focused]) {
    const f = scene.flakes.get(held.value ?? '');
    if (!f || f.phase === 'mined' || f.phase === 'gone' || f.phase === 'faded') held.value = null;
  }
  const f = scene.flakes.get(hovered.value ?? focused.value ?? '');
  pointed.value = f
    ? {
        txid: f.txid, state: stateOf(f), below: f.y < 70,
        x: Math.max(112, Math.min(scene.layout.width - 112, f.x)), y: f.y,
      }
    : null;
}

// ---------------------------------------------------------------- drawing

type Look = 'plain' | 'frozen' | 'whale' | 'token' | 'covenant';
const COLOURS: Record<Look, { line: string; glow: string }> = {
  plain: { line: '#e2e8f0', glow: '203, 213, 225' },
  frozen: { line: '#a5e8ff', glow: '56, 189, 248' },
  whale: { line: '#ffd97d', glow: '245, 185, 66' },
  token: { line: '#d8b4fe', glow: '192, 132, 252' },
  covenant: { line: '#6ee7b7', glow: '52, 211, 153' },
};
const lookOf = (f: Flake): Look =>
  f.whale ? 'whale' : f.hasToken ? 'token' : f.hasCovenant ? 'covenant' : agreed(f) || f.slot >= 0 ? 'frozen' : 'plain';

/** Each kind of snowflake is drawn once and then copied. */
const SPRITE_RADIUS = 26;
const SPRITE_SIZE = 96;
const sprites = new Map<string, HTMLCanvasElement>();

function sprite(look: Look, shape: number): HTMLCanvasElement {
  const key = look + shape;
  const known = sprites.get(key);
  if (known) return known;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SPRITE_SIZE * 2;
  sprites.set(key, canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const { line, glow } = COLOURS[look];
  ctx.scale(2, 2);
  ctx.translate(SPRITE_SIZE / 2, SPRITE_SIZE / 2);
  const halo = ctx.createRadialGradient(0, 0, 2, 0, 0, SPRITE_SIZE / 2);
  halo.addColorStop(0, `rgba(${glow}, ${look === 'plain' ? 0.22 : 0.5})`);
  halo.addColorStop(0.5, `rgba(${glow}, ${look === 'plain' ? 0.07 : 0.2})`);
  halo.addColorStop(1, `rgba(${glow}, 0)`);
  ctx.fillStyle = halo;
  ctx.fillRect(-SPRITE_SIZE / 2, -SPRITE_SIZE / 2, SPRITE_SIZE, SPRITE_SIZE);

  ctx.strokeStyle = line;
  ctx.fillStyle = line;
  ctx.lineCap = ctx.lineJoin = 'round';
  const R = SPRITE_RADIUS;
  // Where the barbs grow on each arm, how long they are, and the heart.
  const [barbs, heart] = ([
    [[[0.45, 0.3], [0.72, 0.2]], 0],
    [[[0.62, 0.34]], 0.26],
    [[[0.36, 0.2], [0.58, 0.32], [0.8, 0.16]], 0],
    [[[0.5, 0.38], [0.78, 0.22]], 0.18],
  ] as [number[][], number][])[shape]!;
  for (let arm = 0; arm < 6; arm++) {
    ctx.save();
    ctx.rotate(arm * Math.PI / 3);
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(R, 0);
    ctx.stroke();
    ctx.lineWidth = 2.7;
    ctx.beginPath();
    for (const [at, length] of barbs as [number, number][]) {
      for (const side of [-1, 1]) {
        ctx.moveTo(R * at, 0);
        ctx.lineTo(R * (at + length * 0.62), side * R * length * 0.8);
      }
    }
    ctx.stroke();
    if (heart) {
      ctx.beginPath();
      ctx.moveTo(R * heart, 0);
      ctx.lineTo(R * heart * 0.5, R * heart * 0.866);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0, 0, 3, 0, Math.PI * 2);
  ctx.fill();
  return canvas;
}

// Specks of snow and ice behind the transactions. They stand for nothing.
const decor = seededRandom(7);
const specks = Array.from({ length: 70 }, () => ({ x: decor(), y: decor(), depth: decor() }));
const ice = Array.from({ length: 110 }, () => ({ at: decor(), angle: decor() * Math.PI * 2, size: decor() }));
let backdrop: HTMLCanvasElement | null = null;

function drawBackdrop(ctx: CanvasRenderingContext2D) {
  const { width, height, windEnd, stormEnd, vortex } = scene.layout;
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#0a1020');
  sky.addColorStop(0.4, '#0b1629');
  sky.addColorStop(0.6, '#0a1c33');
  sky.addColorStop(0.8, '#101a2c');
  sky.addColorStop(1, '#1a1720');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.translate(vortex.x, vortex.y);
  ctx.scale(1, 0.34);
  const cold = ctx.createRadialGradient(0, 0, 0, 0, 0, vortex.rim * 1.5);
  cold.addColorStop(0, 'rgba(56, 189, 248, 0.10)');
  cold.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = cold;
  ctx.fillRect(-width, -height * 2, width * 2, height * 4);
  ctx.restore();
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.13)';
  ctx.setLineDash([3, 7]);
  ctx.beginPath();
  for (const y of [windEnd, stormEnd]) {
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawSpecks(ctx: CanvasRenderingContext2D, dt: number) {
  const { width, windEnd } = scene.layout;
  ctx.fillStyle = '#cbd5e1';
  for (const s of specks) {
    s.x = (s.x + dt * (scene.gust * 90 + 6) * (0.3 + s.depth) / width + 1) % 1;
    s.y = (s.y + dt * (9 + 16 * s.depth) / windEnd) % 1;
    ctx.globalAlpha = (0.08 + 0.26 * s.depth) * Math.min(1, 5 * s.y, 5 * (1 - s.y));
    ctx.beginPath();
    ctx.arc(s.x * width, s.y * windEnd, 0.6 + 1.1 * s.depth, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Ice dust spiralling in while there is a vortex. */
function drawVortex(ctx: CanvasRenderingContext2D) {
  if (scene.pull <= 0) return;
  const { vortex } = scene.layout;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#7dd3fc';
  for (const grain of ice) {
    const life = (grain.at + scene.time * (0.05 + 0.03 * grain.size)) % 1;
    const r = vortex.rim * 0.97 * (1 - life) ** 0.8;
    const angle = grain.angle + 5.5 * life * life + scene.time * 0.25;
    const strength = scene.pull * (0.2 + 0.8 * grain.size) * Math.min(1, life * 5, (1 - life) * 4);
    // A long faint tail, a shorter one over it, and the grain itself.
    for (const [tail, wide, alpha] of [[0.9, 0.7, 0.13], [0.35, 0.9, 0.2], [0.02, 1.8, 0.6]] as const) {
      ctx.globalAlpha = strength * alpha;
      ctx.lineWidth = wide;
      ctx.beginPath();
      ctx.ellipse(vortex.x, vortex.y, r, r * TILT, 0, angle - tail, angle);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawBonds(ctx: CanvasRenderingContext2D) {
  const bonds = scene.bonds();
  if (!bonds.length) return;
  ctx.strokeStyle = '#7dd3fc';
  ctx.lineCap = 'round';
  for (const [wide, strength] of [[5, 0.1], [1.2, 0.6]] as const) {
    ctx.lineWidth = wide;
    // Bonds of the same strength go in one stroke.
    const strokes = new Map<number, [Flake, Flake][]>();
    for (const bond of bonds) {
      const [a, b] = bond;
      const grown = a.phase === 'mined' ? Math.min(a.alpha, b.alpha) : Math.min(1, a.age / 0.9, b.age / 0.9);
      const level = Math.round(grown * 8) / 8;
      if (level) strokes.set(level, [...(strokes.get(level) ?? []), bond]);
    }
    for (const [level, pairs] of strokes) {
      ctx.globalAlpha = strength * level;
      ctx.beginPath();
      for (const [a, b] of pairs) {
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

function drawTrail(ctx: CanvasRenderingContext2D, f: Flake) {
  ctx.strokeStyle = COLOURS[lookOf(f)].line;
  ctx.lineCap = 'round';
  let from: [number, number] = [f.x, f.y];
  for (let i = 1; i <= 7; i++) {
    const to = scene.trail(f, i * 0.05);
    ctx.globalAlpha = 0.34 * (1 - i / 8);
    ctx.lineWidth = f.radius * f.scale * 0.5 * (1 - i / 9);
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(...to);
    ctx.stroke();
    from = to;
  }
}

function drawFlake(ctx: CanvasRenderingContext2D, f: Flake) {
  const { width } = scene.layout;
  const image = sprite(lookOf(f), Math.floor(f.luck[1] * 4) % 4);
  const zoom = f.radius * f.scale / SPRITE_RADIUS;
  const half = SPRITE_SIZE / 2;
  const reach = half * zoom;
  // Leaving the wind on one side, it is already coming back on the other.
  const copies = f.phase !== 'wind' ? [0] : [0, f.x < reach ? width : f.x > width - reach ? -width : 0];
  for (const shift of new Set(copies)) {
    ctx.save();
    ctx.globalAlpha = f.alpha;
    ctx.translate(f.x + shift, f.y);
    if (f.phase === 'frozen' || f.slot >= 0) {
      // Lying in the vortex, like the crystal it belongs to.
      ctx.scale(zoom, zoom * f.lean);
      ctx.rotate(f.angle);
    } else {
      ctx.rotate(f.angle);
      ctx.scale(zoom, zoom * f.lean);
    }
    ctx.drawImage(image, -half, -half, SPRITE_SIZE, SPRITE_SIZE);
    ctx.restore();
  }
  if (f.txid === hovered.value || f.txid === focused.value) {
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(f.x, f.y, f.radius * f.scale + 7, 0, Math.PI * 2);
    ctx.strokeStyle = '#ffd97d';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function drawLotus(ctx: CanvasRenderingContext2D) {
  const { lotus, width } = scene.layout;
  const glow = scene.glow;
  // It opens as a block comes due, and fully when one is found.
  const due = Math.min(1, (props.elapsedSeconds ?? 30) / 120);
  const open = Math.min(1, 0.35 + 0.4 * due + 0.5 * glow);

  const ring = 1 - glow;
  if (glow > 0) {
    for (const lag of [0, 0.16, 0.32]) {
      const at = ring - lag;
      if (at <= 0) continue;
      ctx.beginPath();
      ctx.ellipse(lotus.x, lotus.y + 6, 30 + at * width * 0.55, 6 + at * 60, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 217, 125, ${(0.5 * (1 - at) ** 2).toFixed(3)})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  const reach = 58 + 90 * glow;
  const light = ctx.createRadialGradient(lotus.x, lotus.y - 14, 2, lotus.x, lotus.y - 14, reach);
  light.addColorStop(0, `rgba(255, 214, 130, ${(0.26 + 0.5 * glow).toFixed(3)})`);
  light.addColorStop(1, 'rgba(245, 185, 66, 0)');
  ctx.fillStyle = light;
  ctx.fillRect(lotus.x - reach, lotus.y - 14 - reach, reach * 2, reach * 2);

  ctx.save();
  ctx.translate(lotus.x, lotus.y + 8);
  ctx.lineWidth = 1;
  for (const [petals, spread, length, wide, alpha] of [[7, 1.42, 40, 9, 0.55], [6, 1.02, 38, 9, 0.7], [5, 0.62, 34, 9, 0.9]] as const) {
    const petal = ctx.createLinearGradient(0, 0, 0, -length);
    petal.addColorStop(0, `rgba(255, 226, 150, ${alpha})`);
    petal.addColorStop(0.55, `rgba(245, 185, 66, ${alpha * 0.75})`);
    petal.addColorStop(1, `rgba(244, 143, 177, ${alpha})`);
    for (let i = 0; i < petals; i++) {
      ctx.save();
      ctx.rotate((i / (petals - 1) * 2 - 1) * spread * open);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-wide, -length * 0.35, -wide * 0.8, -length * 0.75, 0, -length);
      ctx.bezierCurveTo(wide * 0.8, -length * 0.75, wide, -length * 0.35, 0, 0);
      ctx.fillStyle = petal;
      ctx.fill();
      ctx.strokeStyle = `rgba(255, 236, 190, ${0.35 + 0.4 * glow})`;
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.restore();
}

function draw(dt = 0) {
  if (hidden) return;
  const canvas = canvasRef.value;
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  const { width, height } = scene.layout;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (!backdrop || canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    backdrop = document.createElement('canvas');
    backdrop.width = canvas.width;
    backdrop.height = canvas.height;
    const back = backdrop.getContext('2d');
    back?.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (back) drawBackdrop(back);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = 1;
  ctx.drawImage(backdrop, 0, 0, width, height);
  if (!props.calmMode) {
    drawSpecks(ctx, dt);
    drawVortex(ctx);
  }
  drawLotus(ctx);
  drawBonds(ctx);
  const flakes = [...scene.flakes.values()].sort((a, b) => Number(agreed(a)) - Number(agreed(b)) || a.depth - b.depth);
  for (const f of flakes) if (f.phase === 'swirl') drawTrail(ctx, f);
  for (const f of flakes) drawFlake(ctx, f);
  ctx.globalAlpha = 1;
}

// ----------------------------------------------------------------- running

function tick(nowMs: number) {
  rafId = window.requestAnimationFrame(tick);
  const dt = Math.min(0.05, lastFrameMs ? (nowMs - lastFrameMs) / 1000 : 0.016);
  lastFrameMs = nowMs;
  scene.step(dt, new Set([hovered.value, focused.value].filter(txid => txid !== null)));
  draw(dt);
}

/** Runs only while something moves and someone can see it. */
function restart() {
  if (rafId !== null) window.cancelAnimationFrame(rafId);
  rafId = null;
  lastFrameMs = 0;
  if (running()) rafId = window.requestAnimationFrame(tick);
  else if (props.calmMode || hidden) changed();
  else draw();
}

function hitTest(e: MouseEvent): Flake | null {
  const rect = canvasRef.value?.getBoundingClientRect();
  return rect ? scene.hit(e.clientX - rect.left, e.clientY - rect.top) : null;
}

function hover(txid: string | null) {
  if (hovered.value === txid) return;
  hovered.value = txid;
  point();
  if (!running()) draw();
}

function select(f: Flake | null | undefined) {
  if (f) emit('select', { kind: 'tx', txid: f.txid, state: stateOf(f) });
}

/** One stop for the Tab key: the arrows go from flake to flake. */
function focusFlake(move: number | 'first' | 'last') {
  const txids = scene.waiting().map(f => f.txid).reverse();
  const at = txids.indexOf(focused.value ?? '');
  const next = move === 'first' || at < 0 ? 0 : move === 'last' ? txids.length - 1 : (at + move + txids.length) % txids.length;
  focused.value = txids[next] ?? null;
  point();
  if (!running()) draw();
}

function onKey(e: KeyboardEvent) {
  const move = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: 'first', End: 'last' } as const)[e.key];
  if (!move) return;
  e.preventDefault();
  focusFlake(move);
}

function onBlur() {
  focused.value = null;
  point();
  if (!running()) draw();
}

function onVisibility() {
  hidden = document.hidden;
  restart();
}

function updateSize() {
  const width = containerRef.value?.clientWidth;
  if (!width) return;
  backdrop = null;
  height.value = Math.max(430, Math.min(520, Math.round(width * 0.5)));
  scene.resize(width, height.value);
  changed();
}

watch(() => [props.calmMode, props.paused], restart);
watch(() => props.elapsedSeconds, () => { if (!running()) draw(); });

onMounted(() => {
  hidden = document.hidden;
  updateSize();
  document.addEventListener('visibilitychange', onVisibility);
  if (typeof ResizeObserver !== 'undefined' && containerRef.value) {
    // Redraw on the next frame: resizing the canvas inside the observer's own
    // callback makes the browser report a resize loop.
    resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(updateSize);
    });
    resizeObserver.observe(containerRef.value);
  }
  restart();
});

onBeforeUnmount(() => {
  if (rafId !== null) window.cancelAnimationFrame(rafId);
  document.removeEventListener('visibilitychange', onVisibility);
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
  drawn: () => ({ ...counts }),
});
</script>

<template>
  <div ref="containerRef" class="live-canvas-wrap" :style="{ height: height + 'px' }">
    <canvas
      ref="canvasRef"
      class="live-canvas"
      :class="{ 'live-canvas--interactive': Boolean(hovered) }"
      role="img"
      :aria-label="sceneLabel"
      @pointermove="e => hover(hitTest(e)?.txid ?? null)"
      @pointerleave="hover(null)"
      @click="e => select(hitTest(e))"
    />
    <p class="live-canvas__band live-canvas__band--wind"><strong>Mempool</strong> · waiting for a block</p>
    <p class="live-canvas__band live-canvas__band--storm"><strong>Snowstorm</strong> · agreed on by nodes, not final</p>
    <p v-if="known && !counts.snowstorm" class="live-canvas__still" :class="{ 'live-canvas__still--later': leaving && !calmMode }" data-testid="live-storm-empty">
      {{ newest ? `None of the newest ${newest} transactions are` : 'No transactions are' }} frozen together right now.<br>
      Snowstorm runs only when enough nodes take part.
    </p>
    <p class="live-canvas__band live-canvas__band--block">
      <strong>Block</strong><template v-if="blockNote"><br>{{ blockNote }}</template>
    </p>
    <button
      v-if="counts.mempool + counts.snowstorm"
      type="button"
      class="live-canvas__keys"
      aria-describedby="live-canvas-keys"
      :aria-label="pointed && focused ? `Transaction ${pointed.txid.slice(0, 10)}, ${pointed.state === 'snowstorm' ? 'frozen by Snowstorm' : 'waiting in the mempool'}` : 'Transactions in the picture'"
      data-testid="live-scene-keys"
      @focus="focusFlake('first')"
      @blur="onBlur"
      @keydown="onKey"
      @click="select(scene.flakes.get(focused ?? ''))"
    />
    <span id="live-canvas-keys" hidden>Arrow keys move between transactions. Enter opens one.</span>
    <div
      v-if="pointed"
      class="live-canvas__tooltip"
      :class="{ 'live-canvas__tooltip--below': pointed.below }"
      :style="{ left: pointed.x + 'px', top: pointed.y + 'px' }"
      aria-hidden="true"
    >
      <span class="live-canvas__tooltip-id">{{ pointed.txid.slice(0, 10) }}…{{ pointed.txid.slice(-6) }}</span>
      <span class="live-canvas__tooltip-state">{{ pointed.state === 'snowstorm' ? 'Snowstorm' : 'Mempool' }} · {{ focused === pointed.txid ? 'Enter' : 'Click' }} to inspect</span>
    </div>
  </div>
</template>

<style scoped>
.live-canvas-wrap {
  position: relative;
  box-sizing: content-box;
  overflow: hidden;
  border-radius: var(--lotus-radius-md, 10px);
  border: 1px solid var(--lotus-border, rgba(148, 163, 184, 0.2));
  background: #0a1020;
}

.live-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.live-canvas--interactive {
  cursor: pointer;
}

.live-canvas__band,
.live-canvas__still {
  position: absolute;
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  pointer-events: none;
}

.live-canvas__band {
  left: 14px;
  color: #94a3b8;
}

.live-canvas__band--wind { top: 9px; }
.live-canvas__band--wind strong { color: #e2e8f0; }
.live-canvas__band--storm { top: calc(40% + 8px); }
.live-canvas__band--storm strong { color: #7dd3fc; }
.live-canvas__band--block { top: calc(80% + 9px); }
.live-canvas__band--block strong { color: #f5b942; }

.live-canvas__still {
  top: 62%;
  left: 0;
  right: 0;
  padding: 0 16px;
  transform: translateY(-50%);
  text-align: center;
  font-size: 13px;
  color: #9fb3c8;
}

.live-canvas__still--later {
  animation: live-canvas-still 0.8s 2.4s both;
}

@keyframes live-canvas-still {
  from { opacity: 0; }
}

.live-canvas__keys {
  position: absolute;
  inset: 0;
  padding: 0;
  border: 0;
  border-radius: inherit;
  background: none;
  pointer-events: none;
}

.live-canvas__keys:focus-visible {
  outline: 2px solid #ffd97d;
  outline-offset: -3px;
}

.live-canvas__tooltip {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: max-content;
  padding: 6px 10px;
  transform: translate(-50%, calc(-100% - 24px));
  border-radius: 8px;
  background: rgba(9, 13, 22, 0.92);
  border: 1px solid rgba(245, 185, 66, 0.45);
  font-size: 12px;
  pointer-events: none;
}

.live-canvas__tooltip--below {
  transform: translate(-50%, 24px);
}

.live-canvas__tooltip-id {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #f8fafc;
}

.live-canvas__tooltip-state {
  color: #94a3b8;
}
</style>
