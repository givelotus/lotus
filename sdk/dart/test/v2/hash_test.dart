import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

void main() {
  test('CompactSize uses the shortest form', () {
    String cs(int n) => HEX.encode((V2Writer()..compactSize(n)).toBytes());
    expect(cs(0), '00');
    expect(cs(252), 'fc');
    expect(cs(253), 'fdfd00');
    expect(cs(0xffff), 'fdffff');
    expect(cs(0x10000), 'fe00000100');
    final r = V2Reader(Uint8List.fromList([0xfd, 0x10, 0x00]));
    expect(() => r.compactSize(), throwsA(isA<V2FormatException>()));
  });

  test('integers are little-endian and range checked', () {
    final w = V2Writer()
      ..u16(0x0102)
      ..u32(0x01020304)
      ..u64(BigInt.parse('0102030405060708', radix: 16));
    expect(
      HEX.encode(w.toBytes()),
      '0201'
      '04030201'
      '0807060504030201',
    );
    expect(() => V2Writer().u64(BigInt.one << 64), throwsArgumentError);
    expect(() => V2Writer().u64(-BigInt.one), throwsArgumentError);
  });

  test('tagged hash is BLAKE3(tag || 00 || payload)', () {
    expect(
      HEX.encode(taggedHash(V2Tag.merkleIndex, [2])),
      HEX.encode(blake3([...'Lotus/merkleidx'.codeUnits, 0, 2])),
    );
  });

  test('indexed tree root shapes', () {
    final a = Uint8List(32)..[0] = 1;
    final b = Uint8List(32)..[0] = 2;
    final c = Uint8List(32)..[0] = 3;
    expect(indexedTreeRoot([]), taggedHash(V2Tag.merkleIndex, [2]));
    expect(indexedTreeRoot([a]), a);
    Uint8List node(int layer, Uint8List l, Uint8List r) =>
        taggedHash(V2Tag.merkleIndex, [1, layer & 255, layer >> 8, ...l, ...r]);
    expect(indexedTreeRoot([a, b]), node(0, a, b));
    expect(
      indexedTreeRoot([a, b, c]),
      node(1, node(0, a, b), node(0, c, Uint8List(32))),
    );
  });

  test('branch node sorts its children as little-endian integers', () {
    final low = Uint8List(32)..[31] = 1;
    final high = Uint8List(32)
      ..[31] = 2
      ..[0] = 0;
    final expected = taggedHash(V2Tag.branch, [1, ...low, ...high]);
    expect(branchNode(low, high), expected);
    expect(branchNode(high, low), expected);
  });

  test('stateHash is the node\'s contract state commitment', () {
    // Each digest was checked against lotusd's STATEHASH: the script
    // `items N(k) STATEHASH PUSH32(digest) EQUAL` succeeds in the node's VM
    // (lotus_v2_vm_cost_runner --bigint), and fails with any other digest.
    // The node frames the count and every item with CompactSize under the
    // Lotus/contractstate tag (ContractStateHash, src/lotus_v2/tagged_hash.cpp).
    List<int> int16(int v) => [v, ...List.filled(15, 0)];
    final vectors = <(List<List<int>>, String)>[
      ([], '96eee33bbe46bf236d8d62e0eed81c6f7695ac95df2071fab56229ff07b548c1'),
      (
        [<int>[]],
        'a21a3e0b769a1ad0436b71d2f44346b83bfaae60742b7271f5c0fbbabeb0206f',
      ),
      (
        [int16(60), int16(10)],
        '013ccc7476ac8ac42625119a20018b0e9a9ee6cddc00cf24dff84196c8ccb2fc',
      ),
      (
        [
          List.filled(300, 0x5c),
          [1],
        ],
        '3ce14e3690c284af48df0e227f0a5ed9f6ad4f2fa728c9fa27085abe5c44ae15',
      ),
    ];
    for (final (items, digest) in vectors) {
      expect(HEX.encode(stateHash(items)), digest);
    }
    // The framing is what separates [ab, c] from [a, bc].
    expect(
      stateHash([
        [0xab],
        [0xcd, 0xef],
      ]),
      isNot(
        stateHash([
          [0xab, 0xcd],
          [0xef],
        ]),
      ),
    );
    expect(() => stateHash(List.filled(65, <int>[])), throwsArgumentError);
  });
}
