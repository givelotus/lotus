import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/connect/sign_in_controller.dart';
import 'package:vase/features/connect/sign_in_grants.dart';
import 'package:vase/features/connect/signed_in_sites_page.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/main.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/v2_fixture.dart';

class _MemoryStorage extends FlutterSecureStorage {
  final Map<String, String> values = {};

  @override
  Future<String?> read({
    required String key,
    AndroidOptions? aOptions,
    AppleOptions? iOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async => values[key];

  @override
  Future<void> write({
    required String key,
    required String? value,
    AndroidOptions? aOptions,
    AppleOptions? iOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (value == null) {
      values.remove(key);
    } else {
      values[key] = value;
    }
  }

  @override
  Future<void> delete({
    required String key,
    AndroidOptions? aOptions,
    AppleOptions? iOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    values.remove(key);
  }
}

const _canonicalSeedMaterial =
    'vase-bip32-seed-v1:'
    '000102030405060708090a0b0c0d0e0f'
    '101112131415161718191a1b1c1d1e1f'
    '202122232425262728292a2b2c2d2e2f'
    '303132333435363738393a3b3c3d3e3f';

const _canonicalLotusNetPubkey =
    '879b1e70626977cf301ad180701d88b6a93e6bc23ba9ee3cb578b262fb5a931a';

String _buildAuthLink({
  String origin = 'https://lotus.net',
  String callback = 'https://lotus.net/api/auth/callback',
  String nonce = '0123456789abcdef0123456789abcdef',
  String issuedAt = '2026-12-08T00:00:00Z',
  String expiresAt = '2026-12-08T00:05:00Z',
  String action = 'login',
  String? statement = 'Sign in to Lotus',
  String? requestedChains,
}) {
  final params = <String, String>{
    'origin': origin,
    'nonce': nonce,
    'issuedAt': issuedAt,
    'expiresAt': expiresAt,
    'action': action,
    'callback': callback,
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

Future<WalletModel> _initializedWallet(_MemoryStorage storage) async {
  storage.values[currentWalletStorageKey] = jsonEncode({
    'seed': _canonicalSeedMaterial,
    'password': '',
  });
  final model = WalletModel(
    null,
    network: V2Network.regtest,
    storage: storage,
    initialize: false,
    walletFactory: (seed, password) async => Wallet(
      fixtureKeys(network: V2Network.regtest),
      paymentStorage: storage,
    ),
  );
  await model.initializeModel();
  return model;
}

void main() {
  final fixedNow = DateTime.utc(2026, 12, 8, 0, 1, 0);

  group('SignInController link resolution', () {
    test('rejects cross-origin, expired, non-HTTPS on testnet, and expanded scope', () {
      final storage = _MemoryStorage();
      final controller = SignInController(
        grantsStore: SignInGrantsStore(
          storage: storage,
          network: V2Network.regtest,
        ),
        postCallback: (_, _) async => 200,
        now: () => fixedNow,
      );

      final crossOrigin = controller.resolveLink(
        _buildAuthLink(callback: 'https://evil.example/steal'),
        V2Network.regtest,
      );
      expect(crossOrigin, isA<AuthLinkRejected>());
      expect(
        (crossOrigin as AuthLinkRejected).error.code,
        BrowserConnectAuthErrorCode.originMismatch,
      );

      final expired = controller.resolveLink(
        _buildAuthLink(
          issuedAt: '2026-12-07T23:55:00Z',
          expiresAt: '2026-12-08T00:00:00Z',
        ),
        V2Network.regtest,
      );
      expect(expired, isA<AuthLinkRejected>());
      expect(
        (expired as AuthLinkRejected).error.code,
        BrowserConnectAuthErrorCode.expired,
      );

      final loopbackOnTestnet = controller.resolveLink(
        _buildAuthLink(
          origin: 'http://127.0.0.1:18477',
          callback: 'http://127.0.0.1:18477/callback',
        ),
        V2Network.testnet,
      );
      expect(loopbackOnTestnet, isA<AuthLinkRejected>());

      final expanded = controller.resolveLink(
        _buildAuthLink(
          requestedChains: 'bip122:1974af31d01f0a6fdc73ce1d3cd26074',
        ),
        V2Network.regtest,
      );
      expect(expanded, isA<AuthLinkRejected>());
      expect(
        (expanded as AuthLinkRejected).error.code,
        BrowserConnectAuthErrorCode.unsupportedScope,
      );
    });
  });

  group('SignInApprovalPage & VaseApp lotus-auth routing', () {
    testWidgets('approve flow signs SLIP-0013 BIP-340 challenge, POSTs JSON, and saves grant under new key', (
      tester,
    ) async {
      final storage = _MemoryStorage();
      final wallet = await _initializedWallet(storage);
      final send = SendModel();
      addTearDown(wallet.dispose);
      addTearDown(send.dispose);

      Uri? postedUri;
      Map<String, Object?>? postedPayload;
      final grantsStore = SignInGrantsStore(
        storage: storage,
        network: V2Network.regtest,
      );
      final controller = SignInController(
        grantsStore: grantsStore,
        postCallback: (uri, payload) async {
          postedUri = uri;
          postedPayload = payload;
          return 200;
        },
        now: () => fixedNow,
      );

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: wallet),
            ChangeNotifierProvider.value(value: send),
          ],
          child: VaseApp(
            initialPaymentLink: _buildAuthLink(),
            signInController: controller,
            scannerBuilder: (_) => const SizedBox.shrink(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Plain-English UI checks
      expect(find.text('Sign in with Vase'), findsOneWidget);
      expect(find.text('https://lotus.net'), findsOneWidget);
      expect(find.textContaining('Reported by the website'), findsOneWidget);
      expect(find.text('Message from lotus.net'), findsOneWidget);
      expect(find.text('Sign in to Lotus'), findsOneWidget);
      expect(find.text('Sign in'), findsOneWidget);
      expect(find.textContaining('Sign in only.'), findsOneWidget);
      expect(find.text(_canonicalLotusNetPubkey), findsOneWidget);

      // Zero forbidden jargon in visible UI
      for (final forbidden in [
        'persona',
        'CAIP-2',
        'ECDSA',
        'Schnorr',
        'SLIP-0013',
        'BIP-340',
        'nonce',
        'pubkey',
      ]) {
        expect(
          find.textContaining(RegExp(forbidden, caseSensitive: false)),
          findsNothing,
          reason: 'Forbidden jargon "$forbidden" found in UI',
        );
      }

      await tester.tap(find.text('Approve'));
      await tester.pumpAndSettle();

      expect(
        postedUri.toString(),
        equals('https://lotus.net/api/auth/callback'),
      );
      expect(postedPayload, isNotNull);
      expect(postedPayload!['scheme'], equals('browser-connect-auth/1'));
      expect(postedPayload!['pubkey'], equals(_canonicalLotusNetPubkey));
      expect(postedPayload!['origin'], equals('https://lotus.net'));
      expect(postedPayload!['nonce'], equals('0123456789abcdef0123456789abcdef'));
      expect(postedPayload!['issuedAt'], equals('2026-12-08T00:00:00Z'));
      expect(postedPayload!['expiresAt'], equals('2026-12-08T00:05:00Z'));
      expect(postedPayload!['action'], equals('login'));
      expect(
        verifyAuthChallenge(
          pubkey: postedPayload!['pubkey'] as String,
          signature: postedPayload!['signature'] as String,
          origin: 'https://lotus.net',
          nonce: '0123456789abcdef0123456789abcdef',
          issuedAt: '2026-12-08T00:00:00Z',
          expiresAt: '2026-12-08T00:05:00Z',
          action: WalletAuthenticateAction.login,
        ),
        isTrue,
      );

      // Grant persisted under dedicated key without touching wallet seed key
      expect(storage.values.containsKey(signInGrantsStorageKey), isTrue);
      expect(storage.values.containsKey(currentWalletStorageKey), isTrue);
      final grants = await grantsStore.listGrants();
      expect(grants, hasLength(1));
      expect(grants.single.origin, 'https://lotus.net');
      expect(grants.single.pubkey, _canonicalLotusNetPubkey);
    });

    testWidgets('decline flow via stream does not POST signature or save grant', (
      tester,
    ) async {
      final storage = _MemoryStorage();
      final wallet = await _initializedWallet(storage);
      final send = SendModel();
      final stream = StreamController<String>();
      addTearDown(wallet.dispose);
      addTearDown(send.dispose);
      addTearDown(stream.close);

      var postCount = 0;
      final grantsStore = SignInGrantsStore(
        storage: storage,
        network: V2Network.regtest,
      );
      final controller = SignInController(
        grantsStore: grantsStore,
        postCallback: (_, _) async {
          postCount++;
          return 200;
        },
        now: () => fixedNow,
      );

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: wallet),
            ChangeNotifierProvider.value(value: send),
          ],
          child: VaseApp(
            paymentLinks: stream.stream,
            signInController: controller,
            scannerBuilder: (_) => const SizedBox.shrink(),
          ),
        ),
      );
      await tester.pumpAndSettle();

      stream.add(_buildAuthLink(action: 'signup'));
      await tester.pumpAndSettle();

      expect(find.text('Create account'), findsOneWidget);
      await tester.tap(find.text('Decline'));
      await tester.pumpAndSettle();

      expect(postCount, equals(0));
      expect(await grantsStore.listGrants(), isEmpty);
    });

    testWidgets('SignedInSitesPage lists (origin, pubkey) grants and signs out cleanly', (
      tester,
    ) async {
      final storage = _MemoryStorage();
      final store = SignInGrantsStore(
        storage: storage,
        network: V2Network.regtest,
      );
      await store.saveGrant(
        const SignInGrant(
          origin: 'https://lotus.net',
          pubkey: _canonicalLotusNetPubkey,
          createdAt: '2026-12-08T00:01:00.000Z',
          lastAction: 'login',
        ),
      );

      await tester.pumpWidget(
        MaterialApp(home: SignedInSitesPage(store: store)),
      );
      await tester.pumpAndSettle();

      expect(find.text('https://lotus.net'), findsOneWidget);
      expect(find.text(_canonicalLotusNetPubkey), findsOneWidget);
      expect(find.text('Sign out'), findsOneWidget);

      await tester.tap(find.text('Sign out'));
      await tester.pumpAndSettle();

      expect(find.text('https://lotus.net'), findsNothing);
      expect(
        find.text('No websites are currently signed in with Vase.'),
        findsOneWidget,
      );
      expect(await store.listGrants(), isEmpty);
    });
  });
}
