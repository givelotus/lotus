export const MAX_NATIVE_BRANCH_ROOTS = 64;
export const MAX_NATIVE_BRANCH_BODY_BYTES = 8_192;

const MAX_CURSOR_BYTES = 2_048;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

function readVarint(buf, offset) {
  let value = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    if (shift >= 35 || (shift === 28 && byte > 0x0f)) return null;
    value += (byte & 0x7f) * (2 ** shift);
    if ((byte & 0x80) === 0) return { value, offset: pos };
    shift += 7;
  }
  return null;
}

function validProtobufBranchQuery(body) {
  const buf = body instanceof Uint8Array ? body : new Uint8Array(body);
  if (buf.length === 0 || buf.length > MAX_NATIVE_BRANCH_BODY_BYTES) return false;
  let offset = 0;
  let anyBranchCount = 0;
  let hasPageSize = false;
  let hasCursor = false;
  let hasIncludeBurn = false;

  while (offset < buf.length) {
    const tag = readVarint(buf, offset);
    if (!tag) return false;
    offset = tag.offset;
    const fieldNumber = tag.value >>> 3;
    const wireType = tag.value & 0x07;

    if (fieldNumber === 1) {
      // repeated bytes any_branch = 1 (32-byte branch roots)
      if (wireType !== 2) return false;
      const len = readVarint(buf, offset);
      if (!len || len.value !== 32 || len.offset + 32 > buf.length) return false;
      offset = len.offset + 32;
      anyBranchCount += 1;
      if (anyBranchCount > MAX_NATIVE_BRANCH_ROOTS) return false;
    } else if (fieldNumber === 3) {
      // optional uint32 page_size = 3 (1..=100)
      if (wireType !== 0 || hasPageSize) return false;
      const val = readVarint(buf, offset);
      if (!val || val.value < 1 || val.value > 100) return false;
      offset = val.offset;
      hasPageSize = true;
    } else if (fieldNumber === 4) {
      // string cursor = 4 (<= 2048 bytes, valid UTF-8)
      if (wireType !== 2 || hasCursor) return false;
      const len = readVarint(buf, offset);
      if (!len || len.value > MAX_CURSOR_BYTES || len.offset + len.value > buf.length) return false;
      const slice = buf.subarray(len.offset, len.offset + len.value);
      try {
        utf8Decoder.decode(slice);
      } catch {
        return false;
      }
      offset = len.offset + len.value;
      hasCursor = true;
    } else if (fieldNumber === 5) {
      // optional bool include_burn = 5 (0 or 1)
      if (wireType !== 0 || hasIncludeBurn) return false;
      const val = readVarint(buf, offset);
      if (!val || (val.value !== 0 && val.value !== 1)) return false;
      offset = val.offset;
      hasIncludeBurn = true;
    } else {
      // Reject positions (field 2) and any unknown field or wire type.
      return false;
    }
  }

  return anyBranchCount >= 1 && anyBranchCount <= MAX_NATIVE_BRANCH_ROOTS;
}

function validJsonBranchRoot(root) {
  if (typeof root !== 'string') return false;
  if (/^[0-9a-f]{64}$/.test(root)) return true;
  // Proto3 JSON bytes (standard base64 for 32 bytes = 44 chars ending with '=')
  if (/^[A-Za-z0-9+/]{43}=$/.test(root)) {
    return Buffer.from(root, 'base64').length === 32;
  }
  return false;
}

function validJsonBranchQuery(body) {
  try {
    const query = JSON.parse(body.toString('utf8'));
    if (!query || typeof query !== 'object' || Array.isArray(query)) return false;
    const allowedKeys = ['any_branch', 'page_size', 'cursor', 'include_burn'];
    const validPageSize = query.page_size === undefined
      || (Number.isInteger(query.page_size) && query.page_size >= 1 && query.page_size <= 100)
      || (typeof query.page_size === 'string' && /^(?:[1-9][0-9]?|100)$/.test(query.page_size));
    return Object.keys(query).every((key) => allowedKeys.includes(key))
      && Array.isArray(query.any_branch)
      && query.any_branch.length >= 1
      && query.any_branch.length <= MAX_NATIVE_BRANCH_ROOTS
      && query.any_branch.every(validJsonBranchRoot)
      && validPageSize
      && (query.cursor === undefined || (typeof query.cursor === 'string' && query.cursor.length <= MAX_CURSOR_BYTES))
      && (query.include_burn === undefined || typeof query.include_burn === 'boolean');
  } catch {
    return false;
  }
}

export function validBranchQuery(body, contentType = 'application/x-protobuf') {
  if (contentType === 'application/x-protobuf') {
    return validProtobufBranchQuery(body);
  }
  if (contentType === 'application/json') {
    return validJsonBranchQuery(body);
  }
  return false;
}
