import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearCustomerProfile,
  decryptCustomerProfile,
  encryptCustomerProfile,
  loadCustomerProfile,
  pickRequestedCustomerInfo,
  saveCustomerProfile,
  validateCustomerInfo,
} from '../src/customer-profile.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    dump: () => [...map.entries()],
  };
}

const seedA = new Uint8Array(32).fill(0x11);
const seedB = new Uint8Array(32).fill(0x22);
const checkpoint = 'aa'.repeat(32);

const sampleProfile = {
  name: 'Alice Nakamoto',
  email: 'alice@example.com',
  phone: '+1 555-0199',
  shippingAddress: {
    line1: '123 Lotus Way',
    line2: 'Suite 4B',
    city: 'Austin',
    region: 'TX',
    postalCode: '78701',
    country: 'us',
  },
};

test('saveCustomerProfile encrypts PII with AES-GCM and never writes plaintext to storage', async () => {
  const storage = memoryStorage();
  await saveCustomerProfile(seedA, checkpoint, sampleProfile, storage);

  const entries = storage.dump();
  assert.equal(entries.length, 1);
  const [, rawStored] = entries[0];
  assert.doesNotMatch(rawStored, /Alice/i);
  assert.doesNotMatch(rawStored, /alice@example\.com/i);
  assert.doesNotMatch(rawStored, /123 Lotus Way/i);
  assert.doesNotMatch(rawStored, /78701/);

  const loaded = await loadCustomerProfile(seedA, checkpoint, storage);
  assert.deepEqual(loaded, {
    name: 'Alice Nakamoto',
    email: 'alice@example.com',
    phone: '+1 555-0199',
    shippingAddress: {
      line1: '123 Lotus Way',
      line2: 'Suite 4B',
      city: 'Austin',
      region: 'TX',
      postalCode: '78701',
      country: 'US',
    },
  });
});

test('decryptCustomerProfile rejects wrong seed, wrong checkpoint, or tampered ciphertext', async () => {
  const envelope = await encryptCustomerProfile(seedA, checkpoint, sampleProfile);
  await assert.rejects(() => decryptCustomerProfile(seedB, checkpoint, envelope));
  await assert.rejects(() => decryptCustomerProfile(seedA, 'bb'.repeat(32), envelope));

  const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -4)}AAAA` };
  await assert.rejects(() => decryptCustomerProfile(seedA, checkpoint, tampered));
});

test('validateCustomerInfo enforces required fields and format checks', () => {
  const missingRequired = validateCustomerInfo({ name: 'Alice' }, ['name', 'email', 'shippingAddress']);
  assert.equal(missingRequired.valid, false);
  assert.ok(missingRequired.errors.email);
  assert.ok(missingRequired.errors.shippingAddress);

  const badFormat = validateCustomerInfo({
    email: 'not-an-email',
    phone: 'abc',
    shippingAddress: { line1: '1 Main', city: 'NYC', postalCode: '10001', country: 'USA' },
  });
  assert.equal(badFormat.valid, false);
  assert.ok(badFormat.errors.email);
  assert.ok(badFormat.errors.phone);
  assert.ok(badFormat.errors.shippingAddress);

  const valid = validateCustomerInfo(sampleProfile, ['name', 'email', 'phone', 'shippingAddress']);
  assert.equal(valid.valid, true);
  assert.equal(valid.normalized.shippingAddress.country, 'US');
});

test('pickRequestedCustomerInfo returns only the requested fields', () => {
  const picked = pickRequestedCustomerInfo(sampleProfile, ['name', 'email']);
  assert.deepEqual(picked, {
    name: 'Alice Nakamoto',
    email: 'alice@example.com',
  });
  assert.equal(picked.phone, undefined);
  assert.equal(picked.shippingAddress, undefined);
});

test('clearCustomerProfile removes encrypted record from storage', async () => {
  const storage = memoryStorage();
  await saveCustomerProfile(seedA, checkpoint, sampleProfile, storage);
  clearCustomerProfile(checkpoint, storage);
  assert.equal(await loadCustomerProfile(seedA, checkpoint, storage), null);
});
