import { decrypt, encrypt } from '@metamask/browser-passworder';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { decodeRecoveryCode, decodeRecoveryShares } from './recovery-code.js';
import { Buffer } from 'buffer/';

// browser-passworder uses the Node Buffer API to encode the Web Crypto envelope.
globalThis.Buffer ??= Buffer;
const format = 'vase-regtest-key-backup/1';
const seedPattern = /^[0-9a-f]{64}$/;
const recordKey = checkpoint => `vase-vault:1:${checkpoint}`;
const legacyKey = checkpoint => `vase-regtest-disposable-seed:${checkpoint}`;

export function vaultStatus(checkpoint) {
  if (localStorage.getItem(recordKey(checkpoint)) !== null) return 'unlock';
  return localStorage.getItem(legacyKey(checkpoint)) === null ? 'create' : 'migrate';
}

// A public label for credential managers. It contains no address, account
// identity or wallet secret and stays local to this browser's vault.
export function vaultIdentifier(checkpoint) {
  const key = `vase-vault-id:1:${checkpoint}`;
  let identifier = localStorage.getItem(key);
  if (!/^[a-f0-9]{12}$/.test(identifier ?? '')) {
    identifier = bytesToHex(crypto.getRandomValues(new Uint8Array(6)));
    localStorage.setItem(key, identifier);
  }
  return `Vase wallet ${identifier.slice(0, 6)}-${identifier.slice(6)}`;
}

export function backup(checkpoint) {
  const sealed = localStorage.getItem(recordKey(checkpoint));
  if (!sealed) throw new Error('The encrypted wallet is unavailable.');
  return sealed;
}

export function archiveVault(checkpoint) {
  const activeKey = recordKey(checkpoint);
  const sealed = localStorage.getItem(activeKey);
  if (sealed === null) return null;
  let timestamp = Date.now();
  let archiveKey = `vase-vault-archived:1:${checkpoint}:${timestamp}`;
  while (localStorage.getItem(archiveKey) !== null) {
    timestamp += 1;
    archiveKey = `vase-vault-archived:1:${checkpoint}:${timestamp}`;
  }
  localStorage.setItem(archiveKey, sealed);
  if (localStorage.getItem(archiveKey) !== sealed) {
    throw new Error('Could not archive the encrypted wallet.');
  }
  localStorage.removeItem(activeKey);
  return archiveKey;
}

async function readSeed(sealed, password, checkpoint, mode) {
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

// Caller holds an exclusive Web Lock from opening through locking the wallet.
export async function openVault(checkpoint, password, mode, file) {
  const current = vaultStatus(checkpoint);
  const restoring = mode === 'restore' || mode === 'recover' || mode === 'recover-shares';
  if (current !== (restoring ? 'create' : mode)) {
    throw new Error('Wallet storage changed. Reload before continuing.');
  }
  const legacy = localStorage.getItem(legacyKey(checkpoint));
  let sealed;
  if (mode === 'create' || mode === 'migrate' || mode === 'recover' || mode === 'recover-shares') {
    if (password.length < 12) throw new Error('Use at least 12 characters.');
    if (legacy !== null && !seedPattern.test(legacy)) throw new Error('Existing wallet key is invalid.');
    const newSeed = mode === 'recover' ? decodeRecoveryCode(file, checkpoint)
      : mode === 'recover-shares' ? decodeRecoveryShares(file, checkpoint)
      : legacy === null ? crypto.getRandomValues(new Uint8Array(32)) : null;
    try {
      sealed = await encrypt(password, { format, checkpoint, seed: legacy ?? bytesToHex(newSeed) });
    } finally { newSeed?.fill(0); }
  } else {
    sealed = mode === 'restore' ? file : backup(checkpoint);
  }

  const seed = await readSeed(sealed, password, checkpoint, mode);
  try {
    if (legacy !== null && bytesToHex(seed) !== legacy) throw new Error('Existing key differs from the backup.');
    if (mode !== 'unlock') {
      localStorage.setItem(recordKey(checkpoint), sealed);
      if (backup(checkpoint) !== sealed) throw new Error('Could not save the encrypted wallet.');
    }
    if (legacy !== null) localStorage.removeItem(legacyKey(checkpoint));
    return seed;
  } catch (error) { seed.fill(0); throw error; }
}
