import {
  LOTUS_V2_REGTEST, decodeLotusV2Address, encodeLotusV2Address,
} from '@frank/nakamoto/lotus-v2';
export { parseLiveAmount } from './live-amount.js';

export function parseLiveRecipient(raw) {
  const decoded = decodeLotusV2Address(LOTUS_V2_REGTEST, raw.trim());
  if (!decoded.ok) throw new Error('Enter a valid Lotus V2 regtest address.');
  const { type, root, keyhash } = decoded.value;
  return encodeLotusV2Address(LOTUS_V2_REGTEST, type, type === 0 ? root : keyhash);
}

export function paymentDetails(recipient, amountAtoms, feeAtoms) {
  return { recipient, amountAtoms, feeAtoms, totalAtoms: amountAtoms + feeAtoms };
}

export function receiptDetails(record) {
  return paymentDetails(record.recipient, record.value, record.fee);
}
