import 'dart:async';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/lotus.dart' show HDPrivateKey, Mnemonic, NetworkType;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;

/// One V2 receive or change key. Holds secret material: never log, print or
/// persist it. The seed in secure storage is the only durable copy.
class KeyInfo {
  KeyInfo({
    required this.key,
    required this.keyIndex,
    this.isChange = false,
    V2Network network = constants.v2Network,
  }) : address = key.address(network);

  final V2KeyPair key;
  final V2Address address;
  final bool isChange;
  final int keyIndex;

  /// The branch root this key's outputs commit to (what Chronik indexes).
  Uint8List get branchRoot => key.branchRoot;
  String get branchRootHex => HEX.encode(branchRoot);

  @override
  String toString() => 'KeyInfo(${address.encode()})';
}

class KeyIsolateInput {
  KeyIsolateInput(
    this.seed,
    this.password,
    this.sendPort, {
    this.network = constants.v2Network,
    this.childKeyCount = constants.defaultNumberOfChildKeys,
  });
  String? seed;
  String? password;
  SendPort sendPort;
  V2Network network;
  int childKeyCount;
}

/// Receive keys `v2AccountPath/0/i` then change keys `v2AccountPath/1/i`.
List<KeyInfo> constructChildKeys({
  required HDPrivateKey rootKey,
  required int childKeyCount,
  V2Network network = constants.v2Network,
}) {
  final receive = deriveV2KeysFromRoot(
    rootKey,
    change: false,
    start: 0,
    count: childKeyCount,
  );
  final change = deriveV2KeysFromRoot(
    rootKey,
    change: true,
    start: 0,
    count: childKeyCount,
  );
  return [
    for (var i = 0; i < receive.length; i++)
      KeyInfo(key: receive[i], keyIndex: i, network: network),
    for (var i = 0; i < change.length; i++)
      KeyInfo(
        key: change[i],
        keyIndex: childKeyCount + i,
        isChange: true,
        network: network,
      ),
  ];
}

// Seed stretching (PBKDF2) is slow, so keys are derived in a worker isolate.
void _constructKeys(KeyIsolateInput input) {
  final seed = input.seed;
  if (seed == null) {
    input.sendPort.send(null);
    return;
  }
  final seedHex = Mnemonic().toSeedHex(seed, input.password ?? '');
  final rootKey = HDPrivateKey.fromSeed(seedHex, NetworkType.MAIN);
  final childKeys = constructChildKeys(
    rootKey: rootKey,
    childKeyCount: input.childKeyCount,
    network: input.network,
  );
  input.sendPort.send(
    Keys(
      input.seed,
      input.password,
      rootKey,
      childKeys,
      network: input.network,
    ),
  );
}

class Keys {
  Keys(
    this.seed,
    this.password,
    this.rootKey,
    this.keys, {
    this.network = constants.v2Network,
  });

  final V2Network network;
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

  List<Uint8List> get branchRoots => [for (final k in keys) k.branchRoot];

  static Future<Keys> construct(String? seed, [String? password = '']) async {
    final receivePort = ReceivePort();
    final result = receivePort.first;
    await Isolate.spawn(
      _constructKeys,
      KeyIsolateInput(seed, password, receivePort.sendPort),
    );
    final keys = await result;
    receivePort.close();
    if (keys is! Keys) throw StateError('Key derivation failed');
    return keys;
  }
}
