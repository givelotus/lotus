import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vase/wallet/wallet.dart';
import 'package:provider/provider.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/rain/rain_sheet.dart';
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/utils/typed_number.dart';

void main() {
  test('a comma is a decimal mark unless it groups thousands', () {
    const table = {
      '2,,5': '2,,5',
      '2,5': '2.5',
      '3,75': '3.75',
      '0,05': '0.05',
      '0,125': '0.125',
      '12,3456': '12.3456',
      '1234,567': '1234.567',
      '1.234,5': '1234.5',
      '1.234.567': '1234567',
      '1.234.567,89': '1234567.89',
      '1 234,5': '1234.5',
      '1\u00a0234\u202f567': '1234567',
      '2,': '2',
      '2.': '2',
      '1.234,': '1234',
      '2.5': '2.5',
      '1.234': '1.234',
      '1,234': '1234',
      '1,234.5': '1234.5',
      '1,234,567': '1234567',
      '12,34,567': '1234567',
      ' 7 ': '7',
      '.5': '.5',
      'abc': 'abc',
      '1.2.3': '1.2.3',
      '1.2,345': '1.2,345',
      '2,5,': '2,5,',
      '1,23,4': '1,23,4',
      '2,5,.5': '2,5,.5',
    };
    table.forEach((typed, value) {
      expect(normalizeTypedNumber(typed), value, reason: typed);
    });
  });

  testWidgets('Rain sends the amount that was typed with a comma', (
    tester,
  ) async {
    final wallet = WalletModel(null, initialize: false)
      ..balance = WalletBalance(balance: BigInt.from(100000000));
    await tester.pumpWidget(
      ChangeNotifierProvider.value(
        value: wallet,
        child: MaterialApp(
          home: Scaffold(body: RainSheet(contactsModel: ContactsModel())),
        ),
      ),
    );
    for (final (typed, shown) in [('1,5', '1.5'), ('0,05', '0.05')]) {
      await tester.enterText(find.byType(TextField).first, typed);
      await tester.pump();
      expect(
        find.textContaining('Rain $shown XPI to'),
        findsOneWidget,
        reason: 'P1 FAIL: Rain reads $typed as another amount',
      );
    }
  });
}
