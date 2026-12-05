/** Small unsigned rational arithmetic for auditable energy estimates.
 * Values are reduced to avoid denominator growth across long histories.
 * Decimal serialization rounds once, half up, to significant digits without
 * exponent notation (including quantities much smaller than 10^-32).
 */
export interface Rational { n: bigint; d: bigint }
function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}
export function rational(n: bigint, d = 1n): Rational {
  if (n < 0n || d <= 0n) throw new Error('Invalid unsigned rational');
  const g = gcd(n, d);
  return {n: n / g, d: d / g};
}
export function parseDecimal(value: string | number): Rational {
  const s = String(value);
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(s) || s.length > 128) throw new Error('Invalid exact decimal');
  const [integer, fraction = ''] = s.split('.');
  return rational(BigInt(integer! + fraction), 10n ** BigInt(fraction.length));
}
export function add(a: Rational, b: Rational): Rational {
  return rational(a.n * b.d + b.n * a.d, a.d * b.d);
}
export function multiply(a: Rational, b: Rational): Rational {
  return rational(a.n * b.n, a.d * b.d);
}
export function divide(a: Rational, b: Rational): Rational {
  return rational(a.n * b.d, a.d * b.n);
}
export function decimalText(value: Rational, significant = 24): string {
  if (value.n === 0n) return '0';
  // Determine decimal exponent using exact integer comparisons.
  let exponent = value.n.toString().length - value.d.toString().length;
  const compare = exponent >= 0
    ? value.n < value.d * 10n ** BigInt(exponent)
    : value.n * 10n ** BigInt(-exponent) < value.d;
  if (compare) exponent--;
  const places = significant - 1 - exponent;
  if (places < 0) {
    const scale = 10n ** BigInt(-places);
    const unit = value.d * scale;
    const rounded = (2n * value.n + unit) / (2n * unit);
    return (rounded * scale).toString();
  }
  const scale = 10n ** BigInt(places);
  const rounded = (2n * value.n * scale + value.d) / (2n * value.d);
  if (!places) return rounded.toString();
  const digits = rounded.toString().padStart(places + 1, '0');
  const suffix = digits.slice(-places).replace(/0+$/, '');
  return digits.slice(0, -places) + (suffix ? '.' + suffix : '');
}
