/**
 * Encrypted IndexedDB persistence for active `lotus-relay/v1` session metadata.
 *
 * Security invariants (docs/lotus/wallet-relay-connect.md §6.2):
 * - Uses a **non-extractable** WebCrypto `CryptoKey` (`AES-GCM`, 256-bit,
 *   `extractable: false`) persisted in IndexedDB to encrypt every session record.
 * - NEVER writes raw relay keys, `symKey`, or plaintext session metadata to
 *   `sessionStorage` or `localStorage`.
 * - Every persisted record contains only `{ id, iv, ciphertext, updatedAt, expiresAt }`.
 */

export const RELAY_SESSION_DB_NAME = 'vase-relay-sessions-v1';
export const RELAY_SESSION_DB_VERSION = 1;
const KEYS_STORE = 'keys';
const SESSIONS_STORE = 'sessions';
const WRAPPING_KEY_ID = 'relay-session-wrap-v1';
const AAD_PREFIX = 'vase-relay-session/v1:';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function createIndexedDbBackend(dbName) {
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    if (typeof globalThis.indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB is not available in this environment.'));
    }
    dbPromise = new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open(dbName, RELAY_SESSION_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(KEYS_STORE)) {
          db.createObjectStore(KEYS_STORE);
        }
        if (!db.objectStoreNames.contains(SESSIONS_STORE)) {
          db.createObjectStore(SESSIONS_STORE, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('Failed to open relay IndexedDB.'));
    });
    return dbPromise;
  }

  async function withStore(storeName, mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      try {
        result = fn(store);
      } catch (err) {
        reject(err);
        return;
      }
      if (result && typeof result === 'object' && 'onsuccess' in result) {
        result.onsuccess = () => resolve(result.result);
        result.onerror = () => reject(result.error ?? new Error('IndexedDB request failed.'));
      } else {
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
      }
    });
  }

  return {
    getKey: (id) => withStore(KEYS_STORE, 'readonly', (store) => store.get(id)),
    putKey: (id, key) => withStore(KEYS_STORE, 'readwrite', (store) => store.put(key, id)),
    getRecord: (id) => withStore(SESSIONS_STORE, 'readonly', (store) => store.get(id)),
    putRecord: (record) => withStore(SESSIONS_STORE, 'readwrite', (store) => store.put(record)),
    getAllRecords: () => withStore(SESSIONS_STORE, 'readonly', (store) => store.getAll()),
    deleteRecord: (id) => withStore(SESSIONS_STORE, 'readwrite', (store) => store.delete(id)),
    clearRecords: () => withStore(SESSIONS_STORE, 'readwrite', (store) => store.clear()),
    close: async () => {
      if (!dbPromise) return;
      const db = await dbPromise.catch(() => null);
      dbPromise = null;
      db?.close?.();
    },
  };
}

/**
 * In-memory backend matching the IndexedDB backend interface (useful for tests
 * and fallback in environments without IndexedDB).
 */
export function createMemoryRelayStoreBackend() {
  const keys = new Map();
  const records = new Map();
  return {
    getKey: async (id) => keys.get(id),
    putKey: async (id, key) => {
      keys.set(id, key);
    },
    getRecord: async (id) => records.get(id),
    putRecord: async (record) => {
      records.set(record.id, record);
    },
    getAllRecords: async () => [...records.values()],
    deleteRecord: async (id) => {
      records.delete(id);
    },
    clearRecords: async () => {
      records.clear();
    },
    close: async () => {},
    /** Exposed for unit tests inspecting raw stored records. */
    _inspectRawRecords: () => [...records.values()],
    _inspectKey: (id = WRAPPING_KEY_ID) => keys.get(id),
  };
}

/**
 * Create an encrypted relay session store backed by IndexedDB + non-extractable
 * WebCrypto AES-256-GCM wrapping key.
 */
export function createRelaySessionStore({
  dbName = RELAY_SESSION_DB_NAME,
  backend = typeof globalThis.indexedDB !== 'undefined'
    ? createIndexedDbBackend(dbName)
    : createMemoryRelayStoreBackend(),
  cryptoApi = globalThis.crypto,
  now = () => Date.now(),
} = {}) {
  let cachedWrappingKey = null;

  async function getOrCreateWrappingKey() {
    if (cachedWrappingKey) return cachedWrappingKey;
    if (!cryptoApi?.subtle) {
      throw new Error('WebCrypto SubtleCrypto is required for relay session encryption.');
    }
    const existing = await backend.getKey(WRAPPING_KEY_ID);
    if (existing) {
      cachedWrappingKey = existing;
      return existing;
    }
    // Non-extractable AES-256-GCM key: never exportable to JS or sessionStorage.
    const generated = await cryptoApi.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
    await backend.putKey(WRAPPING_KEY_ID, generated);
    cachedWrappingKey = generated;
    return generated;
  }

  function makeAad(sessionId) {
    return textEncoder.encode(`${AAD_PREFIX}${sessionId}`);
  }

  async function encryptMetadata(sessionId, payload) {
    const key = await getOrCreateWrappingKey();
    const iv = new Uint8Array(12);
    cryptoApi.getRandomValues(iv);
    const plaintext = textEncoder.encode(JSON.stringify(payload));
    const ciphertextBuf = await cryptoApi.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: makeAad(sessionId) },
      key,
      plaintext,
    );
    return {
      iv,
      ciphertext: new Uint8Array(ciphertextBuf),
    };
  }

  async function decryptMetadata(record) {
    if (!record || typeof record.id !== 'string' || !record.iv || !record.ciphertext) {
      return null;
    }
    const key = await getOrCreateWrappingKey();
    const iv = record.iv instanceof Uint8Array ? record.iv : new Uint8Array(record.iv);
    const ciphertext =
      record.ciphertext instanceof Uint8Array
        ? record.ciphertext
        : new Uint8Array(record.ciphertext);
    const plaintextBuf = await cryptoApi.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: makeAad(record.id) },
      key,
      ciphertext,
    );
    return JSON.parse(textDecoder.decode(new Uint8Array(plaintextBuf)));
  }

  async function saveSession(session) {
    if (!session || typeof session.sessionId !== 'string' || !session.sessionId.trim()) {
      throw new Error('Relay session record requires a non-empty sessionId.');
    }
    const sessionId = session.sessionId.trim();
    const updatedAt = Math.floor(now());
    const expiresAt = Number.isFinite(session.expiresAt) ? Math.floor(session.expiresAt) : updatedAt + 24 * 60 * 60 * 1000;
    const { iv, ciphertext } = await encryptMetadata(sessionId, {
      ...session,
      sessionId,
      updatedAt,
      expiresAt,
    });
    await backend.putRecord({
      id: sessionId,
      iv,
      ciphertext,
      updatedAt,
      expiresAt,
    });
  }

  async function getSession(sessionId, currentNow = now()) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return null;
    const record = await backend.getRecord(sessionId.trim());
    if (!record) return null;
    if (Number.isFinite(record.expiresAt) && currentNow >= record.expiresAt) {
      await backend.deleteRecord(record.id);
      return null;
    }
    try {
      return await decryptMetadata(record);
    } catch {
      // Corrupt or unreadable record — fail closed and remove.
      await backend.deleteRecord(record.id);
      return null;
    }
  }

  async function listSessions(currentNow = now()) {
    const rawRecords = await backend.getAllRecords();
    const active = [];
    for (const record of rawRecords) {
      if (Number.isFinite(record.expiresAt) && currentNow >= record.expiresAt) {
        await backend.deleteRecord(record.id);
        continue;
      }
      try {
        const decrypted = await decryptMetadata(record);
        if (decrypted) active.push(decrypted);
      } catch {
        await backend.deleteRecord(record.id);
      }
    }
    active.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return active;
  }

  async function deleteSession(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return;
    await backend.deleteRecord(sessionId.trim());
  }

  async function clearAll() {
    await backend.clearRecords();
  }

  async function close() {
    cachedWrappingKey = null;
    await backend.close?.();
  }

  return {
    saveSession,
    getSession,
    listSessions,
    deleteSession,
    clearAll,
    close,
  };
}

export const defaultRelaySessionStore = createRelaySessionStore();
