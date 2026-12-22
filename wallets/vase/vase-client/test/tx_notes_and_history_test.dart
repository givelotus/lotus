import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' show activeNetwork;
import 'package:vase/features/dashboard/dashboard_view.dart';
import 'package:vase/features/home/home_page.dart';
import 'package:vase/features/home/wallet_pager.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/wallet/tx_csv_export.dart';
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

class _FakeBuiltTx implements V2BuiltTransaction {
  _FakeBuiltTx(this.txid);

  @override
  final Uint8List txid;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeWallet implements Wallet {
  _FakeWallet(this.receiptTxid);

  final String receiptTxid;

  @override
  Future<V2BuiltTransaction> sendTransaction(
    V2Address recipient,
    BigInt amount, {
    BigInt? expectedFee,
  }) async => _FakeBuiltTx(Uint8List(32));

  @override
  Future<BigInt> quoteTransaction(V2Address recipient, BigInt amount) async =>
      BigInt.from(15000);

  @override
  String receiptTransactionId(List<int> txid) => receiptTxid;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _StubWalletModel extends WalletModel {
  _StubWalletModel({this.fakeWallet})
    : super(ChronikV2Client('http://unused.invalid'), initialize: false) {
    balance = WalletBalance(balance: lotusToSats('42.5'));
  }

  final Wallet? fakeWallet;

  @override
  Wallet? get wallet => fakeWallet ?? super.wallet;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('Dashboard shows exact balances by payment status', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 640);
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    final store = TxNotesStore(storage: _MemorySecureStorage());
    final wallet = _StubWalletModel();
    final confirmed = BigInt.parse('9007199254740993');
    final unconfirmed = BigInt.one;
    final frozen = BigInt.two;
    wallet.balance = WalletBalance(
      balance: confirmed + unconfirmed + frozen,
      confirmedBalance: confirmed,
      unconfirmedBalance: unconfirmed,
      frozenBalance: frozen,
    );
    addTearDown(store.dispose);
    addTearDown(wallet.dispose);

    await tester.pumpWidget(
      ChangeNotifierProvider<WalletModel>.value(
        value: wallet,
        child: MaterialApp(
          home: Scaffold(body: DashboardView(notesStore: store)),
        ),
      ),
    );

    expect(find.text('Confirmed 9,007,199,254.740993 XPI'), findsOneWidget);
    expect(find.text('Unconfirmed 0.000001 XPI'), findsOneWidget);
    expect(find.text('Frozen 0.000002 XPI'), findsOneWidget);
  });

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

    test('saves, reloads, edits, and clears tags alongside notes', () async {
      final storage = _MemorySecureStorage();
      final store = TxNotesStore(storage: storage);
      addTearDown(store.dispose);

      await store.load();
      final ann = await store.setAnnotation(
        'TX999',
        note: 'Client invoice',
        tag: 'Business',
      );
      expect(ann, const TxAnnotation(note: 'Client invoice', tag: 'Business'));
      expect(store.tagFor('tx999'), 'Business');
      expect(store.noteFor('tx999'), 'Client invoice');

      final reloaded = TxNotesStore(storage: storage);
      addTearDown(reloaded.dispose);
      await reloaded.load();
      expect(reloaded.tagFor('tx999'), 'Business');
      expect(reloaded.noteFor('tx999'), 'Client invoice');

      // Legacy string-only storage format still loads cleanly
      storage.data[txNotesStorageKey] = '{"legacytx":"Old note"}';
      final legacy = TxNotesStore(storage: storage);
      addTearDown(legacy.dispose);
      await legacy.load();
      expect(legacy.noteFor('legacytx'), 'Old note');
      expect(legacy.tagFor('legacytx'), isNull);
    });

    test('filterLedgerEntries matches private notes, tags, contacts, and txids', () async {
      final storage = _MemorySecureStorage();
      final store = TxNotesStore(storage: storage);
      addTearDown(store.dispose);
      await store.setAnnotation(
        'tx-aaa',
        note: 'Rent payment for June',
        tag: 'Expense',
      );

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
        filterLedgerEntries(entries, 'expense', notesStore: store).map((e) => e.txid),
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

        // Save private tag + note
        await tester.ensureVisible(find.text('Business'));
        await tester.tap(find.text('Business'));
        await tester.pump();
        await tester.ensureVisible(
          find.byKey(const ValueKey('tx-details-note-field')),
        );
        await tester.enterText(
          find.byKey(const ValueKey('tx-details-note-field')),
          'Invoice #42',
        );
        await tester.ensureVisible(
          find.byKey(const ValueKey('tx-details-save-note')),
        );
        await tester.tap(find.byKey(const ValueKey('tx-details-save-note')));
        await tester.pumpAndSettle();
        expect(store.tagFor(txid), 'Business');
        expect(store.noteFor(txid), 'Invoice #42');

        // Close sheet and verify tag pill + note preview render under ledger row
        Navigator.of(tester.element(find.text('Transaction ID'))).pop();
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('ledger-tag-$txid')), findsOneWidget);
        expect(find.byKey(const ValueKey('ledger-note-$txid')), findsOneWidget);
        expect(find.text('Business'), findsOneWidget);
        expect(find.text('Invoice #42'), findsOneWidget);

        // Reopen and clear note + tag
        await tester.tap(find.text('Alice'));
        await tester.pumpAndSettle();
        await tester.ensureVisible(
          find.byKey(const ValueKey('tx-details-clear-note')),
        );
        await tester.tap(find.byKey(const ValueKey('tx-details-clear-note')));
        await tester.pumpAndSettle();
        expect(store.tagFor(txid), isNull);
        expect(store.noteFor(txid), isNull);

        Navigator.of(tester.element(find.text('Transaction ID'))).pop();
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('ledger-tag-$txid')), findsNothing);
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

  group('Tax CSV export', () {
    test('escapeCsvField applies RFC 4180 quoting and neutralizes formulas', () {
      expect(escapeCsvField('plain'), 'plain');
      expect(escapeCsvField('a, b'), '"a, b"');
      expect(escapeCsvField('say "hi"'), '"say ""hi"""');
      expect(escapeCsvField('line1\nline2'), '"line1\nline2"');
      expect(escapeCsvField('=SUM(A1:A5)'), "'=SUM(A1:A5)");
      expect(escapeCsvField('+cmd|calc'), "'+cmd|calc");
      expect(escapeCsvField('-1+1'), "'-1+1");
      expect(escapeCsvField('@evil,comma'), '"\'@evil,comma"');
    });

    test('buildTransactionsCsv emits RFC 4180 rows with tags, notes, and safe escaping', () async {
      final storage = _MemorySecureStorage();
      final store = TxNotesStore(storage: storage);
      addTearDown(store.dispose);
      await store.setAnnotation(
        'tx-in-1',
        tag: 'Business',
        note: 'Client "Acme", Q2 payout',
      );
      await store.setAnnotation(
        'tx-out-2',
        tag: '=Danger',
        note: '+HYPERLINK("http://evil")',
      );

      final entries = [
        WalletLedgerEntry(
          txid: 'tx-in-1',
          amountAtoms: lotusToSats('125.5'),
          timestamp: DateTime.utc(2026, 6, 15, 10, 30),
          counterpartyLabel: 'Acme, Inc.',
        ),
        WalletLedgerEntry(
          txid: 'tx-out-2',
          amountAtoms: -lotusToSats('10'),
          timestamp: DateTime.utc(2026, 6, 16, 8, 0),
          pending: true,
          counterpartyLabel: '@bob',
        ),
      ];

      final csv = buildTransactionsCsv(entries, notesStore: store);
      final lines = csv.trimRight().split('\r\n');
      expect(lines.length, 3);
      expect(lines[0], txCsvHeader);
      expect(
        lines[1],
        contains(',in,125.5,confirmed,"Acme, Inc.",Business,"Client ""Acme"", Q2 payout",tx-in-1'),
      );
      expect(
        lines[2],
        contains(",out,-10,pending,'@bob,'=Danger,\"'+HYPERLINK(\"\"http://evil\"\")\",tx-out-2"),
      );
    });

    test('exportTransactionsCsv invokes share handler and falls back to clipboard', () async {
      String? sharedPath;
      String? copiedCsv;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
            if (call.method == 'Clipboard.setData') {
              copiedCsv = (call.arguments as Map)['text'] as String;
            }
            return null;
          });

      final entries = [
        WalletLedgerEntry(
          txid: 'tx-csv-1',
          amountAtoms: lotusToSats('5'),
          timestamp: DateTime.utc(2026, 6, 15, 12, 0),
        ),
      ];

      final sharedResult = await exportTransactionsCsv(
        entries,
        now: DateTime.utc(2026, 6, 15, 12, 0, 0),
        onShareFile: (path, _) async {
          sharedPath = path;
          return true;
        },
      );
      expect(sharedResult.method, TxCsvExportMethod.shareSheet);
      expect(sharedPath, isNotNull);
      expect(File(sharedPath!).existsSync(), isTrue);
      File(sharedPath!).deleteSync();

      final fallbackResult = await exportTransactionsCsv(
        entries,
        now: DateTime.utc(2026, 6, 15, 12, 0, 1),
        onShareFile: (_, _) async => false,
      );
      expect(fallbackResult.method, TxCsvExportMethod.clipboardFallback);
      expect(copiedCsv, contains('tx-csv-1'));
      if (fallbackResult.filePath != null &&
          File(fallbackResult.filePath!).existsSync()) {
        File(fallbackResult.filePath!).deleteSync();
      }
    });

    testWidgets('DashboardView Export CSV button exports transactions', (
      tester,
    ) async {
      final storage = _MemorySecureStorage();
      final store = TxNotesStore(storage: storage);
      final wallet = _StubWalletModel();
      final send = SendModel();
      addTearDown(store.dispose);
      addTearDown(wallet.dispose);
      addTearDown(send.dispose);
      await store.setAnnotation('tx-exp', tag: 'Income', note: 'Salary');

      final exported = Completer<String>.sync();
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: wallet),
            ChangeNotifierProvider<SendModel>.value(value: send),
          ],
          child: MaterialApp(
            home: Scaffold(
              body: DashboardView(
                entries: [
                  WalletLedgerEntry(
                    txid: 'tx-exp',
                    amountAtoms: lotusToSats('100'),
                    counterpartyLabel: 'Employer',
                  ),
                ],
                notesStore: store,
                onExportCsv: (path, csv) async {
                  exported.complete(csv);
                  if (File(path).existsSync()) File(path).deleteSync();
                  return true;
                },
              ),
            ),
          ),
        ),
      );

      final exportedCsv = await tester.runAsync(() async {
        await tester.tap(find.byKey(const ValueKey('history-export-csv-btn')));
        return exported.future.timeout(const Duration(seconds: 10));
      });
      await tester.pumpAndSettle();
      expect(exportedCsv, contains('Income,Salary,tx-exp'));
      expect(find.text('Exported 1 transactions to CSV'), findsOneWidget);
    });
  });

  group('Send -> TxNotesStore persistence', () {
    testWidgets(
      'TransactionModal persists private note and tag into TxNotesStore upon send',
      (tester) async {
        final storage = _MemorySecureStorage();
        final store = TxNotesStore(storage: storage);
        await store.load();
        const sentTxid =
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        final fakeWallet = _FakeWallet(sentTxid);
        final walletModel = _StubWalletModel(fakeWallet: fakeWallet);
        final sendModel = SendModel();
        addTearDown(store.dispose);
        addTearDown(walletModel.dispose);
        addTearDown(sendModel.dispose);

        final recipient = V2Address.root(
          activeNetwork,
          Uint8List(32),
        ).encode();
        var consumed = false;

        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: walletModel),
              ChangeNotifierProvider<SendModel>.value(value: sendModel),
            ],
            child: MaterialApp(
              home: Scaffold(
                body: TransactionModal(
                  address: recipient,
                  amount: lotusToSats('12'),
                  privateNote: 'Dinner with team',
                  privateTag: 'Expense',
                  notesStore: store,
                  onConsumed: () => consumed = true,
                ),
              ),
            ),
          ),
        );
        // Sending waits for the fee quote.
        await tester.pumpAndSettle();

        await tester.tap(find.text('Confirm & send'));
        await tester.pumpAndSettle();

        expect(consumed, isTrue);
        expect(store.noteFor(sentTxid), 'Dinner with team');
        expect(store.tagFor(sentTxid), 'Expense');
      },
    );

    testWidgets(
      'SendPage Private Note & Tag section expands and captures note + tag',
      (tester) async {
        final storage = _MemorySecureStorage();
        final store = TxNotesStore(storage: storage);
        final walletModel = _StubWalletModel();
        final sendModel = SendModel();
        addTearDown(store.dispose);
        addTearDown(walletModel.dispose);
        addTearDown(sendModel.dispose);

        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: walletModel),
              ChangeNotifierProvider<SendModel>.value(value: sendModel),
            ],
            child: MaterialApp(home: SendPage(notesStore: store)),
          ),
        );

        await tester.tap(find.byKey(const ValueKey('send-annotation-tile')));
        await tester.pumpAndSettle();
        expect(find.byKey(const ValueKey('send-note-field')), findsOneWidget);
        expect(find.text('Expense'), findsOneWidget);
        await tester.tap(find.text('Expense'));
        await tester.enterText(
          find.byKey(const ValueKey('send-note-field')),
          'Coffee beans',
        );
        await tester.pump();
        expect(find.text('Coffee beans'), findsOneWidget);
      },
    );
  });

  testWidgets(
    'pulling down on /history dismisses it and returns to the QR Camera route',
    (tester) async {
      final wallet = _StubWalletModel();
      final send = SendModel();
      addTearDown(wallet.dispose);
      addTearDown(send.dispose);

      final router = GoRouter(
        initialLocation: '/',
        routes: walletPageRoutes(
          scannerBuilder: (_) => const SizedBox.shrink(),
          contactsBuilder: (_) => const SizedBox.shrink(),
        ),
      );
      addTearDown(router.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: wallet),
            ChangeNotifierProvider<SendModel>.value(value: send),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();

      // Open /history via balance pill tap
      await tester.tap(find.byKey(const ValueKey('home-balance-pill')));
      await tester.pumpAndSettle();
      expect(find.text('History'), findsOneWidget);
      expect(
        find.byKey(const ValueKey('history-pulldown-grabber')),
        findsOneWidget,
      );

      // Short downward drag (< 80px) snaps back and keeps History open
      await tester.drag(find.text('History'), const Offset(0, 30));
      await tester.pumpAndSettle();
      expect(find.text('History'), findsOneWidget);

      // Pull down past threshold (> 80px) dismisses History back to QR Camera
      await tester.drag(find.text('History'), const Offset(0, 140));
      await tester.pumpAndSettle();
      expect(find.text('History'), findsNothing);
      expect(find.byKey(const ValueKey('home-balance-pill')), findsOneWidget);
    },
  );
}
