import {
  LOTUS_V2_REGTEST, decodeLotusV2Address, encodeLotusV2Address,
} from '@givelotus/nakamoto/lotus-v2';
import { secp256k1 } from '@noble/curves/secp256k1';
import { formatAtomsInput, parseLiveAmount } from './live-amount.js';
export { buildShareablePaymentRequestUrl, extractPaymentRequestHash } from './pay-request.js';
export { decodePaymentCodeAddress } from './rapture-cbor.js';
export { formatAtomsInput, parseLiveAmount };

const CASHADDR_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const PAYMENT_CODE_PAYLOAD_SYMBOLS = 103;
const PAYMENT_CODE_BODY_SYMBOLS = 1 + PAYMENT_CODE_PAYLOAD_SYMBOLS + 8;
const PAYMENT_CODE_CHECKSUM_CONSTANTS = Object.freeze({
  xpi: 0xb70061479en,
  txpi: 0xadda0f1635n,
  rxpi: 0x8172b45d63n,
});
const POLYMOD_GENERATORS = [
  0x98f2bc8e61n,
  0x79b76d99e2n,
  0xf33e5fb3c4n,
  0xae2eabe2a8n,
  0x1e4f43e470n,
];

function polymod40(values) {
  let c = 1n;
  for (const d of values) {
    const c0 = c >> 35n;
    c = ((c & 0x07ffffffffn) << 5n) ^ BigInt(d);
    for (let i = 0; i < 5; i += 1) {
      if ((c0 >> BigInt(i)) & 1n) c ^= POLYMOD_GENERATORS[i];
    }
  }
  return c;
}

function isValidXOnlySecp256k1Key(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 32) return false;
  try {
    const compressed = new Uint8Array(33);
    compressed[0] = 2;
    compressed.set(bytes, 1);
    secp256k1.ProjectivePoint.fromHex(compressed);
    return true;
  } catch {
    return false;
  }
}

function isValidLotusPaymentCode(chain, input) {
  if (typeof input !== 'string') return false;
  if (input !== input.toLowerCase() && input !== input.toUpperCase()) return false;
  const text = input.toLowerCase();
  const split = text.lastIndexOf('1');
  if (split < 0) return false;
  const hrp = text.slice(0, split);
  if (hrp !== chain?.address?.hrp) return false;
  const checksumConstant = PAYMENT_CODE_CHECKSUM_CONSTANTS[hrp];
  if (checksumConstant === undefined) return false;
  const body = text.slice(split + 1);
  if (body.length !== PAYMENT_CODE_BODY_SYMBOLS) return false;
  const symbols = [...body].map((ch) => CASHADDR_CHARSET.indexOf(ch));
  if (symbols.some((s) => s < 0)) return false;
  if (polymod40(symbols) !== checksumConstant) return false;
  if (symbols[0] !== 2) return false;
  let p = 0n;
  for (const s of symbols.slice(1, 1 + PAYMENT_CODE_PAYLOAD_SYMBOLS)) {
    p = p * 32n + BigInt(s);
  }
  if ((p & 7n) !== 0n) return false;
  p >>= 3n;
  const payload = new Uint8Array(64);
  for (let i = 63; i >= 0; i -= 1) {
    payload[i] = Number(p & 255n);
    p >>= 8n;
  }
  return (
    isValidXOnlySecp256k1Key(payload.slice(0, 32))
    && isValidXOnlySecp256k1Key(payload.slice(32))
  );
}

export function parseLiveRecipient(raw, chain = LOTUS_V2_REGTEST) {
  const trimmed = raw.trim();
  if (isValidLotusPaymentCode(chain, trimmed)) return trimmed.toLowerCase();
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
