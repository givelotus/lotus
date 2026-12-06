import test from 'node:test';
import assert from 'node:assert/strict';
import { validBranchQuery, MAX_NATIVE_BRANCH_ROOTS } from '../scripts/branch-query.mjs';

const ROOT_A = 'a'.repeat(64);
const ROOT_B = 'b'.repeat(64);

test('native branch query accepts include_burn boolean and bounded multi-root batches', () => {
  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A],
    page_size: '100',
    include_burn: true,
  })), true), true);

  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A, ROOT_B],
    page_size: '50',
    include_burn: false,
    cursor: 'opaque-cursor-token',
  })), true), true);

  const maxBatch = Array.from({ length: MAX_NATIVE_BRANCH_ROOTS }, (_, i) => i.toString(16).padStart(64, '0'));
  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: maxBatch,
    page_size: '100',
    include_burn: false,
  })), true), true);
});

test('branch query rejects non-boolean include_burn, oversized batches, unknown keys, and legacy include_burn', () => {
  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A],
    page_size: '100',
    include_burn: 'true',
  })), true), false);

  const overMax = Array.from({ length: MAX_NATIVE_BRANCH_ROOTS + 1 }, (_, i) => i.toString(16).padStart(64, '0'));
  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: overMax,
    page_size: '100',
  })), true), false);

  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A],
    page_size: '100',
    unexpected: 1,
  })), true), false);

  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A],
    page_size: 100,
    include_burn: true,
  })), false), false);

  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A, ROOT_B],
    page_size: 100,
  })), false), false);
});
