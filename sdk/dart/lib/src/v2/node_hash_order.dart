import 'dart:typed_data';

import 'package:hex/hex.dart';

/// Text order for hashes at the node's RPC and core Chronik boundaries.
enum LotusNodeHashOrder {
  reverseDigest,
  digest;

  static final _hashHex = RegExp(r'^[0-9a-fA-F]{64}$');

  String formatDigest(List<int> hash) {
    if (hash.length != 32 || hash.any((byte) => byte < 0 || byte > 255)) {
      throw ArgumentError('Hash must be 32 bytes');
    }
    return HEX.encode(_convert(hash));
  }

  Uint8List parseDigest(String hex) {
    if (!_hashHex.hasMatch(hex)) {
      throw ArgumentError('Hash must be 64 hex digits');
    }
    return Uint8List.fromList(_convert(HEX.decode(hex)));
  }

  List<int> _convert(List<int> bytes) =>
      this == reverseDigest ? bytes.reversed.toList() : bytes;
}

/// Keep this in sync with the RPC and core Chronik routes on the reset node.
const lotusNodeHashOrder = LotusNodeHashOrder.reverseDigest;
