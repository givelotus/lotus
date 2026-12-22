// Template ownership stays in the daemon. The browser changes only the nonce
// in an otherwise byte-identical serialized candidate block.
import { validateMiningDescriptor } from './chainconfig.js';
import { encodeLotusRpcHash } from './lotus-rpc-hash.js';
import { bytesToHex, hexToBytes, setHeaderNonce, sha256d, v2BlockHash, meetsTarget } from './mining-hashes.js';

export const MAX_BROWSER_BLOCK_BYTES = 32 * 1024 * 1024;
function bytes(hex, count, label) {
  if (typeof hex !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(hex) || (count !== null && hex.length !== count * 2)) throw new Error(`Invalid ${label} from node.`);
  return hexToBytes(hex);
}
export function compactTarget(bits) {
  const exponent = bits >>> 24;
  const mantissa = bits & 0x7fffff;
  if ((bits & 0x800000) || !mantissa) throw new Error('Invalid compact mining target.');
  let value = BigInt(mantissa);
  value = exponent <= 3 ? value >> BigInt(8 * (3 - exponent)) : value << BigInt(8 * (exponent - 3));
  if (value <= 0n || value >= 1n << 256n) throw new Error('Mining target out of range.');
  return hexToBytes(value.toString(16).padStart(64, '0')).reverse();
}

function realTimeMiningTarget(consensusTarget, rtt) {
  if (rtt === undefined) return consensusTarget;
  const compact = rtt?.nexttarget;
  if (typeof compact !== 'string' || !/^[0-9a-f]{8}$/.test(compact)) {
    throw new Error('The node returned an invalid real-time mining target.');
  }
  const target = compactTarget(Number.parseInt(compact, 16));
  return meetsTarget(target, consensusTarget) ? target : consensusTarget;
}

export function decodeMiningWork(raw, descriptor, expectedParent, rpcHashOrder) {
  const pow = validateMiningDescriptor(descriptor);
  if (typeof raw?.blockhex !== 'string' || raw.blockhex.length > MAX_BROWSER_BLOCK_BYTES * 2) throw new Error('Block candidate exceeds the browser mining size limit.');
  const block = bytes(raw.blockhex, null, 'block candidate');
  if (block.length <= pow.headerbytes) throw new Error('Incomplete block candidate.');
  const header = block.slice(0, pow.headerbytes);
  const parent = pow.algorithm === 'sha256d'
    ? bytesToHex(header.slice(4, 36).reverse())
    : encodeLotusRpcHash(header.subarray(0, 32), pow.algorithm, rpcHashOrder);
  if (!/^[0-9a-f]{64}$/i.test(expectedParent) || parent !== expectedParent.toLowerCase()) throw new Error('Mining template changed parent; retry.');
  const bitsOffset = pow.algorithm === 'sha256d' ? 72 : 32;
  const fields = new DataView(header.buffer);
  const bits = fields.getUint32(bitsOffset, true);
  const height = pow.chainid ? fields.getBigUint64(62, true) : undefined;
  const target = bytes(raw.target, 32, 'mining target').reverse();
  if (bytesToHex(target) !== bytesToHex(compactTarget(bits))) throw new Error('Mining target differs from candidate header.');
  const miningTarget = pow.chainid ? realTimeMiningTarget(target, raw.rtt) : target;
  return { descriptor: pow, header, target, miningTarget, block, parent, height,
    chainid: pow.chainid ? hexToBytes(pow.chainid) : undefined };
}

/** The stricter target for this candidate, or null if the tip changed. */
export function currentMiningTarget(work, template) {
  if (template?.chainid !== work.descriptor.chainid ||
      typeof template.previousblockhash !== 'string' || !/^[0-9a-f]{64}$/.test(template.previousblockhash)) {
    throw new Error('The mining target could not be verified against this network.');
  }
  if (template.previousblockhash !== work.parent) return null;
  return realTimeMiningTarget(work.target, template.rtt);
}

export function validateCandidate(work, nonce) {
  const maxNonce = (1n << BigInt(work.descriptor.noncebytes * 8)) - 1n;
  if (typeof nonce !== 'bigint' || nonce < 0n || nonce > maxNonce) throw new Error('GPU returned an invalid nonce.');
  const header = setHeaderNonce(work.header, nonce);
  const { algorithm } = work.descriptor;
  const digest = algorithm === 'sha256d' ? sha256d(header) : v2BlockHash(header, work.chainid, algorithm);
  if (!meetsTarget(digest, work.target)) throw new Error('GPU candidate failed CPU proof-of-work verification.');
  const block = work.block.slice();
  block.set(header);
  return { blockhex: bytesToHex(block), digest, header };
}
