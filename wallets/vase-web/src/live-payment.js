import {
  LOTUS_V2_REGTEST, decodeLotusV2Address, encodeLotusV2Address,
} from '@frank/nakamoto/lotus-v2';
export { parseLiveAmount } from './live-amount.js';

export function parseLiveRecipient(raw, chain = LOTUS_V2_REGTEST) {
  const decoded = decodeLotusV2Address(chain, raw.trim());
  if (!decoded.ok) throw new Error(`Enter a valid Lotus V2 ${chain.network} address.`);
  const { type, root, keyhash } = decoded.value;
  return encodeLotusV2Address(chain, type, type === 0 ? root : keyhash);
}

export function paymentDetails(recipient, amountAtoms, feeAtoms) {
  return { recipient, amountAtoms, feeAtoms, totalAtoms: amountAtoms + feeAtoms };
}

export function receiptDetails(record) {
  if (record.valueKind === 'net-wallet-debit') return undefined;
  return paymentDetails(record.recipient, record.value, record.fee);
}
