/// Portable, display-only cache for a current Lotus wallet's confirmed coins.
///
/// The caller owns its storage. A cached view never supplies signing inputs;
/// synchronize with the verified network before constructing a payment.
library;

import 'dart:convert';

import 'package:hex/hex.dart';

import 'chronik_v2.dart';
import 'src/v2/blake3.dart';
import 'src/v2/network.dart';
import 'src/v2/units.dart';
import 'src/v2/wallet.dart';

final _hashPattern = RegExp(r'^[a-f0-9]{64}$');
final _decimalPattern = RegExp(r'^(0|[1-9][0-9]*)$');

/// Binds a cache to the configured chain, checkpoint and exact set of wallet
/// roots. New or changed wallets cannot accidentally inherit old balances.
class UtxoCacheScope {
  UtxoCacheScope._(this.storageKey, this._roots);

  final String storageKey;
  final Set<String> _roots;

  factory UtxoCacheScope.forChronik(
    ChronikV2Client client,
    Iterable<List<int>> branchRoots,
  ) {
    final checkpoint = client.checkpoint;
    if (checkpoint == null || !_hashPattern.hasMatch(checkpoint)) {
      throw ArgumentError(
        'A UTXO cache requires a configured network checkpoint',
      );
    }
    final network = client.isPublicTestnet
        ? V2Network.testnet
        : V2Network.regtest;
    final roots = <String>{};
    for (final root in branchRoots) {
      if (root.length != 32 || root.any((b) => b < 0 || b > 255)) {
        throw ArgumentError('branch roots are 32 bytes');
      }
      roots.add(HEX.encode(root));
    }
    if (roots.isEmpty) {
      throw ArgumentError('Cache requires wallet branch roots');
    }
    final canonical = jsonEncode([
      network.name,
      HEX.encode(network.chainId),
      checkpoint,
      roots.toList()..sort(),
    ]);
    return UtxoCacheScope._(
      'lotus-utxos-1:${HEX.encode(blake3(utf8.encode(canonical)))}',
      Set.unmodifiable(roots),
    );
  }
}

/// A last-known, confirmed wallet inventory. It stores only public output
/// facts for ordinary single-branch XPI payments. Token and covenant outputs
/// remain outside this wallet balance.
///
/// Cache values can be stale or modified and are only suitable for display.
/// No private keys, cursors or pending transaction journal are persisted.
class CachedUtxos {
  CachedUtxos._(this._scope, this.tipHeight, this.tipId, this._coins);

  final UtxoCacheScope _scope;
  final int tipHeight;
  final String tipId;
  final List<_CachedCoin> _coins;

  int get coinCount => _coins.length;

  /// Cache the complete successful scan only. A failed/partial refresh must
  /// leave the caller's previous storage value intact.
  factory CachedUtxos.fromPage(UtxoCacheScope scope, V2UtxoPage page) {
    final tip = page.tip;
    if (tip == null || tip.length != 32) {
      throw ArgumentError('Cache requires a complete confirmed tip');
    }
    final records = <List<Object>>[];
    for (final coin in page.utxos) {
      final output = coin.output;
      if (!output.isNativeCoin ||
          output.branches.length != 1 ||
          output.paths.length != 1 ||
          output.paths.single.length != 1 ||
          output.paths.single.single != 0) {
        continue;
      }
      final root = HEX.encode(output.branches.single);
      if (!scope._roots.contains(root)) {
        throw ArgumentError('Cache output is outside the wallet scope');
      }
      records.add([
        HEX.encode(coin.txid),
        '${coin.outIndex}',
        root,
        '${output.value}',
        '${coin.height}',
        HEX.encode(coin.blockId),
        coin.isCoinbase,
      ]);
    }
    return CachedUtxos._fromData(scope, {
      'version': 1,
      'scope': scope.storageKey,
      'tip_height': '${page.tipHeight}',
      'tip_id': HEX.encode(tip),
      'coins': records,
    });
  }

  factory CachedUtxos.decode(UtxoCacheScope scope, String text) =>
      CachedUtxos._fromData(scope, jsonDecode(text));

  factory CachedUtxos._fromData(UtxoCacheScope scope, Object? data) {
    if (data is! Map ||
        data['version'] != 1 ||
        data['scope'] != scope.storageKey ||
        data['coins'] is! List) {
      throw const FormatException('Invalid wallet cache scope or schema');
    }
    final tipHeight = _intField(data['tip_height']);
    final tipId = _hashField(data['tip_id']);
    final coins = <_CachedCoin>[];
    final seen = <String>{};
    for (final record in data['coins'] as List) {
      if (record is! List || record.length != 7 || record[6] is! bool) {
        throw const FormatException('Invalid cached output');
      }
      final txid = _hashField(record[0]);
      final index = _intField(record[1], max: 0xffffffff);
      final root = _hashField(record[2]);
      final amount = _unsignedField(record[3]);
      final height = _intField(record[4], max: tipHeight);
      final blockId = _hashField(record[5]);
      if (!scope._roots.contains(root) ||
          amount > maxNativePaymentAtoms ||
          !seen.add('$txid:$index')) {
        throw const FormatException('Invalid cached output or duplicate');
      }
      coins.add(
        _CachedCoin(
          txid,
          index,
          root,
          amount,
          height,
          blockId,
          record[6] as bool,
        ),
      );
    }
    return CachedUtxos._(scope, tipHeight, tipId, List.unmodifiable(coins));
  }

  /// Exact amounts in decimal strings; lossless in native Dart and browsers.
  String encode() => jsonEncode({
    'version': 1,
    'scope': _scope.storageKey,
    'tip_height': '$tipHeight',
    'tip_id': tipId,
    'coins': _coins.map((coin) => coin.toRecord()).toList(),
  });

  /// Last-known balance at [tipHeight], excluding immature coinbase outputs.
  /// [excluded] may contain persisted payment-reservation outpoint keys in the
  /// same wire order as [V2Outpoint.key].
  BigInt displayBalance({Set<String> excluded = const {}}) {
    var total = BigInt.zero;
    for (final coin in _coins) {
      if (excluded.contains('${coin.txid}:${coin.index}') ||
          (coin.isCoinbase &&
              tipHeight + 1 - coin.height < v2CoinbaseMaturity)) {
        continue;
      }
      total += coin.amount;
    }
    return total;
  }
}

class _CachedCoin {
  _CachedCoin(
    this.txid,
    this.index,
    this.root,
    this.amount,
    this.height,
    this.blockId,
    this.isCoinbase,
  );

  final String txid;
  final int index;
  final String root;
  final BigInt amount;
  final int height;
  final String blockId;
  final bool isCoinbase;

  List<Object> toRecord() => [
    txid,
    '$index',
    root,
    '$amount',
    '$height',
    blockId,
    isCoinbase,
  ];
}

String _hashField(Object? value) {
  if (value is! String || !_hashPattern.hasMatch(value)) {
    throw const FormatException('Invalid cached hash');
  }
  return value;
}

BigInt _unsignedField(Object? value) {
  if (value is! String ||
      value.length > 20 ||
      !_decimalPattern.hasMatch(value)) {
    throw const FormatException('Invalid cached integer');
  }
  return BigInt.parse(value);
}

int _intField(Object? value, {int max = 9007199254740991}) {
  final parsed = _unsignedField(value);
  if (parsed > BigInt.from(max)) {
    throw const FormatException('Cached integer out of range');
  }
  return parsed.toInt();
}
