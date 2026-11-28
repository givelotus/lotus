// Lotus V2 consensus C16a limits each native amount to 2^62 atoms.
const maxPaymentAtoms = 1n << 62n;

export function parseLiveAmount(raw) {
  const match = /^(\d{1,13})(?:\.(\d{1,6}))?$/.exec(raw.trim());
  if (!match) throw new Error('Enter an amount in XPI with up to six decimal places.');
  const [, whole, fraction = ''] = match;
  const amount = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  if (amount === 0n || amount > maxPaymentAtoms) throw new Error('Enter a positive amount within the Lotus limit.');
  return amount;
}
