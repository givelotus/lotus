import 'dart:async';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'keys.dart';

class WalletBalance {
  BigInt? balance;
  dynamic error;

  WalletBalance({this.balance, this.error});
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

/// A transaction this wallet has seen in the mempool (or sent itself) that
/// the confirmed-only `/v2` index does not yet reflect.
class _Pending {
  _Pending(this.spent, this.outputs);
  final Set<String> spent;
  final List<V2SpendableCoin> outputs;
}

Uint8List _secureAux() {
  final r = Random.secure();
  return Uint8List.fromList(List.generate(32, (_) => r.nextInt(256)));
}

/// A V2 single-key wallet over Chronik.
///
/// Balance = confirmed outputs paying the wallet's branch roots, minus those
/// spent by pending transactions, plus pending outputs paying the wallet.
/// Pending state comes from `v2-branch` WebSocket notifications (both receive
/// and spend sides) and from this wallet's own broadcasts.
class Wallet {
  Wallet(
    this.keys, {
    this.chronik,
    this.balanceUpdateHandler,
    WalletSocketFactory? socketFactory,
    this.policy = V2FeePolicy.recommended,
    Uint8List Function()? auxRand,
    this.reconnectDelay = const Duration(seconds: 5),
  }) : _socketFactory = socketFactory ?? connectWalletSocket,
       _auxRand = auxRand ?? _secureAux;

  Keys keys;

  /// Null when the build has no Chronik V2 URL: the wallet then fails
  /// closed (no balance, no sends) instead of using another endpoint.
  final ChronikV2Client? chronik;
  BalanceUpdateHandler? balanceUpdateHandler;
  final V2FeePolicy policy;
  final Duration reconnectDelay;
  final WalletSocketFactory _socketFactory;
  final Uint8List Function() _auxRand;

  V2Network get network => keys.network;

  final Map<String, V2SpendableCoin> _confirmed = {};
  final Map<String, _Pending> _pending = {};
  int _tipHeight = 0;
  int _changeCounter = 0;
  BigInt _balance = BigInt.zero;

  WalletSocket? _socket;
  StreamSubscription<List<int>>? _socketSubscription;
  Timer? _reconnect;
  bool _closed = false;

  bool _refreshing = false;
  bool _refreshAgain = false;

  int get tipHeight => _tipHeight;

  ChronikV2Client _requireChronik() =>
      chronik ?? (throw StateError('No Chronik V2 server is configured'));

  static String _key(List<int> txid, int index) => '${HEX.encode(txid)}:$index';

  void updateBalance(WalletBalance update) =>
      balanceUpdateHandler?.call(update);

  /// Starts the WebSocket and the first refresh. Errors are reported through
  /// [balanceUpdateHandler]; the previous coin set is kept.
  void initialize() {
    if (chronik == null) {
      updateBalance(
        WalletBalance(error: StateError('No Chronik V2 server is configured')),
      );
      return;
    }
    unawaited(_connect());
    unawaited(_refreshFromNotification());
  }

  Future<void> close() async {
    _closed = true;
    _reconnect?.cancel();
    await _socketSubscription?.cancel();
    await _socket?.close();
  }

  Future<void> _connect() async {
    if (_closed) return;
    try {
      final socket = await _socketFactory(_requireChronik().webSocketUri);
      if (_closed) {
        await socket.close();
        return;
      }
      _socket = socket;
      for (final root in keys.branchRoots) {
        socket.send(v2BranchSubscription(root));
      }
      socket.send(v2BlocksSubscription());
      _socketSubscription = socket.messages.listen(
        (bytes) => unawaited(handleSocketMessage(bytes)),
        onError: (Object error) => _scheduleReconnect(error),
        onDone: () => _scheduleReconnect(null),
      );
      unawaited(_refreshFromNotification());
    } catch (error) {
      _scheduleReconnect(error);
    }
  }

  void _scheduleReconnect(Object? error) {
    if (error != null) updateBalance(WalletBalance(error: error));
    _socket = null;
    if (_closed) return;
    _reconnect?.cancel();
    _reconnect = Timer(reconnectDelay, () => unawaited(_connect()));
  }

  /// Applies one `WsMsg` from Chronik.
  @visibleForTesting
  Future<void> handleSocketMessage(List<int> bytes) async {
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
      final txid = Uint8List.fromList(msg.tx.txid);
      switch (msg.tx.msgType) {
        case TxMsgType.TX_ADDED_TO_MEMPOOL:
          await _trackPending(txid);
        case TxMsgType.TX_REMOVED_FROM_MEMPOOL:
        case TxMsgType.TX_INVALIDATED:
          _pending.remove(HEX.encode(txid));
          refreshBalanceLocal();
          await _refreshFromNotification();
        default:
          await _refreshFromNotification();
      }
    } else if (msg.hasBlock()) {
      await _refreshFromNotification();
    }
  }

  Future<void> _trackPending(Uint8List txid) async {
    try {
      final tx = await _requireChronik().tx(txid);
      if (tx.isConfirmed) {
        await _refreshFromNotification();
        return;
      }
      final outputs = <V2SpendableCoin>[];
      for (var i = 0; i < tx.outputs.length; i++) {
        final out = tx.outputs[i];
        if (out == null || out.branches.length != 1) continue;
        final key = keys.byBranchRoot(out.branches.single);
        if (key == null) continue;
        outputs.add(
          V2SpendableCoin(txid: txid, outIndex: i, output: out, key: key.key),
        );
      }
      _pending[HEX.encode(txid)] = _Pending({
        for (final s in tx.spent) _key(s.txid, s.outIndex),
      }, outputs);
      refreshBalanceLocal();
    } catch (error) {
      updateBalance(WalletBalance(error: error));
    }
  }

  Future<void> _refreshFromNotification() async {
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
      } while (_refreshAgain);
    } catch (error) {
      updateBalance(WalletBalance(error: error));
    } finally {
      _refreshing = false;
    }
  }

  /// Replaces the confirmed coin set only after every Chronik request has
  /// succeeded, then drops pending entries Chronik reports as confirmed or no
  /// longer knows (evicted or conflicted).
  Future<void> updateUtxosChronik() async {
    final chronik = _requireChronik();
    final page = await chronik.branchUtxos(keys.branchRoots);
    final next = <String, V2SpendableCoin>{};
    for (final u in page.utxos) {
      if (u.output.branches.length != 1) continue;
      final key = keys.byBranchRoot(u.output.branches.single);
      if (key == null) continue;
      next[_key(u.txid, u.outIndex)] = V2SpendableCoin(
        txid: u.txid,
        outIndex: u.outIndex,
        output: u.output,
        key: key.key,
        height: u.height,
        isCoinbase: u.isCoinbase,
      );
    }
    final settled = <String>{};
    for (final txid in _pending.keys.toList()) {
      try {
        if ((await chronik.tx(HEX.decode(txid))).isConfirmed) settled.add(txid);
      } on ChronikV2Exception catch (e) {
        if (e.statusCode == 404) settled.add(txid);
      }
    }
    _confirmed
      ..clear()
      ..addAll(next);
    _tipHeight = page.tipHeight;
    _pending.removeWhere((txid, _) => settled.contains(txid));
  }

  /// Coins the wallet may spend now, including pending outputs it received.
  List<V2SpendableCoin> get spendableCoins {
    final spent = {for (final p in _pending.values) ...p.spent};
    final coins = <String, V2SpendableCoin>{
      for (final p in _pending.values)
        for (final o in p.outputs) _key(o.txid, o.outIndex): o,
      // A confirmed entry wins over the same pending output.
      ..._confirmed,
    };
    coins.removeWhere((key, _) => spent.contains(key));
    return coins.values.toList();
  }

  void refreshBalanceLocal() {
    _balance = spendableCoins.fold(
      BigInt.zero,
      (sum, c) => sum + c.output.value,
    );
    updateBalance(WalletBalance(balance: _balance));
  }

  BigInt balanceSatoshis() => _balance;

  /// Builds and signs a payment. Nothing is reserved here.
  V2BuiltTransaction constructTransaction(List<V2Recipient> recipients) {
    for (final r in recipients) {
      if (r.amount <= BigInt.zero)
        throw ArgumentError('Positive amounts are required');
    }
    final change = keys.changeKey(_changeCounter);
    return buildV2Payment(
      network: network,
      coins: spendableCoins,
      recipients: recipients,
      changeBranchRoot: change.branchRoot,
      tipHeight: _tipHeight,
      auxRand: _auxRand,
      policy: policy,
    );
  }

  /// Signs, broadcasts and records the payment as pending. On any failure
  /// before Chronik accepts it the coin set is unchanged.
  Future<V2BuiltTransaction> sendTransaction(
    V2Address recipient,
    BigInt amount,
  ) async {
    if (recipient.network != network)
      throw ArgumentError('Address is for another network');
    final built = constructTransaction([V2Recipient(recipient, amount)]);
    final txid = await _requireChronik().broadcast(built.wire);
    if (HEX.encode(txid) != HEX.encode(built.txid)) {
      throw StateError('Chronik reported a different TxID');
    }
    _changeCounter++;
    final outputs = <V2SpendableCoin>[];
    for (var i = 0; i < built.tx.outputs.length; i++) {
      final out = built.tx.outputs[i];
      final key = keys.byBranchRoot(out.branches.single);
      if (key != null)
        outputs.add(
          V2SpendableCoin(
            txid: built.txid,
            outIndex: i,
            output: out,
            key: key.key,
          ),
        );
    }
    _pending[HEX.encode(built.txid)] = _Pending({
      for (final c in built.spent) _key(c.txid, c.outIndex),
    }, outputs);
    refreshBalanceLocal();
    return built;
  }

  Future<void> updateSeedPhrase(String newSeed, [String password = '']) async {
    await close();
    keys = await Keys.construct(newSeed, password);
    _closed = false;
    _confirmed.clear();
    _pending.clear();
    initialize();
  }
}
