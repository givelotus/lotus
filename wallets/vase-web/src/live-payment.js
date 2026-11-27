import {
  LOTUS_V2_MAX_MONEY, LOTUS_V2_REGTEST, decodeLotusV2Address, encodeLotusV2Address,
} from '@frank/nakamoto/lotus-v2';

export function parseLiveRecipient(raw) {
  const decoded = decodeLotusV2Address(LOTUS_V2_REGTEST, raw.trim());
  if (!decoded.ok) throw new Error('Enter a valid Lotus V2 regtest address.');
  const { type, root, keyhash } = decoded.value;
  return encodeLotusV2Address(LOTUS_V2_REGTEST, type, type === 0 ? root : keyhash);
}

export function parseLiveAmount(raw) {
  const match = /^(\d{1,13})(?:\.(\d{1,6}))?$/.exec(raw.trim());
  if (!match) throw new Error('Enter an amount in XPI with up to six decimal places.');
  const [, whole, fraction = ''] = match;
  const amount = BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
  if (amount === 0n || amount > LOTUS_V2_MAX_MONEY) throw new Error('Enter a positive amount within the Lotus limit.');
  return amount;
}

export function paymentDetails(recipient, amountAtoms, feeAtoms) {
  return { recipient, amountAtoms, feeAtoms, totalAtoms: amountAtoms + feeAtoms };
}

export function receiptDetails(record) {
  return paymentDetails(record.recipient, record.value, record.fee);
}
