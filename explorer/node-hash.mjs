// Convert between raw digest bytes/hex and the active network's standalone hash
// text byte order ("reverse-native" or "native"). Binary Protobuf fields stay
// raw digest bytes on all nodes; standalone hashes in JSON, URLs, and text
// follow the network profile's rpc_genesis_byte_order (defaulting to
// "reverse-native" when unspecified).
export const DEFAULT_NODE_HASH_ORDER = 'reverse-native';

export function normalizeNodeHashOrder(order = DEFAULT_NODE_HASH_ORDER) {
  if (order === 'native' || order === 'reverse-native') return order;
  return undefined;
}

export function convertNodeHash(hash, order = DEFAULT_NODE_HASH_ORDER) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return undefined;
  const resolved = normalizeNodeHashOrder(order);
  if (resolved === 'native') return hash;
  if (resolved === 'reverse-native') return Buffer.from(hash, 'hex').reverse().toString('hex');
  return undefined;
}

export function formatHashBytes(bytes, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = normalizeNodeHashOrder(order);
  if (!resolved) throw new Error('Invalid node hash byte order: ' + String(order));
  if (!bytes || bytes.length === 0) return '';
  const buf = Buffer.from(bytes);
  if (resolved === 'reverse-native') buf.reverse();
  return buf.toString('hex');
}

export function parseHashBytes(hex, order = DEFAULT_NODE_HASH_ORDER) {
  const resolved = normalizeNodeHashOrder(order);
  if (!resolved) throw new Error('Invalid node hash byte order: ' + String(order));
  if (typeof hex !== 'string' || !/^[0-9a-f]{64}$/.test(hex)) {
    throw new Error('Invalid hex hash string');
  }
  const buf = Buffer.from(hex, 'hex');
  if (resolved === 'reverse-native') buf.reverse();
  return buf;
}
