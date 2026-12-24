import 'dart:typed_data';

import 'package:hex/hex.dart';

/// Text byte order for standalone hashes at RPC, REST, Chronik URL, Proto3 JSON,
/// and WebSocket string boundaries.
///
/// Binary forms (Chronik binary Protobuf `bytes`, wire messages, serialized
/// transactions and blocks, keys, signatures, and addresses) always stay raw
/// digest bytes.
enum LotusNodeHashOrder {
  /// Byte-reversed standalone hash text (`"reverse-native"`, `lotusd`
  /// `d77e93ddce`+ default, mainnet, and regtest).
  reversed('reverse-native'),

  /// Raw digest-order standalone hash text (`"native"`, `preview.7`).
  digest('native');

  const LotusNodeHashOrder(this.profileValue);

  /// The `rpc_genesis_byte_order` string in the network profile registry.
  final String profileValue;

  /// Whether standalone hash text reverses the 32 digest bytes.
  bool get reversesBytes => this == reversed;

  static final _hashHex = RegExp(r'^[0-9a-fA-F]{64}$');

  /// Parse a network profile's `rpc_genesis_byte_order` value.
  static LotusNodeHashOrder fromProfile(String rpcGenesisByteOrder) =>
      switch (rpcGenesisByteOrder) {
        'reverse-native' => LotusNodeHashOrder.reversed,
        'native' => LotusNodeHashOrder.digest,
        _ => throw ArgumentError.value(
          rpcGenesisByteOrder,
          'rpcGenesisByteOrder',
          'Expected "reverse-native" or "native"',
        ),
      };

  /// Format a 32-byte raw digest as lowercase standalone hash text.
  String formatDigest(List<int> hash) {
    if (hash.length != 32 || hash.any((byte) => byte < 0 || byte > 255)) {
      throw ArgumentError('Hash must be 32 bytes');
    }
    return HEX.encode(_convert(hash));
  }

  /// Parse 64-hex-digit standalone hash text into 32 raw digest bytes.
  Uint8List parseDigest(String hex) {
    if (!_hashHex.hasMatch(hex)) {
      throw ArgumentError('Hash must be 64 hex digits');
    }
    return Uint8List.fromList(_convert(HEX.decode(hex)));
  }

  /// Format a 64-hex-digit raw digest string into standalone hash text.
  String formatDigestHex(String digestHex) {
    if (!_hashHex.hasMatch(digestHex)) {
      throw ArgumentError('Hash must be 64 hex digits');
    }
    return HEX.encode(_convert(HEX.decode(digestHex)));
  }

  /// Parse a 64-hex-digit standalone hash text string into raw digest hex.
  String parseDigestHex(String textHex) => HEX.encode(parseDigest(textHex));

  List<int> _convert(List<int> bytes) =>
      reversesBytes ? bytes.reversed.toList() : bytes;
}

/// Default standalone hash text order for Lotus nodes (`reverse-native`).
const lotusNodeHashOrder = LotusNodeHashOrder.reversed;

/// Reverse the 32-byte order of a 64-hex-character Lotus transaction ID.
///
/// `browser-connect/1` uses node JSON-RPC / display byte order for `prevTxid`
/// and `txid` on the wire (matching `lotusd` JSON-RPC, Chronik HTTP, block
/// explorers, and dApp APIs). Internal Lotus wire encoding and Chronik
/// protobufs use raw SHA-256d digest byte order.
String reverseTxidHex(String hex) => lotusNodeHashOrder.parseDigestHex(hex);

/// Convert a canonical node JSON-RPC / `browser-connect/1` txid hex string
/// into internal wire/digest byte order (64 lowercase hex characters).
String rpcTxidToWireHex(String rpcTxid) =>
    lotusNodeHashOrder.parseDigestHex(rpcTxid);

/// Convert a canonical node JSON-RPC / `browser-connect/1` txid hex string
/// into internal 32-byte wire/digest bytes.
Uint8List rpcTxidToWireBytes(String rpcTxid) =>
    lotusNodeHashOrder.parseDigest(rpcTxid);

/// Convert an internal wire/digest-order txid hex string into canonical node
/// JSON-RPC / `browser-connect/1` byte order (64 lowercase hex characters).
String wireTxidToRpcHex(String wireTxid) =>
    lotusNodeHashOrder.formatDigestHex(wireTxid);

/// Convert internal 32-byte wire/digest txid bytes into canonical node
/// JSON-RPC / `browser-connect/1` byte order (64 lowercase hex characters).
String wireTxidBytesToRpcHex(List<int> wireTxid) =>
    lotusNodeHashOrder.formatDigest(wireTxid);
