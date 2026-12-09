import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:provider/provider.dart';
import 'package:vase/features/numpad/key_widget.dart';
import 'package:vase/features/pairing/pairing_page.dart';
import 'package:vase/features/request/request_page.dart';
import 'package:vase/features/settings/recovery_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/widgets/lotus_segmented_pill.dart';

import 'secure_storage_test.dart' show MemoryStorage;

void main() {
  Future<WalletModel> createTestWallet(WidgetTester tester) async {
    final walletModel = WalletModel(
      null,
      network: V2Network.testnet,
      storage: MemoryStorage({}),
      initialize: false,
    );
    addTearDown(walletModel.dispose);
    await tester.runAsync(() async {
      await walletModel.setSeed(
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
      );
    });
    return walletModel;
  }

  group('LotusSegmentedPill', () {
    testWidgets('supports 2+ segments, disabled option, and disabled pill', (
      tester,
    ) async {
      var selected = 'a';
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: StatefulBuilder(
              builder: (context, setState) => LotusSegmentedPill<String>(
                selected: selected,
                options: const [
                  LotusSegmentedOption(value: 'a', label: 'First'),
                  LotusSegmentedOption(
                    value: 'b',
                    label: 'Disabled',
                    enabled: false,
                  ),
                  LotusSegmentedOption(value: 'c', label: 'Third'),
                ],
                onChanged: (next) => setState(() => selected = next),
              ),
            ),
          ),
        ),
      );

      expect(find.byType(SegmentedButton), findsNothing);
      await tester.tap(find.text('Disabled'));
      await tester.pumpAndSettle();
      expect(selected, 'a');

      await tester.tap(find.text('Third'));
      await tester.pumpAndSettle();
      expect(selected, 'c');

      // Disabled pill ignores taps.
      await tester.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: LotusSegmentedPill<String>(
              selected: 'c',
              options: [
                LotusSegmentedOption(value: 'a', label: 'First'),
                LotusSegmentedOption(value: 'c', label: 'Third'),
              ],
              onChanged: null,
            ),
          ),
        ),
      );
      await tester.tap(find.text('First'));
      await tester.pumpAndSettle();
      expect(selected, 'c');
    });

    testWidgets(
      'RecoveryPage uses LotusSegmentedPill with zero SegmentedButton',
      (tester) async {
        final wallet = await createTestWallet(tester);

        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: wallet,
            child: const MaterialApp(home: RecoveryPage()),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.byType(SegmentedButton<bool>), findsNothing);
        expect(find.byKey(const ValueKey('recovery-mode-pill')), findsOneWidget);
        expect(find.byType(LotusSegmentedPill<bool>), findsOneWidget);

        await tester.tap(find.text('Restore'));
        await tester.pumpAndSettle();
        expect(find.text('Restore Recovery Code'), findsOneWidget);
      },
    );

    testWidgets(
      'PairingPage uses LotusSegmentedPill with zero SegmentedButton',
      (tester) async {
        final wallet = await createTestWallet(tester);

        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: wallet,
            child: const MaterialApp(home: PairingPage()),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.byType(SegmentedButton<bool>), findsNothing);
        expect(find.byKey(const ValueKey('pairing-mode-pill')), findsOneWidget);
        expect(find.byType(LotusSegmentedPill<bool>), findsOneWidget);

        await tester.tap(find.text('Receive Wallet'));
        await tester.pumpAndSettle();
        expect(find.text('Receive Wallet'), findsWidgets);
      },
    );

    testWidgets(
      'RequestPage uses LotusSegmentedPill, supports + Set amount on Payment code, and clears cleanly',
      (tester) async {
        final wallet = await createTestWallet(tester);

        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: wallet,
            child: const MaterialApp(home: RequestPage()),
          ),
        );
        await tester.pumpAndSettle();

        expect(find.byType(SegmentedButton<bool>), findsNothing);
        expect(find.byKey(const ValueKey('receive-mode-pill')), findsOneWidget);
        expect(find.byType(LotusSegmentedPill<bool>), findsOneWidget);
        expect(
          find.text('This code does not include a requested amount.'),
          findsNothing,
        );
        expect(
          find.byKey(const ValueKey('receive-set-amount-pill')),
          findsOneWidget,
        );

        String? copied;
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, (call) async {
              if (call.method == 'Clipboard.setData') {
                copied = (call.arguments as Map)['text'] as String?;
              }
              return null;
            });
        addTearDown(() {
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
              .setMockMethodCallHandler(SystemChannels.platform, null);
        });

        // Initial Payment code copy has no &amount=.
        await tester.ensureVisible(
          find.byKey(const ValueKey('receive-copy-button')),
        );
        await tester.tap(find.byKey(const ValueKey('receive-copy-button')));
        await tester.pump();
        expect(copied, isNotNull);
        expect(copied!, isNot(contains('amount=')));

        // Tap + Set amount on Payment code tab, enter 25 XPI, tap Done.
        await tester.ensureVisible(
          find.byKey(const ValueKey('receive-set-amount-pill')),
        );
        await tester.tap(find.byKey(const ValueKey('receive-set-amount-pill')));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(KeyWidget, '2'));
        await tester.tap(find.widgetWithText(KeyWidget, '5'));
        await tester.pump();
        await tester.tap(find.text('Done'));
        await tester.pumpAndSettle();

        expect(find.text('Requesting 25 XPI'), findsOneWidget);
        await tester.ensureVisible(
          find.byKey(const ValueKey('receive-copy-button')),
        );
        await tester.tap(find.byKey(const ValueKey('receive-copy-button')));
        await tester.pump();
        final parsedWithAmount = Uri.parse(copied!);
        expect(parsedWithAmount.origin, 'https://xpi.cash');
        expect(parsedWithAmount.path, '/s');
        expect(parsedWithAmount.queryParameters['amount'], '25');

        // Tap clear (×) -> strips &amount= and restores + Set amount pill.
        await tester.ensureVisible(
          find.byKey(const ValueKey('receive-clear-amount-button')),
        );
        await tester.tap(
          find.byKey(const ValueKey('receive-clear-amount-button')),
        );
        await tester.pumpAndSettle();

        expect(
          find.byKey(const ValueKey('receive-set-amount-pill')),
          findsOneWidget,
        );
        expect(find.text('Requesting 25 XPI'), findsNothing);
        await tester.tap(find.byKey(const ValueKey('receive-copy-button')));
        await tester.pump();
        expect(copied!, isNot(contains('amount=')));

        // Switching to Address tab keeps + Set amount available.
        await tester.ensureVisible(find.text('Address'));
        await tester.tap(find.text('Address'));
        await tester.pumpAndSettle();
        expect(
          find.byKey(const ValueKey('receive-set-amount-pill')),
          findsOneWidget,
        );
      },
    );
  });
}
