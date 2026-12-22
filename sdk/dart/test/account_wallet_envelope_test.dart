import 'dart:convert';
import 'dart:typed_data';

import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/opaque_client.dart' show encodeBase64UrlNoPad;
import 'package:test/test.dart';

void main() {
  const accountId = '10000000-0000-4000-8000-000000000001';
  const credentialId = '10000000-0000-4000-8000-000000000002';
  const prfCredentialId = '10000000-0000-4000-8000-000000000099';
  final chain = WalletChainIdentity(
    profileId: 'lotus-public-testnet-2',
    chainId: 'a' * 64,
    genesis: 'b' * 64,
    checkpoint: 'c' * 64,
  );

  Uint8List makeSeed() =>
      Uint8List.fromList(List<int>.generate(32, (i) => i + 1));

  Uint8List makeExportKey() =>
      Uint8List.fromList(List<int>.generate(64, (i) => (i * 3 + 7) & 0xff));

  Uint8List makePrfKey() =>
      Uint8List.fromList(List<int>.generate(32, (i) => (i * 5 + 11) & 0xff));

  group('Vase PWA cross-language golden vector parity', () {
    // Generated directly by Node.js running wallets/vase-web/src/account-wallet-envelope.js.
    const expectedWalletId = 'e1edad94-0745-8a93-841b-2d4fac0de36b';
    const expectedPrfInputHex =
        '7fea4578460ebd1a5a744357eec64a118dcac7b0edf79b60ad437da5d7cca89d';
    const expectedDigest =
        'd613ae160d08e90af7bc07635ff5e7b48488c398c022e3d2dc15693a27c850e0';
    const pwaEnvelopeJson = <String, dynamic>{
      'Version': 1,
      'SeedNonce': 'PUbQLdAMYQn7r9Zc',
      'SeedCiphertext':
          'Z8WE1PCvys0TkgYcLuKItL4i+AoUbVwLkuRjwz0/aogS4kaQUZHn7joRtgReyrEr',
      'Wraps': [
        {
          'Kind': 'opaque-export',
          'CredentialID': '10000000-0000-4000-8000-000000000002',
          'KeyEpoch': 1,
          'Salt': 'F4OYrjmY8L6YVxaoxUnEMkDolBXggD8WXeX3Qj7wtj0=',
          'Nonce': 'PebkUdRZLU9YMaJu',
          'Ciphertext':
              'aLk7ncYjii/L7SBmPOsDezF6KkjN42TS3s8hSrWmxLWyx+9nWT3VkPnGFO2DlKMf',
        },
      ],
    };

    test('deriveAccountWalletId matches Vase PWA byte-for-byte', () {
      final derived = deriveAccountWalletId(
        accountId: accountId,
        chain: chain,
        seed: makeSeed(),
      );
      expect(derived, equals(expectedWalletId));
    });

    test('walletPrfInput matches Vase PWA byte-for-byte', () {
      final prf = walletPrfInput();
      final hex = prf.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
      expect(hex, equals(expectedPrfInputHex));
    });

    test('unlocks Vase PWA envelope and matches canonical digest', () {
      final envelope = WalletEnvelope.fromJson(pwaEnvelopeJson);
      expect(walletEnvelopeDigest(envelope), equals(expectedDigest));
      expect(envelope.hasState, isFalse);

      final scope = WalletScope(
        accountId: accountId,
        walletId: expectedWalletId,
        profileId: chain.profileId,
        chainId: chain.chainId,
        genesis: chain.genesis,
        checkpoint: chain.checkpoint,
      );
      final unlocked = unlockWalletEnvelope(
        scope,
        envelope,
        WalletWrapCredential(
          kind: wrapKindOpaque,
          credentialId: credentialId,
          keyEpoch: 1,
          secret: makeExportKey(),
        ),
      );
      try {
        expect(unlocked.seed, equals(makeSeed()));
        expect(unlocked.dek.length, equals(32));
        expect(unlocked.stateBytes, isNull);
      } finally {
        unlocked.clearSecrets();
      }
    });
  });

  group('Envelope creation, StateCiphertext, and wrap management', () {
    late WalletScope scope;

    setUp(() {
      final walletId = deriveAccountWalletId(
        accountId: accountId,
        chain: chain,
        seed: makeSeed(),
      );
      scope = WalletScope(
        accountId: accountId,
        walletId: walletId,
        profileId: chain.profileId,
        chainId: chain.chainId,
        genesis: chain.genesis,
        checkpoint: chain.checkpoint,
      );
    });

    test('round-trips seed and optional StateCiphertext under same DEK', () {
      final statePayload = Uint8List.fromList(
        utf8.encode('protobuf-wallet-state-bundle-v1-bytes'),
      );
      final cred = WalletWrapCredential(
        kind: wrapKindOpaque,
        credentialId: credentialId,
        keyEpoch: 1,
        secret: makeExportKey(),
      );
      final envelope = createWalletEnvelope(
        scope,
        makeSeed(),
        cred,
        stateBytes: statePayload,
      );
      expect(envelope.hasState, isTrue);
      expect(envelope.toJson().containsKey('StateNonce'), isTrue);
      expect(envelope.toJson().containsKey('StateCiphertext'), isTrue);

      final unlocked = unlockWalletEnvelope(scope, envelope, cred);
      try {
        expect(unlocked.seed, equals(makeSeed()));
        expect(unlocked.stateBytes, equals(statePayload));

        // Update state without re-wrapping DEK.
        final updatedPayload = Uint8List.fromList(utf8.encode('updated-state'));
        final updated = updateWalletEnvelopeState(
          scope,
          envelope,
          unlocked,
          updatedPayload,
        );
        final reopened = unlockWalletEnvelope(scope, updated, cred);
        try {
          expect(reopened.seed, equals(makeSeed()));
          expect(reopened.stateBytes, equals(updatedPayload));
        } finally {
          reopened.clearSecrets();
        }
      } finally {
        unlocked.clearSecrets();
      }
    });

    test(
      'enrolls and removes secondary WebAuthn PRF wrap, refuses removing last OPAQUE wrap',
      () {
        final opaqueCred = WalletWrapCredential(
          kind: wrapKindOpaque,
          credentialId: credentialId,
          keyEpoch: 1,
          secret: makeExportKey(),
        );
        final prfCred = WalletWrapCredential(
          kind: wrapKindWebAuthnPrf,
          credentialId: prfCredentialId,
          keyEpoch: 1,
          secret: makePrfKey(),
        );

        final initial = createWalletEnvelope(scope, makeSeed(), opaqueCred);
        final unlocked = unlockWalletEnvelope(scope, initial, opaqueCred);
        try {
          final enrolled = enrollWalletWrap(scope, initial, unlocked, prfCred);
          expect(enrolled.wraps.length, equals(2));

          // Unlock with PRF wrap.
          final prfOpened = unlockWalletEnvelope(scope, enrolled, prfCred);
          try {
            expect(prfOpened.seed, equals(makeSeed()));
          } finally {
            prfOpened.clearSecrets();
          }

          // Cannot remove the only OPAQUE wrap.
          expect(
            () => removeWalletWrap(scope, enrolled, unlocked, credentialId),
            throwsA(isA<InvalidWalletEnvelopeException>()),
          );

          // Removing the PRF wrap succeeds.
          final trimmed = removeWalletWrap(
            scope,
            enrolled,
            unlocked,
            prfCredentialId,
          );
          expect(trimmed.wraps.length, equals(1));
        } finally {
          unlocked.clearSecrets();
        }
      },
    );

    test('rejects wrong credential, tampered scope, and oversized state', () {
      final cred = WalletWrapCredential(
        kind: wrapKindOpaque,
        credentialId: credentialId,
        keyEpoch: 1,
        secret: makeExportKey(),
      );
      final envelope = createWalletEnvelope(scope, makeSeed(), cred);

      // Wrong export key fails unlock.
      final wrongSecret = makeExportKey()..[0] ^= 0xff;
      expect(
        () => unlockWalletEnvelope(
          scope,
          envelope,
          WalletWrapCredential(
            kind: wrapKindOpaque,
            credentialId: credentialId,
            keyEpoch: 1,
            secret: wrongSecret,
          ),
        ),
        throwsA(isA<WalletEnvelopeUnlockException>()),
      );

      // Tampered checkpoint fails AAD authentication.
      final wrongScope = WalletScope(
        accountId: scope.accountId,
        walletId: scope.walletId,
        profileId: scope.profileId,
        chainId: scope.chainId,
        genesis: scope.genesis,
        checkpoint: 'd' * 64,
      );
      expect(
        () => unlockWalletEnvelope(wrongScope, envelope, cred),
        throwsA(isA<WalletEnvelopeUnlockException>()),
      );

      // State > 256 KiB rejected.
      expect(
        () => createWalletEnvelope(
          scope,
          makeSeed(),
          cred,
          stateBytes: Uint8List(maxWalletStatePlaintextBytes + 1),
        ),
        throwsA(isA<InvalidWalletEnvelopeException>()),
      );

      // Partial StateNonce without StateCiphertext rejected.
      final brokenJson = envelope.toJson()..['StateNonce'] = 'PUbQLdAMYQn7r9Zc';
      expect(
        () => WalletEnvelope.fromJson(brokenJson),
        throwsA(isA<InvalidWalletEnvelopeException>()),
      );
    });

    test('decodeOpaqueExportKey validates 86-char unpadded base64url', () {
      final key = makeExportKey();
      final b64 = encodeBase64UrlNoPad(key);
      expect(decodeOpaqueExportKey(b64), equals(key));
      expect(
        () => decodeOpaqueExportKey('$b64='),
        throwsA(isA<InvalidWalletEnvelopeException>()),
      );
    });
  });
}
