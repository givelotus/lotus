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

export function updateContact(checkpoint, oldAddress, newAddress, newLabel, storage) {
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
  if (
    normalizedOld
    && normalizedOld !== normalizedNew
    && !FORBIDDEN_KEYS.has(normalizedOld)
    && Object.prototype.hasOwnProperty.call(map, normalizedOld)
  ) {
    delete map[normalizedOld];
  }
  map[normalizedNew] = cleaned;
  writeContactMap(checkpoint, map, storage);
  return { address: normalizedNew, label: cleaned };
}

export function isPaymentCodeAddress(address) {
  if (typeof address !== 'string') return false;
  const text = address.trim().toLowerCase();
  const split = text.lastIndexOf('1');
  if (split <= 0) return false;
  const hrp = text.slice(0, split);
  if (hrp !== 'xpi' && hrp !== 'txpi' && hrp !== 'rxpi') return false;
  const body = text.slice(split + 1);
  return body.length === 112 && body[0] === 'z';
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
    return label.includes(needle) || address.includes(needle);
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
