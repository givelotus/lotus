import { bytesToHex, LOTUS_MINING_ALGORITHM } from './mining-hashes.js';

export const DEFAULT_LOTUS_RPC_HASH_ORDER = 'reversed';
export const DIRECT_NODE_RPC_HASH_ORDER = DEFAULT_LOTUS_RPC_HASH_ORDER;

/** Resolve a Lotus RPC hash byte order from an explicit value or network profile.
 * Accepts `'reversed'`/`'reverse-native'` and `'digest'`/`'native'`, or a
 * profile/config object exposing `rpc_genesis_byte_order`, `rpcGenesisByteOrder`,
 * or `rpcHashOrder`. Defaults to `'reversed'`.
 * @param {string | Record<string, unknown> | null | undefined} [profileOrOrder]
 * @returns {'reversed' | 'digest'}
 */
export function lotusRpcHashOrder(profileOrOrder) {
  if (profileOrOrder === undefined || profileOrOrder === null) {
    return DEFAULT_LOTUS_RPC_HASH_ORDER;
  }
  if (typeof profileOrOrder === 'object') {
    const candidate = profileOrOrder.rpc_genesis_byte_order
      ?? profileOrOrder.rpcGenesisByteOrder
      ?? profileOrOrder.rpcHashOrder
      ?? profileOrOrder.network?.rpcGenesisByteOrder
      ?? profileOrOrder.network?.rpc_genesis_byte_order;
    return lotusRpcHashOrder(candidate);
  }
  if (profileOrOrder === 'reversed' || profileOrOrder === 'reverse-native') return 'reversed';
  if (profileOrOrder === 'digest' || profileOrOrder === 'native') return 'digest';
  throw new Error(`Unknown Lotus RPC hash order: ${String(profileOrOrder)}.`);
}

/** Encode a Lotus digest for an RPC hash argument or reply comparison.
 * @param {Uint8Array} digest
 * @param {string} algorithm Validated Lotus mining algorithm.
 * @param {'reversed' | 'digest' | 'reverse-native' | 'native' | Record<string, unknown>} [resetOrder]
 */
export function encodeLotusRpcHash(digest, algorithm, resetOrder = DEFAULT_LOTUS_RPC_HASH_ORDER) {
  const order = algorithm === LOTUS_MINING_ALGORITHM ? lotusRpcHashOrder(resetOrder) : 'reversed';
  return bytesToHex(order === 'digest' ? digest : digest.slice().reverse());
}
