import type { LiveTxItem, LiveTxMeta, LiveTxState } from '~/composables/useLiveFeed';

/**
 * Where every transaction is in the Live picture. No drawing and no clock: it
 * moves only when step() is told how much time passed, so tests can run it.
 *
 * - wind: waiting. It blows about the top band for as long as it waits.
 * - swirl: nodes agreed on it. It spirals down into the vortex.
 * - frozen: it has its place in the one crystal of everything agreed on.
 * - mined: a block included it. It is drawn down into the lotus.
 * - gone: it left the mempool without being mined. It blows away.
 * - faded: it is no longer in the list shown here, which does not say why.
 *
 * The feed says only whether a transaction is agreed on, not which ones froze
 * in the same step, so there is one crystal and no smaller groups.
 */
export type FlakePhase = 'wind' | 'swirl' | 'frozen' | 'mined' | 'gone' | 'faded';

const departed = (f: Flake) => f.phase === 'mined' || f.phase === 'gone' || f.phase === 'faded';

export interface Flake {
  txid: string;
  phase: FlakePhase;
  /** Seconds in this phase. */
  age: number;
  /** Where it is drawn. */
  x: number;
  y: number;
  angle: number;
  /** How far it leans away from the viewer: 1 is face on. */
  lean: number;
  alpha: number;
  scale: number;
  radius: number;
  whale: boolean;
  hasToken: boolean;
  hasCovenant: boolean;
  /** 0 is far and slow, 1 is near and fast. */
  depth: number;
  /** Three more fixed numbers from 0 to 1 that make this flake its own. */
  luck: [number, number, number];
  /** Its place in the wind, as fractions of the band. */
  windX: number;
  windY: number;
  /** What is left of the way from where the last phase ended. */
  fromX: number;
  fromY: number;
  fromAngle: number;
  fromAlpha: number;
  /** It appeared in this phase, so it fades in. */
  fresh: boolean;
  slot: number;
  body: Body;
  /** Angle it still has to turn, from the rim to its place in the crystal. */
  turn: number;
}

/** A frozen crystal: it turns, and sinks into a block, as one piece. */
interface Body {
  x: number;
  y: number;
  angle: number;
  spacing: number;
  scale: number;
  age: number;
  sinking: boolean;
}

export interface SceneLayout {
  width: number;
  height: number;
  /** Bottom of the wind and of the Snowstorm band. */
  windEnd: number;
  stormEnd: number;
  /** The wind blows between these heights, clear of the labels. */
  windTop: number;
  windHeight: number;
  vortex: { x: number; y: number; reach: number; rim: number };
  lotus: { x: number; y: number };
}

/** How flat the vortex lies: height over width of a circle in it. */
export const TILT = 0.54;
const WIND_END = 0.4;
const STORM_END = 0.8;
const LABEL = 30;

const ARRIVE_SECONDS = 1.6;
const MINED_SECONDS = 1.9;
const GONE_SECONDS = 1.5;
const FADE_SECONDS = 0.8;
const SINK_SECONDS = 2.6;
const TURN_SPEED = 0.16; // The crystal, in radians a second.
const MAX_SPACING = 44;

const WHALE_ATOMS = 100_000_000_000n; // 100,000 XPI (6 decimals)
const TAU = Math.PI * 2;

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));
const wrap = (v: number, size: number) => ((v % size) + size) % size;
const smooth = (v: number) => { const u = clamp(v, 0, 1); return u * u * (3 - 2 * u); };

/** Numbers from 0 to 1 that depend only on the seed. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A smooth curve from -1 to 1 through random points: it never repeats. */
export function gustNoise(t: number, seed: number): number {
  const i = Math.floor(t);
  const at = (n: number) => seededRandom(Math.imul(n, 0x9e3779b1) ^ seed)() * 2 - 1;
  return at(i) + (at(i + 1) - at(i)) * smooth(t - i);
}

export function sizeForAtoms(atoms?: string): { radius: number; whale: boolean } {
  if (!atoms || !/^\d+$/.test(atoms)) return { radius: 6, whale: false };
  if (BigInt(atoms) >= WHALE_ATOMS) return { radius: 13, whale: true };
  const coins = Number(atoms) / 1_000_000;
  return { radius: 5.5 + Math.min(6, Math.log10(Math.max(1, coins)) * 1.35), whale: false };
}

/** Places in the crystal: a hexagonal grid filled from the middle, arms first,
 * so any number of transactions makes a snowflake. */
const SLOTS = (() => {
  const slots: { q: number; r: number; ring: number; order: number }[] = [];
  for (let q = -14; q <= 14; q++) {
    for (let r = -14; r <= 14; r++) {
      const ring = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
      if (ring > 14) continue;
      const arm = q === 0 || r === 0 || q + r === 0;
      slots.push({ q, r, ring, order: ring * (arm ? 0.6 : 1) });
    }
  }
  slots.sort((a, b) => a.order - b.order || a.ring - b.ring || Math.atan2(a.r, a.q) - Math.atan2(b.r, b.q));
  const index = new Map(slots.map((s, i) => [s.q + ',' + s.r, i]));
  return slots.map(({ q, r, ring }) => {
    const x = q + r / 2;
    const y = r * Math.sqrt(3) / 2;
    return {
      ring,
      reach: Math.hypot(x, y),
      angle: Math.atan2(y, x),
      // Half of its neighbours: the other half point back at it.
      next: [[1, 0], [0, 1], [1, -1]].flatMap(([dq, dr]) => index.get((q + dq!) + ',' + (r + dr!)) ?? []),
    };
  });
})();

export function layoutFor(width: number, height: number): SceneLayout {
  const windEnd = height * WIND_END;
  const stormEnd = height * STORM_END;
  const top = windEnd + LABEL;
  const halfHeight = (stormEnd - 8 - top) / 2;
  const reach = Math.min(halfHeight / TILT, width * 0.42);
  // On a phone the lotus stands beside the words in its band, not behind them.
  const narrow = width < 620;
  return {
    width, height, windEnd, stormEnd,
    windTop: LABEL + 15,
    windHeight: windEnd - 16 - LABEL - 15,
    vortex: { x: width / 2, y: top + halfHeight, reach, rim: Math.min(reach * 1.2, width * 0.47) },
    lotus: { x: narrow ? width - 62 : width / 2, y: height - 26 },
  };
}

export class SnowScene {
  readonly flakes = new Map<string, Flake>();
  layout = layoutFor(800, 440);
  time = 0;
  /** How brightly the lotus glows, from 0 to 1. A block lights it. */
  glow = 0;
  /** How strongly the vortex turns, from 0 (nothing agreed on) to 1. */
  pull = 0;
  /** The wind everywhere, and its three eddies' positions. */
  gust = 0;
  private eddies: [number, number, number];
  private arrivals = 0;
  private body = this.newBody();

  constructor(private readonly seed: number, private readonly limit: number) {
    const random = seededRandom(seed);
    this.eddies = [random() * TAU, random() * TAU, random() * TAU];
  }

  private newBody(): Body {
    return { x: 0, y: 0, angle: 0, spacing: 0, scale: 1, age: 0, sinking: false };
  }

  resize(width: number, height: number) {
    this.layout = layoutFor(width, height);
    this.body.spacing = this.spacing();
    this.step(0);
  }

  /** The transactions still waiting, agreed on or not. */
  waiting(): Flake[] {
    return [...this.flakes.values()].filter(f => !departed(f));
  }

  /** Shows exactly these transactions, given newest first. */
  setWaiting(items: LiveTxItem[]) {
    const listed = new Set(items.map(item => item.txid));
    for (const f of this.flakes.values()) if (!listed.has(f.txid) && !departed(f)) this.enter(f, 'faded');
    for (const item of [...items].reverse()) {
      const known = this.flakes.has(item.txid);
      this.setState(item.txid, item.state);
      const f = this.flakes.get(item.txid)!;
      if (!known) {
        // It was here before the page was: it does not arrive or freeze now.
        f.fromX = f.fromY = 0;
        if (f.phase === 'swirl') this.enter(f, 'frozen');
      }
      if (item.meta) this.setMeta(item.meta);
    }
    this.prune();
    this.step(0);
  }

  add(item: LiveTxItem) {
    this.setState(item.txid, item.state);
    if (item.meta) this.setMeta(item.meta);
    this.prune();
    this.step(0);
  }

  setState(txid: string, state: LiveTxState) {
    const f = this.flakes.get(txid) ?? this.create(txid);
    const agreed = f.phase === 'swirl' || f.phase === 'frozen';
    if (state === 'snowstorm' && !agreed) this.freeze(f);
    else if (state === 'mempool' && f.phase !== 'wind') this.release(f);
  }

  setMeta(meta: LiveTxMeta) {
    const f = this.flakes.get(meta.txid);
    if (!f) return;
    Object.assign(f, sizeForAtoms(meta.total_output_atoms));
    f.hasToken = meta.has_token;
    f.hasCovenant = meta.has_covenant;
  }

  /** A block included these: what was frozen goes down in one piece. */
  mine(txids: string[]) {
    const sinking: Body = { ...this.body, age: 0, sinking: true };
    for (const txid of txids) {
      const f = this.flakes.get(txid);
      if (!f || f.phase === 'mined') continue;
      if (f.phase === 'frozen') f.body = sinking;
      this.enter(f, 'mined');
    }
  }

  drop(txid: string) {
    const f = this.flakes.get(txid);
    if (f && f.phase !== 'gone' && f.phase !== 'mined') this.enter(f, 'gone');
  }

  bloom() {
    this.glow = 1;
  }

  /** Removes what is on its way out, when nothing will move it there. */
  clearDeparted() {
    for (const f of this.flakes.values()) if (departed(f)) this.flakes.delete(f.txid);
  }

  /** Ends every movement at once: calm mode, or a tab nobody is looking at. */
  settle() {
    this.glow = 0;
    this.clearDeparted();
    for (const f of this.flakes.values()) {
      if (f.phase === 'swirl') this.enter(f, 'frozen');
      f.fromX = f.fromY = 0;
      f.age = Math.max(f.age, 10);
    }
    this.body.spacing = this.spacing();
    this.pull = this.waiting().some(f => f.phase === 'frozen') ? 1 : 0;
    this.step(0);
  }

  /** Moves everything on by dt seconds, except the flakes someone is looking at. */
  step(dt: number, held: ReadonlySet<string> = new Set()) {
    this.time += dt;
    this.gust = 0.35 * gustNoise(this.time * 0.11, this.seed) + 0.65 * gustNoise(this.time * 0.37, this.seed + 1);
    for (let i = 0; i < 3; i++) {
      this.eddies[i]! += dt * (0.25 + 0.6 * gustNoise(this.time * 0.17, this.seed + 2 + i)) * (i % 2 ? -1 : 1);
    }
    this.glow = Math.max(0, this.glow - dt / 3.4);

    const agreed = this.waiting().filter(f => f.phase === 'swirl' || f.phase === 'frozen');
    this.pull += clamp((agreed.length ? 1 : 0) - this.pull, -dt / 2.5, dt / 1.2);
    const { vortex, lotus } = this.layout;
    this.body.x = vortex.x;
    this.body.y = vortex.y;
    this.body.spacing += (this.spacing() - this.body.spacing) * Math.min(1, dt * 1.6);
    const bodies = new Set([...this.flakes.values()].map(f => f.body).filter(b => b.sinking));
    // Holding one frozen flake holds the crystal it is part of.
    if (!agreed.some(f => held.has(f.txid))) this.body.angle += TURN_SPEED * dt;
    for (const b of bodies) {
      b.age += dt;
      const u = clamp(b.age / SINK_SECONDS, 0, 1);
      const fall = u * u * (3 - 2 * u);
      b.x = vortex.x + (lotus.x - vortex.x) * fall;
      b.y = vortex.y + (lotus.y - 14 - vortex.y) * u * u;
      b.angle += dt * (TURN_SPEED + 4.5 * u * u);
      b.scale = 1 - 0.95 * u * u;
    }

    for (const f of this.flakes.values()) {
      if (dt && !(held.has(f.txid) && !departed(f))) {
        f.age += dt;
        if (f.phase === 'wind') this.blow(f, dt);
        if (f.phase === 'swirl' && f.age >= this.swirlSeconds(f)) this.enter(f, 'frozen');
      }
      this.place(f);
      if (f.alpha <= 0.01 && departed(f)) this.flakes.delete(f.txid);
    }
  }

  /** Where a swirling flake was a moment ago, for its trail. */
  trail(f: Flake, seconds: number): [number, number] {
    return this.swirlAt(f, Math.max(0, f.age - seconds));
  }

  /** Neighbours in the crystal: the bonds that hold it together. */
  bonds(): [Flake, Flake][] {
    const bonds: [Flake, Flake][] = [];
    const bodies = new Map<Body, Map<number, Flake>>();
    for (const f of this.flakes.values()) {
      if (f.slot < 0 || (f.phase !== 'frozen' && f.phase !== 'mined')) continue;
      if (!bodies.has(f.body)) bodies.set(f.body, new Map());
      bodies.get(f.body)!.set(f.slot, f);
    }
    for (const members of bodies.values()) {
      for (const [slot, f] of members) {
        for (const next of SLOTS[slot]!.next) {
          const other = members.get(next);
          if (other) bonds.push([f, other]);
        }
      }
    }
    return bonds;
  }

  /** The flake a pointer at x, y means: the nearest one within easy reach. */
  hit(x: number, y: number, reach = 14): Flake | null {
    let best: Flake | null = null;
    let bestDistance = Infinity;
    const { width } = this.layout;
    for (const f of this.waiting()) {
      // In the wind the picture continues from one side to the other.
      let dx = Math.abs(f.x - x);
      if (f.phase === 'wind') dx = Math.min(dx, Math.abs(width - dx));
      const distance = Math.hypot(dx, f.y - y);
      if (distance <= f.radius * f.scale + reach && distance < bestDistance) {
        best = f;
        bestDistance = distance;
      }
    }
    return best;
  }

  private create(txid: string): Flake {
    const random = seededRandom(Number.parseInt(txid.slice(0, 8), 16) || 1);
    // Successive arrivals land far apart, so no spot fills up.
    const n = ++this.arrivals;
    const f: Flake = {
      txid, phase: 'wind', age: 0, x: 0, y: 0, angle: 0, lean: 1, alpha: 0, scale: 1,
      radius: 6, whale: false, hasToken: false, hasCovenant: false,
      depth: random(), luck: [random(), random(), random()],
      windX: wrap(n * 0.7548776662, 1), windY: wrap(n * 0.5698402910, 1),
      fromX: 0, fromY: 0, fromAngle: 0, fromAlpha: 0, fresh: true, slot: -1, body: this.body, turn: 0,
    };
    this.flakes.set(txid, f);
    this.place(f);
    // Blown in from above.
    f.fromX = (random() - 0.5) * 160;
    f.fromY = -f.y - 24;
    return f;
  }

  private prune() {
    const waiting = this.waiting();
    for (const f of waiting.slice(0, Math.max(0, waiting.length - this.limit))) this.enter(f, 'faded');
  }

  /** Changes phase and carries on from where the flake is now. */
  private enter(f: Flake, phase: FlakePhase) {
    const { x, y } = f;
    f.phase = phase;
    f.age = 0;
    f.fromX = f.fromY = 0;
    f.fromAngle = f.angle;
    f.fromAlpha = f.alpha;
    f.fresh = false;
    if (departed(f)) {
      f.fromX = x;
      f.fromY = y;
      if (phase === 'gone' || (phase === 'mined' && !f.body.sinking)) f.slot = -1;
      return;
    }
    this.place(f);
    f.fromX = x - f.x;
    f.fromY = y - f.y;
  }

  private freeze(f: Flake) {
    const taken = new Set(this.waiting().map(other => other.slot));
    f.slot = SLOTS.findIndex((_, i) => !taken.has(i));
    f.body = this.body;
    if (!this.body.spacing) this.body.spacing = this.spacing();
    // It joins the far side of the rim, and goes round once or twice.
    const { vortex } = this.layout;
    const start = -Math.acos(clamp((f.x - vortex.x) / vortex.rim, -0.95, 0.95));
    f.turn = TAU + wrap(SLOTS[f.slot]!.angle + this.body.angle - start, TAU);
    this.enter(f, 'swirl');
  }

  private release(f: Flake) {
    f.slot = -1;
    f.body = this.body;
    f.windX = wrap(f.x / this.layout.width, 1);
    this.enter(f, 'wind');
  }

  /** Distance between neighbours that lets the whole crystal fit its band. */
  private spacing(): number {
    let ring = 0;
    for (const f of this.waiting()) if (f.slot >= 0) ring = Math.max(ring, SLOTS[f.slot]!.ring);
    return Math.min(MAX_SPACING, this.layout.vortex.reach / (ring + 0.6));
  }

  private swirlSeconds(f: Flake) {
    return 4.6 + f.luck[0] * 1.4;
  }

  /** Blows a flake along. The eddies neither gather nor spread the air, and
   * none crosses the edge of the band, so flakes never pile up anywhere. */
  private blow(f: Flake, dt: number) {
    const { width, windHeight } = this.layout;
    const speed = 0.55 + 0.75 * f.depth;
    const rise = 17 + 15 * Math.abs(this.gust);
    let up = 0;
    let along = 0;
    [1, 2, 4].forEach((waves, i) => {
      const phase = TAU * waves * f.windX + this.eddies[i]! + f.depth * 2.4 + f.luck[1] * 0.8;
      const strength = [0.5, 0.8, 0.45][i]!;
      up += strength * Math.cos(phase);
      along -= strength * Math.sin(phase) * width / (2 * waves * windHeight);
    });
    f.windY += dt * speed * rise * up * Math.sin(Math.PI * f.windY) / windHeight;
    f.windX += dt * speed * (rise * along * Math.cos(Math.PI * f.windY) + this.gust * 62) / width;
    f.windX = wrap(f.windX, 1);
    f.windY = clamp(f.windY, 0.002, 0.998);
  }

  /** Flakes shrink when many share the band. */
  private crowding(): number {
    const { width, windHeight } = this.layout;
    return clamp(Math.sqrt(width * windHeight / (Math.max(1, this.flakes.size) * 460)), 0.52, width < 620 ? 1.1 : 1.35);
  }

  private slotAt(f: Flake): [number, number] {
    const slot = SLOTS[f.slot]!;
    const reach = slot.reach * f.body.spacing * f.body.scale;
    const angle = slot.angle + f.body.angle;
    return [f.body.x + Math.cos(angle) * reach, f.body.y + Math.sin(angle) * reach * TILT];
  }

  private swirlAt(f: Flake, age: number): [number, number] {
    const slot = SLOTS[f.slot]!;
    const { vortex } = this.layout;
    const u = clamp(age / this.swirlSeconds(f), 0, 1);
    const left = 1 - smooth(u);
    const reach = slot.reach * f.body.spacing;
    const r = reach + (vortex.rim - reach) * (1 - u) ** 1.25 * (1 - 0.25 * u);
    const angle = slot.angle + f.body.angle - f.turn * left;
    const away = 1 - smooth(age / 1.9);
    return [
      vortex.x + Math.cos(angle) * r + f.fromX * away,
      vortex.y + Math.sin(angle) * r * TILT + f.fromY * away,
    ];
  }

  private place(f: Flake) {
    const { width, windTop, windHeight, lotus } = this.layout;
    const t = f.age;
    const crowd = this.crowding();
    const inCrystal = Math.min(1.25, this.body.spacing / 26);
    switch (f.phase) {
      case 'wind': {
        const away = 1 - smooth(t / ARRIVE_SECONDS);
        const sway = 0.7 + f.luck[1] * 0.9;
        f.x = wrap(f.windX, 1) * width + f.fromX * away;
        f.y = windTop + f.windY * windHeight + f.fromY * away;
        f.angle = f.luck[2] * TAU + t * (f.luck[0] - 0.5) * 1.5 + Math.sin(t * sway + f.luck[1] * TAU) * 0.5;
        f.lean = 0.72 + 0.28 * Math.cos(t * (0.8 + f.luck[2]) + f.luck[0] * TAU);
        f.scale = crowd * (0.84 + 0.24 * f.depth);
        f.alpha = (0.62 + 0.38 * f.depth) * (f.fresh ? smooth(t / 0.7) : 1);
        break;
      }
      case 'swirl': {
        const u = clamp(t / this.swirlSeconds(f), 0, 1);
        [f.x, f.y] = this.swirlAt(f, t);
        f.angle = f.body.angle + (1 - smooth(u)) * -7 * (0.6 + f.luck[2]);
        f.lean = 0.75 + (1 - smooth(u * 3)) * 0.2;
        f.scale = crowd + (inCrystal - crowd) * smooth(u);
        f.alpha = 1;
        break;
      }
      case 'frozen':
        [f.x, f.y] = this.slotAt(f);
        f.angle = f.body.angle;
        f.lean = 0.75;
        f.scale = inCrystal;
        f.alpha = 1;
        break;
      case 'mined': {
        if (f.slot >= 0) {
          [f.x, f.y] = this.slotAt(f);
          f.angle = f.body.angle;
          f.scale = Math.min(1.25, f.body.spacing / 26) * (0.25 + 0.75 * f.body.scale);
          f.alpha = 1 - smooth((f.body.age / SINK_SECONDS - 0.8) / 0.2);
          break;
        }
        // Loose flakes follow each other in, on a curve.
        const u = clamp((t - f.luck[0] * 0.8) / MINED_SECONDS, 0, 1);
        const side = f.fromX < lotus.x ? 1 : -1;
        const pull = u * u * (3 - 2 * u);
        f.x = f.fromX + (lotus.x - f.fromX) * pull - side * Math.sin(Math.PI * u) * 34 * (1 - u);
        f.y = f.fromY + (lotus.y - 14 - f.fromY) * u ** 1.7;
        f.angle = f.fromAngle + t + 5 * u * u;
        f.scale = crowd * (1 - 0.7 * u * u);
        f.alpha = 1 - smooth((u - 0.85) / 0.15);
        break;
      }
      case 'faded':
        f.alpha = f.fromAlpha * (1 - smooth(t / FADE_SECONDS));
        break;
      case 'gone': {
        const u = clamp(t / GONE_SECONDS, 0, 1);
        const side = this.gust < 0 ? -1 : 1;
        f.x = f.fromX + side * (60 * u + 240 * u * u);
        f.y = f.fromY - (18 * u + 70 * u * u);
        f.angle = f.fromAngle + side * 9 * u * u;
        f.alpha = Math.min(f.alpha, 1 - smooth(u));
        break;
      }
    }
  }
}
