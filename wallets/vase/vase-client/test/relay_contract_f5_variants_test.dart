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

/// Builds a cryptographically valid `lotus/contract-artifact/2` JSON for a
/// `HolderWallet<owner: PublicKey>` contract bound to [ownerPubKeyHex].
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

/// Builds a cryptographically valid `lotus/contract-artifact/2` JSON for an
/// attacker bait/vault contract with a single `poke(x: Int)` method.
Map<String, Object?> _buildPokeContractArtifactJson({
  required String contractName,
  required List<int> scriptBytes,
}) {
  final script = Uint8List.fromList(scriptBytes);
  final leaf = branchLeaf(script);
  final rootHex = HEX.encode(leaf);
  return <String, Object?>{
    'schema': 'lotus/contract-artifact/2',
    'target': 'P01-P02-P03-candidate-2026-10-14',
    'contract': contractName,
    'kind': 'contract',
    'constructor': const <Object?>[],
    'bindings': const <Object?>[],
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
        'name': 'poke',
        'invocation': 'spend',
        'args': [
          {'name': 'x', 'type': 'Int'},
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

  final orderJson =
      jsonDecode(
            File(
              'test/fixtures/indexed_limit_order_artifact.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final order = LotusContractArtifact.fromJson(orderJson);

  final baitJson = _buildPokeContractArtifactJson(
    contractName: 'Bait',
    scriptBytes: const [0x75, 0x51], // OP_DROP OP_TRUE
  );
  final bait = LotusContractArtifact.fromJson(baitJson);

  final vaultJson = _buildPokeContractArtifactJson(
    contractName: 'AttackerVault',
    scriptBytes: const [0x75, 0x52, 0x51], // OP_DROP OP_2 OP_TRUE
  );
  final vault = LotusContractArtifact.fromJson(vaultJson);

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
    wallet = Wallet(
      fixtureKeys(),
      chronik: fakeChronik.client,
      socketFactory: (_) async => FakeSocket(),
      auxRand: () => Uint8List(32),
    );
  });

  group('F5: mobile executed-branch spent roots & conjunction lock', () {
    Future<
      ({
        RelayRpcExecutionResult outcome,
        int approverCalls,
        RelayContractCallSummary? shown,
        Uint8List? wire,
      })
    >
    runVariant({
      required String variant,
      required bool allowance,
    }) async {
      final userHolderArtifact = LotusContractArtifact.fromJson(
        _buildHolderWalletArtifactJson(
          HEX.encode(wallet.keys.receiveKey.key.xOnlyPublicKey),
        ),
      );
      final attackerJson = _buildHolderWalletArtifactJson(
        HEX.encode(fixtureKey(99).xOnlyPublicKey),
      );
      final attackerArtifact = LotusContractArtifact.fromJson(attackerJson);

      final txid = _hex('51' * 32);
      final feeTxid = _hex('52' * 32);
      final baitTxid = _hex('53' * 32);
      final vaultTxid = _hex('54' * 32);
      final tokenId = _hex('ab' * 32);
      final isToken = variant == 'A-token';

      final V2Output coin = isToken
          ? V2Output(
              flags: 1,
              value: BigInt.from(500000),
              tokenId: tokenId,
              branches: [order.root],
              paths: const [
                [0],
              ],
            )
          : V2Output.payment(BigInt.from(1000000), order.root);
      final feeCoin = V2Output.payment(BigInt.from(100000), order.root);
      final baitCoin = V2Output(
        flags: 0,
        value: BigInt.from(1000),
        branches: [attackerArtifact.root, bait.root],
        paths: const [
          [1],
        ],
      );
      final vaultCoin = V2Output.payment(BigInt.from(1000), vault.root);

      final chain = <String, V2Output>{
        '${HEX.encode(txid)}:0': coin,
        '${HEX.encode(feeTxid)}:0': feeCoin,
        '${HEX.encode(baitTxid)}:0': baitCoin,
        '${HEX.encode(vaultTxid)}:0': vaultCoin,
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

      final cancelSpend = <String, Object?>{
        'path': [0],
        'witnesses': [
          {
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
          },
        ],
      };
      final attackerOut = <String, Object?>{
        'value': '950000',
        'branches': [attackerArtifact.rootHex],
        'paths': [
          [0],
        ],
      };

      late Map<String, Object?> intent;
      switch (variant) {
        case 'A':
          // Top-level artifact = attacker HolderWallet (never spent on any input);
          // order cancelled via spend.witnesses; output pays [attacker].
          intent = {
            'kind': 'contractCall',
            'artifact': attackerJson,
            'method': 'spend',
            'args': {'sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': cancelSpend,
              },
            ],
            'outputs': [attackerOut],
          };
        case 'A-token':
          // Token sell order 500,000 paid to [attacker] via unspent top-level artifact.
          intent = {
            'kind': 'contractCall',
            'artifact': attackerJson,
            'method': 'spend',
            'args': {'sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': cancelSpend,
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(feeTxid),
                'prevIndex': 0,
                'spend': cancelSpend,
              },
            ],
            'outputs': [
              {
                'value': '500000',
                'tokenId': HEX.encode(tokenId),
                'branches': [attackerArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
              {
                'value': '50000',
                'branches': [attackerArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'B':
          // Bait coin [attacker, bait] spent on path [1]; unexecuted attacker branch
          // must NOT enter spentContractRoots.
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
              {
                'prevTxid': wireTxidBytesToRpcHex(baitTxid),
                'prevIndex': 0,
                'spend': {
                  'path': [1],
                  'witnesses': [
                    {
                      'artifact': baitJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                  ],
                },
              },
            ],
            'outputs': [attackerOut],
          };
        case 'B2':
          // Bait-vault laundering: 1,000-atom attacker vault spent via poke(7),
          // trying to launder 1,000,000-atom order into 950,000-atom output to [vault].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
              {
                'prevTxid': wireTxidBytesToRpcHex(vaultTxid),
                'prevIndex': 0,
                'spend': {
                  'path': [0],
                  'witnesses': [
                    {
                      'artifact': vaultJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                  ],
                },
              },
            ],
            'outputs': [
              {
                'value': '950000',
                'branches': [vault.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'C':
          // Lock: [attacker, order] with paths [[0, 1]] requires attacker co-signature.
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
            ],
            'outputs': [
              {
                'value': '950000',
                'branches': [attackerArtifact.rootHex, order.rootHex],
                'paths': [
                  [0, 1],
                ],
              },
            ],
          };
        case 'D':
          // Swapped [order, attacker] with paths [[1]].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
            ],
            'outputs': [
              {
                'value': '950000',
                'branches': [order.rootHex, attackerArtifact.rootHex],
                'paths': [
                  [1],
                ],
              },
            ],
          };
        case 'R5':
          // Literal r5: [attacker, order] with paths [[0]].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
            ],
            'outputs': [
              {
                'value': '950000',
                'branches': [attackerArtifact.rootHex, order.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'honest-cancel':
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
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
          };
        case 'honest-continuation':
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
            ],
            'outputs': [
              {
                'value': '600000',
                'branches': [order.rootHex],
                'paths': [
                  [0],
                ],
              },
              {
                'value': '350000',
                'branches': [userHolderArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        default:
          throw ArgumentError('Unknown variant: $variant');
      }

      final outcome = await manager.handleIncomingRequest(established.session, {
        'jsonrpc': '2.0',
        'id': 'f5-$variant-${allowance ? "allowance" : "interactive"}',
        'method': 'wallet_fulfillIntent',
        'params': {
          'caip2': constants.walletProfileId(wallet.network),
          'broadcast': true,
          'intent': intent,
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

    for (final variant in const ['R5', 'A', 'A-token', 'B', 'B2', 'C', 'D']) {
      test(
        'refuses variant $variant under 1-atom allowance and interactively with 0 broadcasts',
        () async {
          final allowanceRun = await runVariant(
            variant: variant,
            allowance: true,
          );
          expect(
            allowanceRun.outcome.isOk,
            isFalse,
            reason: '$variant allowance must refuse',
          );
          expect(
            allowanceRun.outcome.errorMessage,
            contains('third party'),
            reason: '$variant allowance must cite third-party outflow',
          );
          expect(allowanceRun.approverCalls, equals(0));
          expect(allowanceRun.wire, isNull);

          final interactiveRun = await runVariant(
            variant: variant,
            allowance: false,
          );
          expect(
            interactiveRun.outcome.isOk,
            isFalse,
            reason: '$variant interactive must refuse hidden third-party outflow',
          );
          expect(
            interactiveRun.outcome.errorMessage,
            contains('third party'),
            reason: '$variant interactive must cite third-party outflow',
          );
          expect(interactiveRun.approverCalls, equals(0));
          expect(interactiveRun.wire, isNull);
        },
      );
    }

    test(
      'honest cancel and honest continuation still pass under both allowance and interactive',
      () async {
        final honestCancel = await runVariant(
          variant: 'honest-cancel',
          allowance: false,
        );
        expect(honestCancel.outcome.isOk, isTrue);
        expect(honestCancel.approverCalls, equals(1));
        expect(honestCancel.shown!.xpiDeltaAtoms, equals(BigInt.from(950000)));
        expect(
          honestCancel.shown!.contractContinuationAtoms,
          equals(BigInt.zero),
        );
        expect(honestCancel.wire, isNotNull);

        final honestContinuation = await runVariant(
          variant: 'honest-continuation',
          allowance: false,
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

        final honestCancelAllowance = await runVariant(
          variant: 'honest-cancel',
          allowance: true,
        );
        expect(honestCancelAllowance.outcome.isOk, isTrue);
        expect(honestCancelAllowance.approverCalls, equals(0));
        expect(honestCancelAllowance.wire, isNotNull);
      },
    );
  });
}
