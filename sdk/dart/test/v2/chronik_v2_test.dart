import 'dart:convert';
import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:lotus_dart/src/v2/regtest.g.dart';
import 'package:test/test.dart';

String _h(List<int> b) => HEX.encode(b);

Map<String, Object?> _record(
  String txid,
  int idx,
  String root,
  String value, {
  int txIndex = 0,
  String height = '5',
}) => {
  'txid': txid,
  'out_idx': idx,
  'flags': 0,
  'value': value,
  'token_id': '00' * 32,
  'branches': [root],
  'paths': [
    [0],
  ],
  'creation': {
    'block_id': 'bb' * 32,
    'height': height,
    'tx_index': txIndex,
    'txid': txid,
    'txhash': 'cc' * 32,
  },
  'spend': null,
};

void main() {
  final root = 'ab' * 32;

  test(
    'pinned Chronik requires loopback, native binding and block one',
    () async {
      final checkpointWire = '01${'02' * 31}';
      final checkpoint = txidToRpcHex(HEX.decode(checkpointWire));
      expect(
        () => ChronikV2Client(
          'https://public.example',
          regtestCheckpointRpc: checkpoint,
        ),
        throwsArgumentError,
      );

      var bindingMatches = true;
      var checkpointMatches = true;
      final visited = <String>[];
      final client = ChronikV2Client(
        'http://127.0.0.1:18442',
        regtestCheckpointRpc: checkpoint,
        client: MockClient((request) async {
          visited.add(request.url.path);
          expect(request.followRedirects, isFalse);
          if (request.url.path == '/v2/explorer/v1/status') {
            return http.Response(
              jsonEncode({
                'api_version': '1',
                'ready': true,
                'binding': {
                  'chain_id': regtestSigningDomain,
                  'genesis': regtestGenesisChronik,
                  'profile_id': bindingMatches
                      ? regtestChronikIndexProfile
                      : 'aa' * 32,
                },
              }),
              200,
            );
          }
          final height = int.parse(request.url.pathSegments.last);
          final block = Block(
            blockInfo: BlockInfo(
              height: height,
              hash: HEX.decode(
                height == 0
                    ? regtestGenesisChronik
                    : checkpointMatches
                    ? checkpointWire
                    : 'ff' * 32,
              ),
            ),
          );
          return http.Response.bytes(block.writeToBuffer(), 200);
        }),
      );
      await client.verifyIdentity();
      expect(visited, ['/v2/explorer/v1/status', '/block/0', '/block/1']);
      checkpointMatches = false;
      await expectLater(client.verifyIdentity(), throwsStateError);
      bindingMatches = false;
      visited.clear();
      await expectLater(client.verifyIdentity(), throwsStateError);
      expect(visited, ['/v2/explorer/v1/status']);
    },
  );

  test('branchUtxos pages through cursors and builds exact outputs', () async {
    final bodies = <Map<String, dynamic>>[];
    final client = MockClient((req) async {
      expect(req.method, 'POST');
      expect(req.url.path, '/v2/branches/utxos');
      final body = jsonDecode(req.body) as Map<String, dynamic>;
      bodies.add(body);
      final first = body['cursor'] == null;
      return http.Response(
        jsonEncode({
          'version': 2,
          'confirmed_only': true,
          'snapshot': {
            'chain_id': '00' * 32,
            'profile_id': '11' * 32,
            'tip': 'dd' * 32,
            'height': '109',
          },
          'outputs': [
            {
              'record': _record(
                first ? '01' * 32 : '02' * 32,
                first ? 0 : 3,
                root,
                first ? '5000000000' : '42',
                txIndex: first ? 0 : 2,
              ),
              'matching_positions': [0],
            },
          ],
          'cursor': first ? 'ee' * 174 : null,
          'generation': '7',
        }),
        200,
      );
    });
    final chronik = ChronikV2Client('http://127.0.0.1:18442', client: client);
    final page = await chronik.branchUtxos([HEX.decode(root)]);
    expect(bodies.length, 2);
    expect(bodies.first, {
      'any_branch': [root],
      'page_size': 100,
      'cursor': null,
    });
    expect(bodies.last['cursor'], 'ee' * 174);
    expect(page.tipHeight, 109);
    expect(page.utxos.length, 2);
    final u = page.utxos.first;
    expect(_h(u.txid), '01' * 32);
    expect(u.isCoinbase, isTrue);
    expect(u.height, 5);
    expect(
      u.output.encode(),
      V2Output.payment(BigInt.from(5000000000), HEX.decode(root)).encode(),
    );
    expect(page.utxos.last.isCoinbase, isFalse);
    expect(page.utxos.last.outIndex, 3);
  });

  test('a stale cursor restarts the query once the tip moves', () async {
    var calls = 0;
    final client = MockClient((req) async {
      calls++;
      final body = jsonDecode(req.body) as Map<String, dynamic>;
      if (calls == 2) {
        return http.Response(jsonEncode({'error': 'stale_cursor'}), 409);
      }
      return http.Response(
        jsonEncode({
          'version': 2,
          'confirmed_only': true,
          'snapshot': {
            'chain_id': '00' * 32,
            'profile_id': '11' * 32,
            'tip': 'dd' * 32,
            'height': '9',
          },
          'outputs': [
            {
              'record': _record('01' * 32, 0, root, '7'),
              'matching_positions': [0],
            },
          ],
          'cursor': body['cursor'] == null && calls == 1 ? 'ee' * 174 : null,
          'generation': '1',
        }),
        200,
      );
    });
    final page = await ChronikV2Client(
      'http://h',
      client: client,
    ).branchUtxos([HEX.decode(root)]);
    expect(calls, 3);
    expect(page.utxos.length, 1);
  });

  test('JSON errors surface as ChronikV2Exception with the code', () async {
    final client = MockClient(
      (_) async =>
          http.Response(jsonEncode({'error': 'index_unavailable'}), 503),
    );
    expect(
      () => ChronikV2Client('http://h', client: client).status(),
      throwsA(
        isA<ChronikV2Exception>()
            .having((e) => e.code, 'code', 'index_unavailable')
            .having((e) => e.statusCode, 'status', 503),
      ),
    );
  });

  test('roots are batched at 256 per request and must be 32 bytes', () async {
    var requests = 0;
    final client = MockClient((req) async {
      requests++;
      final roots = (jsonDecode(req.body)['any_branch'] as List);
      expect(roots.length, lessThanOrEqualTo(256));
      return http.Response(
        jsonEncode({
          'version': 2,
          'confirmed_only': true,
          'snapshot': {'height': '1'},
          'outputs': [],
          'cursor': null,
        }),
        200,
      );
    });
    final c = ChronikV2Client('http://h', client: client);
    await c.branchUtxos([
      for (var i = 0; i < 300; i++)
        Uint8List(32)
          ..[0] = i & 255
          ..[1] = i >> 8,
    ]);
    expect(requests, 2);
    expect(() => c.branchUtxos([Uint8List(31)]), throwsArgumentError);
  });

  test(
    'a changed view in a later root batch restarts the entire scan',
    () async {
      final visited = <int>[];
      final roots = [
        for (var i = 0; i < 257; i++)
          Uint8List(32)
            ..[0] = i & 255
            ..[1] = i >> 8,
      ];
      final client = ChronikV2Client(
        'http://localhost',
        client: MockClient((request) async {
          final body = jsonDecode(request.body) as Map;
          final branch = (body['any_branch'] as List).first as String;
          final batch = body['any_branch'].length as int;
          visited.add(batch);
          final current = visited.length == 1 ? 10 : 11;
          return http.Response(
            jsonEncode({
              'version': 2,
              'confirmed_only': true,
              'snapshot': {
                'chain_id': '00' * 32,
                'profile_id': '11' * 32,
                'height': '$current',
                'tip': current == 10 ? 'dd' * 32 : 'ee' * 32,
              },
              'generation': '$current',
              'outputs': [
                {
                  'record': _record(
                    batch == 256 ? '01' * 32 : '02' * 32,
                    0,
                    branch,
                    '$current',
                  ),
                },
              ],
              'cursor': null,
            }),
            200,
          );
        }),
      );
      final page = await client.branchUtxos(roots);
      expect(visited, [256, 1, 256, 1]);
      expect(page.tipHeight, 11);
      expect(
        page.utxos.map((u) => u.output.value),
        everyElement(BigInt.from(11)),
      );
    },
  );

  test('broadcast posts protobuf and returns the wire-order txid', () async {
    final client = MockClient((req) async {
      expect(req.url.path, '/broadcast-tx');
      expect(req.headers['content-type'], 'application/x-protobuf');
      final r = BroadcastTxRequest.fromBuffer(req.bodyBytes);
      expect(r.rawTx, [7, 0, 0, 0]);
      return http.Response.bytes(
        BroadcastTxResponse(txid: List.filled(32, 9)).writeToBuffer(),
        200,
      );
    });
    final txid = await ChronikV2Client(
      'http://h',
      client: client,
    ).broadcast(Uint8List.fromList([7, 0, 0, 0]));
    expect(txid, List.filled(32, 9));
  });

  test('broadcast rejection keeps the daemon reason', () async {
    final client = MockClient(
      (_) async => http.Response.bytes(
        Error(
          msg:
              '400: Broadcast failed: Transaction rejected by mempool: bad-txns-in-belowout',
        ).writeToBuffer(),
        400,
      ),
    );
    expect(
      () => ChronikV2Client('http://h', client: client).broadcast(Uint8List(1)),
      throwsA(
        isA<ChronikV2Exception>().having(
          (e) => e.message,
          'message',
          contains('bad-txns-in-belowout'),
        ),
      ),
    );
  });

  test('tx decodes native output frames and spent outpoints', () async {
    final out = V2Output.payment(BigInt.from(1234), List.filled(32, 0xab));
    final pbTx = Tx(
      txid: List.filled(32, 5),
      version: 7,
      inputs: [TxInput(prevOut: OutPoint(txid: List.filled(32, 6), outIdx: 2))],
      outputs: [TxOutput(sats: Int64(1234), outputScript: out.encode())],
    );
    final client = MockClient((req) async {
      expect(req.url.path, '/tx/${'05' * 32}');
      return http.Response.bytes(pbTx.writeToBuffer(), 200);
    });
    final tx = await ChronikV2Client(
      'http://h',
      client: client,
    ).tx(Uint8List.fromList(List.filled(32, 5)));
    expect(tx.version, 7);
    expect(tx.outputs.single!.encode(), out.encode());
    expect(tx.spent.single.outIndex, 2);
    expect(tx.spent.single.txid, List.filled(32, 6));
    expect(tx.isConfirmed, isFalse);
  });

  test('WebSocket subscription bytes for a V2 branch', () {
    final sub = WsSub.fromBuffer(v2BranchSubscription(Uint8List(32)..[0] = 1));
    expect(sub.script.scriptType, 'v2-branch');
    expect(sub.script.payload.first, 1);
    expect(sub.isUnsub, isFalse);
    expect(
      WsSub.fromBuffer(
        v2BranchSubscription(Uint8List(32), unsubscribe: true),
      ).isUnsub,
      isTrue,
    );
    expect(WsSub.fromBuffer(v2BlocksSubscription()).hasBlocks(), isTrue);
  });
}
