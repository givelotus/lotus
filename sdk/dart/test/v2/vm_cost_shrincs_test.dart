import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart' show staticInvocationCu;
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList([
  for (var i = 0; i < s.length; i += 2)
    int.parse(s.substring(i, i + 2), radix: 16),
]);

void main() {
  group('CHECKSHRINCS (fb) and CHECKSHRINCSVERIFY (fc) static cost', () {
    // The same scripts and charges as the TypeScript and Python estimators
    // (tools/lotus-compiler/test/shrincs.test.mjs).
    final cases = <(String, List<int>, int)>[
      // A witness mode and a 5,777-byte signature: the stateless price.
      ('fb', [5777, 32, 0, 48, 16], 1 + 8000 + 1),
      // Constant mode 1: stateful at the most levels, 255.
      ('4efb', [5777, 32, 0, 48], 2 + 2 + 800 + 2 * 255 + 1),
      ('fc4e', [4615, 32, 255, 48, 16], 2 + 800 + 2 * 255 + 2 + 2),
      ('00fb', [548, 0, 0, 48], 2 + 2 + 800 + 2),
      // Unknown sizes: every bound at 8,192, the context counted to 255.
      ('fb', [], 1 + 8000 + 42),
      ('4ffc4e', [5777, 8192, 300, 48], 3 + 2 + 8000 + 42 + 2),
      ('fb9c', [789, 32, 0, 48, 16], 2 + 800 + 2 * 16 + 1 + 3),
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
