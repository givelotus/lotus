import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/src/v2/public_testnet.dart';
import 'package:test/test.dart';

const binding = {
  'genesis': publicTestnetGenesis,
  'chain_id': publicTestnetChainId,
  'profile_id': publicTestnetIndexProfile,
};
const root = '1414141414141414141414141414141414141414141414141414141414141414';
const tip = '6161616161616161616161616161616161616161616161616161616161616161';
const token = 'abcd';

void main() {
  final branch = Uint8List(32)..fillRange(0, 32, 0x14);
  late List<http.Request> captured;
  late Map<String, dynamic> statusBinding;
  late String checkpoint;
  late String branchToken;
  late bool stopAfterFirstPage;
  late int staleResponses;
  late int pages;
  late String pageSize;
  late String branchTip;
  late bool repeatCursor;

  setUp(() {
    captured = [];
    statusBinding = {...binding};
    checkpoint = publicTestnetBlockOne;
    branchToken = token;
    stopAfterFirstPage = false;
    staleResponses = 0;
    pages = 2;
    pageSize = '100';
    branchTip = tip;
    repeatCursor = false;
  });

  ChronikV2Client create() => ChronikV2Client.publicTestnet(
    client: MockClient((request) async {
      captured.add(request);
      expect(request.url.origin, ChronikV2Client.publicTestnetGateway);
      final path = request.url.path;
      expect(path, startsWith('/chronik/'));
      http.Response json(Object? object, {int status = 200}) =>
          http.Response(jsonEncode(object), status);
      if (path.endsWith('/status')) {
        return json({
          'api_version': '1',
          'ready': true,
          'binding': statusBinding,
        });
      }
      final snapshot = {
        'api_version': '1',
        'snapshot_token': token,
        'snapshot': {...binding, 'tip': tip, 'height': '400'},
      };
      if (path.contains('/blocks/by-height/')) {
        expect(request.url.hasQuery, false);
        final height = request.url.pathSegments.last;
        return json({
          ...snapshot,
          'data': {
            'height': height,
            'block_id': height == '0' ? publicTestnetGenesis : checkpoint,
            'status': 'confirmed',
          },
        });
      }
      if (path.endsWith('/branches/utxos')) {
        expect(request.method, 'POST');
        expect(request.headers['origin'], ChronikV2Client.publicTestnetGateway);
        expect(request.url.queryParameters, {'snapshot_token': token});
        final body = jsonDecode(request.body) as Map;
        expect(body['page_size'], pageSize);
        expect(body['any_branch'], [root]);
        if (staleResponses > 0) {
          staleResponses--;
          return json({
            'error': {'code': 'stale_snapshot'},
          }, status: 409);
        }
        final pageIndex = body['cursor'] == null
            ? 0
            : int.parse(body['cursor'] as String);
        final exhausted = stopAfterFirstPage || pageIndex + 1 == pages;
        return json({
          ...snapshot,
          'snapshot_token': branchToken,
          'snapshot': {...binding, 'tip': branchTip, 'height': '400'},
          'coverage': {
            'complete': true,
            'scope': 'canonical_confirmed',
            'from_height': '0',
            'through_height': '400',
          },
          'data': {
            'exhausted': exhausted,
            'next_cursor': exhausted
                ? null
                : repeatCursor
                ? '1'
                : '${pageIndex + 1}',
            'items': [
              {
                'record': {
                  'txid': pageIndex.toRadixString(16).padLeft(64, '0'),
                  'out_idx': '2',
                  'value': '2000001',
                  'flags': '0',
                  'token_id': '00' * 32,
                  'has_token': false,
                  'has_state': false,
                  'is_burn': false,
                  'spend': null,
                  'branches': [root],
                  'paths': [
                    ['0'],
                  ],
                  'creation': {
                    'height': '10',
                    'block_id': tip,
                    'tx_index': '1',
                  },
                },
              },
            ],
          },
        });
      }
      fail('Unexpected gateway request: $path');
    }),
  );

  test(
    'matches documented testnet wire responses and paginates in one snapshot',
    () async {
      final client = create();
      final page = await client.branchUtxos([branch]);
      expect(page.tipHeight, 400);
      expect(page.utxos, hasLength(2));
      expect(page.utxos.first.output.value, BigInt.from(2000001));
      expect(page.utxos.first.output.branches.single, branch);
      expect(captured.map((request) => request.method), [
        'GET',
        'GET',
        'GET',
        'POST',
        'POST',
      ]);
    },
  );

  test(
    'wrong network and checkpoint are rejected before branch roots leave',
    () async {
      final client = create();
      statusBinding['profile_id'] = '0' * 64;
      await expectLater(client.branchUtxos([branch]), throwsStateError);
      expect(captured.map((request) => request.method), ['GET']);
      statusBinding['profile_id'] = publicTestnetIndexProfile;
      checkpoint = '0' * 64;
      await expectLater(client.branchUtxos([branch]), throwsStateError);
      expect(captured.map((request) => request.method), everyElement('GET'));
    },
  );

  test('refuses a response from a different snapshot', () async {
    final client = create();
    branchToken = '1234';
    await expectLater(client.branchUtxos([branch]), throwsStateError);
  });

  test(
    'an expired snapshot refreshes the checkpoint before retrying',
    () async {
      staleResponses = 1;
      stopAfterFirstPage = true;
      final page = await create().branchUtxos([branch]);
      expect(page.utxos, hasLength(1));
      expect(captured.map((request) => request.method), [
        'GET',
        'GET',
        'GET',
        'POST',
        'GET',
        'GET',
        'GET',
        'POST',
      ]);
    },
  );
  test('large inventory is not capped at 100 pages', () async {
    pages = 101;
    pageSize = '25';
    final page = await create().branchUtxos([branch, branch], pageSize: 25);
    expect(page.utxos, hasLength(101));
    expect(captured.where((r) => r.method == 'POST'), hasLength(101));
  });

  test('a page limit never returns a partial balance', () async {
    await expectLater(
      create().branchUtxos([branch], maxPagesPerBatch: 1),
      throwsStateError,
    );
    expect(captured.where((r) => r.method == 'POST'), hasLength(1));
  });

  test('rejects a repeated cursor without looping', () async {
    pages = 4;
    repeatCursor = true;
    await expectLater(create().branchUtxos([branch]), throwsStateError);
    expect(captured.where((r) => r.method == 'POST'), hasLength(2));
  });

  test('same snapshot token cannot accompany an inconsistent tip', () async {
    branchTip = '70' * 32;
    await expectLater(create().branchUtxos([branch]), throwsStateError);
  });
}
