import test from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { blake3 } from '@noble/hashes/blake3';
import { unverifiedRelayedOrigin } from '@givelotus/browser-connect/wallet';
import {
  LOTUS_MESSAGE_CHAIN_IDS,
  LOTUS_MESSAGE_SIGNING_SCHEME,
  compactSizeBytes,
  handleSignMessageRequest,
  lotusMessageDigest,
  signLotusMessageWithKey,
  verifyLotusMessageSignature,
} from '../src/lotus-message-signing.js';
import {
  SUPPORTED_METHODS,
  validateBrowserConnectRequest,
} from '../extension/background.js';

const REGTEST_VECTOR = {
  chainId: '244898178ea06f0573852df89bc01ad80a65953abe6450d9bdf860ec5b2a5d7a',
  message: '  Lotus message\nwith whitespace\t',
  expectedDigest: '1180861576413a4c43b9722323aa65ada5c77c4ec307ba4e3bc94f0cff84f583',
  secretKey: (() => {
    const k = new Uint8Array(32);
    k[31] = 1;
    return k;
  })(),
  expectedSignature:
    'H0ucTgHG3yWQQgBcx3/IZbHdVojDWSUaZdRCW0wGJbZaENsGdUPs4fBQ1iQ/17FWEh4LmrVRAAqTDwTp4vPmtcg=',
  expectedPubkey: '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
};

test('docs/lotus/message-signing.md regtest vector matches digest, signature, and recovery byte-for-byte', () => {
  const digest = lotusMessageDigest(REGTEST_VECTOR.chainId, REGTEST_VECTOR.message);
  assert.equal(bytesToHex(digest), REGTEST_VECTOR.expectedDigest);

  const signed = signLotusMessageWithKey({
    secretKey: REGTEST_VECTOR.secretKey,
    chainId: REGTEST_VECTOR.chainId,
    message: REGTEST_VECTOR.message,
  });
  assert.equal(signed.scheme, LOTUS_MESSAGE_SIGNING_SCHEME);
  assert.equal(signed.digestHex, REGTEST_VECTOR.expectedDigest);
  assert.equal(signed.signature, REGTEST_VECTOR.expectedSignature);
  assert.equal(signed.pubkey, REGTEST_VECTOR.expectedPubkey);

  const verified = verifyLotusMessageSignature({
    chainId: REGTEST_VECTOR.chainId,
    message: REGTEST_VECTOR.message,
    signature: signed.signature,
    expectedPubkeyHex: REGTEST_VECTOR.expectedPubkey,
  });
  assert.equal(verified.pubkey, REGTEST_VECTOR.expectedPubkey);
  assert.equal(verified.digestHex, REGTEST_VECTOR.expectedDigest);
});

test('compactSizeBytes handles 252/253 and 65535/65536 boundaries', () => {
  assert.deepEqual([...compactSizeBytes(0)], [0]);
  assert.deepEqual([...compactSizeBytes(22)], [22]);
  assert.deepEqual([...compactSizeBytes(252)], [252]);
  assert.deepEqual([...compactSizeBytes(253)], [253, 253, 0]);
  assert.deepEqual([...compactSizeBytes(0xffff)], [253, 0xff, 0xff]);
  assert.deepEqual([...compactSizeBytes(0x10000)], [254, 0, 0, 1, 0]);
});

test('digest is strictly chain-bound and preserves whitespace and embedded NULs', () => {
  const dReg = bytesToHex(lotusMessageDigest(LOTUS_MESSAGE_CHAIN_IDS.regtest, 'hello'));
  const dTest = bytesToHex(lotusMessageDigest(LOTUS_MESSAGE_CHAIN_IDS.testnet, 'hello'));
  const dMain = bytesToHex(lotusMessageDigest(LOTUS_MESSAGE_CHAIN_IDS.mainnet, 'hello'));
  assert.notEqual(dReg, dTest);
  assert.notEqual(dTest, dMain);
  assert.notEqual(dReg, dMain);

  const dTrimmed = bytesToHex(lotusMessageDigest(LOTUS_MESSAGE_CHAIN_IDS.testnet, 'hello'));
  const dSpaced = bytesToHex(lotusMessageDigest(LOTUS_MESSAGE_CHAIN_IDS.testnet, ' hello '));
  const dNul = bytesToHex(lotusMessageDigest(LOTUS_MESSAGE_CHAIN_IDS.testnet, 'hello\0'));
  assert.notEqual(dTrimmed, dSpaced);
  assert.notEqual(dTrimmed, dNul);
});

test('extension background advertises and validates wallet_signMessage', () => {
  assert.ok(SUPPORTED_METHODS.includes('wallet_signMessage'));
  const validated = validateBrowserConnectRequest({
    protocol: 'browser-connect/1',
    id: 'msg-req-1',
    method: 'wallet_signMessage',
    params: {
      message: 'Lotus handle binding\nBind @alice',
      network: 'testnet',
    },
  });
  assert.equal(validated.method, 'wallet_signMessage');
  assert.equal(validated.params.network, 'testnet');
});

function createMockWallet({ network = 'regtest', address = 'rxpi1p' + 'q'.repeat(60) } = {}) {
  const secret = Uint8Array.from(REGTEST_VECTOR.secretKey);
  return {
    chainIdentifier: `lotus-${network}`,
    chainId: LOTUS_MESSAGE_CHAIN_IDS[network],
    localReceiveAddress() {
      return { raw: address };
    },
    resolveMessageSigningAddress(requested) {
      if (!requested) return { address, branch: 0, index: 0 };
      if (requested.toLowerCase() === address.toLowerCase()) {
        return { address, branch: 0, index: 0 };
      }
      throw new Error('The requested address does not belong to this wallet.');
    },
    withAddressSecret(_branch, _index, fn) {
      const copy = Uint8Array.from(secret);
      try {
        return fn(copy);
      } finally {
        copy.fill(0);
      }
    },
  };
}

test('handleSignMessageRequest requires explicit user approval and signs when approved', async () => {
  const wallet = createMockWallet({ network: 'regtest' });
  const approvals = [];

  const res = await handleSignMessageRequest(
    {
      protocol: 'browser-connect/1',
      id: 'sign-1',
      method: 'wallet_signMessage',
      params: {
        message: REGTEST_VECTOR.message,
        network: 'regtest',
      },
    },
    { verifiedOrigin: 'https://lotus.net' },
    {
      walletName: 'Vase',
      getWallet: async () => wallet,
      approve: async (details) => {
        approvals.push(details);
        return { approved: true };
      },
    },
  );

  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].origin, 'https://lotus.net');
  assert.equal(approvals[0].address, wallet.localReceiveAddress().raw);
  assert.equal(approvals[0].network, 'regtest');
  assert.equal(approvals[0].message, REGTEST_VECTOR.message);

  assert.ok('result' in res);
  assert.equal(res.result.signature, REGTEST_VECTOR.expectedSignature);
  assert.equal(res.result.address, wallet.localReceiveAddress().raw);
  assert.equal(res.result.pubkey, REGTEST_VECTOR.expectedPubkey);
  assert.equal(res.result.scheme, LOTUS_MESSAGE_SIGNING_SCHEME);
  assert.equal(bytesToHex(blake3(hexToBytes(res.result.pubkey))).length, 64);
});

test('handleSignMessageRequest rejects cleanly on user denial, locked wallet, wrong network, or foreign address', async () => {
  const wallet = createMockWallet({ network: 'testnet', address: 'txpi1p' + 'q'.repeat(60) });

  // 1. User rejects
  const denied = await handleSignMessageRequest(
    {
      protocol: 'browser-connect/1',
      id: 'sign-deny',
      method: 'wallet_signMessage',
      params: { message: 'hello', network: 'testnet' },
    },
    { verifiedOrigin: 'https://lotus.net' },
    {
      getWallet: async () => wallet,
      approve: async () => ({ approved: false }),
    },
  );
  assert.equal(denied.error.code, 'user_rejected');

  // 2. Locked wallet
  const locked = await handleSignMessageRequest(
    {
      protocol: 'browser-connect/1',
      id: 'sign-locked',
      method: 'wallet_signMessage',
      params: { message: 'hello' },
    },
    { verifiedOrigin: 'https://lotus.net' },
    {
      getWallet: async () => null,
      approve: async () => {
        throw new Error('approve must not be called when locked');
      },
    },
  );
  assert.equal(locked.error.code, 'wallet_locked');

  // 3. Network mismatch
  const wrongNet = await handleSignMessageRequest(
    {
      protocol: 'browser-connect/1',
      id: 'sign-net',
      method: 'wallet_signMessage',
      params: { message: 'hello', network: 'mainnet' },
    },
    { verifiedOrigin: 'https://lotus.net' },
    {
      getWallet: async () => wallet,
      approve: async () => {
        throw new Error('approve must not be called on network mismatch');
      },
    },
  );
  assert.equal(wrongNet.error.code, 'invalid_request');

  // 4. Foreign address
  const foreignAddr = await handleSignMessageRequest(
    {
      protocol: 'browser-connect/1',
      id: 'sign-addr',
      method: 'wallet_signMessage',
      params: { message: 'hello', address: 'txpi1p' + 'z'.repeat(60), network: 'testnet' },
    },
    { verifiedOrigin: 'https://lotus.net' },
    {
      getWallet: async () => wallet,
      approve: async () => {
        throw new Error('approve must not be called for foreign address');
      },
    },
  );
  assert.equal(foreignAddr.error.code, 'invalid_request');

  // 5. Unverified relayed origin marks approval payload with unverifiedOrigin: true
  let seenUnverifiedApproval = null;
  const relayedRes = await handleSignMessageRequest(
    {
      protocol: 'browser-connect/1',
      id: 'sign-relayed-unverified',
      method: 'wallet_signMessage',
      params: { message: 'hello from unverified relay' },
    },
    { originAttestation: unverifiedRelayedOrigin('sess-1', 'https://xpi.win') },
    {
      getWallet: async () => wallet,
      approve: async (info) => {
        seenUnverifiedApproval = info;
        return { approved: false };
      },
    },
  );
  assert.equal(relayedRes.error.code, 'user_rejected');
  assert.equal(seenUnverifiedApproval.origin, 'https://xpi.win');
  assert.equal(seenUnverifiedApproval.unverifiedOrigin, true);
  assert.equal(seenUnverifiedApproval.originAttestation.kind, 'unverified-relayed');
});
