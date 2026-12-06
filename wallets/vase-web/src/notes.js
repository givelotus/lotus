const NOTE_MAX_LENGTH = 80;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function paymentNotesStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-payment-notes:1:${checkpoint}` : '';
}

function cleanNote(value) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, NOTE_MAX_LENGTH).trim()
    : '';
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function getPaymentNote(checkpoint, txid, storage) {
  const key = paymentNotesStorageKey(checkpoint);
  if (!key || typeof txid !== 'string' || !/^[0-9a-f]{64}$/i.test(txid) || FORBIDDEN_KEYS.has(txid.toLowerCase())) return '';
  try {
    const parsed = JSON.parse(resolveStorage(storage)?.getItem(key) || '{}');
    return cleanNote(parsed?.[txid.toLowerCase()]);
  } catch { return ''; }
}

export function savePaymentNote(checkpoint, txid, value, storage) {
  const key = paymentNotesStorageKey(checkpoint);
  if (!key || typeof txid !== 'string' || !/^[0-9a-f]{64}$/i.test(txid) || FORBIDDEN_KEYS.has(txid.toLowerCase())) return false;
  try {
    const store = resolveStorage(storage);
    if (!store) return false;
    const parsed = JSON.parse(store.getItem(key) || '{}');
    const notes = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    const note = cleanNote(value);
    if (note) notes[txid.toLowerCase()] = note;
    else delete notes[txid.toLowerCase()];
    if (Object.keys(notes).length) store.setItem(key, JSON.stringify(notes));
    else store.removeItem(key);
    return true;
  } catch { return false; }
}

export { NOTE_MAX_LENGTH };
