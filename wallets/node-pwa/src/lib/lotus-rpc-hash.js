import { bytesToHex, LOTUS_MINING_ALGORITHM } from './mining-hashes.js';

const RESET_RPC_HASH_ORDER = 'reversed';

/** Encode a Lotus digest for an RPC hash argument or reply comparison.
 * @param {Uint8Array} digest
 * @param {string} algorithm Validated Lotus mining algorithm.
 * @param {'reversed' | 'digest'} [resetOrder]
 */
export function encodeLotusRpcHash(digest, algorithm, resetOrder = RESET_RPC_HASH_ORDER) {
  const order = algorithm === LOTUS_MINING_ALGORITHM ? resetOrder : 'reversed';
  return bytesToHex(order === 'digest' ? digest : digest.slice().reverse());
}
