import { notifyWalletStateDirty } from './state-sync-bus.js';

export const CONTACT_LABEL_MAX_LENGTH = 40;
export const CONTACT_NOTES_MAX_LENGTH = 500;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const LOTUS_ADDRESS_RE = /^(xpi|txpi|rxpi)1[023456789acdefghjklmnpqrstuvwxyz]{38,90}$/;
const BIP47_PAYMENT_CODE_RE = /^PM8T[1-9A-HJ-NP-Za-km-z]{108,116}$/;

export function contactsStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-contacts:1:${checkpoint}` : '';
}

export function contactNotesStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-contact-notes:1:${checkpoint}` : '';
}

function normalizeAddress(address) {
  return typeof address === 'string' ? address.trim().toLowerCase() : '';
}

function replaceAsciiControls(text, replacement, keepNewlineTab = false) {
  let out = '';
  let inControlRun = false;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isCtl = (code <= 0x1f || code === 0x7f) && !(keepNewlineTab && (code === 0x09 || code === 0x0a));
    if (isCtl) {
      if (!inControlRun && replacement) out += replacement;
      inControlRun = true;
    } else {
      out += ch;
      inControlRun = false;
    }
  }
  return out;
}

export function normalizeContactLabel(label) {
  if (typeof label !== 'string') return '';
  return replaceAsciiControls(label, ' ')
    .trim()
    .slice(0, CONTACT_LABEL_MAX_LENGTH)
    .trim();
}

export function normalizeContactNotes(notes) {
  if (typeof notes !== 'string') return '';
  return replaceAsciiControls(notes.replace(/\r\n?/g, '\n'), '', true)
    .trim()
    .slice(0, CONTACT_NOTES_MAX_LENGTH)
    .trim();
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readContactMap(checkpoint, storage) {
  const key = contactsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return Object.create(null);
  try {
    const raw = store.getItem(key);
    if (!raw) return Object.create(null);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Object.create(null);
    }
    const clean = Object.create(null);
    for (const [rawAddress, rawLabel] of Object.entries(parsed)) {
      const address = normalizeAddress(rawAddress);
      const label = normalizeContactLabel(rawLabel);
      if (!address || !label || FORBIDDEN_KEYS.has(address)) continue;
      clean[address] = label;
    }
    return clean;
  } catch {
    return Object.create(null);
  }
}

function writeContactMap(checkpoint, map, storage) {
  const key = contactsStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return false;
  try {
    const entries = Object.entries(map);
    if (entries.length === 0) {
      store.removeItem(key);
    } else {
      const plain = {};
      for (const [address, label] of entries) {
        if (!FORBIDDEN_KEYS.has(address)) plain[address] = label;
      }
      store.setItem(key, JSON.stringify(plain));
    }
    if (storage === undefined) notifyWalletStateDirty();
    return true;
  } catch {
    return false;
  }
}

function readNotesMap(checkpoint, storage) {
  const key = contactNotesStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return Object.create(null);
  try {
    const raw = store.getItem(key);
    if (!raw) return Object.create(null);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return Object.create(null);
    }
    const clean = Object.create(null);
    for (const [rawAddress, rawNotes] of Object.entries(parsed)) {
      const address = normalizeAddress(rawAddress);
      const notes = normalizeContactNotes(rawNotes);
      if (!address || !notes || FORBIDDEN_KEYS.has(address)) continue;
      clean[address] = notes;
    }
    return clean;
  } catch {
    return Object.create(null);
  }
}

function writeNotesMap(checkpoint, map, storage) {
  const key = contactNotesStorageKey(checkpoint);
  const store = resolveStorage(storage);
  if (!key || !store) return false;
  try {
    const entries = Object.entries(map);
    if (entries.length === 0) {
      store.removeItem(key);
    } else {
      const plain = {};
      for (const [address, notes] of entries) {
        if (!FORBIDDEN_KEYS.has(address)) plain[address] = notes;
      }
      store.setItem(key, JSON.stringify(plain));
    }
    if (storage === undefined) notifyWalletStateDirty();
    return true;
  } catch {
    return false;
  }
}

export function getContactsMap(checkpoint, storage) {
  return readContactMap(checkpoint, storage);
}

export function getContactNotes(checkpoint, address, storage) {
  const normalized = normalizeAddress(address);
  if (!normalized || FORBIDDEN_KEYS.has(normalized)) return '';
  const map = readNotesMap(checkpoint, storage);
  return map[normalized] ?? '';
}

export function saveContactNotes(checkpoint, address, notes, storage) {
  const normalized = normalizeAddress(address);
  if (!normalized || FORBIDDEN_KEYS.has(normalized) || !contactNotesStorageKey(checkpoint)) return '';
  const cleaned = normalizeContactNotes(notes);
  const map = readNotesMap(checkpoint, storage);
  if (!cleaned) {
    if (Object.prototype.hasOwnProperty.call(map, normalized)) {
      delete map[normalized];
      writeNotesMap(checkpoint, map, storage);
    }
    return '';
  }
  map[normalized] = cleaned;
  writeNotesMap(checkpoint, map, storage);
  return cleaned;
}

export function listContacts(checkpoint, storage) {
  const map = readContactMap(checkpoint, storage);
  const notesMap = readNotesMap(checkpoint, storage);
  return Object.entries(map)
    .map(([address, label]) => {
      const notes = notesMap[address];
      return notes ? { address, label, notes } : { address, label };
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
      || a.address.localeCompare(b.address));
}

export function getContactLabel(checkpoint, address, storage) {
  const normalized = normalizeAddress(address);
  if (!normalized || FORBIDDEN_KEYS.has(normalized)) return '';
  const map = readContactMap(checkpoint, storage);
  return map[normalized] ?? '';
}

export function saveContact(checkpoint, address, label, storage) {
  const normalized = normalizeAddress(address);
  if (!normalized || FORBIDDEN_KEYS.has(normalized) || !contactsStorageKey(checkpoint)) return '';
  const cleaned = normalizeContactLabel(label);
  const map = readContactMap(checkpoint, storage);
  if (!cleaned) {
    if (Object.prototype.hasOwnProperty.call(map, normalized)) {
      delete map[normalized];
      writeContactMap(checkpoint, map, storage);
    }
    return '';
  }
  map[normalized] = cleaned;
  writeContactMap(checkpoint, map, storage);
  return cleaned;
}

export function removeContact(checkpoint, address, storage) {
  const normalized = normalizeAddress(address);
  if (!normalized || FORBIDDEN_KEYS.has(normalized) || !contactsStorageKey(checkpoint)) return false;
  const map = readContactMap(checkpoint, storage);
  if (!Object.prototype.hasOwnProperty.call(map, normalized)) return false;
  delete map[normalized];
  const notesMap = readNotesMap(checkpoint, storage);
  if (Object.prototype.hasOwnProperty.call(notesMap, normalized)) {
    delete notesMap[normalized];
    writeNotesMap(checkpoint, notesMap, storage);
  }
  return writeContactMap(checkpoint, map, storage);
}

export function updateContact(checkpoint, oldAddress, newAddress, newLabel, storage, notes) {
  const normalizedOld = normalizeAddress(oldAddress);
  const normalizedNew = normalizeAddress(newAddress);
  const cleaned = normalizeContactLabel(newLabel);
  if (
    !normalizedNew
    || FORBIDDEN_KEYS.has(normalizedNew)
    || !cleaned
    || !contactsStorageKey(checkpoint)
  ) {
    return null;
  }
  const map = readContactMap(checkpoint, storage);
  const notesMap = readNotesMap(checkpoint, storage);
  const existingNote = normalizedOld && !FORBIDDEN_KEYS.has(normalizedOld) ? notesMap[normalizedOld] : '';
  if (
    normalizedOld
    && normalizedOld !== normalizedNew
    && !FORBIDDEN_KEYS.has(normalizedOld)
    && Object.prototype.hasOwnProperty.call(map, normalizedOld)
  ) {
    delete map[normalizedOld];
    if (Object.prototype.hasOwnProperty.call(notesMap, normalizedOld)) {
      delete notesMap[normalizedOld];
    }
  }
  map[normalizedNew] = cleaned;
  writeContactMap(checkpoint, map, storage);
  let savedNotes = '';
  if (notes !== undefined) {
    savedNotes = normalizeContactNotes(notes);
    if (savedNotes) notesMap[normalizedNew] = savedNotes;
    else delete notesMap[normalizedNew];
    writeNotesMap(checkpoint, notesMap, storage);
  } else if (existingNote) {
    savedNotes = existingNote;
    notesMap[normalizedNew] = existingNote;
    writeNotesMap(checkpoint, notesMap, storage);
  }
  return savedNotes
    ? { address: normalizedNew, label: cleaned, notes: savedNotes }
    : { address: normalizedNew, label: cleaned };
}

export function isPaymentCodeAddress(address) {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  if (BIP47_PAYMENT_CODE_RE.test(trimmed)) return true;
  const text = trimmed.toLowerCase();
  const split = text.lastIndexOf('1');
  if (split <= 0) return false;
  const hrp = text.slice(0, split);
  if (hrp !== 'xpi' && hrp !== 'txpi' && hrp !== 'rxpi') return false;
  const body = text.slice(split + 1);
  return body.length === 112 && body[0] === 'z';
}

export function detectContactAddressKind(address) {
  if (typeof address !== 'string') return null;
  const trimmed = address.trim();
  if (!trimmed) return null;
  if (isPaymentCodeAddress(trimmed)) return 'payment-code';
  if (LOTUS_ADDRESS_RE.test(trimmed.toLowerCase())) return 'address';
  return null;
}

export function contactInitials(label) {
  const cleaned = normalizeContactLabel(label);
  if (!cleaned) return '?';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return parts[0].slice(0, 2).toUpperCase();
}

export function truncateContactAddress(address, leading = 10, trailing = 8) {
  if (typeof address !== 'string') return '';
  const trimmed = address.trim();
  if (trimmed.length <= leading + trailing + 1) return trimmed;
  return `${trimmed.slice(0, leading)}…${trimmed.slice(-trailing)}`;
}

export function filterContacts(contacts, query) {
  if (!Array.isArray(contacts)) return [];
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!needle) return contacts;
  return contacts.filter((contact) => {
    const label = typeof contact?.label === 'string' ? contact.label.toLowerCase() : '';
    const address = typeof contact?.address === 'string' ? contact.address.toLowerCase() : '';
    const notes = typeof contact?.notes === 'string' ? contact.notes.toLowerCase() : '';
    return label.includes(needle) || address.includes(needle) || notes.includes(needle);
  });
}

export function suggestContactsForRecipient(contacts, rawInput, limit = 5) {
  if (!Array.isArray(contacts) || contacts.length === 0) return [];
  const needle = typeof rawInput === 'string' ? rawInput.trim().toLowerCase() : '';
  if (!needle) return [];
  if (contacts.some((c) => typeof c?.address === 'string' && c.address.toLowerCase() === needle)) {
    return [];
  }
  const scored = [];
  for (const contact of contacts) {
    const label = typeof contact?.label === 'string' ? contact.label.toLowerCase() : '';
    const address = typeof contact?.address === 'string' ? contact.address.toLowerCase() : '';
    let rank = 0;
    if (label.startsWith(needle)) rank = 1;
    else if (address.startsWith(needle)) rank = 2;
    else if (label.includes(needle)) rank = 3;
    else if (address.includes(needle)) rank = 4;
    if (rank > 0) scored.push({ contact, rank });
  }
  scored.sort((a, b) => a.rank - b.rank
    || a.contact.label.localeCompare(b.contact.label, undefined, { sensitivity: 'base' }));
  return scored.slice(0, Math.max(0, limit)).map((entry) => entry.contact);
}
