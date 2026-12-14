import { bytesToHex, LOTUS_MINING_ALGORITHM } from './mining-hashes.js';

export const DIRECT_NODE_RPC_HASH_ORDER = 'digest';
// Hosted pool gateways normalize replies before passing them to the browser.
const HOSTED_POOL_RPC_HASH_ORDER = 'reversed';

/** Encode a Lotus digest for an RPC hash argument or reply comparison.
 * @param {Uint8Array} digest
 * @param {string} algorithm Validated Lotus mining algorithm.
 * @param {'reversed' | 'digest'} [resetOrder]
 */
export function encodeLotusRpcHash(digest, algorithm, resetOrder = HOSTED_POOL_RPC_HASH_ORDER) {
  const order = algorithm === LOTUS_MINING_ALGORITHM ? resetOrder : 'reversed';
  return bytesToHex(order === 'digest' ? digest : digest.slice().reverse());
}
