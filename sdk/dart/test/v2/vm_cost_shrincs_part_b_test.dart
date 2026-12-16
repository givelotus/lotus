import 'dart:typed_data';

import 'package:lotus_dart/src/v2/vm_cost.dart';
import 'package:test/test.dart';

void main() {
  group('Part B SHRINCS (0xfb/0xfc) static cost', () {
    test('pre-activation returns structural cost only (C_account)', () {
      for (final op in [0xfb, 0xfc]) {
        final script = Uint8List.fromList([0x4e, op]);
        final cAccount = staticInvocationCu(script, [548, 32, 0, 48], 1, 1);
        expect(cAccount, equals(BigInt.from(script.length)));
      }
    });

    test('post-activation matches exact §6.2 formula and C_enforce >= C_account', () {
      // mode=1 UXMSS #0 (548 B sig, 32 B msg, 0 B ctx):
      // structural(2) + OP_1(2) + (10 + 2*(254+1) + ceil(5*32/1024)) = 525 cu
      final scriptSf = Uint8List.fromList([0x4e, 0xfb]);
      final cuSf = staticInvocationCu(scriptSf, [548, 32, 0, 48], 1, 1, const {}, true);
      expect(cuSf, equals(BigInt.from(525)));

      // mode=0 UXMSS #0 (548 B < 5777 B): same 525 cu
      final scriptAnySf = Uint8List.fromList([0x00, 0xfb]);
      final cuAnySf = staticInvocationCu(scriptAnySf, [548, 32, 0, 48], 1, 1, const {}, true);
      expect(cuAnySf, equals(BigInt.from(525)));

      // mode=0 stateless (5777 B): structural(2) + OP_0(2) + (5594 + 1) = 5599 cu
      final cuAnySl = staticInvocationCu(scriptAnySf, [5777, 32, 0, 48], 1, 1, const {}, true);
      expect(cuAnySl, equals(BigInt.from(5599)));

      // mode=2 stateless (CHECKSHRINCSVERIFY 0xfc): 5599 cu
      final scriptSl = Uint8List.fromList([0x4f, 0xfc]);
      final cuSl = staticInvocationCu(scriptSl, [5777, 32, 0, 48], 1, 1, const {}, true);
      expect(cuSl, equals(BigInt.from(5599)));
    });
  });
}
