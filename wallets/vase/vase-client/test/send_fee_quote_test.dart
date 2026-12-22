import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:provider/provider.dart';
import 'package:vase/config/constants.dart' show activeNetwork;
import 'package:vase/features/send/send_model.dart';
import 'package:vase/features/send/send_page.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/wallet/wallet.dart';

class _BuiltTx implements V2BuiltTransaction {
  @override
  final Uint8List txid = Uint8List(32);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// Quotes [quotes] in turn; the live fee at send time is [liveFee].
class _QuotingWallet implements Wallet {
  _QuotingWallet(this.quotes, this.liveFee);

  final List<BigInt> quotes;
  BigInt liveFee;
  final sentWith = <BigInt?>[];
  var broadcasts = 0;

  @override
  Future<BigInt> quoteTransaction(V2Address recipient, BigInt amount) async =>
      quotes.removeAt(0);

  @override
  Future<V2BuiltTransaction> sendTransaction(
    V2Address recipient,
    BigInt amount, {
    BigInt? expectedFee,
  }) async {
    sentWith.add(expectedFee);
    if (expectedFee == null || liveFee > expectedFee) {
      throw PaymentFeeChangedException(liveFee);
    }
    broadcasts++;
    return _BuiltTx();
  }

  @override
  String receiptTransactionId(List<int> txid) => 'ab' * 32;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _WalletModel extends WalletModel {
  _WalletModel(this.fake)
    : super(ChronikV2Client('http://unused.invalid'), initialize: false);

  final Wallet fake;

  @override
  Wallet? get wallet => fake;
}

void main() {
  testWidgets('send shows the quoted fee and refuses a higher live fee', (
    tester,
  ) async {
    final quoted = BigInt.from(15000);
    final raised = BigInt.from(30000);
    final wallet = _QuotingWallet([quoted], raised);
    final walletModel = _WalletModel(wallet);
    final sendModel = SendModel();
    addTearDown(walletModel.dispose);
    addTearDown(sendModel.dispose);
    final amount = lotusToSats('12');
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
              address: V2Address.root(activeNetwork, Uint8List(32)).encode(),
              amount: amount,
              onConsumed: () => consumed = true,
            ),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Network fee: ${formatAmount(amount: quoted)}'), findsOne);
    expect(
      find.text('Total: ${formatAmount(amount: amount + quoted)}'),
      findsOne,
    );

    await tester.tap(find.text('Confirm & send'));
    await tester.pumpAndSettle();

    // The wallet was told the reviewed fee and refused the higher live fee.
    expect(wallet.sentWith, [quoted]);
    expect(wallet.broadcasts, 0);
    expect(consumed, isFalse);
    expect(
      find.text('The network fee went up. Review the new fee before sending.'),
      findsOne,
    );
    expect(find.text('Network fee: ${formatAmount(amount: raised)}'), findsOne);

    // Confirming again pays the fee now on screen.
    await tester.tap(find.text('Confirm & send'));
    await tester.pumpAndSettle();
    expect(wallet.sentWith, [quoted, raised]);
    expect(wallet.broadcasts, 1);
    expect(consumed, isTrue);
  });
}
