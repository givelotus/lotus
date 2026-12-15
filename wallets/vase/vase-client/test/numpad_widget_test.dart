import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:vase/features/numpad/key_widget.dart';
import 'package:vase/features/numpad/numpad.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/numpad/numpad_view.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/wallet/wallet.dart';

class CalculatorWallet extends WalletModel {
  CalculatorWallet() : super(ChronikV2Client('http://127.0.0.1:1'));
  @override
  Future<void> initializeModel() async {}
}

/// The smallest base unit as decimal fraction digits, e.g. '000001'.
final atomDigits = '${'0' * (lotusFractionDigits - 1)}1';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
          const MethodChannel('vibrate'),
          (_) async => false,
        );
  });
  tearDown(() {
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('vibrate'), null);
  });

  testWidgets('actual keys enter a base unit and reject duplicate periods', (
    tester,
  ) async {
    final model = NumpadModel();
    final controller = AnimationController(
      vsync: tester,
      duration: const Duration(milliseconds: 200),
    );
    addTearDown(controller.dispose);
    addTearDown(model.dispose);
    await tester.pumpWidget(
      ChangeNotifierProvider.value(
        value: model,
        child: MaterialApp(
          home: Scaffold(
            body: Column(
              children: [
                Consumer<NumpadModel>(
                  builder: (_, model, __) => Text(
                    formatNumpadInput(model.items).join(),
                    key: const ValueKey('amount'),
                  ),
                ),
                NumpadWidget(controller: controller),
              ],
            ),
          ),
        ),
      ),
    );
    for (final key in '.$atomDigits'.split('')) {
      await tester.tap(find.widgetWithText(KeyWidget, key));
      await tester.pump();
    }
    expect(model.value, '0.$atomDigits');
    expect(
      tester.widget<Text>(find.byKey(const ValueKey('amount'))).data,
      '0.$atomDigits',
    );
    await tester.tap(find.widgetWithText(KeyWidget, '.'));
    await tester.pumpAndSettle();
    expect(model.value, '0.$atomDigits');
    for (var i = 0; i < lotusFractionDigits + 2; i++) {
      await tester.tap(find.widgetWithText(KeyWidget, '<'));
      await tester.pumpAndSettle();
    }
    expect(model.value, '0');
  });

  for (final input in ['1.$atomDigits', '0']) {
    testWidgets(
      'Done transfers exact positive units and rejects zero: $input',
      (tester) async {
        final wallet = CalculatorWallet()
          ..balance = WalletBalance(balance: lotusToSats('20'));
        final model = NumpadModel()..setValue(input);
        final send = SendModel()..setAmount(BigInt.from(7));
        var completed = 0;
        addTearDown(wallet.dispose);
        addTearDown(model.dispose);
        addTearDown(send.dispose);
        await tester.pumpWidget(
          MultiProvider(
            providers: [
              ChangeNotifierProvider<WalletModel>.value(value: wallet),
              ChangeNotifierProvider<NumpadModel>.value(value: model),
              ChangeNotifierProvider<SendModel>.value(value: send),
            ],
            child: MaterialApp(
              home: Scaffold(body: NumpadView(onDoneTap: () => completed++)),
            ),
          ),
        );
        await tester.tap(find.text('Done'));
        await tester.pumpAndSettle();
        expect(completed, input == '0' ? 0 : 1);
        expect(
          send.amount,
          input == '0' ? BigInt.from(7) : lotusToSats('1') + BigInt.one,
        );
      },
    );
  }

  testWidgets(
    'standard = calculator shows live result above fixed-height expression with no ENTER/swap/STACK widgets',
    (tester) async {
      final wallet = CalculatorWallet()
        ..balance = WalletBalance(balance: lotusToSats('100'));
      final model = NumpadModel();
      final send = SendModel();
      addTearDown(wallet.dispose);
      addTearDown(model.dispose);
      addTearDown(send.dispose);

      await tester.pumpWidget(
        MultiProvider(
          providers: [
            ChangeNotifierProvider<WalletModel>.value(value: wallet),
            ChangeNotifierProvider<NumpadModel>.value(value: model),
            ChangeNotifierProvider<SendModel>.value(value: send),
          ],
          child: const MaterialApp(home: Scaffold(body: NumpadView())),
        ),
      );
      await tester.pumpAndSettle();

      final resultFinder = find.byKey(const ValueKey('calculator-result'));
      final exprFinder = find.byKey(const ValueKey('calculator-expression'));
      final initialResultRect = tester.getRect(resultFinder);
      final initialExprRect = tester.getRect(exprFinder);

      expect(find.byKey(const ValueKey('calculator-stack')), findsNothing);
      expect(find.textContaining('STACK:'), findsNothing);
      expect(find.text('ENTER'), findsNothing);
      expect(find.text('⇅'), findsNothing);
      expect(find.widgetWithText(KeyWidget, 'AC'), findsOneWidget);
      expect(find.widgetWithText(KeyWidget, '='), findsOneWidget);
      expect(initialResultRect.bottom, lessThanOrEqualTo(initialExprRect.top));

      // Tap 2 + 5 × 3 -> 17 XPI with expression "2 + 5 × 3" below it.
      for (final key in ['2', '+', '5', '×', '3']) {
        await tester.tap(find.widgetWithText(KeyWidget, key));
        await tester.pump();
      }
      await tester.pumpAndSettle();

      expect(tester.widget<Text>(resultFinder).data, '17 XPI');
      expect(tester.widget<Text>(exprFinder).data, '2 + 5 × 3');
      expect(tester.getRect(resultFinder).top, initialResultRect.top);
      expect(tester.getRect(resultFinder).bottom, initialResultRect.bottom);

      // Tap = -> collapses cleanly to 17; repeated = stays 17.
      await tester.tap(find.widgetWithText(KeyWidget, '='));
      await tester.pump();
      expect(tester.widget<Text>(resultFinder).data, '17 XPI');
      expect(tester.widget<Text>(exprFinder).data, '17');

      await tester.tap(find.widgetWithText(KeyWidget, '='));
      await tester.tap(find.widgetWithText(KeyWidget, '='));
      await tester.pump();
      expect(tester.widget<Text>(resultFinder).data, '17 XPI');
      expect(tester.widget<Text>(exprFinder).data, '17');
    },
  );

  testWidgets('= key uses operator tone rather than primary CTA tone', (
    tester,
  ) async {
    final wallet = CalculatorWallet()
      ..balance = WalletBalance(balance: lotusToSats('100'));
    final model = NumpadModel();
    final send = SendModel();
    addTearDown(wallet.dispose);
    addTearDown(model.dispose);
    addTearDown(send.dispose);

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<WalletModel>.value(value: wallet),
          ChangeNotifierProvider<NumpadModel>.value(value: model),
          ChangeNotifierProvider<SendModel>.value(value: send),
        ],
        child: MaterialApp(home: Scaffold(body: NumpadView(onDoneTap: () {}))),
      ),
    );
    await tester.pumpAndSettle();

    final equalsKey = tester.widget<KeyWidget>(
      find.widgetWithText(KeyWidget, '='),
    );
    expect(equalsKey.tone, KeyTone.operator);
  });

  testWidgets('Done surfaces clear validation errors and clears on edit', (
    tester,
  ) async {
    final wallet = CalculatorWallet()
      ..balance = WalletBalance(balance: lotusToSats('10'));
    final model = NumpadModel();
    final send = SendModel();
    addTearDown(wallet.dispose);
    addTearDown(model.dispose);
    addTearDown(send.dispose);

    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<WalletModel>.value(value: wallet),
          ChangeNotifierProvider<NumpadModel>.value(value: model),
          ChangeNotifierProvider<SendModel>.value(value: send),
        ],
        child: MaterialApp(home: Scaffold(body: NumpadView(onDoneTap: () {}))),
      ),
    );
    await tester.pumpAndSettle();

    final errorFinder = find.byKey(const ValueKey('calculator-error'));

    // Tapping Done at 0 XPI explains why it failed.
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    expect(
      tester.widget<Text>(errorFinder).data,
      'Enter an amount greater than 0',
    );

    // Entering digits clears the submission error immediately.
    await tester.tap(find.widgetWithText(KeyWidget, '2'));
    await tester.pump();
    await tester.tap(find.widgetWithText(KeyWidget, '5'));
    await tester.pump();
    expect(model.value, '25');
    expect(tester.widget<Text>(errorFinder).data, '');

    // Exceeding wallet balance explains insufficient balance.
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    expect(tester.widget<Text>(errorFinder).data, 'Insufficient balance');

    // Exact balance explains fee headroom requirement.
    model.setValue('10');
    await tester.pump();
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    expect(
      tester.widget<Text>(errorFinder).data,
      'Leave enough XPI for the network fee',
    );
  });
}
