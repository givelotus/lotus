/// Lotus V2 networks: address prefix, address checksum constant and ChainID.
library;

import 'dart:typed_data';

import 'package:hex/hex.dart';

/// A Lotus V2 network. The ChainID enters every TxID, TxHash and signature
/// message, so a transaction signed for one network is invalid on another.
enum V2Network {
  mainnet(
    'xpi',
    0xb70061479e,
    '960da6d7e4c6f4fe0b639f08e7c344a2c654610aed4b3377149666406a0d1597',
  ),
  testnet(
    'txpi',
    0xadda0f1635,
    '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
  ),
  regtest(
    'rxpi',
    0x8172b45d63,
    '0000000000000000000000000000000000000000000000000000000000000000',
  );

  const V2Network(this.hrp, this.checksumConstant, this._chainIdHex);

  /// Address human-readable prefix.
  final String hrp;

  /// 40-bit address checksum constant `K[hrp]`.
  final int checksumConstant;

  final String _chainIdHex;

  Uint8List get chainId => Uint8List.fromList(HEX.decode(_chainIdHex));

  static V2Network? fromHrp(String hrp) {
    for (final n in values) {
      if (n.hrp == hrp) return n;
    }
    return null;
  }
}
