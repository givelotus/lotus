import 'package:flutter/material.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart' show V2Network;

const walletNetworkSelector = String.fromEnvironment(
  'LOTUS_NETWORK',
  defaultValue: 'regtest',
);

const v2Network = walletNetworkSelector == 'testnet'
    ? V2Network.testnet
    : V2Network.regtest;
const walletNetworkLabel = walletNetworkSelector == 'testnet'
    ? 'Lotus testnet · Test funds'
    : 'Lotus regtest · Test funds';

/// Reject an unexpected build selector before accessing any wallet storage.
void checkV2NetworkSelector(String selector) {
  if (selector != 'regtest' && selector != 'testnet') {
    throw UnsupportedError('No admitted native wallet profile for $selector');
  }
}

/// Public testnet uses the pinned wallet gateway. Regtest remains loopback-only.
ChronikV2Client? configuredChronik({
  V2Network network = v2Network,
  String url = const String.fromEnvironment('CHRONIK_URL'),
  String checkpoint = const String.fromEnvironment('LOTUS_REGTEST_BLOCK_ONE'),
}) {
  if (network == V2Network.testnet) {
    if (url.isNotEmpty || checkpoint.isNotEmpty) {
      throw UnsupportedError('Public testnet uses the pinned wallet gateway');
    }
    return ChronikV2Client.publicTestnet();
  }
  if (network != V2Network.regtest || url.isEmpty || checkpoint.isEmpty) {
    return null;
  }
  try {
    return ChronikV2Client(url, regtestCheckpointRpc: checkpoint);
  } on ArgumentError {
    return null;
  } on FormatException {
    return null;
  }
}

const defaultNumberOfChildKeys = 10;

// UI constants
const stdElevation =
    0.0; // I like a flat look, the shadows were tacky to me  -aj
const stdPadding = EdgeInsets.all(12.0);

const copiedAd = SnackBar(
  content: Text('Copied address to Clipboard'),
  duration: Duration(seconds: 1),
);
