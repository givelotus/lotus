import { ATOMS_PER_XPI } from './price-reference.js';
import { paymentTimestampMs } from './payment-time.js';
import { notifyWalletStateDirty } from './state-sync-bus.js';

export const NOTE_MAX_LENGTH = 240;
export const TAG_MAX_LENGTH = 32;
export const ANNOTATION_PRESET_TAGS = Object.freeze([
  'Income',
  'Expense',
  'Gift',
  'Transfer',
  'Business',
  'Mining',
]);

export const TX_CSV_HEADER =
  'date_utc,date_local,direction,amount_xpi,status,counterparty,tag,note,txid,reference_avu_per_xpi,value_avu,reference_avu_per_usd,reference_usd_per_xpi,value_usd';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const FORMULA_PREFIX_CHARS = new Set(['=', '+', '-', '@', '\t', '\r']);

export function paymentNotesStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-payment-notes:1:${checkpoint}` : '';
}

function replaceControlRunWithSpace(value) {
  let out = '';
  let inRun = false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) {
      if (!inRun) out += ' ';
      inRun = true;
    } else {
      out += ch;
      inRun = false;
    }
  }
  return out;
}

export function cleanNote(value) {
  return typeof value === 'string'
    ? replaceControlRunWithSpace(value).trim().slice(0, NOTE_MAX_LENGTH).trim()
    : '';
}

export function cleanTag(value) {
  return typeof value === 'string'
    ? replaceControlRunWithSpace(value).trim().slice(0, TAG_MAX_LENGTH).trim()
    : '';
}

function cleanPositiveRate(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function isValidTxid(txid) {
  return typeof txid === 'string' && /^[0-9a-f]{64}$/i.test(txid) && !FORBIDDEN_KEYS.has(txid.toLowerCase());
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function normalizeAnnotationEntry(raw) {
  if (typeof raw === 'string') {
    const note = cleanNote(raw);
    return note
      ? {
          note,
          tag: '',
          referenceAvuPerXpi: null,
          referenceAvuPerUsd: null,
          referenceUsdPerXpi: null,
          effectiveUsdPerXpi: null,
        }
      : null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const note = cleanNote(raw.note);
  const tag = cleanTag(raw.tag);
  const referenceAvuPerXpi = cleanPositiveRate(raw.referenceAvuPerXpi);
  const referenceAvuPerUsd = cleanPositiveRate(raw.referenceAvuPerUsd);
  const referenceUsdPerXpi = cleanPositiveRate(raw.referenceUsdPerXpi);
  const effectiveUsdPerXpi = (referenceAvuPerXpi !== null && referenceAvuPerUsd !== null)
    ? referenceAvuPerXpi / referenceAvuPerUsd
    : referenceUsdPerXpi;

  if (!note && !tag && referenceAvuPerXpi === null && referenceAvuPerUsd === null && referenceUsdPerXpi === null) {
    return null;
  }
  return {
    note,
    tag,
    referenceAvuPerXpi,
    referenceAvuPerUsd,
    referenceUsdPerXpi,
    effectiveUsdPerXpi,
  };
}

function serializeAnnotationEntry(entry) {
  const out = {};
  if (entry.note) out.note = entry.note;
  if (entry.tag) out.tag = entry.tag;
  if (entry.referenceAvuPerXpi !== null) out.referenceAvuPerXpi = entry.referenceAvuPerXpi;
  if (entry.referenceAvuPerUsd !== null) out.referenceAvuPerUsd = entry.referenceAvuPerUsd;
  if (entry.referenceUsdPerXpi !== null) out.referenceUsdPerXpi = entry.referenceUsdPerXpi;
  return out;
}

function readRawMap(checkpoint, storage) {
  const key = paymentNotesStorageKey(checkpoint);
  if (!key) return null;
  try {
    const store = resolveStorage(storage);
    if (!store) return null;
    const parsed = JSON.parse(store.getItem(key) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function getPaymentAnnotation(checkpoint, txid, storage) {
  if (!isValidTxid(txid)) return null;
  const map = readRawMap(checkpoint, storage);
  if (!map) return null;
  return normalizeAnnotationEntry(map[txid.toLowerCase()]);
}

export function getAllPaymentAnnotations(checkpoint, storage) {
  const map = readRawMap(checkpoint, storage);
  if (!map) return {};
  const result = {};
  for (const [txid, raw] of Object.entries(map)) {
    if (!isValidTxid(txid)) continue;
    const ann = normalizeAnnotationEntry(raw);
    if (ann) result[txid.toLowerCase()] = ann;
  }
  return result;
}

export function savePaymentAnnotation(checkpoint, txid, annotation, storage) {
  const key = paymentNotesStorageKey(checkpoint);
  if (!key || !isValidTxid(txid)) return false;
  try {
    const store = resolveStorage(storage);
    if (!store) return false;
    const rawMap = readRawMap(checkpoint, storage) || {};
    const normalized = normalizeAnnotationEntry(annotation);
    const id = txid.toLowerCase();
    if (normalized) rawMap[id] = serializeAnnotationEntry(normalized);
    else delete rawMap[id];
    if (Object.keys(rawMap).length) store.setItem(key, JSON.stringify(rawMap));
    else store.removeItem(key);
    if (storage === undefined) notifyWalletStateDirty();
    return true;
  } catch {
    return false;
  }
}

export function getPaymentNote(checkpoint, txid, storage) {
  return getPaymentAnnotation(checkpoint, txid, storage)?.note ?? '';
}

export function savePaymentNote(checkpoint, txid, value, storage) {
  const key = paymentNotesStorageKey(checkpoint);
  if (!key || !isValidTxid(txid)) return false;
  const existing = getPaymentAnnotation(checkpoint, txid, storage);
  return savePaymentAnnotation(
    checkpoint,
    txid,
    {
      note: value,
      tag: existing?.tag ?? '',
      referenceAvuPerXpi: existing?.referenceAvuPerXpi ?? null,
      referenceAvuPerUsd: existing?.referenceAvuPerUsd ?? null,
      referenceUsdPerXpi: existing?.referenceUsdPerXpi ?? null,
    },
    storage,
  );
}

/**
 * Neutralizes spreadsheet formula injection (CSV injection) and applies strict
 * RFC 4180 quoting/escaping for commas, quotes, and newlines.
 */
export function escapeCsvField(raw, { preventFormulaInjection = true } = {}) {
  let value = String(raw ?? '');
  if (preventFormulaInjection && value.length > 0 && FORMULA_PREFIX_CHARS.has(value[0])) {
    value = `'${value}`;
  }
  if (!/[",\n\r]/.test(value)) return value;
  return `"${value.replaceAll('"', '""')}"`;
}

function formatSignedDecimalXpi(atoms, direction) {
  const absAtoms = typeof atoms === 'bigint' ? (atoms < 0n ? -atoms : atoms) : 0n;
  const negative = typeof atoms === 'bigint' && atoms < 0n ? true : direction === 'sent' && absAtoms > 0n;
  const whole = absAtoms / ATOMS_PER_XPI;
  const frac = (absAtoms % ATOMS_PER_XPI).toString().padStart(6, '0').replace(/0+$/, '');
  const plain = frac ? `${whole}.${frac}` : whole.toString();
  if (absAtoms === 0n) return '0';
  return negative ? `-${plain}` : plain;
}

function formatReferenceRate(rate) {
  const fixed = rate.toFixed(8).replace(/0+$/, '');
  return fixed.endsWith('.') ? fixed.slice(0, -1) : fixed;
}

function formatLocalIso(ms) {
  const date = new Date(ms);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absOff = Math.abs(offsetMin);
  const offH = pad(Math.floor(absOff / 60));
  const offM = pad(absOff % 60);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    + `${sign}${offH}:${offM}`
  );
}

/**
 * Builds a tax-ready RFC 4180 CSV string with formula-injection protection and
 * AVU/USD basis columns (`reference_avu_per_xpi`, `value_avu`,
 * `reference_avu_per_usd`, `reference_usd_per_xpi`, `value_usd`).
 */
export function buildTransactionsCsv(records, { annotations = {}, notes = {}, contacts = {}, oracleRate = null, formatTxid = null } = {}) {
  const lines = [TX_CSV_HEADER];
  const list = Array.isArray(records) ? records : [];

  for (const record of list) {
    const txid = typeof record?.txid === 'string' ? record.txid.toLowerCase() : '';
    const tsMs = paymentTimestampMs(record);
    const utcIso = tsMs !== null ? new Date(tsMs).toISOString() : '';
    const localIso = tsMs !== null ? formatLocalIso(tsMs) : '';

    const isSent = record?.direction === 'sent';
    const direction = isSent ? 'out' : 'in';
    const rawAtoms = typeof record?.value === 'bigint' ? record.value : 0n;
    const absAtoms = rawAtoms < 0n ? -rawAtoms : rawAtoms;
    const signedAtoms = isSent ? -absAtoms : absAtoms;
    const amountXpi = formatSignedDecimalXpi(absAtoms, record?.direction);

    const status = record?.state === 'pending'
      ? record.txStatus ?? 'pending'
      : record?.maturing
        ? 'maturing'
        : 'confirmed';

    const recipient = typeof record?.recipient === 'string' ? record.recipient : '';
    const contactName = recipient && contacts ? (contacts[recipient.toLowerCase()] ?? '') : '';
    const counterparty = contactName || recipient;

    const rawAnn = (txid && annotations?.[txid]) || (record?.txid && annotations?.[record.txid]) || null;
    const ann = normalizeAnnotationEntry(rawAnn);
    const fallbackNote = cleanNote(
      (txid && notes?.[txid]) || (record?.txid && notes?.[record.txid]) || record?.note || '',
    );
    const tag = ann?.tag ?? '';
    const note = ann?.note || fallbackNote;

    const fallbackRate = oracleRate && oracleRate.xpiAvailable !== false ? oracleRate : null;
    const avuPerXpi = ann?.referenceAvuPerXpi ?? cleanPositiveRate(fallbackRate?.avuPerXpi);
    const avuPerUsd = ann?.referenceAvuPerUsd ?? cleanPositiveRate(oracleRate?.avuPerUsd);
    const usdPerXpi = (avuPerXpi !== null && avuPerUsd !== null)
      ? avuPerXpi / avuPerUsd
      : (ann?.effectiveUsdPerXpi ?? cleanPositiveRate(fallbackRate?.usdPerXpi));

    const signedXpi = Number(signedAtoms) / Number(ATOMS_PER_XPI);
    const refAvuPerXpiStr = avuPerXpi !== null ? formatReferenceRate(avuPerXpi) : '';
    const valueAvuStr = avuPerXpi !== null ? formatReferenceRate(signedXpi * avuPerXpi) : '';
    const refAvuPerUsdStr = avuPerUsd !== null ? formatReferenceRate(avuPerUsd) : '';
    const refUsdPerXpiStr = usdPerXpi !== null ? formatReferenceRate(usdPerXpi) : '';
    const valueUsdStr = usdPerXpi !== null ? (signedXpi * usdPerXpi).toFixed(2) : '';

    const row = [
      escapeCsvField(utcIso, { preventFormulaInjection: false }),
      escapeCsvField(localIso, { preventFormulaInjection: false }),
      escapeCsvField(direction, { preventFormulaInjection: false }),
      escapeCsvField(amountXpi, { preventFormulaInjection: false }),
      escapeCsvField(status, { preventFormulaInjection: false }),
      escapeCsvField(counterparty),
      escapeCsvField(tag),
      escapeCsvField(note),
      escapeCsvField(formatTxid ? formatTxid(record?.txid ?? '') : (record?.txid ?? ''), { preventFormulaInjection: false }),
      escapeCsvField(refAvuPerXpiStr, { preventFormulaInjection: false }),
      escapeCsvField(valueAvuStr, { preventFormulaInjection: false }),
      escapeCsvField(refAvuPerUsdStr, { preventFormulaInjection: false }),
      escapeCsvField(refUsdPerXpiStr, { preventFormulaInjection: false }),
      escapeCsvField(valueUsdStr, { preventFormulaInjection: false }),
    ].join(',');
    lines.push(row);
  }

  return `${lines.join('\r\n')}\r\n`;
}

export function defaultTransactionsCsvFilename(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  return `vase-transactions-${stamp}.csv`;
}

/**
 * Triggers a browser download of the generated RFC 4180 Tax CSV.
 */
export function downloadTransactionsCsv(csv, { filename, documentRef, urlRef } = {}) {
  const doc = documentRef ?? globalThis.document;
  const urlApi = urlRef ?? globalThis.URL;
  if (!doc || !urlApi || typeof urlApi.createObjectURL !== 'function') return false;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const href = urlApi.createObjectURL(blob);
  const link = doc.createElement('a');
  link.href = href;
  link.download = filename || defaultTransactionsCsvFilename();
  link.style.display = 'none';
  doc.body?.appendChild(link);
  link.click();
  link.remove?.();
  if (typeof urlApi.revokeObjectURL === 'function') {
    urlApi.revokeObjectURL(href);
  }
  return true;
}
