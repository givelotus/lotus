import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTACT_LABEL_MAX_LENGTH,
  contactInitials,
  contactsStorageKey,
  filterContacts,
  getContactLabel,
  getContactsMap,
  isPaymentCodeAddress,
  listContacts,
  removeContact,
  saveContact,
  suggestContactsForRecipient,
  truncateContactAddress,
  updateContact,
} from '../src/contacts.js';

function createMemoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
    _data: data,
  };
}

const CP_A = 'a'.repeat(64);
const CP_B = 'b'.repeat(64);
const ADDR_1 = 'txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest1';
const ADDR_2 = 'txpi1pqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqtest2';

test('saves, trims, clamps to 40 chars, and looks up case-insensitively', () => {
  const storage = createMemoryStorage();
  assert.equal(CONTACT_LABEL_MAX_LENGTH, 40);
  assert.equal(contactsStorageKey(CP_A), `vase-contacts:1:${CP_A}`);

  const saved = saveContact(CP_A, `  ${ADDR_1.toUpperCase()}  `, '   Mom\n  ', storage);
  assert.equal(saved, 'Mom');
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), 'Mom');
  assert.equal(getContactLabel(CP_A, ADDR_1.toUpperCase(), storage), 'Mom');

  const longLabel = '  ' + 'A'.repeat(55) + '  ';
  const clamped = saveContact(CP_A, ADDR_2, longLabel, storage);
  assert.equal(clamped.length, 40);
  assert.equal(clamped, 'A'.repeat(40));
  assert.equal(getContactLabel(CP_A, ADDR_2, storage), 'A'.repeat(40));

  assert.deepEqual(listContacts(CP_A, storage), [
    { address: ADDR_2, label: 'A'.repeat(40) },
    { address: ADDR_1, label: 'Mom' },
  ]);
});

test('blank label removes existing entry and cleans up empty storage key', () => {
  const storage = createMemoryStorage();
  saveContact(CP_A, ADDR_1, 'Coffee Shop', storage);
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), 'Coffee Shop');

  assert.equal(saveContact(CP_A, ADDR_1, '   \t\n ', storage), '');
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), '');
  assert.deepEqual(listContacts(CP_A, storage), []);
  assert.equal(storage.getItem(contactsStorageKey(CP_A)), null);
});

test('removeContact deletes only the targeted address', () => {
  const storage = createMemoryStorage();
  saveContact(CP_A, ADDR_1, 'Alice', storage);
  saveContact(CP_A, ADDR_2, 'Bob', storage);

  assert.equal(removeContact(CP_A, ADDR_1, storage), true);
  assert.equal(removeContact(CP_A, ADDR_1, storage), false);
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), '');
  assert.equal(getContactLabel(CP_A, ADDR_2, storage), 'Bob');

  assert.equal(removeContact(CP_A, ADDR_2, storage), true);
  assert.equal(storage.getItem(contactsStorageKey(CP_A)), null);
});

test('isolates contacts by checkpoint', () => {
  const storage = createMemoryStorage();
  saveContact(CP_A, ADDR_1, 'Testnet Mom', storage);
  saveContact(CP_B, ADDR_1, 'Regtest Mom', storage);

  assert.equal(getContactLabel(CP_A, ADDR_1, storage), 'Testnet Mom');
  assert.equal(getContactLabel(CP_B, ADDR_1, storage), 'Regtest Mom');

  removeContact(CP_A, ADDR_1, storage);
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), '');
  assert.equal(getContactLabel(CP_B, ADDR_1, storage), 'Regtest Mom');
});

test('resilient to corrupted storage and prototype-polluting keys', () => {
  const storage = createMemoryStorage();
  const key = contactsStorageKey(CP_A);

  storage.setItem(key, '{not valid json');
  assert.deepEqual(listContacts(CP_A, storage), []);
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), '');

  storage.setItem(key, JSON.stringify(['not', 'an', 'object']));
  assert.deepEqual(listContacts(CP_A, storage), []);

  storage.setItem(key, '{"__proto__":"evil","constructor":"bad","' + ADDR_1 + '":"  Valid  ","' + ADDR_2 + '":123}');
  const map = getContactsMap(CP_A, storage);
  assert.equal(Object.getPrototypeOf(map), null);
  assert.equal(map[ADDR_1], 'Valid');
  assert.equal(map[ADDR_2], undefined);
  assert.deepEqual(listContacts(CP_A, storage), [{ address: ADDR_1, label: 'Valid' }]);
});

test('handles restricted or throwing localStorage without crashing', () => {
  const brokenStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('SecurityError'); },
  };

  assert.deepEqual(listContacts(CP_A, brokenStorage), []);
  assert.equal(getContactLabel(CP_A, ADDR_1, brokenStorage), '');
  assert.equal(saveContact(CP_A, ADDR_1, 'Mom', brokenStorage), 'Mom');
  assert.equal(removeContact(CP_A, ADDR_1, brokenStorage), false);
});

test('updateContact renames or moves a contact address atomically', () => {
  const storage = createMemoryStorage();
  saveContact(CP_A, ADDR_1, 'Alice', storage);

  const renamed = updateContact(CP_A, ADDR_1, ADDR_1, '  Alice Smith  ', storage);
  assert.deepEqual(renamed, { address: ADDR_1, label: 'Alice Smith' });
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), 'Alice Smith');

  const moved = updateContact(CP_A, ADDR_1, ADDR_2, 'Alice New', storage);
  assert.deepEqual(moved, { address: ADDR_2, label: 'Alice New' });
  assert.equal(getContactLabel(CP_A, ADDR_1, storage), '');
  assert.equal(getContactLabel(CP_A, ADDR_2, storage), 'Alice New');

  assert.equal(updateContact(CP_A, ADDR_2, ADDR_2, '   ', storage), null);
  assert.equal(getContactLabel(CP_A, ADDR_2, storage), 'Alice New');
});

test('filterContacts filters by nickname or address case-insensitively', () => {
  const contacts = [
    { address: ADDR_1, label: 'Alice' },
    { address: ADDR_2, label: 'Coffee Shop' },
  ];

  assert.deepEqual(filterContacts(contacts, ''), contacts);
  assert.deepEqual(filterContacts(contacts, '  '), contacts);
  assert.deepEqual(filterContacts(contacts, 'cof'), [contacts[1]]);
  assert.deepEqual(filterContacts(contacts, 'ALICE'), [contacts[0]]);
  assert.deepEqual(filterContacts(contacts, 'TEST2'), [contacts[1]]);
  assert.deepEqual(filterContacts(contacts, 'nonexistent'), []);
});

test('suggestContactsForRecipient ranks prefix matches and hides on empty or exact address', () => {
  const contacts = [
    { address: ADDR_1, label: 'Coffee Shop' },
    { address: ADDR_2, label: 'Alice Coffee' },
  ];

  assert.deepEqual(suggestContactsForRecipient(contacts, ''), []);
  assert.deepEqual(suggestContactsForRecipient(contacts, '   '), []);
  assert.deepEqual(suggestContactsForRecipient(contacts, ADDR_1), []);
  assert.deepEqual(suggestContactsForRecipient(contacts, ADDR_1.toUpperCase()), []);

  // Prefix label match ('Coffee Shop') ranks ahead of substring match ('Alice Coffee')
  assert.deepEqual(suggestContactsForRecipient(contacts, 'coffee'), [contacts[0], contacts[1]]);
  assert.deepEqual(suggestContactsForRecipient(contacts, 'test2'), [contacts[1]]);
  assert.deepEqual(suggestContactsForRecipient(contacts, 'txpi1p', 1), [contacts[1]]);
});

test('identifies payment codes, generates initials, and truncates long addresses', () => {
  const fakePaymentCode = `txpi1z${'q'.repeat(111)}`;
  assert.equal(isPaymentCodeAddress(fakePaymentCode), true);
  assert.equal(isPaymentCodeAddress(ADDR_1), false);
  assert.equal(isPaymentCodeAddress('not-an-address'), false);

  assert.equal(contactInitials('Coffee Shop'), 'CS');
  assert.equal(contactInitials('Alice'), 'AL');
  assert.equal(contactInitials('   '), '?');

  assert.equal(truncateContactAddress('shortaddr'), 'shortaddr');
  assert.equal(truncateContactAddress(ADDR_1, 10, 8), `${ADDR_1.slice(0, 10)}…${ADDR_1.slice(-8)}`);
});
