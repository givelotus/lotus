import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:local_auth/local_auth.dart';
import 'package:local_auth_platform_interface/local_auth_platform_interface.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/settings/recovery_page.dart';
import 'package:vase/features/settings/settings_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/services/biometric_lock_service.dart';

import 'secure_storage_test.dart' show MemoryStorage;

const _testMnemonic =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

class _StubWalletModel extends WalletModel {
  _StubWalletModel() : super(null, initialize: false);
  @override
  String get seed => _testMnemonic;
  @override
  String get password => '';
  @override
  bool get initialized => true;
}

class FakeLocalAuthentication implements LocalAuthentication {
  FakeLocalAuthentication({
    this.deviceSupported = true,
    this.biometricsSupported = true,
    this.enrolledBiometrics = const <BiometricType>[BiometricType.face],
    List<Object>? authOutcomes,
  }) : _authOutcomes = List<Object>.from(authOutcomes ?? const <Object>[true]);

  bool deviceSupported;
  bool biometricsSupported;
  List<BiometricType> enrolledBiometrics;
  final List<Object> _authOutcomes;
  final List<String> reasons = <String>[];
  final List<bool> biometricOnlyCalls = <bool>[];
  int authCallCount = 0;

  void enqueueOutcome(Object outcome) => _authOutcomes.add(outcome);

  @override
  Future<bool> get canCheckBiometrics async => biometricsSupported;

  @override
  Future<bool> isDeviceSupported() async => deviceSupported;

  @override
  Future<List<BiometricType>> getAvailableBiometrics() async =>
      enrolledBiometrics;

  @override
  Future<bool> authenticate({
    required String localizedReason,
    Iterable<AuthMessages> authMessages = const <AuthMessages>[],
    bool biometricOnly = false,
    bool sensitiveTransaction = true,
    bool persistAcrossBackgrounding = false,
  }) async {
    authCallCount++;
    reasons.add(localizedReason);
    biometricOnlyCalls.add(biometricOnly);
    final outcome = _authOutcomes.length > 1
        ? _authOutcomes.removeAt(0)
        : (_authOutcomes.isNotEmpty ? _authOutcomes.first : true);
    if (outcome is Exception) throw outcome;
    return outcome as bool;
  }

  @override
  Future<bool> stopAuthentication() async => true;
}

void main() {
  group('BiometricLockService unit tests', () {
    test('detects Face ID, Touch ID, Biometrics, Device Passcode, and Unavailable', () async {
      final storage = MemoryStorage({});

      final faceService = BiometricLockService(
        localAuth: FakeLocalAuthentication(
          enrolledBiometrics: const [BiometricType.face],
        ),
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await faceService.load();
      expect(faceService.capability, BiometricCapabilityKind.faceId);
      expect(faceService.capabilityLabel, 'Face ID');
      expect(faceService.isSupported, isTrue);

      final touchService = BiometricLockService(
        localAuth: FakeLocalAuthentication(
          enrolledBiometrics: const [BiometricType.fingerprint],
        ),
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await touchService.load();
      expect(touchService.capability, BiometricCapabilityKind.touchId);
      expect(touchService.capabilityLabel, 'Touch ID');

      final androidService = BiometricLockService(
        localAuth: FakeLocalAuthentication(
          enrolledBiometrics: const [BiometricType.strong],
        ),
        storage: storage,
        platformOverride: TargetPlatform.android,
      );
      await androidService.load();
      expect(androidService.capability, BiometricCapabilityKind.biometrics);
      expect(androidService.capabilityLabel, 'Biometrics');

      // Device without enrolled biometrics still supports device passcode fallback.
      final passcodeService = BiometricLockService(
        localAuth: FakeLocalAuthentication(
          deviceSupported: true,
          biometricsSupported: false,
          enrolledBiometrics: const [],
        ),
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await passcodeService.load();
      expect(passcodeService.capability, BiometricCapabilityKind.devicePasscode);
      expect(passcodeService.capabilityLabel, 'Device Passcode');
      expect(passcodeService.isSupported, isTrue);
      expect(passcodeService.hasBiometrics, isFalse);

      final unsupportedService = BiometricLockService(
        localAuth: FakeLocalAuthentication(
          deviceSupported: false,
          biometricsSupported: false,
          enrolledBiometrics: const [],
        ),
        storage: storage,
      );
      await unsupportedService.load();
      expect(unsupportedService.capability, BiometricCapabilityKind.unavailable);
      expect(unsupportedService.isSupported, isFalse);
    });

    test('persists preference and fails closed on cold launch', () async {
      final storage = MemoryStorage({});
      final fakeAuth = FakeLocalAuthentication();
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await service.load();
      expect(service.enabled, isFalse);
      expect(service.locked, isFalse);

      final enabledOk = await service.setEnabled(true);
      expect(enabledOk, isTrue);
      expect(service.enabled, isTrue);
      expect(storage.values[biometricLockEnabledStorageKey], 'true');
      expect(fakeAuth.biometricOnlyCalls.last, isFalse);

      // Simulate cold launch with a fresh service instance reading same storage.
      final coldLaunch = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await coldLaunch.load();
      expect(coldLaunch.enabled, isTrue);
      expect(coldLaunch.locked, isTrue);

      // Unlocking clears lock state.
      final unlocked = await coldLaunch.unlock();
      expect(unlocked, isTrue);
      expect(coldLaunch.locked, isFalse);
    });

    test('enforces resume lock after grace period and respects grace window', () async {
      var now = DateTime.utc(2026, 12, 9, 12, 0, 0);
      final storage = MemoryStorage({biometricLockEnabledStorageKey: 'true'});
      final fakeAuth = FakeLocalAuthentication();
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
        gracePeriod: const Duration(seconds: 30),
        clock: () => now,
      );
      await service.load();
      expect(await service.unlock(), isTrue);
      expect(service.locked, isFalse);

      // Background for 15s (< 30s grace period): remains unlocked.
      service.onAppLifecycleStateChanged(AppLifecycleState.paused);
      now = now.add(const Duration(seconds: 15));
      service.onAppLifecycleStateChanged(AppLifecycleState.resumed);
      expect(service.locked, isFalse);

      // Background for 35s (>= 30s grace period): locks on resume.
      service.onAppLifecycleStateChanged(AppLifecycleState.paused);
      now = now.add(const Duration(seconds: 35));
      service.onAppLifecycleStateChanged(AppLifecycleState.resumed);
      expect(service.locked, isTrue);
    });

    test('handles cancel and retry cleanly without unlocking on cancel', () async {
      final storage = MemoryStorage({biometricLockEnabledStorageKey: 'true'});
      final fakeAuth = FakeLocalAuthentication(
        authOutcomes: [
          const LocalAuthException(code: LocalAuthExceptionCode.userCanceled),
          true,
        ],
      );
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
      );
      await service.load();
      expect(service.locked, isTrue);

      // First attempt: user cancels.
      expect(await service.unlock(), isFalse);
      expect(service.locked, isTrue);
      expect(service.lastError, contains('canceled'));

      // Second attempt: user succeeds.
      expect(await service.unlock(), isTrue);
      expect(service.locked, isFalse);
      expect(service.lastError, isNull);
    });

    test('supports device-without-biometrics passcode fallback with biometricOnly: false', () async {
      final storage = MemoryStorage({});
      final fakeAuth = FakeLocalAuthentication(
        deviceSupported: true,
        biometricsSupported: false,
        enrolledBiometrics: const [],
        authOutcomes: [true, true],
      );
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
      );
      await service.load();
      expect(service.capability, BiometricCapabilityKind.devicePasscode);
      expect(await service.setEnabled(true), isTrue);
      expect(
        await service.authenticateForAction(SensitiveWalletAction.sendPayment),
        isTrue,
      );
      expect(fakeAuth.biometricOnlyCalls, everyElement(isFalse));
    });
  });

  group('BiometricLockGate & UI widget tests', () {
    testWidgets('shows lock overlay on cold launch and unlocks on retry tap', (
      tester,
    ) async {
      final storage = MemoryStorage({biometricLockEnabledStorageKey: 'true'});
      final fakeAuth = FakeLocalAuthentication(
        authOutcomes: [false, true],
      );
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await service.load();

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: BiometricLockGate(
            service: service,
            autoPrompt: false,
            child: const Scaffold(body: Center(child: Text('Balance: 42 XPI'))),
          ),
        ),
      );
      await tester.pump();

      expect(find.byKey(const ValueKey('biometric-lock-overlay')), findsOneWidget);
      expect(find.text('Vase is Locked'), findsOneWidget);

      // First tap fails -> stays locked with error message.
      await tester.tap(find.byKey(const ValueKey('biometric-unlock-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('biometric-lock-overlay')), findsOneWidget);
      expect(find.byKey(const ValueKey('biometric-lock-error')), findsOneWidget);

      // Second tap succeeds -> overlay disappears and balance is visible.
      await tester.tap(find.byKey(const ValueKey('biometric-unlock-button')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('biometric-lock-overlay')), findsNothing);
      expect(find.text('Balance: 42 XPI'), findsOneWidget);
    });

    testWidgets('Settings -> Wallet & Security toggle enables and disables lock', (
      tester,
    ) async {
      final storage = MemoryStorage({});
      final fakeAuth = FakeLocalAuthentication(
        authOutcomes: [true, true],
      );
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await service.load();
      final serverConfig = VaseServerConfig(storage: storage);
      await serverConfig.load();

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: SettingsPage(
            serverConfig: serverConfig,
            biometricLockService: service,
          ),
        ),
      );
      await tester.pumpAndSettle();

      final toggle = find.byKey(const ValueKey('settings-biometric-lock-toggle'));
      expect(toggle, findsOneWidget);
      expect(find.text('Face ID Lock'), findsOneWidget);

      await tester.tap(toggle);
      await tester.pumpAndSettle();
      expect(service.enabled, isTrue);

      await tester.tap(toggle);
      await tester.pumpAndSettle();
      expect(service.enabled, isFalse);
    });

    testWidgets('RecoveryPage gates Reveal Recovery Code when lock is enabled', (
      tester,
    ) async {
      final storage = MemoryStorage({biometricLockEnabledStorageKey: 'true'});
      final fakeAuth = FakeLocalAuthentication(
        authOutcomes: [false, true],
      );
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
      );
      await service.load();

      final walletModel = _StubWalletModel();
      addTearDown(walletModel.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: walletModel),
            ChangeNotifierProvider<BiometricLockService>.value(value: service),
          ],
          child: MaterialApp(
            theme: AppTheme.lotusTheme,
            home: RecoveryPage(biometricLockService: service),
          ),
        ),
      );
      await tester.pumpAndSettle();

      final revealBtn = find.text('Reveal Recovery Code');
      expect(revealBtn, findsOneWidget);

      // First tap: auth returns false -> Recovery Code stays hidden.
      await tester.tap(revealBtn);
      await tester.pumpAndSettle();
      expect(find.text('Copy Recovery Code'), findsNothing);

      // Second tap: auth returns true -> Recovery Code is revealed.
      await tester.tap(revealBtn);
      await tester.pumpAndSettle();
      expect(find.text('Copy Recovery Code'), findsOneWidget);
      expect(find.text('Hide'), findsOneWidget);
    });

    testWidgets('PairingPage gates Send Wallet QR behind biometrics when enabled', (
      tester,
    ) async {
      final storage = MemoryStorage({biometricLockEnabledStorageKey: 'true'});
      final fakeAuth = FakeLocalAuthentication(authOutcomes: [true]);
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await service.load();
      final serverConfig = VaseServerConfig(storage: storage);
      await serverConfig.load();

      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: PairingPage(
            serverConfig: serverConfig,
            biometricLockService: service,
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('pairing-send-biometric-gate')),
        findsOneWidget,
      );
      expect(find.text('6-digit pairing PIN'), findsNothing);

      await tester.tap(
        find.byKey(const ValueKey('pairing-send-unlock-button')),
      );
      await tester.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('pairing-send-biometric-gate')),
        findsNothing,
      );
      expect(find.text('6-digit pairing PIN'), findsOneWidget);
    });

    testWidgets('onboarding prompt is dismissible and enables lock when accepted', (
      tester,
    ) async {
      final storage = MemoryStorage({});
      final fakeAuth = FakeLocalAuthentication(authOutcomes: [true]);
      final service = BiometricLockService(
        localAuth: fakeAuth,
        storage: storage,
        platformOverride: TargetPlatform.iOS,
      );
      await service.load();

      late BuildContext captured;
      await tester.pumpWidget(
        MaterialApp(
          theme: AppTheme.lotusTheme,
          home: Builder(
            builder: (ctx) {
              captured = ctx;
              return const Scaffold(body: SizedBox.shrink());
            },
          ),
        ),
      );

      final future = maybeShowBiometricOnboardingPrompt(
        captured,
        service: service,
      );
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('biometric-onboarding-dialog')),
        findsOneWidget,
      );

      await tester.tap(
        find.byKey(const ValueKey('biometric-onboarding-enable')),
      );
      await tester.pumpAndSettle();
      expect(await future, isTrue);
      expect(service.enabled, isTrue);
      expect(service.onboardingPrompted, isTrue);
    });
  });

  group('Platform permission manifests', () {
    test('iOS Info.plist declares NSFaceIDUsageDescription', () {
      final plist = File('ios/Runner/Info.plist').readAsStringSync();
      expect(plist, contains('<key>NSFaceIDUsageDescription</key>'));
    });

    test('AndroidManifest.xml declares USE_BIOMETRIC permission', () {
      final manifest = File(
        'android/app/src/main/AndroidManifest.xml',
      ).readAsStringSync();
      expect(manifest, contains('android.permission.USE_BIOMETRIC'));
    });
  });
}
