import { LotusConnectError } from '#lotus-connect/protocol.ts';
import { storageGrantStore } from '#lotus-connect/wallet.ts';

export function signInGrantNamespace(checkpoint, walletId) {
  if (typeof checkpoint !== 'string' || !checkpoint) {
    throw new Error('Wallet network checkpoint is required.');
  }
  const id = typeof walletId === 'string' && walletId.trim() ? walletId.trim() : 'default';
  return `${checkpoint}:${id}`;
}

export function createSignInGrantStore(checkpoint, walletId, storage = globalThis.localStorage) {
  return storageGrantStore(storage, signInGrantNamespace(checkpoint, walletId));
}

export function createSeedKeyAccess(getSeed) {
  const read = () => {
    const seed = getSeed();
    return seed instanceof Uint8Array && seed.length >= 16 ? seed : null;
  };
  return {
    isUnlocked: () => read() !== null,
    withSeed(use) {
      const seed = read();
      if (!seed) throw new LotusConnectError('wallet_locked');
      return use(seed);
    },
  };
}

export function clearSignInGrants(checkpoint, walletId, storage = globalThis.localStorage) {
  if (!checkpoint || !storage) return;
  const store = createSignInGrantStore(checkpoint, walletId, storage);
  for (const grant of store.list()) {
    store.delete(grant.origin);
  }
}

export function formatGrantExpiry(isoTimestamp) {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
