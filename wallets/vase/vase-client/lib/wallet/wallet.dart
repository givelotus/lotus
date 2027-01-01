import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCode,
        LotusPaymentCodeBinding,
        LotusPaymentCodeNetwork,
        LotusPaymentCodeRecovery,
        createLotusPaymentCodePayment,
        fetchLotusPaymentCodeRecovery,
        fetchPinnedLotusPaymentCodeRecovery,
        lotusPaymentCodeNotificationMarker;
import 'package:lotus_dart/v2.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'keys.dart';
import 'pinned_chronik_socket.dart';
import 'recovery_material.dart';

class WalletBalance {
  BigInt? balance;
  dynamic error;
  final BigInt? confirmedBalance;
  final BigInt? unconfirmedBalance;
  final BigInt? frozenBalance;

  WalletBalance({
    this.balance,
    this.error,
    this.confirmedBalance,
    this.unconfirmedBalance,
    this.frozenBalance,
  });
}

/// A wallet-observed transaction record synthesized from Chronik UTXOs,
/// WebSocket notifications, and locally broadcast sends.
class WalletTxRecord {
  const WalletTxRecord({
    required this.txid,
    required this.amountAtoms,
    required this.status,
    this.height,
    this.timestamp,
    this.counterpartyAddress,
    this.memo,
  });

  /// Display / explorer transaction ID (from [Wallet.receiptTransactionId]).
  final String txid;

  /// Signed net XPI atom delta (positive = received, negative = sent).
  final BigInt amountAtoms;

  /// Live finality status (`TX_STATUS_UNCONFIRMED`, `TX_STATUS_FROZEN`,
  /// or `TX_STATUS_CONFIRMED`).
  final TxStatus status;

  /// Confirmed block height, or null while pending.
  final int? height;

  /// Observed UTC timestamp, if known.
  final DateTime? timestamp;

  /// Known counterparty address (e.g., primary recipient for outgoing sends).
  final String? counterpartyAddress;

  /// Optional on-chain or local memo.
  final String? memo;

  bool get pending => status != TxStatus.TX_STATUS_CONFIRMED;

  WalletTxRecord copyWith({
    BigInt? amountAtoms,
    TxStatus? status,
    int? height,
    DateTime? timestamp,
    String? counterpartyAddress,
    String? memo,
  }) => WalletTxRecord(
    txid: txid,
    amountAtoms: amountAtoms ?? this.amountAtoms,
    status: status ?? this.status,
    height: height ?? this.height,
    timestamp: timestamp ?? this.timestamp,
    counterpartyAddress: counterpartyAddress ?? this.counterpartyAddress,
    memo: memo ?? this.memo,
  );
}

class PendingPaymentException implements Exception {
  const PendingPaymentException({this.recoveredTxid});

  final String? recoveredTxid;
  bool get located => recoveredTxid != null;
}

typedef BalanceUpdateHandler = void Function(WalletBalance result);

/// The transport behind Chronik's `/ws`. Injected so tests need no socket.
abstract class WalletSocket {
  Stream<List<int>> get messages;
  void send(List<int> message);
  Future<void> close();
}

typedef WalletSocketFactory = Future<WalletSocket> Function(Uri uri);

class _ChannelSocket implements WalletSocket {
  _ChannelSocket(this._channel);
  final WebSocketChannel _channel;
  @override
  Stream<List<int>> get messages =>
      _channel.stream.where((m) => m is List<int>).cast<List<int>>();
  @override
  void send(List<int> message) =>
      _channel.sink.add(Uint8List.fromList(message));
  @override
  Future<void> close() async => _channel.sink.close();
}

Future<WalletSocket> connectWalletSocket(Uri uri) async {
  final channel = WebSocketChannel.connect(uri);
  await channel.ready;
  return _ChannelSocket(channel);
}

typedef _WalletCoin = ({V2SpendableCoin coin, TxStatus status});

/// A payment observed through a socket or a local broadcast.
class _Pending {
  _Pending(
    this.spent,
    this.outputs, {
    this.status = TxStatus.TX_STATUS_UNCONFIRMED,
  });
  final Set<String> spent;
  final List<V2SpendableCoin> outputs;
  final TxStatus status;
}

class _PaymentReservation {
  const _PaymentReservation(this.inputs, {required this.accepted, this.wire});

  // A TxID-only entry from the earlier journal has no stored inputs.
  final Set<String>? inputs;
  final bool accepted;

  /// The signed bytes, to ask the node again. Entries from before have none.
  final String? wire;
}

/// The two keys that a site pays: the sign-in key of the user for that site as
/// `HolderWallet`, and its keyhash. Slow (seed stretching), so in an isolate.
List<Uint8List> _siteSecrets((String, String, List<String>) wallet) {
  final (seed, password, origins) = wallet;
  final seedBytes = walletSeedBytes(seed, password);
  try {
    return [
      for (final origin in origins)
        deriveSlip13AuthKey(seedBytes, origin).secret,
    ];
  } finally {
    seedBytes.fillRange(0, seedBytes.length, 0);
  }
}

Uint8List _secureAux() {
  final r = Random.secure();
  return Uint8List.fromList(List.generate(32, (_) => r.nextInt(256)));
}

Uint8List _secureEphemeralScalar() {
  final random = Random.secure();
  final order = BigInt.parse(
    'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
    radix: 16,
  );
  while (true) {
    final candidate = Uint8List.fromList(
      List.generate(32, (_) => random.nextInt(256)),
    );
    final scalar = candidate.fold<BigInt>(
      BigInt.zero,
      (value, byte) => (value << 8) | BigInt.from(byte),
    );
    if (scalar > BigInt.zero && scalar < order) return candidate;
    candidate.fillRange(0, candidate.length, 0);
  }
}

/// A V2 single-key wallet over Chronik.
///
/// Balance = confirmed outputs paying the wallet's branch roots, minus those
/// spent by pending transactions, plus pending outputs paying the wallet.
/// Pending state comes from `branch` WebSocket notifications (both receive
/// and spend sides) and from this wallet's own broadcasts.
class Wallet {
  Wallet(
    this.keys, {
    this.chronik,
    this.balanceUpdateHandler,
    this._paymentStorage,
    WalletSocketFactory? socketFactory,
    this.policy,
    this._paymentCodeHttpClient,
    Uint8List Function()? auxRand,
    this.reconnectDelay = const Duration(seconds: 5),
    this.pollingInterval = const Duration(seconds: 30),
  }) : _socketFactory = socketFactory ?? connectWalletSocket,
       _auxRand = auxRand ?? _secureAux {
    final profile = _explicitProfile;
    if (keys.commitments !=
            (profile?.commitments ?? LotusCommitmentDomain.reset) ||
        (profile != null &&
            (keys.network != profile.network ||
                keys.keys.any(
                  (key) =>
                      key.commitments != profile.commitments ||
                      key.address.network != profile.network,
                )))) {
      throw StateError('Wallet keys do not match the configured network');
    }
  }

  final Keys keys;

  /// Null when the build has no Chronik V2 URL: the wallet then fails
  /// closed (no balance, no sends) instead of using another endpoint.
  final ChronikV2Client? chronik;
  BalanceUpdateHandler? balanceUpdateHandler;
  final V2FeePolicy? policy;
  final Duration reconnectDelay;
  final Duration pollingInterval;
  final WalletSocketFactory _socketFactory;
  final Uint8List Function() _auxRand;
  final FlutterSecureStorage? _paymentStorage;
  final http.Client? _paymentCodeHttpClient;
  LotusWalletProfile? get _explicitProfile => chronik?.regtestProfile?.wallet;
  bool get supportsGiftLinks => _explicitProfile == null;

  LotusPaymentCodeNetwork get paymentCodeNetwork {
    if (chronik?.regtestProfile case final profile?) {
      return LotusPaymentCodeNetwork.forRegtestProfile(profile);
    }
    return LotusPaymentCodeNetwork.forNetwork(network);
  }

  static const _maxReservations = 64;
  static const _settledConfirmations = 6;
  static final _txidPattern = RegExp(r'^[a-f0-9]{64}$');
  static final _outpointPattern = RegExp(r'^[a-f0-9]{64}:[0-9]{1,10}$');

  Map<String, _PaymentReservation> _reservations = {};
  final Map<String, _Pending> _locatedPayments = {};
  bool _reservationsLoaded = false;

  /// The sites the user signed in to. They pay refunds and proceeds to the
  /// sign-in key, so its coins belong to the balance.
  List<String>? _sites;
  final Map<String, V2KeyPair> _siteKeys = {};
  Future<void>? _stateQueue;
  bool _sending = false;

  /// True while a payment is being sent or checked.
  bool get sending => _sending;

  String? get _storageScope {
    final profile = chronik?.regtestProfile;
    return profile == null
        ? chronik?.checkpoint
        : '${HEX.encode(profile.wallet.chainId)}:${profile.genesis}:'
              '${profile.indexProfile}:${profile.blockOne}:'
              '${profile.wallet.commitments.name}';
  }

  String get _journalKey =>
      'vase_lotus_payment_1:$_storageScope:${keys.receiveKey.address.encode()}';

  String get _paymentCodeNotificationKey =>
      'vase_lotus_payment_code_notifications_1:$_storageScope:'
      '${keys.receiveKey.address.encode()}';

  String get _sitesKey =>
      'vase_lotus_sites_1:$_storageScope:${keys.receiveKey.address.encode()}';

  Future<void> _loadSites() async {
    if (_sites != null) return;
    final stored = await _paymentStorage?.read(key: _sitesKey);
    await _useSites(
      stored == null ? const [] : (jsonDecode(stored) as List).cast<String>(),
    );
  }

  Future<void> _useSites(List<String> origins) async {
    final seed = keys.seed;
    final added = origins.skip(_sites?.length ?? 0).toList();
    if (added.isNotEmpty && seed != null) {
      for (final secret in await compute(_siteSecrets, (
        seed,
        keys.password ?? '',
        added,
      ))) {
        final key = V2KeyPair.fromSecret(secret);
        secret.fillRange(0, secret.length, 0);
        for (final spendKey in [key, key.holder()]) {
          final root = spendKey.branchRootFor(keys.commitments);
          _siteKeys[HEX.encode(root)] = spendKey;
          if (_socket case final socket?) {
            socket.send(_requireChronik().branchSubscription(root));
          }
        }
      }
    }
    _sites = origins;
  }

  /// Counts the coins that [origin] pays to the user's sign-in key from now on,
  /// also after a restart. [origin] must be verified.
  Future<void> watchSite(String origin) async {
    if (keys.seed == null) return;
    await _withWalletState(() async {
      await _loadSites();
      final sites = _sites!;
      if (sites.contains(origin)) return;
      final next = [...sites, origin];
      await _paymentStorage?.write(key: _sitesKey, value: jsonEncode(next));
      await _useSites(next);
    });
  }

  Future<List<String>> _loadPaymentCodeNotifications() async {
    final stored = await _paymentStorage?.read(
      key: _paymentCodeNotificationKey,
    );
    if (stored == null) return const [];
    final decoded = jsonDecode(stored);
    if (decoded is! Map ||
        decoded['version'] != 1 ||
        decoded['outpoints'] is! List) {
      throw const FormatException('Invalid payment-code notification cache');
    }
    final outpoints = (decoded['outpoints'] as List).cast<String>();
    if (outpoints.length > 100000 ||
        outpoints.any((outpoint) => !_outpointPattern.hasMatch(outpoint)) ||
        outpoints.toSet().length != outpoints.length) {
      throw const FormatException('Invalid payment-code notification cache');
    }
    return outpoints;
  }

  Future<void> _savePaymentCodeNotifications(List<String> outpoints) async {
    await _paymentStorage?.write(
      key: _paymentCodeNotificationKey,
      value: jsonEncode({'version': 1, 'outpoints': outpoints}),
    );
  }

  Future<T> _withWalletState<T>(Future<T> Function() run) async {
    final ready = _stateQueue;
    final release = Completer<void>();
    _stateQueue = release.future;
    try {
      if (ready != null) await ready;
      return await run();
    } finally {
      if (identical(_stateQueue, release.future)) _stateQueue = null;
      release.complete();
    }
  }

  Future<void> _loadReservations() async {
    if (_reservationsLoaded) return;
    final stored = await _paymentStorage?.read(key: _journalKey);
    if (stored != null) {
      if (_txidPattern.hasMatch(stored)) {
        _reservations = {
          stored: const _PaymentReservation(null, accepted: false),
        };
      } else {
        final record = jsonDecode(stored);
        if (record is! Map ||
            record['version'] != 1 ||
            record['payments'] is! Map) {
          throw const FormatException('Invalid payment reservation journal');
        }
        final payments = record['payments'] as Map<String, dynamic>;
        if (payments.length > _maxReservations) {
          throw const FormatException('Too many payment reservations');
        }
        final parsed = <String, _PaymentReservation>{};
        var uncertain = false;
        for (final entry in payments.entries) {
          final data = entry.value;
          if (!_txidPattern.hasMatch(entry.key) ||
              data is! Map ||
              data['accepted'] is! bool) {
            throw const FormatException('Invalid payment reservation');
          }
          final accepted = data['accepted'] as bool;
          final parts = data['inputs'];
          if ((!accepted && uncertain) ||
              (parts == null && accepted) ||
              (parts != null &&
                  (parts is! List ||
                      parts.isEmpty ||
                      parts.length > maxV2Inputs ||
                      parts.any(
                        (part) =>
                            part is! String || !_outpointPattern.hasMatch(part),
                      )))) {
            throw const FormatException('Invalid payment reservation inputs');
          }
          uncertain |= !accepted;
          parsed[entry.key] = _PaymentReservation(
            parts == null ? null : (parts as List).cast<String>().toSet(),
            accepted: accepted,
            wire: data['wire'] as String?,
          );
        }
        _reservations = parsed;
      }
    }
    _reservationsLoaded = true;
  }

  Future<void> _saveReservations(Map<String, _PaymentReservation> next) async {
    await _paymentStorage?.write(
      key: _journalKey,
      value: jsonEncode({
        'version': 1,
        'payments': next.map(
          (txid, reservation) => MapEntry(txid, {
            'accepted': reservation.accepted,
            'inputs': reservation.inputs?.toList(),
            'wire': ?reservation.wire,
          }),
        ),
      }),
    );
    _reservations = next;
  }

  V2Network get network => keys.network;

  Uint8List get signingChainId =>
      (_explicitProfile ?? LotusWalletProfile(network)).chainId;

  /// Format for this network's explorer, independent of the protobuf lookup path.
  String receiptTransactionId(List<int> txid) => _explicitProfile == null
      ? network.transactionIdHex(txid)
      : _requireChronik().formatRpcHash(txid);

  final Map<String, V2SpendableCoin> _confirmed = {};
  final Map<String, _WalletCoin> _indexedPending = {};
  final Set<String> _indexedSpent = {};
  final Map<String, V2KeyPair> _paymentCodeSpendKeys = {};
  final Map<String, _Pending> _pending = {};
  final Map<String, WalletTxRecord> _txHistory = {};
  final StreamController<({String txid, TxStatus status})> _txStatusController =
      StreamController.broadcast();
  int _tipHeight = 0;
  ({int height, String blockId})? _confirmedTip;
  int _changeCounter = 0;
  BigInt _balance = BigInt.zero;

  WalletSocket? _socket;
  StreamSubscription<List<int>>? _socketSubscription;
  Completer<void>? _socketHandshakeAbort;
  Timer? _reconnect;
  Timer? _polling;
  bool _closed = false;
  bool _started = false;

  bool _refreshing = false;
  bool _refreshAgain = false;

  int get tipHeight => _tipHeight;

  /// Broadcast stream of live transaction finality status transitions.
  Stream<({String txid, TxStatus status})> get txStatusUpdates =>
      _txStatusController.stream;

  /// Live recent transactions ordered newest-first (pending/frozen first, then
  /// confirmed by descending block height).
  List<WalletTxRecord> get recentTransactions {
    final records = _txHistory.values.toList();
    records.sort((a, b) {
      if (a.pending != b.pending) return a.pending ? -1 : 1;
      final heightCmp = (b.height ?? -1).compareTo(a.height ?? -1);
      if (heightCmp != 0) return heightCmp;
      final aMs = a.timestamp?.millisecondsSinceEpoch ?? 0;
      final bMs = b.timestamp?.millisecondsSinceEpoch ?? 0;
      final timeCmp = bMs.compareTo(aMs);
      if (timeCmp != 0) return timeCmp;
      return b.txid.compareTo(a.txid);
    });
    return List.unmodifiable(records);
  }

  /// Current known finality status for [txid] (matches either display receipt
  /// txid or internal digest-order hex).
  TxStatus? txStatus(String txid) {
    final needle = txid.trim().toLowerCase();
    if (needle.isEmpty) return null;
    if (_txHistory[needle] case final direct?) return direct.status;
    for (final entry in _txHistory.entries) {
      if (entry.value.txid.toLowerCase() == needle) return entry.value.status;
    }
    if (_locatedPayments[needle] case final located?) return located.status;
    if (_pending[needle] case final pending?) return pending.status;
    for (final entry in _indexedPending.entries) {
      if (entry.key.startsWith('$needle:')) return entry.value.status;
    }
    for (final key in _confirmed.keys) {
      if (key.startsWith('$needle:')) return TxStatus.TX_STATUS_CONFIRMED;
    }
    return null;
  }

  ChronikV2Client _requireChronik() =>
      chronik ?? (throw StateError('No Lotus index is configured'));

  static String _key(List<int> txid, int index) => '${HEX.encode(txid)}:$index';

  void updateBalance(WalletBalance update) =>
      balanceUpdateHandler?.call(update);

  /// Starts balance updates and the first refresh. Errors are reported through
  /// [balanceUpdateHandler]; the previous coin set is kept.
  void initialize() {
    final client = chronik;
    if (client == null) {
      updateBalance(
        WalletBalance(error: StateError('No Lotus index is configured')),
      );
      return;
    }
    if (_closed) return;
    if (!_started) {
      _started = true;
      if (client.isPublic ||
          (_explicitProfile != null && !client.webSocketUri.isScheme('ws'))) {
        _startPolling();
      } else {
        unawaited(_connect());
      }
    }
    unawaited(_refreshFromNotification());
  }

  Future<void> close() async {
    _closed = true;
    _reconnect?.cancel();
    _stopPolling();
    final abort = _socketHandshakeAbort;
    if (abort != null && !abort.isCompleted) abort.complete();
    await _socketSubscription?.cancel();
    await _socket?.close();
    await _stateQueue;
    for (final key in _paymentCodeSpendKeys.values) {
      key.destroy();
    }
    _paymentCodeSpendKeys.clear();
    for (final key in _siteKeys.values) {
      key.destroy();
    }
    keys.paymentCodeKeys?.destroy();
    if (!_txStatusController.isClosed) {
      await _txStatusController.close();
    }
  }

  void _startPolling() {
    _polling ??= Timer.periodic(pollingInterval, (_) {
      unawaited(_refreshFromNotification());
    });
  }

  void _stopPolling() {
    _polling?.cancel();
    _polling = null;
  }

  Future<WalletSocket> _openPinnedSocket(ChronikV2Client client) async {
    final abort = Completer<void>();
    _socketHandshakeAbort = abort;
    try {
      return _ChannelSocket(
        await connectPinnedChronikSocket(
          client.webSocketUri,
          timeout: client.timeout,
          abortTrigger: abort.future,
        ),
      );
    } finally {
      _socketHandshakeAbort = null;
    }
  }

  Future<void> _connect() async {
    if (_closed) return;
    try {
      final client = _requireChronik();
      final pinned = _explicitProfile != null;
      await client.verifyIdentity();
      if (_closed) return;
      final socket = pinned
          ? await _openPinnedSocket(client)
          : await _socketFactory(client.webSocketUri);
      if (_closed) {
        await socket.close();
        return;
      }
      _socket = socket;
      if (pinned) {
        // A local endpoint can change between the identity check and upgrade.
        await client.verifyIdentity();
        if (_closed) return;
      }
      await _withWalletState(_loadSites);
      for (final root in [
        ...keys.branchRoots,
        for (final root in _siteKeys.keys) HEX.decode(root),
      ]) {
        socket.send(client.branchSubscription(root));
      }
      if (keys.paymentCodeKeys != null) {
        final binding = LotusPaymentCodeBinding.forNetwork(paymentCodeNetwork);
        socket.send(
          client.branchSubscription(
            lotusPaymentCodeNotificationMarker(binding),
          ),
        );
      }
      socket.send(v2BlocksSubscription());
      _socketSubscription = socket.messages.listen(
        (bytes) => unawaited(handleSocketMessage(bytes)),
        onError: (Object error) {
          if (identical(_socket, socket)) _scheduleReconnect(error);
        },
        onDone: () {
          if (identical(_socket, socket)) _scheduleReconnect(null);
        },
      );
      _stopPolling();
      unawaited(_refreshFromNotification());
    } catch (error) {
      _scheduleReconnect(error);
    }
  }

  void _scheduleReconnect(Object? error) {
    if (_closed) return;
    final socket = _socket;
    final subscription = _socketSubscription;
    _socket = null;
    _socketSubscription = null;
    subscription?.cancel().ignore();
    socket?.close().ignore();
    if (error != null) updateBalance(WalletBalance(error: error));
    if (_closed) return;
    if (_explicitProfile != null) _startPolling();
    _reconnect?.cancel();
    _reconnect = Timer(reconnectDelay, () => unawaited(_connect()));
  }

  /// Applies one `WsMsg` from Chronik.
  @visibleForTesting
  Future<void> handleSocketMessage(List<int> bytes) async {
    if (_closed) return;
    final WsMsg msg;
    try {
      msg = WsMsg.fromBuffer(bytes);
    } catch (error) {
      updateBalance(WalletBalance(error: error));
      return;
    }
    if (msg.hasError()) {
      updateBalance(WalletBalance(error: msg.error.msg));
    } else if (msg.hasTx()) {
      final event = decodeChronikTxEvent(msg.tx);
      if (event == null) return;
      if (event.status case final status?) {
        await _updateWatchedTransactionStatus(event.txid, status);
        return;
      }
      if (event.kind != ChronikTxEventKind.confirmed) {
        await _refreshWatchedTransaction(event.txid);
      }
      // Reconcile confirmations with the branch snapshot in one refresh.
      await _refreshFromNotification();
    } else if (msg.hasBlock()) {
      await _refreshFromNotification();
    }
  }

  Future<void> _updateWatchedTransactionStatus(
    Uint8List txid,
    TxStatus status,
  ) => _withWalletState(() async {
    if (_closed) return;
    final id = HEX.encode(txid);
    var changed = false;
    for (final payments in [_pending, _locatedPayments]) {
      final payment = payments[id];
      if (payment == null || payment.status == status) continue;
      payments[id] = _Pending(payment.spent, payment.outputs, status: status);
      changed = true;
    }
    _indexedPending.updateAll((key, entry) {
      if (!key.startsWith('$id:') || entry.status == status) return entry;
      changed = true;
      return (coin: entry.coin, status: status);
    });
    if (_txHistory[id] case final existing? when existing.status != status) {
      _txHistory[id] = existing.copyWith(status: status);
      if (!_txStatusController.isClosed) {
        _txStatusController.add((txid: existing.txid, status: status));
      }
      changed = true;
    }
    if (changed) refreshBalanceLocal();
  });

  Future<void> _refreshWatchedTransaction(Uint8List txid) async {
    try {
      await _withWalletState(() async {
        V2ChronikTx? tx;
        try {
          tx = await _requireChronik().tx(txid);
        } on ChronikV2Exception catch (error) {
          if (error.statusCode != 404) rethrow;
        }
        final id = HEX.encode(txid);
        if (tx == null || tx.isConfirmed) {
          _pending.remove(id);
          _locatedPayments.remove(id);
          _indexedPending.removeWhere((key, _) => key.startsWith('$id:'));
        } else if (_reservations.containsKey(id)) {
          _locatedPayments[id] = _pendingFromIndex(tx);
        } else {
          _pending[id] = _pendingFromIndex(tx);
        }
        refreshBalanceLocal();
      });
    } catch (error) {
      updateBalance(WalletBalance(error: error));
    }
  }

  _Pending _pendingFromIndex(
    V2ChronikTx tx, {
    Map<String, V2KeyPair>? paymentCodeSpendKeys,
  }) {
    final spendKeys = paymentCodeSpendKeys ?? _paymentCodeSpendKeys;
    final outputs = <V2SpendableCoin>[];
    for (var i = 0; i < tx.outputs.length; i++) {
      final out = tx.outputs[i];
      if (out == null || out.branches.length != 1) continue;
      final key = _keyForBranchRoot(out.branches.single, spendKeys);
      if (key == null) continue;
      outputs.add(
        V2SpendableCoin(txid: tx.txid, outIndex: i, output: out, key: key),
      );
    }
    return _Pending(
      {for (final s in tx.spent) s.key},
      outputs,
      status: tx.status,
    );
  }

  Future<void> _refreshFromNotification() async {
    if (_closed) return;
    if (_refreshing) {
      _refreshAgain = true;
      return;
    }
    _refreshing = true;
    try {
      do {
        _refreshAgain = false;
        await updateUtxosChronik();
        refreshBalanceLocal();
      } while (_refreshAgain && !_closed);
    } catch (error) {
      updateBalance(WalletBalance(error: error));
    } finally {
      _refreshing = false;
    }
  }

  Future<void> updateUtxosChronik() => _withWalletState(_updateUtxosChronik);

  Future<void> _updateUtxosChronik() async {
    final chronik = _requireChronik();
    // All of it belongs to one view, so a new block starts all of it again.
    await chronik.acrossBlocks(() => _readUtxosChronik(chronik));
  }

  Future<void> _readUtxosChronik(ChronikV2Client chronik) async {
    if (!chronik.isPublic && chronik.regtestProfile == null) {
      await chronik.verifyIdentity();
    }
    await _loadReservations();
    await _loadSites();
    final paymentKeys = keys.paymentCodeKeys;
    LotusPaymentCodeRecovery? paymentRecovery;
    final recoveredSpendKeys = <String, V2KeyPair>{};
    var handedOffSpendKeys = false;
    try {
      final cachedNotifications = paymentKeys == null
          ? const <String>[]
          : await _loadPaymentCodeNotifications();
      if (paymentKeys != null) {
        final descriptor = paymentCodeNetwork;
        final pinned =
            chronik.isPublic || chronik.regtestProfile != null;
        paymentRecovery = pinned
            ? await fetchPinnedLotusPaymentCodeRecovery(
                chronik,
                paymentKeys,
                knownNotificationOutpoints: cachedNotifications,
              )
            : await fetchLotusPaymentCodeRecovery(
                chronik.nativeExplorerBase,
                descriptor,
                LotusPaymentCodeBinding.forNetwork(descriptor),
                paymentKeys,
                client: _paymentCodeHttpClient,
                knownNotificationOutpoints: cachedNotifications,
              );
        for (final target in [
          ...paymentRecovery.targets,
          for (final pending in paymentRecovery.pendingTargets) pending.target,
        ]) {
          final secret = target.destinationSecret;
          if (secret == null) {
            throw StateError('Recovered payment omitted its spend key');
          }
          final spendKey = V2KeyPair.fromSecret(secret);
          final root = HEX.encode(spendKey.branchRootFor(keys.commitments));
          if (root != HEX.encode(target.destinationRoot)) {
            spendKey.destroy();
            throw StateError(
              'Recovered payment spend key does not match target',
            );
          }
          if (recoveredSpendKeys.containsKey(root)) {
            spendKey.destroy();
          } else {
            recoveredSpendKeys[root] = spendKey;
          }
        }
      }
      final roots = [
        ...keys.branchRoots,
        for (final root in _siteKeys.keys) HEX.decode(root),
        for (final root in recoveredSpendKeys.keys) HEX.decode(root),
      ];
      final page = paymentRecovery == null
          ? await chronik.branchUtxos(roots, maxRestarts: 0)
          : await chronik.branchUtxosAtSnapshot(
              roots,
              snapshotToken: paymentRecovery.snapshotToken,
            );
      final next = <String, V2SpendableCoin>{
        for (final output in page.confirmedUtxos)
          _key(output.txid, output.outIndex): ?_ownedOutput(
            output,
            recoveredSpendKeys,
          ),
      };
      final nextIndexedPending = <String, _WalletCoin>{
        for (final output in page.unconfirmedUtxos)
          if (_ownedOutput(output, recoveredSpendKeys) case final coin?)
            _key(coin.txid, coin.outIndex): (coin: coin, status: output.status),
      };
      final located = <String, _Pending>{};
      final nextReservations = {..._reservations};
      for (final entry in _reservations.entries) {
        final V2ChronikTx tx;
        try {
          tx = await chronik.tx(HEX.decode(entry.key));
        } on ChronikV2Exception catch (error) {
          if (error.statusCode != 404 || entry.value.inputs == null) rethrow;
          // Missing is ambiguous. Keep durable inputs reserved without exposing
          // change until the node positively reports the transaction again, or
          // until it can never be mined.
          if (await _isLost(chronik, entry.key, entry.value, {
            ...next.keys,
            ...nextIndexedPending.keys,
          })) {
            nextReservations.remove(entry.key);
            _txHistory.remove(entry.key);
          }
          continue;
        }
        final pending = _pendingFromIndex(
          tx,
          paymentCodeSpendKeys: recoveredSpendKeys,
        );
        final inputs = entry.value.inputs;
        if (inputs != null && !setEquals(inputs, pending.spent)) {
          throw StateError(
            'Indexed payment inputs differ from the reservation',
          );
        }
        if (tx.height case final height?) {
          if (height > page.tipHeight || pending.spent.any(next.containsKey)) {
            continue;
          }
          located[entry.key] = _Pending(pending.spent, const []);
          if (entry.value.accepted &&
              page.tipHeight - height + 1 >= _settledConfirmations) {
            nextReservations.remove(entry.key);
          }
        } else {
          located[entry.key] = pending;
        }
      }

      final nextPending = <String, _Pending>{};
      for (final entry in _pending.entries) {
        final txid = entry.key;
        if (_reservations.containsKey(txid)) continue;
        try {
          final tx = await chronik.tx(HEX.decode(txid));
          if (!tx.isConfirmed) {
            nextPending[txid] = _pendingFromIndex(
              tx,
              paymentCodeSpendKeys: recoveredSpendKeys,
            );
          }
        } on ChronikV2Exception catch (e) {
          if (e.statusCode != 404) {
            // The branch snapshot can still update. Retain the known spend
            // until a later lookup can settle it or verify its change.
            nextPending[txid] = _Pending(entry.value.spent, const []);
          }
        }
      }
      // Apply recovered notifications and keys after reconciling pending payments.
      if (paymentRecovery != null) {
        await _savePaymentCodeNotifications(
          paymentRecovery.activeNotificationOutpoints,
        );
      }
      if (nextReservations.length != _reservations.length) {
        await _saveReservations(nextReservations);
      }
      final oldPaymentKeys = _paymentCodeSpendKeys.values.toSet();
      _paymentCodeSpendKeys
        ..clear()
        ..addAll(recoveredSpendKeys);
      handedOffSpendKeys = true;
      _locatedPayments
        ..clear()
        ..addEntries(
          located.entries.where(
            (entry) => _reservations.containsKey(entry.key),
          ),
        );
      _confirmed
        ..clear()
        ..addAll(next);
      _indexedPending
        ..clear()
        ..addAll(nextIndexedPending);
      _indexedSpent
        ..clear()
        ..addAll(page.unconfirmedSpentOutpoints);
      _pending
        ..clear()
        ..addAll(nextPending);
      for (final oldKey in oldPaymentKeys) {
        oldKey.destroy();
      }
      _tipHeight = page.tipHeight;
      final tip = page.tip;
      _confirmedTip = tip == null
          ? null
          : (height: page.tipHeight, blockId: HEX.encode(tip));
    } finally {
      for (final target in paymentRecovery?.targets ?? const []) {
        target.destroy();
      }
      for (final pending in paymentRecovery?.pendingTargets ?? const []) {
        pending.target.destroy();
      }
      if (!handedOffSpendKeys) {
        for (final key in recoveredSpendKeys.values) {
          key.destroy();
        }
      }
    }
  }

  /// A payment that the index does not know: sends its bytes again. It is lost
  /// if the node refuses them, for example because it spends the change of a bid
  /// and a higher bid was mined instead. A payment without stored bytes is lost
  /// when one of its coins is no longer [unspent].
  Future<bool> _isLost(
    ChronikV2Client chronik,
    String txid,
    _PaymentReservation payment,
    Set<String> unspent,
  ) async {
    final wire = payment.wire;
    if (wire == null) {
      return payment.accepted && !unspent.containsAll(payment.inputs!);
    }
    try {
      await chronik.broadcastUntilKnown(
        Uint8List.fromList(HEX.decode(wire)),
        Uint8List.fromList(HEX.decode(txid)),
        attempts: 1,
      );
      return false;
    } on ChronikV2Exception {
      return true;
    } catch (_) {
      return false;
    }
  }

  V2SpendableCoin? _ownedOutput(
    V2ChronikUtxo output,
    Map<String, V2KeyPair> paymentCodeSpendKeys,
  ) {
    if (output.output.branches.length != 1) return null;
    final key = _keyForBranchRoot(
      output.output.branches.single,
      paymentCodeSpendKeys,
    );
    if (key == null) return null;
    return V2SpendableCoin(
      txid: output.txid,
      outIndex: output.outIndex,
      output: output.output,
      key: key,
      height: output.isConfirmed ? output.height : null,
      isCoinbase: output.isCoinbase,
      expiryHeight: output.expiryHeight,
    );
  }

  V2KeyPair? _keyForBranchRoot(
    List<int> root,
    Map<String, V2KeyPair> paymentCodeSpendKeys,
  ) {
    final regular = keys.byBranchRoot(root);
    final hex = HEX.encode(root);
    return regular?.key ?? _siteKeys[hex] ?? paymentCodeSpendKeys[hex];
  }

  /// Coins to consider for a payment. Selection checks coinbase maturity.
  List<V2SpendableCoin> get spendableCoins => [
    for (final entry in _availableCoins()) entry.coin,
  ];

  Iterable<_WalletCoin> _availableCoins() {
    final hidden = _reservations.keys.toSet()..removeAll(_locatedPayments.keys);
    bool blockedByParent(String input) =>
        hidden.contains(input.split(':').first);
    var added = true;
    while (added) {
      added = false;
      for (final payments in [_pending, _locatedPayments]) {
        for (final entry in payments.entries) {
          if (entry.value.spent.any(blockedByParent) && hidden.add(entry.key)) {
            added = true;
          }
        }
      }
    }
    final pending = [
      for (final entry in _pending.entries)
        if (!_reservations.containsKey(entry.key) &&
            !hidden.contains(entry.key))
          entry.value,
      for (final entry in _locatedPayments.entries)
        if (!hidden.contains(entry.key)) entry.value,
    ];
    final spent = {
      ..._indexedSpent,
      for (final payment in pending) ...payment.spent,
      for (final entry in _reservations.entries)
        ...entry.value.inputs ??
            _locatedPayments[entry.key]?.spent ??
            const <String>{},
    };
    final coins = <String, _WalletCoin>{
      for (final p in pending)
        for (final o in p.outputs)
          _key(o.txid, o.outIndex): (coin: o, status: p.status),
      for (final entry in _indexedPending.entries)
        if (!blockedByParent(entry.key)) entry.key: entry.value,
      // A confirmed entry wins over the same pending output.
      for (final entry in _confirmed.entries)
        entry.key: (coin: entry.value, status: TxStatus.TX_STATUS_CONFIRMED),
    };
    coins.removeWhere(
      (key, entry) =>
          spent.contains(key) || !entry.coin.isKeyHashCoinFor(keys.commitments),
    );
    return coins.values;
  }

  void _syncTxHistory() {
    final previousStatuses = <String, TxStatus>{
      for (final entry in _txHistory.entries) entry.key: entry.value.status,
    };

    final confirmedByTx = <String, List<V2SpendableCoin>>{};
    for (final coin in _confirmed.values) {
      if (!coin.isKeyHashCoinFor(keys.commitments)) continue;
      confirmedByTx.putIfAbsent(HEX.encode(coin.txid), () => []).add(coin);
    }
    for (final entry in confirmedByTx.entries) {
      final txidHex = entry.key;
      final coins = entry.value;
      final totalValue = coins.fold(
        BigInt.zero,
        (sum, coin) => sum + coin.output.value,
      );
      final height = coins.first.height;
      final existing = _txHistory[txidHex];
      if (existing != null && existing.amountAtoms < BigInt.zero) {
        _txHistory[txidHex] = existing.copyWith(
          status: TxStatus.TX_STATUS_CONFIRMED,
          height: height ?? existing.height,
        );
      } else {
        _txHistory[txidHex] = WalletTxRecord(
          txid: receiptTransactionId(coins.first.txid),
          amountAtoms: totalValue,
          status: TxStatus.TX_STATUS_CONFIRMED,
          height: height,
          timestamp: existing?.timestamp,
          counterpartyAddress: existing?.counterpartyAddress,
          memo: existing?.memo,
        );
      }
    }

    final pendingByTx = <String, List<_WalletCoin>>{};
    for (final entry in _indexedPending.values) {
      if (!entry.coin.isKeyHashCoinFor(keys.commitments)) continue;
      final txidHex = HEX.encode(entry.coin.txid);
      if (confirmedByTx.containsKey(txidHex)) continue;
      pendingByTx.putIfAbsent(txidHex, () => []).add(entry);
    }
    for (final entry in pendingByTx.entries) {
      final txidHex = entry.key;
      final coins = entry.value;
      final totalValue = coins.fold(
        BigInt.zero,
        (sum, item) => sum + item.coin.output.value,
      );
      final status = coins.any((c) => c.status == TxStatus.TX_STATUS_FROZEN)
          ? TxStatus.TX_STATUS_FROZEN
          : coins.first.status;
      final existing = _txHistory[txidHex];
      if (existing != null && existing.amountAtoms < BigInt.zero) {
        _txHistory[txidHex] = existing.copyWith(status: status);
      } else {
        _txHistory[txidHex] = WalletTxRecord(
          txid: receiptTransactionId(coins.first.coin.txid),
          amountAtoms: totalValue,
          status: status,
          timestamp: existing?.timestamp ?? DateTime.now().toUtc(),
          counterpartyAddress: existing?.counterpartyAddress,
          memo: existing?.memo,
        );
      }
    }

    for (final payments in [_pending, _locatedPayments]) {
      for (final entry in payments.entries) {
        final txidHex = entry.key;
        if (confirmedByTx.containsKey(txidHex)) continue;
        final payment = entry.value;
        final existing = _txHistory[txidHex];
        if (existing != null) {
          if (existing.status != payment.status) {
            _txHistory[txidHex] = existing.copyWith(status: payment.status);
          }
        } else if (payment.outputs.isNotEmpty) {
          final totalValue = payment.outputs.fold(
            BigInt.zero,
            (sum, coin) => sum + coin.output.value,
          );
          _txHistory[txidHex] = WalletTxRecord(
            txid: receiptTransactionId(payment.outputs.first.txid),
            amountAtoms: totalValue,
            status: payment.status,
            timestamp: DateTime.now().toUtc(),
          );
        }
      }
    }

    // Mark previously pending outgoing sends as confirmed once settled.
    for (final entry in _txHistory.entries.toList()) {
      final txidHex = entry.key;
      final record = entry.value;
      if (record.amountAtoms < BigInt.zero &&
          record.pending &&
          !_pending.containsKey(txidHex) &&
          !_locatedPayments.containsKey(txidHex) &&
          !pendingByTx.containsKey(txidHex) &&
          !_reservations.containsKey(txidHex)) {
        _txHistory[txidHex] = record.copyWith(
          status: TxStatus.TX_STATUS_CONFIRMED,
          height: record.height ?? (_tipHeight > 0 ? _tipHeight : null),
        );
      }
    }

    if (!_txStatusController.isClosed) {
      for (final entry in _txHistory.entries) {
        final prev = previousStatuses[entry.key];
        if (prev != entry.value.status) {
          _txStatusController.add((
            txid: entry.value.txid,
            status: entry.value.status,
          ));
        }
      }
    }
  }

  void refreshBalanceLocal() {
    _syncTxHistory();
    final confirmed = _confirmed.values
        .where((coin) => coin.isKeyHashCoinFor(keys.commitments))
        .fold(BigInt.zero, (sum, coin) => sum + coin.output.value);
    _balance = BigInt.zero;
    var unconfirmed = BigInt.zero;
    var frozen = BigInt.zero;
    for (final entry in _availableCoins()) {
      final value = entry.coin.output.value;
      _balance += value;
      if (entry.status == TxStatus.TX_STATUS_UNCONFIRMED) unconfirmed += value;
      if (entry.status == TxStatus.TX_STATUS_FROZEN) frozen += value;
    }
    if (_socket != null) {
      // Keep pending balances current against nodes that only expose status over HTTP.
      if (_indexedPending.isNotEmpty ||
          _pending.isNotEmpty ||
          _indexedSpent.isNotEmpty ||
          _locatedPayments.values.any(
            (payment) => payment.outputs.isNotEmpty,
          )) {
        _startPolling();
      } else {
        _stopPolling();
      }
    }
    updateBalance(
      WalletBalance(
        balance: _balance,
        confirmedBalance: confirmed,
        unconfirmedBalance: unconfirmed,
        frozenBalance: frozen,
      ),
    );
  }

  BigInt balanceSatoshis() => _balance;

  /// Builds and signs a payment. Nothing is reserved here.
  V2BuiltTransaction constructTransaction(List<V2Recipient> recipients) {
    return constructTransactionWithExtras(recipients);
  }

  V2BuiltTransaction constructTransactionWithExtras(
    List<V2Recipient> recipients, {
    List<V2Output> extraOutputs = const [],
    V2FeePolicy? feePolicy,
    BigInt? expectedFee,
  }) {
    _checkPaymentOutputs(recipients, extraOutputs);
    _checkPositiveAmounts(recipients);
    final change = keys.changeKey(_changeCounter);
    if (_explicitProfile case final profile?) {
      return buildV2PaymentForProfile(
        profile: profile,
        coins: spendableCoins,
        recipients: recipients,
        changeKey: change.key,
        tipHeight: _tipHeight,
        auxRand: _auxRand,
        policy: _profilePolicy(feePolicy),
        paymentCodeNotifications: extraOutputs,
        expectedFee: expectedFee,
      );
    }
    return buildV2Payment(
      network: network,
      coins: spendableCoins,
      recipients: recipients,
      changeBranchRoot: change.branchRoot,
      tipHeight: _tipHeight,
      auxRand: _auxRand,
      extraOutputs: extraOutputs,
      policy: feePolicy ?? policy ?? V2FeePolicy.recommended,
      expectedFee: expectedFee,
    );
  }

  /// The fee [constructTransactionWithExtras] would pay, without signing.
  BigInt quoteTransactionWithExtras(
    List<V2Recipient> recipients, {
    List<V2Output> extraOutputs = const [],
    V2FeePolicy? feePolicy,
  }) {
    _checkPaymentOutputs(recipients, extraOutputs);
    _checkPositiveAmounts(recipients);
    if (_explicitProfile case final profile?) {
      return quotePaymentForProfile(
        profile: profile,
        coins: spendableCoins,
        recipients: recipients,
        tipHeight: _tipHeight,
        policy: _profilePolicy(feePolicy),
        paymentCodeNotifications: extraOutputs,
      );
    }
    return quotePayment(
      network: network,
      coins: spendableCoins,
      recipients: recipients,
      tipHeight: _tipHeight,
      extraOutputs: extraOutputs,
      policy: feePolicy ?? policy ?? V2FeePolicy.recommended,
    );
  }

  void _checkPositiveAmounts(List<V2Recipient> recipients) {
    for (final r in recipients) {
      if (r.amount <= BigInt.zero) {
        throw ArgumentError('Positive amounts are required');
      }
    }
  }

  V2FeePolicy _profilePolicy(V2FeePolicy? feePolicy) {
    final selectedPolicy = feePolicy ?? policy;
    if (selectedPolicy == null) {
      throw const V2PaymentException('Payment fees are unavailable.');
    }
    return selectedPolicy;
  }

  void _checkPaymentOutputs(
    List<V2Recipient> recipients,
    List<V2Output> extraOutputs,
  ) {
    if (_explicitProfile == null) return;
    if (recipients.any((r) => r.address.type != V2AddressType.keyHash)) {
      throw const V2PaymentException(
        'This wallet can only send to standard payment addresses.',
      );
    }
    if (extraOutputs.isEmpty) return;
    final binding = LotusPaymentCodeBinding.forNetwork(paymentCodeNetwork);
    final marker = lotusPaymentCodeNotificationMarker(binding);
    if (extraOutputs.any(
      (output) =>
          output.branches.length != 3 ||
          !listEquals(output.branches.first, marker),
    )) {
      throw const V2PaymentException('Invalid payment code notification.');
    }
  }

  Future<String?> _reconcileUncertain(ChronikV2Client client) async {
    await _loadReservations();
    final uncertain = _reservations.entries
        .where((entry) => !entry.value.accepted)
        .firstOrNull;
    if (uncertain == null) return null;
    try {
      final txid = HEX.decode(uncertain.key);
      V2ChronikTx transaction;
      try {
        transaction = await client.tx(txid);
      } on ChronikV2Exception catch (error) {
        if (error.statusCode != 404) rethrow;
        // The payment may never have arrived. This sends it again.
        if (await _isLost(client, uncertain.key, uncertain.value, const {})) {
          await _saveReservations({..._reservations}..remove(uncertain.key));
          refreshBalanceLocal();
          return null;
        }
        transaction = await client.tx(txid);
      }
      final pending = _pendingFromIndex(transaction);
      final inputs = uncertain.value.inputs;
      if (inputs != null && !setEquals(inputs, pending.spent)) {
        throw StateError('Indexed payment inputs differ from the reservation');
      }
      if (transaction.isConfirmed) {
        await _updateUtxosChronik();
      } else {
        _locatedPayments[uncertain.key] = pending;
      }
      // Keep the accepted reservation durable before releasing the send fence,
      // even when Chronik has only indexed it in the mempool.
      await _saveReservations({
        ..._reservations,
        uncertain.key: _PaymentReservation(
          pending.spent,
          accepted: true,
          wire: uncertain.value.wire,
        ),
      });
      refreshBalanceLocal();
      return receiptTransactionId(txid);
    } catch (_) {
      throw const PendingPaymentException();
    }
  }

  /// Looks up an earlier payment, and sends its bytes again if the node does not
  /// have it. Never makes another payment.
  Future<String?> checkPendingPayment() async {
    if (_sending || _closed) throw const PendingPaymentException();
    _sending = true;
    try {
      return await _withWalletState(() async {
        final client = _requireChronik();
        await client.verifyIdentity();
        return _reconcileUncertain(client);
      });
    } finally {
      _sending = false;
    }
  }

  /// Signs, submits once, and records the transaction for balance tracking.
  ///
  /// [expectedFee] is the fee the user reviewed, from [quoteTransaction].
  /// Nothing is signed if the live fee is higher ([PaymentFeeChangedException]) or
  /// above the SDK's hard ceiling ([PaymentFeeExceededException]).
  Future<V2BuiltTransaction> sendTransaction(
    V2Address recipient,
    BigInt amount, {
    BigInt? expectedFee,
  }) => _sendTransaction([
    V2Recipient(recipient, amount),
  ], expectedFee: expectedFee);

  /// The fee [sendTransaction] would pay now, at the node's current rate.
  Future<BigInt> quoteTransaction(V2Address recipient, BigInt amount) =>
      _quoteTransaction([V2Recipient(recipient, amount)]);

  /// Signs and submits a single atomic multi-output native transaction.
  Future<V2BuiltTransaction> sendMultiRecipientTransaction(
    List<V2Recipient> recipients, {
    List<V2Output> extraOutputs = const [],
    BigInt? expectedFee,
  }) {
    if (recipients.isEmpty) {
      throw ArgumentError('At least one recipient is required');
    }
    return _sendTransaction(
      recipients,
      extraOutputs: extraOutputs,
      expectedFee: expectedFee,
    );
  }

  /// Sends to a type-2 payment code and adds the public ephemeral notification
  /// burn to the same transaction as the ordinary one-time destination output.
  Future<V2BuiltTransaction> sendPaymentCodeTransaction(
    LotusPaymentCode paymentCode,
    BigInt amount, {
    BigInt? expectedFee,
  }) {
    final (recipient, notification) = _paymentCodeOutputs(paymentCode, amount);
    return _sendTransaction(
      [recipient],
      extraOutputs: [notification],
      expectedFee: expectedFee,
    );
  }

  /// The fee [sendPaymentCodeTransaction] would pay now. Every payment to a
  /// code has the same size, so a fresh one-time destination prices it.
  Future<BigInt> quotePaymentCodeTransaction(
    LotusPaymentCode paymentCode,
    BigInt amount,
  ) {
    final (recipient, notification) = _paymentCodeOutputs(paymentCode, amount);
    return _quoteTransaction([recipient], extraOutputs: [notification]);
  }

  (V2Recipient, V2Output) _paymentCodeOutputs(
    LotusPaymentCode paymentCode,
    BigInt amount,
  ) {
    final descriptor = paymentCodeNetwork;
    final binding = LotusPaymentCodeBinding.forNetwork(descriptor);
    final ephemeral = _secureEphemeralScalar();
    try {
      final target = createLotusPaymentCodePayment(
        descriptor,
        binding,
        paymentCode,
        ephemeral,
      );
      final destination = V2Address.decode(
        target.destinationAddress,
        network: network,
      );
      final notification = V2Output(
        flags: V2OutputFlags.isBurn,
        value: BigInt.zero,
        branches: target.notificationBranches,
        paths: const [],
      );
      return (V2Recipient(destination, amount), notification);
    } finally {
      ephemeral.fillRange(0, ephemeral.length, 0);
    }
  }

  Future<BigInt> _quoteTransaction(
    List<V2Recipient> recipients, {
    List<V2Output> extraOutputs = const [],
  }) async {
    _checkPaymentOutputs(recipients, extraOutputs);
    if (recipients.any((recipient) => recipient.address.network != network)) {
      throw ArgumentError('Address is for another network');
    }
    if (_closed) throw const PendingPaymentException();
    return _withWalletState(() async {
      final client = _requireChronik();
      await client.verifyIdentity();
      return quoteTransactionWithExtras(
        recipients,
        extraOutputs: extraOutputs,
        feePolicy: _explicitProfile == null && policy != null
            ? policy
            : await _indexedSendPolicy(client),
      );
    });
  }

  Future<V2FeePolicy> _indexedSendPolicy(ChronikV2Client client) async {
    var quote = await client.feeParameters();
    final pinned =
        client.isPublic || client.regtestCheckpointRpc != null;
    if (quote is ChronikFeeQuote &&
        (pinned || _confirmedTip != null) &&
        quote.reportedTip != _confirmedTip) {
      await _updateUtxosChronik();
      quote = await client.feeParameters();
      if (quote is! ChronikFeeQuote || quote.reportedTip != _confirmedTip) {
        throw StateError(
          'The wallet is still updating. Try again in a moment.',
        );
      }
    }
    return V2FeePolicy.indexed(quote);
  }

  Future<V2BuiltTransaction> _sendTransaction(
    List<V2Recipient> recipients, {
    List<V2Output> extraOutputs = const [],
    BigInt? expectedFee,
  }) async {
    _checkPaymentOutputs(recipients, extraOutputs);
    if (recipients.any((recipient) => recipient.address.network != network)) {
      throw ArgumentError('Address is for another network');
    }
    if (_sending || _closed) throw const PendingPaymentException();
    _sending = true;
    try {
      return await _withWalletState(() async {
        final client = _requireChronik();
        await client.verifyIdentity();
        if (await _reconcileUncertain(client) case final recovered?) {
          throw PendingPaymentException(recoveredTxid: recovered);
        }
        if (_reservations.length >= _maxReservations) {
          throw const V2PaymentException(
            'Waiting for earlier payments to settle.',
          );
        }
        final built = constructTransactionWithExtras(
          recipients,
          extraOutputs: extraOutputs,
          feePolicy: _explicitProfile == null && policy != null
              ? policy
              : await _indexedSendPolicy(client),
          expectedFee: expectedFee,
        );
        final txidHex = HEX.encode(built.txid);
        final spent = {
          for (final coin in built.spent) _key(coin.txid, coin.outIndex),
        };
        final wire = HEX.encode(built.wire);
        await _saveReservations({
          ..._reservations,
          txidHex: _PaymentReservation(spent, accepted: false, wire: wire),
        });
        try {
          await client.broadcastVerified(built.wire, built.txid);
        } on ChronikV2Exception catch (error) {
          // The node's explicit pre-acceptance rejection is the only response
          // that permits a new attempt. Ambiguous or already-known responses
          // must reconcile before an unrelated send can proceed.
          if (error.isRefusal) {
            await _saveReservations({..._reservations}..remove(txidHex));
            refreshBalanceLocal();
            rethrow;
          }
          throw const PendingPaymentException();
        } catch (_) {
          throw const PendingPaymentException();
        }
        _changeCounter++;
        final outputs = <V2SpendableCoin>[];
        for (var i = 0; i < built.tx.outputs.length; i++) {
          final out = built.tx.outputs[i];
          if (out.isBurn || out.branches.length != 1) continue;
          final key = keys.byBranchRoot(out.branches.single);
          if (key == null) continue;
          outputs.add(
            V2SpendableCoin(
              txid: built.txid,
              outIndex: i,
              output: out,
              key: key.key,
            ),
          );
        }
        _locatedPayments[txidHex] = _Pending(spent, outputs);
        final spentValue = built.spent.fold(
          BigInt.zero,
          (sum, coin) => sum + coin.output.value,
        );
        final changeValue = outputs.fold(
          BigInt.zero,
          (sum, coin) => sum + coin.output.value,
        );
        final outgoingRecord = WalletTxRecord(
          txid: receiptTransactionId(built.txid),
          amountAtoms: changeValue - spentValue,
          status: TxStatus.TX_STATUS_UNCONFIRMED,
          timestamp: DateTime.now().toUtc(),
          counterpartyAddress: recipients.isNotEmpty
              ? recipients.first.address.encode()
              : null,
        );
        _txHistory[txidHex] = outgoingRecord;
        if (!_txStatusController.isClosed) {
          _txStatusController.add((
            txid: outgoingRecord.txid,
            status: outgoingRecord.status,
          ));
        }
        try {
          await _saveReservations({
            ..._reservations,
            txidHex: _PaymentReservation(spent, accepted: true, wire: wire),
          });
        } catch (_) {
          // The prepared reservation has not been removed. Reconcile the
          // original TxID before any later send if acknowledgement storage fails.
        }
        refreshBalanceLocal();
        return built;
      });
    } finally {
      _sending = false;
    }
  }

  /// Prepares an ABI-driven contract transaction plan on this wallet's network
  /// (or an explicit [chainId] override for deterministic offline testing),
  /// including optional read-only inputs ([reads]).
  LotusContractCallPlan prepareContractCall({
    required List<LotusTxInputSpec> inputs,
    List<LotusReadInput> reads = const [],
    required List<V2Output> outputs,
    List<int>? chainId,
    BigInt? lock,
  }) => prepareContractTransaction(
    chainId: chainId ?? network.chainId,
    inputs: inputs,
    reads: reads,
    outputs: outputs,
    lock: lock,
  );

  /// Estimates the static VM compute cost and required fee for a prepared
  /// contract call [plan], accounting for read-only inputs (+41 wire bytes
  /// each, no dust removal credit) and exact scheme-specific signature
  /// placeholder sizes.
  FeeRequirement estimateContractCallFee(
    LotusContractCallPlan plan, {
    FeePolicy? feePolicy,
  }) {
    final rates = policy?.feeParameters;
    final resolved =
        feePolicy ?? (rates != null ? FeePolicy(parameters: rates) : null);
    if (resolved == null) {
      throw ArgumentError(
        'A FeePolicy (or indexed wallet fee policy) is required to estimate '
        'contract call fees',
      );
    }
    return plan.estimateFee(resolved);
  }

  /// Prepares and prices an ABI-driven contract call without signing it,
  /// accounting for read-only inputs ([reads]) and exact signature placeholder
  /// sizes.
  FeeRequirement quoteContractCall({
    required List<LotusTxInputSpec> inputs,
    List<LotusReadInput> reads = const [],
    required List<V2Output> outputs,
    FeePolicy? feePolicy,
    List<int>? chainId,
    BigInt? lock,
  }) {
    final plan = prepareContractCall(
      inputs: inputs,
      reads: reads,
      outputs: outputs,
      chainId: chainId,
      lock: lock,
    );
    return estimateContractCallFee(plan, feePolicy: feePolicy);
  }

  /// Signs every signature request in [plan] using the matching key from this
  /// wallet's derived HD keys (resolved by `expectedPublicKey` or spent coin
  /// `branchRoot`), [extraKeys] (secp256k1 keys keyed by request key or hex
  /// public key), [schemeKeys] (`LotusSchemeKeyPair` keyed by request key or
  /// hex public key, e.g. for `p256-signature` or `secp256k1-ecdsa-signature`),
  /// or [signExternal] for externally signed schemes (`ed25519-signature`,
  /// `ml-dsa-*`).
  ///
  /// Fails closed with [UnsupportedSignatureSchemeException] for
  /// `shrincs-signature`, unknown schemes, or schemes without a local Dart
  /// signer when [signExternal] is omitted.
  LotusFinalizedContractTx signContractCall(
    LotusContractCallPlan plan, {
    Map<String, V2KeyPair> extraKeys = const {},
    Map<String, LotusSchemeKeyPair> schemeKeys = const {},
    Uint8List? Function(LotusSignatureRequest request)? signExternal,
  }) => signContractTransaction(
    plan,
    auxRand: _auxRand,
    signExternal: signExternal,
    resolveSchemeKey: (req) {
      if (schemeKeys.containsKey(req.key)) return schemeKeys[req.key]!;
      final expectedPk = req.expectedPublicKey;
      if (expectedPk != null) {
        final pkHex = HEX.encode(expectedPk);
        if (schemeKeys.containsKey(pkHex)) return schemeKeys[pkHex]!;
      }
      return null;
    },
    resolveKey: (req) {
      if (extraKeys.containsKey(req.key)) return extraKeys[req.key]!;
      final expectedPk = req.expectedPublicKey;
      if (expectedPk != null) {
        final pkHex = HEX.encode(expectedPk);
        if (extraKeys.containsKey(pkHex)) return extraKeys[pkHex]!;
        if (req.effectiveEncoding == secp256k1EcdsaSignatureEncoding) {
          final walletKey = keys.byCompressedPublicKey(expectedPk);
          if (walletKey != null) return walletKey.key;
        } else {
          final walletKey = keys.byXOnlyPublicKey(expectedPk);
          if (walletKey != null) return walletKey.key;
        }
      }
      final coin = plan.resolvedCoins[req.inputIndex];
      if (coin != null && req.effectiveEncoding == bip340SignatureEncoding) {
        final inp = plan.unsignedTx.inputs[req.inputIndex];
        final branchIdx = coin.paths[inp.pathIndex][req.witnessIndex];
        final walletKey = keys.byBranchRoot(coin.branches[branchIdx]);
        if (walletKey != null) return walletKey.key;
      }
      throw StateError(
        'No signing key available in Vase wallet for request "${req.key}" '
        '(${req.effectiveEncoding})',
      );
    },
  );
}
