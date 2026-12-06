import test from 'node:test';
import assert from 'node:assert/strict';
import { HISTORY_PAGE_SIZE, nextHistoryLimit, paginatePayments } from '../src/history-pagination.js';

const sample = count => Array.from({ length: count }, (_, index) => ({ txid: String(index).padStart(64, '0') }));

test('paginates payment history in 25-item pages without hiding exact page boundaries', () => {
  assert.equal(HISTORY_PAGE_SIZE, 25);

  const exact = paginatePayments(sample(25), HISTORY_PAGE_SIZE);
  assert.equal(exact.items.length, 25);
  assert.equal(exact.remaining, 0);
  assert.equal(exact.hasMore, false);

  const many = sample(60);
  const firstPage = paginatePayments(many, HISTORY_PAGE_SIZE);
  assert.equal(firstPage.items.length, 25);
  assert.equal(firstPage.remaining, 35);
  assert.equal(firstPage.hasMore, true);

  const secondLimit = nextHistoryLimit(HISTORY_PAGE_SIZE);
  assert.equal(secondLimit, 50);
  const secondPage = paginatePayments(many, secondLimit);
  assert.equal(secondPage.items.length, 50);
  assert.equal(secondPage.remaining, 10);
  assert.equal(secondPage.hasMore, true);

  const thirdLimit = nextHistoryLimit(secondLimit);
  assert.equal(thirdLimit, 75);
  const thirdPage = paginatePayments(many, thirdLimit);
  assert.equal(thirdPage.items.length, 60);
  assert.equal(thirdPage.remaining, 0);
  assert.equal(thirdPage.hasMore, false);
});

test('handles empty, undefined, and invalid limits safely', () => {
  assert.deepEqual(paginatePayments(undefined), { items: undefined, remaining: 0, hasMore: false });
  assert.deepEqual(paginatePayments([]), { items: [], remaining: 0, hasMore: false });
  assert.equal(paginatePayments(sample(30), 0).items.length, HISTORY_PAGE_SIZE);
  assert.equal(nextHistoryLimit(-5), HISTORY_PAGE_SIZE * 2);
});
