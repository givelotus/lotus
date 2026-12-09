import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/avu/avu_rate_service.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/numpad/numpad_view.dart';
import 'package:vase/features/send/send_model.dart';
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

class _StubWalletModel extends WalletModel {
  _StubWalletModel(BigInt balanceAtoms)
    : super(ChronikV2Client('http://unused.invalid'), initialize: false) {
    balance = WalletBalance(balance: balanceAtoms);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('AvuRateService', () {
    test('fetches live rate, caches it, and marks stale after 15 minutes', () async {
      var now = DateTime.utc(2026, 12, 8, 12, 0);
      final cache = MemoryAvuRateCache();
      final client = MockClient((request) async {
        expect(request.url.host, 'explorer.lotus.net');
        return http.Response(jsonEncode({'usdPerXpi': 0.0025}), 200);
      });

      final service = AvuRateService(
        client: client,
        cache: cache,
        now: () => now,
      );
      addTearDown(service.dispose);

      final snap = await service.refresh();
      expect(snap, isNotNull);
      expect(snap!.usdPerXpi, closeTo(0.0025, 1e-12));
      expect(service.isStale, isFalse);

      // Verify persisted in cache.
      final cached = await cache.read();
      expect(cached?.usdPerXpi, closeTo(0.0025, 1e-12));

      // Still fresh at 14m59s, stale at 15m01s.
      now = now.add(const Duration(minutes: 14, seconds: 59));
      expect(service.isStale, isFalse);

      now = now.add(const Duration(seconds: 2));
      expect(service.isStale, isTrue);
    });

    test('falls back to cached rate marked stale when offline without throwing', () async {
      final now = DateTime.utc(2026, 12, 8, 12, 0);
      final cache = MemoryAvuRateCache(
        initial: AvuRateSnapshot(
          usdPerXpi: 0.001,
          fetchedAt: now.subtract(const Duration(minutes: 2)),
        ),
      );
      final offlineClient = MockClient(
        (_) async => throw const HttpException('network unreachable'),
      );

      final service = AvuRateService(
        client: offlineClient,
        cache: cache,
        now: () => now,
      );
      addTearDown(service.dispose);

      final snap = await service.refresh();
      expect(snap, isNotNull);
      expect(snap!.usdPerXpi, closeTo(0.001, 1e-12));
      expect(snap.fromFallback, isTrue);
      expect(service.isStale, isTrue);
    });

    test('converts USD <-> XPI atoms accurately and formats USD cleanly', () {
      final snap = AvuRateSnapshot(
        usdPerXpi: 0.0005, // 1 USD = 2,000 XPI
        fetchedAt: DateTime.utc(2026, 12, 8, 12, 0),
      );

      // $30 / $0.0005 = 60,000 XPI
      expect(snap.usdToAtoms(30.0), lotusToSats('60000'));
      // $0.0005 = 1 XPI
      expect(snap.usdToAtoms(0.0005), lotusToSats('1'));
      // 60,000 XPI * $0.0005 = $30.00
      expect(snap.atomsToUsd(lotusToSats('60000')), closeTo(30.0, 1e-9));
      // Negative or NaN rejected
      expect(snap.usdToAtoms(-5), isNull);
      expect(snap.usdToAtoms(double.nan), isNull);

      expect(AvuRateSnapshot.formatUsd(30.0), r'$30.00');
      expect(AvuRateSnapshot.formatUsd(-12.5), r'-$12.50');
      expect(AvuRateSnapshot.formatUsd(0.0042), r'$0.0042');
    });
  });

  group('NumpadView XPI ⇄ USD toggle', () {
    testWidgets(
      'toggles XPI <-> USD, supports RPN fiat split, and emits converted XPI atoms',
      (tester) async {
        final now = DateTime.utc(2026, 12, 8, 12, 0);
        final rateService = AvuRateService(
          now: () => now,
          initialRate: AvuRateSnapshot(
            usdPerXpi: 0.0005, // $30 = 60,000 XPI
            fetchedAt: now,
          ),
        );
        addTearDown(rateService.dispose);

        final walletModel = _StubWalletModel(lotusToSats('100000'));
        final numpadModel = NumpadModel();
        final sendModel = SendModel();
        addTearDown(walletModel.dispose);
        addTearDown(numpadModel.dispose);
        addTearDown(sendModel.dispose);

        BigInt? completedAtoms;

        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: walletModel),
              ChangeNotifierProvider<NumpadModel>.value(value: numpadModel),
              ChangeNotifierProvider<SendModel>.value(value: sendModel),
            ],
            child: MaterialApp(
              home: Scaffold(
                body: NumpadView(
                  avuRateService: rateService,
                  onAmountDone: (atoms) => completedAtoms = atoms,
                ),
              ),
            ),
          ),
        );

        // Starts in XPI mode with live USD reference equivalent.
        expect(find.byKey(const ValueKey('unit-toggle-pill')), findsOneWidget);
        expect(find.text('0 XPI'), findsOneWidget);
        expect(
          find.byKey(const ValueKey('calculator-converted')),
          findsOneWidget,
        );
        expect(find.textContaining('Reference rate'), findsOneWidget);

        // Tap 1-tap toggle pill to switch to USD mode.
        await tester.tap(find.byKey(const ValueKey('unit-toggle-pill')));
        await tester.pump();
        expect(find.text(r'$0 USD'), findsOneWidget);

        // Split a $120 dinner bill 4 ways in RPN -> $30 USD -> 60,000 XPI.
        numpadModel.setExpression('120 4 ÷');
        await tester.pump();
        expect(find.text(r'$30 USD'), findsOneWidget);
        expect(find.textContaining('60,000 XPI'), findsOneWidget);
        expect(find.textContaining('Reference rate'), findsOneWidget);

        await tester.tap(find.text('Done'));
        await tester.pump();
        expect(completedAtoms, lotusToSats('60000'));
      },
    );

    testWidgets('shows Stale rate label when reference rate is stale', (
      tester,
    ) async {
      final now = DateTime.utc(2026, 12, 8, 12, 30);
      final staleService = AvuRateService(
        client: MockClient(
          (_) async => http.Response('offline', 503),
        ),
        cache: MemoryAvuRateCache(),
        now: () => now,
        initialRate: AvuRateSnapshot(
          usdPerXpi: 0.002,
          fetchedAt: now.subtract(const Duration(minutes: 25)),
          fromFallback: true,
        ),
      );
      addTearDown(staleService.dispose);

      final walletModel = _StubWalletModel(lotusToSats('50000'));
      final numpadModel = NumpadModel()..setValue('10');
      final sendModel = SendModel();
      addTearDown(walletModel.dispose);
      addTearDown(numpadModel.dispose);
      addTearDown(sendModel.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: walletModel),
            ChangeNotifierProvider<NumpadModel>.value(value: numpadModel),
            ChangeNotifierProvider<SendModel>.value(value: sendModel),
          ],
          child: MaterialApp(
            home: Scaffold(
              body: NumpadView(avuRateService: staleService),
            ),
          ),
        ),
      );
      await tester.pump();

      expect(find.textContaining('Stale rate'), findsOneWidget);
    });
  });

  group('TxAnnotation & CSV fair-market USD basis', () {
    test(
      'persists referenceUsdPerXpi and exports reference_usd_per_xpi + value_usd in CSV',
      () async {
        final storage = _MemorySecureStorage();
        final store = TxNotesStore(storage: storage);
        addTearDown(store.dispose);

        await store.setAnnotation(
          'tx-basis-in',
          tag: 'Income',
          note: 'Consulting invoice',
          referenceUsdPerXpi: 0.0025,
        );
        await store.setAnnotation(
          'tx-basis-out',
          tag: 'Expense',
          note: 'Dinner split',
          referenceUsdPerXpi: 0.002,
        );

        // Editing note via setNote must preserve existing referenceUsdPerXpi.
        await store.setNote('tx-basis-out', 'Team dinner split');
        expect(store.referenceRateFor('tx-basis-out'), closeTo(0.002, 1e-12));

        // Reload from storage and verify persistence.
        final reloaded = TxNotesStore(storage: storage);
        addTearDown(reloaded.dispose);
        await reloaded.load();
        expect(reloaded.referenceRateFor('tx-basis-in'), closeTo(0.0025, 1e-12));
        expect(reloaded.referenceRateFor('tx-basis-out'), closeTo(0.002, 1e-12));

        final entries = [
          WalletLedgerEntry(
            txid: 'tx-basis-in',
            amountAtoms: lotusToSats('10000'), // 10,000 * 0.0025 = 25.00
            timestamp: DateTime.utc(2026, 12, 8, 10, 0),
            pending: false,
            counterpartyLabel: 'Alice',
          ),
          WalletLedgerEntry(
            txid: 'tx-basis-out',
            amountAtoms: -lotusToSats('5000'), // -5,000 * 0.002 = -10.00
            timestamp: DateTime.utc(2026, 12, 8, 11, 0),
            pending: false,
            counterpartyLabel: 'Bob',
          ),
          WalletLedgerEntry(
            txid: 'tx-no-rate',
            amountAtoms: lotusToSats('100'),
            timestamp: DateTime.utc(2026, 12, 8, 12, 0),
            pending: true,
          ),
        ];

        final csv = buildTransactionsCsv(entries, notesStore: reloaded);
        final lines = csv.trimRight().split('\r\n');
        expect(lines.length, 4);
        expect(
          lines[0],
          'date_utc,date_local,direction,amount_xpi,status,counterparty,tag,note,txid,reference_usd_per_xpi,value_usd',
        );
        expect(lines[1], endsWith(',tx-basis-in,0.0025,25.00'));
        expect(lines[2], endsWith(',tx-basis-out,0.002,-10.00'));
        expect(lines[3], endsWith(',tx-no-rate,,'));
      },
    );
  });
}

class HttpException implements Exception {
  const HttpException(this.message);
  final String message;
}
