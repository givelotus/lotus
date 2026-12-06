import { formatAtomsInput, parseLiveAmount } from './live-amount.js';

// A 32-byte, unpadded base64url token uses four data bits in its final character.
const receiptPath = /^\/r\/[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const addressText = /^[A-Za-z0-9]{1,90}$/;
const amountText = /^\d{1,13}(?:\.\d{1,6})?$/;

function readFields(query, allowed) {
  if (!query || query.length > 2048) throw new Error('Open the payment link again from checkout.');
  const fields = new Map();
  for (const field of query.split('&')) {
    const equals = field.indexOf('=');
    const key = field.slice(0, equals);
    if (equals < 1 || !allowed.includes(key) || fields.has(key)) throw new Error('Invalid payment link fields.');
    try {
      fields.set(key, decodeURIComponent(field.slice(equals + 1)));
    } catch {
      throw new Error('Invalid payment link encoding.');
    }
  }
  return fields;
}

function readPayment(recipient, amount) {
  if (!recipient || recipient !== recipient.trim() || !addressText.test(recipient)) {
    throw new Error('Enter a valid Lotus address.');
  }
  if (!amount || amount !== amount.trim() || !amountText.test(amount)) {
    throw new Error('Enter an amount in XPI with up to six decimal places.');
  }
  return { recipient, amount: formatAtomsInput(parseLiveAmount(amount)) };
}

function absoluteURL(raw) {
  try { return new URL(raw); } catch { return null; }
}

function permittedScheme(url) {
  return url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
}

export function paymentReturnOrigins(setting = '') {
  if (!setting) return new Set();
  return new Set(setting.split(',').map((entry) => {
    const origin = entry.trim();
    const url = absoluteURL(origin);
    if (!url || origin !== url.origin || !permittedScheme(url)) {
      throw new Error('Configure exact HTTPS payment return origins or literal localhost HTTP origins.');
    }
    return origin;
  }));
}

export function parseSendPaymentIntent(search, hasFragment, origins) {
  if (hasFragment || !search.startsWith('?')) throw new Error('Open the payment link again from checkout.');
  const fields = readFields(search.slice(1), ['to', 'amount', 'return']);
  const payment = readPayment(fields.get('to'), fields.get('amount'));
  let returnTo;
  if (fields.has('return')) {
    const raw = fields.get('return');
    const url = absoluteURL(raw);
    if (!url || !permittedScheme(url) || !origins.has(url.origin) || !receiptPath.test(url.pathname)
        || raw !== url.origin + url.pathname) {
      throw new Error('The receipt site in this payment link isn’t trusted. Open checkout again.');
    }
    returnTo = Object.freeze({ href: raw, origin: url.origin });
  }
  return Object.freeze({ ...payment, returnTo, source: 'intent' });
}

export function parseLotusPaymentUri(raw) {
  const uri = raw.trim();
  if (!/^lotus:/i.test(uri)) return null;
  const match = /^lotus:([A-Za-z0-9]{1,90})(?:\?([^#]+))?$/i.exec(uri);
  if (!match) throw new Error('Paste a valid Lotus address or payment link.');
  if (!match[2]) return { recipient: match[1], amount: '' };
  return readPayment(match[1], readFields(match[2], ['amount']).get('amount'));
}


const submittedReceiptKey = 'vase:last-submitted-checkout';
const transactionId = /^[0-9a-f]{64}$/;

export function rememberSubmittedReceipt(txid, storage) {
  if (!transactionId.test(txid)) return false;
  try {
    (storage ?? sessionStorage).setItem(submittedReceiptKey, txid);
    return true;
  } catch {
    return false;
  }
}

export function submittedReceipt(hash, storage) {
  const prefix = '#payments=';
  if (!hash.startsWith(prefix)) return null;
  const txid = hash.slice(prefix.length);
  if (!transactionId.test(txid)) return null;
  try {
    return (storage ?? sessionStorage).getItem(submittedReceiptKey) === txid ? txid : null;
  } catch {
    return null;
  }
}
