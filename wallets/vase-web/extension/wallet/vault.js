// The extension's own Lotus regtest vault (preview, loopback only).
//
// Who owns which fact:
// - chrome.storage.local holds the vault record: the seed sealed under the user's password with
//   the live wallet's envelope (src/vault-envelope.js: browser-passworder, Web Crypto PBKDF2 +
//   AES-GCM), the network checkpoint it is bound to, the public receive/change addresses and
//   whether the backup phrase was confirmed. It also holds the claims of sends this vault signed
//   and has not yet seen mined, so their coins are not chosen twice.
// - chrome.storage.session (memory only, trusted extension contexts only) holds the unlocked
//   seed and its lock deadline. Browser restart, Lock, Reset or the deadline clears it.
// - The chain owns which coins are unspent (Chronik, confirmed-only).
//
// The backup phrase is Vase's BIP-93 recovery code (`ms10vases…`: seed + checkpoint), the same
// code the live wallet exports, so it restores the same keys there.
import { encodeRecoveryCode } from '../../src/recovery-code.js';
import { readSeed, sealSeed } from '../../src/vault-envelope.js';
import { fromHex, toHex, vaultKeys } from './lotus.js';

export const AUTO_LOCK_MS = 15 * 60_000;
export const MIN_PASSWORD = 12;
const K = { record: 'vault.record', claims: 'vault.claims', session: 'vault.session' };

const get = async (area, key) => (await area.get(key))[key];

/**
 * `local` and `session` follow the chrome.storage area API (`get`, `set`, `remove`).
 * `checkpointOf(chronikUrl)` reads the network checkpoint (block 1) when a vault is created.
 */
export function extensionVault({ local, session, checkpointOf, now = () => Date.now(), autoLockMs = AUTO_LOCK_MS,
  random = n => crypto.getRandomValues(new Uint8Array(n)) }) {
  // One mutation at a time within this context.
  let queue = Promise.resolve();
  const serial = task => {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  };

  const record = () => get(local, K.record);

  async function liveSession() {
    const current = await get(session, K.session);
    if (!current) return undefined;
    if (!(current.until > now())) {
      await session.remove(K.session);
      return undefined;
    }
    return current;
  }

  async function startSession(seed) {
    const until = now() + autoLockMs;
    await session.set({ [K.session]: { seed: toHex(seed), until } });
    return until;
  }

  function publicKeys(seed) {
    const keys = vaultKeys(seed);
    try {
      return {
        receive: { address: keys.receive.address, root: keys.receive.root },
        change: { address: keys.change.address, root: keys.change.root },
      };
    } finally {
      keys.receive.secret.fill(0);
      keys.change.secret.fill(0);
    }
  }

  return {
    /** What a settings page may show; no secret. */
    async state() {
      const rec = await record();
      if (!rec) return { status: 'none' };
      const live = await liveSession();
      return {
        status: live ? 'unlocked' : 'locked',
        lockAt: live?.until,
        checkpoint: rec.checkpoint,
        chronikUrl: rec.chronikUrl,
        receiveAddress: rec.receive.address,
        backupConfirmed: rec.backupConfirmed,
      };
    },

    /** Public facts the payer and balance reader need, without unlocking. */
    async publicRecord() {
      const rec = await record();
      if (!rec) throw new Error('Create a Vase vault first.');
      return rec;
    },

    /**
     * A new seed, sealed under `password` and bound to the network's checkpoint. The vault is
     * unlocked afterwards. Returns the backup phrase, which is shown once until confirmed.
     */
    create({ password, chronikUrl }) {
      return serial(async () => {
        if (await record()) throw new Error('A vault already exists. Reset it first.');
        if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
          throw new Error(`Use at least ${MIN_PASSWORD} characters.`);
        }
        const checkpoint = await checkpointOf(chronikUrl);
        const seed = random(32);
        try {
          const sealed = await sealSeed(password, checkpoint, toHex(seed));
          // Proves the stored envelope opens with this password before anything depends on it.
          (await readSeed(sealed, password, checkpoint, 'unlock')).fill(0);
          const keys = publicKeys(seed);
          await local.set({ [K.record]: {
            version: 1, sealed, checkpoint, chronikUrl, ...keys, backupConfirmed: false, createdAt: now(),
          } });
          await local.remove(K.claims);
          await startSession(seed);
          return { recoveryCode: encodeRecoveryCode(seed, checkpoint) };
        } finally {
          seed.fill(0);
        }
      });
    },

    /** Confirms the backup by its last eight characters, typed back by the user. */
    confirmBackup({ suffix }) {
      return serial(async () => {
        const rec = await record();
        const live = await liveSession();
        if (!rec || !live) throw new Error('Unlock the vault first.');
        const seed = fromHex(live.seed, 32);
        let code;
        try { code = encodeRecoveryCode(seed, rec.checkpoint); } finally { seed.fill(0); }
        if (typeof suffix !== 'string' || suffix.trim().toLowerCase() !== code.slice(-8)) {
          throw new Error('Those are not the last eight characters of the backup phrase.');
        }
        await local.set({ [K.record]: { ...rec, backupConfirmed: true } });
      });
    },

    unlock({ password }) {
      return serial(async () => {
        const rec = await record();
        if (!rec) throw new Error('Create a Vase vault first.');
        const seed = await readSeed(rec.sealed, password, rec.checkpoint, 'unlock');
        try { return { lockAt: await startSession(seed) }; } finally { seed.fill(0); }
      });
    },

    lock() {
      return serial(() => session.remove(K.session));
    },

    /** Locks when the deadline has passed; returns whether the vault is still unlocked. */
    async enforceLock() {
      return Boolean(await liveSession());
    },

    /** The backup phrase again, only with the password (whether or not the vault is unlocked). */
    async revealBackup({ password }) {
      const rec = await record();
      if (!rec) throw new Error('Create a Vase vault first.');
      const seed = await readSeed(rec.sealed, password, rec.checkpoint, 'unlock');
      try { return { recoveryCode: encodeRecoveryCode(seed, rec.checkpoint) }; } finally { seed.fill(0); }
    },

    /** Deletes the sealed seed, claims and session. Funds are lost without the backup phrase. */
    reset({ confirm }) {
      return serial(async () => {
        if (confirm !== 'RESET') throw new Error('Type RESET to delete the vault.');
        await session.remove(K.session);
        await local.remove([K.record, K.claims]);
      });
    },

    /**
     * Runs `task(keys)` with the unlocked signing keys, then wipes them. Rejects when locked.
     * Tasks run one at a time, so two payments never choose the same coin.
     */
    withKeys(task) {
      return serial(async () => {
        const live = await liveSession();
        if (!live) throw new Error('The Vase vault is locked. Unlock it in the extension options.');
        const seed = fromHex(live.seed, 32);
        const keys = vaultKeys(seed);
        seed.fill(0);
        try {
          return await task(keys);
        } finally {
          keys.receive.secret.fill(0);
          keys.change.secret.fill(0);
        }
      });
    },

    async claims() {
      return (await get(local, K.claims)) ?? [];
    },

    async setClaims(claims) {
      await local.set({ [K.claims]: claims });
    },
  };
}
