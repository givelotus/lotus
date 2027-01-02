import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/opaque_client.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/settings/settings_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/screens/cloud_backup_screen.dart';
import 'package:vase/services/cloud_backup_service.dart';

import 'support/v2_fixture.dart';

class _TestWalletModel extends WalletModel {
  _TestWalletModel(this._currentSeed) : super(null, initialize: false);

  String _currentSeed;
  final List<String> restoredMaterials = [];

  @override
  String? get seed => _currentSeed;

  @override
  bool get initialized => true;

  @override
  Future<void> setSeed(String newValue, {String password = ''}) async {
    _currentSeed = newValue;
    restoredMaterials.add(newValue);
    notifyListeners();
  }
}

class _FakeOpaqueBridge implements OpaqueClientBridge {
  final String expectedPassword = 'correct-password';
  String? _lastPassword;
  int _nextHandle = 1;

  @override
  String get configId => lotusOpaqueSuiteId;

  @override
  OpaqueRegistrationStart startRegistration(Uint8List password) =>
      OpaqueRegistrationStart(
        handle: _nextHandle++,
        registrationRequest: Uint8List(32),
      );

  @override
  OpaqueRegistrationFinish finishRegistration(
    OpaqueRegistrationStart state,
    Uint8List registrationResponse, {
    Uint8List? expectedServerPublicKey,
  }) =>
      OpaqueRegistrationFinish(
        registrationRecord: Uint8List(192),
        exportKey: Uint8List(64)..fillRange(0, 64, 0x42),
        serverStaticPublicKey: Uint8List(32),
      );

  @override
  OpaqueLoginStart startLogin(Uint8List password) {
    _lastPassword = utf8.decode(password);
    return OpaqueLoginStart(
      handle: _nextHandle++,
      ke1: Uint8List(96)..fillRange(0, 96, 0x11),
    );
  }

  @override
  OpaqueLoginFinish finishLogin(
    OpaqueLoginStart state,
    Uint8List loginResponse, {
    Uint8List? expectedServerPublicKey,
  }) {
    if (_lastPassword != expectedPassword) {
      throw OpaqueProtocolException(
        'Invalid password',
        code: 'AUTHENTICATION_FAILED',
      );
    }
    return OpaqueLoginFinish(
      ke3: Uint8List(64)..fillRange(0, 64, 0x22),
      exportKey: Uint8List(64)..fillRange(0, 64, 0x42),
    );
  }

  @override
  void disposeSession(int handle) {}
}

MockClient _makeBackupBackend({
  required String accountId,
  required String credentialId,
  required String sessionId,
  required WalletChainIdentity chain,
}) {
  final assertionToken = encodeBase64UrlNoPad(
    Uint8List(32)..fillRange(0, 32, 0x99),
  );
  final records = <String, Map<String, dynamic>>{};

  return MockClient((request) async {
    final path = request.url.path;
    if (path == '/api/auth/start-enrollment') {
      return http.Response(jsonEncode({'status': true}), 200);
    }
    if (path == '/api/auth/request-password-reset') {
      return http.Response(jsonEncode({'status': true}), 200);
    }
    if (path == '/api/auth/opaque/register/start') {
      _lastRegistration = jsonDecode(request.body) as Map<String, dynamic>;
      return http.Response(
        jsonEncode({
          'flowId': 'reg-flow-1',
          'accountId': accountId,
          'credentialId': credentialId,
          'credentialEpoch': 1,
          'keyEpoch': 1,
          'response': encodeBase64UrlNoPad(Uint8List(64)),
        }),
        200,
      );
    }
    if (path == '/api/auth/opaque/register/finish') {
      return http.Response(
        jsonEncode({
          'accountId': accountId,
          'credentialId': credentialId,
          'credentialEpoch': 1,
          'keyEpoch': 1,
        }),
        200,
        headers: {
          'set-cookie': 'lotus.citizens_session=test-cookie; Path=/; HttpOnly',
        },
      );
    }
    if (path == '/api/auth/opaque/login/start') {
      return http.Response(
        jsonEncode({
          'flowId': 'flow-1',
          'response': encodeBase64UrlNoPad(Uint8List(320)),
        }),
        200,
      );
    }
    if (path == '/api/auth/opaque/login/finish') {
      return http.Response(
        jsonEncode({
          'accountId': accountId,
          'credentialId': credentialId,
          'credentialEpoch': 1,
          'keyEpoch': 1,
        }),
        200,
        headers: {
          'set-cookie': 'lotus.citizens_session=test-cookie; Path=/; HttpOnly',
        },
      );
    }
    if (path == '/api/auth/account') {
      return http.Response(
        jsonEncode({
          'accountId': accountId,
          'email': 'alice@example.test',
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
    if (path == '/api/auth/vase-assertion') {
      return http.Response(
        jsonEncode({
          'accountId': accountId,
          'sessionId': sessionId,
          'credentialEpoch': 1,
          'token': assertionToken,
          'expiresAt': DateTime.now()
              .add(const Duration(minutes: 5))
              .toUtc()
              .toIso8601String(),
        }),
        200,
      );
    }
    if (path == '/api/v1/backup-profiles') {
      return http.Response(
        jsonEncode({
          'profiles': [
            {
              'ProfileID': chain.profileId,
              'ChainID': chain.chainId,
              'Genesis': chain.genesis,
              'Checkpoint': chain.checkpoint,
            },
          ],
        }),
        200,
      );
    }
    if (path == '/api/v1/backups' && request.method == 'GET') {
      return http.Response(
        jsonEncode({'backups': records.values.toList()}),
        200,
      );
    }
    if (path.startsWith('/api/v1/backups/') && request.method == 'PUT') {
      final walletId = path.split('/').last;
      final body = jsonDecode(request.body) as Map<String, dynamic>;
      final expectedRev = body['expectedRevision'] as int;
      final scope = WalletScope(
        accountId: accountId,
        walletId: walletId,
        profileId: chain.profileId,
        chainId: chain.chainId,
        genesis: chain.genesis,
        checkpoint: chain.checkpoint,
      );
      final record = <String, dynamic>{
        'scope': scope.toJson(),
        'revision': expectedRev + 1,
        'credentialEpoch': 1,
        'deleted': false,
        'envelope': body['envelope'],
      };
      records[walletId] = record;
      return http.Response(jsonEncode(record), 200);
    }
    if (path.startsWith('/api/v1/backups/') && request.method == 'GET') {
      final walletId = path.split('/').last;
      final record = records[walletId];
      if (record == null) return http.Response('{}', 404);
      return http.Response(jsonEncode(record), 200);
    }
    return http.Response('{}', 404);
  });
}

Map<String, dynamic>? _lastRegistration;

void main() {
  const accountId = '10000000-0000-4000-8000-000000000001';
  const credentialId = '10000000-0000-4000-8000-000000000002';
  const sessionId = '10000000-0000-4000-8000-000000000003';
  final seedHex = List.generate(32, (i) => (i + 1).toRadixString(16).padLeft(2, '0')).join();
  final initialMaterial = 'vase-frank-root-v1:$seedHex';

  testWidgets(
    'shows clear banner and disables actions when native OPAQUE FFI is unavailable',
    (tester) async {
      final wallet = _TestWalletModel(initialMaterial);
      addTearDown(wallet.dispose);
      final service = CloudBackupService(
        autoLoadNative: const bool.fromEnvironment('dart.library.js_interop'),
      );

      await tester.pumpWidget(
        ChangeNotifierProvider<WalletModel>.value(
          value: wallet,
          child: MaterialApp(home: CloudBackupScreen(service: service)),
        ),
      );

      expect(
        find.byKey(const ValueKey('cloud-backup-native-unavailable-banner')),
        findsOneWidget,
      );
      final uploadBtn = tester.widget<FilledButton>(
        find.byKey(const ValueKey('cloud-backup-upload-btn')),
      );
      expect(uploadBtn.onPressed, isNull);
    },
  );

  testWidgets(
    'explains the testnet reset before asking for credentials or opening a backup',
    (tester) async {
      final wallet = _TestWalletModel(initialMaterial);
      addTearDown(wallet.dispose);
      final service = CloudBackupService(
        opaqueBridge: _FakeOpaqueBridge(),
        httpClient: MockClient((_) async {
          fail('An unqualified testnet must not send a cloud backup request.');
        }),
      );

      await tester.pumpWidget(
        ChangeNotifierProvider<WalletModel>.value(
          value: wallet,
          child: MaterialApp(home: CloudBackupScreen(service: service)),
        ),
      );
      expect(find.text(cloudBackupTestnetResetMessage), findsOneWidget);
      final restore = tester.widget<OutlinedButton>(
        find.byKey(const ValueKey('cloud-backup-restore-btn')),
      );
      expect(restore.onPressed, isNull);
      await expectLater(
        service.unlockAndRestoreBackup(email: 'alice@example.test', password: ''),
        throwsA(isA<StateError>().having(
          (error) => error.message,
          'message',
          cloudBackupTestnetResetMessage,
        )),
      );
    },
    // Reset checkpoint is already admitted.
    skip: true,
  );

  testWidgets(
    'creates encrypted cloud backup and unlocks/restores it into WalletModel',
    (tester) async {
      final backend = _makeBackupBackend(
        accountId: accountId,
        credentialId: credentialId,
        sessionId: sessionId,
        chain: fixtureTestnetBackupChain,
      );
      final service = CloudBackupService(
        chain: fixtureTestnetBackupChain,
        opaqueBridge: _FakeOpaqueBridge(),
        httpClient: backend,
      );
      final wallet = _TestWalletModel(initialMaterial);
      addTearDown(wallet.dispose);

      await tester.pumpWidget(
        ChangeNotifierProvider<WalletModel>.value(
          value: wallet,
          child: MaterialApp(home: CloudBackupScreen(service: service)),
        ),
      );

      await tester.enterText(
        find.byKey(const ValueKey('cloud-backup-email-input')),
        'alice@example.test',
      );
      await tester.enterText(
        find.byKey(const ValueKey('cloud-backup-password-input')),
        'correct-password',
      );
      await tester.tap(find.byKey(const ValueKey('cloud-backup-upload-btn')));
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('cloud-backup-status-text')),
        findsOneWidget,
      );
      expect(find.textContaining('revision 1'), findsOneWidget);

      // Simulate restoring onto a device with a different local seed.
      await wallet.setSeed('vase-frank-root-v1:${'ff' * 32}');
      wallet.restoredMaterials.clear();

      await tester.enterText(
        find.byKey(const ValueKey('cloud-backup-password-input')),
        'correct-password',
      );
      await tester.tap(find.byKey(const ValueKey('cloud-backup-restore-btn')));
      await tester.pumpAndSettle();

      expect(wallet.restoredMaterials, equals([initialMaterial]));
      expect(find.textContaining('unlocked and restored'), findsOneWidget);

      // Wrong password surfaces authentication failure cleanly.
      await tester.enterText(
        find.byKey(const ValueKey('cloud-backup-password-input')),
        'wrong-password',
      );
      await tester.tap(find.byKey(const ValueKey('cloud-backup-restore-btn')));
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('cloud-backup-error-text')),
        findsOneWidget,
      );
      expect(find.textContaining('Authentication failed'), findsOneWidget);
    },
  );

  testWidgets('Settings Wallet & Security exposes Encrypted Cloud Backup entry',
      (tester) async {
    final wallet = _TestWalletModel(initialMaterial);
    addTearDown(wallet.dispose);
    final config = VaseServerConfig();
    addTearDown(config.dispose);

    await tester.pumpWidget(
      ChangeNotifierProvider<WalletModel>.value(
        value: wallet,
        child: MaterialApp(home: SettingsPage(serverConfig: config)),
      ),
    );
    await tester.pump();

    final row = find.byKey(const ValueKey('settings-cloud-backup-row'));
    expect(row, findsOneWidget);
    expect(find.text('Lotus Account & Cloud Backup'), findsOneWidget);
  });

  testWidgets('Create account enrollment and forgot password flows work',
      (tester) async {
    final wallet = _TestWalletModel(initialMaterial);
    addTearDown(wallet.dispose);
    final chain = WalletChainIdentity(
      profileId: 'lotus-testnet',
      chainId: '11' * 32,
      genesis: '22' * 32,
      checkpoint: '33' * 32,
    );
    final service = CloudBackupService(
      chain: chain,
      opaqueBridge: _FakeOpaqueBridge(),
      httpClient: _makeBackupBackend(
        accountId: accountId,
        credentialId: credentialId,
        sessionId: sessionId,
        chain: chain,
      ),
    );

    await tester.pumpWidget(
      ChangeNotifierProvider<WalletModel>.value(
        value: wallet,
        child: MaterialApp(home: CloudBackupScreen(service: service)),
      ),
    );

    // Switch to Create mode and request verification link.
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();

    await tester.enterText(
      find.byKey(const ValueKey('cloud-backup-signup-email-input')),
      'newuser@example.test',
    );
    await tester.tap(
      find.byKey(const ValueKey('cloud-backup-signup-send-btn')),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('Check your inbox'), findsOneWidget);

    // Paste verification link and complete registration + backup.
    final fakeToken = encodeBase64UrlNoPad(Uint8List(32)..fillRange(0, 32, 0x33));
    await tester.enterText(
      find.byKey(const ValueKey('cloud-backup-enroll-token-input')),
      'https://wallet.lotus.net/#enroll=$fakeToken',
    );
    await tester.enterText(
      find.byKey(const ValueKey('cloud-backup-signup-password-input')),
      'correct-password-1234',
    );
    await tester.enterText(
      find.byKey(const ValueKey('cloud-backup-signup-confirm-input')),
      'correct-password-1234',
    );
    await tester.drag(find.byType(ListView), const Offset(0, -300));
    await tester.pumpAndSettle();
    await tester.tap(
      find.byKey(const ValueKey('cloud-backup-signup-complete-btn')),
    );
    await tester.pumpAndSettle();

    expect(
      find.textContaining('Lotus account created and wallet backed up'),
      findsOneWidget,
    );
    expect(_lastRegistration?['lotusUpdates'], isTrue);

    // Switch to Reset mode via Forgot password? button and verify warning + submit.
    await tester.tap(find.byKey(const ValueKey('cloud-backup-forgot-btn')));
    await tester.pumpAndSettle();

    expect(
      find.byKey(const ValueKey('cloud-backup-reset-warning')),
      findsOneWidget,
    );
    expect(
      find.textContaining('wallet will be lost unless you have your Recovery Code'),
      findsOneWidget,
    );

    await tester.enterText(
      find.byKey(const ValueKey('cloud-backup-reset-email-input')),
      'newuser@example.test',
    );
    await tester.tap(
      find.byKey(const ValueKey('cloud-backup-reset-submit-btn')),
    );
    await tester.pumpAndSettle();

    expect(
      find.textContaining('check your inbox for a password reset link'),
      findsOneWidget,
    );
  });
}
