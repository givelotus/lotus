import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/chronik_v2.dart' show TxMsgType, TxStatus;
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/dashboard/dashboard_view.dart';
import 'package:vase/features/wallet/snowstorm_status_stepper.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';

class _MemoryStorage extends FlutterSecureStorage {
  _MemoryStorage();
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
}

class _LiveHistoryWalletModel extends WalletModel {
  _LiveHistoryWalletModel(List<WalletLedgerEntry> entries)
      : _entries = entries,
        super(null, initialize: false) {
    balance = WalletBalance(balance: BigInt.from(1500000));
  }

  List<WalletLedgerEntry> _entries;
  final Map<String, TxStatus> statuses = {};
  final StreamController<({String txid, TxStatus status})> controller =
      StreamController.broadcast();

  void setEntries(List<WalletLedgerEntry> next) {
    _entries = next;
    notifyListeners();
  }

  void pushStatus(String txid, TxStatus status) {
    statuses[txid] = status;
    controller.add((txid: txid, status: status));
    notifyListeners();
  }

  @override
  List<WalletLedgerEntry> ledgerEntries({
    ContactsModel? contacts,
    int? limit,
  }) {
    final resolved = contacts == null
        ? _entries
        : buildLedgerEntries(
            [
              for (final e in _entries)
                WalletTxRecord(
                  txid: e.txid,
                  amountAtoms: e.amountAtoms,
                  status: e.effectiveTxStatus,
                  timestamp: e.timestamp,
                  counterpartyAddress: e.counterpartyLabel,
                  memo: e.memo,
                ),
            ],
            contacts: contacts.contacts,
          );
    if (limit != null && resolved.length > limit) {
      return resolved.take(limit).toList();
    }
    return resolved;
  }

  @override
  TxStatus? txStatusFor(String txid) => statuses[txid];

  @override
  Stream<({String txid, TxStatus status})> get txStatusUpdates =>
      controller.stream;

  @override
  void dispose() {
    unawaited(controller.close());
    super.dispose();
  }
}

void main() {
  group('Live Chronik history, contact labels, memo fallback, and CSV export', () {
    test('buildLedgerEntries resolves contact name/@handle and preserves txStatus', () async {
      final keys = await Keys.constructForNetwork(
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
        '',
        V2Network.regtest,
      );
      final aliceAddress = keys.keys.first.address.encode();

      final entries = buildLedgerEntries(
        [
          WalletTxRecord(
            txid: 'aa' * 32,
            amountAtoms: BigInt.from(-250000),
            status: TxStatus.TX_STATUS_FROZEN,
            timestamp: DateTime.utc(2026, 5, 10, 14, 30),
            counterpartyAddress: aliceAddress,
            memo: 'Coffee split',
          ),
          WalletTxRecord(
            txid: 'bb' * 32,
            amountAtoms: BigInt.from(500000),
            status: TxStatus.TX_STATUS_CONFIRMED,
            height: 201,
            timestamp: DateTime.utc(2026, 5, 10, 12, 0),
          ),
        ],
        contacts: [
          WalletContact(
            id: 'c1',
            name: 'Alice (@alice)',
            address: aliceAddress,
          ),
        ],
      );

      expect(entries, hasLength(2));
      expect(entries[0].counterpartyLabel, 'Alice (@alice)');
      expect(entries[0].txStatus, TxStatus.TX_STATUS_FROZEN);
      expect(entries[0].pending, isTrue);
      expect(entries[0].memo, 'Coffee split');
      expect(entries[1].counterpartyLabel, isNull);
      expect(entries[1].txStatus, TxStatus.TX_STATUS_CONFIRMED);
      expect(entries[1].pending, isFalse);
    });

    test('Wallet synthesizes recentTransactions and tracks live Snowstorm status', () async {
      final keys = await Keys.constructForNetwork(
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
        '',
        V2Network.regtest,
      );
      final chronik = FakeChronik(network: V2Network.regtest);
      final pendingTxid = Uint8List.fromList(List.filled(32, 0x42));
      final confirmedTxid = Uint8List.fromList(List.filled(32, 0x11));

      chronik.confirmed.add(
        FakeCoin(
          confirmedTxid,
          0,
          V2Output(
            flags: 0,
            value: BigInt.from(1000000),
            branches: [keys.keys.first.branchRoot],
            paths: const [[0]],
          ),
          200,
          1,
          status: TxStatus.TX_STATUS_CONFIRMED,
        ),
      );
      chronik.unconfirmed.add(
        FakeCoin(
          pendingTxid,
          0,
          V2Output(
            flags: 0,
            value: BigInt.from(250000),
            branches: [keys.keys.first.branchRoot],
            paths: const [[0]],
          ),
          -1,
          0,
          status: TxStatus.TX_STATUS_UNCONFIRMED,
        ),
      );

      final wallet = Wallet(
        keys,
        chronik: chronik.client,
        paymentCodeHttpClient: chronik.paymentCodeHttpClient,
      );
      addTearDown(wallet.close);

      await wallet.updateUtxosChronik();
      wallet.refreshBalanceLocal();

      final pendingReceipt = wallet.receiptTransactionId(pendingTxid);
      expect(wallet.recentTransactions, hasLength(2));
      expect(wallet.recentTransactions.first.txid, pendingReceipt);
      expect(
        wallet.recentTransactions.first.status,
        TxStatus.TX_STATUS_UNCONFIRMED,
      );
      expect(wallet.txStatus(pendingReceipt), TxStatus.TX_STATUS_UNCONFIRMED);

      final observed = <TxStatus>[];
      final sub = wallet.txStatusUpdates.listen((event) {
        if (event.txid == pendingReceipt) observed.add(event.status);
      });
      addTearDown(sub.cancel);

      // Snowstorm freezes the pending transaction over WebSocket.
      await wallet.handleSocketMessage(
        txMsg(
          TxMsgType.TX_STATUS_CHANGED,
          pendingTxid,
          status: TxStatus.TX_STATUS_FROZEN,
        ),
      );
      expect(wallet.txStatus(pendingReceipt), TxStatus.TX_STATUS_FROZEN);
      expect(observed, contains(TxStatus.TX_STATUS_FROZEN));
    });

    testWidgets(
      'DashboardView without explicit entries loads live WalletModel history, falls back to memo, and activates Export CSV',
      (tester) async {
        final notesStore = TxNotesStore(storage: _MemoryStorage());
        await notesStore.load();
        addTearDown(notesStore.dispose);

        final model = _LiveHistoryWalletModel([
          WalletLedgerEntry(
            txid: 'cc' * 32,
            amountAtoms: BigInt.from(-300000),
            timestamp: DateTime.utc(2026, 5, 11, 10, 0),
            pending: true,
            txStatus: TxStatus.TX_STATUS_FROZEN,
            counterpartyLabel: 'Bob (@bob)',
            memo: 'On-chain lunch memo',
          ),
        ]);
        addTearDown(model.dispose);

        final exported = Completer<String>.sync();
        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: model,
            child: MaterialApp(
              home: Scaffold(
                body: DashboardView(
                  notesStore: notesStore,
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
        await tester.pumpAndSettle();

        expect(find.text('Bob (@bob)'), findsOneWidget);
        expect(find.text('On-chain lunch memo'), findsOneWidget);
        expect(find.textContaining('Frozen ·'), findsOneWidget);

        // Export CSV button is now unlocked and exports the live entry.
        final exportBtn = find.byKey(const ValueKey('history-export-csv-btn'));
        expect(exportBtn, findsOneWidget);
        final exportedCsv = await tester.runAsync(() async {
          await tester.tap(exportBtn);
          return exported.future.timeout(const Duration(seconds: 10));
        });
        await tester.pumpAndSettle();

        expect(exportedCsv, isNotNull);
        expect(exportedCsv, contains('Bob (@bob)'));
        expect(exportedCsv, contains('On-chain lunch memo'));

        // Private note overrides memo when present.
        await notesStore.setAnnotation('cc' * 32, note: 'Private override');
        await tester.pumpAndSettle();
        expect(find.text('Private override'), findsOneWidget);
        expect(find.text('On-chain lunch memo'), findsNothing);
      },
    );
  });

  group('Snowstorm 3-stage finality progress stepper', () {
    testWidgets(
      'transitions live Broadcast -> Frozen by Snowstorm -> Confirmed and disposes subscriptions on close',
      (tester) async {
        final txid = 'dd' * 32;
        final controller =
            StreamController<({String txid, TxStatus status})>.broadcast();
        var pollCount = 0;

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: LiveSnowstormStatusStepper(
                txid: txid,
                initialStatus: TxStatus.TX_STATUS_UNCONFIRMED,
                statusStream: controller.stream,
                pollInterval: const Duration(milliseconds: 50),
                pollStatus: (_) async {
                  pollCount++;
                  return null;
                },
              ),
            ),
          ),
        );

        expect(find.byKey(const ValueKey('snowstorm-stepper')), findsOneWidget);
        expect(find.text('Broadcast'), findsOneWidget);
        expect(find.text('Frozen by Snowstorm'), findsOneWidget);
        expect(find.text('Confirmed'), findsOneWidget);
        expect(controller.hasListener, isTrue);

        // Stage 2: Frozen by Snowstorm
        controller.add((txid: txid, status: TxStatus.TX_STATUS_FROZEN));
        await tester.pump();
        expect(
          tester.getSemantics(
            find.byKey(const ValueKey('snowstorm-stage-broadcast')),
          ).label,
          contains('complete'),
        );
        expect(
          tester.getSemantics(
            find.byKey(const ValueKey('snowstorm-stage-frozen')),
          ).label,
          contains('in progress'),
        );

        // Stage 3: Confirmed
        controller.add((txid: txid, status: TxStatus.TX_STATUS_CONFIRMED));
        await tester.pump();
        await tester.pump();
        expect(
          tester.getSemantics(
            find.byKey(const ValueKey('snowstorm-stage-confirmed')),
          ).label,
          contains('complete'),
        );

        final pollsAtConfirm = pollCount;
        await tester.pump(const Duration(milliseconds: 120));
        expect(pollCount, pollsAtConfirm);

        // Unmount disposes subscription cleanly.
        await tester.pumpWidget(const SizedBox.shrink());
        expect(controller.hasListener, isFalse);
        await controller.close();
      },
    );

    testWidgets(
      'Transaction details bottom sheet renders Snowstorm stepper and updates live',
      (tester) async {
        final txid = 'ee' * 32;
        final model = _LiveHistoryWalletModel([
          WalletLedgerEntry(
            txid: txid,
            amountAtoms: BigInt.from(-100000),
            timestamp: DateTime.utc(2026, 5, 11, 12, 0),
            pending: true,
            txStatus: TxStatus.TX_STATUS_UNCONFIRMED,
          ),
        ]);
        addTearDown(model.dispose);

        await tester.pumpWidget(
          ChangeNotifierProvider<WalletModel>.value(
            value: model,
            child: MaterialApp(
              home: Scaffold(
                body: Builder(
                  builder: (context) => ElevatedButton(
                    onPressed: () => showTransactionDetailsSheet(
                      context,
                      WalletLedgerEntry(
                        txid: txid,
                        amountAtoms: BigInt.from(-100000),
                        timestamp: DateTime.utc(2026, 5, 11, 12, 0),
                        pending: true,
                        txStatus: TxStatus.TX_STATUS_UNCONFIRMED,
                      ),
                    ),
                    child: const Text('Open'),
                  ),
                ),
              ),
            ),
          ),
        );

        await tester.tap(find.text('Open'));
        await tester.pumpAndSettle();

        expect(find.byKey(const ValueKey('snowstorm-stepper')), findsOneWidget);
        expect(find.text('Frozen by Snowstorm'), findsOneWidget);

        model.pushStatus(txid, TxStatus.TX_STATUS_FROZEN);
        await tester.pump();
        expect(
          tester.getSemantics(
            find.byKey(const ValueKey('snowstorm-stage-frozen')),
          ).label,
          contains('in progress'),
        );
      },
    );
  });
}
