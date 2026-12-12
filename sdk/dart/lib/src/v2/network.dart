/// Lotus V2 networks: address prefix, address checksum constant and ChainID.
library;

import 'dart:typed_data';

import 'package:hex/hex.dart';

import 'public_testnet.dart';
import 'regtest.g.dart';

/// A Lotus V2 network. The ChainID enters every TxID, TxHash and signature
/// message, so a transaction signed for one network is invalid on another.
enum V2Network {
  mainnet('xpi', 0xb70061479e, null),
  testnet('txpi', 0xadda0f1635, publicTestnetChainId),
  regtest(regtestHrp, regtestAddressChecksum, regtestSigningDomain);

  const V2Network(this.hrp, this.checksumConstant, this._chainIdHex);

  /// Address human-readable prefix.
  final String hrp;

  /// 40-bit address checksum constant `K[hrp]`.
  final int checksumConstant;

  final String? _chainIdHex;

  Uint8List get chainId {
    final domain = _chainIdHex;
    if (domain == null) {
      throw UnsupportedError('No admitted signing profile for $name');
    }
    return Uint8List.fromList(HEX.decode(domain));
  }

  /// Native transaction ID as displayed by the selected network's RPC and
  /// explorer. Chronik's protobuf /tx lookup always uses the reversed form.
  String transactionIdHex(List<int> wireOrder) {
    if (wireOrder.length != 32 ||
        wireOrder.any((byte) => byte < 0 || byte > 255)) {
      throw ArgumentError('txid must be 32 bytes');
    }
    return switch (this) {
      testnet => HEX.encode(
        publicTestnetRpcReversesHashes
            ? wireOrder.reversed.toList()
            : wireOrder,
      ),
      regtest => HEX.encode(wireOrder.reversed.toList()),
      mainnet => throw UnsupportedError(
        'No admitted transaction ID profile for $name',
      ),
    };
  }

  /// Decode the network's displayed ID back to the 32 transaction wire bytes.
  Uint8List transactionIdFromHex(String displayed) {
    if (!RegExp(r'^[0-9a-fA-F]{64}$').hasMatch(displayed)) {
      throw ArgumentError('txid must be 64 hex digits');
    }
    final decoded = HEX.decode(displayed);
    return switch (this) {
      testnet => Uint8List.fromList(
        publicTestnetRpcReversesHashes ? decoded.reversed.toList() : decoded,
      ),
      regtest => Uint8List.fromList(decoded.reversed.toList()),
      mainnet => throw UnsupportedError(
        'No admitted transaction ID profile for $name',
      ),
    };
  }

  /// Checks network identity only. Private instances also require a checkpoint.
  bool matchesNetwork({
    required String? rpcGenesis,
    required String? chronikGenesis,
    required String? rpcDomain,
    required String? chronikDomain,
    required String? caip2,
  }) => switch (this) {
    regtest =>
      rpcGenesis == regtestGenesisRpc &&
          chronikGenesis == regtestGenesisChronik &&
          rpcDomain == regtestSigningDomain &&
          chronikDomain == regtestSigningDomain &&
          caip2 == regtestCaip2,
    testnet =>
      rpcGenesis == publicTestnetGenesisRpc &&
          chronikGenesis == publicTestnetGenesis &&
          rpcDomain == publicTestnetChainId &&
          chronikDomain == publicTestnetChainId &&
          caip2 == publicTestnetCaip2,
    mainnet => false,
  };

  static V2Network? fromHrp(String hrp) {
    for (final n in values) {
      if (n.hrp == hrp) return n;
    }
    return null;
  }
}
