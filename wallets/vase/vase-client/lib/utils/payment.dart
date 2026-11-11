import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;

/// A scanned or pasted payment: the canonical address text and atoms (zero
/// when the request names no amount).
class ParsedPayment {
  ParsedPayment(this.address, this.amount);
  final String address;
  final BigInt amount;
}

/// Parses an `xpi:` URI or bare `xpi1` address for this build's network.
/// Throws [FormatException] or [V2AddressException] on anything else,
/// including V1 `lotus_` addresses and addresses for another network.
ParsedPayment parsePayment(
  String text, {
  V2Network network = constants.v2Network,
}) {
  final request = parseV2PaymentUri(text, network: network);
  return ParsedPayment(request.address.encode(), request.amount ?? BigInt.zero);
}

/// The recipient for a send, or a [V2AddressException].
V2Address parseRecipient(
  String address, {
  V2Network network = constants.v2Network,
}) => V2Address.decode(address.trim(), network: network);
