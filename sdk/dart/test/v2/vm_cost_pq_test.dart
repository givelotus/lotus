import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart' show staticInvocationCu;
import 'package:test/test.dart';

Uint8List _push16(int value) {
  final out = Uint8List(17);
  out[0] = 16;
  var v = BigInt.from(value);
  if (v.isNegative) v += BigInt.one << 128;
  for (var i = 0; i < 16; i++) {
    out[1 + i] = (v & BigInt.from(0xff)).toInt();
    v >>= 8;
  }
  return out;
}

Uint8List _concat(List<List<int>> parts) {
  final len = parts.fold<int>(0, (a, b) => a + b.length);
  final out = Uint8List(len);
  var offset = 0;
  for (final p in parts) {
    out.setAll(offset, p);
    offset += p.length;
  }
  return out;
}

void main() {
  group('Part A PQ static cost estimation (WOTS_PK 0xb5, TWEAK_MERKLE 0xb6)', () {
    test(
      'WOTS_PK exact static pricing for BIP 363 WOTS+C, WOTS-TW, and plain WOTS',
      () {
        // BIP 363 WOTS+C (params=123048): 18B script + 2 (PUSH_16) + 504 (WOTS_PK) = 524
        expect(
          staticInvocationCu(
            _concat([
              _push16(123048),
              [0xb5],
            ]),
            [514, 32, 16, 22],
            1,
            1,
          ),
          BigInt.from(524),
        );
        // BIP 363 WOTS-TW (params=136): 18B script + 2 + 1074 = 1094
        expect(
          staticInvocationCu(
            _concat([
              _push16(136),
              [0xb5],
            ]),
            [560, 16, 16, 22],
            1,
            1,
          ),
          BigInt.from(1094),
        );
        // Plain 256-bit WOTS (params=76): 18B script + 2 + 2082 = 2102
        expect(
          staticInvocationCu(
            _concat([
              _push16(76),
              [0xb5],
            ]),
            [2144, 32, 0, 0],
            1,
            1,
          ),
          BigInt.from(2102),
        );
      },
    );

    test(
      'WOTS_PK fallback on dynamic or invalid params (including skipped IF arm)',
      () {
        // Dynamic params on stack -> 1B script + 17380 = 17381
        expect(
          staticInvocationCu(
            Uint8List.fromList([0xb5]),
            [514, 32, 16, 22, 16],
            1,
            1,
          ),
          BigInt.from(17381),
        );
        // Invalid constant (hash_alg=2) inside unexecuted IF arm must not underflow
        final badIf = _concat([
          [0x00, 0x61],
          _push16(2),
          [0xb5, 0x64],
        ]);
        final cu = staticInvocationCu(badIf, [514, 32, 16, 22], 1, 1);
        expect(cu, greaterThanOrEqualTo(BigInt.from(17380)));
        // Valid constant in Unknown state still uses exact 504 cu
        final unknownThenWots = _concat([
          [0x79],
          _push16(123048),
          [0xb5],
        ]);
        // Stack underflow on DROP -> Unknown state; PUSH_16 (worst) + WOTS_PK (504)
        final unknownCu = staticInvocationCu(unknownThenWots, [], 1, 1);
        expect(unknownCu, lessThan(BigInt.from(2000)));
      },
    );

    test(
      'TWEAK_MERKLE exact static pricing for FXMSS, XMSS, FORS, and fallback',
      () {
        // FXMSS 1-step (params=0 via OP_0): 2B script + 2 (OP_0) + 5 = 9
        expect(
          staticInvocationCu(
            Uint8List.fromList([0x00, 0xb6]),
            [16, 16, 16, 22],
            1,
            1,
          ),
          BigInt.from(9),
        );
        // FXMSS 255-step: 2B + 2 + 513 = 517
        expect(
          staticInvocationCu(
            Uint8List.fromList([0x00, 0xb6]),
            [16, 255 * 16, 16, 22],
            1,
            1,
          ),
          BigInt.from(517),
        );
        // XMSS 9-step (params=8 via OP_8 = 0x55): 2B + 2 + 21 = 25
        expect(
          staticInvocationCu(
            Uint8List.fromList([0x55, 0xb6]),
            [16, 9 * 16, 16, 22],
            1,
            1,
          ),
          BigInt.from(25),
        );
        // FORS 13-step + hash_leaf=1 (params=24 via PUSH_16): 18B + 2 + 31 = 51
        expect(
          staticInvocationCu(
            _concat([
              _push16(24),
              [0xb6],
            ]),
            [16, 13 * 16, 16, 22],
            1,
            1,
          ),
          BigInt.from(51),
        );
        // Dynamic/invalid params at MAX_ELEMENT_BYTES -> 1B + 1027 = 1028
        expect(
          staticInvocationCu(
            Uint8List.fromList([0xb6]),
            [16, 8192, 16, 22, 16],
            1,
            1,
          ),
          BigInt.from(1028),
        );
      },
    );
  });
}
