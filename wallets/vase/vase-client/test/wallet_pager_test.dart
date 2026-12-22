import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:provider/provider.dart';
import 'package:vase/wallet/keys.dart';

import 'support/v2_fixture.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:vase/config/theme.dart';
import 'package:vase/features/dashboard/dashboard_view.dart';
import 'package:vase/features/home/wallet_pager.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/contacts_page.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'secure_storage_test.dart' show MemoryStorage;
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/wallet.dart';

class _NoPhoneContacts extends DeviceContacts {
  @override
  bool get supported => false;
}

class _FixtureWallet implements Wallet {
  @override
  final Keys keys = fixtureKeys();
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _WalletModel extends WalletModel {
  _WalletModel()
    : super(ChronikV2Client('http://unused.invalid'), initialize: false);
  final _fixture = _FixtureWallet();
  @override
  Wallet get wallet => _fixture;
}

void main() {
  late WalletModel wallet;
  late SendModel send;
  late GoRouter router;
  late ValueChanged<String?> scan;

  Future<void> launch(WidgetTester tester, {String location = '/'}) async {
    wallet = _WalletModel()..balance = WalletBalance(balance: BigInt.zero);
    send = SendModel();
    final contacts = ContactsModel(storage: MemoryStorage({}));
    await contacts.load();
    addTearDown(contacts.dispose);
    router = GoRouter(
      initialLocation: location,
      routes: [
        ...walletPageRoutes(
          contactsBuilder: (back) => ContactsPage(
            onBack: back,
            model: contacts,
            deviceContacts: _NoPhoneContacts(),
          ),
          scannerBuilder: (onScan) {
            scan = onScan;
            return const ColoredBox(
              key: ValueKey('scanner'),
              color: Colors.black,
            );
          },
        ),
        GoRoute(
          path: '/send',
          builder: (context, _) => Scaffold(
            body: const Text('Payment details'),
            floatingActionButton: IconButton(
              onPressed: () => context.pop(),
              icon: const Icon(Icons.arrow_back),
            ),
          ),
        ),
      ],
    );
    addTearDown(() {
      router.dispose();
      wallet.dispose();
      send.dispose();
    });
    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<WalletModel>.value(value: wallet),
          ChangeNotifierProvider<SendModel>.value(value: send),
        ],
        child: MaterialApp.router(
          routerConfig: router,
          theme: AppTheme.lotusTheme,
        ),
      ),
    );
    await tester.pumpAndSettle();
  }

  String location() => router.routeInformationProvider.value.uri.path;

  testWidgets('historical horizontal pages update URLs and pause scanner', (
    tester,
  ) async {
    await launch(tester);
    expect(location(), '/');
    expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    final oldScan = scan;
    await tester.drag(
      find.byKey(const ValueKey('wallet-pages')),
      const Offset(650, 0),
    );
    await tester.pumpAndSettle();
    expect(location(), '/contacts');
    expect(find.byKey(const ValueKey('scanner')), findsNothing);
    oldScan(fixtureUri(1012345));
    await tester.pumpAndSettle();
    expect(location(), '/contacts');
    expect(send.amount, BigInt.zero);
    await tester.drag(
      find.byKey(const ValueKey('wallet-pages')),
      const Offset(-650, 0),
    );
    await tester.pumpAndSettle();
    expect(location(), '/');
    expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    await tester.drag(
      find.byKey(const ValueKey('wallet-pages')),
      const Offset(-650, 0),
    );
    await tester.pumpAndSettle();
    expect(location(), '/request');
    expect(find.byKey(const ValueKey('scanner')), findsNothing);
  });

  for (final path in ['/contacts', '/request']) {
    testWidgets('direct $path link and Back select the matching page', (
      tester,
    ) async {
      await launch(tester, location: path);
      expect(location(), path);
      expect(find.byKey(const ValueKey('scanner')), findsNothing);
      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      expect(location(), '/');
      expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    });
  }

  testWidgets('buttons and external route changes retain one pager', (
    tester,
  ) async {
    await launch(tester);
    final pager = tester.state(find.byType(WalletPager));
    await tester.tap(find.byTooltip('Contacts'));
    await tester.pumpAndSettle();
    expect(location(), '/contacts');
    router.go('/request');
    await tester.pumpAndSettle();
    expect(location(), '/request');
    expect(tester.state(find.byType(WalletPager)), same(pager));
    router.go('/');
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    await tester.tap(find.byTooltip('Receive'));
    await tester.pumpAndSettle();
    expect(location(), '/request');
  });

  testWidgets(
    'platform back returns to scanner and browser navigation selects pages',
    (tester) async {
      await launch(tester, location: '/contacts');
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(location(), '/');
      await router.routeInformationProvider.didPushRouteInformation(
        RouteInformation(uri: Uri.parse('/request')),
      );
      await tester.pumpAndSettle();
      expect(find.text('Request'), findsOneWidget);
      expect(find.byKey(const ValueKey('scanner')), findsNothing);
      await router.routeInformationProvider.didPushRouteInformation(
        RouteInformation(uri: Uri.parse('/')),
      );
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    },
  );

  testWidgets('a new route cancels an in-flight page transition', (
    tester,
  ) async {
    await launch(tester, location: '/contacts');
    router.go('/request');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 130));
    router.go('/');
    await tester.pumpAndSettle();
    expect(location(), '/');
    expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    await tester.drag(
      find.byKey(const ValueKey('wallet-pages')),
      const Offset(-650, 0),
    );
    await tester.pumpAndSettle();
    expect(location(), '/request');
  });

  testWidgets('pulling down opens Settings and Back resumes the scanner', (
    tester,
  ) async {
    await launch(tester);
    await tester.drag(
      find.byKey(const ValueKey('scanner')),
      const Offset(0, 180),
    );
    await tester.pumpAndSettle();
    expect(find.text('Settings'), findsOneWidget);
    expect(find.byKey(const ValueKey('scanner')), findsNothing);
    await tester.tap(find.byIcon(Icons.navigate_before));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
  });

  testWidgets(
    'Settings direct link returns to scanner without a previous route',
    (tester) async {
      await launch(tester, location: '/settings');
      expect(find.text('Settings'), findsOneWidget);
      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      expect(location(), '/');
      expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    },
  );

  for (final direct in [false, true]) {
    testWidgets('swipe up dismisses Settings (direct link: $direct)', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(390, 844);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await launch(tester, location: direct ? '/settings' : '/');
      if (!direct) {
        await tester.drag(
          find.byKey(const ValueKey('scanner')),
          const Offset(0, 180),
        );
        await tester.pumpAndSettle();
      }
      await tester.drag(find.byType(ListView), const Offset(0, -180));
      await tester.pumpAndSettle();
      expect(location(), '/');
      expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    });
  }

  testWidgets(
    'Settings scrolls before dismissing on a compact screen and Help & Community links are enabled',
    (tester) async {
      tester.view.physicalSize = const Size(390, 480);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await launch(tester, location: '/settings');
      await tester.drag(find.byType(ListView), const Offset(0, -500));
      await tester.pumpAndSettle();
      expect(location(), '/settings');

      await tester.tap(
        find.byKey(const ValueKey('settings-help-community-row')),
      );
      await tester.pumpAndSettle();
      for (final entry in {
        'Help': 'lotus.net/support',
        'Website': 'lotus.net',
        'Community': 'lotus.net/community',
        'Privacy Policy': 'lotus.net/privacy',
      }.entries) {
        final tile = tester.widget<ListTile>(
          find.widgetWithText(ListTile, entry.key),
        );
        expect(tile.enabled, isTrue);
        expect(tile.onTap, isNotNull);
        expect(find.text(entry.value), findsOneWidget);
      }

      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      await tester.drag(find.byType(ListView), const Offset(0, -180));
      await tester.pumpAndSettle();
      expect(location(), '/');
    },
  );

  testWidgets('payment route returns to scanner without duplicate scan', (
    tester,
  ) async {
    await launch(tester);
    final callback = scan;
    callback(fixtureUri(1012345));
    callback(fixtureUri(1067890));
    await tester.pumpAndSettle();
    expect(find.text('Payment details'), findsOneWidget);
    expect(send.amount, BigInt.from(1012345));
    expect(find.byKey(const ValueKey('scanner')), findsNothing);
    await tester.tap(find.byIcon(Icons.arrow_back));
    await tester.pumpAndSettle();
    expect(location(), '/');
    expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
  });

  testWidgets(
    'pulling down on empty History DashboardView body dismisses /history back to scanner',
    (tester) async {
      await launch(tester);
      await tester.tap(find.byKey(const ValueKey('home-balance-pill')));
      await tester.pumpAndSettle();
      expect(find.text('History'), findsOneWidget);
      expect(find.byKey(const ValueKey('scanner')), findsNothing);
      expect(find.byType(DashboardView), findsOneWidget);

      // Drag downward directly on the empty DashboardView body
      await tester.drag(
        find.byType(DashboardView),
        const Offset(0, 140),
        warnIfMissed: false,
      );
      await tester.pumpAndSettle();
      expect(find.text('History'), findsNothing);
      expect(location(), '/');
      expect(find.byKey(const ValueKey('scanner')), findsOneWidget);
    },
  );
}
