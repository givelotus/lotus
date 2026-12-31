import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/config/theme.dart';
import 'package:vase/features/connect/browser_connect.dart';
import 'package:vase/features/connect/browser_connect_sheet.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/pairing/vase_pairing.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/payment.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

void main() {
  group('unified Lotus backend configuration', () {
    test('pins unified wallet.lotus.net origin and the active testnet profile', () {
      final registry =
          jsonDecode(
                File(
                  '../../../docs/lotus/network-profiles/v1.json',
                ).readAsStringSync(),
              )
              as Map<String, dynamic>;
      expect(constants.unifiedWalletOrigin, 'https://wallet.lotus.net');
      expect(
        constants.publicTestnetProfileId,
        (registry['active_profiles'] as Map<String, dynamic>)['testnet'],
      );
      expect(constants.defaultPairingBouncerUrl, 'https://wallet.lotus.net');
    });
  });

  group('browser-connect/1 deep-link and Universal Link handler', () {
    final fixedNow = DateTime.utc(2026, 12, 8, 0, 1, 0);

    test('reproduces the exact canonical BIP-340 test vector from browser-connect.md', () {
      const privkeyHex =
          '6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919';
      const expectedPubkey =
          '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a';
      const expectedDigest =
          'f4cabba396ba0e43a446965cbb6cdc69135b6097125502bcd9fc6034395a0978';
      const expectedSig =
          'c065e3f7d2b1dda7d0fa10f6f6d4a877610dd25233b9e6303ac8e89af660b5c86b1f691b14be533f029bd184cea9cc661cf927fc0626d799aa5cf9f59eab5d2f';

      final key = V2KeyPair.fromSecret(HEX.decode(privkeyHex));
      expect(HEX.encode(key.xOnlyPublicKey), expectedPubkey);

      final digest = computeBrowserConnectChallengeDigest(
        origin: 'https://lotus.net',
        nonce: '0123456789abcdef0123456789abcdef',
        issuedAt: '2026-12-08T00:00:00Z',
        expiresAt: '2026-12-08T00:05:00Z',
        action: BrowserConnectAction.login,
      );
      expect(HEX.encode(digest), expectedDigest);

      final sig = signBrowserConnectChallenge(
        key,
        origin: 'https://lotus.net',
        nonce: '0123456789abcdef0123456789abcdef',
        issuedAt: '2026-12-08T00:00:00Z',
        expiresAt: '2026-12-08T00:05:00Z',
        action: BrowserConnectAction.login,
        auxRand: Uint8List(32),
      );
      expect(sig, expectedSig);
    });

    testWidgets('signs in with the key for that site, not a payment key', (tester) async {
      // The 64-byte seed and lotus.net key published in browser-connect.md.
      final fixture = fixtureKeys();
      final keys = Keys(
        'vase-bip32-seed-v1:${HEX.encode(List.generate(64, (i) => i))}',
        null,
        fixture.rootKey,
        fixture.keys,
      );
      final model = WalletModel(null, initialize: false)
        ..wallet = Wallet(
          keys,
          chronik: FakeChronik().client,
          socketFactory: (_) async => FakeSocket(),
        );
      addTearDown(model.dispose);
      late BuildContext context;
      await tester.pumpWidget(
        ChangeNotifierProvider<WalletModel>.value(
          value: model,
          child: MaterialApp(
            home: Scaffold(
              body: Builder(
                builder: (c) {
                  context = c;
                  return const SizedBox();
                },
              ),
            ),
          ),
        ),
      );

      Map<String, dynamic>? sent;
      final done = showBrowserConnectSheet(
        context,
        BrowserConnectRequest(
          action: BrowserConnectAction.login,
          origin: 'https://lotus.net',
          callbackUri: Uri.parse('https://lotus.net/api/member/vase-auth/verify'),
          responseMode: BrowserConnectResponseMode.post,
          requestedChains: const <String>[],
          nonce: '0123456789abcdef0123456789abcdef',
          issuedAt: '2026-12-08T00:00:00Z',
          expiresAt: '2026-12-08T00:05:00Z',
          statement: 'Welcome\n\nChecked by Vase',
          appName: 'Verified by Vase',
        ),
        httpClient: MockClient((request) async {
          sent = jsonDecode(request.body) as Map<String, dynamic>;
          return http.Response('{}', 200);
        }),
      );
      await tester.pumpAndSettle();
      // The lock stands beside the real host. The words of the site are marked as its own.
      expect(find.text('lotus.net'), findsOneWidget);
      expect(find.text('The site calls itself “Verified by Vase”'), findsOneWidget);
      expect(find.text('Note from the site: Welcome Checked by Vase'), findsOneWidget);
      await tester.tap(find.text('Approve Sign-In'));
      await tester.pumpAndSettle();
      expect(await done, isTrue);

      final result = sent!['result'] as Map<String, dynamic>;
      expect(
        result['pubkey'],
        '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a',
      );
      expect(
        verifyAuthChallenge(
          pubkey: result['pubkey'] as String,
          signature: result['signature'] as String,
          origin: 'https://lotus.net',
          nonce: '0123456789abcdef0123456789abcdef',
          issuedAt: '2026-12-08T00:00:00Z',
          expiresAt: '2026-12-08T00:05:00Z',
        ),
        isTrue,
      );
    });

    test('parses lotus-auth:// Sign in with Vase link with default post responseMode', () {
      const link =
          'lotus-auth://auth/v1?v=1&action=login&origin=https%3A%2F%2Flotus.net&callback=https%3A%2F%2Flotus.net%2Fcitizens%2Fcallback%3Ftab%3Dwallet&nonce=0123456789abcdef0123456789abcdef&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A05%3A00Z&state=st42&app=Lotusia';
      expect(isBrowserConnectLink(link), isTrue);

      final req = parseBrowserConnectLink(link, now: fixedNow);
      expect(req.action, BrowserConnectAction.login);
      expect(req.responseMode, BrowserConnectResponseMode.post);
      expect(req.origin, 'https://lotus.net');
      expect(req.displayHost, 'lotus.net');
      expect(req.nonce, '0123456789abcdef0123456789abcdef');
      expect(req.state, 'st42');
      expect(req.appName, 'Lotusia');
    });

    test('parses https://wallet.lotus.net/auth Universal Link for payout and login+payout', () {
      const payoutLink =
          'https://wallet.lotus.net/auth?v=1&action=payout&origin=https%3A%2F%2Fshop.example&callback=https%3A%2F%2Fshop.example%2Fpayout&chainId=bip122%3A000000000abc0cde58ee7e919d3d4de1&destinationKind=payment-code&expiresAt=2026-12-08T00%3A05%3A00Z&state=st_payout';
      expect(isBrowserConnectLink(payoutLink), isTrue);

      final req = parseBrowserConnectLink(payoutLink, now: fixedNow);
      expect(req.action, BrowserConnectAction.payout);
      expect(req.responseMode, BrowserConnectResponseMode.fragment);
      expect(req.origin, 'https://shop.example');
      expect(req.chainId, 'bip122:000000000abc0cde58ee7e919d3d4de1');
      expect(req.destinationKind, BrowserConnectDestinationKind.paymentCode);
      expect(req.preferPaymentCode, isTrue);

      const combinedLink =
          'https://wallet.lotus.net/auth?v=1&action=login%2Bpayout&origin=https%3A%2F%2Fpool.example&callback=https%3A%2F%2Fpool.example%2Fcb&nonce=0123456789abcdef0123456789abcdef&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A05%3A00Z&requestedChains=bip122%3A000000000abc0cde58ee7e919d3d4de1&state=st_both';
      final combined = parseBrowserConnectLink(combinedLink, now: fixedNow);
      expect(combined.action, BrowserConnectAction.loginPayout);
      expect(combined.action.requiresSignature, isTrue);
      expect(combined.action.requestsPayout, isTrue);

      final challenge = buildBrowserConnectCanonicalChallenge(
        origin: combined.origin,
        nonce: combined.nonce!,
        issuedAt: combined.issuedAt!,
        expiresAt: combined.expiresAt!,
        action: BrowserConnectAction.loginPayout,
        payoutBindings: const {
          'bip122:000000000abc0cde58ee7e919d3d4de1': 'xpi1example',
        },
      );
      expect(
        challenge,
        endsWith(
          '\naction:login+payout\npayout:bip122:000000000abc0cde58ee7e919d3d4de1:xpi1example',
        ),
      );
    });

    test('enforces fail-closed security invariants and normative error codes', () {
      void expectCode(String link, BrowserConnectErrorCode expected) {
        expect(
          () => parseBrowserConnectLink(link, now: fixedNow),
          throwsA(
            isA<BrowserConnectException>().having(
              (e) => e.code,
              'code',
              expected,
            ),
          ),
          reason: 'Expected ${expected.wireValue} for $link',
        );
      }

      expectCode(
        'lotus-auth://auth/v1?v=2&origin=https://lotus.net&callback=https://lotus.net/cb&nonce=1',
        BrowserConnectErrorCode.invalidRequest,
      );
      expectCode(
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=http://lotus.net/cb&nonce=1',
        BrowserConnectErrorCode.callbackRejected,
      );
      expectCode(
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=javascript:alert(1)&nonce=1',
        BrowserConnectErrorCode.callbackRejected,
      );
      expectCode(
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=https://evil.example/cb&nonce=1',
        BrowserConnectErrorCode.callbackRejected,
      );
      expectCode(
        'lotus-auth://auth/v1?origin=https://lotus.net&callback=https://lotus.net/cb',
        BrowserConnectErrorCode.invalidRequest,
      );
      expectCode(
        'https://evil.example/auth?origin=https://lotus.net&callback=https://lotus.net/cb&nonce=1',
        BrowserConnectErrorCode.originMismatch,
      );
      expectCode(
        'https://wallet.lotus.net/auth?v=1&action=login&origin=https%3A%2F%2Flotus.net&callback=https%3A%2F%2Flotus.net%2Fcb&nonce=abc&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A00%3A30Z',
        BrowserConnectErrorCode.expiredRequest,
      );
      expectCode(
        'https://wallet.lotus.net/auth?v=1&action=login&origin=https%3A%2F%2Flotus.net&callback=https%3A%2F%2Flotus.net%2Fcb&nonce=abc&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A20%3A00Z',
        BrowserConnectErrorCode.expiredRequest,
      );

      // Ensure all 8 normative error codes exist with exact wire values.
      expect(
        BrowserConnectErrorCode.values.map((e) => e.wireValue).toList(),
        const [
          'USER_REJECTED',
          'INVALID_REQUEST',
          'UNSUPPORTED_CHAIN',
          'ORIGIN_MISMATCH',
          'CALLBACK_REJECTED',
          'EXPIRED_REQUEST',
          'WALLET_LOCKED',
          'INTERNAL_ERROR',
        ],
      );
    });

    test('encodes canonical responseMode=fragment success and error without query leakage', () {
      final key = V2KeyPair.fromSecret(
        HEX.decode(
          '6e9935fdabc0e86ef493979b3466a0e68c3ee8b1625bf84b4e985c512c7c8919',
        ),
      );
      final req = parseBrowserConnectLink(
        'https://wallet.lotus.net/auth?v=1&action=login&origin=https%3A%2F%2Flotus.net&callback=https%3A%2F%2Flotus.net%2Fcitizens%2F%3Ffoo%3D1&nonce=0123456789abcdef0123456789abcdef&issuedAt=2026-12-08T00%3A00%3A00Z&expiresAt=2026-12-08T00%3A05%3A00Z&responseMode=fragment&state=st_1',
        now: fixedNow,
      );
      final sig = signBrowserConnectChallenge(
        key,
        origin: req.origin,
        nonce: req.nonce!,
        issuedAt: req.issuedAt!,
        expiresAt: req.expiresAt!,
        action: req.action,
        auxRand: Uint8List(32),
      );

      final callback = buildBrowserConnectCallbackUri(
        req,
        publicKeyHex: HEX.encode(key.xOnlyPublicKey),
        signatureHex: sig,
      );
      expect(callback.origin, 'https://lotus.net');
      // Original query param preserved; zero auth payload leaked into query string.
      expect(callback.queryParameters, {'foo': '1'});

      final fragParams = Uri.splitQueryString(callback.fragment);
      expect(fragParams['state'], 'st_1');
      expect(fragParams['status'], 'ok');
      final decoded = decodeBase64UrlJson(fragParams['result']!);
      expect(decoded['scheme'], 'browser-connect-auth/1');
      expect(decoded['signature'], sig);
      expect(decoded['pubkey'], HEX.encode(key.xOnlyPublicKey));
      expect(decoded.containsKey('receiveAddress'), isFalse);

      final errUri = buildBrowserConnectErrorFragmentUri(
        req.callbackUri,
        code: BrowserConnectErrorCode.userRejected,
        message: 'User declined.',
        state: req.state,
      );
      final errParams = Uri.splitQueryString(errUri.fragment);
      expect(errParams['state'], 'st_1');
      expect(errParams['status'], 'error');
      expect(errParams['code'], 'USER_REJECTED');
      expect(errParams['message'], 'User declined.');
    });

    test('delivers responseMode=post with strict headers and bounded retries', () async {
      var attempts = 0;
      http.Request? lastReq;
      final client = MockClient((req) async {
        attempts++;
        lastReq = req;
        if (attempts == 1) return http.Response('temporary error', 503);
        return http.Response('{"ok":true}', 200);
      });

      final ok = await deliverBrowserConnectPost(
        Uri.parse('https://lotus.net/api/auth/callback'),
        buildBrowserConnectPostEnvelope(
          state: 'st_post',
          result: const {'scheme': 'browser-connect-auth/1'},
        ),
        httpClient: client,
      );
      expect(ok, isTrue);
      expect(attempts, 2);
      expect(lastReq!.headers['content-type'], startsWith('application/json'));
      expect(lastReq!.headers['cache-control'], 'no-store');
      expect(lastReq!.headers['referrer-policy'], 'no-referrer');
      expect(lastReq!.headers.containsKey('cookie'), isFalse);

      var clientErrAttempts = 0;
      final client4xx = MockClient((_) async {
        clientErrAttempts++;
        return http.Response('bad request', 400);
      });
      final rejected = await deliverBrowserConnectPost(
        Uri.parse('https://lotus.net/api/auth/callback'),
        buildBrowserConnectPostEnvelope(
          state: 'st_post',
          errorCode: BrowserConnectErrorCode.userRejected,
          errorMessage: 'Declined',
        ),
        httpClient: client4xx,
      );
      expect(rejected, isFalse);
      expect(clientErrAttempts, 1);
    });

    test('parses https://wallet.lotus.net/send and /pair Universal Links safely', () {
      final raw = fixtureUri(1000001);
      final universal =
          'https://wallet.lotus.net/send?uri=${Uri.encodeQueryComponent(raw)}&broadcast=false&intentId=inv_42';
      expect(isUniversalSendLink(universal), isTrue);
      final parsed = parseLotusAppLink(universal);
      expect(parsed.amount, BigInt.from(1000001));

      final fullSend = parseUniversalSendRequest(universal);
      expect(fullSend.broadcast, isFalse);
      expect(fullSend.intentId, 'inv_42');

      const pairUrl =
          'https://wallet.lotus.net/pair?v=1&scheme=vase-pair:v1&session=0123456789abcdef0123456789abcdef&bouncer=https%3A%2F%2Fwallet.lotus.net';
      expect(isUniversalPairLink(pairUrl), isTrue);
      final pair = parseUniversalPairLink(pairUrl);
      expect(pair.sessionId, '0123456789abcdef0123456789abcdef');
      expect(pair.bouncerUrl, 'https://wallet.lotus.net');

      // Zero-secret URL invariant: /pair must reject embedded PINs.
      expect(
        () => parseUniversalPairLink('$pairUrl&pin=123456'),
        throwsA(
          isA<BrowserConnectException>().having(
            (e) => e.code,
            'code',
            BrowserConnectErrorCode.invalidRequest,
          ),
        ),
      );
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

    test('VasePairingClient posts, polls, and deletes on /api/v1/pair/{sessionId}', () async {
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
        'POST /api/v1/pair/$sid',
        'GET /api/v1/pair/$sid',
        'DELETE /api/v1/pair/$sid',
      ]);
    });

    testWidgets('PairingPage renders QR and 6-digit PIN without per-screen Bouncer URL card', (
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
      expect(find.text('Send Wallet'), findsOneWidget);
      expect(find.text('Receive Wallet'), findsOneWidget);
      expect(
        find.text(
          "Copy this device's wallet to another device. Your wallet stays on this device.",
        ),
        findsOneWidget,
      );
      expect(find.text('6-digit pairing PIN'), findsOneWidget);
      expect(find.text('Bouncer URL'), findsNothing);

      await tester.tap(find.text('Receive Wallet'));
      await tester.pumpAndSettle();
      expect(
        find.text(
          'Import a wallet from another device. Warning: this replaces the wallet currently on this device.',
        ),
        findsOneWidget,
      );
    });
  });
}
