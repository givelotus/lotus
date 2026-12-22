export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randNormal(rng: () => number, mean = 0, std = 1): number {
  const u1 = Math.max(1e-12, 1 - rng());
  const u2 = rng();
  const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return mean + z0 * std;
}

export function giniCoefficient(values: number[]): number {
  const n = values.length;
  if (n === 0) {
    return 0;
  }

  // Clamp negative net worth to 0 so net debtors represent 0% of positive net wealth.
  const sorted = values.map((v) => (v > 0 ? v : 0)).sort((a, b) => a - b);
  let total = 0;
  let weightedSum = 0;
  for (let i = 0; i < n; i += 1) {
    const val = sorted[i];
    total += val;
    weightedSum += (i + 1) * val;
  }

  if (total <= 0) {
    return 0;
  }

  const gini = (2 * weightedSum) / (n * total) - (n + 1) / n;
  return Math.max(0, Math.min(1, gini));
}

export function lorenzCurve(
  values: number[],
  points = 20,
): Array<{ p: number; w: number }> {
  const segments = Math.max(1, Math.floor(points));
  const n = values.length;
  if (n === 0) {
    return Array.from({ length: segments + 1 }, (_, idx) => {
      const p = idx / segments;
      return { p, w: p };
    });
  }

  const sorted = values.map((v) => (v > 0 ? v : 0)).sort((a, b) => a - b);
  const cumulative = new Array<number>(n + 1);
  cumulative[0] = 0;
  for (let i = 0; i < n; i += 1) {
    cumulative[i + 1] = cumulative[i] + sorted[i];
  }

  const total = cumulative[n];
  if (total <= 0) {
    return Array.from({ length: segments + 1 }, (_, idx) => {
      const p = idx / segments;
      return { p, w: p };
    });
  }

  const curve: Array<{ p: number; w: number }> = [];
  for (let idx = 0; idx <= segments; idx += 1) {
    const p = idx / segments;
    const pos = p * n;
    const lo = Math.floor(pos);
    const hi = Math.min(n, Math.ceil(pos));
    const frac = pos - lo;
    const cumVal = cumulative[lo] + frac * (cumulative[hi] - cumulative[lo]);
    curve.push({
      p,
      w: Math.max(0, Math.min(1, cumVal / total)),
    });
  }
  return curve;
}
