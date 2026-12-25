export interface MempoolCloudNode {
  id: string;
  size?: number;
  frozen?: boolean;
}

export interface MempoolCloudData {
  txCount: number;
  bytes: number;
  minFeePerKbAtoms?: number | bigint | string;
  nodes?: MempoolCloudNode[];
  edges?: Array<[string, string]>;
}

export interface MempoolCloudOptions {
  variant?: 'overview' | 'strip';
  height?: number;
  maxParticles?: number;
}

export type ParticleTone = 'pink' | 'rose' | 'emerald';

export interface CloudParticle {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  phase: number;
  radius: number;
  tone: ParticleTone;
  frozen: boolean;
}

export interface CloudEdge {
  from: number;
  to: number;
}

export interface CloudScene {
  mode: 'empty' | 'aggregate' | 'graph';
  particles: CloudParticle[];
  edges: CloudEdge[];
  seed: number;
}

export interface MempoolCloudController {
  readonly canvas: HTMLCanvasElement;
  readonly scene: CloudScene;
  renderFrame(timeMs?: number): void;
  start(): void;
  stop(): void;
  destroy(): void;
  isRunning(): boolean;
  isDestroyed(): boolean;
}

export const MAX_CLOUD_PARTICLES = 48;

const DEFAULT_HEIGHT: Record<'overview' | 'strip', number> = {
  overview: 96,
  strip: 42,
};

const DEFAULT_WIDTH: Record<'overview' | 'strip', number> = {
  overview: 320,
  strip: 180,
};

const PALETTE = {
  pink: { core: '#f472b6', glow: 'rgba(244, 114, 182, 0.42)', rgb: '244, 114, 182' },
  rose: { core: '#e85d99', glow: 'rgba(232, 93, 153, 0.38)', rgb: '232, 93, 153' },
  emerald: { core: '#4ade80', glow: 'rgba(74, 222, 128, 0.42)', rgb: '74, 222, 128' },
} as const;

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeCount(raw: number, maxParticles: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return clamp(Math.floor(raw), 0, Math.max(0, Math.floor(maxParticles)));
}

function computeGraphDepths(nodeCount: number, edges: CloudEdge[]): number[] {
  const depths = new Array<number>(nodeCount).fill(0);
  const incoming = new Array<number>(nodeCount).fill(0);
  const children: number[][] = Array.from({ length: nodeCount }, () => []);

  for (const edge of edges) {
    incoming[edge.to] = (incoming[edge.to] ?? 0) + 1;
    children[edge.from]?.push(edge.to);
  }

  const queue: number[] = [];
  for (let i = 0; i < nodeCount; i++) {
    if ((incoming[i] ?? 0) === 0) queue.push(i);
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head++]!;
    const currentDepth = depths[current] ?? 0;
    for (const next of children[current] ?? []) {
      const candidate = currentDepth + 1;
      if (candidate > (depths[next] ?? 0)) depths[next] = candidate;
      const rem = (incoming[next] ?? 1) - 1;
      incoming[next] = rem;
      if (rem === 0) queue.push(next);
    }
  }

  return depths;
}

export function buildCloudScene(data: MempoolCloudData, options: MempoolCloudOptions = {}): CloudScene {
  const variant = options.variant ?? 'overview';
  const maxParticles = options.maxParticles ?? MAX_CLOUD_PARTICLES;
  const compact = variant === 'strip';

  const feeKey = data.minFeePerKbAtoms === undefined ? '0' : String(data.minFeePerKbAtoms);
  const safeBytes = Number.isFinite(data.bytes) && data.bytes > 0 ? Math.floor(data.bytes) : 0;

  if (Array.isArray(data.nodes) && data.nodes.length > 0) {
    const cappedNodes = data.nodes.slice(0, Math.max(1, Math.floor(maxParticles)));
    const indexById = new Map<string, number>();
    for (let i = 0; i < cappedNodes.length; i++) {
      const item = cappedNodes[i]!;
      if (!indexById.has(item.id)) indexById.set(item.id, i);
    }

    const edges: CloudEdge[] = [];
    const seenEdges = new Set<string>();
    if (Array.isArray(data.edges)) {
      for (const pair of data.edges) {
        const from = indexById.get(pair[0]);
        const to = indexById.get(pair[1]);
        if (from === undefined || to === undefined || from === to) continue;
        const key = from + '->' + to;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        edges.push({ from, to });
      }
    }

    const seed = fnv1a32('graph:' + cappedNodes.map((n) => n.id).join(',') + ':' + edges.length);
    const depths = computeGraphDepths(cappedNodes.length, edges);
    const maxDepth = depths.reduce((acc, d) => (d > acc ? d : acc), 0);

    const particles: CloudParticle[] = cappedNodes.map((item, idx) => {
      const rng = mulberry32(fnv1a32('node:' + item.id));
      const depth = depths[idx] ?? 0;
      const baseX = maxDepth > 0
        ? 0.12 + (depth / maxDepth) * 0.76 + (rng() - 0.5) * 0.08
        : 0.1 + ((idx + 0.5) / cappedNodes.length) * 0.8 + (rng() - 0.5) * 0.06;
      const baseY = 0.2 + rng() * 0.6;
      const sizeBytes = typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0
        ? item.size
        : 250;
      const sizeWeight = clamp(Math.log2(sizeBytes / 128 + 1) / 4, 0, 1);
      const radius = compact
        ? 1.5 + sizeWeight * 1.15
        : 2.1 + sizeWeight * 1.9;
      const frozen = Boolean(item.frozen);
      const tone: ParticleTone = frozen ? 'emerald' : (rng() < 0.35 ? 'rose' : 'pink');
      const speed = compact ? 0.012 : 0.015;
      const angle = rng() * Math.PI * 2;
      return {
        id: item.id,
        x: clamp(baseX, 0.08, 0.92),
        y: clamp(baseY, 0.16, 0.84),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        phase: rng() * Math.PI * 2,
        radius,
        tone,
        frozen,
      };
    });

    return { mode: 'graph', particles, edges, seed };
  }

  const count = normalizeCount(data.txCount, maxParticles);
  const seed = fnv1a32('agg:' + count + ':' + safeBytes + ':' + feeKey);
  if (count === 0) {
    return { mode: 'empty', particles: [], edges: [], seed };
  }

  const rng = mulberry32(seed);
  const avgTxBytes = safeBytes > 0 ? safeBytes / Math.max(1, data.txCount) : 250;
  const densityBoost = clamp(Math.log2(avgTxBytes / 180 + 1) / 4, 0, 1);

  const particles: CloudParticle[] = [];
  for (let i = 0; i < count; i++) {
    const slot = (i + 0.5) / count;
    const x = clamp(0.08 + slot * 0.84 + (rng() - 0.5) * (0.28 / Math.sqrt(count) + 0.06), 0.06, 0.94);
    const y = clamp(0.18 + rng() * 0.64, 0.14, 0.86);
    const angle = rng() * Math.PI * 2;
    const speed = (compact ? 0.016 : 0.02) * (0.65 + rng() * 0.7);
    const toneRoll = rng();
    const tone: ParticleTone = toneRoll < 0.18 ? 'emerald' : (toneRoll < 0.52 ? 'rose' : 'pink');
    const radius = compact
      ? 1.35 + rng() * 1.15 + densityBoost * 0.35
      : 1.85 + rng() * 1.75 + densityBoost * 0.65;
    particles.push({
      id: 'tx-' + i,
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      phase: rng() * Math.PI * 2,
      radius,
      tone,
      frozen: tone === 'emerald',
    });
  }

  return { mode: 'aggregate', particles, edges: [], seed };
}

function prefersReducedMotion(): boolean {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function particlePosition(
  particle: CloudParticle,
  elapsedSec: number,
  width: number,
  height: number,
  compact: boolean,
): { x: number; y: number } {
  const padX = compact ? 8 : 14;
  const padY = compact ? 7 : 12;
  const spanX = Math.max(1, width - padX * 2);
  const spanY = Math.max(1, height - padY * 2);

  // Smooth bounded Lissajous-like drift so particles never freeze on walls.
  const driftX = particle.x + Math.sin(elapsedSec * 0.55 + particle.phase) * particle.vx * 2.2
    + elapsedSec * particle.vx * 0.35;
  const driftY = particle.y + Math.cos(elapsedSec * 0.48 + particle.phase * 1.3) * particle.vy * 2.2
    + elapsedSec * particle.vy * 0.3;

  // Triangle-wave reflection in [0, 1]
  const reflect = (v: number): number => {
    const mod = ((v % 2) + 2) % 2;
    return mod <= 1 ? mod : 2 - mod;
  };

  return {
    x: padX + reflect(driftX) * spanX,
    y: padY + reflect(driftY) * spanY,
  };
}

function drawScene(
  ctx: CanvasRenderingContext2D,
  scene: CloudScene,
  width: number,
  height: number,
  elapsedSec: number,
  compact: boolean,
): void {
  ctx.clearRect(0, 0, width, height);

  // Subtle dark obsidian backdrop with soft Lotus pink + Snowstorm emerald nebula wash.
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, 'rgba(13, 17, 26, 0.72)');
  bgGrad.addColorStop(0.55, 'rgba(17, 22, 34, 0.62)');
  bgGrad.addColorStop(1, 'rgba(11, 15, 23, 0.78)');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const pinkNebula = ctx.createRadialGradient(
    width * 0.28,
    height * 0.48,
    2,
    width * 0.28,
    height * 0.48,
    Math.max(width * 0.48, height * 0.9),
  );
  pinkNebula.addColorStop(0, 'rgba(244, 114, 182, 0.14)');
  pinkNebula.addColorStop(0.6, 'rgba(232, 93, 153, 0.05)');
  pinkNebula.addColorStop(1, 'rgba(232, 93, 153, 0)');
  ctx.fillStyle = pinkNebula;
  ctx.fillRect(0, 0, width, height);

  const emeraldNebula = ctx.createRadialGradient(
    width * 0.78,
    height * 0.52,
    2,
    width * 0.78,
    height * 0.52,
    Math.max(width * 0.36, height * 0.8),
  );
  emeraldNebula.addColorStop(0, 'rgba(74, 222, 128, 0.09)');
  emeraldNebula.addColorStop(1, 'rgba(74, 222, 128, 0)');
  ctx.fillStyle = emeraldNebula;
  ctx.fillRect(0, 0, width, height);

  if (scene.mode === 'empty') {
    const cx = width * 0.5;
    const cy = height * 0.5;
    const baseRadius = Math.min(width, height) * (compact ? 0.26 : 0.24);
    const pulse = (Math.sin(elapsedSec * 1.45) + 1) * 0.5;

    // Calm expanding single-ring idle pulse
    const ringRadius = baseRadius + pulse * (compact ? 5 : 11);
    ctx.beginPath();
    ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(244, 114, 182, ${(0.34 - pulse * 0.2).toFixed(3)})`;
    ctx.lineWidth = compact ? 1 : 1.25;
    ctx.stroke();

    // Inner steady ring
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius * 0.62, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(74, 222, 128, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Soft center glow & core
    const coreGlow = ctx.createRadialGradient(cx, cy, 0, cx, cy, baseRadius * 0.9);
    coreGlow.addColorStop(0, 'rgba(244, 114, 182, 0.38)');
    coreGlow.addColorStop(1, 'rgba(244, 114, 182, 0)');
    ctx.fillStyle = coreGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, baseRadius * 0.9, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, compact ? 2 : 2.6, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.pink.core;
    ctx.fill();
    return;
  }

  const positions = scene.particles.map((p) => particlePosition(p, elapsedSec, width, height, compact));

  // Edges: real directed dependency graph when explicit nodes+edges are provided,
  // or subtle proximity constellation links in aggregate mode.
  if (scene.mode === 'graph') {
    for (let i = 0; i < scene.edges.length; i++) {
      const edge = scene.edges[i]!;
      const a = positions[edge.from];
      const b = positions[edge.to];
      const target = scene.particles[edge.to];
      if (!a || !b || !target) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) continue;

      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      grad.addColorStop(0, 'rgba(244, 114, 182, 0.38)');
      grad.addColorStop(1, target.frozen ? 'rgba(74, 222, 128, 0.6)' : 'rgba(249, 168, 212, 0.55)');

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = grad;
      ctx.lineWidth = compact ? 0.9 : 1.15;
      ctx.stroke();

      // Tiny directional arrowhead near child node
      const ux = dx / len;
      const uy = dy / len;
      const tipOffset = target.radius + (compact ? 2.5 : 3.5);
      if (len > tipOffset + 5) {
        const tipX = b.x - ux * tipOffset;
        const tipY = b.y - uy * tipOffset;
        const arrowLen = compact ? 3.5 : 5;
        const arrowHalf = compact ? 1.8 : 2.4;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * arrowLen - uy * arrowHalf, tipY - uy * arrowLen + ux * arrowHalf);
        ctx.lineTo(tipX - ux * arrowLen + uy * arrowHalf, tipY - uy * arrowLen - ux * arrowHalf);
        ctx.closePath();
        ctx.fillStyle = target.frozen ? 'rgba(74, 222, 128, 0.72)' : 'rgba(244, 114, 182, 0.68)';
        ctx.fill();
      }
    }
  } else {
    const threshold = compact ? Math.min(width * 0.24, 44) : Math.min(width * 0.22, 74);
    const thresholdSq = threshold * threshold;
    ctx.lineWidth = compact ? 0.75 : 0.95;

    for (let i = 0; i < positions.length; i++) {
      const a = positions[i]!;
      const pa = scene.particles[i]!;
      for (let j = i + 1; j < positions.length; j++) {
        const b = positions[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;
        if (distSq > thresholdSq) continue;
        const dist = Math.sqrt(distSq);
        const alpha = (1 - dist / threshold) * (compact ? 0.28 : 0.34);
        const pb = scene.particles[j]!;
        const rgb = pa.tone === 'emerald' && pb.tone === 'emerald'
          ? PALETTE.emerald.rgb
          : PALETTE.pink.rgb;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
        ctx.stroke();
      }
    }
  }

  // Draw glowing transaction particles
  for (let i = 0; i < scene.particles.length; i++) {
    const p = scene.particles[i]!;
    const pos = positions[i]!;
    const colors = PALETTE[p.tone];
    const pulse = 0.88 + 0.16 * Math.sin(elapsedSec * 1.6 + p.phase);
    const r = p.radius * pulse;

    const haloRadius = r * (compact ? 3.0 : 3.4);
    const glow = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, haloRadius);
    glow.addColorStop(0, colors.glow);
    glow.addColorStop(1, `rgba(${colors.rgb}, 0)`);
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, haloRadius, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
    ctx.fillStyle = colors.core;
    ctx.fill();

    // Subtle specular highlight center
    ctx.beginPath();
    ctx.arc(pos.x - r * 0.22, pos.y - r * 0.22, Math.max(0.55, r * 0.36), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fill();
  }
}

export function mountMempoolCloud(
  canvas: HTMLCanvasElement,
  data: MempoolCloudData,
  options: MempoolCloudOptions = {},
): MempoolCloudController {
  const variant = options.variant ?? 'overview';
  const compact = variant === 'strip';
  const cssHeight = options.height ?? DEFAULT_HEIGHT[variant];
  const fallbackWidth = DEFAULT_WIDTH[variant];
  const scene = buildCloudScene(data, options);

  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.mempoolCloud = variant;
  canvas.dataset.mempoolCloudMode = scene.mode;
  canvas.dataset.mempoolCloudParticles = String(scene.particles.length);
  canvas.style.height = cssHeight + 'px';

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }

  let destroyed = false;
  let running = false;
  let listenersBound = false;
  let rafId: number | null = null;
  let startTimeMs: number | null = null;
  let resizeObserver: ResizeObserver | null = null;

  const measureAndSize = (): { width: number; height: number } => {
    const rectWidth = canvas.clientWidth || canvas.parentElement?.clientWidth || fallbackWidth;
    const width = Math.max(64, Math.round(rectWidth));
    const height = Math.max(24, Math.round(cssHeight));
    const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? clamp(window.devicePixelRatio, 1, 2)
      : 1;
    const targetW = Math.round(width * dpr);
    const targetH = Math.round(height * dpr);
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    if (ctx && typeof ctx.setTransform === 'function') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    return { width, height };
  };

  const renderFrame = (timeMs = 0): void => {
    if (destroyed || !ctx) return;
    if (startTimeMs === null) startTimeMs = timeMs;
    const elapsedSec = Math.max(0, (timeMs - startTimeMs) / 1000);
    const { width, height } = measureAndSize();
    drawScene(ctx, scene, width, height, elapsedSec, compact);
  };

  const cancelFrame = (): void => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    running = false;
  };

  const onVisibilityChange = (): void => {
    if (destroyed) return;
    if (!canvas.isConnected) {
      destroy();
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) {
      cancelFrame();
    } else if (!prefersReducedMotion()) {
      scheduleTick();
    }
  };

  const ensureResizeObserver = (): void => {
    if (resizeObserver || destroyed || typeof ResizeObserver !== 'function') return;
    // Act on the next frame: starting or resizing the canvas inside the
    // observer's own callback makes the browser report a resize loop.
    const onResize = (): void => {
      if (destroyed) return;
      if (!canvas.isConnected) {
        if (listenersBound) destroy();
        return;
      }
      if (!listenersBound) {
        start();
        return;
      }
      renderFrame(typeof performance !== 'undefined' ? performance.now() : 0);
    };
    resizeObserver = new ResizeObserver(() => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(onResize);
      else onResize();
    });
    resizeObserver.observe(canvas);
  };

  const bindListeners = (): void => {
    if (listenersBound || destroyed) return;
    listenersBound = true;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    ensureResizeObserver();
  };

  const unbindListeners = (): void => {
    if (listenersBound) {
      listenersBound = false;
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
  };

  const tick = (now: number): void => {
    rafId = null;
    if (destroyed || !canvas.isConnected) {
      destroy();
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) {
      running = false;
      return;
    }
    renderFrame(now);
    if (!destroyed && running && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    }
  };

  const scheduleTick = (): void => {
    if (destroyed || !ctx || running) return;
    if (!canvas.isConnected) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (prefersReducedMotion()) return;
    if (typeof requestAnimationFrame !== 'function') return;
    running = true;
    rafId = requestAnimationFrame(tick);
  };

  const start = (): void => {
    if (destroyed || !ctx) return;
    renderFrame(0);
    if (!canvas.isConnected) return;
    bindListeners();
    if (!prefersReducedMotion()) {
      scheduleTick();
    }
  };

  const stop = (): void => {
    cancelFrame();
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    cancelFrame();
    unbindListeners();
  };

  // Always render an initial static frame safely if 2D context is available.
  if (ctx) {
    renderFrame(0);
    if (canvas.isConnected) {
      start();
    } else {
      ensureResizeObserver();
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(() => {
          if (!destroyed && canvas.isConnected) start();
        });
      }
    }
  }

  return {
    canvas,
    scene,
    renderFrame,
    start,
    stop,
    destroy,
    isRunning: () => running,
    isDestroyed: () => destroyed,
  };
}

export function mempoolCloudElement(
  data: MempoolCloudData,
  options: MempoolCloudOptions = {},
): HTMLElement {
  const variant = options.variant ?? 'overview';
  const wrap = document.createElement('div');
  wrap.className = variant === 'strip'
    ? 'mempool-cloud-wrap mempool-cloud-strip'
    : 'mempool-cloud-wrap mempool-cloud-overview';

  const canvas = document.createElement('canvas');
  canvas.className = 'mempool-cloud-canvas';
  wrap.append(canvas);

  mountMempoolCloud(canvas, data, options);
  return wrap;
}
