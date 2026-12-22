import 'package:lotus_dart/v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeNetwork, decodeLotusPaymentCodeAddress;
import 'package:vase/config/constants.dart' as constants;

/// Formats a long Lotus payment code or address on a single line with a middle
/// ellipsis (`head…tail`), e.g. `txpi1zaks6wy92…5kgvk9c9l`, so long codes
/// never wrap or clip vertically.
String formatMiddleEllipsis(String value, {int head = 14, int tail = 10}) {
  final trimmed = value.trim();
  if (trimmed.length <= head + tail + 1) return trimmed;
  return '${trimmed.substring(0, head)}…${trimmed.substring(trimmed.length - tail)}';
}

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
ParsedPayment parsePayment(String text, {V2Network? network}) {
  network ??= constants.activeNetwork;
  final trimmed = text.trim();
  final lower = trimmed.toLowerCase();
  if (lower.startsWith('xpi1') ||
      lower.startsWith('txpi1') ||
      lower.startsWith('rxpi1')) {
    try {
      decodeLotusPaymentCodeAddress(
        LotusPaymentCodeNetwork.forNetwork(network),
        trimmed,
      );
      return ParsedPayment(trimmed, BigInt.zero);
    } on FormatException {
      // Fall through to ordinary V2 address / payment URI parsing.
    } on UnsupportedError {
      // No payment codes without a configured genesis; parse an address.
    }
  }
  final request = parseV2PaymentUri(text, network: network);
  return ParsedPayment(request.address.encode(), request.amount ?? BigInt.zero);
}

/// The recipient for a send, or a [V2AddressException].
V2Address parseRecipient(String address, {V2Network? network}) =>
    V2Address.decode(
      address.trim(),
      network: network ?? constants.activeNetwork,
    );

/// OS intent entry point. A handoff must use `lotus:` or a canonical Universal
/// Link (`https://xpi.cash/s?...`, `https://xpi.cash/send?...`, or
/// `https://wallet.lotus.net/send?...`) and supply a payable amount. A scanner
/// or clipboard can still supply an amount-free address.
ParsedPayment parseLotusAppLink(String link, {V2Network? network}) {
  final trimmed = link.trim();
  final lower = trimmed.toLowerCase();
  if (trimmed.length > 2048) {
    throw const FormatException('Expected a Lotus payment link');
  }
  final ParsedPayment payment;
  if (lower.startsWith('${constants.unifiedWalletOrigin}/send?') ||
      lower.startsWith('${constants.shortUniversalLinkOrigin}/s?') ||
      lower.startsWith('${constants.shortUniversalLinkOrigin}/send?')) {
    final uri = Uri.tryParse(trimmed);
    if (uri == null) {
      throw const FormatException('Expected a Lotus payment link');
    }
    final embedded = uri.queryParameters['uri']?.trim();
    if (embedded != null && embedded.isNotEmpty) {
      payment = parsePayment(embedded, network: network);
    } else {
      final to = (uri.queryParameters['to'] ?? '').trim();
      final addr = (uri.queryParameters['address'] ?? '').trim();
      if (to.isNotEmpty && addr.isNotEmpty && to != addr) {
        throw const FormatException('Conflicting to and address parameters');
      }
      final address = to.isNotEmpty ? to : addr;
      final amount = uri.queryParameters['amount']?.trim();
      if (address.isEmpty || amount == null || amount.isEmpty) {
        throw const FormatException('Payment link has no amount');
      }
      payment = parsePayment('lotus:$address?amount=$amount', network: network);
    }
  } else if (lower.startsWith('lotus:')) {
    payment = parsePayment(trimmed, network: network);
  } else {
    throw const FormatException('Expected a Lotus payment link');
  }
  if (payment.amount == BigInt.zero) {
    throw const FormatException('Payment link has no amount');
  }
  return payment;
}

/// The message for a link or address that is valid only on the other public
/// network, or null when it is not. Never switches networks.
String? otherNetworkMessage(String text) {
  final other = switch (constants.activeNetwork) {
    V2Network.mainnet => V2Network.testnet,
    V2Network.testnet => V2Network.mainnet,
    V2Network.regtest => null,
  };
  if (other == null) return null;
  for (final parse in [parseLotusAppLink, parsePayment]) {
    try {
      parse(text, network: other);
      return 'This link is for ${constants.walletNetworkName(other)}. '
          'Switch networks in Settings > Network & Server to open it.';
    } on Exception {
      // Not valid on the other network by this rule; try the next.
    }
  }
  return null;
}
