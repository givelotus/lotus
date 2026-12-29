import { describe, expect, it } from 'vitest';
import { SnowScene, seededRandom, sizeForAtoms } from '~/utils/snowScene';

const random = seededRandom(99);
const ids = Array.from({ length: 300 }, () => Array.from({ length: 64 }, () => Math.floor(random() * 16).toString(16)).join(''));
const waiting = (from: number, to: number) => ids.slice(from, to).map(txid => ({ txid, state: 'mempool' as const }));

function scene(count: number, width = 1100, height = 500) {
  const s = new SnowScene(3, 250);
  s.resize(width, height);
  s.setWaiting(waiting(0, count));
  return s;
}
function run(s: SnowScene, seconds: number, held?: Set<string>, each?: () => void, fps = 60) {
  for (let i = 0; i < seconds * fps; i++) {
    s.step(1 / fps, held);
    each?.();
  }
}
const flake = (s: SnowScene, n: number) => s.flakes.get(ids[n]!)!;
const at = (s: SnowScene, n: number) => [flake(s, n).x, flake(s, n).y];

describe('the Live picture', () => {
  it('keeps waiting transactions blowing all over their band, however long they wait', () => {
    for (const [width, height] of [[1100, 500], [360, 430]] as const) {
      const s = scene(8, width, height);
      const { windTop, windHeight, windEnd } = s.layout;
      const columns = Array<number>(6).fill(0);
      const rows = Array<number>(4).fill(0);
      let [still, top, bottom, frame] = [0, height, 0, 0];
      let before = new Map([...s.flakes].map(([id, f]) => [id, [f.x, f.y]]));
      run(s, 900, undefined, () => {
        for (const f of s.flakes.values()) {
          top = Math.min(top, f.y);
          bottom = Math.max(bottom, f.y);
          columns[Math.min(5, Math.floor(f.x / width * 6))]!++;
          rows[Math.min(3, Math.floor((f.y - windTop) / windHeight * 4))]!++;
        }
        if (++frame % 60) return; // Every three seconds.
        for (const [id, f] of s.flakes) {
          const [x, y] = before.get(id)!;
          if (Math.hypot(f.x - x!, f.y - y!) < 6) still++;
        }
        before = new Map([...s.flakes].map(([id, f]) => [id, [f.x, f.y]]));
      }, 20);
      expect(top).toBeGreaterThan(windTop - 1);
      expect(bottom).toBeLessThan(windEnd);
      expect(s.waiting().every(f => f.phase === 'wind')).toBe(true);
      // Nothing gathers at an edge or lines up, and hardly anything is ever slow.
      const samples = 900 * 20 * 8;
      for (const n of columns) expect(n / samples).toBeGreaterThan(0.08);
      for (const n of rows) expect(n / samples).toBeGreaterThan(0.14);
      for (const n of rows) expect(n / samples).toBeLessThan(0.38);
      expect(still / (300 * 8)).toBeLessThan(0.06);
    }
  });

  it('is the same for the same seed and different for another', () => {
    const places = (seed: number) => {
      const s = new SnowScene(seed, 250);
      s.setWaiting(waiting(0, 8));
      run(s, 10);
      return [...s.flakes.values()].map(f => [f.x, f.y]);
    };
    expect(places(1)).toEqual(places(1));
    expect(places(1)).not.toEqual(places(2));
  });

  it('spirals in only what is agreed on, and freezes it into one body', () => {
    const s = scene(12);
    run(s, 2);
    const from = at(s, 0);
    for (let n = 0; n < 7; n++) s.setState(ids[n]!, 'snowstorm');
    s.step(0);
    expect(flake(s, 0).phase).toBe('swirl');
    expect(Math.hypot(at(s, 0)[0]! - from[0]!, at(s, 0)[1]! - from[1]!)).toBeLessThan(1);
    let jump = 0;
    let last = at(s, 0);
    run(s, 8, undefined, () => {
      jump = Math.max(jump, Math.hypot(at(s, 0)[0]! - last[0]!, at(s, 0)[1]! - last[1]!));
      last = at(s, 0);
    });
    expect(jump).toBeLessThan(12);
    for (let n = 0; n < 12; n++) expect(flake(s, n).phase).toBe(n < 7 ? 'frozen' : 'wind');
    expect(new Set([...s.flakes.values()].map(f => f.slot)).size).toBe(8);
    // Seven make a hexagon and its middle: six spokes and six sides.
    expect(s.bonds()).toHaveLength(12);
    for (let n = 0; n < 7; n++) {
      expect(at(s, n)[1]).toBeGreaterThan(s.layout.windEnd);
      expect(at(s, n)[1]).toBeLessThan(s.layout.stormEnd);
    }
    // They turn, and no distance within the crystal changes.
    const flat = (n: number) => [flake(s, n).x, flake(s, n).y / 0.54];
    const gap = (a: number, b: number) => Math.hypot(flat(a)[0]! - flat(b)[0]!, flat(a)[1]! - flat(b)[1]!);
    const [before, gaps] = [at(s, 1), [gap(0, 1), gap(2, 5)]];
    run(s, 3);
    expect(at(s, 1)).not.toEqual(before);
    expect(gap(0, 1)).toBeCloseTo(gaps[0]!, 0);
    expect(gap(2, 5)).toBeCloseTo(gaps[1]!, 0);
  });

  it('puts a transaction back in the wind when it is no longer agreed on', () => {
    const s = scene(3);
    s.setState(ids[0]!, 'snowstorm');
    run(s, 8);
    s.setWaiting(waiting(0, 3));
    expect(flake(s, 0).phase).toBe('wind');
    run(s, 3);
    expect(at(s, 0)[1]).toBeLessThan(s.layout.windEnd);
    expect(s.bonds()).toHaveLength(0);
  });

  it('draws what a block includes into the lotus: a crystal whole, loose ones singly', () => {
    const s = scene(12);
    for (let n = 0; n < 7; n++) s.setState(ids[n]!, 'snowstorm');
    run(s, 8);
    s.bloom();
    s.mine(ids.slice(0, 9));
    run(s, 1.2);
    expect(s.bonds()).toHaveLength(12);
    expect(new Set(ids.slice(0, 7).map(id => s.flakes.get(id)!.body)).size).toBe(1);
    expect(s.waiting().map(f => f.txid)).toEqual(ids.slice(9, 12).reverse());
    run(s, 0.7);
    const { lotus } = s.layout;
    for (let n = 0; n < 9; n++) expect(Math.hypot(at(s, n)[0]! - lotus.x, at(s, n)[1]! - lotus.y)).toBeLessThan(260);
    run(s, 2);
    expect(s.flakes.size).toBe(3);
    // The rest never stopped waiting.
    for (const f of s.flakes.values()) expect(f.phase).toBe('wind');
  });

  it('leaves what a block did not include in the crystal', () => {
    const s = scene(7);
    for (let n = 0; n < 7; n++) s.setState(ids[n]!, 'snowstorm');
    run(s, 8);
    s.mine(ids.slice(0, 3));
    run(s, 4);
    expect(s.waiting().filter(f => f.phase === 'frozen')).toHaveLength(4);
  });

  it('blows away what leaves without being mined', () => {
    const s = scene(2);
    run(s, 2);
    const { lotus } = s.layout;
    const far = () => Math.hypot(at(s, 0)[0]! - lotus.x, at(s, 0)[1]! - lotus.y);
    const start = at(s, 0);
    s.drop(ids[0]!);
    run(s, 1);
    expect(at(s, 0)[1]).toBeLessThan(start[1]!);
    expect(far()).toBeGreaterThan(200);
    run(s, 1);
    expect([...s.flakes.keys()]).toEqual([ids[1]]);
    // A late word that a mined one left the mempool does not blow it out of the lotus.
    s.mine([ids[1]!]);
    s.drop(ids[1]!);
    expect(flake(s, 1).phase).toBe('mined');
  });

  it('fades what a new list leaves out: that does not say it left the mempool', () => {
    const s = scene(3);
    run(s, 2);
    const [x, y] = at(s, 0);
    s.setWaiting(waiting(1, 3));
    expect(s.waiting()).toHaveLength(2);
    run(s, 0.4);
    expect(at(s, 0)).toEqual([x, y]);
    expect(flake(s, 0).alpha).toBeLessThan(0.8);
    run(s, 1);
    expect(s.flakes.size).toBe(2);
    // Word that a block took it may come after the list.
    s.setWaiting(waiting(2, 3));
    s.mine([ids[1]!]);
    expect(flake(s, 1).phase).toBe('mined');
    // Pushed out by newer ones, it is still waiting too.
    const full = scene(250);
    run(full, 1);
    const oldest = full.waiting()[0]!;
    full.add({ txid: ids[299]!, state: 'mempool' });
    expect(full.waiting()).toHaveLength(250);
    full.step(0.1);
    expect(full.flakes.get(oldest.txid)?.phase).toBe('faded');
  });

  it('shows what was frozen before the page opened as frozen, not freezing', () => {
    const s = new SnowScene(3, 250);
    s.setWaiting(ids.slice(0, 5).map(txid => ({ txid, state: 'snowstorm' })));
    expect(s.waiting().map(f => f.phase)).toEqual(Array(5).fill('frozen'));
  });

  it('holds the flake someone is looking at, and the crystal it is part of', () => {
    const s = scene(6);
    for (let n = 0; n < 3; n++) s.setState(ids[n]!, 'snowstorm');
    run(s, 8);
    const [loose, frozen, other] = [at(s, 5), at(s, 1), at(s, 4)];
    run(s, 5, new Set([ids[5]!, ids[1]!]));
    expect(at(s, 5)).toEqual(loose);
    expect(at(s, 1)[0]).toBeCloseTo(frozen[0]!, 6);
    expect(at(s, 4)).not.toEqual(other);
    // It is let go when a block takes it.
    s.mine([ids[5]!]);
    run(s, 4, new Set([ids[5]!]));
    expect(flake(s, 5)).toBeUndefined();
  });

  it('finds a flake near the pointer, also across the side of the picture', () => {
    const s = scene(1);
    s.settle();
    const f = flake(s, 0);
    expect(s.hit(f.x + 15, f.y)).toBe(f);
    expect(s.hit(f.x + 60, f.y)).toBeNull();
    f.x = 2;
    expect(s.hit(s.layout.width - 3, f.y)).toBe(f);
    s.mine([ids[0]!]);
    expect(s.hit(f.x, f.y)).toBeNull();
  });

  it('says the same without movement', () => {
    const s = scene(12);
    for (let n = 0; n < 7; n++) s.setState(ids[n]!, 'snowstorm');
    s.mine([ids[10]!]);
    s.drop(ids[11]!);
    s.settle();
    expect(s.waiting()).toHaveLength(10);
    expect(s.flakes.size).toBe(10);
    expect(s.bonds()).toHaveLength(12);
    for (const f of s.flakes.values()) {
      expect(f.alpha).toBeGreaterThan(0.6);
      expect(f.y < s.layout.windEnd).toBe(f.phase === 'wind');
    }
  });

  it('fits 250 in either band on a phone, and keeps the newest', () => {
    const s = new SnowScene(3, 250);
    s.resize(360, 430);
    s.setWaiting(ids.map(txid => ({ txid, state: 'snowstorm' })));
    s.settle();
    expect(s.waiting()).toHaveLength(250);
    expect(s.flakes.has(ids[0]!)).toBe(true);
    expect(s.flakes.has(ids[299]!)).toBe(false);
    for (const f of s.flakes.values()) {
      expect(f.x).toBeGreaterThan(8);
      expect(f.x).toBeLessThan(352);
      expect(f.y).toBeGreaterThan(s.layout.windEnd + 26);
      expect(f.y).toBeLessThan(s.layout.stormEnd);
    }
  });

  it('draws larger amounts larger', () => {
    expect(sizeForAtoms().radius).toBe(6);
    expect(sizeForAtoms('1000000').radius).toBeLessThan(sizeForAtoms('5000000000').radius);
    expect(sizeForAtoms('100000000000')).toEqual({ radius: 13, whale: true });
  });
});
