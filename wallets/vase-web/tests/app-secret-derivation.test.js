import test from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  deriveSlip13Identity,
  domainAttestedOrigin,
  unverifiedRelayedOrigin,
} from '@givelotus/browser-connect/wallet';
import {
  LOTUS_APP_SECRET_SCHEME,
  LOTUS_DATA_SIG_SCHEME,
  buildAppSecretApprovalPrompt,
  deriveOriginAppSecret,
  handleDeriveAppSecretRequest,
  handleSignDataSigRequest,
  signOriginDataSig,
} from '../src/app-secret-derivation.js';
import {
  SUPPORTED_METHODS,
  validateBrowserConnectRequest,
} from '../extension/background.js';

const SEED_A = Uint8Array.from({ length: 64 }, (_, i) => (i * 17 + 3) & 0xff);
const SEED_B = Uint8Array.from({ length: 64 }, (_, i) => (i * 29 + 7) & 0xff);
const DIGEST_1 = '11'.repeat(32);
const DIGEST_2 = '22'.repeat(32);

test('deriveOriginAppSecret is deterministic and strictly domain/origin/context separated', () => {
  const first = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://xpi.win',
    domain: 'parlor/ludo-dice/v1',
    context: 'table-root-1:turn-0:seat-0:roller',
  });
  const second = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://xpi.win',
    domain: 'parlor/ludo-dice/v1',
    context: 'table-root-1:turn-0:seat-0:roller',
  });
  assert.deepEqual(first, second);
  assert.equal(first.scheme, LOTUS_APP_SECRET_SCHEME);
  assert.match(first.secretHex, /^[0-9a-f]{64}$/);
  assert.match(first.pubkey, /^[0-9a-f]{64}$/);

  // Never leaks the underlying SLIP-13 identity secret key.
  const identity = deriveSlip13Identity(SEED_A, 'https://xpi.win');
  try {
    assert.notEqual(first.secretHex, bytesToHex(identity.secret));
    assert.equal(first.pubkey, identity.pubkey);
  } finally {
    identity.dispose();
  }

  // Different domain -> different secret, same origin pubkey.
  const diffDomain = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://xpi.win',
    domain: 'parlor/backgammon-dice/v1',
    context: 'table-root-1:turn-0:seat-0:roller',
  });
  assert.notEqual(diffDomain.secretHex, first.secretHex);
  assert.equal(diffDomain.pubkey, first.pubkey);

  // Different context -> different secret.
  const diffContext = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://xpi.win',
    domain: 'parlor/ludo-dice/v1',
    context: 'table-root-2:turn-0:seat-0:roller',
  });
  assert.notEqual(diffContext.secretHex, first.secretHex);

  // Length-prefix framing prevents ("ab", "c") == ("a", "bc") collisions.
  const frameA = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://xpi.win',
    domain: 'ab',
    context: 'c',
  });
  const frameB = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://xpi.win',
    domain: 'a',
    context: 'bc',
  });
  assert.notEqual(frameA.secretHex, frameB.secretHex);

  // Different origin -> different SLIP-13 identity pubkey and different secret.
  const diffOrigin = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://evil.example',
    domain: 'parlor/ludo-dice/v1',
    context: 'table-root-1:turn-0:seat-0:roller',
  });
  assert.notEqual(diffOrigin.pubkey, first.pubkey);
  assert.notEqual(diffOrigin.secretHex, first.secretHex);

  // Different seed -> different pubkey and secret.
  const diffSeed = deriveOriginAppSecret({
    seed: SEED_B,
    origin: 'https://xpi.win',
    domain: 'parlor/ludo-dice/v1',
    context: 'table-root-1:turn-0:seat-0:roller',
  });
  assert.notEqual(diffSeed.pubkey, first.pubkey);
  assert.notEqual(diffSeed.secretHex, first.secretHex);
});

test('signOriginDataSig is deterministic, origin-bound, and passes BIP-340 OP_CHECKDATASIG verification', () => {
  const first = signOriginDataSig({
    seed: SEED_A,
    origin: 'https://xpi.win',
    digestHex: DIGEST_1,
    domain: 'parlor/sra/v1',
  });
  const second = signOriginDataSig({
    seed: SEED_A,
    origin: 'https://xpi.win',
    digestHex: DIGEST_1,
    domain: 'parlor/sra/v1',
  });
  assert.deepEqual(first, second);
  assert.equal(first.scheme, LOTUS_DATA_SIG_SCHEME);
  assert.match(first.signature, /^[0-9a-f]{128}$/);
  assert.match(first.pubkey, /^[0-9a-f]{64}$/);

  // Verifies under standard BIP-340 Schnorr (Lotus OP_CHECKDATASIG alg 0).
  assert.equal(
    schnorr.verify(hexToBytes(first.signature), hexToBytes(DIGEST_1), hexToBytes(first.pubkey)),
    true,
  );
  // Tampered digest fails verification.
  assert.equal(
    schnorr.verify(hexToBytes(first.signature), hexToBytes(DIGEST_2), hexToBytes(first.pubkey)),
    false,
  );

  // Different domain changes deterministic aux_rand (different signature, still valid BIP-340).
  const diffDomain = signOriginDataSig({
    seed: SEED_A,
    origin: 'https://xpi.win',
    digestHex: DIGEST_1,
    domain: 'parlor/ludo/v1',
  });
  assert.notEqual(diffDomain.signature, first.signature);
  assert.equal(
    schnorr.verify(hexToBytes(diffDomain.signature), hexToBytes(DIGEST_1), hexToBytes(diffDomain.pubkey)),
    true,
  );

  // Different origin uses a different SLIP-13 keypair.
  const diffOrigin = signOriginDataSig({
    seed: SEED_A,
    origin: 'https://staging.xpi.win',
    digestHex: DIGEST_1,
    domain: 'parlor/sra/v1',
  });
  assert.notEqual(diffOrigin.pubkey, first.pubkey);
  assert.notEqual(diffOrigin.signature, first.signature);
});

test('RPC handlers enforce locked wallet, origin binding, and extension validation', async () => {
  assert.ok(SUPPORTED_METHODS.includes('wallet_deriveAppSecret'));
  assert.ok(SUPPORTED_METHODS.includes('wallet_signDataSig'));

  const deriveReq = {
    protocol: 'browser-connect/1',
    id: 'derive-1',
    method: 'wallet_deriveAppSecret',
    params: { domain: 'parlor/liars-dice/v1', context: 'root:1:0' },
  };
  assert.equal(validateBrowserConnectRequest(deriveReq).method, 'wallet_deriveAppSecret');

  const sigReq = {
    protocol: 'browser-connect/1',
    id: 'datasig-1',
    method: 'wallet_signDataSig',
    params: { digestHex: DIGEST_1, domain: 'parlor/sra/v1' },
  };
  assert.equal(validateBrowserConnectRequest(sigReq).method, 'wallet_signDataSig');

  // Locked wallet -> wallet_locked error.
  const lockedRes = await handleDeriveAppSecretRequest(
    deriveReq,
    { verifiedOrigin: 'https://xpi.win' },
    { getSeed: () => null },
  );
  assert.equal(lockedRes.error.code, 'wallet_locked');

  // Missing origin -> origin_mismatch error.
  const noOriginRes = await handleSignDataSigRequest(
    sigReq,
    { verifiedOrigin: '' },
    { getSeed: () => SEED_A },
  );
  assert.equal(noOriginRes.error.code, 'origin_mismatch');

  // Happy path RPC responses.
  const okDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { verifiedOrigin: 'https://xpi.win' },
    { getSeed: () => SEED_A },
  );
  assert.equal(okDerive.id, 'derive-1');
  assert.match(okDerive.result.secretHex, /^[0-9a-f]{64}$/);

  const okSig = await handleSignDataSigRequest(
    sigReq,
    { verifiedOrigin: 'https://xpi.win' },
    { getSeed: () => SEED_A },
  );
  assert.equal(okSig.id, 'datasig-1');
  assert.equal(
    schnorr.verify(hexToBytes(okSig.result.signature), hexToBytes(DIGEST_1), hexToBytes(okSig.result.pubkey)),
    true,
  );
});

test('unverified-relayed sessions cannot silently derive app secrets or sign data digests under a claimed origin', async () => {
  const deriveReq = {
    protocol: 'browser-connect/1',
    id: 'derive-unverified',
    method: 'wallet_deriveAppSecret',
    params: { domain: 'parlor/ludo-dice/v1', context: 'table-1:turn-0' },
  };
  const sigReq = {
    protocol: 'browser-connect/1',
    id: 'datasig-unverified',
    method: 'wallet_signDataSig',
    params: { digestHex: DIGEST_1, domain: 'parlor/sra/v1' },
  };
  const unverifiedAttestation = unverifiedRelayedOrigin('sess-spoof-1', 'https://xpi.win');

  // 1. No approve callback -> fails closed with origin_mismatch even if verifiedOrigin was mistakenly supplied.
  let seedReadCount = 0;
  const getSeed = () => {
    seedReadCount += 1;
    return SEED_A;
  };
  const silentDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: unverifiedAttestation },
    { getSeed },
  );
  assert.equal(silentDerive.error.code, 'origin_mismatch');
  const silentSig = await handleSignDataSigRequest(
    sigReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: unverifiedAttestation },
    { getSeed },
  );
  assert.equal(silentSig.error.code, 'origin_mismatch');
  assert.equal(seedReadCount, 0, 'seed must never be read when unattested request is rejected');

  // 2. With approve callback, user rejection fails with user_rejected.
  const seenApprovals = [];
  const declinedDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { originAttestation: unverifiedAttestation },
    {
      getSeed,
      approve: async (info) => {
        seenApprovals.push(info);
        return { approved: false };
      },
    },
  );
  assert.equal(declinedDerive.error.code, 'user_rejected');
  assert.equal(seenApprovals.length, 1);
  assert.equal(seenApprovals[0].origin, 'https://xpi.win');
  assert.equal(seenApprovals[0].unverifiedOrigin, true);
  assert.equal(seenApprovals[0].originAttestation.kind, 'unverified-relayed');

  // 3. With explicit user approval, derivation and signing succeed.
  const approvedDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { originAttestation: unverifiedAttestation },
    {
      getSeed,
      approve: async (info) => {
        assert.equal(info.unverifiedOrigin, true);
        assert.equal(info.origin, 'https://xpi.win');
        return { approved: true };
      },
    },
  );
  assert.match(approvedDerive.result.secretHex, /^[0-9a-f]{64}$/);
  assert.equal(approvedDerive.result.origin, 'https://xpi.win');

  const approvedSig = await handleSignDataSigRequest(
    sigReq,
    { originAttestation: unverifiedAttestation },
    {
      getSeed,
      approve: async (info) => {
        assert.equal(info.unverifiedOrigin, true);
        assert.equal(info.origin, 'https://xpi.win');
        return { approved: true };
      },
    },
  );
  assert.equal(
    schnorr.verify(hexToBytes(approvedSig.result.signature), hexToBytes(DIGEST_1), hexToBytes(approvedSig.result.pubkey)),
    true,
  );

  // 4. Domain-attested sessions work silently without prompting.
  let promptedForAttested = false;
  const domainAttestation = domainAttestedOrigin('https://xpi.win', 'k1');
  const attestedDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: domainAttestation },
    {
      getSeed,
      approve: async () => {
        promptedForAttested = true;
        return { approved: true };
      },
    },
  );
  assert.equal(attestedDerive.result.secretHex, approvedDerive.result.secretHex);
  const attestedSig = await handleSignDataSigRequest(
    sigReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: domainAttestation },
    {
      getSeed,
      approve: async () => {
        promptedForAttested = true;
        return { approved: true };
      },
    },
  );
  assert.equal(attestedSig.result.signature, approvedSig.result.signature);
  assert.equal(promptedForAttested, false, 'domain-attested sessions must not require an extra prompt');
});

test('buildAppSecretApprovalPrompt formats interactive unverified-origin prompts for both methods', () => {
  const sigPrompt = buildAppSecretApprovalPrompt(
    {
      method: 'wallet_signDataSig',
      origin: 'http://127.0.0.1:41234',
      domain: 'parlor/ludo/dice',
      digestHex: DIGEST_1,
      unverifiedOrigin: true,
    },
    { network: 'regtest' },
  );
  assert.equal(sigPrompt.origin, 'http://127.0.0.1:41234');
  assert.equal(sigPrompt.unverifiedOrigin, true);
  assert.equal(sigPrompt.address, 'parlor/ludo/dice');
  assert.equal(sigPrompt.network, 'regtest');
  assert.match(sigPrompt.message, /unverified site http:\/\/127\.0\.0\.1:41234/);
  assert.match(sigPrompt.message, new RegExp(DIGEST_1));

  const secretPrompt = buildAppSecretApprovalPrompt(
    {
      method: 'wallet_deriveAppSecret',
      origin: 'https://spoofed.example',
      domain: 'parlor/sra',
      context: 'table-1',
      unverifiedOrigin: true,
    },
    { network: 'mainnet' },
  );
  assert.equal(secretPrompt.origin, 'https://spoofed.example');
  assert.equal(secretPrompt.unverifiedOrigin, true);
  assert.equal(secretPrompt.address, 'parlor/sra');
  assert.equal(secretPrompt.network, 'mainnet');
  assert.match(secretPrompt.message, /unverified site https:\/\/spoofed\.example/);
  assert.match(secretPrompt.message, /table-1/);
});
