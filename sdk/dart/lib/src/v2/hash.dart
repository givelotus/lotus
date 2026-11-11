/// Lotus V2 tagged hashes and commitment trees (P02), matching the daemon's
/// `src/lotus_v2/tagged_hash.cpp` and `commitment.cpp`.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'blake3.dart';
import 'bytes.dart';

/// Hash-domain tags. `H_name(x) = BLAKE3(ASCII(tag) || 00 || x)`.
abstract final class V2Tag {
  static const branch = 'Lotus/v2/branch';
  static const inputCore = 'Lotus/v2/inputcore';
  static const inputFull = 'Lotus/v2/inputfull';
  static const ownInput = 'Lotus/v2/owninput';
  static const sighash = 'Lotus/v2/sighash';
  static const output = 'Lotus/v2/output';
  static const coinEntry = 'Lotus/v2/coinentry';
  static const merkleIndex = 'Lotus/v2/merkleidx';
  static const txid = 'Lotus/v2/txid';
  static const txhash = 'Lotus/v2/txhash';
}

Uint8List taggedHash(String tag, List<int> payload) =>
    blake3([...ascii.encode(tag), 0, ...payload]);

/// `Leaf(script) = H_branch(00 || Bytes(script))`.
Uint8List branchLeaf(List<int> script) {
  final w = V2Writer()
    ..u8(0)
    ..bytes(script);
  return taggedHash(V2Tag.branch, w.toBytes());
}

bool _lessLittleEndian(List<int> a, List<int> b) {
  for (var i = 31; i >= 0; i--) {
    if (a[i] != b[i]) return a[i] < b[i];
  }
  return false;
}

/// Unordered branch node: children sorted as little-endian integers.
Uint8List branchNode(List<int> a, List<int> b) {
  final aLow = _lessLittleEndian(a, b);
  final low = aLow ? a : b;
  final high = aLow ? b : a;
  return taggedHash(V2Tag.branch, [1, ...low, ...high]);
}

/// Folds bottom-up [siblings] onto [leaf].
Uint8List branchProofRoot(List<int> leaf, List<List<int>> siblings) {
  var root = Uint8List.fromList(leaf);
  for (final s in siblings) {
    root = branchNode(root, s);
  }
  return root;
}

Uint8List _indexedNode(int layer, List<int> left, List<int> right) =>
    taggedHash(V2Tag.merkleIndex, [
      1,
      layer & 255,
      (layer >> 8) & 255,
      ...left,
      ...right,
    ]);

/// `IndexedTreeRoot`: bottom-up, odd levels padded with 32 zero bytes,
/// empty tree `H_merkleidx(02)`, one leaf is its own root.
Uint8List indexedTreeRoot(List<List<int>> leaves) {
  if (leaves.isEmpty) return taggedHash(V2Tag.merkleIndex, [2]);
  var level = leaves.map(Uint8List.fromList).toList();
  var layer = 0;
  while (level.length > 1) {
    if (level.length.isOdd) level.add(Uint8List(32));
    level = [
      for (var i = 0; i < level.length; i += 2)
        _indexedNode(layer, level[i], level[i + 1]),
    ];
    layer++;
  }
  return level.single;
}
