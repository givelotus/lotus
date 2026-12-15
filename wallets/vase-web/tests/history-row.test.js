import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { formatSecondaryAddress, resolveHistoryRowDisplay } from '../src/history-row.js';

const ALICE_ADDR = 'txpi1qexamplealice000000000000000000000000000000000000000000';
const BOB_ADDR = 'txpi1qexamplebob00000000000000000000000000000000000000000000';

test('resolveHistoryRowDisplay prioritizes saved contact name, @handle, and memo with secondary truncated address', () => {
  const row = resolveHistoryRowDisplay(
    {
      direction: 'sent',
      recipient: ALICE_ADDR,
      recipientHandle: 'alice',
    },
    {
      contacts: { [ALICE_ADDR]: 'Alice' },
      note: 'Dinner split',
    },
  );

  assert.equal(row.title, 'Alice');
  assert.equal(row.directionPrefix, 'To');
  assert.equal(row.secondaryHandle, '@alice');
  assert.equal(row.memo, 'Dinner split');
  assert.equal(row.avatarName, 'Alice');
  assert.equal(row.secondaryAddress, formatSecondaryAddress(ALICE_ADDR));
  assert.match(row.secondaryAddress, /^txpi1qexam\u2026000000$/);
});

test('resolveHistoryRowDisplay promotes @handle to primary title when contact is not saved', () => {
  const row = resolveHistoryRowDisplay(
    {
      direction: 'received',
      recipient: BOB_ADDR,
      senderHandle: '@bob',
      memo: 'Coffee reimbursement',
    },
    { contacts: {} },
  );

  assert.equal(row.title, '@bob');
  assert.equal(row.directionPrefix, 'From');
  assert.equal(row.secondaryHandle, '');
  assert.equal(row.avatarName, 'bob');
  assert.equal(row.memo, 'Coffee reimbursement');
  assert.equal(row.secondaryAddress, formatSecondaryAddress(BOB_ADDR));
});

test('resolveHistoryRowDisplay handles fallback labels for mining rewards, renewals, and unknown addresses', () => {
  const plainSent = resolveHistoryRowDisplay({ direction: 'sent', recipient: BOB_ADDR });
  assert.equal(plainSent.title, 'Sent');
  assert.equal(plainSent.directionPrefix, '');
  assert.equal(plainSent.secondaryAddress, formatSecondaryAddress(BOB_ADDR));

  const maturing = resolveHistoryRowDisplay({ direction: 'received', maturing: true });
  assert.equal(maturing.title, 'Mining reward');
  assert.equal(maturing.secondaryAddress, '');

  const renewal = resolveHistoryRowDisplay({ direction: 'sent', purpose: 'coin-renewal', recipient: BOB_ADDR });
  assert.equal(renewal.title, 'Refreshed your funds');
  assert.equal(renewal.secondaryAddress, '');
});

test('ActivityList.vue renders prioritized contact/handle, memo, and secondary address hooks', () => {
  const source = readFileSync(new URL('../src/ActivityList.vue', import.meta.url), 'utf8');
  assert.match(source, /resolveHistoryRowDisplay/);
  assert.match(source, /data-testid="history-row-title"/);
  assert.match(source, /data-testid="history-row-memo"/);
  assert.match(source, /data-testid="history-row-address"/);
});
