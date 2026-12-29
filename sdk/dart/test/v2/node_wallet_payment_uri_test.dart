import 'dart:convert';
import 'dart:io';

import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

/// The node wallet (wallets/node-pwa) writes these requests; Vase must read
/// the address and the amount from both the link and the QR code.
void main() {
  test('payment requests from the node wallet are readable', () {
    final file = File('../../wallets/node-pwa/test/fixtures/payment_uris.json');
    final vectors = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
    for (final row in vectors['requests'] as List<dynamic>) {
      final vector = row as Map<String, dynamic>;
      final request = vector['request'] as Map<String, dynamic>;
      final atoms = vector['atoms'] as String?;
      for (final text in [vector['uri'], vector['qr']]) {
        final parsed = parseV2PaymentUri(
          text as String,
          network: V2Network.mainnet,
        );
        expect(parsed.address.encode(), request['address']);
        expect(parsed.amount, atoms == null ? isNull : BigInt.parse(atoms));
      }
    }
  });
}
