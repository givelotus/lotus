import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/src/v2/public_testnet.dart';
import 'package:test/test.dart';

const root = '1414141414141414141414141414141414141414141414141414141414141414';
const tip = '6161616161616161616161616161616161616161616161616161616161616161';
const token = 'abcd';
final fixtureIndexProfile = '48' * 32;
final fixtureBlockOne = '23' * 32;

void main() {
  test(
    'holds public requests until the reset checkpoint is admitted',
    skip: 'Reset checkpoint is already admitted',
    () async {
      final client = ChronikV2Client.publicTestnet(
        client: MockClient(
          (_) async => fail('the public gateway was contacted'),
        ),
      );
      addTearDown(client.close);
      final missingPin = throwsA(
        isA<StateError>().having(
          (error) => error.message,
          'message',
          contains('Lotus testnet is waiting for its reset checkpoint'),
        ),
      );
      await expectLater(client.verifyIdentity(), missingPin);
      await expectLater(client.status(), missingPin);
      await expectLater(client.broadcast(Uint8List(0)), missingPin);
    },
  );

  final branch = Uint8List(32)..fillRange(0, 32, 0x14);
  late List<http.Request> captured;
  late String statusProfileId;
  late String checkpoint;
  late String checkpointTip;
  late int checkpointTipHeight;
  late int staleCheckpointResponses;
  late String branchToken;
  late bool stopAfterFirstPage;
  late int staleResponses;
  late int blocksWhileReading;
  late int pages;
  late int pageSize;
  late Int64 coinAmount;
  late String branchTip;
  late bool repeatCursor;

  setUp(() {
    captured = [];
    statusProfileId = fixtureIndexProfile;
    checkpoint = fixtureBlockOne;
    checkpointTip = tip;
    checkpointTipHeight = 400;
    staleCheckpointResponses = 0;
    branchToken = token;
    stopAfterFirstPage = false;
    staleResponses = 0;
    blocksWhileReading = 0;
    pages = 2;
    pageSize = 100;
    coinAmount = Int64(2000001);
    branchTip = tip;
    repeatCursor = false;
  });

  LotusSnapshot makeSnapshot(String tipHex, {int height = 400}) =>
      LotusSnapshot(
        genesis: HEX.decode(publicTestnetGenesis),
        chainId: HEX.decode(publicTestnetChainId),
        profileId: HEX.decode(fixtureIndexProfile),
        tip: HEX.decode(tipHex),
        height: Int64(height),
      );

  ChronikV2Client create() => ChronikV2Client.publicTestnetFixture(
    blockOne: fixtureBlockOne,
    indexProfile: fixtureIndexProfile,
    client: MockClient((request) async {
      captured.add(request);
      expect(request.url.origin, ChronikV2Client.publicTestnetGateway);
      final path = request.url.path;
      expect(path, startsWith('/api/v1/chronik/'));
      expect(request.headers['accept'], 'application/x-protobuf');
      if (path == '/api/v1/chronik/status') {
        final resp = LotusStatusResponse(
          ready: true,
          reason: 'ready',
          binding: LotusBinding(
            genesis: HEX.decode(publicTestnetGenesis),
            chainId: HEX.decode(publicTestnetChainId),
            profileId: HEX.decode(statusProfileId),
          ),
        );
        return http.Response.bytes(resp.writeToBuffer(), 200);
      }
      if (path.startsWith('/api/v1/chronik/explorer/blocks/by-height/')) {
        final height = int.parse(request.url.pathSegments.last);
        if (height == 1 && staleCheckpointResponses > 0) {
          staleCheckpointResponses--;
          return http.Response.bytes(
            LotusError(
              code: 'stale_snapshot',
              message: 'tip changed',
            ).writeToBuffer(),
            409,
          );
        }
        final resp = LotusBlockResponse(
          snapshotToken: token,
          snapshot: makeSnapshot(checkpointTip, height: checkpointTipHeight),
          block: LotusBlockDetail(
            summary: LotusBlockSummary(
              height: Int64(height),
              blockId: HEX.decode(
                height == 0 ? publicTestnetGenesis : checkpoint,
              ),
              status: 'confirmed',
            ),
          ),
        );
        return http.Response.bytes(resp.writeToBuffer(), 200);
      }
      if (path == '/api/v1/chronik/branches/utxos') {
        expect(request.method, 'POST');
        expect(request.headers['origin'], ChronikV2Client.publicTestnetGateway);
        expect(request.headers['content-type'], 'application/x-protobuf');
        expect(request.url.queryParameters, {'snapshot_token': token});
        final body = BranchQueryRequest.fromBuffer(request.bodyBytes);
        expect(body.pageSize, pageSize);
        expect(body.anyBranch, [HEX.decode(root)]);
        if (body.cursor.isNotEmpty && blocksWhileReading > 0) {
          checkpointTip = branchTip = '${70 + blocksWhileReading--}' * 32;
          return http.Response.bytes(
            LotusError(
              code: 'stale_snapshot',
              message: 'tip changed',
            ).writeToBuffer(),
            409,
          );
        }
        if (staleResponses > 0) {
          staleResponses--;
          return http.Response.bytes(
            LotusError(
              code: 'stale_snapshot',
              message: 'tip changed',
            ).writeToBuffer(),
            409,
          );
        }
        final pageIndex = body.cursor.isEmpty ? 0 : int.parse(body.cursor);
        final exhausted = stopAfterFirstPage || pageIndex + 1 == pages;
        final resp = BranchQueryResponse(
          snapshotToken: branchToken,
          snapshot: makeSnapshot(branchTip),
          coverage: LotusCoverage(
            complete: true,
            scope: 'canonical_confirmed',
            fromHeight: Int64(0),
            throughHeight: Int64(400),
          ),
          exhausted: exhausted,
          nextCursor: exhausted
              ? ''
              : repeatCursor
              ? '1'
              : '${pageIndex + 1}',
          items: [
            BranchMatch(
              record: LotusOutputRecord(
                txid: HEX.decode(pageIndex.toRadixString(16).padLeft(64, '0')),
                outIdx: 2,
                value: coinAmount,
                flags: 0,
                tokenId: List.filled(32, 0),
                hasToken: false,
                hasState: false,
                isBurn: false,
                branches: [HEX.decode(root)],
                paths: [
                  LotusBranchPath(indices: [0]),
                ],
                creation: LotusTxLocation(
                  height: Int64(10),
                  blockId: HEX.decode(tip),
                  txIndex: 1,
                ),
              ),
            ),
          ],
        );
        return http.Response.bytes(resp.writeToBuffer(), 200);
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
      expect(captured[1].url.queryParameters, isEmpty);
      expect(captured[2].url.queryParameters, {'snapshot_token': token});
    },
  );

  test(
    'wrong network and checkpoint are rejected before branch roots leave',
    () async {
      final client = create();
      statusProfileId = '0' * 64;
      await expectLater(client.branchUtxos([branch]), throwsStateError);
      expect(captured.map((request) => request.method), ['GET']);
      statusProfileId = fixtureIndexProfile;
      checkpoint = '0' * 64;
      await expectLater(client.branchUtxos([branch]), throwsStateError);
      expect(captured.map((request) => request.method), everyElement('GET'));
    },
  );

  test(
    'public coin reads reject amounts above the inclusive output cap',
    () async {
      stopAfterFirstPage = true;
      final limit = BigInt.one << 62;
      final client = create();
      final reads = [
        () => client.branchUtxos([branch]),
        () => client.branchUtxosAtSnapshot([branch], snapshotToken: token),
      ];
      coinAmount = Int64.parseInt(limit.toString());
      for (final read in reads) {
        expect((await read()).utxos.single.output.value, limit);
      }
      coinAmount = Int64.parseInt((limit + BigInt.one).toString());
      for (final read in reads) {
        await expectLater(read(), throwsA(isA<StateError>()));
      }
    },
  );

  test('refuses a response from a different snapshot', () async {
    final client = create();
    branchToken = '1234';
    await expectLater(client.branchUtxos([branch]), throwsStateError);
  });

  test(
    'public payment-code inventory splits 65 roots in one snapshot',
    () async {
      final roots = List.generate(
        65,
        (index) => Uint8List(32)..[0] = index + 1,
      );
      final batches = <List<List<int>>>[];
      final client = ChronikV2Client.publicTestnetFixture(
        blockOne: fixtureBlockOne,
        indexProfile: fixtureIndexProfile,
        client: MockClient((request) async {
          expect(request.method, 'POST');
          expect(request.url.path, '/api/v1/chronik/branches/utxos');
          expect(request.url.queryParameters, {'snapshot_token': token});
          final query = BranchQueryRequest.fromBuffer(request.bodyBytes);
          batches.add(query.anyBranch);
          if (query.anyBranch.length > 64) return http.Response('', 400);

          final branch = query.anyBranch.last;
          final page = BranchQueryResponse(
            snapshot: makeSnapshot(tip),
            snapshotToken: token,
            coverage: LotusCoverage(
              complete: true,
              scope: 'canonical_confirmed',
              throughHeight: Int64(400),
            ),
            items: [
              BranchMatch(
                record: LotusOutputRecord(
                  txid: branch,
                  value: Int64(2000001),
                  branches: [branch],
                  paths: [
                    LotusBranchPath(indices: [0]),
                  ],
                  creation: LotusTxLocation(
                    height: Int64(10),
                    blockId: HEX.decode(tip),
                    txIndex: 1,
                  ),
                ),
              ),
            ],
            exhausted: true,
          );
          return http.Response.bytes(page.writeToBuffer(), 200);
        }),
      );
      addTearDown(client.close);

      final page = await client.branchUtxosAtSnapshot(
        roots,
        snapshotToken: token,
      );
      expect(batches, [roots.sublist(0, 64), roots.sublist(64)]);
      expect(page.tip, HEX.decode(tip));
      expect(page.utxos.map((coin) => coin.txid), [roots[63], roots[64]]);
    },
  );

  test(
    'refuses checkpoints inconsistent with the canonical snapshot tip',
    () async {
      final client = create();
      for (final (height, hash) in [(0, publicTestnetGenesis), (1, tip)]) {
        checkpointTipHeight = height;
        checkpointTip = hash;
        await expectLater(client.verifyIdentity(), throwsStateError);
        await expectLater(client.branchUtxos([branch]), throwsStateError);
        expect(captured.map((request) => request.method), everyElement('GET'));
      }
      checkpointTip = fixtureBlockOne;
      await client.verifyIdentity();
    },
  );

  test(
    'a stale block-one pin retains the typed error and refreshes reads',
    () async {
      final client = create();
      staleCheckpointResponses = 1;
      await expectLater(
        client.verifyIdentity(),
        throwsA(
          isA<ChronikV2Exception>()
              .having((error) => error.statusCode, 'status', 409)
              .having((error) => error.code, 'code', 'stale_snapshot'),
        ),
      );

      captured.clear();
      staleCheckpointResponses = 1;
      stopAfterFirstPage = true;
      final page = await client.branchUtxos([branch]);
      expect(page.utxos, hasLength(1));
      expect(captured.map((request) => request.method), [
        'GET',
        'GET',
        'GET',
        'GET',
        'GET',
        'GET',
        'POST',
      ]);
      for (final offset in [0, 3]) {
        expect(captured[offset + 1].url.queryParameters, isEmpty);
        expect(captured[offset + 2].url.queryParameters, {
          'snapshot_token': token,
        });
      }
    },
  );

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
    pageSize = 25;
    final page = await create().branchUtxos([branch, branch], pageSize: 25);
    expect(page.utxos, hasLength(101));
    expect(captured.where((r) => r.method == 'POST'), hasLength(101));
  });

  // Anyone can add coins under a branch, so a limit lets a stranger stop its owner (A9).
  test('however many coins strangers send, the scan reads them all', () async {
    pages = 1001;
    pageSize = 25;
    final page = await create().branchUtxos([branch], pageSize: 25);
    expect(page.utxos, hasLength(1001));
  });

  // Reading the coins of strangers can take longer than the time to a block (A9).
  test('however many blocks come while it reads, the scan ends', () async {
    blocksWhileReading = 9;
    final page = await create().branchUtxos([branch]);
    expect(page.utxos, hasLength(2));
  });

  test('a node that shows no new block stops the scan', () async {
    staleResponses = 100;
    await expectLater(
      create().branchUtxos([branch]),
      throwsA(
        isA<ChronikV2Exception>().having(
          (error) => error.code,
          'code',
          'stale_snapshot',
        ),
      ),
    );
    expect(captured.where((r) => r.method == 'POST'), hasLength(4));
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

  test(
    'public testnet client supports both native and reverse-native hash orders',
    () async {
      final digest = List<int>.generate(32, (index) => index + 1);
      final defaultClient = ChronikV2Client.publicTestnet();
      addTearDown(defaultClient.close);
      expect(
        defaultClient.nodeHashOrder,
        LotusNodeHashOrder.fromProfile(publicTestnetRpcGenesisByteOrder),
      );

      for (final order in LotusNodeHashOrder.values) {
        final expectedHex = order.formatDigest(digest);
        final visited = <String>[];
        final client = ChronikV2Client.publicTestnetFixture(
          blockOne: fixtureBlockOne,
          indexProfile: fixtureIndexProfile,
          nodeHashOrder: order,
          client: MockClient((request) async {
            visited.add(request.url.path);
            if (request.url.path == '/api/v1/chronik/tx/$expectedHex') {
              return http.Response.bytes(
                Tx(
                  txid: digest,
                  block: BlockMetadata(height: 12),
                ).writeToBuffer(),
                200,
              );
            }
            if (request.url.path == '/api/v1/chronik/block/$expectedHex') {
              return http.Response.bytes(
                Block(
                  blockInfo: BlockInfo(
                    height: 12,
                    hash: digest,
                    sumInputSats: '10',
                    sumCoinbaseOutputSats: '2',
                    sumNormalOutputSats: '7',
                    sumBurnedSats: '1',
                  ),
                ).writeToBuffer(),
                200,
              );
            }
            fail('Unexpected path for ${order.name}: ${request.url.path}');
          }),
        );
        addTearDown(client.close);
        expect(client.nodeHashOrder, order);
        expect(client.formatRpcHash(digest), expectedHex);
        expect(client.parseRpcHash(expectedHex), digest);
        expect((await client.tx(digest)).txid, digest);
        expect(
          (await client.blockTotalsByHash(digest)).inputs,
          BigInt.from(10),
        );
        expect(visited, [
          '/api/v1/chronik/tx/$expectedHex',
          '/api/v1/chronik/block/$expectedHex',
        ]);
      }
    },
  );
}
