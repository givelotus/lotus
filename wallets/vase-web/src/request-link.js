import { formatAtomsInput, parseLiveAmount } from './live-amount.js';

export function splitBillAmount(total, people) {
  if (!Number.isSafeInteger(people) || people < 1 || people > 1000) throw new Error('Enter 1–1000 people.');
  const share = BigInt(parseLiveAmount(total)) / BigInt(people);
  if (share < 1n) throw new Error('The amount is too small to split between that many people.');
  return share;
}

export function createPaymentRequestLink(address, amount = '') {
  const cleanAddress = String(address ?? '').trim();
  if (!cleanAddress) throw new Error('A receiving address is required.');
  const params = new URLSearchParams();
  params.set('pay', cleanAddress);
  if (String(amount).trim()) params.set('amount', formatAtomsInput(parseLiveAmount(String(amount).trim())));
  return `#${params.toString()}`;
}
