import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeNetwork, encodeLotusPaymentCodeAddress;
import 'package:lotus_dart/v2.dart';
import 'package:vase/services/cloud_backup_service.dart';
import 'package:vase/wallet/keys.dart';

/// A 32-byte root restored in Vase Mobile (Recovery Code, cloud backup) must
/// give the keys Vase Web gives it: sdk/fixtures/wallet-derivation.
void main() {
  final fixture =
      jsonDecode(
            File(
              '../../../sdk/fixtures/wallet-derivation/vectors.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  const networks = {
    'testnet': (V2Network.testnet, LotusPaymentCodeNetwork.testnet),
    'regtest': (V2Network.regtest, LotusPaymentCodeNetwork.regtest),
  };

  for (final vector
      in (fixture['vectors'] as List).cast<Map<String, dynamic>>()) {
    for (final MapEntry(key: name, value: (network, codeNetwork))
        in networks.entries) {
      test('a restored root derives the Vase Web keys: '
          '${vector['name']}, $name', () async {
        final material = CloudBackupService.encodeMasterSeed32(
          Uint8List.fromList(HEX.decode(vector['root'] as String)),
        );
        final keys = await Keys.constructForNetwork(material, '', network);
        final receive = vector['receive_0'] as Map<String, dynamic>;
        final change = vector['change_0'] as Map<String, dynamic>;
        final code = vector['payment_code'] as Map<String, dynamic>;
        expect(
          HEX.encode(keys.receiveKey.key.xOnlyPublicKey),
          receive['xonly'],
        );
        expect(
          keys.receiveKey.address.encode(),
          (receive['address'] as Map)[name],
        );
        expect(
          keys.changeKey(0).address.encode(),
          (change['address'] as Map)[name],
        );
        final paymentCode = keys.paymentCodeKeys!.code;
        expect(HEX.encode(paymentCode.scanPublicKey), code['scan_xonly']);
        expect(HEX.encode(paymentCode.spendPublicKey), code['spend_xonly']);
        expect(
          encodeLotusPaymentCodeAddress(codeNetwork, paymentCode),
          (code['address'] as Map)[name],
        );
      });
    }
  }
}
