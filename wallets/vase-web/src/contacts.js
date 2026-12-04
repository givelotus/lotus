export const CONTACT_LABEL_MAX_LENGTH = 40;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function contactsStorageKey(checkpoint) {
  return typeof checkpoint === 'string' && checkpoint ? `vase-contacts:1:${checkpoint}` : '';
}

function normalizeAddress(address) {
  return typeof address === 'string' ? address.trim().toLowerCase() : '';
}

export function normalizeContactLabel(label) {
  if (typeof label !== 'string') return '';
  return label
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, CONTACT_LABEL_MAX_LENGTH)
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
    return true;
  } catch {
    return false;
  }
}

export function getContactsMap(checkpoint, storage) {
  return readContactMap(checkpoint, storage);
}

export function listContacts(checkpoint, storage) {
  const map = readContactMap(checkpoint, storage);
  return Object.entries(map)
    .map(([address, label]) => ({ address, label }))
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
  return writeContactMap(checkpoint, map, storage);
}
