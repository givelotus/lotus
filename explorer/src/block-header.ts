// Difficulty from a header's compact target, for display. It must agree with
// the stats server's difficulty (compactTarget and the 0x1d00ffff reference
// target in stats/oracle_web.go); both are tested against the same vectors.

const REFERENCE_BITS = 0x1d00ffff;

function compactTarget(bits: number): bigint | null {
  if (!Number.isInteger(bits) || bits < 0 || bits > 0xffffffff) return null;
  const exponent = bits >>> 24;
  const mantissa = BigInt(bits & 0x007fffff);
  if (bits & 0x00800000 || mantissa === 0n) return null;
  return exponent <= 3 ? mantissa >> BigInt(8 * (3 - exponent)) : mantissa << BigInt(8 * (exponent - 3));
}

/** Difficulty for a header's `bits` as a decimal string with up to `places` fraction digits, or null. */
export function difficultyFromBits(bits: string, places = 6): string | null {
  if (!/^(0|[1-9][0-9]{0,9})$/.test(bits)) return null;
  const target = compactTarget(Number(bits));
  const reference = compactTarget(REFERENCE_BITS)!;
  if (target === null || target === 0n || target >= 1n << 256n) return null;
  const scale = 10n ** BigInt(places);
  const scaled = reference * scale / target;
  const whole = (scaled / scale).toString();
  const fraction = (scaled % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return fraction ? whole + '.' + fraction : whole;
}
