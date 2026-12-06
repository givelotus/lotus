import 'dart:typed_data';

import 'package:lotus_dart/lotus.dart' show HDPrivateKey, NetworkType;
import 'package:lotus_dart/nakamoto.dart' show LotusPaymentCodeKeys;
import 'package:lotus_dart/v2.dart';
import 'package:vase/wallet/keys.dart';

/// A test-only secret: 31 zero bytes then [n]. Never a real key.
V2KeyPair fixtureKey(int n) => V2KeyPair.fromSecret(Uint8List(32)..[31] = n);

/// Keys with one receive key (secret 1) and one change key (secret 2).
Keys fixtureKeys({
  V2Network network = V2Network.regtest,
  LotusPaymentCodeKeys? paymentCodeKeys,
}) => Keys(
  null,
  null,
  HDPrivateKey.fromSeed('000102030405060708090a0b0c0d0e0f', NetworkType.MAIN),
  [
    KeyInfo(key: fixtureKey(1), keyIndex: 0, network: network),
    KeyInfo(key: fixtureKey(2), keyIndex: 1, isChange: true, network: network),
  ],
  network: network,
  paymentCodeKeys: paymentCodeKeys,
);

/// A regtest payee address (secret 3) for scan and paste fixtures.
final fixtureAddress = fixtureKey(3).address(V2Network.regtest).encode();

/// `lotus:` payment URI for [atoms] to [fixtureAddress].
String fixtureUri(int atoms) =>
    'lotus:$fixtureAddress?amount=${atomsToXpi(BigInt.from(atoms))}';
