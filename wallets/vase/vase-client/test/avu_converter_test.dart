import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/vase_server_config.dart';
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

  group('AvuRateService (/api/v1/oracle/rates)', () {
    test(
      'fetches live + historical AVU rates from VaseServerConfig, derives usdPerXpi via AVU, caches, and marks stale',
      () async {
        var now = DateTime.utc(2026, 12, 8, 12, 0);
        final cache = MemoryAvuRateCache();
        final serverConfig = VaseServerConfig(storage: _MemorySecureStorage());
        addTearDown(serverConfig.dispose);

        final requestedUris = <Uri>[];
        final client = MockClient((request) async {
          requestedUris.add(request.url);
          expect(request.url.host, 'wallet.lotus.net');
          expect(request.url.path, '/api/v1/oracle/rates');
          if (request.url.queryParameters['at'] == '1765152000') {
            return http.Response(
              jsonEncode({
                'avuPerUsd': 10.0,
                'xpiPerAvu': 100.0, // avuPerXpi = 0.01 -> usdPerXpi = 0.001
                'observedAt': '2026-12-08T00:00:00Z',
                'stale': false,
              }),
              200,
            );
          }
          return http.Response(
            jsonEncode({
              'avuPerUsd': 8.0, // 8 AVU per 1 USD ($0.125/kWh)
              'avuPerXpi': 0.02, // 0.02 AVU per 1 XPI -> usdPerXpi = 0.02 / 8 = 0.0025
              'observedAt': now.toIso8601String(),
              'stale': false,
            }),
            200,
          );
        });

        final service = AvuRateService(
          client: client,
          cache: cache,
          serverConfig: serverConfig,
          now: () => now,
        );
        addTearDown(service.dispose);

        final snap = await service.refresh();
        expect(snap, isNotNull);
        expect(snap!.avuPerUsd, closeTo(8.0, 1e-12));
        expect(snap.avuPerXpi, closeTo(0.02, 1e-12));
        expect(snap.xpiPerAvu, closeTo(50.0, 1e-12));
        expect(snap.effectiveUsdPerXpi, closeTo(0.0025, 1e-12));
        expect(service.isStale, isFalse);

        // Verify persisted in cache.
        final cached = await cache.read();
        expect(cached?.avuPerUsd, closeTo(8.0, 1e-12));
        expect(cached?.avuPerXpi, closeTo(0.02, 1e-12));
        expect(cached?.effectiveUsdPerXpi, closeTo(0.0025, 1e-12));

        // Historical point query (?at=<unix_sec>) does not overwrite live cache.
        final historical = await service.refresh(
          at: DateTime.fromMillisecondsSinceEpoch(1765152000 * 1000, isUtc: true),
        );
        expect(historical, isNotNull);
        expect(historical!.avuPerXpi, closeTo(0.01, 1e-12));
        expect(historical.effectiveUsdPerXpi, closeTo(0.001, 1e-12));
        expect(service.current!.avuPerXpi, closeTo(0.02, 1e-12));

        // Still fresh at 14m59s, stale at 15m01s.
        now = now.add(const Duration(minutes: 14, seconds: 59));
        expect(service.isStale, isFalse);

        now = now.add(const Duration(seconds: 2));
        expect(service.isStale, isTrue);
      },
    );

    test(
      'falls back to cached rate marked stale when offline without fabricating prices',
      () async {
        final now = DateTime.utc(2026, 12, 8, 12, 0);
        final cache = MemoryAvuRateCache(
          initial: AvuRateSnapshot(
            avuPerUsd: 10.0,
            avuPerXpi: 0.01,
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
        expect(snap!.effectiveUsdPerXpi, closeTo(0.001, 1e-12));
        expect(snap.fromFallback, isTrue);
        expect(service.isStale, isTrue);

        // When no cache exists and oracle is down, returns null (never fabricates).
        final emptyService = AvuRateService(
          client: offlineClient,
          cache: MemoryAvuRateCache(),
          now: () => now,
        );
        addTearDown(emptyService.dispose);
        expect(await emptyService.refresh(), isNull);
        expect(emptyService.current, isNull);
      },
    );

    test(
      'converts XPI <-> AVU and XPI <-> USD (via AVU) accurately and formats cleanly',
      () {
        // 1 USD = 10 AVU, 1 XPI = 0.005 AVU => 1 AVU = 200 XPI, 1 USD = 2,000 XPI ($0.0005/XPI).
        final snap = AvuRateSnapshot(
          avuPerUsd: 10.0,
          avuPerXpi: 0.005,
          fetchedAt: DateTime.utc(2026, 12, 8, 12, 0),
        );

        expect(snap.effectiveUsdPerXpi, closeTo(0.0005, 1e-12));
        // 150 AVU / 0.005 = 30,000 XPI
        expect(snap.avuToAtoms(150.0), lotusToSats('30000'));
        expect(snap.atomsToAvu(lotusToSats('30000')), closeTo(150.0, 1e-9));
        // $30 USD -> 300 AVU -> 60,000 XPI
        expect(snap.usdToAvu(30.0), closeTo(300.0, 1e-9));
        expect(snap.avuToUsd(300.0), closeTo(30.0, 1e-9));
        expect(snap.usdToAtoms(30.0), lotusToSats('60000'));
        expect(snap.atomsToUsd(lotusToSats('60000')), closeTo(30.0, 1e-9));

        // Negative or NaN rejected
        expect(snap.avuToAtoms(-5), isNull);
        expect(snap.usdToAtoms(-5), isNull);
        expect(snap.usdToAtoms(double.nan), isNull);

        expect(AvuRateSnapshot.formatAvu(300.0), '300.00 AVU');
        expect(AvuRateSnapshot.formatAvu(0.0042), '0.0042 AVU');
        expect(AvuRateSnapshot.formatUsd(30.0), r'$30.00');
        expect(AvuRateSnapshot.formatUsd(-12.5), r'-$12.50');
        expect(AvuRateSnapshot.formatUsd(0.0042), r'$0.0042');
      },
    );
  });

  group('NumpadView 3-mode XPI -> AVU -> USD cycle', () {
    testWidgets(
      'cycles XPI -> AVU -> USD -> XPI, shows live equivalents, and resolves atoms for AVU & USD',
      (tester) async {
        final now = DateTime.utc(2026, 12, 8, 12, 0);
        // 1 USD = 10 AVU, 1 XPI = 0.005 AVU => 1 AVU = 200 XPI, 1 USD = 2,000 XPI.
        final rateService = AvuRateService(
          now: () => now,
          initialRate: AvuRateSnapshot(
            avuPerUsd: 10.0,
            avuPerXpi: 0.005,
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

        // 1. Starts in XPI mode with both AVU and USD equivalents.
        final togglePill = find.byKey(const ValueKey('unit-toggle-pill'));
        expect(togglePill, findsOneWidget);
        expect(find.text('0 XPI'), findsOneWidget);
        expect(find.textContaining('AVU'), findsWidgets);
        expect(find.textContaining('USD'), findsWidgets);
        expect(find.textContaining('Reference rate'), findsOneWidget);

        // 2. Tap 1 -> AVU mode!
        await tester.tap(togglePill);
        await tester.pump();
        expect(find.text('0 AVU'), findsOneWidget);

        // 100 AVU -> 20,000 XPI and $10.00 USD.
        numpadModel.setValue('100');
        await tester.pump();
        expect(find.text('100 AVU'), findsOneWidget);
        expect(find.textContaining('20,000 XPI'), findsOneWidget);
        expect(find.textContaining(r'$10.00 USD'), findsOneWidget);
        expect(
          resolveNumpadAmountAtoms(
            numpadModel,
            AmountUnit.avu,
            rateService.current,
          ),
          lotusToSats('20000'),
        );

        // 3. Tap 2 -> USD mode!
        await tester.tap(togglePill);
        await tester.pump();
        expect(find.text(r'$100 USD'), findsOneWidget);

        // Split a $120 dinner bill 4 ways -> $30 USD -> 300 AVU -> 60,000 XPI.
        numpadModel.setExpression('120 ÷ 4');
        await tester.pump();
        expect(find.text(r'$30 USD'), findsOneWidget);
        expect(find.textContaining('60,000 XPI'), findsOneWidget);
        expect(find.textContaining('300.00 AVU'), findsOneWidget);

        await tester.tap(find.text('Done'));
        await tester.pump();
        expect(completedAtoms, lotusToSats('60000'));

        // 4. Tap 3 -> cycles cleanly back to XPI mode!
        await tester.tap(togglePill);
        await tester.pump();
        expect(find.text('30 XPI'), findsOneWidget);
      },
    );

    testWidgets(
      'shows Stale rate when stale and Rates unavailable when offline without cache',
      (tester) async {
        final now = DateTime.utc(2026, 12, 8, 12, 30);
        final staleService = AvuRateService(
          client: MockClient((_) async => http.Response('offline', 503)),
          cache: MemoryAvuRateCache(),
          now: () => now,
          initialRate: AvuRateSnapshot(
            avuPerUsd: 10.0,
            avuPerXpi: 0.02,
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

        // Unavailable state when no rate is cached.
        final unavailableService = AvuRateService(
          client: MockClient((_) async => http.Response('offline', 503)),
          cache: MemoryAvuRateCache(),
          now: () => now,
        );
        addTearDown(unavailableService.dispose);

        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: walletModel),
              ChangeNotifierProvider<NumpadModel>.value(value: numpadModel),
              ChangeNotifierProvider<SendModel>.value(value: sendModel),
            ],
            child: MaterialApp(
              key: const ValueKey('unavailable-app'),
              home: Scaffold(
                body: NumpadView(avuRateService: unavailableService),
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.textContaining('Rates unavailable'), findsOneWidget);
      },
    );
  });

  group('TxAnnotation & Tax CSV AVU/USD basis', () {
    test(
      'persists AVU/USD basis and exports reference_avu_per_xpi, value_avu, reference_avu_per_usd, reference_usd_per_xpi, and value_usd',
      () async {
        final storage = _MemorySecureStorage();
        final store = TxNotesStore(storage: storage);
        addTearDown(store.dispose);

        // AVU basis: 0.02 AVU/XPI and 8 AVU/USD => 0.0025 USD/XPI (derived via AVU!).
        await store.setAnnotation(
          'tx-basis-in',
          tag: 'Income',
          note: 'Consulting invoice',
          referenceAvuPerXpi: 0.02,
          referenceAvuPerUsd: 8.0,
        );
        // Legacy direct USD-only annotation still works cleanly.
        await store.setAnnotation(
          'tx-basis-out',
          tag: 'Expense',
          note: 'Dinner split',
          referenceUsdPerXpi: 0.002,
        );

        // Editing note via setNote must preserve existing AVU & USD basis fields.
        await store.setNote('tx-basis-in', 'Consulting invoice Q4');
        expect(
          store.annotationFor('tx-basis-in')?.referenceAvuPerXpi,
          closeTo(0.02, 1e-12),
        );
        expect(
          store.annotationFor('tx-basis-in')?.referenceAvuPerUsd,
          closeTo(8.0, 1e-12),
        );

        // Reload from storage and verify persistence.
        final reloaded = TxNotesStore(storage: storage);
        addTearDown(reloaded.dispose);
        await reloaded.load();
        expect(
          reloaded.annotationFor('tx-basis-in')?.effectiveUsdPerXpi,
          closeTo(0.0025, 1e-12),
        );
        expect(reloaded.referenceRateFor('tx-basis-out'), closeTo(0.002, 1e-12));

        final entries = [
          WalletLedgerEntry(
            txid: 'tx-basis-in',
            amountAtoms: lotusToSats('10000'), // 10,000 * 0.02 = 200 AVU; 200 / 8 = $25.00
            timestamp: DateTime.utc(2026, 12, 8, 10, 0),
            pending: false,
            counterpartyLabel: 'Alice',
          ),
          WalletLedgerEntry(
            txid: 'tx-basis-out',
            amountAtoms: -lotusToSats('5000'), // -5,000 * 0.002 = -$10.00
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
          'date_utc,date_local,direction,amount_xpi,status,counterparty,tag,note,txid,reference_avu_per_xpi,value_avu,reference_avu_per_usd,reference_usd_per_xpi,value_usd',
        );
        expect(lines[1], endsWith(',tx-basis-in,0.02,200,8,0.0025,25.00'));
        expect(lines[2], endsWith(',tx-basis-out,,,,0.002,-10.00'));
        expect(lines[3], endsWith(',tx-no-rate,,,,,'));
      },
    );
  });
}

class HttpException implements Exception {
  const HttpException(this.message);
  final String message;
}
