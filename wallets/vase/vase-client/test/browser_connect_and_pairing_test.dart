import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/theme.dart';
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/utils/payment.dart';

import 'support/v2_fixture.dart';

void main() {
  group('unified Lotus backend configuration', () {
    test('pins unified wallet.lotus.net origin and lotus-public-testnet-2', () {
      expect(constants.unifiedWalletOrigin, 'https://wallet.lotus.net');
      expect(constants.publicTestnetProfileId, 'lotus-public-testnet-2');
      expect(constants.defaultPairingBouncerUrl, 'https://wallet.lotus.net');
    });
  });

  group('browser-connect/1 deep-link and Universal Link handler', () {
    test('parses lotus-auth:// Sign in with Vase link with same-origin HTTPS callback', () {
      const link =
          'lotus-auth://auth/v1?origin=https%3A%2F%2Flotus.net&callback=https%3A%2F%2Flotus.net%2Fcitizens%2Fcallback%3Ftab%3Dwallet&nonce=abc123&state=st42&app=Lotusia';
      expect(isBrowserConnectLink(link), isTrue);

      final req = parseBrowserConnectLink(link);
      expect(req.action, BrowserConnectAction.auth);
      expect(req.origin, 'https://lotus.net');
      expect(req.displayHost, 'lotus.net');
      expect(req.nonce, 'abc123');
      expect(req.state, 'st42');
      expect(req.appName, 'Lotusia');
    });

    test('parses https://wallet.lotus.net/auth Universal Link for payout sharing', () {
      const link =
          'https://wallet.lotus.net/auth?action=payout&origin=https%3A%2F%2Fshop.example&callback=https%3A%2F%2Fshop.example%2Fpayout&requestedChains=lotus,xpi&preferPaymentCode=true';
      expect(isBrowserConnectLink(link), isTrue);

      final req = parseBrowserConnectLink(link);
      expect(req.action, BrowserConnectAction.payout);
      expect(req.origin, 'https://shop.example');
      expect(req.requestedChains, ['lotus', 'xpi']);
      expect(req.preferPaymentCode, isTrue);
    });

    test('rejects non-HTTPS, cross-origin, or missing-nonce auth links', () {
      for (final invalid in [
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=http://lotus.net/cb&nonce=1',
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=javascript:alert(1)&nonce=1',
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=https://evil.example/cb&nonce=1',
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=https://lotus.net/cb',
        'https://evil.example/auth?origin=https://lotus.net&callback=https://lotus.net/cb&nonce=1',
      ]) {
        expect(
          () => parseBrowserConnectLink(invalid),
          throwsFormatException,
          reason: 'Should reject $invalid',
        );
      }
    });

    test('signs challenge and builds verified same-origin callback URI', () {
      final key = V2KeyPair.fromSecret(List<int>.filled(32, 7));
      final req = parseBrowserConnectLink(
        'lotus-auth://auth/v1?origin=https%3A%2F%2Flotus.net&callback=https%3A%2F%2Flotus.net%2Fcb%3Ffoo%3D1&nonce=n1&state=s1',
      );
      final sig = signBrowserConnectChallenge(
        key,
        origin: req.origin,
        nonce: req.nonce,
        auxRand: Uint8List(32),
      );
      expect(sig.length, 128);

      final callback = buildBrowserConnectCallbackUri(
        req,
        address: key.address(V2Network.testnet).encode(),
        chainId: constants.publicTestnetProfileId,
        signatureHex: sig,
      );
      expect(callback.origin, 'https://lotus.net');
      expect(callback.queryParameters['foo'], '1');
      expect(callback.queryParameters['protocol'], 'browser-connect/1');
      expect(callback.queryParameters['signature'], sig);
      expect(callback.queryParameters['nonce'], 'n1');
      expect(callback.queryParameters['state'], 's1');
    });

    test('parses https://wallet.lotus.net/send Universal Links', () {
      final raw = fixtureUri(1000001);
      final universal =
          'https://wallet.lotus.net/send?uri=${Uri.encodeQueryComponent(raw)}';
      expect(isUniversalSendLink(universal), isTrue);
      final parsed = parseLotusAppLink(universal);
      expect(parsed.amount, BigInt.from(1000001));
    });
  });

  group('vase-pair:v1 pairing codec and bouncer client', () {
    const sid = '0123456789abcdef0123456789abcdef';

    test('encodes and parses vase-pair:v1 QR URI with bouncer URL', () {
      final qr = encodeVasePairingQrUri(
        sessionId: sid,
        pin: '482910',
        hostRole: 's',
        bouncerUrl: 'https://wallet.lotus.net/',
      );
      expect(isVasePairingQr(qr), isTrue);

      final parsed = parseVasePairingCode(qr);
      expect(parsed.sessionId, sid);
      expect(parsed.pin, '482910');
      expect(parsed.hostRole, 's');
      expect(parsed.bouncerUrl, 'https://wallet.lotus.net');
    });

    test('rejects cross-app pairing QR schemes with PairingDomainMismatchException', () {
      expect(
        () => parseVasePairingCode('frank-pair:v1?s=$sid&p=123456&m=s'),
        throwsA(isA<PairingDomainMismatchException>()),
      );
    });

    test('supports manual combined code and separate PIN', () {
      final combined = parseVasePairingCode('$sid-654321');
      expect(combined.sessionId, sid);
      expect(combined.pin, '654321');

      final separate = parseVasePairingCode(sid, separatePin: '112233');
      expect(separate.sessionId, sid);
      expect(separate.pin, '112233');
    });

    test('sanitizes bouncer URLs strictly', () {
      expect(
        sanitizeBouncerBaseUrl('https://bouncer.example.org/'),
        'https://bouncer.example.org',
      );
      expect(
        sanitizeBouncerBaseUrl('http://127.0.0.1:8080/'),
        'http://127.0.0.1:8080',
      );
      expect(sanitizeBouncerBaseUrl('http://insecure.example.org'), isNull);
      expect(sanitizeBouncerBaseUrl('javascript:alert(1)'), isNull);
    });

    test('VasePairingClient posts, polls, and deletes on /api/pair/v1/{sessionId}', () async {
      final requests = <http.Request>[];
      final mockClient = MockClient((req) async {
        requests.add(req);
        if (req.method == 'POST') {
          return http.Response(jsonEncode({'seq': 1}), 201);
        }
        if (req.method == 'GET') {
          return http.Response(
            jsonEncode({
              'messages': [
                {
                  'seq': 1,
                  'role': 'sender',
                  'kind': 'hello-reply',
                  'envelope': {'ct': 'opaque'},
                },
              ],
            }),
            200,
          );
        }
        return http.Response('', 204);
      });

      final client = VasePairingClient(
        bouncerUrl: 'https://wallet.lotus.net',
        httpClient: mockClient,
      );
      final seq = await client.postEnvelope(
        sessionId: sid,
        role: 'receiver',
        kind: 'pair-hello',
        envelope: {'ct': 'hello'},
      );
      expect(seq, 1);

      final messages = await client.pollEnvelopes(
        sessionId: sid,
        role: 'receiver',
        after: 0,
      );
      expect(messages.length, 1);
      expect(messages.first.kind, 'hello-reply');

      await client.deleteSession(sid);
      expect(requests.map((r) => '${r.method} ${r.url.path}').toList(), [
        'POST /api/pair/v1/$sid',
        'GET /api/pair/v1/$sid',
        'DELETE /api/pair/v1/$sid',
      ]);
    });

    testWidgets('PairingPage renders QR, 6-digit PIN, and configurable Bouncer URL', (
      tester,
    ) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: const PairingPage(
            initialBouncerUrl: 'https://wallet.lotus.net',
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Pair / Add Device'), findsOneWidget);
      expect(find.text('6-digit pairing PIN'), findsOneWidget);
      expect(find.text('Bouncer URL'), findsOneWidget);
      final field = tester.widget<TextField>(find.byType(TextField));
      expect(field.controller?.text, 'https://wallet.lotus.net');
    });
  });
}
