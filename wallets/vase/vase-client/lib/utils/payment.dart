import 'package:lotus_dart/v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeNetwork, decodeLotusPaymentCodeAddress;
import 'package:vase/config/constants.dart' as constants;

/// A scanned or pasted payment: the canonical address text and atoms (zero
/// when the request names no amount).
class ParsedPayment {
  ParsedPayment(this.address, this.amount);
  final String address;
  final BigInt amount;
}

/// Parses a Lotus payment URI or bare address for this build's network.
/// Throws [FormatException] or [V2AddressException] on anything else,
/// including V1 `lotus_` addresses and addresses for another network.
ParsedPayment parsePayment(
  String text, {
  V2Network network = constants.v2Network,
}) {
  final trimmed = text.trim();
  final lower = trimmed.toLowerCase();
  final paymentCodeNetwork = network == V2Network.testnet
      ? LotusPaymentCodeNetwork.testnet
      : LotusPaymentCodeNetwork.regtest;
  if (lower.startsWith('xpi1') ||
      lower.startsWith('txpi1') ||
      lower.startsWith('rxpi1')) {
    try {
      decodeLotusPaymentCodeAddress(paymentCodeNetwork, trimmed);
      return ParsedPayment(trimmed, BigInt.zero);
    } on FormatException {
      // Fall through to ordinary V2 address / payment URI parsing.
    }
  }
  final request = parseV2PaymentUri(text, network: network);
  final amount = request.amount;
  if (amount != null && amount < V2FeePolicy.recommended.dustLimit) {
    throw const FormatException('Amount is below the Lotus payment minimum');
  }
  return ParsedPayment(request.address.encode(), amount ?? BigInt.zero);
}

/// The recipient for a send, or a [V2AddressException].
V2Address parseRecipient(
  String address, {
  V2Network network = constants.v2Network,
}) => V2Address.decode(address.trim(), network: network);

/// OS intent entry point. A handoff must use `lotus:` and supply a payable
/// amount. A scanner or clipboard can still supply an amount-free address.
ParsedPayment parseLotusAppLink(
  String link, {
  V2Network network = constants.v2Network,
}) {
  if (link.length > 2048 || !link.toLowerCase().startsWith('lotus:')) {
    throw const FormatException('Expected a Lotus payment link');
  }
  final payment = parsePayment(link, network: network);
  if (payment.amount == BigInt.zero) {
    throw const FormatException('Payment link has no amount');
  }
  return payment;
}
