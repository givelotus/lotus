@TestOn('vm')
library;

import 'dart:async';
import 'dart:io';

import 'package:fixnum/fixnum.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeBinding,
        LotusPaymentCodeNetwork,
        lotusPaymentCodeNotificationMarker;
import 'package:lotus_dart/v2.dart';
import 'package:vase/wallet/keys.dart';
import 'package:vase/wallet/wallet.dart';

const _timeout = Duration(seconds: 5);

Future<HttpServer> _serve(void Function(HttpRequest) handler) async {
  final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
  addTearDown(() => server.close(force: true));
  server.listen(handler);
  return server;
}

class _Fixture {
  static const _seed =
      'abandon abandon abandon abandon abandon abandon abandon '
      'abandon abandon abandon abandon about';
  final pins = ChronikRegtestProfile(
    wallet: LotusWalletProfile.explicit(
      network: V2Network.regtest,
      chainId: HEX.decode('11' * 32),
      commitments: LotusCommitmentDomain.reset,
    ),
    genesis: '22' * 32,
    indexProfile: '33' * 32,
    blockOne: '44' * 32,
  );
  String? wrongBlockOne;
  var blockOneQueries = 0;
  var utxoQueries = 0;
  final errors = <Object>[];
  final repolled = Completer<void>();
  Completer<void>? nextUtxoQuery;

  Future<Wallet> open(int port, {String scheme = 'http'}) async {
    final transport = MockClient(_respond);
    addTearDown(transport.close);
    final client = await ChronikV2Client.openPinnedRegtest(
      '$scheme://127.0.0.1:$port',
      profile: pins,
      nodeHashOrder: LotusNodeHashOrder.reverseDigest,
      branchSubscriptions: ChronikBranchSubscriptionType.branch,
      client: transport,
    );
    addTearDown(client.close);
    final wallet = Wallet(
      await Keys.constructForProfile(_seed, null, pins.wallet),
      chronik: client,
      reconnectDelay: const Duration(minutes: 1),
      pollingInterval: const Duration(milliseconds: 30),
      socketFactory: (_) async => fail('Expected the pinned socket transport'),
      balanceUpdateHandler: (state) {
        if (state.error case final Object error) errors.add(error);
      },
    );
    return wallet;
  }

  Future<http.Response> _respond(http.Request request) async {
    expect(request.followRedirects, isFalse);
    final path = request.url.path;
    if (path == '/block/1') blockOneQueries++;
    if (path == '/branches/utxos') {
      utxoQueries++;
      if (utxoQueries == 2) repolled.complete();
      nextUtxoQuery?.complete();
      nextUtxoQuery = null;
    }
    final tip = HEX.decode('55' * 32);
    final snapshot = LotusSnapshot(
      chainId: pins.wallet.chainId,
      genesis: HEX.decode(pins.genesis),
      profileId: HEX.decode(pins.indexProfile),
      height: Int64(200),
      tip: tip,
    );
    final bytes = switch (path) {
      '/status' => LotusStatusResponse(
        ready: true,
        binding: LotusBinding(
          chainId: pins.wallet.chainId,
          genesis: HEX.decode(pins.genesis),
          profileId: HEX.decode(pins.indexProfile),
        ),
        capabilities: LotusCapabilities(branches: true, outputs: true),
        authoritativeAnchor: LotusAnchor(blockId: tip, height: Int64(200)),
      ).writeToBuffer(),
      '/block/0' => Block(
        blockInfo: BlockInfo(height: 0, hash: HEX.decode(pins.genesis)),
      ).writeToBuffer(),
      '/block/1' => Block(
        blockInfo: BlockInfo(
          height: 1,
          hash: HEX.decode(wrongBlockOne ?? pins.blockOne),
        ),
      ).writeToBuffer(),
      '/branches/outputs' || '/branches/utxos' => BranchQueryResponse(
        coverage: LotusCoverage(
          throughHeight: snapshot.height,
          complete: true,
          scope: 'canonical_confirmed',
        ),
        snapshot: snapshot,
        snapshotToken: 'aabb',
        exhausted: true,
      ).writeToBuffer(),
      _ => throw StateError('Unexpected request $path'),
    };
    return http.Response.bytes(bytes, 200);
  }
}

void main() {
  test(
    'typed regtest opens and sends subscriptions after checking pins',
    () async {
      final fixture = _Fixture();
      final frames = <WsSub>[];
      final subscribed = Completer<void>();
    late WebSocket peer;
      var pinsAtUpgrade = 0;
      final server = await _serve((request) async {
        expect(request.uri.path, '/ws');
        pinsAtUpgrade = fixture.blockOneQueries;
      peer = await WebSocketTransformer.upgrade(request);
        peer.listen((frame) {
          final sub = WsSub.fromBuffer(frame as List<int>);
          frames.add(sub);
          if (sub.hasBlocks()) subscribed.complete();
        });
      });
      final wallet = await fixture.open(server.port);
      addTearDown(wallet.close);
      fixture.blockOneQueries = 0;
      wallet.initialize();
      await subscribed.future.timeout(_timeout);

      final profile = LotusPaymentCodeNetwork.forRegtestProfile(fixture.pins);
      final binding = LotusPaymentCodeBinding.forNetwork(profile);
      expect(pinsAtUpgrade, greaterThan(0));
      expect(fixture.blockOneQueries, greaterThan(pinsAtUpgrade));
      expect(frames.where((sub) => sub.hasBlocks()), hasLength(1));
      final scripts = frames
          .where((sub) => sub.hasScript())
          .map((sub) => sub.script);
      expect(
        scripts.map((script) => script.scriptType),
        everyElement('branch'),
      );
      expect(
        scripts.map((script) => HEX.encode(script.payload)),
        unorderedEquals([
          ...wallet.keys.branchRoots.map(HEX.encode),
          HEX.encode(lotusPaymentCodeNotificationMarker(binding)),
        ]),
      );

    await fixture.repolled.future.timeout(_timeout);
    final refreshed = fixture.nextUtxoQuery = Completer<void>();
    peer.add(
      WsMsg(
        block: MsgBlock(
          msgType: BlockMsgType.BLK_CONNECTED,
          blockHash: HEX.decode('55' * 32),
          blockHeight: 200,
        ),
      ).writeToBuffer(),
    );
    await refreshed.future.timeout(_timeout);
    },
  );

  test('a mismatched checkpoint prevents opening a typed socket', () async {
    final fixture = _Fixture();
    var requests = 0;
    final server = await _serve((request) {
      requests++;
      request.response.close();
    });
    final wallet = await fixture.open(server.port);
    addTearDown(wallet.close);
    fixture.wrongBlockOne = '66' * 32;
    final rejected = Completer<void>();
    wallet.balanceUpdateHandler = (state) {
      if (state.error != null && !rejected.isCompleted) rejected.complete();
    };
    wallet.initialize();
    await rejected.future.timeout(_timeout);
    expect(requests, 0);
  });

  test(
    'a checkpoint change at upgrade closes the socket without roots',
    () async {
      final fixture = _Fixture();
      final frames = <Object?>[];
      final disconnected = Completer<void>();
      final server = await _serve((request) async {
        fixture.wrongBlockOne = '66' * 32;
        final peer = await WebSocketTransformer.upgrade(request);
        peer.listen(frames.add, onDone: disconnected.complete);
      });
      final wallet = await fixture.open(server.port);
      addTearDown(wallet.close);
      wallet.initialize();
      await disconnected.future.timeout(_timeout);
      expect(frames, isEmpty);
      expect(fixture.errors, contains(isA<StateError>()));
    },
  );

  for (final scheme in ['http', 'https']) {
    test(
      'typed $scheme wallet keeps pinned polling without a socket',
      () async {
        final fixture = _Fixture();
        var requests = 0;
        final server = await _serve((request) {
          requests++;
          request.response
            ..statusCode = HttpStatus.serviceUnavailable
            ..close();
        });
        final wallet = await fixture.open(server.port, scheme: scheme);
        addTearDown(wallet.close);
        wallet.initialize();
        await fixture.repolled.future.timeout(_timeout);
        expect(requests, scheme == 'http' ? 1 : 0);
        if (scheme == 'https') expect(fixture.errors, isEmpty);
      },
    );
  }

  test('closing the wallet aborts its pending typed socket', () async {
    final fixture = _Fixture();
    final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(server.close);
    final received = Completer<void>();
    final disconnected = Completer<void>();
    server.listen((peer) {
      addTearDown(peer.destroy);
      peer.listen((_) {
        if (!received.isCompleted) received.complete();
      }, onDone: disconnected.complete);
    });
    final wallet = await fixture.open(server.port);
    wallet.initialize();
    try {
      await received.future.timeout(_timeout);
    } finally {
      await wallet.close();
    }
    await disconnected.future.timeout(_timeout);
    expect(fixture.errors, isEmpty);
  });
}
