import 'package:flutter_test/flutter_test.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/features/numpad/numpad_model.dart';

/// The smallest base unit as decimal fraction digits, e.g. '000001'.
final atomDigits = '${'0' * (lotusFractionDigits - 1)}1';

void main() {
  test('smallest base unit can be entered one key at a time', () {
    final model = NumpadModel();
    for (final key in '.$atomDigits'.split('')) {
      model.addValue(key);
    }
    expect(model.value, '0.$atomDigits');
  });

  test('clearing then entering a decimal has one leading zero', () {
    final model = NumpadModel()..setValue('');
    expect(model.value, '0');
    model.addValue('.');
    model.addValue('5');
    expect(model.value, '0.5');
    for (var i = 0; i < 5; i++) {
      model.removeLast();
    }
    expect(model.value, '0');
  });

  test(
    'model rejects duplicate decimals and invalid pasted text, keeps preview on trailing operator',
    () {
      final model = NumpadModel()..setValue('12.34');
      expect(model.addValue('.'), isFalse);
      expect(model.addValue('+'), isTrue);
      expect(model.value, '12.34');
      expect(model.expression, '12.34 +');
      expect(model.error, 'Complete the expression');
      expect(() => model.setValue('NaN'), throwsFormatException);
      expect(model.value, '12.34');
    },
  );

  test(
    'pasted exact values remain editable beyond the old seven-character cap',
    () {
      final model = NumpadModel()..setValue('12345678.123456');
      model.removeLast();
      model.addValue('9');
      expect(model.value, '12345678.123459');
    },
  );
}
