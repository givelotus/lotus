/// Payment requests for current Lotus addresses.
library;

import 'address.dart';
import 'network.dart';
import 'units.dart';

class V2PaymentRequest {
  final V2Address address;

  /// Atoms, or null when the URI names no amount.
  final BigInt? amount;
  V2PaymentRequest(this.address, this.amount);
}

final _uriAmount = RegExp(r'^[0-9]{1,13}(?:\.[0-9]{1,6})?$');
final _parameterName = RegExp(r'^[a-zA-Z][a-zA-Z0-9-]*$');

/// Parses a bare address or a BIP-21-style `lotus:` payment URI.
/// The earlier `xpi:` URI is accepted for current Lotus QR interoperability.
/// Optional extension parameters are ignored. Unsupported required parameters,
/// duplicates, authorities, fragments, and noncanonical amounts are rejected.
V2PaymentRequest parseV2PaymentUri(String text, {V2Network? network}) {
  final value = text.trim();
  if (value.length > 2048 || value.contains(RegExp(r'[\x00-\x20\x7f#]'))) {
    throw const FormatException('Invalid Lotus payment request');
  }
  final colon = value.indexOf(':');
  if (colon < 0) {
    return V2PaymentRequest(V2Address.decode(value, network: network), null);
  }
  final scheme = value.substring(0, colon).toLowerCase();
  if (scheme != 'lotus' && scheme != 'xpi') {
    throw const FormatException('Invalid Lotus payment scheme');
  }

  final rest = value.substring(colon + 1);
  final q = rest.indexOf('?');
  final address = V2Address.decode(
    q < 0 ? rest : rest.substring(0, q),
    network: network,
  );
  if (q < 0) return V2PaymentRequest(address, null);

  BigInt? amount;
  final seen = <String>{};
  for (final part in rest.substring(q + 1).split('&')) {
    final eq = part.indexOf('=');
    final name = eq < 0 ? '' : part.substring(0, eq);
    if (!_parameterName.hasMatch(name) || !seen.add(name.toLowerCase())) {
      throw const FormatException('Invalid or repeated payment parameter');
    }
    final raw = part.substring(eq + 1);
    if (name == 'amount') {
      if (!_uriAmount.hasMatch(raw)) {
        throw const FormatException('Expected an exact decimal XPI amount');
      }
      amount = xpiToAtoms(raw);
      if (amount <= BigInt.zero || amount > maxNativePaymentAtoms) {
        throw const FormatException('XPI amount is outside the payment range');
      }
    } else if (name.toLowerCase().startsWith('req-')) {
      throw const FormatException('Unsupported required payment parameter');
    } else {
      try {
        Uri.decodeQueryComponent(raw);
      } on ArgumentError {
        throw const FormatException('Invalid payment parameter encoding');
      }
    }
  }
  return V2PaymentRequest(address, amount);
}

/// Emits the canonical URI used for new payment requests.
String v2PaymentUri(V2Address address, {BigInt? amount}) {
  final destination = 'lotus:${address.encode()}';
  if (amount == null) return destination;
  if (amount <= BigInt.zero || amount > maxNativePaymentAtoms) {
    throw ArgumentError('XPI amount is outside the payment range');
  }
  return '$destination?amount=${atomsToXpi(amount)}';
}
