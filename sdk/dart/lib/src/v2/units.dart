/// Lotus V2 money units.
///
/// The owner decided 1 XPI = 10^6 atoms (6 decimals). The calibration lane is
/// still updating the specification; [xpiDecimals] is the only place this
/// SDK, and the Vase wallet, take the decimal count from. Change it here if the
/// final specification differs.
library;

/// Atom decimals per XPI. The single source of truth for V2 amounts.
const int xpiDecimals = 6;

/// Default number of decimals shown in balances. Entry and transport always
/// use all [xpiDecimals] decimals.
const int xpiDisplayDecimals = 2;

/// 10^[xpiDecimals].
final BigInt atomsPerXpi = BigInt.from(10).pow(xpiDecimals);

/// Current Lotus per-output limit in atoms.
final BigInt maxNativePaymentAtoms = BigInt.one << 62;

/// Exact decimal XPI (ASCII digits, optional `.`, at most [xpiDecimals]
/// significant fraction digits) to atoms. Rejects signs, exponents, grouping
/// and surrounding whitespace; extra trailing zero decimals are allowed.
BigInt xpiToAtoms(String text) {
  final m = RegExp(r'^([0-9]+)(?:\.([0-9]*))?$|^\.([0-9]+)$').firstMatch(text);
  if (m == null) {
    throw FormatException('Expected an unsigned decimal XPI amount', text);
  }
  final whole = m.group(1) ?? '0';
  var fraction = m.group(2) ?? m.group(3) ?? '';
  if (fraction.length > xpiDecimals) {
    if (RegExp('[1-9]').hasMatch(fraction.substring(xpiDecimals))) {
      throw FormatException('Amount is smaller than one atom', text);
    }
    fraction = fraction.substring(0, xpiDecimals);
  }
  return BigInt.parse(whole) * atomsPerXpi +
      BigInt.parse(fraction.padRight(xpiDecimals, '0'));
}

/// Exact, ungrouped decimal XPI for editing and transport.
String atomsToXpi(BigInt atoms) {
  if (atoms.isNegative) throw ArgumentError.value(atoms, 'atoms', 'negative');
  final whole = atoms ~/ atomsPerXpi;
  final fraction = (atoms % atomsPerXpi)
      .toString()
      .padLeft(xpiDecimals, '0')
      .replaceFirst(RegExp(r'0+$'), '');
  return fraction.isEmpty ? '$whole' : '$whole.$fraction';
}

/// Display text with [fractionDigits] decimals (default [xpiDisplayDecimals]),
/// rounded half away from zero. For display only; never parse it back.
String formatXpi(BigInt atoms, {int fractionDigits = xpiDisplayDecimals}) {
  if (fractionDigits < 0 || fractionDigits > xpiDecimals) {
    throw ArgumentError.value(fractionDigits, 'fractionDigits');
  }
  final negative = atoms.isNegative;
  final step = BigInt.from(10).pow(xpiDecimals - fractionDigits);
  final rounded = (atoms.abs() + step ~/ BigInt.two) ~/ step;
  final scale = BigInt.from(10).pow(fractionDigits);
  final whole = rounded ~/ scale;
  final fraction = (rounded % scale).toString().padLeft(fractionDigits, '0');
  return '${negative ? '-' : ''}$whole${fractionDigits == 0 ? '' : '.$fraction'}';
}
