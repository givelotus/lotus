import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../tool/payment_review_study.dart';

const _recipient =
    'rxpi1pd8d203gdcvl32dlhr78pzfkt2285mtcpjpxfk83hcjwtgalzrhcqphrjrqs6';
const _otherNetwork =
    'txpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseqj4tec67d';

Finder _button(String label) => find.ancestor(
  of: find.text(label),
  matching: find.byWidgetPredicate((widget) => widget is ButtonStyleButton),
);

Future<void> _open(WidgetTester tester, {bool feeChange = false}) async {
  await tester.pumpWidget(PaymentReviewStudy(feeChange: feeChange));
}

Future<void> _tap(WidgetTester tester, String label) async {
  await tester.ensureVisible(_button(label));
  await tester.tap(_button(label));
  await tester.pumpAndSettle();
}

Future<void> _fill(
  WidgetTester tester, {
  String recipient = _recipient,
  String amount = '1.234567',
}) async {
  await tester.enterText(find.byType(TextFormField).first, recipient);
  await tester.enterText(find.byType(TextFormField).last, amount);
}

void main() {
  testWidgets('shows the complete address and exact terms before approval', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(360, 750));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await _open(tester);
    expect(find.text('Simulation · Isolated regtest'), findsOneWidget);
    await _fill(tester);
    await _tap(tester, 'Review payment');

    expect(find.text('Simulation · Isolated regtest'), findsOneWidget);
    expect(
      tester.widget<SelectableText>(find.byType(SelectableText).first).data,
      _recipient,
    );
    expect(find.text('Recipient gets 1.234567 XPI'), findsOneWidget);
    expect(find.text('Network fee 0.000287 XPI'), findsOneWidget);
    expect(find.text('Total from balance 1.234854 XPI'), findsOneWidget);
    expect(find.text('Returned as change 4998.764901 XPI'), findsOneWidget);
    expect(find.text('Rehearsal complete'), findsNothing);
    expect(tester.takeException(), isNull);

    await _tap(tester, 'Confirm simulated payment');
    expect(find.text('You approved the simulated payment.'), findsOneWidget);
  });

  testWidgets(
    'rejects another network, malformed addresses and invalid amount',
    (tester) async {
      await _open(tester);
      await _fill(tester, recipient: _otherNetwork, amount: '0.0000001');
      await _tap(tester, 'Review payment');
      expect(find.text('Use an address for isolated regtest.'), findsOneWidget);
      expect(
        find.text('Enter an amount with up to six decimal places.'),
        findsOneWidget,
      );

      await _fill(tester, recipient: 'not-an-address', amount: '0');
      await _tap(tester, 'Review payment');
      expect(find.text('Enter a valid Lotus V2 address.'), findsOneWidget);
      expect(find.text('Enter at least 0.000546 XPI.'), findsOneWidget);
      expect(_button('Confirm simulated payment'), findsNothing);
    },
  );

  testWidgets(
    'edit preserves the draft and cancel clears it without approval',
    (tester) async {
      await _open(tester);
      await _fill(tester);
      await _tap(tester, 'Review payment');
      await _tap(tester, 'Edit payment');
      final draft = tester.widgetList<TextFormField>(
        find.byType(TextFormField),
      );
      expect(draft.map((field) => field.controller!.text), [
        _recipient,
        '1.234567',
      ]);
      await _fill(tester, amount: '2.000001');
      await _tap(tester, 'Review payment');
      expect(find.text('Total from balance 2.000288 XPI'), findsOneWidget);
      await _tap(tester, 'Cancel payment');
      expect(
        tester
            .widgetList<TextFormField>(find.byType(TextFormField))
            .every((field) => field.controller!.text.isEmpty),
        isTrue,
      );
      expect(find.text('Rehearsal complete'), findsNothing);
    },
  );

  testWidgets('replaces a stale fee and requires a separate new approval', (
    tester,
  ) async {
    await _open(tester, feeChange: true);
    await _fill(tester);
    await _tap(tester, 'Review payment');
    await _tap(tester, 'Confirm simulated payment');
    expect(find.text('Fee changed'), findsOneWidget);
    expect(find.text('Network fee 0.000302 XPI'), findsOneWidget);
    expect(find.text('Total from balance 1.234869 XPI'), findsOneWidget);
    expect(find.text('Returned as change 4998.764886 XPI'), findsOneWidget);
    expect(find.text('Simulation · Isolated regtest'), findsOneWidget);
    expect(_button('Confirm simulated payment'), findsNothing);
    expect(find.text('Rehearsal complete'), findsNothing);

    await _tap(tester, 'Review updated fee');
    expect(find.text('Review payment'), findsOneWidget);
    expect(find.text('Total from balance 1.234869 XPI'), findsOneWidget);
    expect(find.text('Rehearsal complete'), findsNothing);
    await _tap(tester, 'Confirm simulated payment');
    expect(find.text('You approved the simulated payment.'), findsOneWidget);
  });

  testWidgets('requires an edit when the fee would make change too small', (
    tester,
  ) async {
    await _open(tester, feeChange: true);
    await _fill(tester, amount: '4999.998922');
    await _tap(tester, 'Review payment');
    expect(find.text('Returned as change 0.000546 XPI'), findsOneWidget);
    await _tap(tester, 'Confirm simulated payment');
    expect(
      tester.widget<FilledButton>(_button('Review updated fee')).onPressed,
      isNull,
    );
    await _tap(tester, 'Edit payment');
    await _tap(tester, 'Review payment');
    expect(
      find.text('Leave at least 0.000546 XPI in change for this rehearsal.'),
      findsOneWidget,
    );
    await _fill(tester);
    await _tap(tester, 'Review payment');
    expect(find.text('Network fee 0.000302 XPI'), findsOneWidget);
  });
}
