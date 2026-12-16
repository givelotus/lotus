import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/lotus.dart' show HDPrivateKey, NetworkType;
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCodeKeys, deriveLotusPaymentCodeKeys;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/recovery_material.dart';

/// One V2 receive or change key. Holds secret material: never log, print or
/// persist it. The seed in secure storage is the only durable copy.
class KeyInfo {
  KeyInfo({
    required this.key,
    required this.keyIndex,
    this.isChange = false,
    V2Network network = constants.v2Network,
    this.commitments = LotusCommitmentDomain.reset,
  }) : address = key.address(network);

  final V2KeyPair key;
  final V2Address address;
  final bool isChange;
  final int keyIndex;
  final LotusCommitmentDomain commitments;

  /// The branch root this key's outputs commit to (what Chronik indexes).
  Uint8List get branchRoot => key.branchRootFor(commitments);
  String get branchRootHex => HEX.encode(branchRoot);

  @override
  String toString() => 'KeyInfo(${address.encode()})';
}

/// Receive keys `accountPath/0/i` then change keys `accountPath/1/i`.
List<KeyInfo> constructChildKeys({
  required HDPrivateKey rootKey,
  required int childKeyCount,
  V2Network network = constants.v2Network,
  LotusCommitmentDomain commitments = LotusCommitmentDomain.reset,
  String accountPath = v2AccountPath,
}) {
  final receive = deriveV2KeysFromRoot(
    rootKey,
    change: false,
    start: 0,
    count: childKeyCount,
    accountPath: accountPath,
  );
  final change = deriveV2KeysFromRoot(
    rootKey,
    change: true,
    start: 0,
    count: childKeyCount,
    accountPath: accountPath,
  );
  return [
    for (var i = 0; i < receive.length; i++)
      KeyInfo(
        key: receive[i],
        keyIndex: i,
        network: network,
        commitments: commitments,
      ),
    for (var i = 0; i < change.length; i++)
      KeyInfo(
        key: change[i],
        keyIndex: childKeyCount + i,
        isChange: true,
        network: network,
        commitments: commitments,
      ),
  ];
}

// Seed stretching (PBKDF2) is slow, so keys are derived in a worker isolate.
Keys _constructKeys(
  (String, String?, V2Network, LotusCommitmentDomain) credentials,
) {
  final (seed, password, network, commitments) = credentials;
  final seedBytes = walletSeedBytes(seed, password ?? '');
  final seedHex = HEX.encode(seedBytes);
  final paymentCodeKeys = deriveLotusPaymentCodeKeys(seedBytes);
  seedBytes.fillRange(0, seedBytes.length, 0);
  final rootKey = HDPrivateKey.fromSeed(seedHex, NetworkType.MAIN);
  return Keys(
    seed,
    password,
    rootKey,
    constructChildKeys(
      rootKey: rootKey,
      childKeyCount: constants.defaultNumberOfChildKeys,
      network: network,
      commitments: commitments,
      accountPath: walletAccountPath(seed),
    ),
    paymentCodeKeys: paymentCodeKeys,
    network: network,
    commitments: commitments,
  );
}

class Keys {
  Keys(
    this.seed,
    this.password,
    this.rootKey,
    this.keys, {
    this.network = constants.v2Network,
    this.commitments = LotusCommitmentDomain.reset,
    this.paymentCodeKeys,
  });

  final V2Network network;
  final LotusCommitmentDomain commitments;
  final LotusPaymentCodeKeys? paymentCodeKeys;
  final HDPrivateKey rootKey;
  final String? seed;
  final String? password;
  final List<KeyInfo> keys;

  /// The address shown on the receive page.
  KeyInfo get receiveKey => keys.firstWhere((k) => !k.isChange);

  /// A change key, rotated so consecutive payments use different change.
  KeyInfo changeKey(int counter) {
    final change = keys.where((k) => k.isChange).toList();
    if (change.isEmpty) throw StateError('No change keys');
    return change[counter % change.length];
  }

  KeyInfo? byBranchRoot(List<int> root) {
    final hex = HEX.encode(root);
    for (final k in keys) {
      if (k.branchRootHex == hex) return k;
    }
    return null;
  }

  KeyInfo? byXOnlyPublicKey(List<int> xOnlyPublicKey) {
    final hex = HEX.encode(xOnlyPublicKey);
    for (final k in keys) {
      if (HEX.encode(k.key.xOnlyPublicKey) == hex) return k;
    }
    return null;
  }

  KeyInfo? byCompressedPublicKey(List<int> compressedPublicKey) {
    final hex = HEX.encode(compressedPublicKey);
    for (final k in keys) {
      if (HEX.encode(k.key.compressedPublicKey) == hex) return k;
    }
    return null;
  }

  List<Uint8List> get branchRoots => [for (final k in keys) k.branchRoot];

  static Future<Keys> construct(String? seed, [String? password = '']) =>
      constructForNetwork(seed, password, constants.v2Network);

  static Future<Keys> constructForNetwork(
    String? seed,
    String? password,
    V2Network network,
  ) {
    if (seed == null) throw StateError('Key derivation failed');
    return compute(_constructKeys, (
      seed,
      password,
      network,
      LotusCommitmentDomain.reset,
    ));
  }

  static Future<Keys> constructForProfile(
    String seed,
    String? password,
    LotusWalletProfile profile,
  ) => compute(_constructKeys, (
    seed,
    password,
    profile.network,
    profile.commitments,
  ));
}
