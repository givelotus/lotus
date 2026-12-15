import { formatGroupedExactXpi } from './display-xpi.js';

function toBigIntOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return null;
}

/**
 * Formats a signed atom delta with explicit leading + or − (U+2212) sign.
 * @param {bigint} deltaAtoms
 */
export function formatSignedExactXpi(deltaAtoms) {
  const value = typeof deltaAtoms === 'bigint' ? deltaAtoms : BigInt(deltaAtoms);
  if (value === 0n) return '0 XPI';
  if (value > 0n) return `+${formatGroupedExactXpi(value)}`;
  return `\u2212${formatGroupedExactXpi(-value)}`;
}

/**
 * Computes Rabby-style pre-sign balance impact rows for Send, Gift Claim, and Gift Refund.
 *
 * @param {{
 *   kind: 'send' | 'gift-claim' | 'gift-refund',
 *   amountAtoms: bigint | number | string,
 *   feeAtoms?: bigint | number | string | null,
 * }} input
 */
export function computeBalanceDiff({ kind, amountAtoms, feeAtoms = null }) {
  const amount = toBigIntOrNull(amountAtoms);
  if (amount === null || amount < 0n) {
    throw new Error('amountAtoms must be a non-negative integer atom amount.');
  }
  const fee = toBigIntOrNull(feeAtoms);
  if (fee !== null && fee < 0n) {
    throw new Error('feeAtoms must be a non-negative integer atom amount.');
  }

  if (kind === 'send') {
    const primaryDelta = -amount;
    const feeDelta = fee !== null ? -fee : null;
    const netDelta = fee !== null ? -(amount + fee) : null;
    return {
      kind,
      heading: 'Balance impact before signing',
      rows: [
        {
          id: 'primary',
          label: 'You send',
          deltaAtoms: primaryDelta,
          formatted: formatSignedExactXpi(primaryDelta),
          tone: 'debit',
        },
        {
          id: 'fee',
          label: 'Network fee',
          deltaAtoms: feeDelta,
          formatted: feeDelta !== null ? formatSignedExactXpi(feeDelta) : 'Calculated before signing',
          tone: 'fee',
        },
      ],
      net: {
        label: 'Net balance change',
        deltaAtoms: netDelta,
        formatted: netDelta !== null ? formatSignedExactXpi(netDelta) : formatSignedExactXpi(primaryDelta),
        tone: 'negative',
      },
    };
  }

  if (kind === 'gift-claim' || kind === 'gift-refund') {
    const primaryDelta = amount;
    const feeDelta = fee !== null ? -fee : null;
    const netDelta = fee !== null ? amount - fee : null;
    const netTone = netDelta === null
      ? 'positive'
      : netDelta > 0n
        ? 'positive'
        : netDelta < 0n
          ? 'negative'
          : 'neutral';

    return {
      kind,
      heading: kind === 'gift-refund' ? 'Reclaim balance impact' : 'Claim balance impact',
      rows: [
        {
          id: 'primary',
          label: 'You receive',
          deltaAtoms: primaryDelta,
          formatted: formatSignedExactXpi(primaryDelta),
          tone: 'credit',
        },
        {
          id: 'fee',
          label: 'Network fee',
          deltaAtoms: feeDelta,
          formatted: feeDelta !== null ? formatSignedExactXpi(feeDelta) : 'Deducted at claim',
          tone: 'fee',
        },
      ],
      net: {
        label: 'Net balance change',
        deltaAtoms: netDelta,
        formatted: netDelta !== null ? formatSignedExactXpi(netDelta) : `${formatSignedExactXpi(primaryDelta)} (less fee)`,
        tone: netTone,
      },
    };
  }

  throw new Error(`Unsupported balance diff kind: ${String(kind)}`);
}
