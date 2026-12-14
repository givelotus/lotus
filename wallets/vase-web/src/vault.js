import { decrypt, encrypt } from '@metamask/browser-passworder';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { decodeRecoveryCode } from './recovery-code.js';
import { previousTestnetCheckpoints, resetTestnetBackupMessage } from './account-backup-network.js';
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

async function readSeed(sealed, password, checkpoint, mode, chainId) {
  if (typeof sealed !== 'string' || sealed.length > 8192) throw new Error('Invalid Vase backup.');
  let seed;
  let backupCheckpoint;
  try {
    const envelope = JSON.parse(sealed);
    if (envelope.keyMetadata?.algorithm !== 'PBKDF2'
        || envelope.keyMetadata.params?.iterations !== 900000) throw new Error();
    const payload = await decrypt(password, sealed);
    if (payload?.format !== format || typeof payload.seed !== 'string' || !seedPattern.test(payload.seed)) throw new Error();
    backupCheckpoint = payload.checkpoint;
    if (backupCheckpoint !== checkpoint) throw new Error('checkpoint');
    seed = hexToBytes(payload.seed);
  } catch (error) {
    if (error.message === 'checkpoint') {
      throw new Error(previousTestnetCheckpoints(chainId).includes(backupCheckpoint)
        ? resetTestnetBackupMessage : 'This backup belongs to a different Lotus test network.');
    }
    if (mode === 'unlock') throw new Error('Incorrect password. Try again.');
    throw new Error('Could not open the backup. Check your password and backup file.');
  }
  return seed;
}

// Caller holds an exclusive Web Lock from opening through locking the wallet.
export async function openVault(checkpoint, password, mode, file, { chainId } = {}) {
  const current = vaultStatus(checkpoint);
  const restoring = mode === 'restore' || mode === 'recover';
  if (current !== (restoring ? 'create' : mode)) {
    throw new Error('Wallet storage changed. Reload before continuing.');
  }
  const legacy = localStorage.getItem(legacyKey(checkpoint));
  let sealed;
  if (mode === 'create' || mode === 'migrate' || mode === 'recover') {
    if (password.length < 12) throw new Error('Use at least 12 characters.');
    if (legacy !== null && !seedPattern.test(legacy)) throw new Error('Existing wallet key is invalid.');
    const newSeed = mode === 'recover' ? decodeRecoveryCode(file, checkpoint, { chainId })
      : legacy === null ? crypto.getRandomValues(new Uint8Array(32)) : null;
    try {
      sealed = await encrypt(password, { format, checkpoint, seed: legacy ?? bytesToHex(newSeed) });
    } finally { newSeed?.fill(0); }
  } else {
    sealed = mode === 'restore' ? file : backup(checkpoint);
  }

  const seed = await readSeed(sealed, password, checkpoint, mode, chainId);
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

// Imports a 32-byte seed received via authenticated cross-device pairing into
// an uninitialized local vault. Caller holds the exclusive wallet Web Lock.
export async function importPairedSeed(checkpoint, password, seedBytes) {
  if (vaultStatus(checkpoint) !== 'create') {
    throw new Error('This browser already has a wallet. Reset or unlock it first.');
  }
  if (typeof password !== 'string' || password.length < 12) {
    throw new Error('Use at least 12 characters.');
  }
  if (!(seedBytes instanceof Uint8Array) || seedBytes.byteLength !== 32) {
    throw new Error('Invalid paired wallet seed.');
  }
  const sealed = await encrypt(password, {
    format,
    checkpoint,
    seed: bytesToHex(seedBytes),
  });
  const verified = await readSeed(sealed, password, checkpoint, 'recover');
  try {
    localStorage.setItem(recordKey(checkpoint), sealed);
    if (backup(checkpoint) !== sealed) {
      throw new Error('Could not save the encrypted wallet.');
    }
    return verified;
  } catch (error) {
    verified.fill(0);
    throw error;
  }
}

// Explicit account migration: read existing seed without mutating any old
// slots. The caller must hold the exclusive wallet Web Lock.
export async function readVaultForAccountMigration(checkpoint, password) {
  const sealed = localStorage.getItem(recordKey(checkpoint));
  const legacy = localStorage.getItem(legacyKey(checkpoint));
  if (sealed === null && legacy === null) throw new Error('No existing wallet to move.');
  if (legacy !== null && !seedPattern.test(legacy)) throw new Error('Existing wallet key is invalid.');
  const seed = sealed !== null
    ? await readSeed(sealed, password, checkpoint, 'unlock') : hexToBytes(legacy);
  if (legacy !== null && bytesToHex(seed) !== legacy) {
    seed.fill(0);
    throw new Error('Existing key differs from the backup.');
  }
  return { seed, sealed, legacy };
}

// Called only after the new account vault decrypts correctly from local
// storage. Preserve prior encrypted ciphertext; never archive plaintext.
export function finalizeVaultAccountMigration(checkpoint, source) {
  if (localStorage.getItem(recordKey(checkpoint)) !== source.sealed
      || localStorage.getItem(legacyKey(checkpoint)) !== source.legacy) {
    throw new Error('Wallet storage changed. Reload before continuing.');
  }
  if (source.sealed !== null) {
    archiveVault(checkpoint);
    if (localStorage.getItem(recordKey(checkpoint)) !== null) {
      throw new Error('Could not finish moving the old encrypted wallet.');
    }
  }
  if (source.legacy !== null) {
    localStorage.removeItem(legacyKey(checkpoint));
    if (localStorage.getItem(legacyKey(checkpoint)) !== null) {
      throw new Error('Could not finish removing the old plaintext wallet key.');
    }
  }
}
