import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/push/push_client.dart';
import 'package:vase/features/settings/settings_page.dart';

class _MemorySecureStorage extends FlutterSecureStorage {
  _MemorySecureStorage();
  final Map<String, String> data = {};

  @override
  Future<String?> read({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async => data[key];

  @override
  Future<void> write({
    required String key,
    required String? value,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    if (value == null) {
      data.remove(key);
    } else {
      data[key] = value;
    }
  }

  @override
  Future<void> delete({
    required String key,
    AppleOptions? iOptions,
    AndroidOptions? aOptions,
    LinuxOptions? lOptions,
    WebOptions? webOptions,
    AppleOptions? mOptions,
    WindowsOptions? wOptions,
  }) async {
    data.remove(key);
  }
}

void main() {
  group('sanitizeVaseServerOrigin', () {
    test('accepts HTTPS and loopback dev URLs and rejects unsafe inputs', () {
      expect(
        sanitizeVaseServerOrigin('https://wallet.lotus.net/'),
        'https://wallet.lotus.net',
      );
      expect(
        sanitizeVaseServerOrigin('relay.example.org:8443'),
        'https://relay.example.org:8443',
      );
      expect(
        sanitizeVaseServerOrigin('http://localhost:8080/'),
        'http://localhost:8080',
      );
      expect(
        sanitizeVaseServerOrigin('http://127.0.0.1:9000'),
        'http://127.0.0.1:9000',
      );
      expect(sanitizeVaseServerOrigin('http://insecure.example.com'), isNull);
      expect(sanitizeVaseServerOrigin('https://user@host.example'), isNull);
      expect(sanitizeVaseServerOrigin('https://host.example/path'), isNull);
      expect(sanitizeVaseServerOrigin('https://host.example?a=1'), isNull);
      expect(sanitizeVaseServerOrigin('   '), isNull);
    });
  });

  group('VaseServerConfig', () {
    test('persists custom origin, routes PayreqClient & PushClient, and resets to default', () async {
      final storage = _MemorySecureStorage();
      final config = VaseServerConfig(storage: storage);
      addTearDown(config.dispose);

      await config.load();
      expect(config.origin, UnifiedBackendEndpoints.defaultOrigin);
      expect(config.displayHost, 'wallet.lotus.net');
      expect(config.isCustom, isFalse);

      final payreq = PayreqClient(serverConfig: config);
      final push = PushClient(serverConfig: config);
      addTearDown(payreq.close);

      // Default routes keep wallet.lotus.net for pairing & lotus.net for push/payreq
      expect(payreq.endpoints.lotusOrigin, unifiedLotusOrigin);
      expect(push.baseOrigin, unifiedLotusOrigin);

      // Custom origin routes all unified services to the configured server
      await config.setOrigin('https://my-vase.example.org/');
      expect(config.isCustom, isTrue);
      expect(config.displayHost, 'my-vase.example.org');
      expect(payreq.endpoints.walletOrigin, 'https://my-vase.example.org');
      expect(payreq.endpoints.lotusOrigin, 'https://my-vase.example.org');
      expect(push.baseOrigin, 'https://my-vase.example.org');

      // Reload into fresh instance from same storage
      final reloaded = VaseServerConfig(storage: storage);
      addTearDown(reloaded.dispose);
      await reloaded.load();
      expect(reloaded.origin, 'https://my-vase.example.org');

      // Reset restores defaults
      await reloaded.resetToDefault();
      expect(reloaded.isCustom, isFalse);
      expect(reloaded.origin, UnifiedBackendEndpoints.defaultOrigin);
      expect(storage.data.containsKey(vaseServerOriginStorageKey), isFalse);
    });
  });

  group('SettingsPage grouped layout & sub-screens', () {
    testWidgets(
      'groups Wallet & Security, Notifications, and More with Network & Server + Help & Community sub-screens',
      (tester) async {
        final storage = _MemorySecureStorage();
        final config = VaseServerConfig(storage: storage);
        await config.load();
        addTearDown(config.dispose);
        tester.view.physicalSize = const Size(800, 1200);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);

        await tester.pumpWidget(
          MaterialApp(home: SettingsPage(serverConfig: config)),
        );
        await tester.pumpAndSettle();

        // 3 logical groups on the main Settings page
        expect(find.text('Wallet & Security'), findsOneWidget);
        expect(find.text('Notifications'), findsOneWidget);
        expect(find.text('More'), findsOneWidget);

        // Tightened 1-line Settings toggle copy
        expect(find.text('Coarse Location'), findsOneWidget);
        expect(find.text('Local alerts & protection'), findsOneWidget);
        expect(find.text('Lotus Fortunes'), findsOneWidget);
        expect(find.text('Weekly reminders'), findsOneWidget);

        // Compact More section with 2 sub-screen rows
        expect(find.text('Network & Server'), findsOneWidget);
        expect(find.text('Help & Community'), findsOneWidget);
        expect(find.textContaining('wallet.lotus.net · '), findsOneWidget);

        // Push Network & Server sub-screen, verify validation error, then save valid HTTPS
        final networkRow = find.byKey(
          const ValueKey('settings-network-server-row'),
        );
        await tester.ensureVisible(networkRow);
        await tester.pumpAndSettle();
        await tester.tap(networkRow);
        await tester.pumpAndSettle();
        expect(find.text('Active Network'), findsOneWidget);

        await tester.enterText(
          find.byKey(const ValueKey('settings-server-input')),
          'http://not-loopback.example',
        );
        await tester.tap(find.byKey(const ValueKey('settings-server-save-btn')));
        await tester.pumpAndSettle();
        expect(
          find.textContaining('Enter a valid HTTPS server URL'),
          findsOneWidget,
        );

        await tester.enterText(
          find.byKey(const ValueKey('settings-server-input')),
          'https://node.example.org',
        );
        await tester.tap(find.byKey(const ValueKey('settings-server-save-btn')));
        await tester.pumpAndSettle();
        expect(config.origin, 'https://node.example.org');
        expect(find.textContaining('node.example.org · '), findsOneWidget);

        // Reopen Network & Server and reset to default
        await tester.ensureVisible(networkRow);
        await tester.pumpAndSettle();
        await tester.tap(networkRow);
        await tester.pumpAndSettle();
        await tester.tap(
          find.byKey(const ValueKey('settings-server-reset-btn')),
        );
        await tester.pumpAndSettle();
        expect(config.isCustom, isFalse);
        expect(find.textContaining('wallet.lotus.net · '), findsOneWidget);

        // Push Help & Community sub-screen and verify links + Version
        final helpRow = find.byKey(const ValueKey('settings-help-community-row'));
        await tester.ensureVisible(helpRow);
        await tester.pumpAndSettle();
        await tester.tap(helpRow);
        await tester.pumpAndSettle();
        expect(find.text('Help'), findsOneWidget);
        expect(find.text('Website'), findsOneWidget);
        expect(find.text('Community'), findsOneWidget);
        expect(find.text('Version'), findsOneWidget);
      },
    );
  });
}
