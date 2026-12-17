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
  test('ENUMERATE charges the count width up to one KiB', () {
    BigInt cost(List<int> stack) =>
        staticInvocationCu(_hex('696a'), stack, 1, 1);
    final full = cost([1024]);
    expect(cost([0]), full - BigInt.one);
    expect(cost([16]), full);
    expect(cost([8192]), full);
    expect(cost([]), full);
  });

  BigInt charge(String hex) => staticInvocationCu(_hex(hex), const [], 1, 1);

  test('success stops scanning before structure checks and charges bytes', () {
    for (final hex in ['5e', 'ff00', '615e6c', '015eff6c']) {
      expect(charge(hex), BigInt.from(hex.length ~/ 2), reason: hex);
    }
    expect(charge('015e'), greaterThan(BigInt.two));
    expect(() => charge('4c00'), returnsNormally);
    expect(() => charge('61' * 64 + '64' * 64), returnsNormally);
  });

  test('rejects invalid framing and excessive nesting before pricing', () {
    for (final hex in [
      '6c5e',
      'ff',
      '02aa',
      '4c',
      '4cfd',
      '4c01aa',
      '4cfd4c00${'00' * 76}',
      '4cfd0120${'00' * 8193}',
      '6969696a6a6a',
      '61' * 65 + '64' * 65,
    ]) {
      expect(() => charge(hex), throwsArgumentError, reason: hex);
    }
  });

  test('wide constant algorithm selectors preserve data multisig counts', () {
    final script = _hex('00614e4e1000000000000000100000000000000000fd644e');
    expect(staticInvocationCu(script, const [], 1, 1), BigInt.from(49516));
  });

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

  test('ROLL (0x7e) charges floor(depth / 32) while PICK (0x7d) does not', () {
    final stack64 = List<int>.filled(64, 1);
    final rollLit = staticInvocationCu(_hex('013f7e'), stack64, 1, 1);
    final pickLit = staticInvocationCu(_hex('013f7d'), stack64, 1, 1);
    expect(rollLit - pickLit, BigInt.from(63 ~/ 32));

    // Dynamic index on 65-item stack (index + 64 items): (64 - 1) ~/ 32 = 1.
    final rollDyn = staticInvocationCu(
      _hex('7e'),
      List<int>.filled(65, 1),
      1,
      1,
    );
    final pickDyn = staticInvocationCu(
      _hex('7d'),
      List<int>.filled(65, 1),
      1,
      1,
    );
    expect(rollDyn - pickDyn, BigInt.from(1));

    // Unknown state / underflow charges MAX_STACK_ITEMS ~/ 32 = 31.
    final rollUnk = staticInvocationCu(_hex('7e'), const [], 1, 1);
    final pickUnk = staticInvocationCu(_hex('7d'), const [], 1, 1);
    expect(rollUnk - pickUnk, BigInt.from(1000 ~/ 32));
  });
}
