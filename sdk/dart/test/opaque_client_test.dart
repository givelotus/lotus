import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/opaque_client.dart';
import 'package:test/test.dart';

class _FakeOpaqueBridge implements OpaqueClientBridge {
  int nextHandle = 1;
  final Set<int> activeHandles = {};
  bool failLoginFinish = false;
  Uint8List? lastExpectedServerKey;

  @override
  String get configId => lotusOpaqueSuiteId;

  @override
  OpaqueRegistrationStart startRegistration(Uint8List password) {
    final h = nextHandle++;
    activeHandles.add(h);
    return OpaqueRegistrationStart(
      handle: h,
      registrationRequest: Uint8List(32)..fillRange(0, 32, 0x11),
    );
  }

  @override
  OpaqueRegistrationFinish finishRegistration(
    OpaqueRegistrationStart state,
    Uint8List registrationResponse, {
    Uint8List? expectedServerPublicKey,
  }) {
    activeHandles.remove(state.handle);
    lastExpectedServerKey = expectedServerPublicKey;
    return OpaqueRegistrationFinish(
      registrationRecord: Uint8List(192)..fillRange(0, 192, 0x22),
      exportKey: Uint8List(64)..fillRange(0, 64, 0x33),
      serverStaticPublicKey: Uint8List(32)..fillRange(0, 32, 0x44),
    );
  }

  @override
  OpaqueLoginStart startLogin(Uint8List password) {
    final h = nextHandle++;
    activeHandles.add(h);
    return OpaqueLoginStart(
      handle: h,
      ke1: Uint8List(96)..fillRange(0, 96, 0x55),
    );
  }

  @override
  OpaqueLoginFinish finishLogin(
    OpaqueLoginStart state,
    Uint8List loginResponse, {
    Uint8List? expectedServerPublicKey,
  }) {
    activeHandles.remove(state.handle);
    lastExpectedServerKey = expectedServerPublicKey;
    if (failLoginFinish) {
      throw OpaqueProtocolException(
        'Wrong password',
        code: 'AUTHENTICATION_FAILED',
      );
    }
    return OpaqueLoginFinish(
      ke3: Uint8List(64)..fillRange(0, 64, 0x66),
      exportKey: Uint8List(64)..fillRange(0, 64, 0x33),
    );
  }

  @override
  void disposeSession(int handle) {
    activeHandles.remove(handle);
  }
}

void main() {
  group('base64url strict codec', () {
    test('round-trips canonical unpadded base64url', () {
      final raw = Uint8List.fromList(List.generate(64, (i) => i));
      final encoded = encodeBase64UrlNoPad(raw);
      expect(encoded.contains('='), isFalse);
      expect(encoded.length, equals(86));
      expect(decodeBase64UrlNoPad(encoded, exactLength: 64), equals(raw));
    });

    test('rejects padded or noncanonical base64url', () {
      expect(() => decodeBase64UrlNoPad('AAAA='), throwsFormatException);
      expect(() => decodeBase64UrlNoPad('AAAB'), returnsNormally);
      // Trailing non-zero unused bits: 'AB' decodes to 0x00, canonical is 'AA'.
      expect(() => decodeBase64UrlNoPad('AB'), throwsFormatException);
    });
  });

  group('NativeOpaqueClientBridge', () {
    test('throws OpaqueNativeUnavailableException when missing', () {
      expect(
        () => NativeOpaqueClientBridge.open(
          libraryPath: '/nonexistent/liblotus_opaque_missing.dylib',
        ),
        throwsA(isA<OpaqueNativeUnavailableException>()),
      );
      expect(
        NativeOpaqueClientBridge.tryOpen(
          libraryPath: '/nonexistent/liblotus_opaque_missing.dylib',
        ),
        isNull,
      );
    });

    test('loads built native liblotus_opaque dylib/so when present', () {
      final libName = Platform.isMacOS
          ? 'liblotus_opaque.dylib'
          : 'liblotus_opaque.so';
      final candidate = File('native/opaque_ffi/build/$libName');
      if (!candidate.existsSync()) {
        markTestSkipped(
          'Native $libName not built; run native/opaque_ffi/build.sh host',
        );
        return;
      }

      final bridge = NativeOpaqueClientBridge.open(libraryPath: candidate.path);
      expect(bridge.configId, equals(lotusOpaqueSuiteId));

      final pw = Uint8List.fromList(utf8.encode('test-opaque-password'));
      final regStart = bridge.startRegistration(pw);
      expect(regStart.handle, isPositive);
      expect(regStart.registrationRequest.length, equals(32));
      bridge.disposeSession(regStart.handle);

      final loginStart = bridge.startLogin(pw);
      expect(loginStart.handle, isPositive);
      expect(loginStart.ke1.length, equals(96));
      bridge.disposeSession(loginStart.handle);
    });
  });

  group('LotusAccountClient', () {
    const accountId = '10000000-0000-4000-8000-000000000001';
    const credentialId = '10000000-0000-4000-8000-000000000002';
    const sessionId = '10000000-0000-4000-8000-000000000003';
    final serverKeyB64 = encodeBase64UrlNoPad(
      Uint8List(32)..fillRange(0, 32, 0x44),
    );
    final assertionToken = encodeBase64UrlNoPad(
      Uint8List(32)..fillRange(0, 32, 0x77),
    );

    test(
      'completes OPAQUE login, captures session cookie, and requests assertion',
      () async {
        final bridge = _FakeOpaqueBridge();
        final seenRequests = <String>[];
        String? cookieSeenOnAccount;

        final mockHttp = MockClient((request) async {
          seenRequests.add('${request.method} ${request.url.path}');
          if (request.url.path == '/api/auth/opaque/login/start') {
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            expect(body['email'], equals('user@example.test'));
            expect(decodeBase64UrlNoPad(body['request'] as String).length, 96);
            return http.Response(
              jsonEncode({
                'flowId': 'flow-123',
                'response': encodeBase64UrlNoPad(Uint8List(320)),
              }),
              200,
            );
          }
          if (request.url.path == '/api/auth/opaque/login/finish') {
            final body = jsonDecode(request.body) as Map<String, dynamic>;
            expect(body['flowId'], equals('flow-123'));
            expect(decodeBase64UrlNoPad(body['request'] as String).length, 64);
            return http.Response(
              jsonEncode({
                'accountId': accountId,
                'credentialId': credentialId,
                'credentialEpoch': 1,
                'keyEpoch': 1,
              }),
              200,
              headers: {
                'set-cookie':
                    'lotus.citizens_session=opaque-session-token; Path=/; HttpOnly; Secure',
              },
            );
          }
          if (request.url.path == '/api/auth/account') {
            cookieSeenOnAccount = request.headers['cookie'];
            return http.Response(
              jsonEncode({
                'accountId': accountId,
                'email': 'user@example.test',
                'credentialEpoch': 1,
                'sessionId': sessionId,
                'authenticatedAt': '2026-12-09T19:00:00Z',
                'authMethod': 'strong',
                'hasLegacyPassword': false,
                'opaqueCredentialId': credentialId,
              }),
              200,
            );
          }
          if (request.url.path == '/api/auth/vase-assertion') {
            expect(
              request.headers['cookie'],
              equals('lotus.citizens_session=opaque-session-token'),
            );
            return http.Response(
              jsonEncode({
                'accountId': accountId,
                'sessionId': sessionId,
                'credentialEpoch': 1,
                'token': assertionToken,
                'expiresAt': '2026-12-09T19:05:00Z',
              }),
              200,
            );
          }
          return http.Response('Not found', 404);
        });

        final client = LotusAccountClient(
          baseOrigin: 'https://wallet.lotus.net',
          opaqueBridge: bridge,
          httpClient: mockHttp,
          expectedServerPublicKeyBase64Url: serverKeyB64,
        );

        final auth = await client.loginOpaque(
          ' user@example.test ',
          'secret-pw',
        );
        expect(auth.accountId, equals(accountId));
        expect(auth.credentialId, equals(credentialId));
        expect(auth.exportKey.length, equals(64));
        expect(bridge.activeHandles, isEmpty);
        expect(bridge.lastExpectedServerKey?.length, equals(32));

        final session = await client.account();
        expect(
          cookieSeenOnAccount,
          equals('lotus.citizens_session=opaque-session-token'),
        );
        expect(session.sessionId, equals(sessionId));
        expect(session.authMethod, equals('strong'));

        final assertion = await client.assertion(['wallet-backup:read']);
        expect(assertion.token, equals(assertionToken));
        auth.clearSecrets();
        expect(auth.exportKey.every((b) => b == 0), isTrue);
        client.close();
      },
    );

    test('disposes session handle if login fails mid-flight', () async {
      final bridge = _FakeOpaqueBridge()..failLoginFinish = true;
      final mockHttp = MockClient((request) async {
        if (request.url.path == '/api/auth/opaque/login/start') {
          return http.Response(
            jsonEncode({
              'flowId': 'flow-123',
              'response': encodeBase64UrlNoPad(Uint8List(320)),
            }),
            200,
          );
        }
        fail('Should not call login/finish after client proof failure');
      });

      final client = LotusAccountClient(
        baseOrigin: 'https://wallet.lotus.net',
        opaqueBridge: bridge,
        httpClient: mockHttp,
      );

      await expectLater(
        client.loginOpaque('user@example.test', 'wrong'),
        throwsA(isA<OpaqueProtocolException>()),
      );
      expect(bridge.activeHandles, isEmpty);
      client.close();
    });
  });
}
