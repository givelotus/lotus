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
import 'src/v2/public_testnet.dart';
import 'src/v2/regtest.g.dart';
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
  final String? regtestCheckpointRpc;
  final bool isPublicTestnet;

  static const publicTestnetGateway = 'https://wallet.lotus.net';
  static const _native = 'v2/explorer/v1';
  static final _snapshotHex = RegExp(r'^[0-9a-f]{2,2048}$');

  String? get checkpoint =>
      isPublicTestnet ? publicTestnetBlockOne : regtestCheckpointRpc;
  String get nativeExplorerBase =>
      isPublicTestnet ? publicTestnetGateway : _base.origin;

  static final _hexHash = RegExp(r'^[0-9a-f]{64}$');

  ChronikV2Client(
    String url, {
    http.Client? client,
    this.regtestCheckpointRpc,
    this.timeout = const Duration(seconds: 30),
  }) : isPublicTestnet = false,
       _base = Uri.parse(url.endsWith('/') ? url : '$url/'),
       _http = client ?? http.Client(),
       _ownsHttp = client == null {
    if (!['http', 'https'].contains(_base.scheme) ||
        _base.host.isEmpty ||
        _base.userInfo.isNotEmpty ||
        _base.hasQuery ||
        _base.hasFragment) {
      throw ArgumentError('Expected an HTTP(S) Chronik base URL');
    }
    if (regtestCheckpointRpc case final checkpoint?) {
      if (!_hexHash.hasMatch(checkpoint) ||
          !const {'localhost', '127.0.0.1', '::1'}.contains(_base.host)) {
        throw ArgumentError('Pinned Chronik requires loopback and block 1');
      }
    }
  }

  /// The approved public testnet's wallet gateway exposes native explorer
  /// reads and protobuf broadcast. The trust origin cannot be overridden.
  ChronikV2Client.publicTestnet({
    http.Client? client,
    this.timeout = const Duration(seconds: 30),
  }) : isPublicTestnet = true,
       regtestCheckpointRpc = null,
       _base = Uri.parse('$publicTestnetGateway/chronik/'),
       _http = client ?? http.Client(),
       _ownsHttp = client == null;

  /// `ws(s)://.../ws`, for the caller's WebSocket transport.
  Uri get webSocketUri => _base
      .replace(scheme: _base.scheme == 'https' ? 'wss' : 'ws')
      .resolve('ws');

  /// Validate a local instance before disclosing wallet branch roots or signing.
  /// The active registry pins the network. The operator independently supplies
  /// block 1 in RPC byte order to distinguish two instances of this regtest.
  Future<void> verifyIdentity() async {
    if (isPublicTestnet) {
      await _publicTestnetSnapshot();
      return;
    }
    final checkpoint = regtestCheckpointRpc;
    if (checkpoint == null) return;
    final state = await _json('v2/explorer/v1/status');
    final binding = state['binding'];
    if (state['api_version'] != '1' ||
        state['ready'] != true ||
        binding is! Map ||
        binding['chain_id'] != regtestSigningDomain ||
        binding['genesis'] != regtestGenesisChronik ||
        binding['profile_id'] != regtestChronikIndexProfile) {
      throw StateError(
        'Connected node does not match the Lotus regtest profile',
      );
    }
    final checkpointHash = HEX.encode(HEX.decode(checkpoint).reversed.toList());
    for (final (height, hash) in [
      (0, regtestGenesisChronik),
      (1, checkpointHash),
    ]) {
      final block = pb.Block.fromBuffer(await _protobuf('block/$height'));
      final info = block.blockInfo;
      if (info.height != height || HEX.encode(info.hash) != hash) {
        throw StateError(
          'Connected node does not match the Lotus regtest checkpoint',
        );
      }
    }
  }

  static bool _matchesPublicBinding(Object? fields) =>
      fields is Map &&
      fields['chain_id'] == publicTestnetChainId &&
      fields['genesis'] == publicTestnetGenesis &&
      fields['profile_id'] == publicTestnetIndexProfile;

  Future<Map<String, dynamic>> _snapshotPage(
    String route, {
    Object? body,
    String? token,
  }) async {
    final path =
        '$_native/$route${token == null ? '' : '?snapshot_token=$token'}';
    final page = await _json(path, body: body);
    if (page['api_version'] != '1' ||
        !_matchesPublicBinding(page['snapshot']) ||
        page['snapshot_token'] is! String ||
        !_snapshotHex.hasMatch(page['snapshot_token'] as String) ||
        (token != null && page['snapshot_token'] != token)) {
      throw StateError('The Chronik snapshot does not match Lotus testnet');
    }
    return page;
  }

  Future<String> _publicTestnetSnapshot() async {
    final status = await _json('$_native/status');
    if (status['api_version'] != '1' ||
        status['ready'] != true ||
        !_matchesPublicBinding(status['binding'])) {
      throw StateError(
        'Connected node does not match the Lotus testnet profile',
      );
    }
    String? token;
    for (final (height, expected) in [
      ('0', publicTestnetGenesis),
      ('1', publicTestnetBlockOne),
    ]) {
      final page = await _snapshotPage('blocks/by-height/$height');
      final block = page['data'];
      if (block is! Map ||
          block['height'] != height ||
          block['block_id'] != expected ||
          block['status'] != 'confirmed') {
        throw StateError(
          'Connected node does not match the Lotus testnet checkpoint',
        );
      }
      if (token != null && page['snapshot_token'] != token) {
        throw ChronikV2Exception(
          409,
          'stale_snapshot',
          'Network advanced during checkpoint verification',
        );
      }
      token = page['snapshot_token'] as String;
    }
    return token!;
  }

  Future<http.Response> _request(
    String path,
    Map<String, String> headers, {
    List<int>? body,
  }) {
    final request =
        http.Request(body == null ? 'GET' : 'POST', _base.resolve(path))
          ..headers.addAll(headers)
          ..followRedirects = false;
    if (body != null) {
      if (isPublicTestnet) request.headers['origin'] = publicTestnetGateway;
      request.bodyBytes = body;
    }
    return _http.send(request).then(http.Response.fromStream).timeout(timeout);
  }

  Future<Map<String, dynamic>> _json(String path, {Object? body}) async {
    final headers = {
      'accept': 'application/json',
      if (body != null) 'content-type': 'application/json',
    };
    final r = await _request(
      path,
      headers,
      body: body == null ? null : utf8.encode(jsonEncode(body)),
    );
    Object? decoded;
    try {
      decoded = jsonDecode(utf8.decode(r.bodyBytes));
    } catch (_) {
      decoded = null;
    }
    if (r.statusCode < 200 || r.statusCode >= 300) {
      final error = decoded is Map ? decoded['error'] : null;
      final code = switch (error) {
        String value => value,
        {'code': final String value} => value,
        _ => null,
      };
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
    final headers = {
      'accept': 'application/x-protobuf',
      if (body != null) 'content-type': 'application/x-protobuf',
    };
    final r = await _request(path, headers, body: body);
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
    if (isPublicTestnet) return _publicTestnetUtxos(branchRoots, maxRestarts);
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
            if (regtestCheckpointRpc != null &&
                (snapshot?['chain_id'] != regtestSigningDomain ||
                    snapshot?['profile_id'] != regtestChronikIndexProfile)) {
              throw StateError(
                'The Chronik output snapshot belongs to another profile',
              );
            }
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

  /// Queries spendable UTXOs at a caller-selected explorer snapshot. Used when
  /// a multi-step discovery flow must read notifications and destinations from
  /// the same canonical view.
  Future<V2UtxoPage> branchUtxosAtSnapshot(
    List<List<int>> branchRoots, {
    required String snapshotToken,
  }) async {
    if (branchRoots.isEmpty) {
      return V2UtxoPage(0, null, const [], 0);
    }
    if (branchRoots.any((root) => root.length != 32) ||
        !_snapshotHex.hasMatch(snapshotToken)) {
      throw ArgumentError('Invalid branch root or snapshot token');
    }
    final all = <V2ChronikUtxo>[];
    final seen = <String>{};
    var unsupported = 0;
    int? tipHeight;
    Uint8List? tip;
    final roots = branchRoots.map(HEX.encode).toSet().toList();
    for (var start = 0; start < roots.length; start += 100) {
      final batch = roots.sublist(start, (start + 100).clamp(0, roots.length));
      String? cursor;
      for (var pageNumber = 0; pageNumber < 10000; pageNumber++) {
        final path = '/$_native/branches/utxos?snapshot_token=$snapshotToken';
        final page = await _json(
          path,
          body: {
            'any_branch': batch,
            'page_size': '100',
            'include_burn': false,
            ?'cursor': cursor,
          },
        );
        final snapshot = page['snapshot'];
        final snapshotMatches = isPublicTestnet
            ? _matchesPublicBinding(snapshot)
            : snapshot is Map &&
                  snapshot['chain_id'] == regtestSigningDomain &&
                  snapshot['genesis'] == regtestGenesisChronik &&
                  snapshot['profile_id'] == regtestChronikIndexProfile;
        if (page['api_version'] != '1' ||
            page['snapshot_token'] != snapshotToken ||
            !snapshotMatches) {
          throw StateError('Chronik changed the pinned payment-code snapshot');
        }
        final data = page['data'];
        if (snapshot is! Map || data is! Map || data['items'] is! List) {
          throw const FormatException('Invalid Chronik UTXO snapshot page');
        }
        final thisHeight = int.parse(snapshot['height'] as String);
        final thisTip = Uint8List.fromList(
          HEX.decode(snapshot['tip'] as String),
        );
        if (tipHeight != null &&
            (thisHeight != tipHeight ||
                HEX.encode(thisTip) != HEX.encode(tip!))) {
          throw StateError('Chronik changed the pinned payment-code snapshot');
        }
        tipHeight = thisHeight;
        tip = thisTip;
        for (final item in data['items'] as List) {
          if (item is! Map || item['record'] is! Map) {
            throw const FormatException('Invalid Chronik UTXO record');
          }
          final record = Map<String, dynamic>.from(item['record'] as Map);
          final recordBranches = record['branches'];
          if (recordBranches is! List || recordBranches.isEmpty) continue;
          String? root;
          for (final branch in recordBranches) {
            if (batch.contains(branch)) {
              root = branch as String?;
              break;
            }
          }
          if (root is! String) continue;
          final utxo = _nativeCoin(record, root, thisHeight);
          if (utxo == null) {
            unsupported++;
            continue;
          }
          final outpoint = '${HEX.encode(utxo.txid)}:${utxo.outIndex}';
          if (!seen.add(outpoint)) {
            throw StateError('Chronik repeated a payment-code UTXO');
          }
          all.add(utxo);
        }
        final exhausted = data['exhausted'];
        final next = data['next_cursor'];
        if (exhausted == true && next == null) break;
        if (next is! String ||
            next.isEmpty ||
            next.length > 2048 ||
            next == cursor) {
          throw const FormatException('Invalid Chronik UTXO page cursor');
        }
        cursor = next;
        if (pageNumber == 9999) {
          throw StateError('Chronik returned too many payment-code UTXO pages');
        }
      }
    }
    return V2UtxoPage(tipHeight ?? 0, tip, all, unsupported);
  }

  Future<V2UtxoPage> _publicTestnetUtxos(
    List<List<int>> branchRoots,
    int maxRestarts,
  ) async {
    for (var attempt = 0; ; attempt++) {
      try {
        final snapshot = await _publicTestnetSnapshot();
        final all = <V2ChronikUtxo>[];
        final seen = <String>{};
        int? tipHeight;
        Uint8List? tip;
        var unsupported = 0;
        for (final root in branchRoots.map(HEX.encode).toSet()) {
          String? cursor;
          var exhausted = false;
          for (var count = 0; count < 100; count++) {
            final page = await _snapshotPage(
              'branches/utxos',
              token: snapshot,
              body: {
                'any_branch': [root],
                'page_size': '100',
                'cursor': ?cursor,
              },
            );
            final view = page['snapshot'] as Map;
            tipHeight = int.parse(view['height'] as String);
            tip = Uint8List.fromList(HEX.decode(view['tip'] as String));
            final coverage = page['coverage'] as Map;
            final data = page['data'] as Map;
            if (coverage['complete'] != true ||
                coverage['scope'] != 'canonical_confirmed' ||
                coverage['from_height'] != '0' ||
                coverage['through_height'] != view['height'] ||
                tip.length != 32) {
              throw StateError('Chronik returned incomplete payment data');
            }
            for (final item in data['items'] as List) {
              final record = item['record'] as Map;
              final utxo = _nativeCoin(record, root, tipHeight);
              if (utxo == null) {
                unsupported++;
                continue;
              }
              if (!seen.add('${HEX.encode(utxo.txid)}:${utxo.outIndex}')) {
                throw StateError('Chronik repeated an unspent output');
              }
              all.add(utxo);
            }
            final next = data['next_cursor'];
            if (data['exhausted'] == true && next == null) {
              exhausted = true;
              break;
            }
            if (next is! String ||
                next.isEmpty ||
                next.length > 2048 ||
                next == cursor) {
              throw StateError('Chronik returned an invalid page cursor');
            }
            cursor = next;
          }
          if (!exhausted) throw StateError('Chronik returned too many pages');
        }
        return V2UtxoPage(tipHeight ?? 0, tip, all, unsupported);
      } on ChronikV2Exception catch (error) {
        if (attempt >= maxRestarts ||
            !const {
              'stale_cursor',
              'stale_snapshot',
              'index_unavailable',
            }.contains(error.code)) {
          rethrow;
        }
        await Future<void>.delayed(Duration(milliseconds: 75 * (attempt + 1)));
      }
    }
  }

  static V2ChronikUtxo? _nativeCoin(Map record, String root, int tipHeight) {
    if (record['flags'] != '0' ||
        record['has_token'] != false ||
        record['has_state'] != false ||
        record['is_burn'] != false ||
        record['spend'] != null) {
      return null;
    }
    final paths = record['paths'];
    final branches = record['branches'];
    if (paths is! List ||
        paths.length != 1 ||
        paths.single is! List ||
        (paths.single as List).length != 1 ||
        (paths.single as List).single != '0' ||
        branches is! List ||
        branches.length != 1 ||
        branches.single != root ||
        record['token_id'] != '0' * 64) {
      return null;
    }
    final creation = record['creation'] as Map;
    final height = int.parse(creation['height'] as String);
    final index = int.parse(record['out_idx'] as String);
    final txIndex = int.parse(creation['tx_index'] as String);
    final value = BigInt.parse(record['value'] as String);
    final txid = record['txid'] as String;
    final block = creation['block_id'] as String;
    if (height < 0 ||
        height > tipHeight ||
        index < 0 ||
        index > 0xffffffff ||
        txIndex < 0 ||
        value < BigInt.zero ||
        !_hexHash.hasMatch(txid) ||
        !_hexHash.hasMatch(block)) {
      throw StateError('Chronik returned a malformed unspent output');
    }
    return V2ChronikUtxo(
      Uint8List.fromList(HEX.decode(txid)),
      index,
      V2Output(
        flags: 0,
        value: value,
        branches: [HEX.decode(root)],
        paths: [
          [0],
        ],
      ),
      height,
      Uint8List.fromList(HEX.decode(block)),
      txIndex == 0,
    );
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
    if (HEX.encode(t.txid) != HEX.encode(txid)) {
      throw StateError('Chronik returned a different transaction');
    }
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
