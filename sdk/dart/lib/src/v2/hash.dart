/// Lotus V2 tagged hashes and commitment trees (P02), matching the daemon's
/// `src/lotus_v2/tagged_hash.cpp` and `commitment.cpp`.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'blake3.dart';
import 'bytes.dart';

/// Hash-domain tags, as the node's `src/lotus_v2/tagged_hash.cpp` names
/// them. `H_name(x) = BLAKE3(ASCII(tag) || 00 || x)`.
abstract final class V2Tag {
  static const _prefix = 'Lotus/';
  static const branch = '${_prefix}branch';
  static const inputCore = '${_prefix}inputcore';
  static const inputFull = '${_prefix}inputfull';
  static const ownInput = '${_prefix}owninput';
  static const sighash = '${_prefix}sighash';
  static const output = '${_prefix}output';
  static const coinEntry = '${_prefix}coinentry';
  static const merkleIndex = '${_prefix}merkleidx';
  static const txid = '${_prefix}txid';
  static const txhash = '${_prefix}txhash';
  static const state = '${_prefix}state';
  static const contractState = '${_prefix}contractstate';
}

/// The node's commitment domain. It is the only one: every network hashes
/// with the [V2Tag] tags.
enum LotusCommitmentDomain {
  reset;

  Uint8List hash(String tag, List<int> payload) {
    if (!tag.startsWith(V2Tag._prefix)) {
      throw ArgumentError.value(tag, 'tag', 'Expected a Lotus commitment tag');
    }
    return taggedHash(tag, payload);
  }
}

Uint8List taggedHash(String tag, List<int> payload) =>
    blake3([...ascii.encode(tag), 0, ...payload]);

/// The contract state commitment STATEHASH computes and an output's
/// `state_root` carries: `H_contractstate(CS(k) || Bytes(item_1) || ... ||
/// Bytes(item_k))`, every item framed by its CompactSize length (the node's
/// `ContractStateHash`, `src/lotus_v2/tagged_hash.cpp`). At most 64 items.
Uint8List stateHash(List<List<int>> items) {
  if (items.length > 64) {
    throw ArgumentError.value(items.length, 'items', 'At most 64 items');
  }
  final w = V2Writer()..compactSize(items.length);
  for (final item in items) {
    w.bytes(item);
  }
  return taggedHash(V2Tag.contractState, w.toBytes());
}

/// `Leaf(script) = H_branch(00 || Bytes(script))`.
Uint8List branchLeaf(
  List<int> script, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) {
  final w = V2Writer()
    ..u8(0)
    ..bytes(script);
  return commitments.hash(V2Tag.branch, w.toBytes());
}

bool _lessLittleEndian(List<int> a, List<int> b) {
  for (var i = 31; i >= 0; i--) {
    if (a[i] != b[i]) return a[i] < b[i];
  }
  return false;
}

/// Unordered branch node: children sorted as little-endian integers.
Uint8List branchNode(
  List<int> a,
  List<int> b, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) {
  final aLow = _lessLittleEndian(a, b);
  final low = aLow ? a : b;
  final high = aLow ? b : a;
  return commitments.hash(V2Tag.branch, [1, ...low, ...high]);
}

/// Folds bottom-up [siblings] onto [leaf].
Uint8List branchProofRoot(
  List<int> leaf,
  List<List<int>> siblings, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) {
  var root = Uint8List.fromList(leaf);
  for (final s in siblings) {
    root = branchNode(root, s, commitments: commitments);
  }
  return root;
}

Uint8List _indexedNode(
  int layer,
  List<int> left,
  List<int> right,
  LotusCommitmentDomain commitments,
) => commitments.hash(V2Tag.merkleIndex, [
  1,
  layer & 255,
  (layer >> 8) & 255,
  ...left,
  ...right,
]);

/// `IndexedTreeRoot`: bottom-up, odd levels padded with 32 zero bytes,
/// empty tree `H_merkleidx(02)`, one leaf is its own root.
Uint8List indexedTreeRoot(
  List<List<int>> leaves, {
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
}) {
  if (leaves.isEmpty) return commitments.hash(V2Tag.merkleIndex, [2]);
  var level = leaves.map(Uint8List.fromList).toList();
  var layer = 0;
  while (level.length > 1) {
    if (level.length.isOdd) level.add(Uint8List(32));
    level = [
      for (var i = 0; i < level.length; i += 2)
        _indexedNode(layer, level[i], level[i + 1], commitments),
    ];
    layer++;
  }
  return level.single;
}
