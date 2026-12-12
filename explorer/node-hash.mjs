// The core Chronik selector still uses reversed display hex. The native
// Explorer routes and protobuf fields already use digest hex.
export const coreChronikHashOrder = 'reverse-native';

// Convert in either direction between digest hex and a node's spelling of a
// hash. The protobuf fields themselves are already in digest order.
export function convertNodeHash(hash, order) {
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return undefined;
  if (order === 'native') return hash;
  if (order === 'reverse-native') return Buffer.from(hash, 'hex').reverse().toString('hex');
  return undefined;
}
