// The static charge of every script in the node's vectors, from the Dart
// size pass. The vectors are shared with the compiler's estimators; see
// tools/lotus-compiler/test/node-static-cost/generate.mjs.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart' show staticInvocationCu;
import 'package:test/test.dart';

const _vectors =
    '../../tools/lotus-compiler/test/fixtures/node-static-cost.json';

Uint8List _hex(String h) => Uint8List.fromList([
  for (var i = 0; i < h.length; i += 2)
    int.parse(h.substring(i, i + 2), radix: 16),
]);

void main() {
  final vectors =
      (jsonDecode(File(_vectors).readAsStringSync())
              as Map<String, dynamic>)['vectors']
          as List<dynamic>;

  test('the Dart size pass charges what the node charges', () {
    expect(vectors.length, greaterThan(9000));
    final wrong = <String>[];
    for (final v in vectors.cast<List<dynamic>>()) {
      final script = v[0] as String;
      final sizes = (v[1] as List<dynamic>).cast<int>();
      final charged = staticInvocationCu(
        _hex(script),
        sizes,
        v[2] as int,
        v[3] as int,
      );
      if (charged != BigInt.from(v[4] as int)) {
        wrong.add('$script $sizes ${v[2]}/${v[3]}: $charged, node ${v[4]}');
      }
    }
    expect(wrong, isEmpty);
  });

  test('a product of two 16-byte numbers is 32 bytes wide', () {
    // MUL then LOG, which is charged by the product's width: 22 cu for a
    // 32-byte product, 11 if it were taken for 16 bytes.
    expect(staticInvocationCu(_hex('a0b3'), [16, 16], 1, 1), BigInt.from(22));
  });
}
