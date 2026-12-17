import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart' show staticInvocationCu;
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList([
  for (var i = 0; i < s.length; i += 2)
    int.parse(s.substring(i, i + 2), radix: 16),
]);

void main() {
  group(
    'SHRINCS in CHECKDATASIG(VERIFY) / CHECKDATAMULTISIG(VERIFY) and SHA3_256 static cost',
    () {
      // The same scripts and charges as the TypeScript and Python estimators
      // (tools/lotus-compiler/test/shrincs.test.mjs).
      final cases = <(String, List<int>, int)>[
        // Constant algorithm 7 and a 5,777-byte signature: the stateless price.
        ('54bd', [5777, 32, 48], 2 + 2 + 8000 + 1),
        // Constant algorithm 8: stateful at the most levels, 255.
        ('55bd', [5777, 32, 48], 2 + 2 + 800 + 2 * 255 + 1),
        ('54c64e', [4615, 32, 48], 3 + 2 + 800 + 2 * 255 + 1 + 2),
        ('54bd', [548, 0, 48], 2 + 2 + 800 + 2),
        // Witness algorithm: falls back to CHECKDATASIG's unknown-alg price.
        ('bd', [5777, 32, 48, 16], 1 + 49400),
        ('c64e', [5777, 32, 48, 16], 2 + 41000 + 2),
        // Unknown sizes with constant algorithm 7: every bound at 8,192.
        ('54bd', [], 2 + 2 + 8000 + 40),
        ('56c64e', [5777, 8192, 48], 3 + 2 + 8000 + 40 + 2),
        ('54bd9c', [789, 32, 48], 3 + 2 + 800 + 2 * 16 + 1 + 3),
        // CHECKDATAMULTISIG 2-of-3 with algorithm 8: 2 * stateful max sig bound.
        (
          '4f5055fd',
          [1, 789, 548, 32, 48, 48, 48],
          4 + 2 + 2 + 2 + 2 * (800 + 2 * 16 + 1),
        ),
        // SHA3_256 (0x84): 3 + 16/KiB, same as KECCAK256 (0xb7).
        ('84', [8192], 1 + 3 + 128),
        ('84', [1], 1 + 3 + 1),
      ];
      for (final (script, sizes, expected) in cases) {
        test('$script $sizes', () {
          expect(
            staticInvocationCu(_hex(script), sizes, 1, 1),
            BigInt.from(expected),
          );
        });
      }
    },
  );
}
