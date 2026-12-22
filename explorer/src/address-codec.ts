import { blake3 } from '@noble/hashes/blake3';
import { decodeTyped } from '../../wallets/node-pwa/src/lib/xpiaddr.js';

export type NodeHashOrder = 'native' | 'reverse-native';
export const DEFAULT_NODE_HASH_ORDER: NodeHashOrder = 'reverse-native';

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
    if (decoded.type !== 1) throw new Error('Type 1 required');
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
    const bytes = hashOrder === 'reverse-native' ? Uint8Array.from(digest).reverse() : digest;
    const root = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return { address: address.toLowerCase(), root };
  } catch {
    throw new Error('Enter a native wallet receiving address for this network.');
  }
}
