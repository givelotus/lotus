import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/lotus.dart' show Mnemonic;
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeBinding,
        LotusPaymentCodeNetwork,
        encodeLotusPaymentCodeAddress,
        lotusPaymentCodeNotificationMarker;
import 'package:lotus_dart/v2.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:vase/config/constants.dart' as config;
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/wallet/wallet_view.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/storage/secure_storage.dart';
import 'package:vase/wallet/wallet.dart';

// Historical markers are read only. An upgrade or later import cannot erase
// the former wallet, rewrite its history or expose its balance as current XPI.
// ignore: constant_identifier_names
const SCHEMA_VERSION_KEY = 'schema_version';
// ignore: constant_identifier_names
const CURRENT_SCHEMA_VERSION = '3';
// ignore: constant_identifier_names
const STORAGE_SEED_KEY = 'seed';
// ignore: constant_identifier_names
const STORAGE_PASSWORD_KEY = 'password';
// ignore: constant_identifier_names
const STORAGE_XPUB_KEY = 'rootKey';
const storageBalanceKey = 'balance_v2';
const currentWalletStorageKey = 'vase_lotus_wallet_1';

/// Seed record key per network. Regtest keeps the original unsuffixed key.
String walletSeedStorageKey(V2Network network) => switch (network) {
  V2Network.mainnet => '${currentWalletStorageKey}_mainnet',
  V2Network.testnet => '${currentWalletStorageKey}_public_testnet',
  V2Network.regtest => currentWalletStorageKey,
};

/// Maps [WalletTxRecord]s into [WalletLedgerEntry]s, resolving counterparty
/// addresses to saved contact labels (`name` / `@handle`) when available.
List<WalletLedgerEntry> buildLedgerEntries(
  Iterable<WalletTxRecord> records, {
  Iterable<WalletContact> contacts = const [],
}) {
  final contactByAddress = <String, String>{};
  for (final contact in contacts) {
    final addr = contact.address.trim().toLowerCase();
    final name = contact.name.trim();
    if (addr.isNotEmpty && name.isNotEmpty) {
      contactByAddress[addr] = name;
    }
  }
  return [
    for (final record in records)
      WalletLedgerEntry(
        txid: record.txid,
        amountAtoms: record.amountAtoms,
        timestamp: record.timestamp,
        pending: record.pending,
        txStatus: record.status,
        counterpartyLabel: _resolveCounterpartyLabel(
          record.counterpartyAddress,
          contactByAddress,
        ),
        memo: record.memo,
      ),
  ];
}

String? _resolveCounterpartyLabel(
  String? address,
  Map<String, String> contactByAddress,
) {
  final trimmed = address?.trim();
  if (trimmed == null || trimmed.isEmpty) return null;
  return contactByAddress[trimmed.toLowerCase()] ?? trimmed;
}

class WalletModel with ChangeNotifier {
  Wallet? _wallet;
  bool _initialized = false;
  bool _opening = false;
  bool _disposed = false;
  bool _createdFreshWallet = false;
  String? _seed;
  String? _password;
  WalletBalance? balance = WalletBalance();
  final FlutterSecureStorage _storage;
  final ChronikV2Client? chronik;
  final V2Network network;

  String get _seedStorageKey => walletSeedStorageKey(network);
  final Future<Wallet> Function(String?, String?)? _walletFactory;

  WalletModel(
    this.chronik, {
    V2Network? network,
    FlutterSecureStorage? storage,
    this._walletFactory,
    bool initialize = true,
  }) : network = network ?? config.activeNetwork,
       _storage = storage ?? walletSecureStorage {
    if (initialize) unawaited(initializeModel());
  }

  Future<Wallet> _buildWallet(String seed, String? password) async {
    final factory = _walletFactory;
    if (factory != null) return factory(seed, password);
    final profile = chronik?.regtestProfile?.wallet;
    if (profile != null && profile.network != network) {
      throw StateError('Wallet keys do not match the configured network');
    }
    return Wallet(
      profile == null
          ? await Keys.constructForNetwork(seed, password, network)
          : await Keys.constructForProfile(seed, password, profile),
      chronik: chronik,
      paymentStorage: _storage,
    );
  }

  Future<void> initializeModel() async {
    if (_opening || _initialized || _disposed) return;
    _opening = true;
    try {
      final current = await _storage.read(key: _seedStorageKey);
      String? seed;
      String? password;
      if (current != null) {
        final record = jsonDecode(current);
        if (record is! Map ||
            record['seed'] is! String ||
            (record['seed'] as String).isEmpty ||
            (record['password'] != null && record['password'] is! String)) {
          throw const FormatException('Invalid current wallet record');
        }
        seed = record['seed'] as String;
        password = record['password'] as String?;
      } else if (network != V2Network.regtest) {
        seed = Mnemonic().generateMnemonic();
        _createdFreshWallet = true;
      } else {
        final currentBalanceMarker = await _storage.read(
          key: storageBalanceKey,
        );
        final schema = await _storage.read(key: SCHEMA_VERSION_KEY);
        seed = await _storage.read(key: STORAGE_SEED_KEY);
        password = await _storage.read(key: STORAGE_PASSWORD_KEY);
        if (seed == null || seed.isEmpty) {
          final hasStoredWallet =
              schema != null ||
              await _storage.read(key: STORAGE_XPUB_KEY) != null ||
              password != null ||
              currentBalanceMarker != null ||
              await _storage.read(key: 'balance') != null;
          if (hasStoredWallet) {
            throw StateError('Stored wallet seed is unavailable');
          }
          seed = Mnemonic().generateMnemonic();
          _createdFreshWallet = true;
        }
      }
      final opened = await _buildWallet(seed, password);
      if (current == null) {
        await _storeCurrent(seed, password);
      }
      await _activate(opened, seed, password);
    } catch (_) {
      if (!_disposed) {
        balance = WalletBalance(
          error: StateError('Unable to open stored wallet.'),
        );
        notifyListeners();
      }
    } finally {
      _opening = false;
    }
  }

  Future<void> _storeCurrent(String seed, String? password) => _storage.write(
    key: _seedStorageKey,
    value: jsonEncode({'seed': seed, 'password': password}),
  );

  Future<void> _activate(Wallet opened, String seed, String? password) async {
    await _wallet?.close();
    if (_disposed) {
      await opened.close();
      return;
    }
    _seed = seed;
    _password = password;
    _wallet = opened;
    balance = WalletBalance();
    opened.balanceUpdateHandler = (update) {
      if (_disposed || _wallet != opened) return;
      balance = update;
      notifyListeners();
    };
    _initialized = true;
    notifyListeners();
    opened.initialize();
  }

  void resetBalance() {
    balance = WalletBalance();
    notifyListeners();
  }

  Future<void> updateWallet() async => wallet?.initialize();

  set initialized(bool newValue) {
    _initialized = newValue;
    notifyListeners();
  }

  String? get seed => _seed;
  String? get password => _password;

  /// Active BIP-47 / ACN Payment Code network descriptor for this wallet.
  LotusPaymentCodeNetwork get paymentCodeNetwork {
    if (chronik?.regtestProfile case final profile?) {
      return LotusPaymentCodeNetwork.forRegtestProfile(profile);
    }
    return LotusPaymentCodeNetwork.forNetwork(network);
  }

  /// Reusable private Lotus Payment Code (`xpi1...` / `txpi1...` / `rxpi1...`).
  String? get paymentCodeAddress {
    final paymentKeys = _wallet?.keys.paymentCodeKeys;
    if (paymentKeys == null) return null;
    return encodeLotusPaymentCodeAddress(paymentCodeNetwork, paymentKeys.code);
  }

  /// Hex-encoded 32-byte ACN notification marker for the active network.
  String? get acnNotificationMarkerHex {
    if (_wallet?.keys.paymentCodeKeys == null) {
      return null;
    }
    final marker = lotusPaymentCodeNotificationMarker(
      LotusPaymentCodeBinding.forNetwork(paymentCodeNetwork),
    );
    return HEX.encode(marker);
  }

  /// Opaque 64-hex SHA-256 push topic hash for multi-device ACN notifications
  /// (`POST /api/v1/push/subscriptions`), revealing no address or key material.
  String? get acnPushTopicHashHex {
    final code = paymentCodeAddress;
    final marker = acnNotificationMarkerHex;
    if (code == null || marker == null) return null;
    final input = Uint8List.fromList(utf8.encode('lotus-acn/v1:$marker:$code'));
    return HEX.encode(SHA256Digest().process(input));
  }

  Future<void> setSeed(String newValue, {String password = ''}) async {
    if (_opening || _disposed) {
      throw StateError('The wallet is currently opening');
    }
    _opening = true;
    try {
      final opened = await _buildWallet(newValue, password);
      await _storeCurrent(newValue, password);
      await _activate(opened, newValue, password);
    } finally {
      _opening = false;
    }
  }

  bool get initialized => _initialized;

  /// True when [initializeModel] generated a brand-new wallet on this launch.
  bool get createdFreshWallet => _createdFreshWallet;

  Wallet? get wallet => _wallet;

  /// True while the wallet is sending or checking a payment.
  bool get sending => _wallet?.sending ?? false;

  /// Live recent Chronik / locally-broadcast transactions mapped to ledger
  /// entries, resolving counterparty labels from [contacts] when available.
  List<WalletLedgerEntry> ledgerEntries({
    ContactsModel? contacts,
    int? limit,
  }) {
    List<WalletTxRecord> records;
    try {
      records = _wallet?.recentTransactions ?? const <WalletTxRecord>[];
    } on NoSuchMethodError {
      records = const <WalletTxRecord>[];
    }
    final slice = (limit != null && records.length > limit)
        ? records.take(limit)
        : records;
    return buildLedgerEntries(
      slice,
      contacts: contacts?.contacts ?? const <WalletContact>[],
    );
  }

  /// Current known Snowstorm / block finality status for [txid].
  TxStatus? txStatusFor(String txid) {
    try {
      return _wallet?.txStatus(txid);
    } on NoSuchMethodError {
      return null;
    }
  }

  /// Live stream of transaction finality status transitions.
  Stream<({String txid, TxStatus status})> get txStatusUpdates {
    try {
      return _wallet?.txStatusUpdates ?? const Stream.empty();
    } on NoSuchMethodError {
      return const Stream.empty();
    }
  }

  /// Uses the configured connection even before the wallet finishes opening.
  bool get supportsGiftLinks =>
      chronik?.regtestProfile == null && (_wallet?.supportsGiftLinks ?? true);

  set wallet(Wallet? newValue) {
    _wallet = newValue;
    notifyListeners();
  }

  /// Stops the wallet's timers, socket and state queue and waits for any
  /// payment in flight. The model is unusable afterwards.
  Future<void> close() async {
    _disposed = true;
    final open = _wallet;
    _wallet = null;
    await open?.close();
  }

  @override
  void dispose() {
    _disposed = true;
    unawaited(_wallet?.close());
    super.dispose();
  }
}
