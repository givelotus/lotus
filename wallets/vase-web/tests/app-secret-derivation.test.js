import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  browserAttestedOrigin,
  deriveSlip13Identity,
  domainAttestedOrigin,
  unverifiedRelayedOrigin,
} from '@givelotus/browser-connect/wallet';
import {
  APP_SECRET_SLIP13_INDEX,
  LOTUS_APP_SECRET_SCHEME,
  LOTUS_DATA_SIG_SCHEME,
  buildAppSecretApprovalPrompt,
  deriveOriginAppSecret,
  handleDeriveAppSecretRequest,
  handleSignDataSigRequest,
  signOriginDataSig,
} from '../src/app-secret-derivation.js';
import { createPendingApprovalController } from '../src/pending-approvals.js';
import {
  SUPPORTED_METHODS,
  validateBrowserConnectRequest,
} from '../extension/background.js';

const SEED_A = Uint8Array.from({ length: 64 }, (_, i) => (i * 17 + 3) & 0xff);
const SEED_B = Uint8Array.from({ length: 64 }, (_, i) => (i * 29 + 7) & 0xff);
const DIGEST_1 = '11'.repeat(32);
const DIGEST_2 = '22'.repeat(32);

test('deriveOriginAppSecret is deterministic, domain/origin/context separated, and isolated from index-0 spend/login key', () => {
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

  // Domain-separated from index=0 spend/login key AND never leaks its own SLIP-13 secret.
  const spendIdentity = deriveSlip13Identity(SEED_A, 'https://xpi.win', 0);
  const appIdentity = deriveSlip13Identity(SEED_A, 'https://xpi.win', APP_SECRET_SLIP13_INDEX);
  try {
    assert.notEqual(first.pubkey, spendIdentity.pubkey, 'app secret key must not share index=0 spend/login key');
    assert.notEqual(first.secretHex, bytesToHex(spendIdentity.secret));
    assert.notEqual(first.secretHex, bytesToHex(appIdentity.secret));
    assert.equal(first.pubkey, appIdentity.pubkey);
  } finally {
    spendIdentity.dispose();
    appIdentity.dispose();
  }

  // Different domain -> different secret, same app-secret pubkey.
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

  // Different origin -> different pubkey and different secret.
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

test('signOriginDataSig preserves attested index-0 OP_CHECKDATASIG compatibility while isolating app-secret and unverified keys', () => {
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

  // Attested origin stays compatible with on-chain OP_CHECKDATASIG (index=0), while
  // app-secret key (APP_SECRET_SLIP13_INDEX) and unverified sessions stay strictly isolated.
  const seatId = deriveSlip13Identity(SEED_A, 'https://xpi.win', 0);
  const appSecretId = deriveSlip13Identity(SEED_A, 'https://xpi.win', APP_SECRET_SLIP13_INDEX);
  try {
    assert.equal(first.pubkey, seatId.pubkey);
    assert.notEqual(appSecretId.pubkey, seatId.pubkey, 'app-secret key MUST differ from index=0 key');
    assert.equal(
      schnorr.verify(hexToBytes(first.signature), hexToBytes(DIGEST_1), hexToBytes(first.pubkey)),
      true,
    );
    const unverified = signOriginDataSig({
      seed: SEED_A,
      origin: 'https://xpi.win',
      digestHex: DIGEST_1,
      domain: 'parlor/sra/v1',
      unverifiedSessionId: 'sess-untrusted',
    });
    assert.notEqual(unverified.pubkey, seatId.pubkey);
    assert.equal(
      schnorr.verify(hexToBytes(unverified.signature), hexToBytes(DIGEST_1), hexToBytes(seatId.pubkey)),
      false,
      'unverified-relayed dataSig must NEVER verify under attested index=0 key',
    );
  } finally {
    seatId.dispose();
    appSecretId.dispose();
  }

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

  // Different origin uses a different keypair.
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
    { getSeed: () => SEED_A, approve: async () => ({ approved: true }) },
  );
  assert.equal(noOriginRes.error.code, 'origin_mismatch');

  // Mismatched verifiedOrigin vs originAttestation -> fails closed with origin_mismatch.
  const mismatchDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    {
      verifiedOrigin: 'https://evil.example',
      originAttestation: domainAttestedOrigin('https://xpi.win', 'k1'),
    },
    { getSeed: () => SEED_A },
  );
  assert.equal(mismatchDerive.error.code, 'origin_mismatch');

  // Malformed originAttestation -> fails closed (never falls through to verifiedOrigin).
  const malformedAttest = await handleDeriveAppSecretRequest(
    deriveReq,
    {
      verifiedOrigin: 'https://xpi.win',
      originAttestation: { kind: 'forged-kind', origin: 'https://xpi.win' },
    },
    { getSeed: () => SEED_A },
  );
  assert.equal(malformedAttest.error.code, 'origin_mismatch');

  // Happy path RPC responses.
  const okDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { verifiedOrigin: 'https://xpi.win' },
    { getSeed: () => SEED_A },
  );
  assert.equal(okDerive.id, 'derive-1');
  assert.match(okDerive.result.secretHex, /^[0-9a-f]{64}$/);

  let signPromptCount = 0;
  const okSig = await handleSignDataSigRequest(
    sigReq,
    { verifiedOrigin: 'https://xpi.win' },
    {
      getSeed: () => SEED_A,
      approve: async (info) => {
        signPromptCount += 1;
        assert.equal(info.origin, 'https://xpi.win');
        assert.equal(info.unverifiedOrigin, false);
        return { approved: true };
      },
    },
  );
  assert.equal(signPromptCount, 1);
  assert.equal(okSig.id, 'datasig-1');
  assert.equal(
    schnorr.verify(hexToBytes(okSig.result.signature), hexToBytes(DIGEST_1), hexToBytes(okSig.result.pubkey)),
    true,
  );
});

test('P1a: approved unverified-relayed site claiming xpi.win CANNOT derive real xpi.win secret or signature', async () => {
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
  const spoofSessionA = unverifiedRelayedOrigin('sess-spoof-1', 'https://xpi.win');
  const spoofSessionB = unverifiedRelayedOrigin('sess-spoof-2', 'https://xpi.win');

  // 1. No approve callback -> fails closed with origin_mismatch even if verifiedOrigin or sessionAuthorized is supplied.
  let seedReadCount = 0;
  const getSeed = () => {
    seedReadCount += 1;
    return SEED_A;
  };
  const silentDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: spoofSessionA },
    { getSeed },
  );
  assert.equal(silentDerive.error.code, 'origin_mismatch');
  const silentSig = await handleSignDataSigRequest(
    sigReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: spoofSessionA },
    { getSeed, sessionAuthorized: true },
  );
  assert.equal(silentSig.error.code, 'origin_mismatch');
  assert.equal(seedReadCount, 0, 'seed must never be read when unattested request is rejected');

  // 2. With approve callback, user rejection fails with user_rejected.
  const seenApprovals = [];
  const declinedDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { originAttestation: spoofSessionA },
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

  // 3. Even AFTER explicit user approval, spoofed unverified relay derives an isolated session key
  //    that NEVER matches the real attested https://xpi.win secret, pubkey, or signature!
  const domainAttestation = domainAttestedOrigin('https://xpi.win', 'k1');
  const realDerive = await handleDeriveAppSecretRequest(
    deriveReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: domainAttestation },
    { getSeed },
  );
  const realSig = await handleSignDataSigRequest(
    sigReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: domainAttestation },
    { getSeed, approve: async () => ({ approved: true }) },
  );

  const spoofDeriveA = await handleDeriveAppSecretRequest(
    deriveReq,
    { originAttestation: spoofSessionA },
    { getSeed, approve: async () => ({ approved: true }) },
  );
  const spoofDeriveB = await handleDeriveAppSecretRequest(
    deriveReq,
    { originAttestation: spoofSessionB },
    { getSeed, approve: async () => ({ approved: true }) },
  );
  assert.notEqual(spoofDeriveA.result.secretHex, realDerive.result.secretHex, 'unverified relay must NEVER derive real xpi.win secret');
  assert.notEqual(spoofDeriveA.result.pubkey, realDerive.result.pubkey, 'unverified relay must NEVER share real xpi.win pubkey');
  assert.notEqual(spoofDeriveA.result.secretHex, spoofDeriveB.result.secretHex, 'different unverified sessions must be isolated');

  const spoofSigA = await handleSignDataSigRequest(
    sigReq,
    { originAttestation: spoofSessionA },
    { getSeed, approve: async () => ({ approved: true }) },
  );
  const spoofSigB = await handleSignDataSigRequest(
    sigReq,
    { originAttestation: spoofSessionB },
    { getSeed, approve: async () => ({ approved: true }) },
  );
  assert.notEqual(spoofSigA.result.signature, realSig.result.signature, 'unverified relay must NEVER forge real xpi.win dataSig');
  assert.notEqual(spoofSigA.result.pubkey, realSig.result.pubkey);
  assert.notEqual(spoofSigA.result.signature, spoofSigB.result.signature);
  assert.equal(
    schnorr.verify(hexToBytes(spoofSigA.result.signature), hexToBytes(DIGEST_1), hexToBytes(realSig.result.pubkey)),
    false,
    'spoofed unverified signature must NOT verify under real xpi.win dataSig pubkey',
  );
  assert.equal(
    schnorr.verify(hexToBytes(spoofSigA.result.signature), hexToBytes(DIGEST_1), hexToBytes(spoofSigA.result.pubkey)),
    true,
    'spoofed session signature remains self-consistent under its own isolated session pubkey',
  );
});

test('P2: wallet_signDataSig on a verified origin NEVER acts as a silent signing oracle', async () => {
  const arbitraryDigestReq = {
    protocol: 'browser-connect/1',
    id: 'oracle-1',
    method: 'wallet_signDataSig',
    params: { digestHex: '12'.repeat(32) },
  };
  let seedReads = 0;
  const getSeed = () => {
    seedReads += 1;
    return SEED_A;
  };

  // 1. Without an approve callback on a verified origin (popup/extension), MUST fail closed.
  const noPromptVerified = await handleSignDataSigRequest(
    arbitraryDigestReq,
    { verifiedOrigin: 'https://xpi.win' },
    { getSeed },
  );
  assert.equal(noPromptVerified.error.code, 'origin_mismatch');
  const noPromptBrowser = await handleSignDataSigRequest(
    arbitraryDigestReq,
    { originAttestation: browserAttestedOrigin('https://xpi.win') },
    { getSeed, sessionAuthorized: true },
  );
  assert.equal(noPromptBrowser.error.code, 'origin_mismatch');
  assert.equal(seedReads, 0);

  // 2. With an approve callback on a verified origin, approve MUST be called (no silent oracle).
  let approveCalls = 0;
  const rejected = await handleSignDataSigRequest(
    arbitraryDigestReq,
    { verifiedOrigin: 'https://xpi.win' },
    {
      getSeed,
      approve: async (info) => {
        approveCalls += 1;
        assert.equal(info.origin, 'https://xpi.win');
        assert.equal(info.unverifiedOrigin, false);
        return { approved: false };
      },
    },
  );
  assert.equal(approveCalls, 1);
  assert.equal(rejected.error.code, 'user_rejected');
  assert.equal(seedReads, 0);

  // 3. Domain-attested relay session with explicit pairing sessionAuthorized=true skips per-call
  //    popups even when approve is wired (like WalletAccess.vue), while non-sessionAuthorized
  //    domain-attested calls still prompt interactively.
  const domainAtt = domainAttestedOrigin('https://xpi.win', 'k1');
  let domainPromptCalls = 0;
  const domainSessionAuthorized = await handleSignDataSigRequest(
    arbitraryDigestReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: domainAtt },
    {
      getSeed,
      sessionAuthorized: true,
      approve: async () => {
        domainPromptCalls += 1;
        return { approved: true };
      },
    },
  );
  assert.equal(domainPromptCalls, 0, 'domain-attested relay session authorized at pairing should not interrupt gameplay');
  assert.ok(domainSessionAuthorized.result?.signature);

  const domainUnpaired = await handleSignDataSigRequest(
    arbitraryDigestReq,
    { verifiedOrigin: 'https://xpi.win', originAttestation: domainAtt },
    {
      getSeed,
      sessionAuthorized: false,
      approve: async () => {
        domainPromptCalls += 1;
        return { approved: true };
      },
    },
  );
  assert.equal(domainPromptCalls, 1, 'non-session-authorized domain-attested call must still prompt');
  assert.ok(domainUnpaired.result?.signature);
});

test('P1b: buildAppSecretApprovalPrompt and MessageSignApproval.vue show human-readable origin, truthful capability copy, and clear plain-English warning', async () => {
  const unverifiedDataSigPrompt = buildAppSecretApprovalPrompt(
    {
      method: 'wallet_signDataSig',
      origin: 'https://xpi.win',
      domain: 'parlor/ludo/dice',
      digestHex: DIGEST_1,
      unverifiedOrigin: true,
    },
    { network: 'mainnet' },
  );
  assert.equal(unverifiedDataSigPrompt.origin, 'https://xpi.win');
  assert.equal(unverifiedDataSigPrompt.unverifiedOrigin, true);
  assert.equal(unverifiedDataSigPrompt.address, 'https://xpi.win — parlor/ludo/dice');
  assert.equal(unverifiedDataSigPrompt.subjectLabel, 'Claimed site & purpose');
  assert.match(unverifiedDataSigPrompt.message, /WARNING: Unverified site/);
  assert.match(unverifiedDataSigPrompt.message, /https:\/\/xpi\.win/);
  assert.match(unverifiedDataSigPrompt.message, /pretending to be xpi\.win/);
  assert.match(unverifiedDataSigPrompt.message, /separate temporary key/);
  assert.match(unverifiedDataSigPrompt.message, /authorize actions tied to this temporary session key/i);
  assert.doesNotMatch(unverifiedDataSigPrompt.message, /cannot move funds or spend your coins/i);
  assert.doesNotMatch(unverifiedDataSigPrompt.notice, /cannot move funds or spend your coins/i);
  assert.match(unverifiedDataSigPrompt.notice, /temporary session key/i);

  const verifiedDataSigPrompt = buildAppSecretApprovalPrompt(
    {
      method: 'wallet_signDataSig',
      origin: 'https://xpi.win',
      domain: 'parlor/sra/v1',
      digestHex: DIGEST_1,
      unverifiedOrigin: false,
    },
    { network: 'mainnet' },
  );
  assert.equal(verifiedDataSigPrompt.unverifiedOrigin, false);
  assert.equal(verifiedDataSigPrompt.subjectLabel, 'Verified site & purpose');
  assert.match(verifiedDataSigPrompt.message, /Verified site: https:\/\/xpi\.win/);
  assert.match(verifiedDataSigPrompt.message, /your xpi\.win account key to sign raw data/i);
  assert.match(verifiedDataSigPrompt.message, /authorize on-chain game rules, settlements, or moving coins locked to your xpi\.win account/i);
  assert.match(verifiedDataSigPrompt.notice, /authorize settlements or move coins locked to your xpi\.win account/i);
  assert.doesNotMatch(verifiedDataSigPrompt.message, /cannot move funds or spend your coins/i);
  assert.doesNotMatch(verifiedDataSigPrompt.notice, /cannot move funds or spend your coins/i);
  assert.doesNotMatch(verifiedDataSigPrompt.message, /WARNING: Unverified site/);

  const verifiedAppSecretPrompt = buildAppSecretApprovalPrompt(
    {
      method: 'wallet_deriveAppSecret',
      origin: 'https://xpi.win',
      domain: 'parlor/ludo-dice/v1',
      context: 'table-root-1:turn-0:seat-0:roller',
      unverifiedOrigin: false,
    },
    { network: 'mainnet' },
  );
  assert.equal(verifiedAppSecretPrompt.unverifiedOrigin, false);
  assert.equal(verifiedAppSecretPrompt.title, 'Approve app secret request');
  assert.match(verifiedAppSecretPrompt.message, /Verified site: https:\/\/xpi\.win/);
  assert.match(verifiedAppSecretPrompt.message, /separate app key/i);
  assert.match(verifiedAppSecretPrompt.message, /cannot move funds or spend your coins/i);
  assert.match(verifiedAppSecretPrompt.notice, /cannot move funds or spend your coins/i);
  assert.doesNotMatch(verifiedAppSecretPrompt.message, /WARNING: Unverified site/);

  const unverifiedAppSecretPrompt = buildAppSecretApprovalPrompt(
    {
      method: 'wallet_deriveAppSecret',
      origin: 'https://xpi.win',
      domain: 'parlor/ludo-dice/v1',
      context: 'table-root-1:turn-0:seat-0:roller',
      unverifiedOrigin: true,
    },
    { network: 'mainnet' },
  );
  assert.equal(unverifiedAppSecretPrompt.unverifiedOrigin, true);
  assert.match(unverifiedAppSecretPrompt.message, /WARNING: Unverified site/);
  assert.match(unverifiedAppSecretPrompt.message, /separate temporary key/);
  assert.match(unverifiedAppSecretPrompt.message, /cannot access xpi\.win's real account, move funds, or spend your coins/i);
  assert.match(unverifiedAppSecretPrompt.notice, /cannot move funds or spend your coins/i);

  // Consumer-facing approval copy must remain plain English (no crypto/dev jargon or banned terms).
  for (const prompt of [
    unverifiedDataSigPrompt,
    verifiedDataSigPrompt,
    verifiedAppSecretPrompt,
    unverifiedAppSecretPrompt,
  ]) {
    const combined = `${prompt.title}\n${prompt.subjectLabel}\n${prompt.message}\n${prompt.notice}`;
    assert.doesNotMatch(combined, /SLIP-?13|OP_CHECKDATASIG|sighash|Schnorr|HMAC|UTXO|index\s*=\s*0|blind[\s-]sign/i);
  }

  const msgVue = await fs.readFile(new URL('../src/MessageSignApproval.vue', import.meta.url), 'utf8');
  assert.match(msgVue, /data-testid="unverified-origin-warning"/);
  assert.match(msgVue, /Vase could not verify that this request really comes from/);
});

test('S7 compatibility: existing Parlor app-secret and index-0 dataSig derivations remain byte-identical', () => {
  const derived = deriveOriginAppSecret({
    seed: SEED_A,
    origin: 'https://xpi.win',
    domain: 'parlor/ludo-dice/v1',
    context: 'table-root-1:turn-0:seat-0:roller',
  });
  assert.deepEqual(derived, {
    secretHex: 'ecb2c49c59e6e60ccd143b3acc39d9faa040bd1b7f6a6957007c90043bfdd8eb',
    pubkey: '5e0dba3012147b8dc057570e74a0d136ba2eec41ee270dc9a2e5eff79b9998e7',
    origin: 'https://xpi.win',
    domain: 'parlor/ludo-dice/v1',
    scheme: LOTUS_APP_SECRET_SCHEME,
  });

  const signed = signOriginDataSig({
    seed: SEED_A,
    origin: 'https://xpi.win',
    digestHex: DIGEST_1,
    domain: 'parlor/sra/v1',
  });
  assert.deepEqual(signed, {
    signature:
      'add6d8e6d3f689db99610e2c10a678377830aa97241b70ff20a201ec4ad6b97e1684483e18bf5a969cfc62c7397725ed3f44f16b88670d4e0b81c439d11e547e',
    pubkey: '27a4e235f6ab27e237ba2ff44ba02b6c5e3f70899538435f2628426ea2fd3380',
    digestHex: DIGEST_1,
    origin: 'https://xpi.win',
    scheme: LOTUS_DATA_SIG_SCHEME,
  });
});

test('P3: switching wallets immediately cancels all pending approval promises and clears approval UI', async () => {
  const uiState = { auth: null, intent: null, signMessage: null, relayPairing: null };
  let cancelAllCount = 0;
  const controller = createPendingApprovalController({
    onSlotChange(slot, payload) {
      uiState[slot] = payload;
    },
    onCancelAll() {
      cancelAllCount += 1;
    },
  });

  const authPromise = controller.request('auth', { origin: 'https://xpi.win' });
  const intentPromise = controller.request('intent', { origin: 'https://xpi.win', kind: 'payment' });
  const signPromise = controller.request('signMessage', { origin: 'https://xpi.win', message: 'hi' });
  const relayPromise = controller.request('relayPairing', { origin: 'https://xpi.win' });

  assert.equal(controller.hasPending(), true);
  assert.ok(uiState.auth && uiState.intent && uiState.signMessage && uiState.relayPairing);

  // Switching wallets cancels every pending approval immediately.
  const cancelledCount = controller.cancelAll('wallet_switched');
  assert.equal(cancelledCount, 4);
  assert.equal(cancelAllCount, 1);
  assert.equal(controller.hasPending(), false);
  assert.equal(uiState.auth, null);
  assert.equal(uiState.intent, null);
  assert.equal(uiState.signMessage, null);
  assert.equal(uiState.relayPairing, null);

  const [authDec, intentDec, signDec, relayDec] = await Promise.all([
    authPromise,
    intentPromise,
    signPromise,
    relayPromise,
  ]);
  for (const dec of [authDec, intentDec, signDec, relayDec]) {
    assert.equal(dec.approved, false);
    assert.equal(dec.reason, 'wallet_switched');
  }

  // Late approval clicks after wallet switch are rejected/ignored.
  assert.equal(controller.decide('signMessage', { approved: true }), false);

  // Verify WalletAccess.vue cancels pending approvals and bumps generation on wallet switch.
  const walletAccessSrc = await fs.readFile(new URL('../src/WalletAccess.vue', import.meta.url), 'utf8');
  assert.match(walletAccessSrc, /cancelPendingApprovals\('wallet_switched'\)/);
  assert.match(walletAccessSrc, /cancelPendingApprovals\('wallet_locked'\)/);
});
