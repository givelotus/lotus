import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/utils/currency.dart';

void main() {
  group('Standard infix calculator (NumpadModel)', () {
    NumpadModel calc() {
      final model = NumpadModel();
      addTearDown(model.dispose);
      return model;
    }

    test(
      'live-evaluates infix expression 2 + 5 × 3 -> 17 with standard precedence and collapses on =',
      () {
        final m = calc();
        for (final k in ['2', '+', '5']) {
          expect(m.addValue(k), isTrue);
        }
        expect(m.expression, '2 + 5');
        expect(m.value, '7');
        expect(m.amount, lotusToSats('7'));

        expect(m.addValue('×'), isTrue);
        expect(m.expression, '2 + 5 ×');
        expect(m.value, '7');
        expect(m.error, 'Complete the expression');

        expect(m.addValue('3'), isTrue);
        expect(m.expression, '2 + 5 × 3');
        expect(m.value, '17');
        expect(m.amount, lotusToSats('17'));
        expect(m.error, isNull);

        expect(m.evaluate(), isTrue);
        expect(m.expression, '17');
        expect(m.value, '17');
        expect(m.amount, lotusToSats('17'));
      },
    );

    test('pressing = repeatedly is an idempotent no-op; post-= digit starts fresh, operator continues', () {
      final m = calc();
      expect(m.addValue('5'), isTrue);
      for (var i = 0; i < 4; i++) {
        expect(m.evaluate(), isTrue);
        expect(m.expression, '5');
        expect(m.value, '5');
      }

      // Operator after = continues from result.
      expect(m.addValue('+'), isTrue);
      expect(m.addValue('3'), isTrue);
      expect(m.value, '8');
      expect(m.evaluate(), isTrue);
      expect(m.expression, '8');

      // Digit after = starts a fresh number.
      expect(m.addValue('9'), isTrue);
      expect(m.expression, '9');
      expect(m.value, '9');
    });

    test('exact rational intermediates stay exact across infix steps (1 ÷ 3 × 3 -> 1)', () {
      final m = calc();
      for (final k in ['1', '÷', '3']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.amount, isNull);
      expect(m.error, isNotNull);

      expect(m.addValue('×'), isTrue);
      expect(m.addValue('3'), isTrue);
      expect(m.value, '1');
      expect(m.amount, lotusToSats('1'));
      expect(m.error, isNull);
    });

    test('surfaces division by zero and negative results without losing editable expression', () {
      final m = calc();
      for (final k in ['5', '÷', '0']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.error, 'Cannot divide by zero');
      expect(m.amount, isNull);
      expect(m.evaluate(), isFalse);
      expect(m.expression, '5 ÷ 0');

      m.clear();
      for (final k in ['2', '−', '9']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.error, 'Amount cannot be negative');
      expect(m.amount, isNull);
      expect(m.evaluate(), isFalse);
    });

    test('backspace deletes last digit/operator cleanly and re-evaluates live', () {
      final m = calc();
      for (final k in ['1', '2', '+', '3', '4']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.value, '46');
      expect(m.removeLast(), isTrue);
      expect(m.expression, '12 + 3');
      expect(m.value, '15');
      expect(m.removeLast(), isTrue);
      expect(m.expression, '12 +');
      expect(m.value, '12');
      expect(m.removeLast(), isTrue);
      expect(m.expression, '12');
      expect(m.value, '12');
    });
  });

  group('Unified ledger formatting and infinite scroll', () {
    test('formatLocalLedgerTimestamp formats Today, same-year, and prior-year local times', () {
      final ref = DateTime(2026, 6, 15, 14, 30);
      expect(
        formatLocalLedgerTimestamp(DateTime(2026, 6, 15, 9, 5), now: ref),
        'Today · 09:05',
      );
      expect(
        formatLocalLedgerTimestamp(DateTime(2026, 3, 4, 18, 45), now: ref),
        'Mar 4 · 18:45',
      );
      expect(
        formatLocalLedgerTimestamp(DateTime(2025, 12, 25, 8, 0), now: ref),
        'Dec 25, 2025',
      );
      expect(formatLocalLedgerTimestamp(null, now: ref), 'Pending');
    });

    test('formatSignedLedgerAmount renders signed + and − XPI amounts', () {
      expect(formatSignedLedgerAmount(lotusToSats('12.5')), '+12.5 XPI');
      expect(formatSignedLedgerAmount(-lotusToSats('4.25')), '−4.25 XPI');
    });

    testWidgets('WalletLedgerList triggers onLoadMore during infinite scroll', (
      tester,
    ) async {
      var loadMoreCalls = 0;
      final entries = List.generate(
        20,
        (i) => WalletLedgerEntry(
          txid: 'tx-$i',
          amountAtoms: i.isEven ? lotusToSats('5') : -lotusToSats('2'),
          timestamp: DateTime(2026, 6, 15, 10, i),
          counterpartyLabel: 'Peer $i',
        ),
      );

      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: WalletLedgerList(
              entries: entries,
              hasMore: true,
              now: DateTime(2026, 6, 15, 12, 0),
              onLoadMore: () => loadMoreCalls++,
            ),
          ),
        ),
      );

      expect(find.text('Peer 0'), findsOneWidget);
      expect(find.text('+5 XPI'), findsWidgets);

      await tester.drag(
        find.byKey(const ValueKey('wallet-ledger-list')),
        const Offset(0, -3000),
      );
      await tester.pump();
      expect(loadMoreCalls, greaterThan(0));
    });
  });
}
