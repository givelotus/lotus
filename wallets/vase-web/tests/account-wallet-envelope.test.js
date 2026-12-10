import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCipheriv, createHmac, hkdfSync, createHash } from 'node:crypto';
import {
  createWalletEnvelope, unlockWalletEnvelope, updateWalletEnvelopeState,
  deriveAccountWalletId, enrollWalletWrap, removeWalletWrap, rotateWalletWrap,
  walletEnvelopeDigest, validateWalletEnvelope, decodeOpaqueExportKey, walletPrfInput,
  MAX_STATE_CIPHERTEXT_BYTES, MAX_STATE_PLAINTEXT_BYTES,
} from '../src/account-wallet-envelope.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const APP_DIR = resolve(__dirname, '..');
const baseUrl = pathToFileURL(resolve(APP_DIR, 'package.json')).href;
const syncPairingEntry = pathToFileURL(
  resolve(APP_DIR, '../../sdk/typescript/sync-pairing/src/index.ts'),
).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@givelotus/sync-pairing') {
      return { url: syncPairingEntry, shortCircuit: true };
    }
    if (
      specifier.startsWith('@noble/') &&
      context.parentURL?.includes('/sdk/typescript/sync-pairing/')
    ) {
      return nextResolve(specifier, { ...context, parentURL: baseUrl });
    }
    return nextResolve(specifier, context);
  },
});

const {
  buildVaseStateBundleBytes,
  parseVaseStateBundleBytes,
  encodeWalletStateBundle,
  decodeWalletStateBundle,
  WalletStateBundleVersionError,
} = await import('../src/device-pairing.js');

const seed = new Uint8Array(32).fill(42); // Synthetic fixtures only.
const network = { AccountID: '11111111-1111-4111-8111-111111111111', ProfileID: 'lotus-devnet',
  ChainID: '11'.repeat(32), Genesis: '22'.repeat(32), Checkpoint: '33'.repeat(32) };
const first = { kind: 'opaque-export', credentialId: '22222222-2222-4222-8222-222222222222',
  keyEpoch: 1, secret: new Uint8Array(64).fill(4) };
const second = { kind: 'webauthn-prf', credentialId: '33333333-3333-4333-8333-333333333333',
  keyEpoch: 1, secret: new Uint8Array(32).fill(7) };
const third = { ...second, credentialId: '44444444-4444-4444-8444-444444444444',
  secret: new Uint8Array(32).fill(12) };
const scope = { ...network, WalletID: await deriveAccountWalletId(network, seed) };
const copy = x => JSON.parse(JSON.stringify(x));
const unB64 = value => Uint8Array.from(Buffer.from(value, 'base64'));
const b64 = bytes => Buffer.from(bytes).toString('base64');
const clear = unlocked => { unlocked.seed.fill(0); unlocked.dek.fill(0); };
const invalid = /Invalid or unsupported|Could not unlock/;

// Independent Node AES-GCM and HKDF fixture implementation with fixed synthetic
// keys/nonces. This freezes byte ordering and cross-runtime AAD semantics rather
// than relying solely on the module to encrypt and decrypt its own output.
const utf8 = value => Buffer.from(JSON.stringify(value));
function seal(key, nonce, aad, bytes) {
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  cipher.setAAD(aad);
  return b64(Buffer.concat([cipher.update(bytes), cipher.final(), cipher.getAuthTag()]));
}
const values = s => [s.AccountID, s.WalletID, s.ProfileID, s.ChainID, s.Genesis, s.Checkpoint];

test('independent AES-GCM/HKDF fixture and account-scoped identity match', async () => {
  const hmac = createHmac('sha256', seed).update(utf8(['lotus/vase/wallet-id/v1',
    network.AccountID, network.ProfileID, network.ChainID, network.Genesis, network.Checkpoint])).digest().subarray(0, 16);
  hmac[6] = hmac[6] & 15 | 128;
  hmac[8] = hmac[8] & 63 | 128;
  assert.equal(scope.WalletID.replaceAll('-', ''), hmac.toString('hex'));
  assert.match(scope.WalletID, /^[a-f0-9-]{14}8[a-f0-9]{3}-[89ab][a-f0-9-]+$/);
  assert.notEqual(await deriveAccountWalletId({ ...network, AccountID: '12345678-1234-4123-8123-123456789abc' }, seed), scope.WalletID);
  assert.notEqual(await deriveAccountWalletId({ ...network, Checkpoint: 'aa'.repeat(32) }, seed), scope.WalletID);
  const dek = Buffer.alloc(32, 0x80), seedNonce = Buffer.alloc(12, 0x81);
  const seedNonceEncoded = b64(seedNonce);
  const ciphertext = seal(dek, seedNonce,
    utf8(['lotus/vase/seed-envelope/v1', 1, ...values(scope), seedNonceEncoded]), seed);
  const salt = Buffer.alloc(32, 0x82), nonce = Buffer.alloc(12, 0x83);
  const meta = [first.kind, first.credentialId, first.keyEpoch];
  const key = hkdfSync('sha256', first.secret, salt,
    utf8(['lotus/vase/dek-wrap-key/v1', 1, ...values(scope), ...meta]), 32);
  const envelope = { Version: 1, SeedNonce: seedNonceEncoded, SeedCiphertext: ciphertext, Wraps: [{
    Kind: first.kind, CredentialID: first.credentialId, KeyEpoch: first.keyEpoch, Salt: b64(salt),
    Nonce: b64(nonce), Ciphertext: seal(key, nonce,
      utf8(['lotus/vase/dek-wrap/v1', 1, ...values(scope), seedNonceEncoded, ciphertext, ...meta]), dek),
  }] };
  const unlocked = await unlockWalletEnvelope(scope, envelope, first);
  assert.deepEqual(unlocked.seed, seed);
  assert.deepEqual(unlocked.dek, new Uint8Array(dek));
  clear(unlocked);
});

test('independent OPAQUE, multiple passkey wraps, device recovery and no serialized secrets', async () => {
  const envelope = await createWalletEnvelope(scope, seed, first);
  const again = await createWalletEnvelope(scope, seed, first);
  assert.notEqual(again.SeedNonce, envelope.SeedNonce);
  assert.notEqual(again.Wraps[0].Salt, envelope.Wraps[0].Salt);
  assert.deepEqual(seed, new Uint8Array(32).fill(42));
  const original = await unlockWalletEnvelope(scope, envelope, first);
  const multi = await enrollWalletWrap(scope, envelope, original, second);
  const multiple = await enrollWalletWrap(scope, multi, original, third);
  assert.equal(envelope.Wraps.length, 1);
  assert.equal(multiple.SeedCiphertext, envelope.SeedCiphertext);
  assert.equal(multiple.SeedNonce, envelope.SeedNonce);
  const restored = await unlockWalletEnvelope(copy(scope), copy(multiple), third);
  const prf = await unlockWalletEnvelope(scope, multiple, second);
  assert.deepEqual(prf.seed, seed);
  assert.deepEqual(restored.dek, original.dek);
  for (let secret of [seed, first.secret, second.secret, third.secret, original.dek]) {
    const string = JSON.stringify(multiple);
    assert.ok(!string.includes(b64(secret)));
    assert.ok(!string.includes(Buffer.from(secret).toString('hex')));
  }
  clear(original); clear(prf); clear(restored);
});

test('wrong account, wallet, network, credential or any authenticated binding fails closed', async () => {
  const envelope = await createWalletEnvelope(scope, seed, first);
  const otherScopes = [
    { ...scope, AccountID: '12345678-1234-4123-8123-123456789abc' },
    { ...scope, WalletID: '12345678-1234-8123-8123-123456789abc' },
    { ...scope, ProfileID: 'different' }, { ...scope, ChainID: '44'.repeat(32) },
    { ...scope, Genesis: '55'.repeat(32) }, { ...scope, Checkpoint: '66'.repeat(32) },
  ];
  for (const wrongScope of otherScopes) {
    await assert.rejects(unlockWalletEnvelope(wrongScope, envelope, first), invalid);
    await assert.rejects(createWalletEnvelope(wrongScope, seed, first), invalid);
  }
  await assert.rejects(unlockWalletEnvelope(scope, envelope, { ...first, secret: new Uint8Array(64) }), invalid);
  await assert.rejects(unlockWalletEnvelope(scope, envelope, { ...first, keyEpoch: 2 }), invalid);
  await assert.rejects(unlockWalletEnvelope(scope, envelope, second), invalid);

  for (const mutate of [
    e => { e.SeedNonce = b64(new Uint8Array(12)); },
    e => { const v = unB64(e.SeedCiphertext); v[0] ^= 1; e.SeedCiphertext = b64(v); },
    e => { const v = unB64(e.Wraps[0].Nonce); v[0] ^= 1; e.Wraps[0].Nonce = b64(v); },
    e => { const v = unB64(e.Wraps[0].Salt); v[0] ^= 1; e.Wraps[0].Salt = b64(v); },
    e => { const v = unB64(e.Wraps[0].Ciphertext); v[0] ^= 1; e.Wraps[0].Ciphertext = b64(v); },
    e => { e.Wraps[0].CredentialID = second.credentialId; },
    e => { e.Wraps[0].KeyEpoch++; },
  ]) {
    const tampered = copy(envelope);
    mutate(tampered);
    await assert.rejects(unlockWalletEnvelope(scope, tampered, first), invalid);
  }
  const other = await createWalletEnvelope(scope, seed, first);
  const mixed = { ...envelope, Wraps: other.Wraps };
  await assert.rejects(unlockWalletEnvelope(scope, mixed, first), invalid);
});

test('rotation and removal verify current wallet and forbid last OPAQUE removal', async () => {
  const envelope = await createWalletEnvelope(scope, seed, first);
  const original = await unlockWalletEnvelope(scope, envelope, first);
  const wrong = { seed, dek: new Uint8Array(32) };
  await assert.rejects(enrollWalletWrap(scope, envelope, wrong, second), invalid);
  await assert.rejects(removeWalletWrap(scope, envelope, original, first.credentialId), invalid);
  const secondEnvelope = await enrollWalletWrap(scope, envelope, original, second);
  await assert.rejects(enrollWalletWrap(scope, secondEnvelope, original, second), invalid);
  const replacement = { ...first, keyEpoch: 2, secret: new Uint8Array(64).fill(98) };
  await assert.rejects(rotateWalletWrap(scope, secondEnvelope, original, first), invalid);
  const rotated = await rotateWalletWrap(scope, secondEnvelope, original, replacement);
  await assert.rejects(unlockWalletEnvelope(scope, rotated, first), invalid);
  const restored = await unlockWalletEnvelope(scope, rotated, replacement);
  assert.deepEqual(restored.seed, seed);
  const revoked = await removeWalletWrap(scope, rotated, restored, second.credentialId);
  await assert.rejects(unlockWalletEnvelope(scope, revoked, second), invalid);
  clear(original); clear(restored);
  // Already copied ciphertext plus old passkey material remains decryptable:
  // this is the documented limit of remote revocation.
  clear(await unlockWalletEnvelope(scope, secondEnvelope, second));
});

test('strict typed envelope and canonical encodings, no unknown fields or unsupported methods', async () => {
  const envelope = await createWalletEnvelope(scope, seed, first);
  for (const mutate of [
    e => { e.Version = 2; }, e => { e.seed = 'secret'; }, e => { e.Wraps = []; },
    e => { e.Wraps[0].Kind = 'public-key'; },
    e => { e.Wraps[0].KeyEpoch = Number.MAX_SAFE_INTEGER + 1; },
    e => { e.Wraps[0].KeyEpoch = 0; },
    e => { e.Wraps[0].CredentialID = '00000000-0000-0000-0000-000000000000'; },
    e => { e.Wraps[0].Salt += '\n'; }, e => { e.Wraps[0].Salt = e.Wraps[0].Salt.slice(0, -1); },
    e => { e.Wraps[0].Secret = 'invalid'; }, e => { e.Wraps.push(e.Wraps[0]); },
    e => { e.Wraps[0].Kind = 'webauthn-prf'; },
  ]) {
    const tampered = copy(envelope); mutate(tampered);
    assert.throws(() => validateWalletEnvelope(tampered), invalid);
  }
  await assert.rejects(createWalletEnvelope(scope, seed, second), invalid);
  await assert.rejects(createWalletEnvelope(scope, seed, { ...first, secret: first.secret.slice(0, 32) }), invalid);
  assert.deepEqual(decodeOpaqueExportKey(Buffer.from(first.secret).toString('base64url')), first.secret);
  assert.throws(() => decodeOpaqueExportKey(Buffer.from(first.secret).toString('base64')), invalid);
  assert.deepEqual(await walletPrfInput(), new Uint8Array(createHash('sha256').update('lotus.wallet.webauthn.prf:v1').digest()));
  const reordered = { Wraps: envelope.Wraps, SeedCiphertext: envelope.SeedCiphertext,
    SeedNonce: envelope.SeedNonce, Version: 1 };
  assert.equal(await walletEnvelopeDigest(envelope), await walletEnvelopeDigest(reordered));
});


test('prepared OPAQUE transition retains old and candidate credentials until activation', async () => {
  const envelope = await createWalletEnvelope(scope, seed, first);
  const old = await unlockWalletEnvelope(scope, envelope, first);
  const candidate = { ...first, credentialId: '55555555-5555-4555-8555-555555555555',
    keyEpoch: 2, secret: new Uint8Array(64).fill(101) };
  const prepared = await enrollWalletWrap(scope, envelope, old, candidate);
  // Interrupted or rejected activation must retain both independently usable
  // credentials; after new auth, caller may retire the old wrapper with CAS.
  clear(await unlockWalletEnvelope(scope, prepared, first));
  const activated = await unlockWalletEnvelope(scope, prepared, candidate);
  const finished = await removeWalletWrap(scope, prepared, activated, first.credentialId);
  await assert.rejects(unlockWalletEnvelope(scope, finished, first), invalid);
  clear(await unlockWalletEnvelope(scope, finished, candidate));
  clear(old); clear(activated);
});

test('caller-owned Buffer subclasses are copied rather than accidentally zeroed', async () => {
  const supplied = Buffer.alloc(32, 42);
  assert.equal(await deriveAccountWalletId(network, supplied), scope.WalletID);
  assert.deepEqual(supplied, Buffer.alloc(32, 42));
  const envelope = await createWalletEnvelope(scope, supplied, first);
  assert.deepEqual(supplied, Buffer.alloc(32, 42));
  clear(await unlockWalletEnvelope(scope, envelope, first));
});

test('optional StateNonce + StateCiphertext encrypts WalletStateBundle under DEK with lotus/vase/state-envelope/v1 AAD', async () => {
  const stateBundle = new Uint8Array([0x08, 0x01, 0x10, 0x01, 0x58, 0xe8, 0x90, 0xde, 0xe1, 0xa5, 0x34]);
  const envelope = await createWalletEnvelope(scope, seed, first, { stateBundle });
  assert.ok(envelope.StateNonce);
  assert.ok(envelope.StateCiphertext);

  // Unlocking returns seed, dek, AND decrypted stateBundle
  const unlocked = await unlockWalletEnvelope(scope, envelope, first);
  assert.deepEqual(unlocked.seed, seed);
  assert.deepEqual(unlocked.stateBundle, stateBundle);

  // Independently verify AES-256-GCM AAD matches lotus/vase/state-envelope/v1
  const stateNonceBytes = unB64(envelope.StateNonce);
  const expectedStateCipher = seal(
    Buffer.from(unlocked.dek),
    Buffer.from(stateNonceBytes),
    utf8(['lotus/vase/state-envelope/v1', 1, ...values(scope), envelope.StateNonce]),
    Buffer.from(stateBundle),
  );
  assert.equal(envelope.StateCiphertext, expectedStateCipher);

  // Updating state preserves SeedCiphertext & Wraps; clearing restores v1-only shape
  const updatedState = new Uint8Array(1024).fill(0xab);
  const updated = await updateWalletEnvelopeState(scope, envelope, unlocked, updatedState);
  assert.equal(updated.SeedCiphertext, envelope.SeedCiphertext);
  const reopened = await unlockWalletEnvelope(scope, updated, first);
  assert.deepEqual(reopened.stateBundle, updatedState);

  const cleared = await updateWalletEnvelopeState(scope, updated, unlocked, null);
  assert.equal(Object.hasOwn(cleared, 'StateNonce'), false);
  assert.equal(Object.hasOwn(cleared, 'StateCiphertext'), false);
  const reopenedCleared = await unlockWalletEnvelope(scope, cleared, first);
  assert.equal(Object.hasOwn(reopenedCleared, 'stateBundle'), false);

  // Tampered StateCiphertext or StateNonce fails closed
  const tamperedCipher = copy(envelope);
  const rawCipher = unB64(tamperedCipher.StateCiphertext);
  rawCipher[0] ^= 1;
  tamperedCipher.StateCiphertext = b64(rawCipher);
  await assert.rejects(unlockWalletEnvelope(scope, tamperedCipher, first), invalid);

  // Partial state fields or >256 KiB rejected by validateWalletEnvelope
  const onlyNonce = copy(envelope);
  delete onlyNonce.StateCiphertext;
  assert.throws(() => validateWalletEnvelope(onlyNonce), invalid);

  const onlyCipher = copy(envelope);
  delete onlyCipher.StateNonce;
  assert.throws(() => validateWalletEnvelope(onlyCipher), invalid);

  await assert.rejects(
    createWalletEnvelope(scope, seed, first, {
      stateBundle: new Uint8Array(MAX_STATE_PLAINTEXT_BYTES + 1),
    }),
    invalid,
  );

  // Max-size 256 KiB ciphertext boundary succeeds without stack overflow in base64
  const maxPlain = new Uint8Array(MAX_STATE_PLAINTEXT_BYTES).fill(0x5a);
  const maxEnv = await createWalletEnvelope(scope, seed, first, { stateBundle: maxPlain });
  assert.equal(unB64(maxEnv.StateCiphertext).byteLength, MAX_STATE_CIPHERTEXT_BYTES);
  const maxOpened = await unlockWalletEnvelope(scope, maxEnv, first);
  assert.equal(maxOpened.stateBundle.byteLength, MAX_STATE_PLAINTEXT_BYTES);

  clear(unlocked);
  clear(reopened);
  clear(reopenedCleared);
  clear(maxOpened);
});

test('full StateCiphertext round-trip preserves seed and full WalletStateBundle (contacts, tx notes, pending gifts, blocklist, prefs)', async () => {
  const txid = 'ab'.repeat(32);
  const giftTxid = 'cd'.repeat(32);
  const stateBytes = buildVaseStateBundleBytes({
    checkpoint: scope.Checkpoint,
    contactRecords: [
      {
        id: 'xpi1qalice',
        name: 'Alice',
        paymentCode: 'PM8TJTLJbPRGxSbc8EJi42Wrr6QbNSaSSvj5Y3E4pbCYiTHUskHg13935Ubb7q8tx9GVbh2UuRnBc3WSyJHhUrw8KhprKnn9eDznYGieTzFcwQRya4GA',
        addresses: ['xpi1qalice'],
        notes: 'Coffee buddy',
        updatedAtUnixMs: 1765300001000,
      },
      {
        id: 'xpi1qbob',
        name: 'Bob',
        addresses: ['xpi1qbob'],
        notes: 'Landlord',
        updatedAtUnixMs: 1765300002000,
      },
    ],
    txNotes: [
      { txid, note: 'Rent payment', tags: ['Expense'], updatedAtUnixMs: 1765300003000 },
    ],
    pendingGifts: [
      {
        claimId: `${giftTxid}:0`,
        txid: giftTxid,
        vout: 0,
        amountAtoms: 2500000n,
        refundHeight: 250000,
        note: 'Birthday gift',
        createdAtUnixMs: 1765300004000,
      },
    ],
    blockedSenders: [
      'txpi1spammer000000000000000000000000000000000000000000000000',
      'txpi1phisher000000000000000000000000000000000000000000000000',
    ],
    preferences: {
      activeNetwork: scope.Checkpoint,
      displayUnit: 'XPI',
      customServerUrl: 'https://custom.wallet.example',
    },
    exportedAtMs: 1765300005000,
  });

  const envelope = await createWalletEnvelope(scope, seed, first, { stateBundle: stateBytes });
  const unlockedOpaque = await unlockWalletEnvelope(scope, envelope, first);
  const withPrf = await enrollWalletWrap(scope, envelope, unlockedOpaque, second);
  const unlockedPrf = await unlockWalletEnvelope(scope, withPrf, second);

  for (const opened of [unlockedOpaque, unlockedPrf]) {
    assert.deepEqual(opened.seed, seed);
    assert.deepEqual(opened.stateBundle, stateBytes);
    const parsed = parseVaseStateBundleBytes(opened.stateBundle, scope.Checkpoint);
    assert.equal(parsed.contactRecords.length, 2);
    assert.equal(parsed.contactRecords[0].name, 'Alice');
    assert.equal(parsed.contactRecords[0].notes, 'Coffee buddy');
    assert.equal(parsed.contactRecords[1].name, 'Bob');
    assert.equal(parsed.txNotes.length, 1);
    assert.equal(parsed.txNotes[0].txid, txid);
    assert.equal(parsed.txNotes[0].note, 'Rent payment');
    assert.deepEqual(parsed.txNotes[0].tags, ['Expense']);
    assert.equal(parsed.pendingGifts.length, 1);
    assert.equal(parsed.pendingGifts[0].claimId, `${giftTxid}:0`);
    assert.equal(parsed.pendingGifts[0].amountAtoms, 2500000n);
    assert.equal(parsed.pendingGifts[0].note, 'Birthday gift');
    assert.deepEqual(parsed.blockedSenders, [
      'txpi1phisher000000000000000000000000000000000000000000000000',
      'txpi1spammer000000000000000000000000000000000000000000000000',
    ]);
    assert.equal(parsed.preferences.activeNetwork, scope.Checkpoint);
    assert.equal(parsed.preferences.displayUnit, 'XPI');
    assert.equal(parsed.preferences.customServerUrl, 'https://custom.wallet.example');
  }

  clear(unlockedOpaque);
  clear(unlockedPrf);
});

test('tampered StateCiphertext, tampered StateNonce, wrong scope AAD, and wrong OPAQUE/PRF keys fail AES-GCM authentication', async () => {
  const stateBytes = buildVaseStateBundleBytes({
    checkpoint: scope.Checkpoint,
    contacts: { xpi1qalice: 'Alice' },
    exportedAtMs: 1765300010000,
  });
  const baseEnv = await createWalletEnvelope(scope, seed, first, { stateBundle: stateBytes });
  const unlocked = await unlockWalletEnvelope(scope, baseEnv, first);
  const envelope = await enrollWalletWrap(scope, baseEnv, unlocked, second);

  // 1. Tampered StateCiphertext payload byte and auth-tag byte
  for (const offset of [0, unB64(envelope.StateCiphertext).byteLength - 1]) {
    const tampered = copy(envelope);
    const bytes = unB64(tampered.StateCiphertext);
    bytes[offset] ^= 0x01;
    tampered.StateCiphertext = b64(bytes);
    await assert.rejects(unlockWalletEnvelope(scope, tampered, first), invalid);
  }

  // 2. Tampered StateNonce
  const tamperedNonce = copy(envelope);
  const nonceBytes = unB64(tamperedNonce.StateNonce);
  nonceBytes[0] ^= 0x80;
  tamperedNonce.StateNonce = b64(nonceBytes);
  await assert.rejects(unlockWalletEnvelope(scope, tamperedNonce, first), invalid);

  // 3. Wrong scope AAD spliced into StateCiphertext (valid DEK, wrong scope in AAD)
  const wrongScopes = [
    { ...scope, AccountID: '99999999-9999-4999-8999-999999999999' },
    { ...scope, WalletID: '99999999-9999-8999-8999-999999999999' },
    { ...scope, ProfileID: 'lotus-other' },
    { ...scope, ChainID: 'ee'.repeat(32) },
    { ...scope, Genesis: 'dd'.repeat(32) },
    { ...scope, Checkpoint: 'cc'.repeat(32) },
  ];
  for (const wrongScope of wrongScopes) {
    const forgedStateNonce = Buffer.alloc(12, 0x33);
    const forgedStateNonceB64 = b64(forgedStateNonce);
    const forgedStateCiphertext = seal(
      Buffer.from(unlocked.dek),
      forgedStateNonce,
      utf8(['lotus/vase/state-envelope/v1', 1, ...values(wrongScope), forgedStateNonceB64]),
      Buffer.from(stateBytes),
    );
    const spliced = {
      ...copy(envelope),
      StateNonce: forgedStateNonceB64,
      StateCiphertext: forgedStateCiphertext,
    };
    await assert.rejects(unlockWalletEnvelope(scope, spliced, first), invalid);
  }

  // 4. Wrong OPAQUE export key (1-bit flip) and wrong PRF output (1-bit flip)
  const badOpaqueSecret = first.secret.slice();
  badOpaqueSecret[0] ^= 0x01;
  await assert.rejects(
    unlockWalletEnvelope(scope, envelope, { ...first, secret: badOpaqueSecret }),
    invalid,
  );
  const badPrfSecret = second.secret.slice();
  badPrfSecret[0] ^= 0x01;
  await assert.rejects(
    unlockWalletEnvelope(scope, envelope, { ...second, secret: badPrfSecret }),
    invalid,
  );

  clear(unlocked);
});

test('oversized StateCiphertext (> 256 KiB) rejected cleanly in create, update, validate, and unlock', async () => {
  const envelope = await createWalletEnvelope(scope, seed, first);
  const unlocked = await unlockWalletEnvelope(scope, envelope, first);
  const oversizedPlain = new Uint8Array(MAX_STATE_PLAINTEXT_BYTES + 1).fill(0x42);

  await assert.rejects(
    createWalletEnvelope(scope, seed, first, { stateBundle: oversizedPlain }),
    invalid,
  );
  await assert.rejects(
    updateWalletEnvelopeState(scope, envelope, unlocked, oversizedPlain),
    invalid,
  );

  // Raw wire envelope carrying > 256 KiB StateCiphertext
  const oversizedWire = {
    ...copy(envelope),
    StateNonce: b64(new Uint8Array(12).fill(0x11)),
    StateCiphertext: b64(new Uint8Array(MAX_STATE_CIPHERTEXT_BYTES + 1).fill(0x22)),
  };
  assert.throws(() => validateWalletEnvelope(oversizedWire), invalid);
  await assert.rejects(unlockWalletEnvelope(scope, oversizedWire, first), invalid);

  clear(unlocked);
});

test('unknown protobuf field #99 inside StateCiphertext skipped cleanly; min_reader_version > 1 rejected cleanly', async () => {
  const baseBytes = buildVaseStateBundleBytes({
    checkpoint: scope.Checkpoint,
    contactRecords: [
      { id: 'xpi1qalice', name: 'Alice', addresses: ['xpi1qalice'], notes: 'VIP', updatedAtUnixMs: 5000 },
    ],
    blockedSenders: ['txpi1spam00000000000000000000000000000000000000000000000000'],
    exportedAtMs: 5000,
  });

  // Append unknown field #99 (wire type 0 varint = 42, and wire type 2 length-delimited = "v2ok").
  // Tag (99 << 3) | 0 = 792 -> varint [0x98, 0x06]
  // Tag (99 << 3) | 2 = 794 -> varint [0x9a, 0x06]
  const unknownField99 = new Uint8Array([
    0x98, 0x06, 0x2a,
    0x9a, 0x06, 0x04, 0x76, 0x32, 0x6f, 0x6b,
  ]);
  const withUnknown99 = new Uint8Array(baseBytes.byteLength + unknownField99.byteLength);
  withUnknown99.set(baseBytes, 0);
  withUnknown99.set(unknownField99, baseBytes.byteLength);

  const envWithUnknown = await createWalletEnvelope(scope, seed, first, { stateBundle: withUnknown99 });
  const openedUnknown = await unlockWalletEnvelope(scope, envWithUnknown, first);
  const parsedUnknown = parseVaseStateBundleBytes(openedUnknown.stateBundle, scope.Checkpoint);
  assert.equal(parsedUnknown.contactRecords.length, 1);
  assert.equal(parsedUnknown.contactRecords[0].name, 'Alice');
  assert.equal(parsedUnknown.contactRecords[0].notes, 'VIP');
  assert.deepEqual(parsedUnknown.blockedSenders, [
    'txpi1spam00000000000000000000000000000000000000000000000000',
  ]);
  clear(openedUnknown);

  // min_reader_version > 1 (== 2) must fail closed on decode after StateCiphertext decrypts
  const futureBundleBytes = encodeWalletStateBundle({
    schemaVersion: 2,
    minReaderVersion: 2,
    contacts: [{ id: 'xpi1qfuture', name: 'Future', addresses: ['xpi1qfuture'] }],
    exportedAtUnixMs: 6000,
  });
  const envFuture = await createWalletEnvelope(scope, seed, first, { stateBundle: futureBundleBytes });
  const openedFuture = await unlockWalletEnvelope(scope, envFuture, first);
  assert.throws(
    () => decodeWalletStateBundle(openedFuture.stateBundle),
    (err) => err instanceof WalletStateBundleVersionError && err.minReaderVersion === 2,
  );
  assert.throws(
    () => parseVaseStateBundleBytes(openedFuture.stateBundle, scope.Checkpoint),
    (err) => err instanceof WalletStateBundleVersionError && err.minReaderVersion === 2,
  );
  clear(openedFuture);
});
