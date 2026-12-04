import 'package:flutter/material.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart' show V2Network;

/// Native private review builds use the registry-backed regtest descriptor.
const v2Network = V2Network.regtest;

/// Reject an unexpected build selector before accessing any wallet storage.
void checkV2NetworkSelector(String selector) {
  if (selector != v2Network.name) {
    throw UnsupportedError('No admitted native wallet profile for $selector');
  }
}

/// The native preview only connects to an explicitly configured regtest.
ChronikV2Client? configuredChronik({
  String url = const String.fromEnvironment('CHRONIK_URL'),
  String checkpoint = const String.fromEnvironment('LOTUS_REGTEST_BLOCK_ONE'),
}) {
  if (url.isEmpty || checkpoint.isEmpty) return null;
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
