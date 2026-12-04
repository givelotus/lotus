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
