import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart' show LotusPaymentCodeNetwork;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/wallet.dart';

class FakeCoin {
  FakeCoin(this.txid, this.outIndex, this.output, this.height, this.txIndex);
  final Uint8List txid;
  final int outIndex;
  final V2Output output;
  final int height;
  final int txIndex;
}

/// An in-memory Chronik with the `/v2/branches/utxos`, `/tx/:txid` and
/// `/broadcast-tx` routes the wallet uses. Broadcast decodes the wire with
/// the SDK, so a malformed transaction fails here as it would on a node.
class FakeChronik {
  final confirmed = <FakeCoin>[];
  final mempool = <String, Tx>{};
  final broadcasts = <Uint8List>[];
  final requestedRoots = <Set<String>>[];
  final explorerHistory = <String, List<Map<String, Object?>>>{};
  FakeChronik({this.network = constants.v2Network});
  final V2Network network;
  int tipHeight = 200;
  bool failUtxos = false;
  String? rejectBroadcast;
  bool loseBroadcastResponse = false;

  late final client = ChronikV2Client(
    'http://chronik.invalid',
    client: MockClient(_handle),
  );
  http.Client get paymentCodeHttpClient => MockClient(_handle);

  Future<http.Response> _handle(http.Request req) async {
    final path = req.url.path;
    if (path == '/v2/explorer/v1/status') {
      final descriptor = network == V2Network.testnet
          ? LotusPaymentCodeNetwork.testnet
          : LotusPaymentCodeNetwork.regtest;
      return http.Response(
        jsonEncode({
          'api_version': '1',
          'ready': true,
          'binding': {
            'chain_id': descriptor.chainId,
            'genesis': descriptor.genesisHash,
          },
          'capabilities': {'branches': true, 'outputs': true},
        }),
        200,
      );
    }
    if (path == '/v2/explorer/v1/branches/outputs') {
      final body = jsonDecode(req.body) as Map<String, dynamic>;
      final roots = (body['any_branch'] as List).cast<String>();
      return http.Response(
        jsonEncode({
          'snapshot_token': 'aabb',
          'data': {
            'items': [for (final root in roots) ...?explorerHistory[root]],
            'exhausted': true,
            'next_cursor': null,
          },
        }),
        200,
      );
    }
    if (path == '/v2/explorer/v1/branches/utxos') {
      if (req.url.queryParameters['snapshot_token'] != 'aabb') {
        return http.Response(jsonEncode({'error': 'stale_snapshot'}), 409);
      }
      final body = jsonDecode(req.body) as Map<String, dynamic>;
      final roots = {...(body['any_branch'] as List).cast<String>()};
      requestedRoots.add(roots);
      final descriptor = network == V2Network.testnet
          ? LotusPaymentCodeNetwork.testnet
          : LotusPaymentCodeNetwork.regtest;
      return http.Response(
        jsonEncode({
          'api_version': '1',
          'snapshot_token': 'aabb',
          'snapshot': {
            'chain_id': descriptor.chainId,
            'genesis': descriptor.genesisHash,
            'profile_id':
                '79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96',
            'tip': 'dd' * 32,
            'height': '$tipHeight',
          },
          'coverage': {
            'complete': true,
            'scope': 'canonical_confirmed',
            'from_height': '0',
            'through_height': '$tipHeight',
          },
          'data': {
            'items': [
              for (final coin in confirmed)
                if (coin.output.branches.any(
                  (branch) => roots.contains(HEX.encode(branch)),
                ))
                  {'record': _explorerRecord(coin)},
            ],
            'exhausted': true,
            'next_cursor': null,
          },
        }),
        200,
      );
    }
    if (path == '/v2/branches/utxos') {
      if (failUtxos) {
        return http.Response(jsonEncode({'error': 'unavailable'}), 503);
      }
      final body = jsonDecode(req.body) as Map<String, dynamic>;
      final roots = {...(body['any_branch'] as List).cast<String>()};
      requestedRoots.add(roots);
      return http.Response(
        jsonEncode({
          'version': 2,
          'confirmed_only': true,
          'snapshot': {
            'chain_id': '00' * 32,
            'profile_id': '11' * 32,
            'tip': 'dd' * 32,
            'height': '$tipHeight',
          },
          'outputs': [
            for (final c in confirmed)
              if (roots.contains(HEX.encode(c.output.branches.single)))
                {
                  'record': _record(c),
                  'matching_positions': [0],
                },
          ],
          'cursor': null,
          'generation': '1',
        }),
        200,
      );
    }
    if (path.startsWith('/tx/')) {
      final tx = mempool[path.substring(4)];
      if (tx == null) {
        return http.Response.bytes(
          Error(msg: 'Tx not found').writeToBuffer(),
          404,
        );
      }
      return http.Response.bytes(tx.writeToBuffer(), 200);
    }
    if (path == '/broadcast-tx') {
      final wire = Uint8List.fromList(
        BroadcastTxRequest.fromBuffer(req.bodyBytes).rawTx,
      );
      broadcasts.add(wire);
      if (rejectBroadcast != null) {
        return http.Response.bytes(
          Error(msg: rejectBroadcast!).writeToBuffer(),
          400,
        );
      }
      final tx = V2Transaction.decode(wire);
      final txid = tx.identities(network.chainId).txid;
      mempool[txidToRpcHex(txid)] = pbTx(txid, tx.outputs, [
        for (final i in tx.inputs) V2Outpoint(i.prevTxid, i.prevIndex),
      ]);
      if (loseBroadcastResponse) {
        return http.Response('Unavailable after accepting', 503);
      }
      return http.Response.bytes(
        BroadcastTxResponse(txid: txid).writeToBuffer(),
        200,
      );
    }
    return http.Response('not found', 404);
  }

  static Map<String, Object?> _record(FakeCoin c) => {
    'txid': HEX.encode(c.txid),
    'out_idx': c.outIndex,
    'flags': 0,
    'value': '${c.output.value}',
    'token_id': '00' * 32,
    'branches': [HEX.encode(c.output.branches.single)],
    'paths': [
      [0],
    ],
    'creation': {
      'block_id': 'bb' * 32,
      'height': '${c.height}',
      'tx_index': c.txIndex,
      'txid': HEX.encode(c.txid),
      'txhash': 'cc' * 32,
    },
    'spend': null,
  };

  static Map<String, Object?> _explorerRecord(FakeCoin c) => {
    'txid': HEX.encode(c.txid),
    'out_idx': '${c.outIndex}',
    'flags': '0',
    'has_token': false,
    'has_state': false,
    'is_burn': false,
    'value': '${c.output.value}',
    'token_id': '0' * 64,
    'branches': [for (final branch in c.output.branches) HEX.encode(branch)],
    'paths': [
      for (final path in c.output.paths) [for (final value in path) '$value'],
    ],
    'creation': {
      'block_id': 'bb' * 32,
      'height': '${c.height}',
      'tx_index': '${c.txIndex}',
    },
    'spend': null,
  };

  static Tx pbTx(
    List<int> txid,
    List<V2Output> outputs,
    List<V2Outpoint> spent, {
    int? height,
  }) => Tx(
    txid: txid,
    version: 7,
    inputs: [
      for (final s in spent)
        TxInput(
          prevOut: OutPoint(txid: s.txid, outIdx: s.outIndex),
        ),
    ],
    outputs: [
      for (final o in outputs)
        TxOutput(sats: Int64.parseInt('${o.value}'), outputScript: o.encode()),
    ],
    block: height == null ? null : BlockMetadata(height: height),
  );

  /// Mines every mempool transaction: spent coins leave the confirmed set
  /// and the outputs paying [roots] join it.
  void mineMempool() {
    tipHeight++;
    for (final tx in mempool.values) {
      for (final i in tx.inputs) {
        confirmed.removeWhere(
          (c) =>
              HEX.encode(c.txid) == HEX.encode(i.prevOut.txid) &&
              c.outIndex == i.prevOut.outIdx,
        );
      }
      for (var n = 0; n < tx.outputs.length; n++) {
        confirmed.add(
          FakeCoin(
            Uint8List.fromList(tx.txid),
            n,
            V2Output.decode(Uint8List.fromList(tx.outputs[n].outputScript)),
            tipHeight,
            1,
          ),
        );
      }
      tx.block = BlockMetadata(height: tipHeight);
    }
  }
}

/// A WebSocket transport that records subscriptions.
class FakeSocket implements WalletSocket {
  final sent = <List<int>>[];
  final _controller = StreamController<List<int>>();
  @override
  Stream<List<int>> get messages => _controller.stream;
  @override
  void send(List<int> message) => sent.add(message);
  @override
  Future<void> close() => _controller.close();
}

List<int> txMsg(TxMsgType type, List<int> txid) => WsMsg(
  tx: MsgTx(msgType: type, txid: txid),
).writeToBuffer();
