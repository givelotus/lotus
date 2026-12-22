import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

const base = '/mainnet/api/v1/chronik/';
const token = 'abcd';
final firstProfile = '48' * 32;

void main() {
  final branch = Uint8List(32)..fillRange(0, 32, 0x14);
  late List<http.Request> captured;
  late String genesis;
  late String chainId;
  late List<String> profiles;

  setUp(() {
    captured = [];
    genesis = mainnetGenesisChronik;
    chainId = mainnetSigningChainId;
    profiles = [firstProfile];
  });

  // Each response takes the next profile id; the last one repeats.
  String nextProfile() =>
      profiles.length > 1 ? profiles.removeAt(0) : profiles.single;

  LotusSnapshot snapshot() => LotusSnapshot(
    genesis: HEX.decode(genesis),
    chainId: HEX.decode(chainId),
    profileId: HEX.decode(nextProfile()),
    tip: HEX.decode(mainnetGenesisChronik),
    height: Int64(0),
  );

  ChronikV2Client create() => ChronikV2Client.publicMainnetFixture(
    client: MockClient((request) async {
      captured.add(request);
      expect(request.url.origin, ChronikV2Client.publicTestnetGateway);
      final path = request.url.path;
      expect(path, startsWith(base));
      if (path == '${base}status') {
        final resp = LotusStatusResponse(
          ready: true,
          reason: 'ready',
          binding: LotusBinding(
            genesis: HEX.decode(genesis),
            chainId: HEX.decode(chainId),
            profileId: HEX.decode(nextProfile()),
          ),
        );
        return http.Response.bytes(resp.writeToBuffer(), 200);
      }
      if (path == '${base}explorer/blocks/by-height/0') {
        final resp = LotusBlockResponse(
          snapshotToken: token,
          snapshot: snapshot(),
          block: LotusBlockDetail(
            summary: LotusBlockSummary(
              height: Int64(0),
              blockId: HEX.decode(mainnetGenesisChronik),
              status: 'confirmed',
            ),
          ),
        );
        return http.Response.bytes(resp.writeToBuffer(), 200);
      }
      if (path == '${base}branches/utxos') {
        expect(request.method, 'POST');
        expect(request.headers['origin'], ChronikV2Client.publicTestnetGateway);
        expect(request.url.queryParameters, {'snapshot_token': token});
        final resp = BranchQueryResponse(
          snapshotToken: token,
          snapshot: snapshot(),
          coverage: LotusCoverage(
            complete: true,
            scope: 'canonical_confirmed',
            fromHeight: Int64(0),
            throughHeight: Int64(0),
          ),
          exhausted: true,
        );
        return http.Response.bytes(resp.writeToBuffer(), 200);
      }
      fail('Unexpected gateway request: $path');
    }),
  );

  List<String> paths() => [for (final r in captured) r.url.path];

  test('checkpoint is the registry genesis', () {
    final client = create();
    expect(client.publicNetwork, V2Network.mainnet);
    expect(client.isPublic, isTrue);
    expect(client.checkpoint, mainnetGenesisChronik);
    expect(mainnetProfileId, 'lotus-mainnet');
  });

  test(
    'verifies at tip height 0 and returns an empty page without block 1',
    () async {
      final client = create();
      await client.verifyIdentity();
      final page = await client.branchUtxos([branch]);
      expect(page.tipHeight, 0);
      expect(page.tip, HEX.decode(mainnetGenesisChronik));
      expect(page.utxos, isEmpty);
      expect(
        page.utxos.fold(BigInt.zero, (sum, coin) => sum + coin.output.value),
        BigInt.zero,
      );
      expect(paths(), [
        '${base}status',
        '${base}explorer/blocks/by-height/0',
        '${base}status',
        '${base}explorer/blocks/by-height/0',
        '${base}branches/utxos',
      ]);
      expect(paths().any((path) => path.endsWith('/by-height/1')), isFalse);
    },
  );

  test('rejects a wrong genesis before branch roots leave', () async {
    genesis = '11' * 32;
    final client = create();
    await expectLater(
      client.branchUtxos([branch]),
      throwsA(
        isA<StateError>().having(
          (error) => error.message,
          'message',
          contains('Lotus mainnet'),
        ),
      ),
    );
    expect(paths(), ['${base}status']);
  });

  test('rejects a wrong chain id', () async {
    chainId = '22' * 32;
    final client = create();
    await expectLater(client.verifyIdentity(), throwsStateError);
    expect(paths(), ['${base}status']);
  });

  test('rejects a profile id that changes mid-session', () async {
    profiles = [firstProfile, '49' * 32];
    final client = create();
    await expectLater(client.verifyIdentity(), throwsStateError);
    expect(captured.map((r) => r.method), everyElement('GET'));
  });

  test('rejects a changed profile id on a later read', () async {
    final client = create();
    await client.verifyIdentity();
    profiles = ['49' * 32];
    await expectLater(client.branchUtxos([branch]), throwsStateError);
    expect(captured.map((r) => r.method), everyElement('GET'));
  });

  test('a fresh client learns the profile id again', () async {
    profiles = ['49' * 32];
    await create().verifyIdentity();
  });
}
