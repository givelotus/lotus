import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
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
  FakeChronik({this.network = V2Network.regtest});
  final V2Network network;
  int tipHeight = 200;
  bool failUtxos = false;
  String? rejectBroadcast;
  bool loseBroadcastResponse = false;

  late final client = ChronikV2Client(
    'http://chronik.invalid',
    client: MockClient(_handle),
  );

  Future<http.Response> _handle(http.Request req) async {
    final path = req.url.path;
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
