import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

const _fixtureChain = 'bip122:1234567890abcdef1234567890abcdef';

void main() {
  group('browser-connect/1 wallet_authenticate canonical vectors', () {
    test('reproduces 64-byte BIP-39 canonical vector byte-for-byte', () {
      final seed = HEX.decode(
        '000102030405060708090a0b0c0d0e0f'
        '101112131415161718191a1b1c1d1e1f'
        '202122232425262728292a2b2c2d2e2f'
        '303132333435363738393a3b3c3d3e3f',
      );
      const origin = 'https://lotus.net';
      const expectedPath =
          "m/13'/2057342934'/2109982340'/2052321508'/1513634846'";
      const expectedPrivkey =
          '6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919';
      const expectedPubkey =
          '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a';
      const nonce = '0123456789abcdef0123456789abcdef';
      const issuedAt = '2026-12-08T00:00:00Z';
      const expiresAt = '2026-12-08T00:05:00Z';
      const expectedChallenge =
          'browser-connect-auth/1\n'
          'origin:https://lotus.net\n'
          'nonce:0123456789abcdef0123456789abcdef\n'
          'issuedAt:2026-12-08T00:00:00Z\n'
          'expiresAt:2026-12-08T00:05:00Z\n'
          'action:login';
      const expectedDigest =
          'f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978';
      const expectedSignature =
          'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c8'
          '6b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f';

      final path = slip13DerivationPath(origin, index: 0);
      expect(path.path, equals(expectedPath));

      final key = deriveSlip13AuthKey(seed, origin, index: 0);
      try {
        expect(key.path, equals(expectedPath));
        expect(HEX.encode(key.secret), equals(expectedPrivkey));
        expect(key.pubkeyHex, equals(expectedPubkey));
      } finally {
        key.dispose();
      }
      expect(key.secret.every((b) => b == 0), isTrue);

      final challenge = canonicalAuthChallenge(
        origin: origin,
        nonce: nonce,
        issuedAt: issuedAt,
        expiresAt: expiresAt,
        action: WalletAuthenticateAction.login,
      );
      expect(challenge, equals(expectedChallenge));

      final digest = authChallengeDigest(
        origin: origin,
        nonce: nonce,
        issuedAt: issuedAt,
        expiresAt: expiresAt,
        action: WalletAuthenticateAction.login,
      );
      expect(HEX.encode(digest), equals(expectedDigest));

      final result = signAuthChallenge(
        seed: seed,
        origin: origin,
        nonce: nonce,
        issuedAt: issuedAt,
        expiresAt: expiresAt,
        action: WalletAuthenticateAction.login,
        auxRand: Uint8List(32),
        now: DateTime.utc(2026, 12, 8, 0, 1, 0),
        customerInfo: {'name': 'Ada Lovelace'},
      );
      expect(result.pubkey, equals(expectedPubkey));
      expect(result.signature, equals(expectedSignature));

      final json = result.toJson();
      expect(json['scheme'], equals('browser-connect-auth/1'));
      expect(json['pubkey'], equals(expectedPubkey));
      expect(json['signature'], equals(expectedSignature));
      expect(json.containsKey('chainAddresses'), isFalse);
      expect(json['customerInfo'], isA<Map<String, Object?>>());

      expect(
        verifyAuthChallenge(
          pubkey: result.pubkey,
          signature: result.signature,
          origin: origin,
          nonce: nonce,
          issuedAt: issuedAt,
          expiresAt: expiresAt,
          action: WalletAuthenticateAction.login,
        ),
        isTrue,
      );
    });

    test(
      'reproduces shared auth vectors (including canonical chainAddresses) and rejects tampering',
      () {
        final raw = File(
          '../typescript/browser-connect/vectors/auth.json',
        ).readAsStringSync();
        final decoded = jsonDecode(raw) as Map<String, Object?>;
        final vectors = (decoded['vectors'] as List<Object?>)
            .cast<Map<String, Object?>>();
        expect(vectors.length, greaterThanOrEqualTo(3));

        for (final vec in vectors) {
          final seed = HEX.decode(vec['seed'] as String);
          final origin = vec['origin'] as String;
          final nonce = vec['nonce'] as String;
          final issuedAt = vec['issuedAt'] as String;
          final expiresAt = vec['expiresAt'] as String;
          final action = WalletAuthenticateAction.tryParse(vec['action'])!;
          final chainAddresses =
              (vec['chainAddresses'] as Map<String, Object?>?)?.map(
                (k, v) => MapEntry(k, v as String),
              );

          final canonical = canonicalAuthChallenge(
            origin: origin,
            nonce: nonce,
            issuedAt: issuedAt,
            expiresAt: expiresAt,
            action: action,
            chainAddresses: chainAddresses,
          );
          expect(canonical, equals(vec['canonicalChallenge']));

          final digest = authChallengeDigest(
            origin: origin,
            nonce: nonce,
            issuedAt: issuedAt,
            expiresAt: expiresAt,
            action: action,
            chainAddresses: chainAddresses,
          );
          expect(HEX.encode(digest), equals(vec['digest']));

          final signed = signAuthChallenge(
            seed: seed,
            origin: origin,
            nonce: nonce,
            issuedAt: issuedAt,
            expiresAt: expiresAt,
            action: action,
            auxRand: Uint8List(32),
            now: DateTime.utc(2026, 12, 8, 0, 1, 0),
            chainAddresses: chainAddresses,
          );
          expect(signed.pubkey, equals(vec['pubkey']));
          expect(signed.signature, equals(vec['signature']));

          expect(
            verifyAuthChallenge(
              pubkey: signed.pubkey,
              signature: signed.signature,
              origin: origin,
              nonce: nonce,
              issuedAt: issuedAt,
              expiresAt: expiresAt,
              action: action,
              chainAddresses: chainAddresses,
            ),
            isTrue,
          );

          if (chainAddresses != null) {
            final firstKey = chainAddresses.keys.first;
            // Mutated address MUST fail
            expect(
              verifyAuthChallenge(
                pubkey: signed.pubkey,
                signature: signed.signature,
                origin: origin,
                nonce: nonce,
                issuedAt: issuedAt,
                expiresAt: expiresAt,
                action: action,
                chainAddresses: {
                  ...chainAddresses,
                  firstKey: 'lotus_16PSJLkXR5e6XrC1jNHxaeu1EvvNkYFYGdtuRUajm',
                },
              ),
              isFalse,
            );
            // Added chain entry MUST fail
            expect(
              verifyAuthChallenge(
                pubkey: signed.pubkey,
                signature: signed.signature,
                origin: origin,
                nonce: nonce,
                issuedAt: issuedAt,
                expiresAt: expiresAt,
                action: action,
                chainAddresses: {
                  ...chainAddresses,
                  'eip155:137': '0x0000000000000000000000000000000000001234',
                },
              ),
              isFalse,
            );
            // Removed entry MUST fail
            expect(
              verifyAuthChallenge(
                pubkey: signed.pubkey,
                signature: signed.signature,
                origin: origin,
                nonce: nonce,
                issuedAt: issuedAt,
                expiresAt: expiresAt,
                action: action,
                chainAddresses: {firstKey: chainAddresses[firstKey]!},
              ),
              isFalse,
            );
            // Removed chainAddresses completely MUST fail
            expect(
              verifyAuthChallenge(
                pubkey: signed.pubkey,
                signature: signed.signature,
                origin: origin,
                nonce: nonce,
                issuedAt: issuedAt,
                expiresAt: expiresAt,
                action: action,
              ),
              isFalse,
            );
          } else {
            // Injecting chainAddresses on a signature created without them MUST fail
            expect(
              verifyAuthChallenge(
                pubkey: signed.pubkey,
                signature: signed.signature,
                origin: origin,
                nonce: nonce,
                issuedAt: issuedAt,
                expiresAt: expiresAt,
                action: action,
                chainAddresses: {_fixtureChain: 'xpi1injected'},
              ),
              isFalse,
            );
          }
        }
      },
    );

    test('reproduces 32-byte root32 canonical vector byte-for-byte', () {
      final seed = HEX.decode(
        '000102030405060708090a0b0c0d0e0f'
        '101112131415161718191a1b1c1d1e1f',
      );
      const origin = 'https://example.org';
      const expectedPath =
          "m/13'/1487562129'/1744981026'/2145194563'/2089401305'";
      const expectedPrivkey =
          '5625fa4f6c532fba755a3013e48ad20c37804f5e09d65de555b2ad6d52976903';
      const expectedPubkey =
          'afbbb2a2f08df17c870ca2ad8edea6e0a7c6a5b1c0cda94b588dbb7534bc7d8e';
      const nonce = 'r0ot32_Test-Nonce_0123456789abcdef012345678';
      const issuedAt = '2026-12-08T00:00:00Z';
      const expiresAt = '2026-12-08T00:05:00Z';
      const expectedDigest =
          'dea092c32ade201e1d0406e345bfa4e358c9230e7a45a3d97f48e9d19eda51e6';
      const expectedSignature =
          'b48f6341eb49ee75b823f36ed396cc4e0695b313c7f272016bd460f063405f72'
          '6992242034ba8bd8570db3678411ff6d6fed06fad16be6962e999b9f043f5ce3';

      final path = slip13DerivationPath(origin, index: 0);
      expect(path.path, equals(expectedPath));

      final key = deriveSlip13AuthKey(seed, origin, index: 0);
      try {
        expect(HEX.encode(key.secret), equals(expectedPrivkey));
        expect(key.pubkeyHex, equals(expectedPubkey));
      } finally {
        key.dispose();
      }

      final digest = authChallengeDigest(
        origin: origin,
        nonce: nonce,
        issuedAt: issuedAt,
        expiresAt: expiresAt,
        action: WalletAuthenticateAction.login,
      );
      expect(HEX.encode(digest), equals(expectedDigest));

      final result = signAuthChallenge(
        seed: seed,
        origin: origin,
        nonce: nonce,
        issuedAt: issuedAt,
        expiresAt: expiresAt,
        action: WalletAuthenticateAction.login,
        auxRand: Uint8List(32),
        now: DateTime.utc(2026, 12, 8, 0, 1, 0),
      );
      expect(result.pubkey, equals(expectedPubkey));
      expect(result.signature, equals(expectedSignature));

      expect(
        verifyAuthChallenge(
          pubkey: result.pubkey,
          signature: result.signature,
          origin: origin,
          nonce: nonce,
          issuedAt: issuedAt,
          expiresAt: expiresAt,
          action: WalletAuthenticateAction.login,
        ),
        isTrue,
      );
    });
  });

  group('timestamps, nonce, and lotus-auth://auth/v1 validation', () {
    final now = DateTime.utc(2026, 12, 8, 0, 1, 0);

    String makeUri({
      String origin = 'https://lotus.net',
      String callback = 'https://lotus.net/api/auth/callback',
      String nonce = '0123456789abcdef0123456789abcdef',
      String issuedAt = '2026-12-08T00:00:00Z',
      String expiresAt = '2026-12-08T00:05:00Z',
      String? action = 'login',
      String? statement = 'Sign in to Lotus',
      String? requestedChains,
      String? requestedFields,
      String? requiredFields,
    }) {
      final params = <String, String>{
        'origin': origin,
        'nonce': nonce,
        'issuedAt': issuedAt,
        'expiresAt': expiresAt,
        'callback': callback,
        'action': ?action,
        'statement': ?statement,
        'requestedChains': ?requestedChains,
        'requestedFields': ?requestedFields,
        'requiredFields': ?requiredFields,
      };
      return Uri(
        scheme: 'lotus-auth',
        host: 'auth',
        path: '/v1',
        queryParameters: params,
      ).toString();
    }

    test('emits integer-second Z and parses 0..6 fractional digits', () {
      expect(
        formatAuthTimestamp(DateTime.utc(2026, 12, 8, 1, 2, 3, 456, 789)),
        equals('2026-12-08T01:02:03Z'),
      );
      for (final ts in [
        '2026-12-08T00:00:00Z',
        '2026-12-08T00:00:00.1Z',
        '2026-12-08T00:00:00.123Z',
        '2026-12-08T00:00:00.123456Z',
      ]) {
        expect(() => parseAuthTimestamp(ts), returnsNormally);
      }
      for (final bad in [
        '2026-12-08T00:00:00.1234567Z',
        '2026-12-08T00:00:00+00:00',
        '2026-02-30T00:00:00Z',
      ]) {
        expect(
          () => parseAuthTimestamp(bad),
          throwsA(isA<BrowserConnectAuthException>()),
        );
      }
    });

    test(
      'enforces 32-char nonce regex, <=10m lifetime, CAIP-2, and customerInfo allowlist',
      () {
        // Valid URI with canonical CAIP-2 and requiredFields subset of requestedFields
        final parsed = parseLotusAuthUri(
          makeUri(
            requestedChains: _fixtureChain,
            requestedFields: 'name,email',
            requiredFields: 'email',
          ),
          now: now,
        );
        expect(parsed.hasExpandedScope, isTrue);
        expect(parsed.requestedChains, equals([_fixtureChain]));
        expect(parsed.requestedFields, equals(['name', 'email']));
        expect(parsed.requiredFields, equals(['email']));

        // Nonce < 32 chars (e.g. 31 chars) rejected
        expect(
          () => parseLotusAuthUri(makeUri(nonce: 'a' * 31), now: now),
          throwsA(isA<BrowserConnectAuthException>()),
        );

        // Nonce with invalid chars ('.' or '~') rejected
        expect(
          () => parseLotusAuthUri(
            makeUri(nonce: '0123456789abcdef.123456789abcdef'),
            now: now,
          ),
          throwsA(isA<BrowserConnectAuthException>()),
        );

        // Lifetime > 10m rejected
        expect(
          () => parseLotusAuthUri(
            makeUri(
              issuedAt: '2026-12-08T00:00:00Z',
              expiresAt: '2026-12-08T00:10:01Z',
            ),
            now: now,
          ),
          throwsA(isA<BrowserConnectAuthException>()),
        );

        // requiredFields not in requestedFields rejected
        expect(
          () => parseLotusAuthUri(
            makeUri(requestedFields: 'name', requiredFields: 'email'),
            now: now,
          ),
          throwsA(isA<BrowserConnectAuthException>()),
        );

        // requiredFields without requestedFields rejected
        expect(
          () => parseLotusAuthUri(makeUri(requiredFields: 'email'), now: now),
          throwsA(isA<BrowserConnectAuthException>()),
        );

        // Unknown customerInfo field rejected
        expect(
          () =>
              parseLotusAuthUri(makeUri(requestedFields: 'name,ssn'), now: now),
          throwsA(isA<BrowserConnectAuthException>()),
        );

        for (final retired in [
          'bip122:lotus',
          'bip122:000000000abc0cde58ee7e919d3d4de1',
        ]) {
          expect(
            () =>
                parseLotusAuthUri(makeUri(requestedChains: retired), now: now),
            throwsA(
              isA<BrowserConnectAuthException>().having(
                (error) => error.message,
                'message',
                contains('identifier is retired'),
              ),
            ),
          );
        }

        // Cross-origin callback rejected with originMismatch
        expect(
          () => parseLotusAuthUri(
            makeUri(callback: 'https://evil.example/steal'),
            now: now,
          ),
          throwsA(
            isA<BrowserConnectAuthException>().having(
              (e) => e.code,
              'code',
              BrowserConnectAuthErrorCode.originMismatch,
            ),
          ),
        );
      },
    );
  });
}
