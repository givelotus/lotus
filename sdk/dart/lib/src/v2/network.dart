/// Lotus V2 networks: address prefix, address checksum constant and ChainID.
library;

import 'dart:typed_data';

import 'package:hex/hex.dart';

import 'hash.dart';
import 'node_hash_order.dart';
import 'public_testnet.dart';
import 'regtest.g.dart';

/// The address network, chain identity and commitment domain for offline
/// wallet construction. A connected wallet must verify its node separately.
final class LotusWalletProfile {
  final V2Network network;
  final LotusCommitmentDomain commitments;
  final String? _chainIdHex;

  const LotusWalletProfile.commissioned(this.network)
    : commitments = LotusCommitmentDomain.commissioned,
      _chainIdHex = null;

  LotusWalletProfile.explicit({
    required this.network,
    required List<int> chainId,
    required this.commitments,
  }) : _chainIdHex = _encodeChainId(chainId);

  Uint8List get chainId {
    final hex = _chainIdHex;
    return hex == null ? network.chainId : Uint8List.fromList(HEX.decode(hex));
  }

  static String _encodeChainId(List<int> chainId) {
    if (chainId.length != 32 || chainId.any((byte) => byte < 0 || byte > 255)) {
      throw ArgumentError('ChainID must be 32 bytes');
    }
    return HEX.encode(chainId);
  }
}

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

  LotusNodeHashOrder get _transactionIdOrder => switch (this) {
    testnet =>
      publicTestnetRpcReversesHashes
          ? LotusNodeHashOrder.reverseDigest
          : LotusNodeHashOrder.digest,
    regtest => LotusNodeHashOrder.reverseDigest,
    mainnet => throw UnsupportedError(
      'No admitted transaction ID profile for $name',
    ),
  };

  /// Transaction ID rendered according to the selected network's profile.
  String transactionIdHex(List<int> wireOrder) =>
      _transactionIdOrder.formatDigest(wireOrder);

  /// Decode the network's displayed ID back to the 32 transaction wire bytes.
  Uint8List transactionIdFromHex(String displayed) =>
      _transactionIdOrder.parseDigest(displayed);

  /// Checks network identity only. Private instances also require a checkpoint.
  bool matchesNetwork({
    required String? rpcGenesis,
    required String? chronikGenesis,
    required String? rpcDomain,
    required String? chronikDomain,
    required String? caip2,
  }) => switch (this) {
    regtest =>
      rpcGenesis ==
              LotusNodeHashOrder.reverseDigest.formatDigest(
                HEX.decode(regtestGenesisChronik),
              ) &&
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
