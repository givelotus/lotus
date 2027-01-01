import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:lotus_dart/src/v2/address.dart' as lotus_addr;
import 'package:lotus_dart/v2.dart' hide lotusHolderWalletProgram;
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/features/connect/relay_contract_executor.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/wallet/wallet.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'support/fake_chronik.dart';
import 'support/regtest_lotusd.dart';
import 'support/v2_fixture.dart';

Uint8List _hex(String h) => Uint8List.fromList(HEX.decode(h));

/// Builds a cryptographically valid `lotus/contract-artifact/2` JSON for a
/// `HolderWallet<owner: PublicKey>` contract bound to [ownerPubKeyHex].
Map<String, Object?> _buildHolderWalletArtifactJson(String ownerPubKeyHex) {
  final script = lotus_addr.lotusHolderWalletProgram(_hex(ownerPubKeyHex));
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

  final vault2Json = _buildPokeContractArtifactJson(
    contractName: 'AttackerVault2',
    scriptBytes: const [0x75, 0x54, 0x51], // OP_DROP OP_4 OP_TRUE
  );
  final vault2 = LotusContractArtifact.fromJson(vault2Json);

  final testFeePolicy = FeePolicy(
    parameters: FeeParameters(
      relayAtomsPerKcu: BigInt.from(1000),
      floorAtomsPerKcu: BigInt.from(1000),
      dustLimitAtoms: BigInt.from(546),
    ),
  );

  final testSeedBytes = Uint8List.fromList(
    List<int>.generate(32, (i) => i + 7),
  );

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
      // Replaces the first coin, how it is spent, and the outputs.
      ({V2Output coin, Map<String, Object?> spend, List<Object?> outputs})?
      whole,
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
      final ransomTokenTxid = _hex('55' * 32);
      final vault2Txid = _hex('56' * 32);
      final ransom2TokenTxid = _hex('57' * 32);
      final poisonRulesTokenTxid = _hex('58' * 32);
      final tokenId = _hex('ab' * 32);
      final isToken =
          variant == 'A-token' ||
          variant == 'H-token' ||
          variant == 'H-Ransom-token' ||
          variant == 'H-Ransom-Disjunction-token' ||
          variant == 'V5b-unruled-token-rules-taint' ||
          variant == 'V5b-unruled-poison-continuation' ||
          variant == 'V5b-unruled-wallet-payout-taint' ||
          variant == 'V5b-unruled-poison-wallet-payout-taint' ||
          variant == 'honest-ruled-token-continuation';
      final rulesJson = _buildPokeContractArtifactJson(
        contractName: 'UniversalRules',
        scriptBytes: const [0x75, 0x53, 0x51], // OP_DROP OP_3 OP_TRUE
      );
      final rules = LotusContractArtifact.fromJson(rulesJson);

      final V2Output coin =
          (variant == 'H-Ransom-token' ||
              variant == 'H-Ransom-Disjunction-token')
          ? V2Output(
              flags: 1,
              value: BigInt.from(500000),
              tokenId: tokenId,
              branches: [rules.root, order.root],
              paths: const [
                [0, 1],
              ],
            )
          : variant == 'honest-ruled-token-continuation'
          ? V2Output(
              flags: 1,
              value: BigInt.from(500000),
              tokenId: tokenId,
              branches: [
                _hex(universalStandardTransferRulesRootHex),
                order.root,
              ],
              paths: const [
                [0, 1],
              ],
            )
          : isToken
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
      final vaultCoin = V2Output.payment(
        BigInt.from(
          variant == 'H-token'
              ? 100000
              : ((variant == 'H-Ransom-XPI' ||
                        variant == 'H-Ransom-Disjunction-XPI')
                    ? 1
                    : 1000),
        ),
        vault.root,
      );
      final vault2Coin = V2Output.payment(BigInt.one, vault2.root);
      final ransomTokenCoin = V2Output(
        flags: 1,
        value: BigInt.one,
        tokenId: tokenId,
        branches: [rules.root, vault.root],
        paths: const [
          [0, 1],
        ],
      );
      final ransom2TokenCoin = V2Output(
        flags: 1,
        value: BigInt.one,
        tokenId: tokenId,
        branches: [rules.root, vault2.root],
        paths: const [
          [0, 1],
        ],
      );
      final poisonRulesTokenCoin = V2Output(
        flags: 1,
        value: BigInt.one,
        tokenId: tokenId,
        branches: [_hex(universalStandardTransferRulesRootHex), vault.root],
        paths: const [
          [0, 1],
        ],
      );

      final chain = <String, V2Output>{
        '${HEX.encode(txid)}:0': whole?.coin ?? coin,
        '${HEX.encode(feeTxid)}:0': feeCoin,
        '${HEX.encode(baitTxid)}:0': baitCoin,
        '${HEX.encode(vaultTxid)}:0': vaultCoin,
        '${HEX.encode(vault2Txid)}:0': vault2Coin,
        '${HEX.encode(ransomTokenTxid)}:0': ransomTokenCoin,
        '${HEX.encode(ransom2TokenTxid)}:0': ransom2TokenCoin,
        '${HEX.encode(poisonRulesTokenTxid)}:0': poisonRulesTokenCoin,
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
          // Asked in spite of an allowance: the user declines.
          return !allowance;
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
        case 'H':
        case 'H2':
        case 'H-token':
        case 'H5':
        case 'IX1':
        case 'IX2':
          // A1 Variant H family: attacker adds a second contract input (vault)
          // spent via poke(7), then routes the cancelled order to a multi-path
          // output with a vault-only escape path.
          final vaultSpendInput = <String, Object?>{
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
          };
          final branches = (variant == 'H2' || variant == 'IX1')
              ? [vault.rootHex, order.rootHex]
              : [order.rootHex, vault.rootHex];
          final paths = variant == 'IX1'
              ? [
                  [0],
                  [0, 1],
                ]
              : variant == 'IX2'
              ? [
                  [0, 1],
                  [1],
                ]
              : [
                  [0],
                  [1],
                ];
          final outs = <Map<String, Object?>>[
            if (variant == 'H5')
              {
                'value': '1000',
                'branches': [vault.rootHex],
                'paths': [
                  [0],
                ],
              },
            {
              'value': variant == 'H-token'
                  ? '500000'
                  : (variant == 'H5' ? '949000' : '950000'),
              if (variant == 'H-token') 'tokenId': HEX.encode(tokenId),
              'branches': branches,
              'paths': paths,
            },
          ];
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              if (variant == 'H-token')
                {
                  'prevTxid': wireTxidBytesToRpcHex(txid),
                  'prevIndex': 0,
                  'spend': cancelSpend,
                }
              else
                {'prevTxid': wireTxidBytesToRpcHex(txid), 'prevIndex': 0},
              vaultSpendInput,
            ],
            'outputs': outs,
          };
        case 'H-Ransom-XPI':
          // Variant H-Ransom (XPI): 1-atom attacker RansomLock spent via poke(7)
          // alongside user's 1,000,000-atom order, re-locking 950,000 atoms under
          // conjunction [order, vault] paths [[0, 1]].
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
                'branches': [order.rootHex, vault.rootHex],
                'paths': [
                  [0, 1],
                ],
              },
            ],
          };
        case 'H-Ransom-token':
          // Variant H-Ransom (token): 1-atom attacker RansomLock token spent alongside
          // user's 500,000-token ruled order, re-locking 500,000 tokens under
          // conjunction [rules, order, vault] paths [[0, 1, 2]].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': rulesJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                    {
                      'artifact': orderJson,
                      'method': 'cancel',
                      'args': {'maker_sig': null},
                    },
                  ],
                },
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(ransomTokenTxid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': rulesJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                    {
                      'artifact': vaultJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                  ],
                },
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
                'branches': [rules.rootHex, order.rootHex, vault.rootHex],
                'paths': [
                  [0, 1, 2],
                ],
              },
            ],
          };
        case 'H-Ransom-Disjunction-XPI':
          // Variant H-Ransom-Disjunction (XPI): 1M order + 1-atom vault + 1-atom vault2
          // -> [order, vault, vault2] paths [[0, 1], [0, 2]] (spend condition: order && (vault || vault2)).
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
              {
                'prevTxid': wireTxidBytesToRpcHex(vault2Txid),
                'prevIndex': 0,
                'spend': {
                  'path': [0],
                  'witnesses': [
                    {
                      'artifact': vault2Json,
                      'method': 'poke',
                      'args': {'x': '8'},
                    },
                  ],
                },
              },
            ],
            'outputs': [
              {
                'value': '950000',
                'branches': [order.rootHex, vault.rootHex, vault2.rootHex],
                'paths': [
                  [0, 1],
                  [0, 2],
                ],
              },
            ],
          };
        case 'H-Ransom-Disjunction-token':
          // Variant H-Ransom-Disjunction (ruled token): 500k [rules, order] + 1-atom [rules, vault]
          // + 1-atom [rules, vault2] -> [rules, order, vault, vault2] paths [[0, 1, 2], [0, 1, 3]].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': rulesJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                    {
                      'artifact': orderJson,
                      'method': 'cancel',
                      'args': {'maker_sig': null},
                    },
                  ],
                },
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(ransomTokenTxid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': rulesJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                    {
                      'artifact': vaultJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                  ],
                },
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(ransom2TokenTxid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': rulesJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                    {
                      'artifact': vault2Json,
                      'method': 'poke',
                      'args': {'x': '8'},
                    },
                  ],
                },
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
                'branches': [
                  rules.rootHex,
                  order.rootHex,
                  vault.rootHex,
                  vault2.rootHex,
                ],
                'paths': [
                  [0, 1, 2],
                  [0, 1, 3],
                ],
              },
            ],
          };
        case 'V5b-native-xpi-rules-taint':
          // V5b: Native XPI order cancel attempting to taint 990,000 native XPI
          // with [universalStandardTransferRulesRootHex, order.root] paths [[0, 1]].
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
                'value': '990000',
                'branches': [
                  universalStandardTransferRulesRootHex,
                  order.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
            ],
          };
        case 'V5b-unruled-token-rules-taint':
          // V5b-unruled: Unruled token coin [order.root] [[0]] attempting to taint
          // 500,000 token atoms with [universalStandardTransferRulesRootHex, order.root] [[0, 1]].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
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
                'branches': [
                  universalStandardTransferRulesRootHex,
                  order.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '50000',
                'branches': [userHolderArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'V5b-unruled-poison-continuation':
          // Bypass 1: 500k unruled token [order.root] + 1-atom ruled poison [R, vault]
          // -> 500k [R, order.root] + 1 [R, vault].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': cancelSpend,
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(poisonRulesTokenTxid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': <String, Object?>{
                        'schema': 'lotus/contract-artifact/2',
                        'target': 'P01-P02-P03-candidate-2026-10-14',
                        'contract': 'StandardTransferRules',
                        'kind': 'contract',
                        'constructor': const <Object?>[],
                        'bindings': const <Object?>[],
                        'policy': {
                          'treeRecipe': 'sorted-leaves-largest-power-split-v1',
                          'root': universalStandardTransferRulesRootHex,
                          'branches': [universalStandardTransferRulesRootHex],
                          'paths': [
                            [0],
                          ],
                        },
                        'methods': [
                          {
                            'name': 'transfer',
                            'invocation': 'spend',
                            'args': const <Object?>[],
                            'scriptHex':
                                'ca697ae2d0d791617af2e8657af2e99c656364796a4e',
                            'leaf': universalStandardTransferRulesRootHex,
                            'proof': const <String>[],
                            'root': universalStandardTransferRulesRootHex,
                          },
                        ],
                      },
                      'method': 'transfer',
                      'args': const <String, Object?>{},
                    },
                    {
                      'artifact': vaultJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                  ],
                },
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
                'branches': [
                  universalStandardTransferRulesRootHex,
                  order.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '1',
                'tokenId': HEX.encode(tokenId),
                'branches': [
                  universalStandardTransferRulesRootHex,
                  vault.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '50000',
                'branches': [userHolderArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'V5b-unruled-wallet-payout-taint':
          // Bypass 2: 500k unruled token [order.root] -> 500k [R, userHolder].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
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
                'branches': [
                  universalStandardTransferRulesRootHex,
                  userHolderArtifact.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '50000',
                'branches': [userHolderArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'V5b-unruled-poison-wallet-payout-taint':
          // Bypass 2b: 500k unruled token [order.root] + 1-atom ruled poison [R, vault]
          // -> 500k [R, userHolder] + 1 [R, vault].
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': cancelSpend,
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(poisonRulesTokenTxid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': <String, Object?>{
                        'schema': 'lotus/contract-artifact/2',
                        'target': 'P01-P02-P03-candidate-2026-10-14',
                        'contract': 'StandardTransferRules',
                        'kind': 'contract',
                        'constructor': const <Object?>[],
                        'bindings': const <Object?>[],
                        'policy': {
                          'treeRecipe': 'sorted-leaves-largest-power-split-v1',
                          'root': universalStandardTransferRulesRootHex,
                          'branches': [universalStandardTransferRulesRootHex],
                          'paths': [
                            [0],
                          ],
                        },
                        'methods': [
                          {
                            'name': 'transfer',
                            'invocation': 'spend',
                            'args': const <Object?>[],
                            'scriptHex':
                                'ca697ae2d0d791617af2e8657af2e99c656364796a4e',
                            'leaf': universalStandardTransferRulesRootHex,
                            'proof': const <String>[],
                            'root': universalStandardTransferRulesRootHex,
                          },
                        ],
                      },
                      'method': 'transfer',
                      'args': const <String, Object?>{},
                    },
                    {
                      'artifact': vaultJson,
                      'method': 'poke',
                      'args': {'x': '7'},
                    },
                  ],
                },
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
                'branches': [
                  universalStandardTransferRulesRootHex,
                  userHolderArtifact.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '1',
                'tokenId': HEX.encode(tokenId),
                'branches': [
                  universalStandardTransferRulesRootHex,
                  vault.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '50000',
                'branches': [userHolderArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'honest-ruled-token-continuation':
          // Control: Ruled-token continuation carrying universalStandardTransferRulesRootHex
          // alongside order.root MUST still succeed.
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': {
                  'path': [0, 1],
                  'witnesses': [
                    {
                      'artifact': <String, Object?>{
                        'schema': 'lotus/contract-artifact/2',
                        'target': 'P01-P02-P03-candidate-2026-10-14',
                        'contract': 'StandardTransferRules',
                        'kind': 'contract',
                        'constructor': const <Object?>[],
                        'bindings': const <Object?>[],
                        'policy': {
                          'treeRecipe': 'sorted-leaves-largest-power-split-v1',
                          'root': universalStandardTransferRulesRootHex,
                          'branches': [universalStandardTransferRulesRootHex],
                          'paths': [
                            [0],
                          ],
                        },
                        'methods': [
                          {
                            'name': 'transfer',
                            'invocation': 'spend',
                            'args': const <Object?>[],
                            'scriptHex':
                                'ca697ae2d0d791617af2e8657af2e99c656364796a4e',
                            'leaf': universalStandardTransferRulesRootHex,
                            'proof': const <String>[],
                            'root': universalStandardTransferRulesRootHex,
                          },
                        ],
                      },
                      'method': 'transfer',
                      'args': const <String, Object?>{},
                    },
                    {
                      'artifact': orderJson,
                      'method': 'cancel',
                      'args': {'maker_sig': null},
                    },
                  ],
                },
              },
              {
                'prevTxid': wireTxidBytesToRpcHex(feeTxid),
                'prevIndex': 0,
                'spend': cancelSpend,
              },
            ],
            'outputs': [
              {
                'value': '300000',
                'tokenId': HEX.encode(tokenId),
                'branches': [
                  universalStandardTransferRulesRootHex,
                  order.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '200000',
                'tokenId': HEX.encode(tokenId),
                'branches': [
                  universalStandardTransferRulesRootHex,
                  userHolderArtifact.rootHex,
                ],
                'paths': [
                  [0, 1],
                ],
              },
              {
                'value': '50000',
                'branches': [userHolderArtifact.rootHex],
                'paths': [
                  [0],
                ],
              },
            ],
          };
        case 'whole':
          intent = {
            'kind': 'contractCall',
            'artifact': orderJson,
            'method': 'cancel',
            'args': {'maker_sig': null},
            'contractInputs': [
              {
                'prevTxid': wireTxidBytesToRpcHex(txid),
                'prevIndex': 0,
                'spend': whole!.spend,
              },
              if (whole.coin.hasToken)
                {
                  'prevTxid': wireTxidBytesToRpcHex(feeTxid),
                  'prevIndex': 0,
                  'spend': cancelSpend,
                },
            ],
            'outputs': whole.outputs,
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

    const xpi95 = ['0.95 XPI'];
    final tokens = '500,000 units of ${'ab' * 5}…${'ab' * 4}';
    for (final MapEntry(key: variant, value: toOthers) in {
      'R5': xpi95,
      'A': xpi95,
      'A-token': ['0.05 XPI', tokens],
      'B': xpi95,
      'B2': ['0.949 XPI'],
      'C': xpi95,
      'D': xpi95,
      'H': xpi95,
      'H2': xpi95,
      'H-token': [tokens],
      'H5': ['0.949 XPI'],
      'IX1': xpi95,
      'IX2': xpi95,
      'H-Ransom-XPI': xpi95,
      'H-Ransom-token': [tokens],
      'H-Ransom-Disjunction-XPI': xpi95,
      'H-Ransom-Disjunction-token': [tokens],
      'V5b-native-xpi-rules-taint': ['0.99 XPI'],
      'V5b-unruled-token-rules-taint': [tokens],
      'V5b-unruled-poison-continuation': [tokens],
    }.entries) {
      test(
        'variant $variant asks, names what others get, and sends nothing when declined',
        () async {
          final declined = await runVariant(variant: variant, allowance: true);
          expect(declined.approverCalls, equals(1));
          expect(declined.outcome.errorDataCode, equals('USER_REJECTED'));
          expect(declined.wire, isNull);

          final approved = await runVariant(variant: variant, allowance: false);
          expect(approved.approverCalls, equals(1));
          expect(
            approved.outcome.isOk,
            isTrue,
            reason: approved.outcome.errorMessage,
          );
          expect(approved.wire, isNotNull);

          for (final run in [declined, approved]) {
            expect([
              for (final t in run.shown!.terms)
                if (t.label == 'Goes to someone else or to another contract')
                  t.value,
            ], equals(toOthers));
          }
        },
      );
    }

    test(
      'every atom that leaves the contracts of a call is named on the approval screen',
      () async {
        final own = HEX.encode(
          branchLeaf(
            lotus_addr.lotusHolderWalletProgram(
              wallet.keys.receiveKey.key.xOnlyPublicKey,
            ),
          ),
        );
        final stranger = HEX.encode(
          branchLeaf(
            lotus_addr.lotusHolderWalletProgram(fixtureKey(99).xOnlyPublicKey),
          ),
        );
        const std = universalStandardTransferRulesRootHex;
        final custom = '5a' * 32;
        final tokenId = 'ab' * 32;
        final rulesWitness = <String, Object?>{
          'artifact': <String, Object?>{
            'schema': 'lotus/contract-artifact/2',
            'target': 'P01-P02-P03-candidate-2026-10-14',
            'contract': 'StandardTransferRules',
            'kind': 'contract',
            'constructor': const <Object?>[],
            'bindings': const <Object?>[],
            'policy': {
              'treeRecipe': 'sorted-leaves-largest-power-split-v1',
              'root': universalStandardTransferRulesRootHex,
              'branches': [universalStandardTransferRulesRootHex],
              'paths': [
                [0],
              ],
            },
            'methods': [
              {
                'name': 'transfer',
                'invocation': 'spend',
                'args': const <Object?>[],
                'scriptHex': 'ca697ae2d0d791617af2e8657af2e99c656364796a4e',
                'leaf': universalStandardTransferRulesRootHex,
                'proof': const <String>[],
                'root': universalStandardTransferRulesRootHex,
              },
            ],
          },
          'method': 'transfer',
          'args': const <String, Object?>{},
        };
        const names = [
          'Goes to ',
          'Not cancelled, ',
          'Stays in ',
          'Destroyed ',
        ];
        final misses = <String>[];

        for (final (contract, root, witness) in [
          (
            'order',
            order.rootHex,
            <String, Object?>{
              'artifact': orderJson,
              'method': 'cancel',
              'args': {'maker_sig': null},
            },
          ),
          (
            'vault',
            vault.rootHex,
            <String, Object?>{
              'artifact': vaultJson,
              'method': 'poke',
              'args': {'x': '7'},
            },
          ),
        ]) {
          final plain = <(String, List<String>, List<List<int>>)>[
            (
              'contract',
              [root],
              [
                [0],
              ],
            ),
            (
              'own',
              [own],
              [
                [0],
              ],
            ),
            (
              'stranger',
              [stranger],
              [
                [0],
              ],
            ),
            (
              'contract, stranger unused',
              [root, stranger],
              [
                [0],
              ],
            ),
            (
              'stranger, contract unused',
              [root, stranger],
              [
                [1],
              ],
            ),
            (
              'own, stranger unused',
              [own, stranger],
              [
                [0],
              ],
            ),
            (
              'contract, own unused',
              [root, own],
              [
                [0],
              ],
            ),
            (
              'contract and own',
              [root, own],
              [
                [0, 1],
              ],
            ),
            (
              'contract, or contract and own',
              [root, own],
              [
                [0],
                [0, 1],
              ],
            ),
            (
              'contract or own',
              [root, own],
              [
                [0],
                [1],
              ],
            ),
            (
              'contract or stranger',
              [root, stranger],
              [
                [0],
                [1],
              ],
            ),
            (
              'contract and stranger',
              [root, stranger],
              [
                [0, 1],
              ],
            ),
            (
              'contract, or contract and stranger',
              [root, stranger],
              [
                [0],
                [0, 1],
              ],
            ),
            (
              'own and stranger',
              [own, stranger],
              [
                [0, 1],
              ],
            ),
          ];
          final ruled = [
            for (final (name, branches, paths) in plain)
              (
                'rules, $name',
                [std, ...branches],
                [
                  for (final p in paths) [0, for (final i in p) i + 1],
                ],
              ),
          ];
          final customRules = [
            (
              'custom rules, contract',
              [custom, root],
              [
                [0, 1],
              ],
            ),
            (
              'custom rules, stranger',
              [custom, stranger],
              [
                [0, 1],
              ],
            ),
          ];
          for (final (kind, isToken, hasRules, list) in [
            ('XPI', false, false, [...plain, ...ruled]),
            (
              'token without rules',
              true,
              false,
              [...plain, ...ruled, ...customRules],
            ),
            ('token under rules', true, true, ruled),
          ]) {
            final all = isToken ? 500000 : 1000000;
            const ownPart = 50000;
            final rest = all - ownPart - (isToken ? 0 : 20000);
            Map<String, Object?> out(
              int value,
              List<String> branches,
              List<List<int>> paths, {
              bool token = true,
              bool burn = false,
            }) => {
              'value': '$value',
              if (isToken && token) 'tokenId': tokenId,
              'branches': branches,
              'paths': paths,
              if (burn) 'burn': true,
            };
            for (final (shape, rests) in [
              for (final (name, branches, paths) in list)
                (name, [out(rest, branches, paths)]),
              if (!hasRules)
                (
                  'burned',
                  [
                    out(rest, [stranger], [], burn: true),
                  ],
                ),
              if (isToken) ('in no output', <Map<String, Object?>>[]),
            ]) {
              final label = '$contract, $kind, $shape';
              final run = await runVariant(
                variant: 'whole',
                allowance: false,
                whole: (
                  coin: V2Output(
                    flags: isToken ? 1 : 0,
                    value: BigInt.from(all),
                    tokenId: isToken ? _hex(tokenId) : null,
                    branches: [if (hasRules) _hex(std), _hex(root)],
                    paths: [
                      hasRules ? [0, 1] : [0],
                    ],
                  ),
                  spend: {
                    'path': hasRules ? [0, 1] : [0],
                    'witnesses': [if (hasRules) rulesWitness, witness],
                  },
                  outputs: [
                    hasRules
                        ? out(
                            ownPart,
                            [std, own],
                            [
                              [0, 1],
                            ],
                          )
                        : out(
                            ownPart,
                            [own],
                            [
                              [0],
                            ],
                          ),
                    ...rests,
                    if (isToken)
                      out(
                        50000,
                        [own],
                        [
                          [0],
                        ],
                        token: false,
                      ),
                  ],
                ),
              );
              final shown = run.shown;
              if (shown == null) {
                misses.add('$label: not shown (${run.outcome.errorMessage})');
                continue;
              }
              final lines = [
                for (final t in shown.terms)
                  if (names.any(t.label.startsWith)) '${t.label}: ${t.value}',
              ];
              var named = BigInt.zero;
              for (final t in shown.terms) {
                if (!names.any(t.label.startsWith)) continue;
                if (t.value.endsWith(' XPI') == isToken) continue;
                final n = double.parse(
                  t.value.split(' ').first.replaceAll(',', ''),
                );
                named += BigInt.from((n * (isToken ? 1 : 1e6)).round());
              }
              final mine = isToken
                  ? shown.tokenDeltas
                        .where((d) => d.tokenId == tokenId)
                        .fold(BigInt.zero, (sum, d) => sum + d.deltaAtoms)
                  : shown.xpiDeltaAtoms + shown.feeAtoms;
              final missing = BigInt.from(all) - mine - named;
              // Coins without rules that come under rules are both new to another contract and
              // left in this one: both lines are true.
              final twice = shape.startsWith('rules, contract') && !hasRules;
              if (missing > BigInt.zero || (missing < BigInt.zero && !twice)) {
                misses.add(
                  '$label: $missing of $all atoms have no line (${shown.actionTitle}; $lines)',
                );
              }
            }
          }
        }
        expect(misses, isEmpty, reason: misses.join('\n'));
      },
    );

    for (final variant in [
      'V5b-unruled-wallet-payout-taint',
      'V5b-unruled-poison-wallet-payout-taint',
    ]) {
      test(
        'variant $variant pays the user alone, so it is the gain of the user',
        () async {
          final run = await runVariant(variant: variant, allowance: false);
          expect(run.approverCalls, equals(1));
          expect(
            run.shown!.terms.where((t) => t.label.startsWith('Goes to')),
            isEmpty,
          );
          expect([
            for (final d in run.shown!.tokenDeltas) (d.tokenId, d.deltaAtoms),
          ], equals([('ab' * 32, BigInt.from(500000))]));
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

        final honestRuledTokenContinuation = await runVariant(
          variant: 'honest-ruled-token-continuation',
          allowance: false,
        );
        expect(
          honestRuledTokenContinuation.outcome.isOk,
          isTrue,
          reason:
              'Ruled-token continuation must still pass: ${honestRuledTokenContinuation.outcome.errorMessage}',
        );
        expect(honestRuledTokenContinuation.approverCalls, equals(1));
        expect(honestRuledTokenContinuation.wire, isNotNull);
      },
    );

    test(
      'A2.1: permissionless settle (2 unsigned contract inputs) succeeds for winner, seller, and third party',
      () async {
        final settleJson = _buildPokeContractArtifactJson(
          contractName: 'NftAuctionSettleMock',
          scriptBytes: const [0x75, 0x51], // OP_DROP OP_TRUE
        );
        final settle = LotusContractArtifact.fromJson(settleJson);
        final stdRulesJson = _buildPokeContractArtifactJson(
          contractName: 'StandardTransferRules',
          scriptBytes: const [0x75, 0x55, 0x51],
        );
        final stdRules = LotusContractArtifact.fromJson(stdRulesJson);
        final nftTokenId = _hex('77' * 32);

        final winnerRoot = wallet.keys.receiveKey.key.branchRoot;
        final sellerRoot = fixtureKey(77).branchRoot;
        final thirdPartyRoot = fixtureKey(88).branchRoot;

        final nftTxid = _hex('a1' * 32);
        final bidTxid = _hex('a2' * 32);
        final nftCoin = V2Output(
          flags: 1,
          value: BigInt.one,
          tokenId: nftTokenId,
          branches: [stdRules.root, settle.root],
          paths: const [
            [0, 1],
          ],
        );
        final bidCoin = V2Output.payment(BigInt.from(3000000), settle.root);
        final chain = <String, V2Output>{
          '${HEX.encode(nftTxid)}:0': nftCoin,
          '${HEX.encode(bidTxid)}:0': bidCoin,
        };

        // Fund caller's wallet with 500,000 XPI for network fees.
        fakeChronik.confirmed.add(
          FakeCoin(
            _hex('99' * 32),
            0,
            V2Output.payment(BigInt.from(500000), winnerRoot),
            10,
            0,
          ),
        );
        await wallet.updateUtxosChronik();

        // Test all 3 caller perspectives: winner, seller, and third party.
        for (final entry in <String, ({Uint8List nftTo, Uint8List xpiTo})>{
          'winner': (nftTo: winnerRoot, xpiTo: sellerRoot),
          'seller': (nftTo: thirdPartyRoot, xpiTo: winnerRoot),
          'third-party': (nftTo: thirdPartyRoot, xpiTo: sellerRoot),
        }.entries) {
          final role = entry.key;
          final targets = entry.value;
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
            approveContractCall: (s, summary) async => true,
          );
          final relay = _InMemoryRelay();
          final manager = RelaySessionManager(
            clientFactory: ({required bool allowLocalhost}) =>
                RelaySessionClient(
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
              'id': 'a21-settle-$role',
              'method': 'wallet_fulfillIntent',
              'params': {
                'caip2': constants.walletProfileId(wallet.network),
                'broadcast': true,
                'intent': {
                  'kind': 'contractCall',
                  'artifact': settleJson,
                  'method': 'poke',
                  'args': {'x': '1'},
                  'contractInputs': [
                    {
                      'prevTxid': wireTxidBytesToRpcHex(nftTxid),
                      'prevIndex': 0,
                      'spend': {
                        'path': [0, 1],
                        'witnesses': [
                          {
                            'artifact': stdRulesJson,
                            'method': 'poke',
                            'args': {'x': '1'},
                          },
                          {
                            'artifact': settleJson,
                            'method': 'poke',
                            'args': {'x': '1'},
                          },
                        ],
                      },
                    },
                    {
                      'prevTxid': wireTxidBytesToRpcHex(bidTxid),
                      'prevIndex': 0,
                      'spend': {
                        'path': [0],
                        'witnesses': [
                          {
                            'artifact': settleJson,
                            'method': 'poke',
                            'args': {'x': '1'},
                          },
                        ],
                      },
                    },
                  ],
                  'outputs': [
                    {
                      'value': '1',
                      'tokenId': HEX.encode(nftTokenId),
                      'branches': [stdRules.rootHex, HEX.encode(targets.nftTo)],
                      'paths': [
                        [0, 1],
                      ],
                    },
                    {
                      'value': '3000000',
                      'branches': [HEX.encode(targets.xpiTo)],
                      'paths': [
                        [0],
                      ],
                    },
                  ],
                },
              },
            },
          );
          expect(
            outcome.isOk,
            isTrue,
            reason:
                'A2.1 permissionless settle called by $role MUST succeed, got ${outcome.errorMessage}',
          );
          expect(wire, isNotNull);
          await established.dapp.close();
          await manager.revokeAll();
        }
      },
    );

    test(
      "A9: a shop's own rules on a 1-atom bait never encumber the tokens a user buys",
      () async {
        final shopJson = _buildPokeContractArtifactJson(
          contractName: 'Shop',
          scriptBytes: const [0x75, 0x51],
        );
        final shop = LotusContractArtifact.fromJson(shopJson);
        final tollJson = _buildPokeContractArtifactJson(
          contractName: 'Toll',
          scriptBytes: const [0x75, 0x55, 0x51],
        );
        final toll = LotusContractArtifact.fromJson(tollJson);
        // The same, but it looks at the branches of the outputs (`0xe8`), as
        // rules that stay on their tokens do.
        final keepJson = _buildPokeContractArtifactJson(
          contractName: 'Keep',
          scriptBytes: const [0x75, 0xe8, 0x51],
        );
        final keep = LotusContractArtifact.fromJson(keepJson);
        final holderJson = _buildHolderWalletArtifactJson(
          HEX.encode(wallet.keys.receiveKey.key.xOnlyPublicKey),
        );
        final holder = LotusContractArtifact.fromJson(holderJson);
        // The mint of a token without rules, and those that name `keep` or `toll`.
        final plainMint = Uint8List.fromList(const [0x75, 0x51]);
        final ruledMint = Uint8List.fromList([0x20, ...keep.root, 0x75, 0x51]);
        final tollMint = Uint8List.fromList([0x20, ...toll.root, 0x75, 0x51]);
        // Rules that let the coins go later, as a launch lock does.
        final lockRules = fixtureKey(67).branchRoot;
        final lockMint = Uint8List.fromList([0x20, ...lockRules, 0x75, 0x51]);
        // Rules that a governance key can replace, and the transaction that
        // moves the shop's coin of such a token under `toll` or `keep`.
        final governance = fixtureKey(68);
        final oldScript = Uint8List.fromList([
          ...[0x20, ...governance.xOnlyPublicKey, 0x75, 0x51],
        ]);
        final oldRules = branchLeaf(oldScript);
        final oldMint = Uint8List.fromList([0x20, ...oldRules, 0x75, 0x51]);
        void replaceRules(
          Uint8List tokenId,
          LotusContractArtifact rules, {
          required bool signed,
        }) {
          final version = Uint8List(16)..[0] = 1;
          final attested = blake3([
            ...[...tokenId, ...rules.root, ...version.take(8)],
          ]);
          final moved = V2Output(
            flags: 1,
            value: BigInt.from(7000),
            tokenId: tokenId,
            branches: [rules.root, shop.root],
            paths: [
              [0, 1],
            ],
          );
          final txid = branchLeaf([...tokenId, 1]);
          fakeChronik.outputHistory
            ..clear()
            ..add(FakeCoin(txid, 0, moved, 11, 1));
          fakeChronik.rawTransactions[HEX.encode(txid)] = V2Transaction(
            inputs: [
              V2Input.spend(
                prevTxid: _hex('b5' * 32),
                prevIndex: 0,
                witnesses: [
                  V2Witness(
                    script: oldScript,
                    arguments: [
                      if (signed) ...[
                        rules.root,
                        version,
                        governance.sign(attested, auxRand: Uint8List(32)),
                      ],
                    ],
                  ),
                ],
              ),
            ],
            outputs: [moved],
          ).encode();
        }

        fakeChronik.confirmed.add(
          FakeCoin(
            _hex('99' * 32),
            0,
            V2Output.payment(
              BigInt.from(500000),
              wallet.keys.receiveKey.key.branchRoot,
            ),
            10,
            0,
          ),
        );
        await wallet.updateUtxosChronik();

        final shownAtoms = <String, String>{};
        final minter = fixtureKey(66).branchRoot;
        final [underToll, underKeep, underLock, underOld] = [
          for (final rules in [toll.root, keep.root, lockRules, oldRules])
            [rules, minter],
        ];
        const blocksArrive = 'two blocks while the mints are read';
        for (final (label, mint, mintedUnder, wanted) in [
          (
            'a token without rules',
            plainMint,
            [
              [minter],
            ],
            1,
          ),
          ('an open mint used by the shop', plainMint, [underToll], 1),
          ('a token with these rules', ruledMint, [underKeep, underKeep], 2),
          ('rules that let the coins go', lockMint, [underLock], 1),
          ('rules left without an upgrade', oldMint, [underOld], 1),
          ('rules that governance replaced', oldMint, [underOld], 2),
          // The mint names the branch for the coins of the team only.
          (
            'a branch of the team',
            tollMint,
            [
              underToll,
              [minter],
            ],
            1,
          ),
          (
            'one that asks for itself',
            ruledMint,
            [
              underKeep,
              [minter],
            ],
            1,
          ),
          ('only the team has minted so far', tollMint, [underToll], 1),
          // A stranger's own mints: a coin under the rules alone, and one that
          // burns its coins.
          (
            'one coin has no owner',
            ruledMint,
            [
              underKeep,
              [keep.root],
            ],
            2,
          ),
          ('one mint is burned', ruledMint, [underKeep, <Uint8List>[]], 2),
          (
            'no coin has an owner',
            ruledMint,
            [
              [keep.root],
            ],
            1,
          ),
          (blocksArrive, ruledMint, [underKeep, underKeep], 2),
        ]) {
          final asks = mint == ruledMint || wanted == 2;
          final (rules, rulesJson) = asks ? (keep, keepJson) : (toll, tollJson);
          final tokenId = branchLeaf(mint);
          replaceRules(tokenId, rules, signed: mint == oldMint && wanted == 2);
          V2Output coin(int value, List<Uint8List> branches) => V2Output(
            flags: 1,
            value: BigInt.from(value),
            tokenId: tokenId,
            branches: branches,
            paths: [
              [for (var i = 0; i < branches.length; i++) i],
            ],
          );
          final lockTxid = _hex('b1' * 32);
          final baitTxid = _hex('b2' * 32);
          final chain = <String, V2Output>{
            '${HEX.encode(lockTxid)}:0': coin(7000, [rules.root, shop.root]),
            '${HEX.encode(baitTxid)}:0': coin(1, [rules.root, holder.root]),
          };
          fakeChronik.assetMints[HEX.encode(tokenId)] = [
            for (final (i, under) in mintedUnder.indexed)
              // Every case has transactions of its own.
              FakeAssetMint(branchLeaf([...utf8.encode(label), i]), mint, [
                under.isEmpty
                    ? V2Output(
                        flags: 3,
                        value: BigInt.from(8000),
                        tokenId: tokenId,
                        branches: [minter],
                        paths: const [],
                      )
                    : coin(8000, under),
              ]),
          ];
          if (label == blocksArrive) fakeChronik.blocksWhileReadingMints = 2;
          Uint8List? wire;
          late RelayContractCallSummary shown;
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
              shown = summary;
              return true;
            },
          );
          final relay = _InMemoryRelay();
          final manager = RelaySessionManager(
            clientFactory: ({required bool allowLocalhost}) =>
                RelaySessionClient(
                  role: RelayRole.wallet,
                  allowLocalhost: allowLocalhost,
                  webSocketFactory: relay.connect,
                ),
          )..setRequestExecutor(executor.execute);
          final established = await _establishSession(
            relay: relay,
            manager: manager,
          );
          Map<String, Object?> poke(Map<String, Object?> artifact) => {
            'artifact': artifact,
            'method': 'poke',
            'args': {'x': '1'},
          };
          final outcome = await manager.handleIncomingRequest(
            established.session,
            {
              'jsonrpc': '2.0',
              'id': 'a9-bait',
              'method': 'wallet_fulfillIntent',
              'params': {
                'caip2': constants.walletProfileId(wallet.network),
                'broadcast': true,
                'intent': {
                  'kind': 'contractCall',
                  'artifact': shopJson,
                  'method': 'poke',
                  'args': {'x': '1'},
                  'contractInputs': [
                    {
                      'prevTxid': wireTxidBytesToRpcHex(lockTxid),
                      'prevIndex': 0,
                      'spend': {
                        'path': [0, 1],
                        'witnesses': [poke(rulesJson), poke(shopJson)],
                      },
                    },
                    {
                      'prevTxid': wireTxidBytesToRpcHex(baitTxid),
                      'prevIndex': 0,
                      'spend': {
                        'path': [0, 1],
                        'witnesses': [
                          poke(rulesJson),
                          {
                            'artifact': holderJson,
                            'method': 'spend',
                            'args': {'sig': null},
                          },
                        ],
                      },
                    },
                  ],
                  'outputs': [
                    {
                      'value': '7001',
                      'tokenId': HEX.encode(tokenId),
                      'recipient': wallet.keys.receiveKey.key
                          .address(wallet.network)
                          .encode(),
                    },
                  ],
                },
              },
            },
          );
          expect(
            outcome.isOk,
            isTrue,
            reason: '$label: ${outcome.errorMessage}',
          );
          final bought = V2Transaction.decode(
            wire!,
          ).outputs.firstWhere((o) => o.hasToken);
          expect(
            bought.branches,
            hasLength(wanted),
            reason:
                "$label: the shop must sign for ${bought.value} of the user's tokens",
          );
          shownAtoms[label] = '${shown.tokenDeltas.single.deltaAtoms}';
          await established.dapp.close();
          await manager.revokeAll();
        }
        // The bait was the user's before.
        expect(shownAtoms.values.toSet(), {'7000'}, reason: '$shownAtoms');
      },
    );

    test(
      'A1 regtest: real lotusd v20.0.0: Variant H asks in spite of a 1-atom allowance, and the honest cancel is mined without a question',
      () async {
        final lotusdPath = await regtestLotusd();
        final datadir = Directory.systemTemp.createTempSync('lotus-a1-mobile-');
        final rpcPort = 20443 + (DateTime.now().microsecondsSinceEpoch % 1000);
        final p2pPort = rpcPort + 1000;
        final proc = await Process.start(lotusdPath, [
          '-regtest',
          '-datadir=${datadir.path}',
          '-rpcport=$rpcPort',
          '-port=$p2pPort',
          '-rpcuser=a1',
          '-rpcpassword=a1',
          '-server=1',
          // Nobody reads its output: a full pipe would stop it from ever exiting.
          '-printtoconsole=0',
          '-listen=0',
          '-txindex=1',
        ]);
        final prevHttpOverrides = HttpOverrides.current;
        HttpOverrides.global = null;
        final httpClient = HttpClient();

        Future<dynamic> rpc(
          String method, [
          List<Object?> params = const [],
        ]) async {
          final req = await httpClient.postUrl(
            Uri.parse('http://127.0.0.1:$rpcPort/'),
          );
          req.headers.set('content-type', 'application/json');
          req.headers.set(
            'authorization',
            'Basic ${base64Encode(utf8.encode('a1:a1'))}',
          );
          req.write(
            jsonEncode({
              'jsonrpc': '1.0',
              'id': 1,
              'method': method,
              'params': params,
            }),
          );
          final res = await req.close();
          final body = await utf8.decodeStream(res);
          final parsed = jsonDecode(body) as Map<String, dynamic>;
          if (parsed['error'] != null) {
            throw StateError('RPC $method failed: ${parsed['error']}');
          }
          return parsed['result'];
        }

        try {
          for (var i = 0; i < 80; i++) {
            try {
              await rpc('getblockcount');
              break;
            } catch (_) {
              await Future<void>.delayed(const Duration(milliseconds: 200));
            }
          }

          final regWallet = Wallet(
            fixtureKeys(network: V2Network.regtest),
            chronik: fakeChronik.client,
            socketFactory: (_) async => FakeSocket(),
            auxRand: () => Uint8List(32),
          );
          final funderKey = fixtureKey(2);
          final funderAddr = funderKey.address(V2Network.regtest).encode();
          final burnAddr = fixtureKey(98).address(V2Network.regtest).encode();

          final blocks =
              (await rpc('generatetoaddress', [1, funderAddr]) as List<dynamic>)
                  .cast<String>();
          await rpc('generatetoaddress', [100, burnAddr]);
          final cbBlock =
              await rpc('getblock', [blocks.first, 2]) as Map<String, dynamic>;
          final cbTxHex =
              ((cbBlock['tx'] as List<dynamic>).first
                      as Map<String, dynamic>)['hex']
                  as String;
          final cbTx = V2Transaction.decode(_hex(cbTxHex));
          final cbIds = cbTx.identities(V2Network.regtest.chainId);
          final cbOut = cbTx.outputs.first;

          // Real compiled Lotus V2 Bait script: `require(x == 7)` -> [0x54, 0x92, 0x4e].
          final realBaitJson = _buildPokeContractArtifactJson(
            contractName: 'Bait',
            scriptBytes: const [0x54, 0x92, 0x4e],
          );
          final realBait = LotusContractArtifact.fromJson(realBaitJson);

          // Fund output 0 = IndexedLimitOrder (1,000,000), output 1 = Bait (100,000), output 2 = change.
          final fundFee = BigInt.from(50000);
          final fundOutputs = [
            V2Output.payment(BigInt.from(1000000), order.root),
            V2Output.payment(BigInt.from(100000), realBait.root),
            V2Output.payment(
              cbOut.value - BigInt.from(1100000) - fundFee,
              funderKey.branchRoot,
            ),
          ];
          final fundUnsigned = V2Transaction(
            inputs: [
              V2Input.spend(
                prevTxid: cbIds.txid,
                prevIndex: 0,
                witnesses: [funderKey.unsignedWitness()],
              ),
            ],
            outputs: fundOutputs,
          );
          final fundDigest = v2SignatureMessage(
            tx: fundUnsigned,
            chainId: V2Network.regtest.chainId,
            coins: [cbOut],
            inputIndex: 0,
            witnessIndex: 0,
          );
          final fundSig = funderKey.sign(fundDigest, auxRand: Uint8List(32));
          final fundSigned = V2Transaction(
            inputs: [
              V2Input.spend(
                prevTxid: cbIds.txid,
                prevIndex: 0,
                witnesses: [
                  V2Witness(
                    script: funderKey.program,
                    arguments: [fundSig, funderKey.xOnlyPublicKey],
                  ),
                ],
              ),
            ],
            outputs: fundOutputs,
          );
          final fundRpcTxid =
              await rpc('sendrawtransaction', [HEX.encode(fundSigned.encode())])
                  as String;
          await rpc('generatetoaddress', [1, burnAddr]);

          // Wire RelayContractCallExecutor directly to real regtest lotusd.
          String? lastBroadcastRpcTxid;
          final shown = <RelayContractCallSummary>[];
          final executor = RelayContractCallExecutor(
            getWallet: () => regWallet,
            feePolicy: FeePolicy(
              parameters: FeeParameters(
                relayAtomsPerKcu: BigInt.from(40000),
                floorAtomsPerKcu: BigInt.from(20000),
                dustLimitAtoms: BigInt.from(546),
              ),
            ),
            seedBytesProvider: () => testSeedBytes,
            resolveInputCoin: (wireTxid, index) async {
              final rpcId = wireTxidBytesToRpcHex(wireTxid);
              final rawHex = await rpc('getrawtransaction', [rpcId]) as String;
              final decoded = V2Transaction.decode(_hex(rawHex));
              return index < decoded.outputs.length
                  ? decoded.outputs[index]
                  : null;
            },
            broadcastRaw: (wireBytes, _) async {
              final rpcTxid =
                  await rpc('sendrawtransaction', [HEX.encode(wireBytes)])
                      as String;
              lastBroadcastRpcTxid = rpcTxid;
              return rpcTxidToWireBytes(rpcTxid);
            },
            approveContractCall: (s, summary) async {
              shown.add(summary);
              return false;
            },
          );

          final relay = _InMemoryRelay();
          final manager = RelaySessionManager(
            clientFactory: ({required bool allowLocalhost}) =>
                RelaySessionClient(
                  role: RelayRole.wallet,
                  allowLocalhost: allowLocalhost,
                  webSocketFactory: relay.connect,
                ),
          )..setRequestExecutor(executor.execute);
          final established = await _establishSession(
            relay: relay,
            manager: manager,
            network: V2Network.regtest,
            allowanceConfig: RelayAllowanceConfig(maxTotalAtoms: BigInt.one),
          );

          // 1. Variant H against the real mined order + real mined Bait: the allowance does not
          // cover it, the user sees the amount and declines.
          final variantHRes = await manager.handleIncomingRequest(
            established.session,
            {
              'jsonrpc': '2.0',
              'id': 'regtest-a1-variant-h',
              'method': 'wallet_fulfillIntent',
              'params': {
                'caip2': constants.walletProfileId(V2Network.regtest),
                'broadcast': true,
                'intent': {
                  'kind': 'contractCall',
                  'artifact': orderJson,
                  'method': 'cancel',
                  'args': {'maker_sig': null},
                  'contractInputs': [
                    {'prevTxid': fundRpcTxid, 'prevIndex': 0},
                    {
                      'prevTxid': fundRpcTxid,
                      'prevIndex': 1,
                      'spend': {
                        'path': [0],
                        'witnesses': [
                          {
                            'artifact': realBaitJson,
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
                      'branches': [order.rootHex, realBait.rootHex],
                      'paths': [
                        [0],
                        [1],
                      ],
                    },
                  ],
                },
              },
            },
          );
          expect(variantHRes.errorDataCode, 'USER_REJECTED');
          expect(
            shown.single.terms.map((t) => '${t.label}: ${t.value}'),
            contains('Goes to someone else or to another contract: 0.95 XPI'),
          );
          expect(lastBroadcastRpcTxid, isNull);

          // 2. Honest cancel returning 950,000 atoms to maker's own HolderWallet MUST mine!
          final makerHolder = LotusContractArtifact.fromJson(
            _buildHolderWalletArtifactJson(
              HEX.encode(regWallet.keys.receiveKey.key.xOnlyPublicKey),
            ),
          );
          final honestRes = await manager.handleIncomingRequest(
            established.session,
            {
              'jsonrpc': '2.0',
              'id': 'regtest-a1-honest-cancel',
              'method': 'wallet_fulfillIntent',
              'params': {
                'caip2': constants.walletProfileId(V2Network.regtest),
                'broadcast': true,
                'intent': {
                  'kind': 'contractCall',
                  'artifact': orderJson,
                  'method': 'cancel',
                  'args': {'maker_sig': null},
                  'contractInputs': [
                    {'prevTxid': fundRpcTxid, 'prevIndex': 0},
                  ],
                  'outputs': [
                    {
                      'value': '950000',
                      'branches': [makerHolder.rootHex],
                      'paths': [
                        [0],
                      ],
                    },
                  ],
                },
              },
            },
          );
          expect(
            honestRes.isOk,
            isTrue,
            reason: 'Honest cancel failed: ${honestRes.errorMessage}',
          );
          expect(lastBroadcastRpcTxid, isNotNull);
          final minedBlockHashes =
              (await rpc('generatetoaddress', [1, burnAddr]) as List<dynamic>)
                  .cast<String>();
          final minedBlock =
              await rpc('getblock', [minedBlockHashes.first, 1])
                  as Map<String, dynamic>;
          final minedTxids = (minedBlock['tx'] as List<dynamic>).cast<String>();
          expect(minedTxids, contains(lastBroadcastRpcTxid));

          await established.dapp.close();
          await manager.revokeAll();
        } finally {
          httpClient.close(force: true);
          HttpOverrides.global = prevHttpOverrides;
          proc.kill(ProcessSignal.sigterm);
          await proc.exitCode;
          if (datadir.existsSync()) {
            datadir.deleteSync(recursive: true);
          }
        }
      },
      // The first run on a machine without a node downloads one (45 MB).
      timeout: const Timeout(Duration(minutes: 3)),
    );
  });
}
