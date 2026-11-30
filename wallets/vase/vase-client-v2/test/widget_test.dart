import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart' as proto;
import 'package:lotus_dart/v2.dart';
import 'package:vase_client_v2/main.dart';
import 'package:vase_client_v2/watch.dart';

final _root = 'ab' * 32;
final _address = V2Address.root(V2Network.regtest, HEX.decode(_root)).encode();
final _blockOne = '0a${'01' * 31}';
final _rpcCheckpoint = txidToRpcHex(HEX.decode(_blockOne));
final _knownWire = 'f1${'ef' * 31}';
final _knownId = txidToRpcHex(HEX.decode(_knownWire));
final _watchAddress = parseReceiveAddress(_address);

WatchConfig _config({
  String? checkpoint,
  String? address,
  String network = 'regtest',
  String endpoint = 'http://127.0.0.1:18672',
}) => WatchConfig(
  network: network,
  endpoint: endpoint,
  checkpoint: checkpoint ?? _rpcCheckpoint,
  address: address ?? _address,
);

class _ChronikFixture {
  String profile = indexProfile;
  String domain = signingDomain;
  String genesis = genesisChronik;
  String blockOne = _blockOne;
  String tip = '33' * 32;
  String generation = '6';
  String epoch = 'fixture-epoch';
  int height = 2;
  int requests = 0;
  int balanceRequests = 0;
  int lookupRequests = 0;
  bool wrongPage = false;
  bool missing = false;
  bool pending = false;
  bool wrongTxId = false;
  bool repeatOutpoint = false;
  bool duplicateOutpoint = false;
  int statusRequests = 0;
  Completer<void>? statusBarrier;
  bool outage = false;
  bool endlessPages = false;
  int conflictsRemaining = 0;
  String expectedRoot = _root;

  Map<String, Object> get anchor => {'height': '$height', 'block_id': tip};
  Map<String, Object> get snapshot => {
    'tip': tip,
    'height': '$height',
    'chain_id': domain,
    'profile_id': profile,
  };

  WatchReader reader({WatchConfig? config}) =>
      WatchReader(config ?? _config(), MockClient(_handle));

  http.Response _json(Map<String, Object?> data) =>
      http.Response(jsonEncode(data), 200);

  Future<http.Response> _handle(http.Request request) async {
    requests++;
    expect(request.followRedirects, isFalse);
    final path = request.url.path;
    if (path == '/v2/explorer/v1/status') {
      statusRequests++;
      await statusBarrier?.future;
      if (outage) return http.Response('', 503);
      return _json({
        'api_version': '1',
        'ready': true,
        'binding': {
          'profile_id': profile,
          'chain_id': domain,
          'genesis': genesis,
        },
        'indexed_anchor': anchor,
        'authoritative_anchor': anchor,
        'generation': generation,
        'service_epoch': epoch,
      });
    }
    if (path == '/v2/status') {
      return _json({
        'version': 2,
        'ready': true,
        'confirmed_only': true,
        'pool_indexed': false,
        'generation': generation,
        'snapshot': snapshot,
      });
    }
    if (path == '/blockchain-info') {
      return http.Response.bytes(
        proto.BlockchainInfo(
          tipHash: HEX.decode(tip),
          tipHeight: height,
        ).writeToBuffer(),
        200,
      );
    }
    if (path.startsWith('/block/')) {
      final blockHeight = int.parse(path.split('/').last);
      final hash = switch (blockHeight) {
        0 => genesis,
        1 => blockOne,
        _ => tip,
      };
      return http.Response.bytes(
        proto.Block(
          blockInfo: proto.BlockInfo(
            height: blockHeight,
            hash: HEX.decode(hash),
          ),
        ).writeToBuffer(),
        200,
      );
    }
    if (path == '/v2/branches/utxos') {
      balanceRequests++;
      expect(request.method, 'POST');
      final query = jsonDecode(request.body) as Map;
      expect(query['any_branch'], [expectedRoot]);
      final first = query['cursor'] == null;
      if (!first && conflictsRemaining > 0) {
        conflictsRemaining--;
        return http.Response('', 409);
      }
      final records = first
          ? [
              _output(0, amount: '9007199254740993'),
              _output(1, flags: 1, token: 'aa' * 32),
              _output(2, flags: 4),
              _output(
                3,
                paths: [
                  [0, 1],
                ],
                branches: [_root, 'ee' * 32],
              ),
              _output(
                4,
                paths: [
                  [0],
                  [0],
                ],
              ),
              _output(5, branches: ['ba' * 32]),
              _output(6, flags: 0, token: 'aa' * 32),
              _output(7)..['state_root'] = 'fa' * 32,
            ]
          : endlessPages
          ? <Map<String, Object?>>[]
          : [
              if (repeatOutpoint)
                _output(
                  0,
                  flags: 1,
                  token: 'aa' * 32,
                  amount: '9007199254740993',
                ),
              if (duplicateOutpoint) _output(0, amount: '9007199254740993'),
              _output(8, amount: '2'),
            ];
      return _json({
        'version': 2,
        'confirmed_only': true,
        'generation': generation,
        'snapshot': {...snapshot, if (wrongPage && !first) 'tip': 'da' * 32},
        'outputs': [
          for (final record in records)
            {
              'record': record,
              'matching_positions': [0],
            },
        ],
        'cursor': endlessPages
            ? 'cursor-$balanceRequests'
            : first
            ? 'next'
            : null,
      });
    }
    if (path == '/tx/$_knownId') {
      lookupRequests++;
      if (missing) return http.Response('', 404);
      return http.Response.bytes(
        proto.Tx(
          txid: HEX.decode(wrongTxId ? 'aa' * 32 : _knownWire),
          version: 7,
          outputs: [proto.TxOutput()],
          block: pending
              ? null
              : proto.BlockMetadata(height: 1, hash: HEX.decode(blockOne)),
        ).writeToBuffer(),
        200,
      );
    }
    throw StateError('Unexpected request $path');
  }
}

Map<String, Object?> _output(
  int index, {
  String amount = '123456789',
  int flags = 0,
  String? token,
  List<Object>? paths,
  List<String>? branches,
}) => {
  'txid': _knownWire,
  'out_idx': index,
  'flags': flags,
  'value': amount,
  'token_id': token ?? '00' * 32,
  'branches': branches ?? [_root],
  'paths':
      paths ??
      [
        [0],
      ],
  'creation': {'height': '1', 'txid': _knownWire, 'block_id': _blockOne},
  'spend': null,
};

void main() {
  final collaboratorAddress = V2Address.root(
    V2Network.testnet,
    HEX.decode(_root),
  );

  WatchConfig collaboratorConfig({String? address, String? checkpoint}) =>
      WatchConfig(
        network: 'testnet',
        selectedProfile: collaboratorWatchProfile.id,
        endpoint: 'http://127.0.0.1:18672',
        checkpoint: checkpoint ?? _rpcCheckpoint,
        address: address ?? collaboratorAddress.encode(),
      );

  _ChronikFixture collaboratorFixture() => _ChronikFixture()
    ..profile = collaboratorWatchProfile.index
    ..domain = collaboratorWatchProfile.domain
    ..genesis = collaboratorWatchProfile.chronikGenesis;

  test('collaborator watch profile matches the versioned private registry', () {
    final profiles =
        jsonDecode(
              File(
                '../../../docs/lotus-v2/network-profiles/collaborator-testnet/'
                'profiles-testnet-2-v1.json',
              ).readAsStringSync(),
            )['profiles']
            as Map;
    final profile = collaboratorConfig().profile;
    final row = profiles[profile.id] as Map;
    expect(row['status'], 'provisional-daemon');
    expect(row['extension_signing_enabled'], false);
    expect(row['release_eligible'], false);
    expect(row['owner_approved'], false);
    expect(row['native_transaction_version'], v2TxVersion);
    expect(row['rpc_genesis_byte_order'], 'reverse-native');
    expect(profile.network.hrp, row['native_address_hrp']);
    expect(profile.rpcGenesis, row['genesis_rpc_hex']);
    expect(profile.chronikGenesis, row['genesis_chronik_hex']);
    expect(
      txidToRpcHex(HEX.decode(profile.chronikGenesis)),
      profile.rpcGenesis,
    );
    expect(profile.reference, row['caip2']);
    expect(profile.domain, row['signing_chain_id_hex']);
    expect(profile.index, row['chronik_index_profile_id']);
    expect(profile.commit, row['source_commit']);
    expect(profile.tree, row['source_tree']);
    expect(() => profile.network.chainId, throwsUnsupportedError);
  });

  test('only the exact profile enables loopback testnet watching', () async {
    for (final (network, id) in [
      ('testnet', ''),
      ('testnet', 'lotus-v2-public-testnet-1'),
      ('testnet', profileId),
      ('regtest', collaboratorWatchProfile.id),
      ('mainnet', collaboratorWatchProfile.id),
    ]) {
      expect(
        () => WatchConfig(
          network: network,
          selectedProfile: id,
          endpoint: 'http://127.0.0.1:18672',
          checkpoint: _rpcCheckpoint,
        ),
        throwsA(isA<PreviewFailure>()),
      );
    }
    expect(
      () => collaboratorConfig(address: _address),
      throwsA(isA<PreviewFailure>()),
    );
    final fixture = collaboratorFixture();
    final reader = fixture.reader(config: collaboratorConfig());
    await expectLater(
      reader.balance(_watchAddress),
      throwsA(isA<PreviewFailure>()),
    );
    await expectLater(
      reader.readFixtureCoin(
        funding: NativeTxId.parse(_knownWire),
        xOnlyPublicKey: [],
      ),
      throwsA(isA<PreviewFailure>()),
    );
    await expectLater(
      reader.readFixtureFeePolicy((
        height: 2,
        tip: '33' * 32,
        generation: '6',
        epoch: 'fixture-epoch',
      )),
      throwsA(isA<PreviewFailure>()),
    );
    expect(fixture.requests, 0);
  });

  test(
    'binds the same provisional checkpoint and native ID for reads',
    () async {
      final wrong = collaboratorFixture();
      await expectLater(
        wrong
            .reader(config: collaboratorConfig(checkpoint: _blockOne))
            .balance(collaboratorAddress),
        throwsA(isA<PreviewFailure>()),
      );
      expect(wrong.balanceRequests, 0);
      expect(wrong.lookupRequests, 0);
      final correct = collaboratorFixture();
      final reader = correct.reader(config: collaboratorConfig());
      final balance = await reader.balance(collaboratorAddress);
      expect(balance.outputCount, 2);
      final transaction = await reader.lookup(
        NativeTxId.parse(_knownWire),
        balance.anchor,
      );
      expect(transaction?.height, 1);
      expect(transaction?.id.hex, _knownWire);
      expect(correct.lookupRequests, 1);
    },
  );

  testWidgets(
    'labels and copies the verified txpi address after rejecting rxpi input',
    (tester) async {
      final messenger = tester.binding.defaultBinaryMessenger;
      final writes = <String>[];
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.setData') {
          writes.add((call.arguments as Map)['text'] as String);
        }
        return null;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
      });
      final fixture = collaboratorFixture();
      await tester.pumpWidget(
        VasePreview(
          reader: fixture.reader(config: collaboratorConfig(address: '')),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.text('Provisional collaborator testnet · Watch-only'),
        findsOneWidget,
      );
      expect(find.text('V2 testnet receive address'), findsOneWidget);
      expect(find.text(collaboratorWatchProfile.id), findsOneWidget);
      await tester.enterText(find.byType(TextField).first, _address);
      await tester.tap(find.text('Watch address'));
      await tester.pumpAndSettle();
      expect(
        find.text('Enter a valid Lotus V2 testnet receive address.'),
        findsOneWidget,
      );
      expect(fixture.requests, 0);
      expect(writes, isEmpty);

      final encoded = collaboratorAddress.encode();
      await tester.enterText(find.byType(TextField).first, encoded);
      await tester.tap(find.text('Watch address'));
      await tester.pumpAndSettle();
      final copyAddress = find.text('Copy address');
      await tester.ensureVisible(copyAddress);
      await tester.tap(copyAddress);
      await tester.pumpAndSettle();
      expect(find.text('Testnet address copied'), findsOneWidget);
      expect(find.text('Regtest address copied'), findsNothing);
      expect(writes, [encoded]);
      await tester.pumpWidget(const SizedBox());
    },
  );

  test(
    'requires explicit regtest, a pinned checkpoint, loopback and a V2 receive address',
    () {
      for (final create in [
        () => _config(network: ''),
        () => _config(network: 'testnet'),
        () => _config(endpoint: 'https://wallet.example'),
        () => _config(checkpoint: ''),
        () => _config(address: 'lotus_legacy_address'),
        () => _config(
          address: V2Address.root(
            V2Network.testnet,
            HEX.decode(_root),
          ).encode(),
        ),
      ]) {
        expect(create, throwsA(isA<PreviewFailure>()));
      }
    },
  );

  test(
    'rejects wrong profile, genesis, domain and an independently wrong checkpoint before wallet requests',
    () async {
      for (final source in [
        _ChronikFixture()..profile = 'aa' * 32,
        _ChronikFixture()..domain = 'aa' * 32,
        _ChronikFixture()..genesis = 'aa' * 32,
        _ChronikFixture()..blockOne = 'aa' * 32,
      ]) {
        await expectLater(
          source.reader().balance(_watchAddress),
          throwsA(isA<PreviewFailure>()),
        );
        expect(source.balanceRequests, 0);
        expect(source.lookupRequests, 0);
      }
    },
  );

  test(
    'counts only exact confirmed native output paths with lossless atom arithmetic',
    () async {
      final fixture = _ChronikFixture();
      final result = await fixture.reader().balance(_watchAddress);
      expect(fixture.balanceRequests, 2);
      expect(result.atoms, BigInt.parse('9007199254740995'));
      expect(result.outputCount, 2);
      expect(result.stateCount, 2);
    },
  );

  test('rejects changing page anchors and conflicting outpoints', () async {
    for (final source in [
      _ChronikFixture()..wrongPage = true,
      _ChronikFixture()..repeatOutpoint = true,
    ]) {
      await expectLater(
        source.reader().balance(_watchAddress),
        throwsA(isA<PreviewFailure>()),
      );
    }
  });

  test('identical repeated outpoints count once across pages', () async {
    final fixture = _ChronikFixture()..duplicateOutpoint = true;
    final result = await fixture.reader().balance(_watchAddress);
    expect(result.atoms, BigInt.parse('9007199254740995'));
    expect(result.outputCount, 2);
  });

  test(
    'retries one conflict from the start and stops at the shared page budget',
    () async {
      final fixture = _ChronikFixture()..conflictsRemaining = 1;
      final result = await fixture.reader().balance(_watchAddress);
      expect(result.atoms, BigInt.parse('9007199254740995'));
      expect(fixture.balanceRequests, 4);

      final repeated = _ChronikFixture()..conflictsRemaining = 2;
      await expectLater(
        repeated.reader().balance(_watchAddress),
        throwsA(isA<PreviewFailure>()),
      );
      expect(repeated.balanceRequests, 4);

      final long = _ChronikFixture()..endlessPages = true;
      await expectLater(
        long.reader().balance(_watchAddress),
        throwsA(
          isA<PreviewFailure>().having(
            (e) => e.kind,
            'kind',
            FailureKind.transient,
          ),
        ),
      );
      expect(long.balanceRequests, 12);
    },
  );

  test(
    'binds an asymmetric native transaction ID to its RPC-order URL and block',
    () async {
      final fixture = _ChronikFixture();
      final reader = fixture.reader();
      final anchor = await reader.verify();
      final id = NativeTxId.parse(_knownWire.toUpperCase());
      expect(_knownId, isNot(_knownWire));
      final transaction = (await reader.lookup(id, anchor))!;
      expect(transaction.id.hex, _knownWire);
      expect(transaction.height, 1);
      expect(transaction.outputs, 1);
      fixture.pending = true;
      expect((await reader.lookup(id, anchor))?.height, isNull);
      fixture.wrongTxId = true;
      await expectLater(
        reader.lookup(id, anchor),
        throwsA(
          isA<PreviewFailure>().having(
            (e) => e.kind,
            'kind',
            FailureKind.lookup,
          ),
        ),
      );
      fixture.wrongTxId = false;
      fixture.missing = true;
      expect(await reader.lookup(id, anchor), isNull);
      fixture.epoch = 'replacement-service';
      await expectLater(
        reader.lookup(id, anchor),
        throwsA(isA<PreviewFailure>()),
      );
      expect(fixture.lookupRequests, 4);
    },
  );

  testWidgets(
    'shows network identity when admission fails and hides balances',
    (tester) async {
      final fixture = _ChronikFixture()..profile = 'aa' * 32;
      await tester.pumpWidget(VasePreview(reader: fixture.reader()));
      await tester.pumpAndSettle();
      expect(find.text('Isolated regtest · Watch-only'), findsOneWidget);
      expect(find.text(profileId), findsOneWidget);
      expect(find.text(_rpcCheckpoint), findsOneWidget);
      expect(
        find.text(
          'Chronik identity does not match the admitted regtest profile.',
        ),
        findsOneWidget,
      );
      expect(find.text('Confirmed matching outputs'), findsNothing);
      await tester.enterText(find.byType(TextField).last, _knownWire);
      await tester.ensureVisible(find.text('Refresh and check'));
      final checkedBefore = fixture.statusRequests;
      await tester.tap(find.text('Refresh and check'));
      await tester.pumpAndSettle();
      expect(fixture.statusRequests, checkedBefore + 1);
      expect(fixture.balanceRequests, 0);
      expect(fixture.lookupRequests, 0);
      expect(find.text('Confirmed matching outputs'), findsNothing);
    },
  );

  testWidgets(
    'refreshes and checks the same transaction after the tip advances',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(900, 900));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final fixture = _ChronikFixture();
      await tester.pumpWidget(VasePreview(reader: fixture.reader()));
      await tester.pumpAndSettle();
      expect(find.text('9007199254.740995 XPI'), findsOneWidget);
      expect(
        find.text('2 matching unspent output(s) at block 2'),
        findsOneWidget,
      );
      await tester.enterText(find.byType(TextField).last, _knownWire);
      await tester.tap(find.text('Find transaction'));
      await tester.pumpAndSettle();
      expect(find.text('Confirmed at block 1'), findsOneWidget);
      fixture.height = 3;
      fixture.tip = '34' * 32;
      fixture.generation = '7';
      await tester.pump(const Duration(seconds: 16));
      await tester.pumpAndSettle();
      expect(
        find.text('Chronik changed. Refresh to verify again.'),
        findsOneWidget,
      );
      expect(find.text('9007199254.740995 XPI'), findsNothing);
      expect(find.text('Confirmed at block 1'), findsNothing);
      expect(find.text('Unverified'), findsOneWidget);
      expect(fixture.lookupRequests, 1);
      final receive = find.byType(TextField).first;
      final transaction = find.byType(TextField).last;
      final draft = V2Address.root(V2Network.regtest, HEX.decode('ac' * 32));
      await tester.enterText(receive, draft.encode());
      expect(
        tester.widget<TextField>(transaction).controller!.text,
        _knownWire,
      );
      final checkedBefore = fixture.statusRequests;
      final balanceBefore = fixture.balanceRequests;
      fixture.statusBarrier = Completer<void>();
      await tester.tap(find.text('Refresh and check'));
      await tester.tap(find.text('Refresh and check'));
      await tester.pump(const Duration(milliseconds: 50));
      expect(fixture.statusRequests, checkedBefore + 1);
      expect(fixture.lookupRequests, 1);
      fixture.statusBarrier!.complete();
      await tester.pumpAndSettle();
      expect(fixture.balanceRequests, balanceBefore + 2);
      expect(fixture.lookupRequests, 2);
      expect(find.widgetWithText(SelectableText, _address), findsOneWidget);
      expect(find.widgetWithText(SelectableText, draft.encode()), findsNothing);
      expect(
        find.text('2 matching unspent output(s) at block 3'),
        findsOneWidget,
      );
      expect(find.text('Confirmed at block 1'), findsOneWidget);

      await tester.tap(find.text('Refresh outputs'));
      await tester.pumpAndSettle();
      expect(fixture.lookupRequests, 2);
      expect(find.text('Confirmed at block 1'), findsNothing);
      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'accepts a public watch address and clears previous results for its replacement',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(900, 1080));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final fixture = _ChronikFixture();
      await tester.pumpWidget(
        VasePreview(
          reader: fixture.reader(config: _config(address: '')),
        ),
      );
      await tester.pumpAndSettle();
      expect(fixture.balanceRequests, 0);
      final field = find.byType(TextField).first;
      await tester.enterText(field, 'lotus_legacy_address');
      await tester.tap(find.text('Watch address'));
      await tester.pumpAndSettle();
      expect(
        find.text('Enter a valid Lotus V2 regtest receive address.'),
        findsOneWidget,
      );
      expect(fixture.balanceRequests, 0);

      await tester.enterText(field, ' ${_address.toUpperCase()} ');
      await tester.tap(find.text('Watch address'));
      await tester.pumpAndSettle();
      expect(find.text('9007199254.740995 XPI'), findsOneWidget);
      expect(find.text('2 state-bearing output(s) excluded'), findsOneWidget);
      final transaction = find.byType(TextField).last;
      await tester.enterText(transaction, _knownWire);
      await tester.tap(find.text('Find transaction'));
      await tester.pumpAndSettle();
      expect(find.text('Confirmed at block 1'), findsOneWidget);

      final next = V2Address.root(
        V2Network.regtest,
        HEX.decode('ac' * 32),
      ).encode();
      fixture.outage = true;
      await tester.enterText(field, next);
      await tester.tap(find.text('Watch address'));
      await tester.pumpAndSettle();
      expect(find.widgetWithText(SelectableText, next), findsOneWidget);
      expect(find.text('9007199254.740995 XPI'), findsNothing);
      expect(find.text('Confirmed matching outputs · stale'), findsNothing);
      expect(find.text('Confirmed at block 1'), findsNothing);
      expect(tester.widget<TextField>(transaction).controller!.text, isEmpty);
      expect(fixture.lookupRequests, 1);
    },
  );

  testWidgets(
    'keeps outputs on lookup failure or repeated transient outage and clears on wrong identity',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(900, 1100));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final fixture = _ChronikFixture()..wrongTxId = true;
      await tester.pumpWidget(VasePreview(reader: fixture.reader()));
      await tester.pumpAndSettle();

      await tester.enterText(find.byType(TextField).last, _knownWire);
      await tester.tap(find.text('Find transaction'));
      await tester.pumpAndSettle();
      expect(
        find.text(
          'Chronik returned a different transaction or a non-V2 record.',
        ),
        findsOneWidget,
      );
      expect(find.text('9007199254.740995 XPI'), findsOneWidget);
      expect(find.text('Confirmed matching outputs · stale'), findsNothing);

      fixture.wrongTxId = false;
      await tester.tap(find.text('Find transaction'));
      await tester.pumpAndSettle();
      expect(find.text('Confirmed at block 1'), findsOneWidget);

      fixture.outage = true;
      for (var attempt = 0; attempt < 2; attempt++) {
        await tester.tap(find.text('Refresh outputs'));
        await tester.pumpAndSettle();
        expect(find.text('9007199254.740995 XPI'), findsOneWidget);
        expect(find.text('Confirmed matching outputs · stale'), findsOneWidget);
        expect(
          find.text('Last verified transaction status · stale'),
          findsOneWidget,
        );
        expect(find.text('Refresh and check'), findsOneWidget);
        expect(fixture.lookupRequests, 2);
      }

      fixture.outage = false;
      fixture.blockOne = 'aa' * 32;
      await tester.tap(find.text('Refresh outputs'));
      await tester.pumpAndSettle();
      expect(find.text('9007199254.740995 XPI'), findsNothing);
      expect(
        find.text('Block-one checkpoint mismatch. Verify the private source.'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'corrects a malformed ID without a read and fails closed on a changed balance page',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(900, 1100));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final fixture = _ChronikFixture()..outage = true;
      await tester.pumpWidget(VasePreview(reader: fixture.reader()));
      await tester.pumpAndSettle();

      final transaction = find.byType(TextField).last;
      await tester.enterText(transaction, 'wrong ID');
      final checkedBefore = fixture.statusRequests;
      await tester.tap(find.text('Refresh and check'));
      await tester.pumpAndSettle();
      expect(
        find.text('Enter a 64-character hexadecimal transaction ID.'),
        findsOneWidget,
      );
      expect(fixture.statusRequests, checkedBefore);
      expect(fixture.balanceRequests, 0);
      expect(fixture.lookupRequests, 0);

      fixture.outage = false;
      fixture.wrongPage = true;
      await tester.enterText(transaction, _knownWire);
      await tester.tap(find.text('Refresh and check'));
      await tester.pumpAndSettle();
      expect(
        find.text(
          'Chronik changed during the balance read. Refresh to verify again.',
        ),
        findsOneWidget,
      );
      // The existing balance reader retries a changed snapshot once.
      expect(fixture.balanceRequests, 4);
      expect(fixture.lookupRequests, 0);
      expect(find.text('Confirmed matching outputs'), findsNothing);
      expect(find.text('Confirmed at block 1'), findsNothing);
      expect(
        tester.widget<TextField>(transaction).controller!.text,
        _knownWire,
      );
    },
  );

  testWidgets('exposes and copies the verified result transaction ID', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(900, 1100));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final messenger = tester.binding.defaultBinaryMessenger;
    final writes = <String>[];
    var clipboardUnavailable = true;
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method != 'Clipboard.setData') return null;
      writes.add((call.arguments as Map)['text'] as String);
      if (clipboardUnavailable) throw PlatformException(code: 'unavailable');
      return null;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(SystemChannels.platform, null);
    });

    final fixture = _ChronikFixture();
    await tester.pumpWidget(VasePreview(reader: fixture.reader()));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, _knownWire);
    await tester.tap(find.text('Find transaction'));
    await tester.pumpAndSettle();

    expect(
      find.bySemanticsLabel('Result transaction ID: $_knownWire'),
      findsOneWidget,
    );
    expect(find.widgetWithText(SelectableText, _knownWire), findsOneWidget);
    final copy = find.text('Copy transaction ID');
    await tester.tap(copy);
    await tester.pumpAndSettle();
    expect(find.text('Could not copy the transaction ID'), findsOneWidget);

    clipboardUnavailable = false;
    await tester.tap(copy);
    await tester.pumpAndSettle();
    expect(find.text('Transaction ID copied'), findsOneWidget);
    expect(find.text('Could not copy the transaction ID'), findsNothing);
    expect(writes, [_knownWire, _knownWire]);
    expect(fixture.lookupRequests, 1);

    await tester.enterText(find.byType(TextField).last, 'malformed');
    await tester.pumpAndSettle();
    expect(copy, findsNothing);
    expect(find.text('Transaction ID copied'), findsNothing);
    expect(writes, hasLength(2));
  });

  testWidgets('discards clipboard feedback after a receipt changes', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(900, 1100));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final messenger = tester.binding.defaultBinaryMessenger;
    final completed = Completer<void>();
    final writes = <String>[];
    messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
      if (call.method != 'Clipboard.setData') return null;
      writes.add((call.arguments as Map)['text'] as String);
      await completed.future;
      return null;
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(SystemChannels.platform, null);
    });

    final fixture = _ChronikFixture();
    await tester.pumpWidget(VasePreview(reader: fixture.reader()));
    await tester.pumpAndSettle();
    final search = find.byType(TextField).last;
    await tester.enterText(search, _knownWire);
    await tester.tap(find.text('Find transaction'));
    await tester.pumpAndSettle();
    final copy = find.ancestor(
      of: find.text('Copy transaction ID'),
      matching: find.byWidgetPredicate((widget) => widget is TextButton),
    );
    await tester.tap(copy);
    await tester.pump();
    expect(writes, [_knownWire]);

    await tester.enterText(search, '');
    await tester.pumpAndSettle();
    expect(copy, findsNothing);
    await tester.enterText(search, _knownWire);
    await tester.tap(find.text('Find transaction'));
    await tester.pumpAndSettle();
    expect(fixture.lookupRequests, 2);
    expect(tester.widget<TextButton>(copy).onPressed, isNull);
    await tester.tap(copy);
    await tester.pump();
    expect(writes, [_knownWire]);
    completed.complete();
    await tester.pumpAndSettle();
    expect(find.text('Transaction ID copied'), findsNothing);
    expect(tester.widget<TextButton>(copy).onPressed, isNotNull);

    fixture.statusBarrier = Completer<void>();
    await tester.tap(find.text('Refresh outputs'));
    await tester.pump();
    expect(tester.widget<TextButton>(copy).onPressed, isNull);
    fixture.outage = true;
    fixture.statusBarrier!.complete();
    await tester.pumpAndSettle();
    expect(
      find.text('Last verified transaction status · stale'),
      findsOneWidget,
    );
    expect(
      find.bySemanticsLabel('Result transaction ID: $_knownWire'),
      findsOneWidget,
    );
    expect(tester.widget<TextButton>(copy).onPressed, isNull);
    expect(writes, [_knownWire]);

    fixture.outage = false;
    fixture.blockOne = 'aa' * 32;
    await tester.tap(find.text('Refresh outputs'));
    await tester.pumpAndSettle();
    expect(copy, findsNothing);
    expect(
      find.bySemanticsLabel('Result transaction ID: $_knownWire'),
      findsNothing,
    );
    expect(writes, [_knownWire]);
  });

  testWidgets('ignores a duplicate refresh callback before the next frame', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(900, 1120));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final fixture = _ChronikFixture();
    await tester.pumpWidget(VasePreview(reader: fixture.reader()));
    await tester.pumpAndSettle();

    final checkedBefore = fixture.statusRequests;
    fixture.statusBarrier = Completer<void>();
    await tester.tap(find.text('Refresh outputs'));
    await tester.tap(find.text('Refresh outputs'));
    await tester.pump(const Duration(milliseconds: 50));
    expect(fixture.statusRequests, checkedBefore + 1);
    fixture.statusBarrier!.complete();
    await tester.pumpAndSettle();
    expect(find.text('9007199254.740995 XPI'), findsOneWidget);
    expect(fixture.statusRequests, checkedBefore + 2);
    await tester.pumpWidget(const SizedBox());
  });
}
