import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/dashboard/dashboard_view.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/wallet/wallet.dart';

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

class _StubWalletModel extends WalletModel {
  _StubWalletModel()
    : super(ChronikV2Client('http://unused.invalid'), initialize: false) {
    balance = WalletBalance(balance: lotusToSats('42.5'));
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('TxNotesStore', () {
    test('saves, reloads, edits, and clears private per-txid notes', () async {
      final storage = _MemorySecureStorage();
      final store = TxNotesStore(storage: storage);
      addTearDown(store.dispose);

      await store.load();
      expect(store.loaded, isTrue);
      expect(store.noteFor('abc123'), isNull);

      final saved = await store.setNote('ABC123', '  Coffee with Alice  ');
      expect(saved, 'Coffee with Alice');
      expect(store.noteFor('abc123'), 'Coffee with Alice');

      // Reload into a fresh store instance from the same storage
      final reloaded = TxNotesStore(storage: storage);
      addTearDown(reloaded.dispose);
      await reloaded.load();
      expect(reloaded.noteFor('abc123'), 'Coffee with Alice');

      // Edit existing note
      await reloaded.setNote('abc123', 'Lunch with Alice');
      expect(reloaded.noteFor('abc123'), 'Lunch with Alice');

      // Clear note
      expect(await reloaded.clearNote('abc123'), isTrue);
      expect(reloaded.noteFor('abc123'), isNull);
      expect(storage.data.containsKey(txNotesStorageKey), isFalse);
    });

    test('filterLedgerEntries matches private notes, contacts, and txids', () async {
      final storage = _MemorySecureStorage();
      final store = TxNotesStore(storage: storage);
      addTearDown(store.dispose);
      await store.setNote('tx-aaa', 'Rent payment for June');

      final entries = [
        WalletLedgerEntry(
          txid: 'tx-aaa',
          amountAtoms: -lotusToSats('100'),
          counterpartyLabel: 'Landlord',
        ),
        WalletLedgerEntry(
          txid: 'tx-bbb',
          amountAtoms: lotusToSats('15'),
          counterpartyLabel: 'Bob',
        ),
      ];

      expect(
        filterLedgerEntries(entries, 'june', notesStore: store).map((e) => e.txid),
        ['tx-aaa'],
      );
      expect(
        filterLedgerEntries(entries, 'bob', notesStore: store).map((e) => e.txid),
        ['tx-bbb'],
      );
    });
  });

  group('Transaction Details sheet & Ledger previews', () {
    testWidgets(
      'tapping ledger row opens details sheet, saves note, displays preview, and clears note',
      (tester) async {
        final storage = _MemorySecureStorage();
        final store = TxNotesStore(storage: storage);
        addTearDown(store.dispose);
        await store.load();

        String? copiedText;
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(SystemChannels.platform, (call) async {
              if (call.method == 'Clipboard.setData') {
                copiedText = (call.arguments as Map)['text'] as String;
              }
              return null;
            });

        const txid =
            '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
        final entries = [
          WalletLedgerEntry(
            txid: txid,
            amountAtoms: lotusToSats('25'),
            timestamp: DateTime(2026, 6, 15, 11, 20),
            counterpartyLabel: 'Alice',
          ),
        ];

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: WalletLedgerList(
                entries: entries,
                notesStore: store,
                now: DateTime(2026, 6, 15, 14, 0),
              ),
            ),
          ),
        );

        expect(find.byKey(const ValueKey('ledger-note-$txid')), findsNothing);

        // Tap row -> opens Transaction Details bottom sheet
        await tester.tap(find.text('Alice'));
        await tester.pumpAndSettle();

        expect(find.text('Transaction ID'), findsOneWidget);
        expect(find.text('Confirmed · Today · 11:20'), findsOneWidget);

        // Copy txid
        await tester.tap(find.byKey(const ValueKey('tx-details-copy-btn')));
        await tester.pump();
        expect(copiedText, txid);

        // Save private note
        await tester.enterText(
          find.byKey(const ValueKey('tx-details-note-field')),
          'Invoice #42',
        );
        await tester.tap(find.byKey(const ValueKey('tx-details-save-note')));
        await tester.pumpAndSettle();
        expect(store.noteFor(txid), 'Invoice #42');

        // Close sheet and verify preview renders under ledger row
        Navigator.of(tester.element(find.text('Transaction ID'))).pop();
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('ledger-note-$txid')), findsOneWidget);
        expect(find.text('Invoice #42'), findsOneWidget);

        // Reopen and clear note
        await tester.tap(find.text('Alice'));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const ValueKey('tx-details-clear-note')));
        await tester.pumpAndSettle();
        expect(store.noteFor(txid), isNull);

        Navigator.of(tester.element(find.text('Transaction ID'))).pop();
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('ledger-note-$txid')), findsNothing);
      },
    );

    testWidgets('DashboardView searches transactions by private notes', (
      tester,
    ) async {
      final storage = _MemorySecureStorage();
      final store = TxNotesStore(storage: storage);
      final wallet = _StubWalletModel();
      final send = SendModel();
      addTearDown(store.dispose);
      addTearDown(wallet.dispose);
      addTearDown(send.dispose);
      await store.setNote('tx-1', 'Hardware wallet top-up');

      final entries = [
        WalletLedgerEntry(
          txid: 'tx-1',
          amountAtoms: lotusToSats('50'),
          counterpartyLabel: 'Savings',
        ),
        WalletLedgerEntry(
          txid: 'tx-2',
          amountAtoms: -lotusToSats('3'),
          counterpartyLabel: 'Cafe',
        ),
      ];

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: wallet),
            ChangeNotifierProvider<SendModel>.value(value: send),
          ],
          child: MaterialApp(
            home: Scaffold(
              body: DashboardView(entries: entries, notesStore: store),
            ),
          ),
        ),
      );

      expect(find.text('Savings'), findsOneWidget);
      expect(find.text('Cafe'), findsOneWidget);

      await tester.enterText(
        find.byKey(const ValueKey('history-search-input')),
        'top-up',
      );
      await tester.pump();
      expect(find.text('Savings'), findsOneWidget);
      expect(find.text('Cafe'), findsNothing);
    });
  });

  testWidgets('tapping HomePage top balance pill invokes 1-tap history callback', (
    tester,
  ) async {
    final wallet = _StubWalletModel();
    final send = SendModel();
    addTearDown(wallet.dispose);
    addTearDown(send.dispose);
    var balanceTaps = 0;

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<WalletModel>.value(value: wallet),
          ChangeNotifierProvider<SendModel>.value(value: send),
        ],
        child: MaterialApp(
          home: HomePage(
            scannerBuilder: (_) => const SizedBox.shrink(),
            onBalanceTap: () => balanceTaps++,
          ),
        ),
      ),
    );

    await tester.tap(find.byKey(const ValueKey('home-balance-pill')));
    await tester.pump();
    expect(balanceTaps, 1);

    // Swipe up from the camera screen also opens History
    expect(find.byKey(const ValueKey('home-swipeup-indicator')), findsOneWidget);
    await tester.drag(find.byType(HomePage), const Offset(0, -120));
    await tester.pump();
    expect(balanceTaps, 2);
  });
}
