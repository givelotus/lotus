import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart' show staticInvocationCu;
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList([
  for (var i = 0; i < s.length; i += 2)
    int.parse(s.substring(i, i + 2), radix: 16),
]);

void main() {
  group('SHRINCS (CHECKDATASIG algorithms 7, 8 and 9) static cost', () {
    // The same scripts and charges as the TypeScript and Python estimators
    // (tools/lotus-compiler/test/shrincs.test.mjs). Operand sizes, bottom to
    // top: signature, message, key.
    final cases = <(String, List<int>, int)>[
      // Algorithm 7 and a 5,777-byte signature: the stateless price.
      ('54bd', [5777, 32, 48], 2 + 2 + 8000 + 1),
      ('56c64e', [5777, 32, 48], 3 + 2 + 8000 + 1 + 2),
      // Algorithm 8: stateful at the most levels, 255.
      ('55bd', [5777, 32, 48], 2 + 2 + 800 + 2 * 255 + 1),
      ('55c64e', [4615, 32, 48], 3 + 2 + 800 + 2 * 255 + 1 + 2),
      ('56bd', [548, 32, 48], 2 + 2 + 800 + 2 + 1),
      // Unknown sizes: the signature bound is 8,192.
      ('54bd', [], 2 + 2 + 8000 + 1),
      // A witness algorithm pays CHECKDATASIG's fallback, above every
      // SHRINCS price.
      ('bd', [5777, 32, 48, 16], 1 + 49400),
      // CHECKDATAMULTISIG 2-of-3 under algorithm 8: the largest of the two
      // signatures, priced twice.
      (
        '4f5055fd',
        [1, 789, 548, 32, 48, 48, 48],
        4 + 2 * 3 + 2 * (800 + 2 * 16 + 1),
      ),
    ];
    for (final (script, sizes, expected) in cases) {
      test('$script $sizes', () {
        expect(
          staticInvocationCu(_hex(script), sizes, 1, 1),
          BigInt.from(expected),
        );
      });
    }
  });
}
