// The network switch in Settings, the network label on the home screen, and
// the messages for payment links that belong to the other network.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' as config;
import 'package:vase/config/theme.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/settings/settings_page.dart';
import 'package:vase/features/wallet/network_switcher.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/main.dart';
import 'package:vase/utils/payment.dart';

import 'secure_storage_test.dart' show MemoryStorage;
import 'support/v2_fixture.dart';

class _Model extends WalletModel {
  _Model(V2Network network, {this.isSending = false})
    : super(null, network: network, initialize: false);

  final bool isSending;

  @override
  bool get sending => isSending;
}

void main() {
  late V2Network previous;
  setUp(() => previous = config.activeNetwork);
  tearDown(() => config.activeNetwork = previous);

  setUpAll(() async {
    final icons = FontLoader('MaterialIcons')
      ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
  });

  Future<NetworkSwitcher> openNetworkPage(
    WidgetTester tester,
    V2Network network, {
    bool sending = false,
  }) async {
    tester.view.physicalSize = const Size(800, 1200);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final switcher = NetworkSwitcher(
      network,
      storage: MemoryStorage({}),
      openChronik: (_) async => null,
    );
    final model = _Model(network, isSending: sending);
    final server = VaseServerConfig(storage: MemoryStorage({}));
    await server.load();
    addTearDown(model.dispose);
    addTearDown(switcher.dispose);
    addTearDown(server.dispose);
    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<NetworkSwitcher>.value(value: switcher),
          ChangeNotifierProvider<WalletModel>.value(value: model),
        ],
        child: MaterialApp(home: SettingsPage(serverConfig: server)),
      ),
    );
    await tester.pumpAndSettle();
    final row = find.byKey(const ValueKey('settings-network-server-row'));
    await tester.ensureVisible(row);
    await tester.pumpAndSettle();
    await tester.tap(row);
    await tester.pumpAndSettle();
    return switcher;
  }

  testWidgets('Settings shows the active network and switches after one '
      'confirmation', (tester) async {
    final switcher = await openNetworkPage(tester, V2Network.mainnet);
    expect(
      find.descendant(
        of: find.byKey(const ValueKey('settings-active-network')),
        matching: find.text('Lotus'),
      ),
      findsOneWidget,
    );
    expect(find.text('Lotus testnet (test funds)'), findsOneWidget);

    await tester.tap(find.byKey(const ValueKey('settings-network-testnet')));
    await tester.pumpAndSettle();
    expect(find.text('Switch to Lotus testnet?'), findsOneWidget);
    expect(
      find.text(
        'Your Lotus wallet stays on this phone and comes back when you '
        'switch again.',
      ),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const ValueKey('settings-network-confirm')));
    await tester.pumpAndSettle();
    expect(switcher.network, V2Network.testnet);
  });

  testWidgets('cancelling the confirmation does not switch', (tester) async {
    final switcher = await openNetworkPage(tester, V2Network.testnet);
    await tester.tap(find.byKey(const ValueKey('settings-network-mainnet')));
    await tester.pumpAndSettle();
    expect(find.text('Switch to Lotus?'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('settings-network-cancel')));
    await tester.pumpAndSettle();
    expect(switcher.network, V2Network.testnet);
  });

  testWidgets('the switch is disabled while a payment is sending', (
    tester,
  ) async {
    final switcher = await openNetworkPage(
      tester,
      V2Network.mainnet,
      sending: true,
    );
    expect(
      find.text('Finish the payment in progress before switching networks.'),
      findsOneWidget,
    );
    await tester.tap(
      find.byKey(const ValueKey('settings-network-testnet')),
      warnIfMissed: false,
    );
    await tester.pumpAndSettle();
    expect(find.text('Switch to Lotus testnet?'), findsNothing);
    expect(switcher.network, V2Network.mainnet);
  });

  for (final (network, label) in [
    (V2Network.mainnet, 'Lotus'),
    (V2Network.testnet, 'Lotus testnet · Test funds'),
  ]) {
    testWidgets('home shows "$label" on ${network.name}', (tester) async {
      config.activeNetwork = network;
      final model = _Model(network);
      final send = SendModel();
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => HomePage(
              scannerBuilder: (_) => const ColoredBox(color: Colors.black),
            ),
          ),
        ],
      );
      addTearDown(router.dispose);
      addTearDown(model.dispose);
      addTearDown(send.dispose);
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: model),
            ChangeNotifierProvider<SendModel>.value(value: send),
          ],
          child: MaterialApp.router(
            routerConfig: router,
            theme: AppTheme.lotusTheme,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.descendant(
          of: find.byKey(const ValueKey('home-network-label')),
          matching: find.text(label),
          matchRoot: true,
        ),
        findsOneWidget,
      );
    });
  }

  for (final (network, other, otherName) in [
    (V2Network.mainnet, V2Network.testnet, 'Lotus testnet'),
    (V2Network.testnet, V2Network.mainnet, 'Lotus'),
  ]) {
    testWidgets('a ${other.name} link on ${network.name} names the other '
        'network; a garbage link stays generic', (tester) async {
      config.activeNetwork = network;
      final send = SendModel();
      final model = _Model(network);
      addTearDown(model.dispose);
      addTearDown(send.dispose);
      final address = fixtureKey(1).address(other).encode();
      expect(
        otherNetworkMessage('lotus:$address?amount=1'),
        'This link is for $otherName. '
        'Switch networks in Settings > Network & Server to open it.',
      );
      expect(otherNetworkMessage('lotus:garbage?amount=1'), isNull);

      for (final (link, message) in [
        (
          'lotus:$address?amount=1',
          'This link is for $otherName. '
              'Switch networks in Settings > Network & Server to open it.',
        ),
        ('lotus:garbage', 'This Lotus link is invalid for this wallet.'),
      ]) {
        await tester.pumpWidget(
          MultiProvider(
            key: UniqueKey(),
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: model),
              ChangeNotifierProvider<SendModel>.value(value: send),
            ],
            child: VaseApp(initialPaymentLink: link),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text(message), findsOneWidget, reason: link);
      }
    });
  }
}
