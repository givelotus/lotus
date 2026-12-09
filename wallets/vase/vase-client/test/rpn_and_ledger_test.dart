import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vase/features/numpad/numpad_model.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/utils/currency.dart';

void main() {
  group('True HP RPN calculator (NumpadModel)', () {
    NumpadModel calc() {
      final model = NumpadModel();
      addTearDown(model.dispose);
      return model;
    }

    test(
      'evaluates arbitrary multi-step RPN expression 3 ENTER 4 + 2 * 1 - -> 13 without auto-equals',
      () {
        final m = calc();
        expect(m.addValue('3'), isTrue);
        expect(m.enter(), isTrue);
        expect(m.replaceOnDigit, isTrue);
        expect(m.liftOnDigit, isFalse);
        expect(m.stackDisplay, ['3']);

        expect(m.addValue('4'), isTrue);
        expect(m.replaceOnDigit, isFalse);
        expect(m.addValue('+'), isTrue);
        expect(m.value, '7');
        expect(m.liftOnDigit, isTrue);
        expect(m.replaceOnDigit, isFalse);

        // Typing '2' after '+' lifts 7 onto the stack automatically.
        expect(m.addValue('2'), isTrue);
        expect(m.stackDisplay, ['7']);
        expect(m.addValue('×'), isTrue);
        expect(m.value, '14');
        expect(m.liftOnDigit, isTrue);

        // Typing '1' after '×' lifts 14 onto the stack automatically.
        expect(m.addValue('1'), isTrue);
        expect(m.stackDisplay, ['14']);
        expect(m.addValue('−'), isTrue);
        expect(m.value, '13');
        expect(m.amount, lotusToSats('13'));
        expect(m.expression, '3 4 + 2 × 1 −');
        expect(m.error, isNull);
      },
    );

    test('supports deep RPN stack operations (2 ENTER 3 ENTER 4 * + -> 14)', () {
      final m = calc();
      for (final k in ['2', 'ENTER', '3', 'ENTER', '4', '×', '+']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.value, '14');
      expect(m.amount, lotusToSats('14'));
      expect(m.stackDepth, 0);
    });

    test('swap (⇅) exchanges X and Y registers and preserves liftOnDigit', () {
      final m = calc();
      for (final k in ['2', 'ENTER', '1', '0', '⇅', '−']) {
        expect(m.addValue(k), isTrue);
      }
      // 2 ENTER 10 SWAP - => 10 - 2 = 8
      expect(m.value, '8');
      expect(m.amount, lotusToSats('8'));
      expect(m.liftOnDigit, isTrue);
    });

    test('exact rational intermediates stay exact across RPN steps (1 ENTER 3 ÷ 3 × -> 1)', () {
      final m = calc();
      for (final k in ['1', 'ENTER', '3', '÷']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.amount, isNull);
      expect(m.error, isNotNull);

      expect(m.addValue('3'), isTrue);
      expect(m.addValue('×'), isTrue);
      expect(m.value, '1');
      expect(m.amount, lotusToSats('1'));
      expect(m.error, isNull);
    });

    test('rejects division by zero and negative results without corrupting stack', () {
      final m = calc();
      for (final k in ['5', 'ENTER', '0']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.addValue('÷'), isFalse);
      expect(m.error, 'Cannot divide by zero');
      expect(m.stackDisplay, ['5']);

      m.clear();
      for (final k in ['2', 'ENTER', '9']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.addValue('−'), isFalse);
      expect(m.error, 'Amount cannot be negative');
      expect(m.stackDisplay, ['2']);
    });

    test('backspace edits active entry and unwinds RPN tape/stack cleanly', () {
      final m = calc();
      for (final k in ['1', '2', 'ENTER', '3', '4']) {
        expect(m.addValue(k), isTrue);
      }
      expect(m.removeLast(), isTrue);
      expect(m.value, '3');
      expect(m.addValue('+'), isTrue);
      expect(m.value, '15');
      // Backspace after operator unwinds '+' back to editing '3' with '12' on stack.
      expect(m.removeLast(), isTrue);
      expect(m.value, '3');
      expect(m.stackDisplay, ['12']);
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
