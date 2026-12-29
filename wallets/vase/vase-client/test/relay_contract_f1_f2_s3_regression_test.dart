import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/features/connect/relay_contract_executor.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/wallet/wallet.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

Uint8List _hex(String h) => Uint8List.fromList(HEX.decode(h));

Map<String, Object?> _buildHolderWalletArtifactJson(String ownerPubKeyHex) {
  final script = lotusHolderWalletProgram(_hex(ownerPubKeyHex));
  final leaf = branchLeaf(script);
  final rootHex = HEX.encode(leaf);
  return <String, Object?>{
    'schema': 'lotus/contract-artifact/2',
    'target': 'P01-P02-P03-candidate-2026-10-14',
    'contract': 'HolderWallet',
    'kind': 'contract',
    'constructor': [
      {'name': 'owner', 'type': 'PublicKey'},
    ],
    'bindings': [
      {'name': 'owner', 'type': 'PublicKey', 'value': ownerPubKeyHex},
    ],
    'policy': {
      'treeRecipe': 'sorted-leaves-largest-power-split-v1',
      'root': rootHex,
      'branches': [rootHex],
      'paths': [
        [0],
      ],
    },
    'methods': [
      {
        'name': 'spend',
        'invocation': 'spend',
        'args': [
          {'name': 'sig', 'type': 'Signature'},
        ],
        'scriptHex': HEX.encode(script),
        'leaf': rootHex,
        'proof': <String>[],
        'root': rootHex,
      },
    ],
  };
}

class _MemoryWsSink implements WebSocketSink {
  final void Function(dynamic data) _onAdd;
  final Future<void> Function() _onClose;
  final Completer<void> _done = Completer<void>();

  _MemoryWsSink(this._onAdd, this._onClose);

  @override
  void add(dynamic data) => _onAdd(data);

  @override
  void addError(Object error, [StackTrace? stackTrace]) {}

  @override
  Future<dynamic> addStream(Stream<dynamic> stream) async {
    await for (final item in stream) {
      _onAdd(item);
    }
  }

  @override
  Future<dynamic> close([int? closeCode, String? closeReason]) async {
    if (!_done.isCompleted) _done.complete();
    await _onClose();
  }

  @override
  Future<dynamic> get done => _done.future;
}

class _MemoryWebSocketChannel implements WebSocketChannel {
  final StreamController<dynamic> _incoming =
      StreamController<dynamic>.broadcast();
  late final _MemoryWsSink _sink;

  _MemoryWebSocketChannel(
    void Function(dynamic data) onClientSend,
    Future<void> Function() onClientClose,
  ) {
    _sink = _MemoryWsSink(onClientSend, onClientClose);
  }

  void deliverFromServer(String rawJson) {
    if (!_incoming.isClosed) {
      _incoming.add(rawJson);
    }
  }

  Future<void> serverClose() async {
    if (!_incoming.isClosed) {
      await _incoming.close();
    }
  }

  @override
  Stream<dynamic> get stream => _incoming.stream;

  @override
  WebSocketSink get sink => _sink;

  @override
  String? get protocol => null;

  @override
  int? get closeCode => null;

  @override
  String? get closeReason => null;

  @override
  Future<void> get ready => Future<void>.value();

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _InMemoryRelay {
  final Map<String, List<({int seq, String payload})>> _topics = {};
  final Map<String, Set<_MemoryWebSocketChannel>> _subscribers = {};
  int _seqCounter = 0;

  WebSocketChannel connect(Uri uri) {
    late final _MemoryWebSocketChannel channel;
    channel = _MemoryWebSocketChannel(
      (data) {
        if (data is! String) return;
        final frame = jsonDecode(data) as Map<String, Object?>;
        final type = frame['type'] as String?;
        switch (type) {
          case 'subscribe':
            final topic = frame['topic']! as String;
            final afterSeq = (frame['afterSeq'] as int?) ?? 0;
            _subscribers.putIfAbsent(topic, () => {}).add(channel);
            final buffered = _topics[topic] ?? const [];
            for (final msg in buffered) {
              if (msg.seq > afterSeq) {
                channel.deliverFromServer(
                  jsonEncode({
                    'type': 'message',
                    'topic': topic,
                    'relaySeq': msg.seq,
                    'payload': msg.payload,
                  }),
                );
              }
            }
          case 'unsubscribe':
            final topic = frame['topic']! as String;
            _subscribers[topic]?.remove(channel);
          case 'publish':
            final topic = frame['topic']! as String;
            final payload = frame['payload']! as String;
            final seq = ++_seqCounter;
            _topics.putIfAbsent(topic, () => []).add((
              seq: seq,
              payload: payload,
            ));
            final delivered = jsonEncode({
              'type': 'message',
              'topic': topic,
              'relaySeq': seq,
              'payload': payload,
            });
            for (final sub in (_subscribers[topic] ?? const {}).toList()) {
              sub.deliverFromServer(delivered);
            }
          case 'ping':
            channel.deliverFromServer(
              jsonEncode({'type': 'pong', 'ts': frame['ts']}),
            );
        }
      },
      () async {
        for (final subs in _subscribers.values) {
          subs.remove(channel);
        }
        await channel.serverClose();
      },
    );
    return channel;
  }
}

Future<({RelaySessionClient dapp, ActiveRelaySession session})>
_establishSession({
  required _InMemoryRelay relay,
  required RelaySessionManager manager,
  String origin = 'https://app.padmaswap.com',
  V2Network network = V2Network.mainnet,
  RelayAllowanceConfig? allowanceConfig,
}) async {
  final dapp = RelaySessionClient(
    role: RelayRole.dapp,
    webSocketFactory: relay.connect,
  );
  final started = await dapp.startPairing(
    claimedOrigin: origin,
    requestedChains: <String>[constants.walletProfileId(network)],
    requestedMethods: const ['wallet_authenticate', 'wallet_fulfillIntent'],
    metadata: const RelayDappMetadata(name: 'PadmaSwap'),
  );

  final pending = await manager.joinPairing(started.pairingUri);
  final session = await manager.approveProposal(
    pending,
    approvedChains: <String>[constants.walletProfileId(network)],
    approvedMethods: const ['wallet_authenticate', 'wallet_fulfillIntent'],
    allowanceConfig: allowanceConfig,
  );
  await started.settled;
  return (dapp: dapp, session: session);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final fixtureJson =
      jsonDecode(
            File(
              '../../../sdk/dart/test/fixtures/v2/canonical_contract_artifacts.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final artifactsJson = fixtureJson['artifacts'] as Map<String, dynamic>;
  final statefulRulesJson =
      artifactsJson['statefulRules'] as Map<String, dynamic>;
  final statefulMintJson =
      artifactsJson['statefulMint'] as Map<String, dynamic>;
  final statefulRules = LotusContractArtifact.fromJson(statefulRulesJson);
  final statefulMint = LotusContractArtifact.fromJson(statefulMintJson);

  final orderJson =
      jsonDecode(
            File(
              'test/fixtures/indexed_limit_order_artifact.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final orderArtifact = LotusContractArtifact.fromJson(orderJson);

  final txidVectorsJson =
      jsonDecode(
            File(
              '../../../sdk/typescript/browser-connect/vectors/txid-byte-order.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final realRegtestTxVector =
      (txidVectorsJson['vectors'] as List<dynamic>).first
          as Map<String, dynamic>;

  final testFeePolicy = FeePolicy(
    parameters: FeeParameters(
      relayAtomsPerKcu: BigInt.from(1000),
      floorAtomsPerKcu: BigInt.from(1000),
      dustLimitAtoms: BigInt.from(546),
    ),
  );

  final testSeedBytes = Uint8List.fromList(List<int>.generate(32, (i) => i + 7));

  late FakeChronik fakeChronik;
  late Wallet wallet;

  setUp(() {
    fakeChronik = FakeChronik();
    fakeChronik.assetMints[statefulMint.rootHex] =
        FakeAssetMint(_hex('b3' * 32), statefulMint.methods.single.script, [
          V2Output.token(
            value: BigInt.from(1000),
            tokenId: statefulMint.root,
            ownerBranch: fixtureKey(66).branchRoot,
            transferRulesBranch: statefulRules.root,
          ),
        ]);
    wallet = Wallet(
      fixtureKeys(),
      chronik: fakeChronik.client,
      socketFactory: (_) async => FakeSocket(),
      auxRand: () => Uint8List(32),
    );
  });

  group('F1: mobile order-cancel continuation theft regression', () {
    Future<
      ({
        RelayRpcExecutionResult outcome,
        int approverCalls,
        RelayContractCallSummary? shown,
        Uint8List? wire,
      })
    >
    runOrderCancel({
      required bool allowance,
      required bool token,
      required List<Map<String, Object?>> Function(
        String attackerRoot,
        String userHolderRoot,
        String orderRoot,
        String tokenIdHex,
      )
      outputsFor,
    }) async {
      final userHolderArtifact = LotusContractArtifact.fromJson(
        _buildHolderWalletArtifactJson(
          HEX.encode(wallet.keys.receiveKey.key.xOnlyPublicKey),
        ),
      );
      final attackerArtifact = LotusContractArtifact.fromJson(
        _buildHolderWalletArtifactJson(
          HEX.encode(fixtureKey(99).xOnlyPublicKey),
        ),
      );
      final wireTxid = _hex('51' * 32);
      final wireFeeTxid = _hex('52' * 32);
      final tokenId = _hex('ab' * 32);
      final V2Output coin = token
          ? V2Output(
              flags: 1,
              value: BigInt.from(500000),
              tokenId: tokenId,
              branches: [orderArtifact.root],
              paths: const [
                [0],
              ],
            )
          : V2Output.payment(BigInt.from(1000000), orderArtifact.root);
      final feeCoin = V2Output.payment(BigInt.from(100000), orderArtifact.root);
      final chain = <String, V2Output>{
        '${HEX.encode(wireTxid)}:0': coin,
        '${HEX.encode(wireFeeTxid)}:0': feeCoin,
      };

      var approverCalls = 0;
      RelayContractCallSummary? shown;
      Uint8List? wire;

      final executor = RelayContractCallExecutor(
        getWallet: () => wallet,
        feePolicy: testFeePolicy,
        seedBytesProvider: () => testSeedBytes,
        resolveInputCoin: (t, i) async => chain['${HEX.encode(t)}:$i'],
        broadcastRaw: (w, t) async {
          wire = w;
          return t;
        },
        approveContractCall: (s, summary) async {
          approverCalls++;
          shown = summary;
          return true;
        },
      );

      final relay = _InMemoryRelay();
      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
      )..setRequestExecutor(executor.execute);

      final established = await _establishSession(
        relay: relay,
        manager: manager,
        allowanceConfig: allowance
            ? RelayAllowanceConfig(maxTotalAtoms: BigInt.one)
            : null,
      );

      final outcome = await manager.handleIncomingRequest(established.session, {
        'jsonrpc': '2.0',
        'id': 'f1-order-cancel',
        'method': 'wallet_fulfillIntent',
        'params': {
          'caip2': constants.walletProfileId(wallet.network),
          'broadcast': true,
          'intent': {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(wireTxid),
                'prevIndex': 0,
              },
              if (token)
                {
                  'prevTxid': wireTxidBytesToRpcHex(wireFeeTxid),
                  'prevIndex': 0,
                },
            ],
            'outputs': outputsFor(
              attackerArtifact.rootHex,
              userHolderArtifact.rootHex,
              orderArtifact.rootHex,
              HEX.encode(tokenId),
            ),
          },
        },
      });

      await established.dapp.close();
      await manager.revokeAll();
      return (
        outcome: outcome,
        approverCalls: approverCalls,
        shown: shown,
        wire: wire,
      );
    }

    test(
      'refuses XPI buy-order cancel paying [attacker, orderRoot] with paths [[0]] under allowance and interactively',
      () async {
        final allowanceRun = await runOrderCancel(
          allowance: true,
          token: false,
          outputsFor: (attacker, _, order, _) => [
            {
              'value': '950000',
              'branches': [attacker, order],
              'paths': [
                [0],
              ],
            },
          ],
        );
        expect(allowanceRun.outcome.isOk, isFalse);
        expect(allowanceRun.outcome.errorMessage, contains('third party'));
        expect(allowanceRun.approverCalls, equals(0));
        expect(allowanceRun.wire, isNull);

        final interactiveRun = await runOrderCancel(
          allowance: false,
          token: false,
          outputsFor: (attacker, _, order, _) => [
            {
              'value': '950000',
              'branches': [attacker, order],
              'paths': [
                [0],
              ],
            },
          ],
        );
        expect(interactiveRun.outcome.isOk, isFalse);
        expect(interactiveRun.outcome.errorMessage, contains('third party'));
        expect(interactiveRun.approverCalls, equals(0));
        expect(interactiveRun.wire, isNull);
      },
    );

    test(
      'refuses disjunctive escape path [attacker, orderRoot] with paths [[0], [1]]',
      () async {
        final run = await runOrderCancel(
          allowance: true,
          token: false,
          outputsFor: (attacker, _, order, _) => [
            {
              'value': '950000',
              'branches': [attacker, order],
              'paths': [
                [0],
                [1],
              ],
            },
          ],
        );
        expect(run.outcome.isOk, isFalse);
        expect(run.outcome.errorMessage, contains('third party'));
        expect(run.wire, isNull);
      },
    );

    test(
      'refuses token sell-order cancel paying [attacker, orderRoot] with paths [[0]] under allowance and interactively',
      () async {
        final allowanceRun = await runOrderCancel(
          allowance: true,
          token: true,
          outputsFor: (attacker, _, order, tokenId) => [
            {
              'value': '500000',
              'tokenId': tokenId,
              'branches': [attacker, order],
              'paths': [
                [0],
              ],
            },
            {
              'value': '50000',
              'branches': [attacker, order],
              'paths': [
                [0],
              ],
            },
          ],
        );
        expect(allowanceRun.outcome.isOk, isFalse);
        expect(allowanceRun.outcome.errorMessage, contains('third party'));
        expect(allowanceRun.approverCalls, equals(0));
        expect(allowanceRun.wire, isNull);

        final interactiveRun = await runOrderCancel(
          allowance: false,
          token: true,
          outputsFor: (attacker, _, order, tokenId) => [
            {
              'value': '500000',
              'tokenId': tokenId,
              'branches': [attacker, order],
              'paths': [
                [0],
              ],
            },
            {
              'value': '50000',
              'branches': [attacker, order],
              'paths': [
                [0],
              ],
            },
          ],
        );
        expect(interactiveRun.outcome.isOk, isFalse);
        expect(interactiveRun.outcome.errorMessage, contains('third party'));
        expect(interactiveRun.approverCalls, equals(0));
        expect(interactiveRun.wire, isNull);
      },
    );

    test(
      'allows honest cancel back to maker HolderWallet and honest continuation back to orderRoot',
      () async {
        final honestCancel = await runOrderCancel(
          allowance: false,
          token: false,
          outputsFor: (_, userHolder, _, _) => [
            {
              'value': '950000',
              'branches': [userHolder],
              'paths': [
                [0],
              ],
            },
          ],
        );
        expect(honestCancel.outcome.isOk, isTrue);
        expect(honestCancel.approverCalls, equals(1));
        expect(honestCancel.shown!.xpiDeltaAtoms, equals(BigInt.from(950000)));
        expect(
          honestCancel.shown!.contractContinuationAtoms,
          equals(BigInt.zero),
        );
        expect(honestCancel.wire, isNotNull);

        final honestContinuation = await runOrderCancel(
          allowance: false,
          token: false,
          outputsFor: (_, userHolder, order, _) => [
            {
              'value': '600000',
              'branches': [order],
              'paths': [
                [0],
              ],
            },
            {
              'value': '350000',
              'branches': [userHolder],
              'paths': [
                [0],
              ],
            },
          ],
        );
        expect(honestContinuation.outcome.isOk, isTrue);
        expect(honestContinuation.approverCalls, equals(1));
        expect(
          honestContinuation.shown!.contractContinuationAtoms,
          equals(BigInt.from(600000)),
        );
        expect(
          honestContinuation.shown!.xpiDeltaAtoms,
          equals(BigInt.from(350000)),
        );
        expect(honestContinuation.wire, isNotNull);
      },
    );
  });

  group('F2: mobile conjunction fund-lock regression', () {
    Future<
      ({
        RelayRpcExecutionResult outcome,
        int approverCalls,
        RelayContractCallSummary? shown,
        Uint8List? wire,
      })
    >
    runTokenCall({
      required bool allowance,
      required List<Map<String, Object?>> Function(
        String holderRoot,
        String attackerRoot,
        String rulesRoot,
        String tokenId,
        String s100,
        String me,
      )
      outputsFor,
    }) async {
      final holder = wallet.keys.receiveKey.key;
      final holderArtifactJson = _buildHolderWalletArtifactJson(
        HEX.encode(holder.xOnlyPublicKey),
      );
      final holderArtifact = LotusContractArtifact.fromJson(holderArtifactJson);
      final attackerArtifact = LotusContractArtifact.fromJson(
        _buildHolderWalletArtifactJson(
          HEX.encode(fixtureKey(99).xOnlyPublicKey),
        ),
      );
      final s60 = stateHash([
        encodeLotusInt128(BigInt.from(60)),
        encodeLotusInt128(BigInt.from(10)),
      ]);
      final s40 = stateHash([
        encodeLotusInt128(BigInt.from(40)),
        encodeLotusInt128(BigInt.from(10)),
      ]);
      final s100 = stateHash([
        encodeLotusInt128(BigInt.from(100)),
        encodeLotusInt128(BigInt.from(10)),
      ]);
      final txidA = _hex('21' * 32);
      final txidB = _hex('22' * 32);
      final txidFee = _hex('23' * 32);
      final coinA = V2Output.token(
        value: BigInt.from(600),
        tokenId: statefulMint.root,
        ownerBranch: holderArtifact.root,
        transferRulesBranch: statefulRules.root,
        stateRoot: s60,
      );
      final coinB = V2Output.token(
        value: BigInt.from(400),
        tokenId: statefulMint.root,
        ownerBranch: holderArtifact.root,
        transferRulesBranch: statefulRules.root,
        stateRoot: s40,
      );
      final feeCoin = V2Output.payment(
        BigInt.from(200000),
        holderArtifact.root,
      );
      final chainCoins = <String, V2Output>{
        '${HEX.encode(txidA)}:0': coinA,
        '${HEX.encode(txidB)}:0': coinB,
        '${HEX.encode(txidFee)}:0': feeCoin,
      };
      var approverCalls = 0;
      RelayContractCallSummary? shown;
      Uint8List? wire;

      final executor = RelayContractCallExecutor(
        getWallet: () => wallet,
        feePolicy: testFeePolicy,
        seedBytesProvider: () => testSeedBytes,
        resolveInputCoin: (txid, i) async => chainCoins['${HEX.encode(txid)}:$i'],
        broadcastRaw: (w, t) async {
          wire = w;
          return t;
        },
        approveContractCall: (s, summary) async {
          approverCalls++;
          shown = summary;
          return true;
        },
      );
      final relay = _InMemoryRelay();
      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
      )..setRequestExecutor(executor.execute);
      final established = await _establishSession(
        relay: relay,
        manager: manager,
        allowanceConfig: allowance
            ? RelayAllowanceConfig(maxTotalAtoms: BigInt.from(1000000))
            : null,
      );
      Map<String, Object?> w(
        String m,
        Map<String, Object?> a,
        Map<String, Object?> art,
      ) => {'artifact': art, 'method': m, 'args': a};
      final mergeArgs = {
        'weight_a': '60',
        'lock_a': 10,
        'weight_b': '40',
        'lock_b': 10,
      };

      final outcome = await manager.handleIncomingRequest(established.session, {
        'jsonrpc': '2.0',
        'id': 'f2-conjunction',
        'method': 'wallet_fulfillIntent',
        'params': {
          'caip2': constants.walletProfileId(wallet.network),
          'broadcast': true,
          'intent': {
            'kind': 'contractCall',
            'artifact': statefulRulesJson,
            'method': 'merge',
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txidA),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    w('spend', {'sig': null}, holderArtifactJson),
                    w('merge', mergeArgs, statefulRulesJson),
                  ],
                },
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(txidB),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    w('spend', {'sig': null}, holderArtifactJson),
                    w('merge', mergeArgs, statefulRulesJson),
                  ],
                },
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(txidFee),
                'prevIndex': 0,
                'spend': {
                  'path': [0],
                  'witnesses': [
                    w('spend', {'sig': null}, holderArtifactJson),
                  ],
                },
              },
            ],
            'outputs': outputsFor(
              holderArtifact.rootHex,
              attackerArtifact.rootHex,
              statefulRules.rootHex,
              statefulMint.rootHex,
              HEX.encode(s100),
              wallet.keys.receiveKey.address.encode(),
            ),
          },
        },
      });

      await established.dapp.close();
      await manager.revokeAll();
      return (
        outcome: outcome,
        approverCalls: approverCalls,
        shown: shown,
        wire: wire,
      );
    }

    test(
      'counts [user, attacker] and [attacker, user] conjunction outputs as token outflow (refused under XPI-only allowance, shown interactively)',
      () async {
        final userFirst = await runTokenCall(
          allowance: true,
          outputsFor: (h, a, r, t, s, me) => [
            {
              'value': '1000',
              'tokenId': t,
              'stateRoot': s,
              'branches': [h, a],
              'paths': [
                [0, 1],
              ],
            },
            {'value': '150000', 'recipient': me},
          ],
        );
        expect(userFirst.outcome.isOk, isFalse);
        expect(
          userFirst.outcome.errorDataCode,
          equals('TOKEN_ALLOWANCE_NOT_ALLOWED'),
        );
        expect(userFirst.wire, isNull);

        final attackerFirst = await runTokenCall(
          allowance: true,
          outputsFor: (h, a, r, t, s, me) => [
            {
              'value': '1000',
              'tokenId': t,
              'stateRoot': s,
              'branches': [a, h],
              'paths': [
                [0, 1],
              ],
            },
            {'value': '150000', 'recipient': me},
          ],
        );
        expect(attackerFirst.outcome.isOk, isFalse);
        expect(
          attackerFirst.outcome.errorDataCode,
          equals('TOKEN_ALLOWANCE_NOT_ALLOWED'),
        );
        expect(attackerFirst.wire, isNull);

        final interactive = await runTokenCall(
          allowance: false,
          outputsFor: (h, a, r, t, s, me) => [
            {
              'value': '1000',
              'tokenId': t,
              'stateRoot': s,
              'branches': [a, h],
              'paths': [
                [0, 1],
              ],
            },
            {'value': '150000', 'recipient': me},
          ],
        );
        expect(interactive.outcome.isOk, isTrue);
        expect(interactive.approverCalls, equals(1));
        expect(interactive.shown!.tokenDeltas, hasLength(1));
        expect(
          interactive.shown!.tokenDeltas.single.tokenId,
          equals(statefulMint.rootHex),
        );
        expect(
          interactive.shown!.tokenDeltas.single.deltaAtoms,
          equals(BigInt.from(-1000)),
        );
      },
    );

    test(
      'honest self-transfer [user, rules] still counts as wallet-owned (0 net token outflow)',
      () async {
        final selfTransfer = await runTokenCall(
          allowance: true,
          outputsFor: (h, a, r, t, s, me) => [
            {
              'value': '1000',
              'tokenId': t,
              'stateRoot': s,
              'branches': [h, r],
              'paths': [
                [0, 1],
              ],
            },
            {'value': '150000', 'recipient': me},
          ],
        );
        expect(selfTransfer.outcome.isOk, isTrue);
        expect(selfTransfer.outcome.actualTokenSpendAtoms, isEmpty);
        expect(selfTransfer.wire, isNotNull);
      },
    );
  });

  group('S3: mobile executor accepts and returns node RPC txid byte order', () {
    test(
      'converts real regtest vector rpcTxid to wire bytes for Chronik/tx and returns rpcTxid/rpcTxhash',
      () async {
        final rpcTxid = (realRegtestTxVector['rpcTxid'] as String).toLowerCase();
        final wireTxid =
            (realRegtestTxVector['wireTxid'] as String).toLowerCase();
        // Second asymmetric RPC txid for read input verification.
        final readRpcTxid =
            (realRegtestTxVector['rpcTxhash'] as String).toLowerCase();
        final readWireTxid =
            (realRegtestTxVector['wireTxhash'] as String).toLowerCase();

        final userHolderArtifact = LotusContractArtifact.fromJson(
          _buildHolderWalletArtifactJson(
            HEX.encode(wallet.keys.receiveKey.key.xOnlyPublicKey),
          ),
        );
        final coin = V2Output.payment(BigInt.from(1000000), orderArtifact.root);
        final resolvedTxids = <String>[];
        Uint8List? wire;

        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (txidBytes, index) async {
            final hexBytes = HEX.encode(txidBytes);
            resolvedTxids.add(hexBytes);
            if (hexBytes == wireTxid && index == 0) return coin;
            return null;
          },
          broadcastRaw: (w, t) async {
            wire = w;
            return t;
          },
          approveContractCall: (s, summary) async => true,
        );

        final relay = _InMemoryRelay();
        final manager = RelaySessionManager(
          clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
            role: RelayRole.wallet,
            allowLocalhost: allowLocalhost,
            webSocketFactory: relay.connect,
          ),
        )..setRequestExecutor(executor.execute);
        final established = await _establishSession(
          relay: relay,
          manager: manager,
        );

        final outcome = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 's3-rpc-txid',
            'method': 'wallet_fulfillIntent',
            'params': {
              'caip2': constants.walletProfileId(wallet.network),
              'broadcast': true,
              'intent': {
                'kind': 'contractCall',
                'artifact': orderJson,
                'method': 'cancel',
                'args': {'maker_sig': null},
                'contractInputs': [
                  {'prevTxid': rpcTxid, 'prevIndex': 0},
                ],
                'reads': [
                  {'prevTxid': readRpcTxid, 'prevIndex': 1},
                ],
                'outputs': [
                  {
                    'value': '950000',
                    'branches': [userHolderArtifact.rootHex],
                    'paths': [
                      [0],
                    ],
                  },
                ],
              },
            },
          },
        );

        await established.dapp.close();
        await manager.revokeAll();

        expect(
          outcome.isOk,
          isTrue,
          reason: 'err=${outcome.errorMessage}',
        );
        expect(resolvedTxids, equals([wireTxid]));
        expect(wire, isNotNull);

        final decoded = V2Transaction.decode(wire!);
        final ids = decoded.identities(wallet.network.chainId);
        final resultMap = outcome.result! as Map<String, Object?>;
        expect(HEX.encode(decoded.inputs.single.prevTxid), equals(wireTxid));
        expect(HEX.encode(decoded.reads.single.txid), equals(readWireTxid));
        expect(
          resultMap['txid'],
          equals(wireTxidBytesToRpcHex(ids.txid)),
        );
        expect(
          resultMap['txhash'],
          equals(wireTxidBytesToRpcHex(ids.txhash)),
        );
        expect(resultMap['txid'], isNot(equals(HEX.encode(ids.txid))));
      },
    );
  });
}
