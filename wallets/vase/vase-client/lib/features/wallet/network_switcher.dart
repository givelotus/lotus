import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart' show V2Network;
import 'package:vase/config/constants.dart' as config;
import 'package:vase/features/wallet/wallet_model.dart';
import 'package:vase/wallet/storage/secure_storage.dart';
import 'package:vase/wallet/wallet.dart'
    show PendingPaymentException, WalletBalance;

/// The user's network choice in the public build: `mainnet` or `testnet`.
const networkStorageKey = 'vase_network_v1';

/// The network the public build opens on. A stored choice wins; with none, an
/// install that already holds a testnet wallet stays on testnet and every
/// other install opens on mainnet. Only reads storage. Returns null, so that
/// no default is picked, when storage fails or holds an unknown choice.
Future<V2Network?> readStartupNetwork(FlutterSecureStorage storage) async {
  if (config.isRegtestBuild) return V2Network.regtest;
  try {
    switch (await storage.read(key: networkStorageKey)) {
      case 'mainnet':
        return V2Network.mainnet;
      case 'testnet':
        return V2Network.testnet;
      case null:
        final testnetWallet = await storage.read(
          key: walletSeedStorageKey(V2Network.testnet),
        );
        return testnetWallet == null ? V2Network.mainnet : V2Network.testnet;
      default:
        return null;
    }
  } catch (_) {
    return null;
  }
}

/// Owns the active network and its Chronik client, and builds the
/// [WalletModel] for each mount of the app tree. The root widget remounts the
/// tree whenever this notifies, so nothing built for one network survives into
/// the other.
class NetworkSwitcher extends ChangeNotifier {
  /// [startup] is null when the startup network could not be read; the tree
  /// then shows the wallet as unavailable and the network cannot be switched.
  NetworkSwitcher(
    V2Network? startup, {
    this._chronik,
    this._storage = walletSecureStorage,
    Future<ChronikV2Client?> Function(V2Network network)? openChronik,
  }) : _network = startup ?? config.activeNetwork,
       _available = startup != null,
       _openChronik =
           openChronik ??
           ((network) => config.openConfiguredChronik(network: network)) {
    config.activeNetwork = _network;
  }

  V2Network _network;
  final bool _available;
  ChronikV2Client? _chronik;
  final FlutterSecureStorage _storage;
  final Future<ChronikV2Client?> Function(V2Network) _openChronik;
  WalletModel? _wallet;
  bool _switching = false;

  V2Network get network => _network;

  /// False in the regtest build and when the startup network is unknown.
  bool get canSwitch => _available && !config.isRegtestBuild;

  /// The wallet model for the tree being mounted. Its provider disposes it.
  WalletModel createWalletModel() {
    if (!_available) {
      return _wallet = WalletModel(null, network: _network, initialize: false)
        ..balance = WalletBalance(
          error: StateError('Unable to open stored wallet.'),
        );
    }
    return _wallet = WalletModel(
      _chronik,
      network: _network,
      storage: _storage,
    );
  }

  /// Stores [next] as the user's choice, closes the current wallet and
  /// Chronik client, and remounts the app on [next]. Refused with
  /// [PendingPaymentException] while a payment is being sent.
  Future<void> switchTo(V2Network next) async {
    if (!canSwitch || next == V2Network.regtest) {
      throw UnsupportedError('This build cannot switch networks');
    }
    if (next == _network || _switching) return;
    if (_wallet?.sending ?? false) throw const PendingPaymentException();
    _switching = true;
    try {
      await _storage.write(key: networkStorageKey, value: next.name);
      await _wallet?.close();
      _wallet = null;
      _chronik?.close();
      _chronik = null;
      config.activeNetwork = _network = next;
      _chronik = await _openChronik(next);
      notifyListeners();
    } finally {
      _switching = false;
    }
  }
}
