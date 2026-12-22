import { WalletConnectError, storageGrantStore } from '@givelotus/browser-connect/wallet';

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
    async isUnlocked() {
      return read() !== null;
    },
    async withSeed(use) {
      const seed = read();
      if (!seed) throw new WalletConnectError('wallet_locked');
      return await use(seed);
    },
  };
}

export async function clearSignInGrants(checkpoint, walletId, storage = globalThis.localStorage) {
  if (!checkpoint || !storage) return;
  const store = createSignInGrantStore(checkpoint, walletId, storage);
  for (const grant of await store.list()) {
    await store.delete(grant.origin);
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
