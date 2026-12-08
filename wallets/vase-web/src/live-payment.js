import {
  LOTUS_V2_REGTEST, decodeLotusV2Address, encodeLotusV2Address,
} from '@frank/nakamoto/lotus-v2';
import { formatAtomsInput, parseLiveAmount } from './live-amount.js';
export { extractPaymentRequestHash } from './pay-request.js';
export { formatAtomsInput, parseLiveAmount };

export function parseLiveRecipient(raw, chain = LOTUS_V2_REGTEST) {
  const trimmed = raw.trim();
  const decoded = decodeLotusV2Address(chain, trimmed);
  if (!decoded.ok) throw new Error(`Enter a valid Lotus ${chain.network} address.`);
  if (decoded.value.type === 2) return trimmed.toLowerCase();
  const { type, root, keyhash } = decoded.value;
  return encodeLotusV2Address(chain, type, type === 0 ? root : keyhash);
}

export function validatePaymentRequest(request, chain = LOTUS_V2_REGTEST) {
  const recipient = parseLiveRecipient(request?.recipient ?? '', chain);
  const rawAmount = typeof request?.amount === 'string' ? request.amount.trim() : '';
  if (!rawAmount) {
    return { recipient, amount: '', amountAtoms: undefined };
  }
  const amountAtoms = parseLiveAmount(rawAmount);
  return { recipient, amount: formatAtomsInput(amountAtoms), amountAtoms };
}

export function paymentDetails(recipient, amountAtoms, feeAtoms) {
  return { recipient, amountAtoms, feeAtoms, totalAtoms: amountAtoms + feeAtoms };
}

export function receiptDetails(record) {
  if (record.valueKind === 'net-wallet-debit') return undefined;
  return paymentDetails(record.recipient, record.value, record.fee);
}
