/**
 * BLS12-381 for BLS_G1_MSM (0xf7) and BLS_PAIRING_CHECK (0xf8), as
 * docs/lotus/scripts.md defines them ("BLS12-381").
 *
 * Arithmetic is @noble/curves. Its decoder accepts encodings the opcodes
 * refuse (the point at infinity with the sign flag, a G2 coordinate not
 * below p), so the flags and coordinate ranges are checked here first, then
 * the point is decoded and checked to be on the curve and in the subgroup.
 */
import { bls12_381 as bls } from '@noble/curves/bls12-381';

export const BLS_G1_BYTES = 48;
export const BLS_G2_BYTES = 96;
export const BLS_SCALAR_BYTES = 32;
export const BLS_MSM_MAX_TERMS = 64;
export const BLS_PAIRING_MAX_PAIRS = 16;

const P = bls.fields.Fp.ORDER;
const R = bls.params.r;
type G1 = InstanceType<typeof bls.G1.ProjectivePoint>;
type G2 = InstanceType<typeof bls.G2.ProjectivePoint>;

export class BlsError extends Error {}

function bigEndian(data: Uint8Array, start: number, end: number, mask = 0xff): bigint {
  let value = 0n;
  for (let i = start; i < end; i++) value = (value << 8n) | BigInt(i === start ? data[i]! & mask : data[i]!);
  return value;
}

/** Flags and coordinate ranges; true when the encoding is the point at infinity. */
function checkEncoding(data: Uint8Array, size: number, what: string): boolean {
  if (data.length !== size) throw new BlsError(`${what} encoding`);
  const flags = data[0]! & 0xe0;
  if ((flags & 0x80) === 0) throw new BlsError(`${what} encoding`);
  if (flags & 0x40) {
    // Infinity has one encoding: c0, then zeros.
    if (flags !== 0xc0 || (data[0]! & 0x1f) !== 0 || data.some((b, i) => i > 0 && b !== 0)) throw new BlsError(`${what} encoding`);
    return true;
  }
  for (let start = 0; start < size; start += 48)
    if (bigEndian(data, start, start + 48, start === 0 ? 0x1f : 0xff) >= P) throw new BlsError(`${what} encoding`);
  return false;
}

export function decodeG1(data: Uint8Array, what = 'G1 point'): G1 | undefined {
  if (checkEncoding(data, BLS_G1_BYTES, what)) return undefined;
  try {
    const point = bls.G1.ProjectivePoint.fromHex(data);
    point.assertValidity();
    return point;
  } catch {
    throw new BlsError(`${what} encoding`);
  }
}

export function decodeG2(data: Uint8Array, what = 'G2 point'): G2 | undefined {
  if (checkEncoding(data, BLS_G2_BYTES, what)) return undefined;
  try {
    const point = bls.G2.ProjectivePoint.fromHex(data);
    point.assertValidity();
    return point;
  } catch {
    throw new BlsError(`${what} encoding`);
  }
}

/** A scalar: exactly 32 bytes, unsigned little-endian, below the group order r. */
export function decodeScalar(data: Uint8Array): bigint {
  if (data.length !== BLS_SCALAR_BYTES) throw new BlsError('BLS_G1_MSM scalar encoding');
  let value = 0n;
  for (let i = data.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(data[i]!);
  if (value >= R) throw new BlsError('BLS_G1_MSM scalar encoding');
  return value;
}

const INFINITY_G1 = (() => { const b = new Uint8Array(BLS_G1_BYTES); b[0] = 0xc0; return b; })();

/** Σ s_i·p_i over (point, scalar) terms, compressed; infinity is c0 then zeros. */
export function blsG1Msm(terms: readonly (readonly [Uint8Array, Uint8Array])[]): Uint8Array {
  const decoded = terms.map(([point, scalar]) => [decodeG1(point, 'BLS_G1_MSM point'), decodeScalar(scalar)] as const);
  let sum = bls.G1.ProjectivePoint.ZERO;
  for (const [point, scalar] of decoded)
    if (point && scalar !== 0n) sum = sum.add(point.multiply(scalar));
  return sum.equals(bls.G1.ProjectivePoint.ZERO) ? Uint8Array.from(INFINITY_G1) : sum.toRawBytes(true);
}

/** Whether Π e(g1_i, g2_i) is one; a pair with the point at infinity contributes one. */
export function blsPairingCheck(pairs: readonly (readonly [Uint8Array, Uint8Array])[]): boolean {
  const decoded = pairs.map(([g1, g2]) => [decodeG1(g1, 'BLS_PAIRING_CHECK G1 point'), decodeG2(g2, 'BLS_PAIRING_CHECK G2 point')] as const);
  const live = decoded.filter(([a, b]) => a && b).map(([g1, g2]) => ({ g1: g1!, g2: g2! }));
  if (live.length === 0) return true;
  return bls.fields.Fp12.eql(bls.pairingBatch(live), bls.fields.Fp12.ONE);
}
