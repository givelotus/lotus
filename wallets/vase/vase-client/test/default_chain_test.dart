// A wallet opened on the default build's client (public mainnet) commits to
// branch roots under the node's tags: lotusd src/lotus_v2/tagged_hash.cpp
// names the branch domain "Lotus/branch" on every network.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as config;
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

void main() {
  test('the default wallet derives branch roots with the node tags', () async {
    const seed =
        'abandon abandon abandon abandon abandon abandon abandon '
        'abandon abandon abandon abandon about';
    expect(config.activeNetwork, V2Network.mainnet);
    final chronik = config.configuredChronik()!;
    addTearDown(chronik.close);
    expect(chronik.publicNetwork, V2Network.mainnet);
    final keys = await Keys.construct(seed);
    final wallet = Wallet(keys, chronik: chronik);

    for (final key in wallet.keys.keys) {
      final program = keyHashProgram(key.key.keyHash);
      final nodeRoot = taggedHash('Lotus/branch', [
        0,
        program.length,
        ...program,
      ]);
      expect(key.branchRootHex, HEX.encode(nodeRoot), reason: '$key');
      expect(
        HEX.encode(key.address.branchRoot),
        HEX.encode(nodeRoot),
        reason: '$key address',
      );
    }
    expect(ascii.encode(V2Tag.branch), ascii.encode('Lotus/branch'));
  });
}
