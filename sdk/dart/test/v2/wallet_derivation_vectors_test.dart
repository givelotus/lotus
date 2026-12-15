import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/lotus.dart' show HDPrivateKey, NetworkType;
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        deriveLotusPaymentCodeKeys,
        encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

/// Shared with the TypeScript SDK: sdk/fixtures/wallet-derivation.
void main() {
  final fixture =
      jsonDecode(
            File(
              '../fixtures/wallet-derivation/vectors.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final vectors = (fixture['vectors'] as List).cast<Map<String, dynamic>>();
  const networks = {
    'testnet': (V2Network.testnet, LotusPaymentCodeNetwork.testnet),
    'regtest': (V2Network.regtest, LotusPaymentCodeNetwork.regtest),
  };

  test('the shared vectors use the Lotus account path', () {
    expect(fixture['schema'], 'lotus/wallet-derivation-vectors/1');
    expect(fixture['account_path'], lotusAccountPath);
  });

  for (final vector in vectors) {
    test('shared wallet derivation: ${vector['name']}', () {
      final rootHex = vector['root'] as String;
      final master = HDPrivateKey.fromSeed(rootHex, NetworkType.MAIN);
      final masterVector = vector['master'] as Map<String, dynamic>;
      expect(
        master.privateKey.privateKey!.toRadixString(16).padLeft(64, '0'),
        masterVector['private_key'],
      );
      expect(HEX.encode(master.chainCode), masterVector['chain_code']);

      final receive = vector['receive_0'] as Map<String, dynamic>;
      final change = vector['change_0'] as Map<String, dynamic>;
      final first = deriveV2KeysFromRoot(
        master,
        change: false,
        start: 0,
        count: 1,
        accountPath: lotusAccountPath,
      ).single;
      final firstChange = deriveV2KeysFromRoot(
        master,
        change: true,
        start: 0,
        count: 1,
        accountPath: lotusAccountPath,
      ).single;
      expect(HEX.encode(first.xOnlyPublicKey), receive['xonly']);

      final keys = deriveLotusPaymentCodeKeys(
        Uint8List.fromList(HEX.decode(rootHex)),
      );
      final code = vector['payment_code'] as Map<String, dynamic>;
      expect(HEX.encode(keys.code.scanPublicKey), code['scan_xonly']);
      expect(HEX.encode(keys.code.spendPublicKey), code['spend_xonly']);

      for (final MapEntry(key: name, value: (network, codeNetwork))
          in networks.entries) {
        expect(
          first.address(network).encode(),
          (receive['address'] as Map)[name],
        );
        expect(
          firstChange.address(network).encode(),
          (change['address'] as Map)[name],
        );
        expect(
          encodeLotusPaymentCodeAddress(codeNetwork, keys.code),
          (code['address'] as Map)[name],
        );
      }
    });
  }
}
