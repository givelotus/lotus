import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/src/v2/transfer_rules.dart';
import 'package:lotus_dart/src/v2/vm_cost.dart';
import 'package:test/test.dart';

void main() {
  // `wallets/vase-web/tests/contract-call-multi-input.test.js` builds and reads
  // the same transactions.
  test('a signed upgrade proves the next transfer rules of a token', () {
    final vector =
        jsonDecode(
              File(
                'test/fixtures/v2/transfer_rules_upgrade.json',
              ).readAsStringSync(),
            )
            as Map<String, Object?>;
    final [tokenId, newRules, oldRules, upgrade, transfer] = [
      for (final key in const [
        ...['tokenId', 'newRules', 'oldRules', 'upgrade', 'transfer'],
      ])
        vector[key]! as String,
    ];
    String? read(String wire, String token, String rules) =>
        rulesReplacedBy(Uint8List.fromList(HEX.decode(wire)), token, rules);
    expect(read(upgrade, tokenId, newRules), oldRules);
    expect(read(transfer, tokenId, newRules), isNull);
    expect(read(upgrade, newRules, newRules), isNull);
    expect(read(upgrade, tokenId, tokenId), isNull);
  });

  test(
    'only a script that looks at the branches of outputs can demand one',
    () {
      bool reads(List<int> script) =>
          readsOutputBranches(Uint8List.fromList(script));
      expect(reads(const [0xe8]), isTrue);
      expect(reads(const [0x4e, 0x61, 0x69, 0xe4, 0x6a, 0x64]), isTrue);
      expect(reads(const [0x4e, 0x61, 0x51, 0x63, 0xeb, 0x64]), isTrue);
      // A value, and the same bytes as data.
      expect(reads(const [0xe1]), isFalse);
      expect(reads(const [0x02, 0xe8, 0xe4]), isFalse);
    },
  );
}
