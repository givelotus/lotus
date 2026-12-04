import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/main.dart';
import 'package:vase/utils/payment.dart';
import 'package:vase/wallet/wallet.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

void main() {
  test('native handoff accepts current Lotus and exact payable XPI only', () {
    expect(parseLotusAppLink(fixtureUri(1000001)).amount, BigInt.from(1000001));
    expect(parseLotusAppLink(fixtureUri(1000000)).amount, BigInt.from(1000000));
    for (final invalid in [
      fixtureAddress,
      'lotus:$fixtureAddress',
      'lotus:$fixtureAddress?amount=0.000001',
      'lotus:$fixtureAddress?amount=NaN',
      'lotus:lotus_16PSJNexample?amount=1',
      'xpi:$fixtureAddress?amount=1',
      'lotus:${V2Address.root(V2Network.testnet, Uint8List(32))}?amount=1',
    ]) {
      expect(
        () => parseLotusAppLink(invalid),
        throwsA(isA<Exception>()),
        reason: invalid,
      );
    }
  });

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

      final warm = fixtureKey(4).address(V2Network.regtest).encode();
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

      await tester.tap(find.text('Done'));
      await tester.pumpAndSettle();
      expect(send.address, isEmpty);
      expect(chronik.broadcasts, hasLength(1));
      await tester.tap(find.byIcon(Icons.navigate_before));
      await tester.pumpAndSettle();
      expect(find.text('Send'), findsNothing);
      expect(tester.takeException(), isNull);
    },
  );
}
