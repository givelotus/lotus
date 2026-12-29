import 'dart:convert';
import 'dart:io';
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

LotusOutputRecord _record(
  String txid,
  int idx,
  String root,
  String value, {
  int txIndex = 0,
  int height = 5,
  Int64? expiryHeight,
}) => LotusOutputRecord(
  txid: HEX.decode(txid),
  outIdx: idx,
  flags: 0,
  value: Int64.parseInt(value),
  tokenId: List.filled(32, 0),
  branches: [HEX.decode(root)],
  paths: [
    LotusBranchPath(indices: [0]),
  ],
  expiryHeight: expiryHeight,
  creation: LotusTxLocation(
    blockId: HEX.decode('bb' * 32),
    height: Int64(height),
    txIndex: txIndex,
    txid: HEX.decode(txid),
    txhash: HEX.decode('cc' * 32),
  ),
);

void main() {
  final root = 'ab' * 32;

  test('explicit regtest pins are verified before branch queries', () async {
    final profile = ChronikRegtestProfile(
      wallet: LotusWalletProfile.explicit(
        network: V2Network.regtest,
        chainId: HEX.decode('11' * 32),
        commitments: LotusCommitmentDomain.reset,
      ),
      genesis: '22' * 32,
      indexProfile: '33' * 32,
      blockOne: '01${'44' * 31}',
    );
    final visited = <String>[];
    var bindingIndex = '00' * 32;
    var blockOne = '55' * 32;
    var snapshotIndex = profile.indexProfile;
    var redirect = false;
    final completeCoverage = LotusCoverage(
      throughHeight: Int64(1),
      complete: true,
      scope: 'canonical_confirmed',
    );
    LotusCoverage? coverage = completeCoverage;
    final httpClient = MockClient((request) async {
      visited.add(request.url.path);
      expect(request.followRedirects, isFalse);
      if (redirect && request.url.path == '/status') {
        return http.Response(
          '',
          307,
          headers: {'location': 'https://example.invalid/status'},
        );
      }
      final data = switch (request.url.path) {
        '/status' => LotusStatusResponse(
          ready: true,
          binding: LotusBinding(
            chainId: profile.wallet.chainId,
            genesis: HEX.decode(profile.genesis),
            profileId: HEX.decode(bindingIndex),
          ),
        ).writeToBuffer(),
        '/block/0' => Block(
          blockInfo: BlockInfo(height: 0, hash: HEX.decode(profile.genesis)),
        ).writeToBuffer(),
        '/block/1' => Block(
          blockInfo: BlockInfo(height: 1, hash: HEX.decode(blockOne)),
        ).writeToBuffer(),
        '/branches/outputs' || '/branches/utxos' => BranchQueryResponse(
          snapshot: LotusSnapshot(
            chainId: profile.wallet.chainId,
            genesis: HEX.decode(profile.genesis),
            profileId: HEX.decode(snapshotIndex),
            tip: HEX.decode(blockOne),
            height: Int64(1),
          ),
          snapshotToken: 'aa',
          coverage: coverage,
          exhausted: true,
        ).writeToBuffer(),
        _ => throw StateError('Unexpected request path'),
      };
      return http.Response.bytes(data, 200);
    });
    addTearDown(httpClient.close);

    Future<ChronikV2Client> open([String url = 'http://127.0.0.1']) =>
        ChronikV2Client.openPinnedRegtest(
          url,
          profile: profile,
          client: httpClient,
        );
    await expectLater(open('https://example.invalid'), throwsArgumentError);
    expect(visited, isEmpty);
    await expectLater(open(), throwsStateError);
    expect(visited, ['/status']);

    bindingIndex = profile.indexProfile;
    visited.clear();
    await expectLater(open(), throwsStateError);
    expect(visited, ['/status', '/block/0', '/block/1']);

    blockOne = profile.blockOne;
    final client = await open();
    expect(client.regtestProfile, same(profile));
    expect(client.nodeHashOrder, LotusNodeHashOrder.reversed);
    expect(client.regtestCheckpointRpc, '${'44' * 31}01');
    final digestClient = await ChronikV2Client.openPinnedRegtest(
      'http://127.0.0.1',
      profile: profile,
      nodeHashOrder: LotusNodeHashOrder.digest,
      client: httpClient,
    );
    expect(digestClient.nodeHashOrder, LotusNodeHashOrder.digest);
    expect(digestClient.regtestCheckpointRpc, profile.blockOne);
    final profileOrderClient = await ChronikV2Client.openPinnedRegtest(
      'http://127.0.0.1',
      profile: ChronikRegtestProfile(
        wallet: profile.wallet,
        genesis: profile.genesis,
        indexProfile: profile.indexProfile,
        blockOne: profile.blockOne,
        nodeHashOrder: LotusNodeHashOrder.digest,
      ),
      client: httpClient,
    );
    expect(profileOrderClient.nodeHashOrder, LotusNodeHashOrder.digest);
    expect(profileOrderClient.regtestCheckpointRpc, profile.blockOne);
    visited.clear();
    blockOne = '55' * 32;
    await expectLater(client.branchUtxos([HEX.decode(root)]), throwsStateError);
    expect(visited, ['/status', '/block/0', '/block/1']);
    visited.clear();
    await expectLater(
      client.branchUtxosAtSnapshot([HEX.decode(root)], snapshotToken: 'aa'),
      throwsStateError,
    );
    expect(visited, ['/status', '/block/0', '/block/1']);

    blockOne = profile.blockOne;
    visited.clear();
    final coins = await client.branchUtxos([HEX.decode(root)]);
    expect(coins.tipHeight, 1);
    expect(visited, ['/status', '/block/0', '/block/1', '/branches/utxos']);
    final history = BranchQueryRequest(anyBranch: [HEX.decode(root)]);
    expect((await client.pinnedBranchOutputs(history)).snapshotToken, 'aa');
    expect(
      (await client.branchUtxosAtSnapshot([
        HEX.decode(root),
      ], snapshotToken: 'aa')).tipHeight,
      1,
    );
    for (final invalidCoverage in [
      null,
      completeCoverage.deepCopy()..complete = false,
      completeCoverage.deepCopy()..fromHeight = Int64(1),
      completeCoverage.deepCopy()..throughHeight = Int64.ZERO,
      completeCoverage.deepCopy()..scope = 'mempool',
    ]) {
      coverage = invalidCoverage;
      await expectLater(client.pinnedBranchOutputs(history), throwsStateError);
      await expectLater(
        client.branchUtxosAtSnapshot([HEX.decode(root)], snapshotToken: 'aa'),
        throwsStateError,
      );
      await expectLater(
        client.branchUtxos([HEX.decode(root)]),
        throwsStateError,
      );
    }
    coverage = completeCoverage;
    snapshotIndex = '00' * 32;
    await expectLater(client.branchUtxos([HEX.decode(root)]), throwsStateError);

    redirect = true;
    visited.clear();
    await expectLater(
      client.branchUtxos([HEX.decode(root)]),
      throwsA(isA<ChronikV2Exception>()),
    );
    expect(visited, ['/status']);
  });

  for (final (order, pathHash) in [
    (LotusNodeHashOrder.reversed, '${'02' * 31}01'),
    (LotusNodeHashOrder.digest, '01${'02' * 31}'),
  ]) {
    test('core hash paths and checkpoint use ${order.name}', () async {
      final digest = HEX.decode('01${'02' * 31}');
      final visited = <String>[];
      final client = ChronikV2Client(
        'http://127.0.0.1',
        regtestCheckpointRpc: pathHash,
        nodeHashOrder: order,
        client: MockClient((request) async {
          final path = request.url.path;
          visited.add(path);
          if (path == '/status') {
            final status = LotusStatusResponse(
              ready: true,
              binding: LotusBinding(
                chainId: HEX.decode(regtestSigningDomain),
                genesis: HEX.decode(regtestGenesisChronik),
                profileId: HEX.decode(regtestChronikIndexProfile),
              ),
            );
            return http.Response.bytes(status.writeToBuffer(), 200);
          }
          if (path == '/tx/$pathHash') {
            return http.Response.bytes(Tx(txid: digest).writeToBuffer(), 200);
          }
          if (path == '/broadcast-tx') {
            return http.Response.bytes(
              BroadcastTxResponse(txid: digest).writeToBuffer(),
              200,
            );
          }
          final block = Block(
            blockInfo: BlockInfo(
              height: path == '/block/0' ? 0 : 1,
              hash: path == '/block/0'
                  ? HEX.decode(regtestGenesisChronik)
                  : digest,
              sumInputSats: '1',
              sumCoinbaseOutputSats: '1',
              sumNormalOutputSats: '1',
              sumBurnedSats: '1',
            ),
          );
          return http.Response.bytes(block.writeToBuffer(), 200);
        }),
      );
      expect(client.nodeHashOrder, order);
      expect(client.formatRpcHash(digest), pathHash);
      expect(client.parseRpcHash(pathHash), digest);
      final txSub = WsSub.fromBuffer(client.txSubscription(digest));
      expect(txSub.txid.txid, pathHash);
      expect(txSub.isUnsub, isFalse);
      final txUnsub = WsSub.fromBuffer(
        client.txSubscription(digest, unsubscribe: true),
      );
      expect(txUnsub.txid.txid, pathHash);
      expect(txUnsub.isUnsub, isTrue);
      await client.verifyIdentity();
      expect((await client.tx(digest)).txid, digest);
      expect((await client.blockTotalsByHash(digest)).inputs, BigInt.one);
      expect(await client.broadcast(Uint8List(0)), digest);
      expect(visited, [
        '/status',
        '/block/0',
        '/block/1',
        '/tx/$pathHash',
        '/block/$pathHash',
        '/broadcast-tx',
      ]);
    });

    test('tx verifies the digest sent with ${order.name} RPC', () async {
      final original = HEX.decode('01${'02' * 31}');
      final argument = List<int>.of(original);
      final replacement = HEX.decode('03${'02' * 31}');
      var reported = replacement;
      final client = ChronikV2Client(
        'http://h',
        nodeHashOrder: order,
        client: MockClient((request) async {
          expect(request.method, 'GET');
          expect(request.url.path, '/tx/$pathHash');
          argument.first = replacement.first;
          return http.Response.bytes(
            Tx(
              txid: reported,
              block: BlockMetadata(height: 10),
            ).writeToBuffer(),
            200,
          );
        }),
      );

      await expectLater(client.tx(argument), throwsStateError);
      argument.first = original.first;
      reported = original;
      final transaction = await client.tx(argument);
      expect(transaction.txid, original);
      expect(transaction.height, 10);
    });

    test(
      'block totals reject a substituted hash with ${order.name} RPC',
      () async {
        final numericDigest = HEX.decode('01${'02' * 31}');
        final letterDigest = HEX.decode('ab${'cd' * 31}');
        final uppercasePath = order == LotusNodeHashOrder.digest
            ? 'AB${'CD' * 31}'
            : '${'CD' * 31}AB';
        final requested = <String>[];
        var reported = <int>[];
        final client = ChronikV2Client(
          'http://h',
          nodeHashOrder: order,
          client: MockClient((request) async {
            requested.add(request.url.pathSegments.last);
            return http.Response.bytes(
              Block(
                blockInfo: BlockInfo(
                  hash: reported,
                  height: 7,
                  sumInputSats: '1',
                  sumCoinbaseOutputSats: '0',
                  sumNormalOutputSats: '0',
                  sumBurnedSats: '0',
                ),
              ).writeToBuffer(),
              200,
            );
          }),
        );

        for (final (selector, digest) in [
          (pathHash, numericDigest),
          (uppercasePath, letterDigest),
        ]) {
          reported = digest.reversed.toList();
          await expectLater(
            client.blockTotals(selector),
            throwsFormatException,
          );
          reported = digest;
          expect((await client.blockTotals(selector)).inputs, BigInt.one);
        }
        expect(requested, [pathHash, pathHash, uppercasePath, uppercasePath]);
      },
    );

    test(
      'broadcast confirmation uses digest bytes with ${order.name} RPC',
      () async {
        final digest = HEX.decode('01${'02' * 31}');
        final wire = Uint8List.fromList([7, 0, 0, 0]);
        var reported = <int>[];
        var requests = 0;
        final client = ChronikV2Client(
          'http://h',
          nodeHashOrder: order,
          client: MockClient((request) async {
            requests++;
            expect(request.method, 'POST');
            expect(request.url.path, '/broadcast-tx');
            expect(
              BroadcastTxRequest.fromBuffer(request.bodyBytes).rawTx,
              wire,
            );
            return http.Response.bytes(
              BroadcastTxResponse(txid: reported).writeToBuffer(),
              200,
            );
          }),
        );
        await expectLater(
          client.broadcastVerified(wire, []),
          throwsArgumentError,
        );
        expect(requests, 0);

        for (final unexpected in [const <int>[], digest.reversed.toList()]) {
          reported = unexpected;
          await expectLater(
            client.broadcastVerified(wire, digest),
            throwsA(isA<BroadcastConfirmationException>()),
          );
        }
        reported = digest;
        expect(await client.broadcastVerified(wire, digest), digest);
        expect(requests, 3);
      },
    );
  }

  test('block totals verify the requested height and accept genesis', () async {
    final requested = <String>[];
    final digest = HEX.decode('01${'02' * 31}');
    List<int> reportedHash = digest;
    int? reportedHeight;
    final client = ChronikV2Client(
      'http://h',
      client: MockClient((request) async {
        requested.add(request.url.pathSegments.last);
        return http.Response.bytes(
          Block(
            blockInfo: BlockInfo(
              hash: reportedHash,
              height: reportedHeight,
              sumInputSats: '1',
              sumCoinbaseOutputSats: '0',
              sumNormalOutputSats: '0',
              sumBurnedSats: '0',
            ),
          ).writeToBuffer(),
          200,
        );
      }),
    );

    expect((await client.blockTotals('0')).inputs, BigInt.one);
    reportedHeight = 10;
    await expectLater(client.blockTotals('11'), throwsFormatException);
    expect((await client.blockTotals('+010')).inputs, BigInt.one);
    reportedHash = [];
    await expectLater(client.blockTotals('10'), throwsFormatException);
    expect(requested, ['0', '11', '+010', '10']);
  });

  test(
    'block totals retain values above 64 bits and require decimal strings',
    () async {
      final fixture =
          jsonDecode(
                File(
                  '../fixtures/chronik-block-totals.json',
                ).readAsStringSync(),
              )
              as Map<String, dynamic>;
      final values = Map<String, String>.from(fixture['totals'] as Map);
      var inputAmount = values['spent_atoms'];
      final client = ChronikV2Client(
        'http://h',
        client: MockClient((request) async {
          expect(request.url.path, '/block/10');
          return http.Response.bytes(
            Block(
              blockInfo: BlockInfo(
                height: 10,
                hash: HEX.decode('01${'02' * 31}'),
                sumInputSats: inputAmount,
                sumCoinbaseOutputSats: values['reward_atoms'],
                sumNormalOutputSats: values['sent_atoms'],
                sumBurnedSats: values['burned_atoms'],
              ),
            ).writeToBuffer(),
            200,
          );
        }),
      );
      final totals = await client.blockTotals('10');
      expect(totals.inputs.toString(), values['spent_atoms']);
      expect(totals.coinbase.toString(), values['reward_atoms']);
      expect(totals.outputs.toString(), values['sent_atoms']);
      expect(totals.burned.toString(), values['burned_atoms']);
      for (final amount in (fixture['invalid'] as List).cast<String>()) {
        inputAmount = amount;
        await expectLater(
          client.blockTotals('10'),
          throwsFormatException,
          reason: jsonEncode(amount),
        );
      }
    },
  );

  test(
    'pinned Chronik requires loopback, native binding and block one',
    () async {
      final checkpointWire = '01${'02' * 31}';
      final checkpoint = '${'02' * 31}01';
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
          expect(request.headers['accept'], 'application/x-protobuf');
          if (request.url.path == '/status') {
            final resp = LotusStatusResponse(
              ready: true,
              reason: 'ready',
              binding: LotusBinding(
                chainId: HEX.decode(regtestSigningDomain),
                genesis: HEX.decode(regtestGenesisChronik),
                profileId: HEX.decode(
                  bindingMatches ? regtestChronikIndexProfile : 'aa' * 32,
                ),
              ),
            );
            return http.Response.bytes(resp.writeToBuffer(), 200);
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
      expect(visited, ['/status', '/block/0', '/block/1']);
      checkpointMatches = false;
      await expectLater(client.verifyIdentity(), throwsStateError);
      bindingMatches = false;
      visited.clear();
      await expectLater(client.verifyIdentity(), throwsStateError);
      expect(visited, ['/status']);
    },
  );

  test(
    'fee quotes use a complete tip and, when pinned, the matching genesis',
    () async {
      final vectors =
          jsonDecode(
                File(
                  '../../tools/lotus-v2-reference/vectors/fee_vectors.json',
                ).readAsStringSync(),
              )
              as Map<String, dynamic>;
      expect(vectors['schema'], 'lotus/fee-vectors/11');
      final row = (vectors['rate_vectors'] as List)
          .cast<Map<String, dynamic>>()
          .singleWhere((row) => row['name'] == 'regtest-launch-h=101');
      Int64 fee(String key) => Int64.parseInt(row[key] as String);
      final reply = LotusStatusResponse(
        ready: true,
        binding: LotusBinding(
          chainId: HEX.decode(regtestSigningDomain),
          genesis: HEX.decode(regtestGenesisChronik),
          profileId: HEX.decode(regtestChronikIndexProfile),
        ),
        authoritativeAnchor: LotusAnchor(
          blockId: HEX.decode('dd' * 32),
          height: Int64(101),
        ),
        feeRate: LotusFeeRate(
          atomsPerKcu: fee('rate_per_kcu'),
          floorAtomsPerKcu: fee('floor_rate_per_kcu'),
          height: Int64(101),
          blockId: HEX.decode('dd' * 32),
        ),
        dustLimitAtoms: fee('dust_limit_atoms'),
      );
      final transport = MockClient((request) async {
        expect(request.url.path, '/status');
        return http.Response.bytes(reply.writeToBuffer(), 200);
      });
      final unpinned = ChronikV2Client('http://localhost', client: transport);
      final pinned = ChronikV2Client(
        'http://localhost',
        regtestCheckpointRpc: 'bb' * 32,
        client: transport,
      );
      for (final client in [unpinned, pinned]) {
        final quote = await client.feeParameters();
        expect(quote.relayAtomsPerKcu.toString(), row['rate_per_kcu']);
        expect(quote.floorAtomsPerKcu.toString(), row['floor_rate_per_kcu']);
        expect(quote.dustLimitAtoms.toString(), row['dust_limit_atoms']);
      }

      reply.feeRate.blockId = HEX.decode('cc' * 32);
      await expectLater(unpinned.feeParameters(), throwsStateError);
      await expectLater(pinned.feeParameters(), throwsStateError);
      reply.feeRate.clearBlockId();
      expect(await unpinned.feeParameters(), isA<ChronikFeeQuote>());

      reply.binding.genesis = HEX.decode('aa' * 32);
      await expectLater(pinned.feeParameters(), throwsStateError);
      reply.binding.genesis = HEX.decode(regtestGenesisChronik);
      reply.authoritativeAnchor.height = Int64(102);
      await expectLater(unpinned.feeParameters(), throwsStateError);
      await expectLater(pinned.feeParameters(), throwsStateError);
      reply.authoritativeAnchor.height = Int64(101);
      reply.authoritativeAnchor.blockId = HEX.decode('dd' * 31);
      await expectLater(unpinned.feeParameters(), throwsStateError);
      reply.authoritativeAnchor.blockId = HEX.decode('dd' * 32);
      reply.clearDustLimitAtoms();
      await expectLater(pinned.feeParameters(), throwsFormatException);
    },
  );

  test('private wallet inventory rejects a different genesis', () async {
    final snapshot = LotusSnapshot(
      chainId: HEX.decode(regtestSigningDomain),
      genesis: HEX.decode(regtestGenesisChronik),
      profileId: HEX.decode(regtestChronikIndexProfile),
      tip: HEX.decode('dd' * 32),
      height: Int64(9),
    );
    final client = ChronikV2Client(
      'http://localhost',
      regtestCheckpointRpc: 'bb' * 32,
      client: MockClient((request) async {
        expect(request.url.path, '/branches/utxos');
        return http.Response.bytes(
          BranchQueryResponse(
            snapshot: snapshot,
            exhausted: true,
          ).writeToBuffer(),
          200,
        );
      }),
    );
    expect((await client.branchUtxos([HEX.decode(root)])).tipHeight, 9);
    snapshot.genesis = HEX.decode('aa' * 32);
    await expectLater(client.branchUtxos([HEX.decode(root)]), throwsStateError);
  });

  test('branchUtxos pages through cursors and builds exact outputs', () async {
    final bodies = <BranchQueryRequest>[];
    final client = MockClient((req) async {
      expect(req.method, 'POST');
      expect(req.url.path, '/branches/utxos');
      expect(req.headers['content-type'], 'application/x-protobuf');
      expect(req.headers['accept'], 'application/x-protobuf');
      final body = BranchQueryRequest.fromBuffer(req.bodyBytes);
      bodies.add(body);
      final first = body.cursor.isEmpty;
      final resp = BranchQueryResponse(
        snapshotToken: 'aa',
        snapshot: LotusSnapshot(
          chainId: HEX.decode('00' * 32),
          genesis: HEX.decode('00' * 32),
          profileId: HEX.decode('11' * 32),
          tip: HEX.decode('dd' * 32),
          height: Int64(109),
          generation: Int64(7),
        ),
        items: [
          BranchMatch(
            record: _record(
              first ? '01' * 32 : '02' * 32,
              first ? 0 : 3,
              root,
              first ? '5000000000' : '42',
              txIndex: first ? 0 : 2,
              expiryHeight: first ? Int64(-1) : null,
            ),
            matchingPositions: [0],
          ),
        ],
        nextCursor: first ? 'ee' * 174 : '',
        exhausted: !first,
      );
      return http.Response.bytes(resp.writeToBuffer(), 200);
    });
    final chronik = ChronikV2Client('http://127.0.0.1:18442', client: client);
    final page = await chronik.branchUtxos([HEX.decode(root)]);
    expect(bodies.length, 2);
    expect(bodies.first.anyBranch, [HEX.decode(root)]);
    expect(bodies.first.pageSize, 100);
    expect(bodies.first.cursor, isEmpty);
    expect(bodies.last.cursor, 'ee' * 174);
    expect(page.tipHeight, 109);
    expect(page.utxos.length, 2);
    final u = page.utxos.first;
    expect(_h(u.txid), '01' * 32);
    expect(u.isCoinbase, isTrue);
    expect(u.height, 5);
    expect(u.expiryHeight, (BigInt.one << 64) - BigInt.one);
    expect(
      u.output.encode(),
      V2Output.payment(BigInt.from(5000000000), HEX.decode(root)).encode(),
    );
    expect(page.utxos.last.isCoinbase, isFalse);
    expect(page.utxos.last.outIndex, 3);
    expect(page.utxos.last.expiryHeight, isNull);
  });

  test(
    'direct payment-code inventory accepts 65 roots and preserves coin expiry',
    () async {
      final roots = [
        HEX.decode(root),
        for (var index = 0; index < 64; index++) Uint8List(32)..[0] = index + 1,
      ];
      var calls = 0;
      final client = ChronikV2Client(
        'http://localhost',
        client: MockClient((request) async {
          calls++;
          expect(request.url.queryParameters['snapshot_token'], 'aabb');
          expect(
            BranchQueryRequest.fromBuffer(request.bodyBytes).anyBranch,
            roots,
          );
          return http.Response.bytes(
            BranchQueryResponse(
              snapshotToken: 'aabb',
              snapshot: LotusSnapshot(
                chainId: HEX.decode(regtestSigningDomain),
                genesis: HEX.decode(regtestGenesisChronik),
                profileId: HEX.decode(regtestChronikIndexProfile),
                tip: HEX.decode('dd' * 32),
                height: Int64(9),
              ),
              items: [
                BranchMatch(
                  record: _record(
                    '01' * 32,
                    0,
                    root,
                    '50000',
                    expiryHeight: Int64(1100),
                  ),
                  matchingPositions: [0],
                ),
              ],
              exhausted: true,
            ).writeToBuffer(),
            200,
          );
        }),
      );
      final page = await client.branchUtxosAtSnapshot(
        roots,
        snapshotToken: 'aabb',
      );
      expect(calls, 1);
      expect(page.utxos.single.expiryHeight, BigInt.from(1100));
    },
  );

  test('a stale cursor restarts the query once the tip moves', () async {
    var calls = 0;
    final client = MockClient((req) async {
      calls++;
      final body = BranchQueryRequest.fromBuffer(req.bodyBytes);
      if (calls == 2) {
        return http.Response.bytes(
          LotusError(
            code: 'stale_cursor',
            message: 'cursor expired',
          ).writeToBuffer(),
          409,
        );
      }
      final resp = BranchQueryResponse(
        snapshotToken: 'aa',
        snapshot: LotusSnapshot(
          chainId: HEX.decode('00' * 32),
          profileId: HEX.decode('11' * 32),
          tip: HEX.decode('dd' * 32),
          height: Int64(9),
          generation: Int64(1),
        ),
        items: [
          BranchMatch(
            record: _record('01' * 32, 0, root, '7'),
            matchingPositions: [0],
          ),
        ],
        nextCursor: body.cursor.isEmpty && calls == 1 ? 'ee' * 174 : '',
        exhausted: !(body.cursor.isEmpty && calls == 1),
      );
      return http.Response.bytes(resp.writeToBuffer(), 200);
    });
    final page = await ChronikV2Client(
      'http://h',
      client: client,
    ).branchUtxos([HEX.decode(root)]);
    expect(calls, 3);
    expect(page.utxos.length, 1);
  });

  test(
    'LotusError protobuf surfaces as ChronikV2Exception with the code',
    () async {
      final client = MockClient(
        (_) async => http.Response.bytes(
          LotusError(
            code: 'index_unavailable',
            message: 'reorg in flight',
          ).writeToBuffer(),
          503,
        ),
      );
      expect(
        () => ChronikV2Client('http://h', client: client).status(),
        throwsA(
          isA<ChronikV2Exception>()
              .having((e) => e.code, 'code', 'index_unavailable')
              .having((e) => e.statusCode, 'status', 503),
        ),
      );
    },
  );

  test('roots are batched at 256 per request and must be 32 bytes', () async {
    var requests = 0;
    final client = MockClient((req) async {
      requests++;
      final body = BranchQueryRequest.fromBuffer(req.bodyBytes);
      expect(body.anyBranch.length, lessThanOrEqualTo(256));
      final resp = BranchQueryResponse(
        snapshot: LotusSnapshot(height: Int64(1)),
        exhausted: true,
      );
      return http.Response.bytes(resp.writeToBuffer(), 200);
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
          final body = BranchQueryRequest.fromBuffer(request.bodyBytes);
          final branch = HEX.encode(body.anyBranch.first);
          final batch = body.anyBranch.length;
          visited.add(batch);
          final current = visited.length == 1 ? 10 : 11;
          final resp = BranchQueryResponse(
            snapshot: LotusSnapshot(
              chainId: HEX.decode('00' * 32),
              profileId: HEX.decode('11' * 32),
              height: Int64(current),
              tip: HEX.decode(current == 10 ? 'dd' * 32 : 'ee' * 32),
              generation: Int64(current),
            ),
            items: [
              BranchMatch(
                record: _record(
                  batch == 256 ? '01' * 32 : '02' * 32,
                  0,
                  branch,
                  '$current',
                ),
              ),
            ],
            exhausted: true,
          );
          return http.Response.bytes(resp.writeToBuffer(), 200);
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
      () => ChronikV2Client(
        'http://h',
        client: client,
      ).broadcastVerified(Uint8List(1), Uint8List(32)),
      throwsA(
        isA<ChronikV2Exception>().having(
          (e) => e.message,
          'message',
          contains('bad-txns-in-belowout'),
        ),
      ),
    );
  });

  test('broadcastUntilKnown tells a refusal from a lost answer', () async {
    final digest = Uint8List(32)..[0] = 1;
    var known = false;
    var lost = 0;
    var arrives = true;
    String? refusal;
    var sent = 0;
    final client = ChronikV2Client(
      'http://h',
      client: MockClient((request) async {
        if (request.url.path != '/broadcast-tx') {
          return known
              ? http.Response.bytes(Tx(txid: digest).writeToBuffer(), 200)
              : http.Response.bytes(Error(msg: 'none').writeToBuffer(), 404);
        }
        sent++;
        if (refusal case final msg?) {
          return http.Response.bytes(Error(msg: msg).writeToBuffer(), 400);
        }
        known = arrives;
        if (lost-- > 0) throw http.ClientException('Connection reset');
        return http.Response.bytes(
          BroadcastTxResponse(txid: digest).writeToBuffer(),
          200,
        );
      }),
    );
    Future<Uint8List> send({int attempts = 3}) =>
        client.broadcastUntilKnown(Uint8List(1), digest, attempts: attempts);

    // The node has it; only its answer is lost.
    lost = 1;
    expect(await send(attempts: 1), digest);
    expect(sent, 1);

    // It says that it has it already.
    refusal = 'txn-already-in-mempool';
    expect(await send(attempts: 1), digest);

    // It never arrived: the same bytes go out again.
    refusal = null;
    known = arrives = false;
    lost = 1;
    await expectLater(
      send(attempts: 1),
      throwsA(isA<BroadcastConfirmationException>()),
    );
    lost = 1;
    sent = 0;
    expect(await send(attempts: 2), digest);
    expect(sent, 2);

    // Only a clear refusal of an unknown transaction is one.
    refusal = 'txn-mempool-conflict';
    await expectLater(send(), throwsA(isA<ChronikV2Exception>()));
    known = true;
    expect(await send(), digest);
  });

  test(
    'tx preserves mint input positions without inventing a spent coin',
    () async {
      final out = V2Output.payment(BigInt.from(1234), List.filled(32, 0xab));
      final pbTx = Tx(
        txid: List.filled(32, 5),
        version: 7,
        inputs: [
          TxInput(prevOut: OutPoint(txid: List.filled(32, 6), outIdx: 2)),
          TxInput(
            prevOut: OutPoint(txid: List.filled(32, 8), outIdx: 0),
            inputScript: [0x51],
            isMint: true,
          ),
          TxInput(
            prevOut: OutPoint(txid: List.filled(32, 7), outIdx: 3),
            expiredSpend: true,
          ),
        ],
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
      expect(tx.inputs.map((input) => input.prevOut.outIdx), [2, 0, 3]);
      expect(tx.inputs[1].isMint, isTrue);
      expect(tx.inputs[1].hasOutputScript(), isFalse);
      expect(tx.inputs[1].hasSats(), isFalse);
      expect(tx.spent.map((item) => item.outIndex), [2, 3]);
      expect(tx.spent.first.txid, List.filled(32, 6));
      expect(tx.spent.last.txid, List.filled(32, 7));
      expect(tx.spent.map((item) => item.isExpiredSpend), [false, true]);
      expect(tx.isConfirmed, isFalse);
    },
  );

  test('WebSocket decodes freeze, unfreeze, refreeze and confirmation', () {
    final txid = List<int>.generate(32, (i) => i);
    ChronikTxEvent freezeEvent([TxStatus? status]) => decodeChronikTxEvent(
      WsMsg.fromBuffer(
        WsMsg(
          tx: MsgTx(
            msgType: TxMsgType.TX_STATUS_CHANGED,
            txid: txid,
            txStatus: status,
          ),
        ).writeToBuffer(),
      ).tx,
    )!;

    final confirmed = decodeChronikTxEvent(
      WsMsg.fromBuffer(
        WsMsg(
          tx: MsgTx(msgType: TxMsgType.TX_CONFIRMED, txid: txid),
        ).writeToBuffer(),
      ).tx,
    )!;
    final events = [
      freezeEvent(TxStatus.TX_STATUS_FROZEN),
      freezeEvent(), // The wire omits the default TX_STATUS_UNCONFIRMED.
      freezeEvent(TxStatus.TX_STATUS_FROZEN),
      confirmed,
    ];
    expect(events.map((event) => event.kind), [
      ChronikTxEventKind.statusChanged,
      ChronikTxEventKind.statusChanged,
      ChronikTxEventKind.statusChanged,
      ChronikTxEventKind.confirmed,
    ]);
    expect(events.map((event) => event.status), [
      TxStatus.TX_STATUS_FROZEN,
      TxStatus.TX_STATUS_UNCONFIRMED,
      TxStatus.TX_STATUS_FROZEN,
      null,
    ]);
    for (final event in events) {
      expect(event.txid, txid);
    }
  });

  test('WebSocket ignores unknown transaction events and status values', () {
    final txid = List<int>.generate(32, (i) => i);
    final unknown = MsgTx(txid: txid);
    unknown.unknownFields.mergeVarintField(
      unknown.getTagNumber('msgType')!,
      Int64(TxMsgType.values.last.value + 1),
    );
    final tx = WsMsg.fromBuffer(WsMsg(tx: unknown).writeToBuffer()).tx;
    expect(tx.msgType, TxMsgType.TX_ADDED_TO_MEMPOOL);
    expect(decodeChronikTxEvent(tx), isNull);
    expect(
      decodeChronikTxEvent(MsgTx(txid: txid))!.kind,
      ChronikTxEventKind.added,
    );

    final unknownStatus = MsgTx(
      msgType: TxMsgType.TX_STATUS_CHANGED,
      txid: txid,
    );
    unknownStatus.unknownFields.mergeVarintField(
      unknownStatus.getTagNumber('txStatus')!,
      Int64(TxStatus.values.last.value + 1),
    );
    expect(
      decodeChronikTxEvent(MsgTx.fromBuffer(unknownStatus.writeToBuffer())),
      isNull,
    );
    expect(
      decodeChronikTxEvent(
        MsgTx(
          msgType: TxMsgType.TX_STATUS_CHANGED,
          txid: txid,
          txStatus: TxStatus.TX_STATUS_CONFIRMED,
        ),
      ),
      isNull,
    );
  });

  test('HTTP reconnect read can recover a missed status change', () async {
    final txid = List<int>.generate(32, (i) => i);
    final event = decodeChronikTxEvent(
      MsgTx(
        msgType: TxMsgType.TX_STATUS_CHANGED,
        txid: txid,
        txStatus: TxStatus.TX_STATUS_FROZEN,
      ),
    );
    expect(event?.status, TxStatus.TX_STATUS_FROZEN);
    for (final order in LotusNodeHashOrder.values) {
      final expectedPath = '/tx/${order.formatDigest(txid)}';
      final client = ChronikV2Client(
        'http://127.0.0.1',
        nodeHashOrder: order,
        client: MockClient((request) async {
          expect(request.url.path, expectedPath);
          return http.Response.bytes(
            Tx(
              txid: txid,
              txStatus: TxStatus.TX_STATUS_UNCONFIRMED,
            ).writeToBuffer(),
            200,
          );
        }),
      );
      addTearDown(client.close);
      expect(
        (await client.tx(event!.txid)).status,
        TxStatus.TX_STATUS_UNCONFIRMED,
      );
    }
  });

  test(
    'default client uses reversed order and public testnet tracks profile',
    () {
      final digest = List<int>.generate(32, (i) => i);
      final reversedHex = HEX.encode(digest.reversed.toList());
      final digestHex = HEX.encode(digest);
      final defaultClient = ChronikV2Client('http://localhost');
      final publicTestnet = ChronikV2Client.publicTestnet();
      final expectedTestnetOrder = LotusNodeHashOrder.fromProfile(
        publicTestnetRpcGenesisByteOrder,
      );
      addTearDown(defaultClient.close);
      addTearDown(publicTestnet.close);

      expect(defaultClient.nodeHashOrder, LotusNodeHashOrder.reversed);
      expect(defaultClient.formatRpcHash(digest), reversedHex);
      expect(defaultClient.parseRpcHash(reversedHex), digest);

      expect(publicTestnet.nodeHashOrder, expectedTestnetOrder);
      expect(
        publicTestnet.formatRpcHash(digest),
        expectedTestnetOrder.formatDigest(digest),
      );
      expect(
        publicTestnet.parseRpcHash(expectedTestnetOrder.formatDigest(digest)),
        digest,
      );

      expect(txidToRpcHex(digest), reversedHex);
      expect(txidFromRpcHex(reversedHex), digest);
      expect(txidToRpcHex(digest, order: LotusNodeHashOrder.digest), digestHex);
      expect(
        txidFromRpcHex(digestHex, order: LotusNodeHashOrder.digest),
        digest,
      );
    },
  );

  test(
    'WebSocket txid subscription formats string txid with selected order',
    () {
      final txid = List<int>.generate(32, (i) => i);
      final defaultSub = WsSub.fromBuffer(lotusTxSubscription(txid));
      expect(defaultSub.txid.txid, HEX.encode(txid.reversed.toList()));
      expect(defaultSub.isUnsub, isFalse);

      final digestSub = WsSub.fromBuffer(
        lotusTxSubscription(
          txid,
          order: LotusNodeHashOrder.digest,
          unsubscribe: true,
        ),
      );
      expect(digestSub.txid.txid, HEX.encode(txid));
      expect(digestSub.isUnsub, isTrue);
    },
  );

  test('default clients subscribe with the node script type "branch"', () {
    // lotusd chronik/native/ext/lotus_v2/groups/groups.cpp registers only
    // "branch" and "taproot".
    final root = List<int>.generate(32, (i) => i);
    final defaultClient = ChronikV2Client('http://localhost');
    final publicTestnet = ChronikV2Client.publicTestnet();
    addTearDown(defaultClient.close);
    addTearDown(publicTestnet.close);
    for (final message in [
      defaultClient.branchSubscription(root),
      publicTestnet.branchSubscription(root),
      v2BranchSubscription(root),
    ]) {
      final sub = WsSub.fromBuffer(message);
      expect(sub.script.scriptType, 'branch');
      expect(sub.script.payload, root);
    }
  });

  test('WebSocket subscription bytes for a V2 branch', () {
    final sub = WsSub.fromBuffer(v2BranchSubscription(Uint8List(32)..[0] = 1));
    expect(sub.script.scriptType, 'branch');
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
