import 'package:collection/collection.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/intl.dart';
import 'package:vase/utils/currency.dart';

/// The smallest base unit as decimal fraction digits, e.g. '000000001'.
final atomDigits = '${'0' * (lotusFractionDigits - 1)}1';

void main() {
  setUp(() => Intl.defaultLocale = 'en_US');
  tearDown(() => Intl.defaultLocale = null);

  test(
    'canonical decimals are locale-independent and extra zero precision is exact',
    () {
      expect(lotusToSats('  .5  '), lotusToSats('1') ~/ BigInt.two);
      expect(
        lotusToSats('1.${atomDigits.replaceAll('1', '0')}0'),
        lotusToSats('1'),
      );
      expect(lotusToSats(''), BigInt.zero);
      expect(() => lotusToSats('1,5'), throwsFormatException);
      expect(
        formatAmount(amount: BigInt.from(-1), maximumFractionDigits: 2),
        '0 XPI',
      );
      expect(
        formatAmount(
          amount: lotusToSats('1'),
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        ),
        '1.00 XPI',
      );
    },
  );

  test('decimal payment entry does not lose a base unit', () {
    expect(lotusToSats('1.$atomDigits'), lotusToSats('1') + BigInt.one);
    expect(
      lotusToSats('0.${'0' * (lotusFractionDigits - 3)}249'),
      BigInt.from(249),
    );
  });

  test('formatting and editing preserve values beyond double precision', () {
    final amount = BigInt.parse('9007199254740993');
    final unit = BigInt.from(10).pow(lotusFractionDigits);
    final whole = (amount ~/ unit).toString();
    final fraction = (amount % unit).toString().padLeft(
      lotusFractionDigits,
      '0',
    );
    expect(satsToLotus(amount), '$whole.$fraction');
    expect(lotusToSats(satsToLotus(amount)), amount);
    expect(
      lotusToSats('9007199254.740993'),
      BigInt.parse('9007199254740993') *
          BigInt.from(10).pow(lotusFractionDigits - 6),
    );
  });

  test('formatting does not clamp a BigInt to a native integer', () {
    final amount = BigInt.parse('9223372036854775808');
    expect(lotusToSats(satsToLotus(amount)), amount);
    expect(satsToLotus(amount * BigInt.two).startsWith('18446744073'), isTrue);
  });

  test('invalid or sub-unit amounts are rejected, not changed to zero', () {
    for (final invalid in [
      'NaN',
      'Infinity',
      '-1',
      '1e3',
      '1,000.5',
      // One digit below an atom.
      '0.0$atomDigits',
    ]) {
      expect(
        () => lotusToSats(invalid),
        throwsFormatException,
        reason: invalid,
      );
    }
  });

  test('empty keypad is safe and decimal entry keeps its trailing zeros', () {
    expect(formatNumpadInput(UnmodifiableListView<String>([])).join(), '0');
    for (final input in ['0.', '0.$atomDigits', '12.3400']) {
      expect(
        formatNumpadInput(UnmodifiableListView(input.split(''))).join(),
        input,
      );
    }
  });

  test('localized display uses the locale separators without reparsing', () {
    Intl.defaultLocale = 'de_DE';
    expect(
      formatNumpadInput(UnmodifiableListView('1234.0500'.split(''))).join(),
      '1.234,0500',
    );
    expect(formatAmount(amount: lotusToSats('1234.05')), '1.234,05 XPI');
    expect(satsToLotus(lotusToSats('1234.05')), '1234.05');
  });

  test('display rounds exactly at the requested decimal boundary', () {
    expect(
      formatAmount(
        amount: lotusToSats('1') - BigInt.one,
        maximumFractionDigits: 2,
      ),
      '1 XPI',
    );
    expect(
      formatAmount(amount: lotusToSats('1.005'), maximumFractionDigits: 2),
      '1.01 XPI',
    );
  });
}
