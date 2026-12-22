// Encrypted local customer contact & shipping profile for Vase Web checkout.
// Stored AES-256-GCM encrypted under a key derived from the unlocked wallet seed.
// Never stored in plaintext in localStorage, and never written on-chain.

export const CUSTOMER_INFO_FIELDS = Object.freeze([
  'name',
  'email',
  'phone',
  'shippingAddress',
]);

const STORAGE_VERSION = 1;
const KEY_INFO = 'lotus/vase/customer-profile/v1';
const SALT_PREFIX = 'vase-customer-profile-salt:v1:';
const AAD_PREFIX = 'vase-customer-profile:1:';
const STORAGE_PREFIX = 'vase-customer-profile:1:';
const MAX_ENVELOPE_LENGTH = 16384;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^[+\d()\s.-]{6,32}$/;
const countryPattern = /^[A-Z]{2}$/;

function storageKey(checkpoint) {
  if (typeof checkpoint !== 'string' || checkpoint.trim().length === 0) {
    throw new Error('Checkpoint is required for customer profile storage.');
  }
  return `${STORAGE_PREFIX}${checkpoint}`;
}

function toBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('Invalid encrypted customer profile encoding.');
  }
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function trimString(value, maxLen = 200) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export function normalizeShippingAddress(input) {
  if (!input || typeof input !== 'object') return undefined;
  const line1 = trimString(input.line1, 160);
  const line2 = trimString(input.line2, 160);
  const city = trimString(input.city, 100);
  const region = trimString(input.region, 100);
  const postalCode = trimString(input.postalCode, 32);
  const country = trimString(input.country, 4).toUpperCase();
  if (!line1 && !line2 && !city && !region && !postalCode && !country) {
    return undefined;
  }
  const normalized = { line1, city, postalCode, country };
  if (line2) normalized.line2 = line2;
  if (region) normalized.region = region;
  return normalized;
}

export function normalizeCustomerInfo(input) {
  if (!input || typeof input !== 'object') return {};
  const result = {};
  const name = trimString(input.name, 120);
  const email = trimString(input.email, 254);
  const phone = trimString(input.phone, 32);
  const shippingAddress = normalizeShippingAddress(input.shippingAddress);
  if (name) result.name = name;
  if (email) result.email = email;
  if (phone) result.phone = phone;
  if (shippingAddress) result.shippingAddress = shippingAddress;
  return result;
}

export function validateCustomerInfo(input, requiredFields = []) {
  const normalized = normalizeCustomerInfo(input);
  const errors = {};
  const required = new Set(
    Array.isArray(requiredFields)
      ? requiredFields.filter(field => CUSTOMER_INFO_FIELDS.includes(field))
      : [],
  );

  if (required.has('name') && !normalized.name) {
    errors.name = 'Enter your full name.';
  }

  if (normalized.email) {
    if (!emailPattern.test(normalized.email)) {
      errors.email = 'Enter a valid email address.';
    }
  } else if (required.has('email')) {
    errors.email = 'Enter your email address.';
  }

  if (normalized.phone) {
    if (!phonePattern.test(normalized.phone)) {
      errors.phone = 'Enter a valid phone number.';
    }
  } else if (required.has('phone')) {
    errors.phone = 'Enter your phone number.';
  }

  if (normalized.shippingAddress) {
    const addr = normalized.shippingAddress;
    if (!addr.line1) errors.shippingAddress = 'Enter a street address.';
    else if (!addr.city) errors.shippingAddress = 'Enter a city.';
    else if (!addr.postalCode) errors.shippingAddress = 'Enter a postal code.';
    else if (!countryPattern.test(addr.country)) {
      errors.shippingAddress = 'Enter a 2-letter country code (for example, US).';
    }
  } else if (required.has('shippingAddress')) {
    errors.shippingAddress = 'Enter a complete shipping address.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    normalized,
  };
}

export function pickRequestedCustomerInfo(profile, fields = []) {
  const normalized = normalizeCustomerInfo(profile);
  if (!Array.isArray(fields) || fields.length === 0) return {};
  const picked = {};
  for (const field of fields) {
    if (!CUSTOMER_INFO_FIELDS.includes(field)) continue;
    if (normalized[field] !== undefined) {
      picked[field] = field === 'shippingAddress'
        ? { ...normalized.shippingAddress }
        : normalized[field];
    }
  }
  return picked;
}

async function deriveProfileKey(seed, checkpoint) {
  if (!(seed instanceof Uint8Array) || seed.byteLength !== 32) {
    throw new Error('Unlocked 32-byte wallet seed is required.');
  }
  const baseKey = await crypto.subtle.importKey(
    'raw',
    seed,
    'HKDF',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(`${SALT_PREFIX}${checkpoint}`),
      info: encoder.encode(KEY_INFO),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptCustomerProfile(seed, checkpoint, profile) {
  const normalized = normalizeCustomerInfo(profile);
  const key = await deriveProfileKey(seed, checkpoint);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = encoder.encode(JSON.stringify(normalized));
  const aad = encoder.encode(`${AAD_PREFIX}${checkpoint}`);
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext),
  );
  return {
    version: STORAGE_VERSION,
    iv: toBase64(iv),
    ciphertext: toBase64(encrypted),
  };
}

export async function decryptCustomerProfile(seed, checkpoint, envelope) {
  if (!envelope || typeof envelope !== 'object' || envelope.version !== STORAGE_VERSION) {
    throw new Error('Invalid encrypted customer profile.');
  }
  const key = await deriveProfileKey(seed, checkpoint);
  const iv = fromBase64(envelope.iv);
  const ciphertext = fromBase64(envelope.ciphertext);
  if (iv.byteLength !== 12 || ciphertext.byteLength < 16) {
    throw new Error('Invalid encrypted customer profile.');
  }
  const aad = encoder.encode(`${AAD_PREFIX}${checkpoint}`);
  try {
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      key,
      ciphertext,
    );
    return normalizeCustomerInfo(JSON.parse(decoder.decode(decrypted)));
  } catch {
    throw new Error('Could not decrypt local customer profile.');
  }
}

export async function saveCustomerProfile(seed, checkpoint, profile, storage = globalThis.localStorage) {
  const key = storageKey(checkpoint);
  const envelope = await encryptCustomerProfile(seed, checkpoint, profile);
  const serialized = JSON.stringify(envelope);
  if (serialized.length > MAX_ENVELOPE_LENGTH) {
    throw new Error('Customer profile is too large to store.');
  }
  storage.setItem(key, serialized);
  return normalizeCustomerInfo(profile);
}

export async function loadCustomerProfile(seed, checkpoint, storage = globalThis.localStorage) {
  const key = storageKey(checkpoint);
  const raw = storage.getItem(key);
  if (raw === null) return null;
  if (typeof raw !== 'string' || raw.length > MAX_ENVELOPE_LENGTH) {
    throw new Error('Invalid encrypted customer profile.');
  }
  let envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    throw new Error('Invalid encrypted customer profile.');
  }
  return decryptCustomerProfile(seed, checkpoint, envelope);
}

export function clearCustomerProfile(checkpoint, storage = globalThis.localStorage) {
  storage.removeItem(storageKey(checkpoint));
}
