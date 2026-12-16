/// Lotus network identity, address prefix and checksum.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:hex/hex.dart';

import 'hash.dart';
import 'node_hash_order.dart';
import 'public_testnet.dart';
import 'regtest.g.dart';
import 'signing_profiles.g.dart';

/// Derives the signing identity from the node's exact network name.
Uint8List deriveLotusSigningChainId(String networkName) =>
    taggedHash('Lotus/chain', utf8.encode(networkName));

/// The address network, chain identity and commitment domain for offline
/// wallet construction. A connected wallet must verify its node separately.
final class LotusWalletProfile {
  final V2Network network;
  final LotusCommitmentDomain commitments;
  final String? _chainIdHex;
  final LotusNodeHashOrder? _nodeHashOrder;

  /// The registered chain of [network].
  const LotusWalletProfile(this.network)
    : commitments = LotusCommitmentDomain.reset,
      _chainIdHex = null,
      _nodeHashOrder = null;

  LotusWalletProfile.explicit({
    required this.network,
    required List<int> chainId,
    required this.commitments,
    LotusNodeHashOrder? nodeHashOrder,
  }) : _chainIdHex = _encodeChainId(chainId),
       _nodeHashOrder = nodeHashOrder {
    network._requireSigningProfile();
  }

  Uint8List get chainId {
    final hex = _chainIdHex;
    if (hex != null) return Uint8List.fromList(HEX.decode(hex));
    if (network == V2Network.regtest) {
      return Uint8List.fromList(HEX.decode(regtestSigningDomain));
    }
    return network.chainId;
  }

  /// Standalone hash text byte order for this wallet profile.
  LotusNodeHashOrder get nodeHashOrder =>
      _nodeHashOrder ??
      (network == V2Network.regtest && _chainIdHex == null
          ? LotusNodeHashOrder.fromProfile(regtestRpcGenesisByteOrder)
          : network.nodeHashOrder);

  static String _encodeChainId(List<int> chainId) {
    if (chainId.length != 32 || chainId.any((byte) => byte < 0 || byte > 255)) {
      throw ArgumentError('ChainID must be 32 bytes');
    }
    return HEX.encode(chainId);
  }
}

/// A Lotus network. The ChainID enters every TxID, TxHash and signature
/// message, so a transaction signed for one network is invalid on another.
enum V2Network {
  mainnet(
    'xpi',
    0xb70061479e,
    mainnetSigningNetworkName,
    mainnetSigningChainId,
    mainnetSigningRpcGenesisByteOrder,
  ),
  testnet(
    'txpi',
    0xadda0f1635,
    testnetSigningNetworkName,
    testnetSigningChainId,
    testnetSigningRpcGenesisByteOrder,
  ),
  regtest(
    regtestHrp,
    regtestAddressChecksum,
    regtestSigningNetworkName,
    regtestSigningChainId,
    regtestSigningRpcGenesisByteOrder,
  );

  const V2Network(
    this.hrp,
    this.checksumConstant,
    this.signingNetworkName,
    this._chainIdHex,
    this.rpcGenesisByteOrder,
  );

  /// Address human-readable prefix.
  final String hrp;

  /// 40-bit address checksum constant `K[hrp]`.
  final int checksumConstant;

  final String signingNetworkName;
  final String _chainIdHex;

  /// Standalone hash text byte order (`"reverse-native"` or `"native"`) from
  /// the generated network signing profile.
  final String rpcGenesisByteOrder;

  /// Standalone hash text byte order for this network's RPC and Chronik URLs.
  LotusNodeHashOrder get nodeHashOrder =>
      LotusNodeHashOrder.fromProfile(rpcGenesisByteOrder);

  /// The profile for the named network on current nodes.
  Uint8List get chainId {
    _requireSigningProfile();
    return Uint8List.fromList(HEX.decode(_chainIdHex));
  }

  void _requireSigningProfile() {
    if (this == mainnet) {
      throw UnsupportedError('Lotus mainnet genesis is not configured');
    }
  }

  LotusNodeHashOrder get _transactionIdOrder => switch (this) {
    testnet || regtest => nodeHashOrder,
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

  /// Checks the testnet or commissioned regtest admission profile.
  /// Private instances also require a checkpoint.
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
