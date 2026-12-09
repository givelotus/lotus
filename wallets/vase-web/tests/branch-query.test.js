import test from 'node:test';
import assert from 'node:assert/strict';
import { validBranchQuery, MAX_NATIVE_BRANCH_ROOTS } from '../scripts/branch-query.mjs';

const ROOT_A = 'a'.repeat(64);
const ROOT_B = 'b'.repeat(64);

function encodeVarint(n) {
  const bytes = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeField(fieldNumber, wireType, payload) {
  const tag = encodeVarint((fieldNumber << 3) | wireType);
  if (wireType === 0) return Buffer.concat([tag, encodeVarint(payload)]);
  return Buffer.concat([tag, encodeVarint(payload.length), payload]);
}

function encodeBranchQueryProto({ anyBranch = [], pageSize, cursor, includeBurn, extra = [] }) {
  const parts = [];
  for (const root of anyBranch) {
    const bytes = typeof root === 'string' ? Buffer.from(root, 'hex') : root;
    parts.push(encodeField(1, 2, bytes));
  }
  if (pageSize !== undefined) parts.push(encodeField(3, 0, pageSize));
  if (cursor !== undefined) parts.push(encodeField(4, 2, Buffer.from(cursor, 'utf8')));
  if (includeBurn !== undefined) parts.push(encodeField(5, 0, includeBurn ? 1 : 0));
  for (const chunk of extra) parts.push(chunk);
  return Buffer.concat(parts);
}

test('protobuf branch query accepts valid BranchQueryRequest with bounded multi-root batches', () => {
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: [ROOT_A],
    pageSize: 100,
    includeBurn: true,
  }), 'application/x-protobuf'), true);

  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: [ROOT_A, ROOT_B],
    pageSize: 50,
    cursor: 'opaque-cursor-token',
    includeBurn: false,
  }), 'application/x-protobuf'), true);

  // Omitted optional page_size is allowed (server default 25)
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: [ROOT_A],
  }), 'application/x-protobuf'), true);

  const maxBatch = Array.from({ length: MAX_NATIVE_BRANCH_ROOTS }, (_, i) => i.toString(16).padStart(64, '0'));
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: maxBatch,
    pageSize: 100,
    includeBurn: false,
  }), 'application/x-protobuf'), true);
});

test('protobuf branch query rejects empty, oversized, wrong-length root, positions, out-of-range page_size, and unknown fields', () => {
  // Empty body
  assert.equal(validBranchQuery(Buffer.alloc(0), 'application/x-protobuf'), false);

  // No any_branch roots
  assert.equal(validBranchQuery(encodeBranchQueryProto({ pageSize: 10 }), 'application/x-protobuf'), false);

  // Wrong root length (31 bytes)
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: [Buffer.alloc(31, 0xaa)],
    pageSize: 10,
  }), 'application/x-protobuf'), false);

  // Too many roots
  const overMax = Array.from({ length: MAX_NATIVE_BRANCH_ROOTS + 1 }, (_, i) => i.toString(16).padStart(64, '0'));
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: overMax,
    pageSize: 100,
  }), 'application/x-protobuf'), false);

  // page_size out of range
  assert.equal(validBranchQuery(encodeBranchQueryProto({ anyBranch: [ROOT_A], pageSize: 0 }), 'application/x-protobuf'), false);
  assert.equal(validBranchQuery(encodeBranchQueryProto({ anyBranch: [ROOT_A], pageSize: 101 }), 'application/x-protobuf'), false);

  // positions (field 2) rejected
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: [ROOT_A],
    extra: [encodeField(2, 2, Buffer.from([0x08, 0x00]))],
  }), 'application/x-protobuf'), false);

  // Unknown field 6 rejected
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: [ROOT_A],
    extra: [encodeField(6, 0, 1)],
  }), 'application/x-protobuf'), false);

  // Invalid bool value (2) for include_burn
  assert.equal(validBranchQuery(encodeBranchQueryProto({
    anyBranch: [ROOT_A],
    extra: [encodeField(5, 0, 2)],
  }), 'application/x-protobuf'), false);

  // Unsupported content type
  assert.equal(validBranchQuery(encodeBranchQueryProto({ anyBranch: [ROOT_A] }), 'text/plain'), false);
});

test('JSON branch query accepts Proto3 JSON base64 or hex roots and rejects invalid shapes', () => {
  const b64Root = Buffer.from(ROOT_A, 'hex').toString('base64');
  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [b64Root],
    page_size: 100,
    include_burn: true,
  })), 'application/json'), true);

  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A],
    page_size: '50',
    include_burn: false,
  })), 'application/json'), true);

  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A],
    page_size: 100,
    include_burn: 'true',
  })), 'application/json'), false);

  assert.equal(validBranchQuery(Buffer.from(JSON.stringify({
    any_branch: [ROOT_A],
    page_size: 100,
    unexpected: 1,
  })), 'application/json'), false);
});
