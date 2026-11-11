import 'package:flutter/material.dart';
import 'package:lotus_dart/networks.dart';
import 'package:lotus_dart/v2.dart' show V2Network;

const network = NetworkType.MAIN;

/// The Lotus V2 network this build uses: `--dart-define=LOTUS_NETWORK=`
/// `mainnet` (default), `testnet` or `regtest`.
const v2Network = String.fromEnvironment('LOTUS_NETWORK') == 'regtest'
    ? V2Network.regtest
    : String.fromEnvironment('LOTUS_NETWORK') == 'testnet'
    ? V2Network.testnet
    : V2Network.mainnet;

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
