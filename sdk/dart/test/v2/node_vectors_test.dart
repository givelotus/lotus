// The default API against vectors the node itself checks: the tagged hash
// cases of lotusd src/test/lotus_tagged_hash_tests.cpp and the transaction
// vectors of src/test/data/fee_vectors.json (a byte-identical copy lives at
// tools/lotus-v2-reference/vectors/fee_vectors.json).
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList(HEX.decode(s));
String _h(List<int> b) => HEX.encode(b);

Uint8List _secret(int n) => Uint8List(32)..[31] = n;

void main() {
  final fixture =
      jsonDecode(
            File(
              '../../tools/lotus-v2-reference/vectors/fee_vectors.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final chainId = _hex(fixture['profile']['chain_id'] as String);
  final vectors = (fixture['vectors'] as List).cast<Map<String, dynamic>>();

  test('hash tags are the node tags', () {
    expect(V2Tag.branch, 'Lotus/branch');
    expect(V2Tag.inputCore, 'Lotus/inputcore');
    expect(V2Tag.inputFull, 'Lotus/inputfull');
    expect(V2Tag.ownInput, 'Lotus/owninput');
    expect(V2Tag.sighash, 'Lotus/sighash');
    expect(V2Tag.output, 'Lotus/output');
    expect(V2Tag.coinEntry, 'Lotus/coinentry');
    expect(V2Tag.merkleIndex, 'Lotus/merkleidx');
    expect(V2Tag.txid, 'Lotus/txid');
    expect(V2Tag.txhash, 'Lotus/txhash');
    // lotus_tagged_hash_tests.cpp: TaggedHash(Output, "abc").
    expect(
      _h(taggedHash(V2Tag.output, ascii.encode('abc'))),
      '408fd9036f47a6df86f6b81c909c5e1dd15fb68b401e179ae281fd2234c88b3e',
    );
  });

  test('the default keyhash branch root of key 1 is the node root', () {
    final vector = vectors.firstWhere(
      (v) => v['name'] == 'keyhash-payment-1in-2out',
    );
    final coin = V2Output.decode(
      _hex((vector['spent_coins'] as List).single['coin_output_hex']),
    );
    final key = V2KeyPair.fromSecret(_secret(1));
    expect(_h(key.branchRoot), _h(coin.branches.single));
    expect(
      _h(key.address(V2Network.testnet).branchRoot),
      _h(coin.branches.single),
    );
  });

  for (final vector in vectors) {
    test('default txid, leaves and signatures: ${vector['name']}', () {
      final tx = V2Transaction.decode(_hex(vector['transaction_hex']));
      expect(_h(tx.identities(chainId).txid), vector['txid']);

      final spent = (vector['spent_coins'] as List)
          .cast<Map<String, dynamic>>();
      final coins = <V2Output?>[
        for (final c in spent)
          c['kind'] == 'v2'
              ? V2Output.decode(_hex(c['coin_output_hex']))
              : null,
      ];
      for (var i = 0; i < tx.inputs.length; i++) {
        final input = tx.inputs[i];
        final coin = coins[i];
        if (spent[i]['kind'] == 'mint') {
          expect(
            _h(input.witnesses.single.leaf),
            spent[i]['token_id'],
            reason: 'input $i token id',
          );
          continue;
        }
        if (coin == null) continue;
        final witness = input.witnesses.first;
        expect(
          _h(branchProofRoot(witness.leaf, witness.siblings)),
          _h(coin.branches.single),
          reason: 'input $i branch root',
        );
      }
    });
  }

  test(
    'default signature messages reproduce the node-signed keyhash spends',
    () {
      var checked = 0;
      for (final vector in vectors.where((v) => v['template'] == 'keyhash')) {
        final tx = V2Transaction.decode(_hex(vector['transaction_hex']));
        final coins = [
          for (final c in (vector['spent_coins'] as List))
            V2Output.decode(_hex(c['coin_output_hex'])),
        ];
        for (var i = 0; i < tx.inputs.length; i++) {
          final witness = tx.inputs[i].witnesses.single;
          final signature = witness.arguments.first;
          if (signature.length != 64) continue;
          final xOnly = witness.arguments.last;
          final key = [
            for (var n = 1; n <= 4; n++) V2KeyPair.fromSecret(_secret(n)),
          ].firstWhere((k) => _h(k.xOnlyPublicKey) == _h(xOnly));
          final message = v2SignatureMessage(
            tx: tx,
            chainId: chainId,
            coins: coins,
            inputIndex: i,
            witnessIndex: 0,
          );
          expect(
            _h(key.sign(message, auxRand: Uint8List(32))),
            _h(signature),
            reason: '${vector['name']} input $i',
          );
          checked++;
        }
      }
      expect(checked, greaterThan(0));
    },
  );
}
