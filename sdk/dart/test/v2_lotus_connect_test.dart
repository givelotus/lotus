import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

void main() {
  group('browser-connect/1 wallet_authenticate canonical vector', () {
    test('reproduces docs/lotus/browser-connect.md:785-816 byte-for-byte', () {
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
      );
      expect(result.pubkey, equals(expectedPubkey));
      expect(result.signature, equals(expectedSignature));

      final json = result.toJson();
      expect(json['scheme'], equals('browser-connect-auth/1'));
      expect(json['pubkey'], equals(expectedPubkey));
      expect(json['signature'], equals(expectedSignature));
      expect(json['origin'], equals(origin));
      expect(json['nonce'], equals(nonce));
      expect(json['issuedAt'], equals(issuedAt));
      expect(json['expiresAt'], equals(expiresAt));
      expect(json['action'], equals('login'));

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

      // Mutating action or origin fails verification
      expect(
        verifyAuthChallenge(
          pubkey: result.pubkey,
          signature: result.signature,
          origin: origin,
          nonce: nonce,
          issuedAt: issuedAt,
          expiresAt: expiresAt,
          action: WalletAuthenticateAction.signup,
        ),
        isFalse,
      );
      expect(
        verifyAuthChallenge(
          pubkey: result.pubkey,
          signature: result.signature,
          origin: 'https://other.example',
          nonce: nonce,
          issuedAt: issuedAt,
          expiresAt: expiresAt,
          action: WalletAuthenticateAction.login,
        ),
        isFalse,
      );
    });
  });

  group('lotus-auth://auth/v1 URI parsing & negative cases', () {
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
      };
      return Uri(
        scheme: 'lotus-auth',
        host: 'auth',
        path: '/v1',
        queryParameters: params,
      ).toString();
    }

    test('parses valid HTTPS lotus-auth://auth/v1 URI', () {
      final parsed = parseLotusAuthUri(makeUri(), now: now);
      expect(parsed.origin, 'https://lotus.net');
      expect(parsed.domain, 'lotus.net');
      expect(parsed.action, WalletAuthenticateAction.login);
      expect(parsed.statement, 'Sign in to Lotus');
      expect(parsed.callback.toString(), 'https://lotus.net/api/auth/callback');
      expect(parsed.hasExpandedScope, isFalse);
    });

    test('rejects HTTP loopback unless explicitly enabled', () {
      final loopbackUri = makeUri(
        origin: 'http://127.0.0.1:18477',
        callback: 'http://127.0.0.1:18477/callback',
      );
      expect(
        () => parseLotusAuthUri(loopbackUri, now: now),
        throwsA(
          isA<BrowserConnectAuthException>().having(
            (e) => e.code,
            'code',
            BrowserConnectAuthErrorCode.invalidRequest,
          ),
        ),
      );
      final parsed = parseLotusAuthUri(
        loopbackUri,
        allowLoopbackHttp: true,
        now: now,
      );
      expect(parsed.origin, 'http://127.0.0.1:18477');
      expect(parsed.callback.toString(), 'http://127.0.0.1:18477/callback');
    });

    test('rejects cross-origin callback, expired challenge, short nonce, bad action, and bidi statement', () {
      // Cross-origin callback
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

      // Expired
      expect(
        () => parseLotusAuthUri(
          makeUri(
            issuedAt: '2026-12-07T23:55:00Z',
            expiresAt: '2026-12-08T00:00:00Z',
          ),
          now: now,
        ),
        throwsA(
          isA<BrowserConnectAuthException>().having(
            (e) => e.code,
            'code',
            BrowserConnectAuthErrorCode.expired,
          ),
        ),
      );

      // Nonce < 16 chars
      expect(
        () => parseLotusAuthUri(makeUri(nonce: 'short'), now: now),
        throwsA(
          isA<BrowserConnectAuthException>().having(
            (e) => e.code,
            'code',
            BrowserConnectAuthErrorCode.invalidRequest,
          ),
        ),
      );

      // Invalid action
      expect(
        () => parseLotusAuthUri(makeUri(action: 'spend'), now: now),
        throwsA(
          isA<BrowserConnectAuthException>().having(
            (e) => e.code,
            'code',
            BrowserConnectAuthErrorCode.invalidRequest,
          ),
        ),
      );

      // Statement with bidi override
      expect(
        () => parseLotusAuthUri(
          makeUri(statement: 'hello\u202eworld'),
          now: now,
        ),
        throwsA(
          isA<BrowserConnectAuthException>().having(
            (e) => e.code,
            'code',
            BrowserConnectAuthErrorCode.invalidRequest,
          ),
        ),
      );

      // Expanded scope flag detected
      final withChains = parseLotusAuthUri(
        makeUri(requestedChains: 'bip122:1974af31d01f0a6fdc73ce1d3cd26074'),
        now: now,
      );
      expect(withChains.hasExpandedScope, isTrue);
    });
  });
}
