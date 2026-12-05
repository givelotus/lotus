import { webcrypto } from 'node:crypto';
import * as opaque from '@serenity-kit/opaque';

const encoder = new TextEncoder();
const WRAP_CONTEXT = 'lotus/vase/wallet-seed-wrap/v1';

function bytesFromBase64Url(value) {
  return Buffer.from(value, 'base64url');
}

function accountContext(userIdentifier, chainId, genesis) {
  if (!/^[0-9a-f]{64}$/.test(chainId) || !/^[0-9a-f]{64}$/.test(genesis)) {
    throw new TypeError('chain identity must be 32-byte lowercase hex');
  }
  return encoder.encode(`${WRAP_CONTEXT}\n${userIdentifier}\n${chainId}\n${genesis}`);
}

async function wrappingKey(exportKey, salt, context) {
  const material = await webcrypto.subtle.importKey(
    'raw', bytesFromBase64Url(exportKey), 'HKDF', false, ['deriveKey'],
  );
  return webcrypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: context },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Store this only on the client/device. It contains no plaintext seed. */
export async function wrapWalletSeed(exportKey, seed, context) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) {
    throw new TypeError('wallet seed must contain 32 random bytes');
  }
  const salt = webcrypto.getRandomValues(new Uint8Array(32));
  const nonce = webcrypto.getRandomValues(new Uint8Array(12));
  const key = await wrappingKey(exportKey, salt, context);
  const ciphertext = await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: context, tagLength: 128 },
    key,
    seed,
  );
  return {
    version: 1,
    salt: Buffer.from(salt).toString('base64url'),
    nonce: Buffer.from(nonce).toString('base64url'),
    ciphertext: Buffer.from(ciphertext).toString('base64url'),
  };
}

export async function unwrapWalletSeed(exportKey, envelope, context) {
  if (envelope?.version !== 1) throw new TypeError('unsupported wallet envelope');
  const salt = bytesFromBase64Url(envelope.salt);
  const nonce = bytesFromBase64Url(envelope.nonce);
  const ciphertext = bytesFromBase64Url(envelope.ciphertext);
  if (salt.length !== 32 || nonce.length !== 12 || ciphertext.length !== 48) {
    throw new TypeError('invalid wallet envelope');
  }
  const key = await wrappingKey(exportKey, salt, context);
  const plaintext = await webcrypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: context, tagLength: 128 },
    key,
    ciphertext,
  );
  return new Uint8Array(plaintext);
}

/** In-memory mock service: it stores OPAQUE registration records only. */
export class OpaqueAccountService {
  #serverSetup;
  #records = new Map();

  constructor(serverSetup) {
    this.#serverSetup = serverSetup;
  }

  static async create() {
    await opaque.ready;
    return new OpaqueAccountService(opaque.server.createSetup());
  }

  async register(userIdentifier, password) {
    await opaque.ready;
    if (this.#records.has(userIdentifier)) throw new Error('account already exists');
    const start = opaque.client.startRegistration({ password });
    const response = opaque.server.createRegistrationResponse({
      serverSetup: this.#serverSetup,
      userIdentifier,
      registrationRequest: start.registrationRequest,
    });
    const finish = opaque.client.finishRegistration({
      clientRegistrationState: start.clientRegistrationState,
      registrationResponse: response.registrationResponse,
      password,
      identifiers: { client: userIdentifier, server: 'accounts.lotus.net' },
      keyStretching: 'memory-constrained',
    });
    this.#records.set(userIdentifier, finish.registrationRecord);
    return {
      exportKey: finish.exportKey,
      pinnedServerKey: finish.serverStaticPublicKey,
    };
  }

  async login(userIdentifier, password, pinnedServerKey) {
    await opaque.ready;
    const record = this.#records.get(userIdentifier);
    if (!record) throw new Error('authentication failed');
    const start = opaque.client.startLogin({ password });
    const response = opaque.server.startLogin({
      serverSetup: this.#serverSetup,
      registrationRecord: record,
      startLoginRequest: start.startLoginRequest,
      userIdentifier,
      identifiers: { client: userIdentifier, server: 'accounts.lotus.net' },
    });
    const finish = opaque.client.finishLogin({
      clientLoginState: start.clientLoginState,
      loginResponse: response.loginResponse,
      password,
      identifiers: { client: userIdentifier, server: 'accounts.lotus.net' },
      keyStretching: 'memory-constrained',
    });
    if (!finish) throw new Error('authentication failed');
    if (pinnedServerKey && finish.serverStaticPublicKey !== pinnedServerKey) {
      throw new Error('OPAQUE server identity changed');
    }
    opaque.server.finishLogin({
      finishLoginRequest: finish.finishLoginRequest,
      serverLoginState: response.serverLoginState,
      identifiers: { client: userIdentifier, server: 'accounts.lotus.net' },
    });
    return {
      exportKey: finish.exportKey,
      pinnedServerKey: finish.serverStaticPublicKey,
    };
  }

  /** Simulates database visibility: no server setup or wallet ciphertext is exposed. */
  publicAccountRecord(userIdentifier) {
    const record = this.#records.get(userIdentifier);
    return record === undefined ? undefined : { userIdentifier, registrationRecord: record };
  }

  /** A reset replaces the OPAQUE credential only; it cannot rewrap the device seed. */
  async replaceCredentialAfterRecovery(userIdentifier, newPassword) {
    await opaque.ready;
    if (!this.#records.has(userIdentifier)) throw new Error('account not found');
    const start = opaque.client.startRegistration({ password: newPassword });
    const response = opaque.server.createRegistrationResponse({
      serverSetup: this.#serverSetup,
      userIdentifier,
      registrationRequest: start.registrationRequest,
    });
    const finish = opaque.client.finishRegistration({
      clientRegistrationState: start.clientRegistrationState,
      registrationResponse: response.registrationResponse,
      password: newPassword,
      identifiers: { client: userIdentifier, server: 'accounts.lotus.net' },
      keyStretching: 'memory-constrained',
    });
    this.#records.set(userIdentifier, finish.registrationRecord);
    return {
      exportKey: finish.exportKey,
      pinnedServerKey: finish.serverStaticPublicKey,
    };
  }
}

export function walletContext(userIdentifier, chainId, genesis) {
  return accountContext(userIdentifier, chainId, genesis);
}
