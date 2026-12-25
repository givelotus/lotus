import { blake3 } from '@noble/hashes/blake3';
import { decodeTyped, encodeTyped } from '../../wallets/node-pwa/src/lib/xpiaddr.js';

export type NodeHashOrder = 'native' | 'reverse-native';
export const DEFAULT_NODE_HASH_ORDER: NodeHashOrder = 'reverse-native';

/** Raw bytes as hex in the node's display order. */
function orderedHex(bytes: Uint8Array, hashOrder: NodeHashOrder): string {
  const shown = hashOrder === 'reverse-native' ? Uint8Array.from(bytes).reverse() : bytes;
  return Array.from(shown, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The type-0 address (`xpi1q…`) that names a branch root itself. */
export function rootAddress(root: string, hrp: string, hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER): string {
  if (!/^[0-9a-f]{64}$/.test(root)) throw new Error('Invalid branch root');
  const bytes = Uint8Array.from(root.match(/../g)!, byte => parseInt(byte, 16));
  return encodeTyped(hrp, hashOrder === 'reverse-native' ? bytes.reverse() : bytes, 0);
}

/**
 * Decodes an address to the branch root its payments lock to. Type 0 (`xpi1q…`)
 * carries the root; type 1 (`xpi1p…`) carries the key hash the root is made from.
 */
export function nativeAddress(
  value: string,
  hrp: string,
  resetBranch = false,
  hashOrder: NodeHashOrder = DEFAULT_NODE_HASH_ORDER,
): { address: string; root: string } {
  if (hashOrder !== 'native' && hashOrder !== 'reverse-native') {
    throw new Error('Unsupported node hash order: ' + String(hashOrder));
  }
  try {
    const address = value.trim();
    if (Array.from(address).some((ch) => (ch.codePointAt(0) ?? 0) > 0x7f)) throw new Error('Non-ASCII address');
    const decoded = decodeTyped(address, hrp);
    if (decoded.type === 0) return { address: address.toLowerCase(), root: orderedHex(decoded.payload, hashOrder) };
    const program = new Uint8Array(37);
    program.set([0x7a, 0xba, 0x20]);
    program.set(decoded.payload, 3);
    program.set([0x92, 0xbb], 35);
    const domain = new TextEncoder().encode(resetBranch ? 'Lotus/branch\0\0' : 'Lotus/v2/branch\0\0');
    const preimage = new Uint8Array(domain.length + 1 + program.length);
    preimage.set(domain);
    preimage[domain.length] = program.length;
    preimage.set(program, domain.length + 1);
    const digest = blake3(preimage);
    return { address: address.toLowerCase(), root: orderedHex(digest, hashOrder) };
  } catch {
    throw new Error('Enter a Lotus address for this network.');
  }
}
