import assert from 'node:assert/strict';
import test from 'node:test';
import { ed25519 } from '@noble/curves/ed25519';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import {
  InMemoryOpenHandlePinStore,
  signOpenHandleRecord,
} from '@givelotus/open-handle';
import {
  LOTUS_REGTEST,
  encodeLotusKeyhashAddress,
  lotusKeyhash,
  lotusTestnetDescriptor,
} from '@givelotus/nakamoto/lotus';
import registry from '../../../docs/lotus/network-profiles/v1.json' with { type: 'json' };
import {
  DEFAULT_VASE_HANDLE_DOMAIN,
  normalizeVaseHandle,
  qualifyVaseHandle,
  resolveVaseHandle,
  verifyHandleRecord,
} from '../src/handle-resolution.js';

const privateKey = Uint8Array.from({ length: 32 }, (_, index) => (index === 31 ? 7 : 0));
const schnorrPubHex = bytesToHex(schnorr.getPublicKey(privateKey));
const ecdsaPubHex = bytesToHex(secp256k1.getPublicKey(privateKey, true));
const ed25519PubHex = bytesToHex(ed25519.getPublicKey(privateKey));
const address = encodeLotusKeyhashAddress(
  LOTUS_REGTEST,
  lotusKeyhash(schnorr.getPublicKey(privateKey)),
);

function signedOpenHandleRecord({
  handle = 'alice@handles.example',
  alg = 'secp256k1-schnorr-bip340',
  seq = 9,
  updatedAt = '2026-12-06T00:00:00Z',
  status,
  payments = {
    'bip122:lotus-regtest': {
      address,
    },
  },
} = {}) {
  const pubkey =
    alg === 'secp256k1-schnorr-bip340'
      ? schnorrPubHex
      : alg === 'secp256k1-ecdsa-low-s'
        ? ecdsaPubHex
        : ed25519PubHex;
  const unsigned = {
    version: 1,
    handle,
    seq,
    updated_at: updatedAt,
    identity: { alg, pubkey },
    payments,
    ...(status ? { status } : {}),
  };
  return signOpenHandleRecord(unsigned, privateKey);
}

test('qualifies bare @alice handles to alice@<defaultDomain> at the input boundary', () => {
  assert.equal(normalizeVaseHandle('@Alice'), `alice@${DEFAULT_VASE_HANDLE_DOMAIN}`);
  assert.equal(
    normalizeVaseHandle('@Alice', { defaultDomain: 'Handles.Example.' }),
    'alice@handles.example',
  );
  assert.equal(
    normalizeVaseHandle('alice', { apiUrl: 'https://handles.example' }),
    'alice@handles.example',
  );
  assert.equal(normalizeVaseHandle('Alice@Example.COM'), 'alice@example.com');
  assert.equal(normalizeVaseHandle('@Alice@Example.COM'), 'alice@example.com');
  assert.equal(normalizeVaseHandle('example.com'), '_@example.com');

  const qualifiedBare = qualifyVaseHandle('@alice', { defaultDomain: 'handles.example' });
  assert.equal(qualifiedBare.handle, 'alice@handles.example');
  assert.equal(qualifiedBare.wasUnqualified, true);

  const qualifiedFull = qualifyVaseHandle('alice@other.example', {
    defaultDomain: 'handles.example',
  });
  assert.equal(qualifiedFull.handle, 'alice@other.example');
  assert.equal(qualifiedFull.wasUnqualified, false);

  assert.throws(() => normalizeVaseHandle(''), /Enter a valid @handle/);
  assert.throws(() => normalizeVaseHandle('@'), /Enter a valid @handle/);
  assert.throws(() => normalizeVaseHandle('a..b'), /Enter a valid @handle/);
  assert.throws(() => normalizeVaseHandle('alice@bob@example.com'), /Enter a valid @handle/);
});

test('verifies open-handle/1 JCS records across BIP-340 Schnorr, low-S ECDSA, and Ed25519', () => {
  for (const alg of ['secp256k1-schnorr-bip340', 'secp256k1-ecdsa-low-s', 'ed25519']) {
    const record = signedOpenHandleRecord({ alg });
    const result = verifyHandleRecord(record, '@Alice', LOTUS_REGTEST, undefined, {
      defaultDomain: 'handles.example',
    });
    assert.equal(result.handle, 'alice@handles.example');
    assert.equal(result.address, address);
    assert.equal(result.seq, 9);
    assert.equal(result.version, 1);
  }
});

test('prefers reusable type-2 payment-code stealth addresses while retaining static address fallback', () => {
  const paymentCodeAddress = 'rxpi1zpaymentcodeaddressfixture';
  const recordWithStealth = signedOpenHandleRecord({
    payments: {
      'bip122:lotus-regtest': {
        stealth_pubkey: paymentCodeAddress,
        address,
      },
    },
  });
  const stealthResult = verifyHandleRecord(
    recordWithStealth,
    'alice@handles.example',
    LOTUS_REGTEST,
    (raw) => (raw === paymentCodeAddress ? { raw } : undefined),
  );
  assert.equal(stealthResult.address, paymentCodeAddress);

  const fallbackRecord = signedOpenHandleRecord({
    payments: {
      'bip122:lotus-regtest': {
        stealth_pubkey: 'PM8T-reusable-legacy-code',
        address,
      },
    },
  });
  const fallbackResult = verifyHandleRecord(
    fallbackRecord,
    'alice@handles.example',
    LOTUS_REGTEST,
  );
  assert.equal(fallbackResult.address, address);

  const substituted = {
    ...fallbackRecord,
    payments: {
      'bip122:lotus-regtest': {
        stealth_pubkey: 'PM8T-reusable-legacy-code',
        address: `${address.slice(0, -1)}q`,
      },
    },
  };
  assert.throws(
    () => verifyHandleRecord(substituted, 'alice@handles.example', LOTUS_REGTEST),
    /signature verification/,
  );
});

test('rejects tampered signatures, mismatched handles, revoked tombstones, and legacy-only PM8T codes', () => {
  const tampered = signedOpenHandleRecord();
  const flippedFirstByte = Number.parseInt(tampered.signature.slice(0, 2), 16) ^ 1;
  tampered.signature = `${flippedFirstByte.toString(16).padStart(2, '0')}${tampered.signature.slice(2)}`;
  assert.throws(
    () => verifyHandleRecord(tampered, 'alice@handles.example', LOTUS_REGTEST),
    /signature verification/,
  );

  const mismatched = signedOpenHandleRecord({ handle: 'bob@handles.example' });
  assert.throws(
    () => verifyHandleRecord(mismatched, 'alice@handles.example', LOTUS_REGTEST),
    /different handle/,
  );

  const revoked = signedOpenHandleRecord({ status: 'revoked' });
  assert.throws(
    () => verifyHandleRecord(revoked, 'alice@handles.example', LOTUS_REGTEST),
    /has been revoked/,
  );

  const legacyOnly = signedOpenHandleRecord({
    payments: {
      'bip122:lotus-regtest': {
        stealth_pubkey: 'PM8T-silent-payment-code',
      },
    },
  });
  assert.throws(
    () => verifyHandleRecord(legacyOnly, 'alice@handles.example', LOTUS_REGTEST),
    /reusable payment code that Vase Web cannot pay/,
  );
});

test('matches a testnet handle only to its profile chain', () => {
  const legacy = registry.profiles[registry.active_profiles.testnet];
  const reset = registry.profiles[registry.signing_profiles.testnet];
  const chain = lotusTestnetDescriptor(registry.signing_profiles.testnet,
    reset.signing_chain_id_hex, reset.genesis_chronik_hex);
  const oldAddress = encodeLotusKeyhashAddress(chain, lotusKeyhash(schnorr.getPublicKey(privateKey)));
  const replacement = Uint8Array.from({ length: 32 }, () => 34);
  const resetAddress = encodeLotusKeyhashAddress(chain, lotusKeyhash(schnorr.getPublicKey(replacement)));
  const oldPayments = { [legacy.caip2]: { address: oldAddress } };
  assert.throws(() => verifyHandleRecord(signedOpenHandleRecord({ payments: oldPayments }), 'alice@handles.example', chain),
    /does not contain a valid Lotus payment address for this network/);
  const result = verifyHandleRecord(signedOpenHandleRecord({
    payments: { ...oldPayments, [reset.caip2]: { address: resetAddress } },
  }), 'alice@handles.example', chain);
  assert.equal(result.address, resetAddress);
});

test('resolves bare @alice through configured directory API and federated handles via open-handle/1 discovery', async () => {
  const directoryRecord = signedOpenHandleRecord({ handle: 'alice@handles.example' });
  const requestedUrls = [];
  const result = await resolveVaseHandle('@alice', {
    apiUrl: 'https://handles.example',
    chain: LOTUS_REGTEST,
    fetchImpl: async (url, options) => {
      requestedUrls.push(String(url));
      assert.equal(options.credentials, 'omit');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify(directoryRecord), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  assert.deepEqual(requestedUrls, ['https://handles.example/api/v1/handles/alice']);
  assert.equal(result.handle, 'alice@handles.example');
  assert.equal(result.address, address);

  // Federated foreign domain uses full open-handle/1 Level 1 + Level 2 discovery
  const federatedRecord = signedOpenHandleRecord({ handle: 'bob@federated.example', seq: 3 });
  const federatedUrls = [];
  const pinStore = new InMemoryOpenHandlePinStore();
  const federatedResult = await resolveVaseHandle('bob@federated.example', {
    apiUrl: 'https://handles.example',
    chain: LOTUS_REGTEST,
    pinStore,
    fetchImpl: async (url) => {
      const href = String(url);
      federatedUrls.push(href);
      if (href === 'https://federated.example/.well-known/handle.json') {
        return new Response(
          JSON.stringify({ version: 1, directory: 'https://dir.federated.example' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (href === 'https://dir.federated.example/api/v1/handles/bob') {
        return new Response(JSON.stringify(federatedRecord), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    },
  });
  assert.deepEqual(federatedUrls, [
    'https://federated.example/.well-known/handle.json',
    'https://dir.federated.example/api/v1/handles/bob',
  ]);
  assert.equal(federatedResult.handle, 'bob@federated.example');
  assert.equal(federatedResult.address, address);
  assert.equal(pinStore.get('bob@federated.example')?.max_seq, 3);

  // TOFU anti-rollback rejection when seq regresses
  const rolledBackRecord = signedOpenHandleRecord({ handle: 'bob@federated.example', seq: 2 });
  await assert.rejects(
    resolveVaseHandle('bob@federated.example', {
      chain: LOTUS_REGTEST,
      pinStore,
      fetchImpl: async (url) => {
        const href = String(url);
        if (href === 'https://federated.example/.well-known/handle.json') {
          return new Response(JSON.stringify({ version: 1 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(rolledBackRecord), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    }),
    /older record/,
  );

  // Offline / transport error
  await assert.rejects(
    resolveVaseHandle('alice', {
      apiUrl: 'https://handles.example',
      chain: LOTUS_REGTEST,
      fetchImpl: async () => {
        throw new Error('offline');
      },
    }),
    /Could not reach the handle directory/,
  );

  // Non-HTTPS directory URL rejected
  await assert.rejects(
    resolveVaseHandle('@alice', {
      apiUrl: 'http://handles.example',
      chain: LOTUS_REGTEST,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    }),
    /requires an HTTPS API URL/,
  );
});
