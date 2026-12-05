// The encrypted seed envelope shared by the live wallet vault (vault.js) and the extension's own
// vault (extension/wallet/vault.js): @metamask/browser-passworder (Web Crypto PBKDF2 + AES-GCM)
// over `{ format, checkpoint, seed }`, bound to one Lotus test network's checkpoint.
import { decrypt, encrypt } from '@metamask/browser-passworder';
import { hexToBytes } from '@noble/hashes/utils';
import { Buffer } from 'buffer/index.js';

// browser-passworder uses the Node Buffer API to encode the Web Crypto envelope.
globalThis.Buffer ??= Buffer;
const format = 'vase-regtest-key-backup/1';
export const seedPattern = /^[0-9a-f]{64}$/;

/** Seal a 64-hex-character seed. */
export function sealSeed(password, checkpoint, seedHex) {
  return encrypt(password, { format, checkpoint, seed: seedHex });
}

export async function readSeed(sealed, password, checkpoint, mode) {
  if (typeof sealed !== 'string' || sealed.length > 8192) throw new Error('Invalid Vase backup.');
  let seed;
  try {
    const envelope = JSON.parse(sealed);
    if (envelope.keyMetadata?.algorithm !== 'PBKDF2'
        || envelope.keyMetadata.params?.iterations !== 900000) throw new Error();
    const payload = await decrypt(password, sealed);
    if (payload?.format !== format || typeof payload.seed !== 'string' || !seedPattern.test(payload.seed)) throw new Error();
    if (payload.checkpoint !== checkpoint) throw new Error('checkpoint');
    seed = hexToBytes(payload.seed);
  } catch (error) {
    if (error.message === 'checkpoint') throw new Error('This backup belongs to a different Lotus test network.');
    if (mode === 'unlock') throw new Error('Incorrect password. Try again.');
    throw new Error('Could not open the backup. Check your password and backup file.');
  }
  return seed;
}

