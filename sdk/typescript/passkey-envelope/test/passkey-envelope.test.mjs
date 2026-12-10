import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWalletEnvelope,
  DEFAULT_PRF_DOMAIN_TAG,
  deriveAccountWalletId,
  enrollWalletWrap,
  removeWalletWrap,
  rotateWalletWrap,
  unlockWalletEnvelope,
  updateWalletEnvelopeState,
  validateWalletEnvelope,
  walletPrfInput,
} from '../dist/index.js';

const SEED = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
const OPAQUE_SECRET = new Uint8Array(64).map((_, i) => (i + 1) & 0xff);
const PRF_SECRET = new Uint8Array(32).map((_, i) => (0xaa ^ i) & 0xff);
const PRF_SECRET_2 = new Uint8Array(32).map((_, i) => (0x55 ^ i) & 0xff);

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const CRED_OPAQUE = '22222222-2222-4222-8222-222222222222';
const CRED_PRF = '33333333-3333-4333-8333-333333333333';
const CRED_PRF_2 = '44444444-4444-4444-8444-444444444444';

async function makeVaseScope(seed = SEED) {
  const base = {
    AccountID: ACCOUNT_ID,
    ProfileID: 'lotus-mainnet',
    ChainID: '960da6d7e4c6f4fe0b639f08e7c344a2c654610aed4b3377149666406a0d1597',
    Genesis: '000000000abc0cde58ee7e919d3d4de100000000000000000000000000000000',
    Checkpoint: '000000000abc0cde58ee7e919d3d4de100000000000000000000000000000001',
  };
  const WalletID = await deriveAccountWalletId(base, seed);
  return { ...base, WalletID };
}

test('walletPrfInput produces deterministic 32-byte domain-separated SHA-256 outputs', async () => {
  const v1 = await walletPrfInput();
  const v1Explicit = await walletPrfInput(DEFAULT_PRF_DOMAIN_TAG);
  const custom = await walletPrfInput('rapture.vault.webauthn.prf:v2');
  assert.equal(v1.byteLength, 32);
  assert.deepEqual(v1, v1Explicit);
  assert.notDeepEqual(v1, custom);
  await assert.rejects(() => walletPrfInput(''));
});

test('Vase-compatible scoped 2-layer DEK+KEK envelope: create, enroll PRF, update state, rotate, remove', async () => {
  const scope = await makeVaseScope();
  const opaqueCred = {
    kind: 'opaque-export',
    credentialId: CRED_OPAQUE,
    keyEpoch: 1,
    secret: OPAQUE_SECRET,
  };
  const prfCred = {
    kind: 'webauthn-prf',
    credentialId: CRED_PRF,
    keyEpoch: 1,
    secret: PRF_SECRET,
  };

  // Creating with PRF-only fails when requireOpaqueWrap defaults to true for scoped envelopes
  await assert.rejects(() => createWalletEnvelope(scope, SEED, prfCred));

  const env = await createWalletEnvelope(scope, SEED, opaqueCred, {
    stateBundle: new Uint8Array([1, 2, 3, 4]),
  });
  const unlocked = await unlockWalletEnvelope(scope, env, opaqueCred);
  assert.deepEqual(unlocked.seed, SEED);
  assert.deepEqual(unlocked.stateBundle, new Uint8Array([1, 2, 3, 4]));

  // Enroll WebAuthn PRF wrap
  const withPrf = await enrollWalletWrap(scope, env, unlocked, prfCred);
  assert.equal(withPrf.Wraps.length, 2);
  const unlockedByPrf = await unlockWalletEnvelope(scope, withPrf, prfCred);
  assert.deepEqual(unlockedByPrf.seed, SEED);

  // Update encrypted state blob without re-wrapping credentials
  const updatedState = await updateWalletEnvelopeState(
    scope,
    withPrf,
    unlockedByPrf,
    new Uint8Array([9, 8, 7]),
  );
  const reopened = await unlockWalletEnvelope(scope, updatedState, opaqueCred);
  assert.deepEqual(reopened.stateBundle, new Uint8Array([9, 8, 7]));

  // Rotate PRF wrap to epoch 2
  const prfCredV2 = { ...prfCred, keyEpoch: 2, secret: PRF_SECRET_2 };
  const rotated = await rotateWalletWrap(scope, updatedState, unlockedByPrf, prfCredV2);
  await assert.rejects(() => unlockWalletEnvelope(scope, rotated, prfCred));
  const reopenedV2 = await unlockWalletEnvelope(scope, rotated, prfCredV2);
  assert.deepEqual(reopenedV2.seed, SEED);

  // Cannot remove the last OPAQUE wrap when requireOpaqueWrap is true
  await assert.rejects(() => removeWalletWrap(scope, rotated, reopenedV2, CRED_OPAQUE));
  // Removing the PRF wrap succeeds
  const prfRemoved = await removeWalletWrap(scope, rotated, reopenedV2, CRED_PRF);
  assert.equal(prfRemoved.Wraps.length, 1);
});

test('Scope-less PRF-only envelope with custom AAD and requireOpaqueWrap: false (Rapture mode)', async () => {
  const policy = { aad: 'rapture:account-vault:v2:primary', requireOpaqueWrap: false };
  const prfCred1 = {
    kind: 'webauthn-prf',
    credentialId: CRED_PRF,
    keyEpoch: 1,
    secret: PRF_SECRET,
  };
  const prfCred2 = {
    kind: 'webauthn-prf',
    credentialId: CRED_PRF_2,
    keyEpoch: 1,
    secret: PRF_SECRET_2,
  };

  const env = await createWalletEnvelope(null, SEED, prfCred1, policy);
  assert.doesNotThrow(() => validateWalletEnvelope(env, { requireOpaqueWrap: false }));
  assert.throws(() => validateWalletEnvelope(env, { requireOpaqueWrap: true }));

  const unlocked = await unlockWalletEnvelope(null, env, prfCred1, policy);
  assert.deepEqual(unlocked.seed, SEED);

  // Wrong AAD must fail unlock
  await assert.rejects(() =>
    unlockWalletEnvelope(null, env, prfCred1, {
      aad: 'rapture:account-vault:v2:other',
      requireOpaqueWrap: false,
    }),
  );

  // Enroll second passkey and remove first
  const withTwo = await enrollWalletWrap(null, env, unlocked, prfCred2, policy);
  const onlySecond = await removeWalletWrap(null, withTwo, unlocked, CRED_PRF, policy);
  const unlocked2 = await unlockWalletEnvelope(null, onlySecond, prfCred2, policy);
  assert.deepEqual(unlocked2.seed, SEED);
});
