/// Lotus V2 money units.
///
/// The owner approved 1 XPI = 10^9 atoms (9 decimals). The calibration lane is
/// still updating the specification; [xpiDecimals] is the only place this
/// SDK, and the Vase wallet, take the decimal count from. Change it here if the
/// final specification differs.
library;

/// Atom decimals per XPI. The single source of truth for V2 amounts.
const int xpiDecimals = 9;

/// Default number of decimals shown in balances. Entry and transport always
/// use all [xpiDecimals] decimals.
const int xpiDisplayDecimals = 2;

/// 10^[xpiDecimals].
final BigInt atomsPerXpi = BigInt.from(10).pow(xpiDecimals);
