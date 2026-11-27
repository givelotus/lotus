import 'package:flutter/material.dart';
import 'package:lotus_dart/networks.dart';
import 'package:lotus_dart/v2.dart' show V2Network;

const network = NetworkType.MAIN;

/// Native private review builds use the registry-backed regtest descriptor.
const v2Network = V2Network.regtest;

/// Reject an unexpected build selector before accessing any wallet storage.
void checkV2NetworkSelector(String selector) {
  if (selector != v2Network.name) {
    throw UnsupportedError('No admitted native wallet profile for $selector');
  }
}

/// Chronik V2 base URL: `--dart-define=CHRONIK_URL=`. There is no public V2
/// Chronik yet, so there is no default; an empty value leaves the balance
/// unavailable rather than falling back to the V1 endpoint.
const chronikUrl = String.fromEnvironment('CHRONIK_URL');

final networkMainUrls = ['https://fulcrum.cashweb.io'];

final networkTestUrls = ['https://tfulcrum.cashweb.io'];

// Wallet constants
final electrumUrlMap = <NetworkType, List<String>>{
  NetworkType.MAIN: networkMainUrls,
  NetworkType.TEST: networkTestUrls,
  NetworkType.REGTEST: [],
  NetworkType.SCALINGTEST: [],
};

final electrumUrls = electrumUrlMap[network] ?? networkMainUrls;
const inputSize = 148;
const outputSize = 34;
const defaultFeePerByte = 10;
const defaultNumberOfChildKeys = 10;

// UI constants
const stdElevation =
    0.0; // I like a flat look, the shadows were tacky to me  -aj
const stdPadding = EdgeInsets.all(12.0);

const copiedAd = SnackBar(
  content: Text('Copied address to Clipboard'),
  duration: Duration(seconds: 1),
);
