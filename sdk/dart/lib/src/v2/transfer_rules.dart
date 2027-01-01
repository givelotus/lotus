import 'dart:typed_data';

import 'package:hex/hex.dart';

import '../multichain/curve.dart' show verifySchnorrBip340;
import 'blake3.dart';
import 'hash.dart';
import 'transaction.dart';

/// The transfer rules that the transaction [wire] replaces with [rulesHex] for
/// the token, or `null`.
///
/// A coin that leaves its old rules proves nothing: rules may let the coins go,
/// and then the holder moves them under any branch. Only a signature by a key
/// that the old rules name does, over
/// `blake3(token_id || new_rules || num2bin(version, 8))`: the attestation of
/// `UpgradableRules`
/// (`tools/lotus-compiler/std/tokens/upgradable-token-rules.lotus`).
String? rulesReplacedBy(Uint8List wire, String tokenIdHex, String rulesHex) {
  final subject = [...HEX.decode(tokenIdHex), ...HEX.decode(rulesHex)];
  bool signs(Uint8List signature, Uint8List version, Uint8List script) {
    final message = blake3([...subject, ...version.take(8)]);
    for (var i = 0; i + 33 <= script.length; i++) {
      if (script[i] == 0x20 &&
          verifySchnorrBip340(
            signature,
            message,
            script.sublist(i + 1, i + 33),
          )) {
        return true;
      }
    }
    return false;
  }

  for (final input in V2Transaction.decode(wire).inputs) {
    if (input.flags != V2InputFlags.spend) continue;
    for (final witness in input.witnesses) {
      final signatures = witness.arguments.where((arg) => arg.length == 64);
      final versions = witness.arguments.where((arg) => arg.length == 16);
      if (signatures.any(
        (signature) => versions.any(
          (version) => signs(signature, version, witness.script),
        ),
      )) {
        return HEX.encode(branchProofRoot(witness.leaf, witness.siblings));
      }
    }
  }
  return null;
}
