import 'dart:typed_data';

import 'package:hex/hex.dart';

/// Text order for hashes at the node's RPC and core Chronik boundaries. The
/// node writes and reads every hash in digest order on every network.
enum LotusNodeHashOrder {
  digest;

  static final _hashHex = RegExp(r'^[0-9a-fA-F]{64}$');

  String formatDigest(List<int> hash) {
    if (hash.length != 32 || hash.any((byte) => byte < 0 || byte > 255)) {
      throw ArgumentError('Hash must be 32 bytes');
    }
    return HEX.encode(hash);
  }

  Uint8List parseDigest(String hex) {
    if (!_hashHex.hasMatch(hex)) {
      throw ArgumentError('Hash must be 64 hex digits');
    }
    return Uint8List.fromList(HEX.decode(hex));
  }
}

/// Hash order of the reset node's RPC and core Chronik routes.
const lotusNodeHashOrder = LotusNodeHashOrder.digest;
