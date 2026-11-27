/// Chronik client for Lotus V2 wallets.
///
/// Uses the daemon's `/v2` JSON routes for confirmed branch outputs, the
/// protobuf `/tx/:txid` and `/broadcast-tx` routes for pending transactions
/// and broadcast, and protobuf WebSocket subscriptions (`v2-branch`) for
/// change notifications. Browser safe; no `dart:io`.
///
/// Byte order: `/v2` JSON hex, protobuf byte fields and every `Uint8List`
/// here are wire order. Only the `/tx/:txid` path uses the reversed RPC hex.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;

import 'src/chronik/chronik.pb.dart' as pb;
import 'src/v2/bytes.dart';
import 'src/v2/transaction.dart';

export 'src/chronik/chronik.pb.dart';

/// A non-successful Chronik response. [code] is the `/v2` JSON error code
/// (for example `stale_cursor`), or null for protobuf routes, whose daemon
/// message is in [message].
class ChronikV2Exception implements Exception {
  final int statusCode;
  final String? code;
  final String message;
  ChronikV2Exception(this.statusCode, this.code, this.message);
  @override
  String toString() =>
      'ChronikV2Exception($statusCode${code == null ? '' : ' $code'}): $message';
}

/// A confirmed, unspent V2 output from `/v2/branches/utxos`.
class V2ChronikUtxo {
  final Uint8List txid;
  final int outIndex;
  final V2Output output;
  final int height;
  final Uint8List blockId;

  /// Position 0 in its block. Chronik reports no explicit coinbase flag.
  final bool isCoinbase;

  V2ChronikUtxo(
    this.txid,
    this.outIndex,
    this.output,
    this.height,
    this.blockId,
    this.isCoinbase,
  );
}

class V2UtxoPage {
  final int tipHeight;
  final Uint8List? tip;
  final List<V2ChronikUtxo> utxos;

  /// Records Chronik returned that this client cannot rebuild exactly (for
  /// example `HAS_STATE`, whose state root `/v2` does not report). They are
  /// never spendable by this wallet but are counted so callers can tell.
  final int unsupported;
  V2UtxoPage(this.tipHeight, this.tip, this.utxos, this.unsupported);
}

/// An outpoint in wire order.
class V2Outpoint {
  final Uint8List txid;
  final int outIndex;
  V2Outpoint(this.txid, this.outIndex);
  String get key => '${HEX.encode(txid)}:$outIndex';
}

/// A transaction from `/tx/:txid` (mempool or confirmed).
class V2ChronikTx {
  final Uint8List txid;
  final int version;

  /// Native outputs in order; null where the output is not a native frame.
  final List<V2Output?> outputs;
  final List<V2Outpoint> spent;
  final int? height;
  V2ChronikTx(this.txid, this.version, this.outputs, this.spent, this.height);
  bool get isConfirmed => height != null;
}

class ChronikV2Client {
  final Uri _base;
  final http.Client _http;
  final bool _ownsHttp;
  final Duration timeout;

  ChronikV2Client(
    String url, {
    http.Client? client,
    this.timeout = const Duration(seconds: 30),
  }) : _base = Uri.parse(url.endsWith('/') ? url : '$url/'),
       _http = client ?? http.Client(),
       _ownsHttp = client == null {
    if (!['http', 'https'].contains(_base.scheme) ||
        _base.host.isEmpty ||
        _base.hasQuery ||
        _base.hasFragment) {
      throw ArgumentError.value(url, 'url', 'Expected HTTP(S) base URL');
    }
  }

  /// `ws(s)://.../ws`, for the caller's WebSocket transport.
  Uri get webSocketUri => _base
      .replace(scheme: _base.scheme == 'https' ? 'wss' : 'ws')
      .resolve('ws');

  Future<Map<String, dynamic>> _json(String path, {Object? body}) async {
    final uri = _base.resolve(path);
    final headers = {
      'accept': 'application/json',
      if (body != null) 'content-type': 'application/json',
    };
    final r =
        await (body == null
                ? _http.get(uri, headers: headers)
                : _http.post(uri, headers: headers, body: jsonEncode(body)))
            .timeout(timeout);
    Object? decoded;
    try {
      decoded = jsonDecode(utf8.decode(r.bodyBytes));
    } catch (_) {
      decoded = null;
    }
    if (r.statusCode < 200 || r.statusCode >= 300) {
      final code = decoded is Map && decoded['error'] is String
          ? decoded['error'] as String
          : null;
      throw ChronikV2Exception(
        r.statusCode,
        code,
        code ?? 'Invalid error response',
      );
    }
    if (decoded is! Map<String, dynamic>) {
      throw FormatException('Expected a JSON object from $path');
    }
    return decoded;
  }

  Future<List<int>> _protobuf(String path, {List<int>? body}) async {
    final uri = _base.resolve(path);
    final headers = {
      'accept': 'application/x-protobuf',
      if (body != null) 'content-type': 'application/x-protobuf',
    };
    final r =
        await (body == null
                ? _http.get(uri, headers: headers)
                : _http.post(uri, headers: headers, body: body))
            .timeout(timeout);
    if (r.statusCode < 200 || r.statusCode >= 300) {
      String message;
      try {
        message = pb.Error.fromBuffer(r.bodyBytes).msg;
      } catch (_) {
        message = 'Invalid error response';
      }
      throw ChronikV2Exception(r.statusCode, null, message);
    }
    return r.bodyBytes;
  }

  /// `GET /v2/status`.
  Future<Map<String, dynamic>> status() => _json('v2/status');

  /// `GET /blockchain-info`.
  Future<pb.BlockchainInfo> blockchainInfo() async =>
      pb.BlockchainInfo.fromBuffer(await _protobuf('blockchain-info'));

  /// Every confirmed unspent output with any of [branchRoots] at any
  /// position. Queries in batches of 256 roots and follows cursors; restarts
  /// a batch (up to [maxRestarts] times) if a new block invalidates its cursor.
  Future<V2UtxoPage> branchUtxos(
    List<List<int>> branchRoots, {
    int maxRestarts = 3,
  }) async {
    for (final r in branchRoots) {
      if (r.length != 32) throw ArgumentError('branch roots are 32 bytes');
    }
    final all = <V2ChronikUtxo>[];
    var unsupported = 0;
    var tipHeight = 0;
    Uint8List? tip;
    for (var start = 0; start < branchRoots.length; start += 256) {
      final batch = branchRoots
          .sublist(
            start,
            start + 256 > branchRoots.length ? branchRoots.length : start + 256,
          )
          .map(HEX.encode)
          .toList();
      for (var attempt = 0; ; attempt++) {
        final found = <V2ChronikUtxo>[];
        var skipped = 0;
        String? cursor;
        int? height;
        Uint8List? pageTip;
        try {
          do {
            final page = await _json(
              'v2/branches/utxos',
              body: {'any_branch': batch, 'page_size': 100, 'cursor': cursor},
            );
            final snapshot = page['snapshot'] as Map<String, dynamic>?;
            height = int.parse((snapshot?['height'] ?? '0') as String);
            final tipHex = snapshot?['tip'] as String?;
            pageTip = tipHex == null
                ? null
                : Uint8List.fromList(HEX.decode(tipHex));
            for (final item
                in (page['outputs'] as List).cast<Map<String, dynamic>>()) {
              final u = _utxo(item['record'] as Map<String, dynamic>);
              if (u == null) {
                skipped++;
              } else {
                found.add(u);
              }
            }
            cursor = page['cursor'] as String?;
          } while (cursor != null);
        } on ChronikV2Exception catch (e) {
          if (e.code == 'stale_cursor' && attempt < maxRestarts) continue;
          rethrow;
        }
        all.addAll(found);
        unsupported += skipped;
        if (height > tipHeight) {
          tipHeight = height;
          tip = pageTip;
        }
        break;
      }
    }
    return V2UtxoPage(tipHeight, tip, all, unsupported);
  }

  static V2ChronikUtxo? _utxo(Map<String, dynamic> r) {
    final flags = r['flags'] as int;
    // The record omits state_root, so HAS_STATE outputs cannot be rebuilt.
    if (flags & V2OutputFlags.hasState != 0) return null;
    final token = r['token_id'] as String;
    final output = V2Output(
      flags: flags,
      value: BigInt.parse(r['value'] as String),
      tokenId: flags & V2OutputFlags.hasToken != 0 ? HEX.decode(token) : null,
      branches: [
        for (final b in (r['branches'] as List).cast<String>()) HEX.decode(b),
      ],
      paths: [for (final p in (r['paths'] as List)) (p as List).cast<int>()],
    );
    final creation = r['creation'] as Map<String, dynamic>;
    return V2ChronikUtxo(
      Uint8List.fromList(HEX.decode(r['txid'] as String)),
      r['out_idx'] as int,
      output,
      int.parse(creation['height'] as String),
      Uint8List.fromList(HEX.decode(creation['block_id'] as String)),
      creation['tx_index'] == 0,
    );
  }

  /// `GET /tx/:txid` for a wire-order [txid].
  Future<V2ChronikTx> tx(List<int> txid) async {
    final t = pb.Tx.fromBuffer(await _protobuf('tx/${txidToRpcHex(txid)}'));
    final outputs = <V2Output?>[];
    for (final o in t.outputs) {
      try {
        outputs.add(
          o.isLegacy
              ? null
              : V2Output.decode(Uint8List.fromList(o.outputScript)),
        );
      } on V2FormatException {
        outputs.add(null);
      }
    }
    return V2ChronikTx(Uint8List.fromList(t.txid), t.version, outputs, [
      for (final i in t.inputs)
        if (i.hasPrevOut())
          V2Outpoint(Uint8List.fromList(i.prevOut.txid), i.prevOut.outIdx),
    ], t.hasBlock() ? t.block.height : null);
  }

  /// `POST /broadcast-tx`. Returns the wire-order TxID. Never retried here:
  /// a timeout does not prove the transaction was not accepted.
  Future<Uint8List> broadcast(Uint8List wire) async {
    final r = pb.BroadcastTxResponse.fromBuffer(
      await _protobuf(
        'broadcast-tx',
        body: pb.BroadcastTxRequest(rawTx: wire).writeToBuffer(),
      ),
    );
    return Uint8List.fromList(r.txid);
  }

  void close() {
    if (_ownsHttp) _http.close();
  }
}

extension on pb.TxOutput {
  // Field 8 in the daemon's V2 proto; this SDK's generated V1 bindings keep
  // it as an unknown field.
  bool get isLegacy =>
      unknownFields.hasField(8) &&
      unknownFields.getField(8)!.varints.any((v) => v != 0);
}

/// WebSocket subscription to a V2 branch root (both receives and spends).
Uint8List v2BranchSubscription(
  List<int> branchRoot, {
  bool unsubscribe = false,
}) {
  if (branchRoot.length != 32) throw ArgumentError('branch roots are 32 bytes');
  return pb.WsSub(
    isUnsub: unsubscribe,
    script: pb.WsSubScript(scriptType: 'v2-branch', payload: branchRoot),
  ).writeToBuffer();
}

/// WebSocket subscription to block events.
Uint8List v2BlocksSubscription({bool unsubscribe = false}) =>
    pb.WsSub(isUnsub: unsubscribe, blocks: pb.WsSubBlocks()).writeToBuffer();
