import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' as config;
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/main.dart';
import 'package:vase/utils/payment.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

void main() {
  test('native handoff preserves exact requested amounts', () {
    expect(parseLotusAppLink(fixtureUri(1000001)).amount, BigInt.from(1000001));
    expect(parseLotusAppLink(fixtureUri(1000000)).amount, BigInt.from(1000000));
    expect(parseLotusAppLink(fixtureUri(1)).amount, BigInt.one);
    final otherNetwork = config.activeNetwork == V2Network.testnet
        ? V2Network.regtest
        : V2Network.testnet;
    for (final invalid in [
      fixtureAddress,
      'lotus:$fixtureAddress',
      'lotus:$fixtureAddress?amount=NaN',
      'lotus:lotus_16PSJNexample?amount=1',
      'xpi:$fixtureAddress?amount=1',
      'lotus:${V2Address.root(otherNetwork, Uint8List(32))}?amount=1',
    ]) {
      expect(
        () => parseLotusAppLink(invalid),
        throwsA(isA<Exception>()),
        reason: invalid,
      );
    }
  });

  test(
    'public testnet handoff preserves exact amount and rejects other networks',
    () {
      final address = V2Address.root(V2Network.testnet, Uint8List(32));
      final request = parseLotusAppLink(
        'lotus:$address?amount=1.000001',
        network: V2Network.testnet,
      );
      expect(request.address, address.encode());
      expect(request.amount, BigInt.from(1000001));
      final regtestAddress = fixtureKey(3).address(V2Network.regtest).encode();
      expect(
        () => parseLotusAppLink(
          'lotus:$regtestAddress?amount=1.000001',
          network: V2Network.testnet,
        ),
        throwsA(isA<Exception>()),
      );
    },
  );

  test(
    'parsePayment accepts both bare ordinary V2 addresses and type-2 payment codes',
    () {
      final regtestAddr = fixtureKey(1).address(V2Network.regtest).encode();
      final testnetAddr = fixtureKey(1).address(V2Network.testnet).encode();
      final parsedRegtest = parsePayment(regtestAddr, network: V2Network.regtest);
      expect(parsedRegtest.address, regtestAddr);
      expect(parsedRegtest.amount, BigInt.zero);

      final parsedTestnet = parsePayment(testnetAddr, network: V2Network.testnet);
      expect(parsedTestnet.address, testnetAddr);
      expect(parsedTestnet.amount, BigInt.zero);

      final keys = deriveLotusPaymentCodeKeys(Uint8List(32)..[31] = 0x29);
      final regtestCode = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.regtest,
        keys.code,
      );
      final testnetCode = encodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.testnet,
        keys.code,
      );
      final parsedRegtestCode = parsePayment(
        regtestCode.toUpperCase(),
        network: V2Network.regtest,
      );
      expect(parsedRegtestCode.address, regtestCode.toUpperCase());
      expect(parsedRegtestCode.amount, BigInt.zero);

      final parsedTestnetCode = parsePayment(
        testnetCode,
        network: V2Network.testnet,
      );
      expect(parsedTestnetCode.address, testnetCode);
      expect(parsedTestnetCode.amount, BigInt.zero);
    },
  );

  for (final network in [V2Network.mainnet, V2Network.testnet]) {
    testWidgets('public build opens a cold ${network.hrp} checkout link on '
        '${network.name}', (tester) async {
      final previous = config.activeNetwork;
      config.activeNetwork = network;
      addTearDown(() => config.activeNetwork = previous);
      final send = SendModel();
      final model = WalletModel(null, initialize: false);
      final address = fixtureKey(1).address(network).encode();
      addTearDown(model.dispose);
      addTearDown(send.dispose);
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: model),
            ChangeNotifierProvider.value(value: send),
          ],
          child: VaseApp(initialPaymentLink: 'lotus:$address?amount=1.234567'),
        ),
      );
      await tester.pumpAndSettle();
      expect(send.address, address);
      expect(send.amount, BigInt.from(1234567));
      expect(find.text('Confirm & send'), findsNothing);
    });
  }

  testWidgets(
    'cold and warm links prefill and only explicit confirmation pays',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(320, 568);
      addTearDown(tester.view.resetDevicePixelRatio);
      addTearDown(tester.view.resetPhysicalSize);
      final keys = fixtureKeys();
      final chronik = FakeChronik();
      chronik.confirmed.add(
        FakeCoin(
          Uint8List(32)..[0] = 1,
          0,
          V2Output.payment(BigInt.from(5000000), keys.receiveKey.branchRoot),
          10,
          1,
        ),
      );
      final send = SendModel();
      final wallet = Wallet(keys, chronik: chronik.client);
      await tester.runAsync(wallet.updateUtxosChronik);
      wallet.refreshBalanceLocal();
      final model = WalletModel(null, initialize: false)
        ..wallet = wallet
        ..initialized = true
        ..balance = WalletBalance(balance: wallet.balanceSatoshis());
      addTearDown(model.dispose);
      addTearDown(send.dispose);

      final links = StreamController<String>();
      addTearDown(links.close);
      // Native cold events can be queued before the Flutter navigator exists.
      links.add(fixtureUri(1000001));
      links.add(fixtureUri(1000001));
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: model),
            ChangeNotifierProvider.value(value: send),
          ],
          child: VaseApp(
            initialPaymentLink: fixtureUri(1000001),
            paymentLinks: links.stream,
            scannerBuilder: (_) =>
                const ColoredBox(key: ValueKey('camera'), color: Colors.black),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(find.byKey(const ValueKey('camera')), findsNothing);
      expect(send.address, fixtureAddress);
      expect(find.text('1.000001 XPI'), findsOneWidget);
      expect(chronik.broadcasts, isEmpty);

      final warm = fixtureKey(4).address(config.activeNetwork).encode();
      links.add('lotus:$warm?amount=1.250001');
      await tester.pumpAndSettle();
      expect(send.address, warm);
      expect(find.text('1.250001 XPI'), findsOneWidget);
      expect(chronik.broadcasts, isEmpty);

      await tester.tap(find.byTooltip('Review payment'));
      await tester.pumpAndSettle();
      expect(find.text('Confirm & send'), findsOneWidget);
      expect(find.text(warm), findsWidgets);
      expect(chronik.broadcasts, isEmpty);

      links.add(fixtureUri(2000000));
      await tester.pumpAndSettle();
      expect(send.address, warm);
      expect(send.amount, BigInt.from(1250001));
      expect(chronik.broadcasts, isEmpty);

      await tester.tap(find.text('Confirm & send'));
      await tester.pumpAndSettle();
      final transaction = V2Transaction.decode(chronik.broadcasts.single);
      expect(transaction.outputs.first.value, BigInt.from(1250001));
      expect(
        transaction.outputs.first.branches.single,
        V2Address.decode(warm).branchRoot,
      );
      expect(find.text('Transaction sent!'), findsOneWidget);

      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(send.address, isEmpty);
      expect(send.amount, BigInt.zero);
      expect(chronik.broadcasts, hasLength(1));
      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      expect(find.text('Send'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'warm link updates the only send route and unmounts the covered scanner',
    (tester) async {
      final model = WalletModel(null, initialize: false)
        ..initialized = true
        ..balance = WalletBalance(balance: BigInt.from(5000000));
      final send = SendModel();
      final links = StreamController<String>();
      addTearDown(model.dispose);
      addTearDown(send.dispose);
      addTearDown(links.close);
      late ValueChanged<String?> cameraCallback;
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: model),
            ChangeNotifierProvider.value(value: send),
          ],
          child: VaseApp(
            paymentLinks: links.stream,
            scannerBuilder: (callback) {
              cameraCallback = callback;
              return const ColoredBox(
                key: ValueKey('camera'),
                color: Colors.black,
              );
            },
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Send'));
      await tester.pumpAndSettle();
      links.add(fixtureUri(1000001));
      await tester.pumpAndSettle();
      expect(send.address, fixtureAddress);
      expect(find.byTooltip('Review payment'), findsOneWidget);
      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      expect(find.byTooltip('Review payment'), findsNothing);
      expect(find.byKey(const ValueKey('camera')), findsOneWidget);

      final coveredCamera = cameraCallback;
      links.add(fixtureUri(2000000));
      await tester.pumpAndSettle();
      expect(send.amount, BigInt.from(2000000));
      expect(
        find.byKey(const ValueKey('camera'), skipOffstage: false),
        findsNothing,
      );
      final unrelated = fixtureKey(4).address(config.activeNetwork).encode();
      coveredCamera('lotus:$unrelated?amount=1');
      await tester.pumpAndSettle();
      expect(send.address, fixtureAddress);
      expect(send.amount, BigInt.from(2000000));
      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('camera')), findsOneWidget);
      expect(tester.takeException(), isNull);
    },
  );

  testWidgets(
    'a lost acknowledgment closes the original review without broadcasting again',
    (tester) async {
      final keys = fixtureKeys();
      final chronik = FakeChronik()
        ..loseBroadcastResponse = true
        ..confirmed.add(
          FakeCoin(
            Uint8List(32)..[0] = 1,
            0,
            V2Output.payment(BigInt.from(10000000), keys.receiveKey.branchRoot),
            10,
            1,
          ),
        );
      final wallet = Wallet(keys, chronik: chronik.client);
      await tester.runAsync(wallet.updateUtxosChronik);
      wallet.refreshBalanceLocal();
      final model = WalletModel(null, initialize: false)
        ..wallet = wallet
        ..initialized = true
        ..balance = WalletBalance(balance: wallet.balanceSatoshis());
      final send = SendModel();
      addTearDown(model.dispose);
      addTearDown(send.dispose);
      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider.value(value: model),
            ChangeNotifierProvider.value(value: send),
          ],
          child: VaseApp(initialPaymentLink: fixtureUri(1000001)),
        ),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byTooltip('Review payment'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Confirm & send'));
      await tester.pumpAndSettle();
      expect(chronik.broadcasts, hasLength(1));
      expect(find.text('Confirm & send'), findsNothing);

      chronik.loseBroadcastResponse = false;
      await tester.tap(find.text('Check payment status'));
      await tester.pumpAndSettle();
      expect(chronik.broadcasts, hasLength(1));
      expect(find.text('Earlier transaction found'), findsOneWidget);
      expect(find.text('Check payment status'), findsNothing);
      expect(find.text('Confirm & send'), findsNothing);
      expect(send.address, isEmpty);
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(send.amount, BigInt.zero);
      expect(chronik.broadcasts, hasLength(1));
      expect(tester.takeException(), isNull);
    },
  );
}
