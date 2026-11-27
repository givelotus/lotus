/// `xpi:` payment URIs (`docs/lotus-v2/addresses.md`, "URI and QR").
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

/// Parses `xpi:<address>[?amount=<decimal XPI>]` or a bare address.
/// Surrounding whitespace is stripped. The scheme is case-insensitive;
/// parameter names are case-sensitive. Unknown parameters are ignored, as in
/// BIP21, except `req-` parameters, which must be understood.
V2PaymentRequest parseV2PaymentUri(String text, {V2Network? network}) {
  final value = text.trim();
  final colon = value.indexOf(':');
  if (colon < 0) {
    return V2PaymentRequest(V2Address.decode(value, network: network), null);
  }
  if (value.substring(0, colon).toLowerCase() != 'xpi') {
    throw FormatException('Not an xpi: payment URI', value);
  }
  final rest = value.substring(colon + 1);
  final q = rest.indexOf('?');
  final address = V2Address.decode(
    q < 0 ? rest : rest.substring(0, q),
    network: network,
  );
  BigInt? amount;
  if (q >= 0) {
    final seen = <String>{};
    for (final part in rest.substring(q + 1).split('&')) {
      if (part.isEmpty) continue;
      final eq = part.indexOf('=');
      final name = eq < 0 ? part : part.substring(0, eq);
      final raw = eq < 0
          ? ''
          : Uri.decodeQueryComponent(part.substring(eq + 1));
      if (!seen.add(name)) {
        throw FormatException('Repeated URI parameter', name);
      }
      if (name == 'amount') {
        amount = xpiToAtoms(raw);
      } else if (name.startsWith('req-')) {
        throw FormatException('Unsupported required URI parameter', name);
      }
    }
  }
  return V2PaymentRequest(address, amount);
}

/// QR alphanumeric form `XPI:<UPPERCASE>` without an amount; the lowercase URI
/// with `?amount=` otherwise.
String v2PaymentUri(V2Address address, {BigInt? amount}) => amount == null
    ? address.toQrString()
    : 'xpi:${address.encode()}?amount=${atomsToXpi(amount)}';
