import { formatAtomsInput } from './live-amount.js';

export const SHORT_PAYMENT_LINK_ORIGIN = 'https://xpi.cash';

/**
 * Parse a shareable `#pay=<address>&amount=<xpi>` hash fragment.
 * Explicitly ignores any URL-supplied `label`, `memo`, or other untrusted
 * parameters to prevent phishing injection in payment review UI.
 */
export function extractPaymentRequestHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#pay=')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const recipient = (params.get('pay') ?? '').trim();
  if (!recipient) return null;
  const amount = (params.get('amount') ?? '').trim();
  return { recipient, amount };
}

/**
 * Builds a shareable fallback payment request link (`https://xpi.cash/s?to=...`)
 * for contacts that only have a plain one-time `xpi1...` address.
 */
export function buildShareablePaymentRequestUrl({
  to,
  amountAtoms = 0n,
  asset = '',
  memo = '',
  walletOrigin = SHORT_PAYMENT_LINK_ORIGIN,
}) {
  const cleanTo = typeof to === 'string' ? to.trim() : '';
  if (!cleanTo) {
    throw new Error('Destination address must not be empty');
  }
  const cleanOrigin = (typeof walletOrigin === 'string' && walletOrigin.trim()
    ? walletOrigin.trim()
    : SHORT_PAYMENT_LINK_ORIGIN).replace(/\/+$/, '');
  const path = cleanOrigin === SHORT_PAYMENT_LINK_ORIGIN ? '/s' : '/send';
  const url = new URL(`${cleanOrigin}${path}`);
  url.searchParams.set('to', cleanTo);
  const atoms = typeof amountAtoms === 'bigint' ? amountAtoms : BigInt(amountAtoms || 0);
  const cleanAsset = typeof asset === 'string' ? asset.trim() : '';
  if (cleanAsset) {
    url.searchParams.set('asset', cleanAsset);
    if (atoms > 0n) {
      url.searchParams.set('amountAtoms', atoms.toString());
    }
  } else if (atoms > 0n) {
    url.searchParams.set('amount', formatAtomsInput(atoms));
  }
  const cleanMemo = typeof memo === 'string' ? memo.trim() : '';
  if (cleanMemo) {
    url.searchParams.set('memo', cleanMemo);
  }
  return url.toString();
}
