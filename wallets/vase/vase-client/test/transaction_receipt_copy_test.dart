import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/lotus.dart';
import 'package:provider/provider.dart';
import 'package:slide_to_confirm/slide_to_confirm.dart';
import 'package:vase/chronik-client/client.dart';
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/wallet.dart';

const _receiptId =
    '0aa86a445457f6eab159b7961df079bfd2107240b590d7c037bef3f26eafd291';

class _SyntheticTransaction extends Transaction {
  @override
  String serialize({performChecks = true}) => '00000000000000000000';
}

class _ReceiptWallet implements Wallet {
  int sends = 0;

  @override
  Future<Transaction?> sendTransaction(Address address, BigInt amount) async {
    sends++;
    return _SyntheticTransaction();
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _ReceiptWalletModel extends WalletModel {
  _ReceiptWalletModel()
    : super(ChronikClient('http://unused.invalid'), initialize: false);

  @override
  final _ReceiptWallet wallet = _ReceiptWallet();
}

void main() {
  Future<_ReceiptWalletModel> openReceipt(
    WidgetTester tester, {
    GlobalKey<NavigatorState>? navigatorKey,
  }) async {
    final wallet = _ReceiptWalletModel();
    final send = SendModel()
      ..setPayment('mrU9pEmAx26HcbKVrABvgL7AwA5fjNFoDc', BigInt.one);
    addTearDown(wallet.dispose);
    addTearDown(send.dispose);
    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider<WalletModel>.value(value: wallet),
          ChangeNotifierProvider<SendModel>.value(value: send),
        ],
        child: MaterialApp(
          navigatorKey: navigatorKey,
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () => showModalBottomSheet<void>(
                  context: context,
                  builder: (_) => const TransactionModal(),
                ),
                child: const Text('Open payment'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Open payment'));
    await tester.pumpAndSettle();
    // Deliver the existing confirmation callback to reach the receipt with
    // the stub wallet. Copy itself is exercised through the rendered UI.
    tester
        .widget<ConfirmationSlider>(find.byType(ConfirmationSlider))
        .onConfirmation();
    await tester.pumpAndSettle();
    expect(find.text('Transaction sent!'), findsOneWidget);
    expect(find.text(_receiptId), findsOneWidget);
    expect(wallet.wallet.sends, 1);
    return wallet;
  }

  testWidgets('receipt names the copy action and waits for the clipboard', (
    tester,
  ) async {
    final pending = Completer<void>();
    final writes = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add((call.arguments as Map)['text'] as String);
          await pending.future;
        }
        return null;
      },
    );
    final wallet = await openReceipt(tester);
    final semantics = tester.ensureSemantics();
    await tester.pump();
    try {
      expect(find.bySemanticsLabel('Copy transaction ID'), findsOneWidget);
    } finally {
      semantics.dispose();
    }
    final action = find.text('Copy transaction ID');
    await tester.tap(action);
    await tester.tap(action);
    await tester.pumpAndSettle();
    expect(writes, [_receiptId]);
    expect(find.text('Transaction ID copied'), findsNothing);
    expect(find.text('Copied txId to clipboard'), findsNothing);

    pending.complete();
    await tester.pumpAndSettle();
    expect(find.text('Transaction ID copied'), findsOneWidget);
    expect(wallet.wallet.sends, 1);
  });

  testWidgets('failed clipboard copy reports failure and allows retry', (
    tester,
  ) async {
    final writes = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add((call.arguments as Map)['text'] as String);
          if (writes.length == 1) {
            throw PlatformException(code: 'fixture-copy-failed');
          }
        }
        return null;
      },
    );
    await openReceipt(tester);
    // Start with the icon so this control also exercises the original action.
    await tester.tap(find.byIcon(Icons.copy));
    await tester.pumpAndSettle();
    expect(find.text('Could not copy the transaction ID'), findsOneWidget);
    expect(find.text('Transaction ID copied'), findsNothing);
    expect(find.text('Copied txId to clipboard'), findsNothing);

    await tester.tap(find.text('Copy transaction ID'));
    await tester.pumpAndSettle();
    expect(find.text('Could not copy the transaction ID'), findsNothing);
    expect(find.text('Transaction ID copied'), findsOneWidget);
    expect(writes, [_receiptId, _receiptId]);
  });

  testWidgets('copy completion stays with the dismissed receipt', (
    tester,
  ) async {
    final navigatorKey = GlobalKey<NavigatorState>();
    final pending = Completer<void>();
    final writes = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add((call.arguments as Map)['text'] as String);
          await pending.future;
        }
        return null;
      },
    );
    await openReceipt(tester, navigatorKey: navigatorKey);
    await tester.tap(find.byIcon(Icons.copy));
    await tester.pump();
    expect(writes, [_receiptId]);
    expect(pending.isCompleted, false);
    expect(find.text('Copied txId to clipboard'), findsNothing);
    navigatorKey.currentState!.pop();
    await tester.pumpAndSettle();
    pending.complete();
    await tester.pumpAndSettle();

    expect(writes, [_receiptId]);
    expect(find.text('Open payment'), findsOneWidget);
    expect(find.text('Transaction ID copied'), findsNothing);
    expect(find.text('Copied txId to clipboard'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('copy remains reachable at large text on a compact screen', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(320, 568);
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.resetDevicePixelRatio);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    final writes = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add((call.arguments as Map)['text'] as String);
        }
        return null;
      },
    );
    await openReceipt(tester);
    final copy = find.text('Copy transaction ID');
    await tester.ensureVisible(copy);
    await tester.pumpAndSettle();
    await tester.tap(copy);
    await tester.pumpAndSettle();
    expect(writes, [_receiptId]);
    expect(find.text('Transaction ID copied'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
