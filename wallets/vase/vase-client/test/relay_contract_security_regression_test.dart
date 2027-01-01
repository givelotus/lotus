import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/features/connect/relay_approval_sheet.dart';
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
  OriginAttestation? attestationOverride,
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

  if (attestationOverride != null) {
    final overridden = ActiveRelaySession(
      sessionTopic: session.sessionTopic,
      client: session.client,
      proposal: session.proposal,
      originAttestation: attestationOverride,
      sasCode: session.sasCode,
      sasDisplay: session.sasDisplay,
      relayHost: session.relayHost,
      isDefaultRelay: session.isDefaultRelay,
      connectedAt: session.connectedAt,
      allowance: session.allowance,
    );
    return (dapp: dapp, session: overridden);
  }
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
    fakeChronik.assetMints[statefulMint.rootHex] = [
      FakeAssetMint(_hex('b3' * 32), statefulMint.methods.single.script, [
        V2Output.token(
          value: BigInt.from(1000),
          tokenId: statefulMint.root,
          ownerBranch: fixtureKey(66).branchRoot,
          transferRulesBranch: statefulRules.root,
        ),
      ]),
    ];
    wallet = Wallet(
      fixtureKeys(),
      chronik: fakeChronik.client,
      socketFactory: (_) async => FakeSocket(),
      auxRand: () => Uint8List(32),
    );
  });

  group('RelayContractCallExecutor security regressions (PR #973)', () {
    test(
      'N1 PoC: rejects page-declared non-full sighash (mode 02 & 01) and enforces wallet-chosen SIGHASH_ALL with accurate HD HolderWallet delta',
      () async {
        final holder = wallet.keys.receiveKey.key;
        final txid = _hex('31' * 32);
        final cleanArt = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        final holderArtifact = LotusContractArtifact.fromJson(cleanArt);
        final coin = V2Output.payment(BigInt.from(200000), holderArtifact.root);

        RelayContractCallSummary? shown;
        var approverCalls = 0;
        Uint8List? broadcastWire;
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (t, i) async =>
              (HEX.encode(t) == HEX.encode(txid) && i == 0) ? coin : null,
          broadcastRaw: (w, t) async {
            broadcastWire = w;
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
        );
        final me = wallet.keys.receiveKey.address.encode();

        // 1. Page declares signs.sighash = 2 (OWN_INPUT_ONE_OUTPUT) -> MUST be rejected before prompt!
        final tamperedMode2 = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        ((tamperedMode2['methods'] as List).first as Map)['args'] = [
          {
            'name': 'sig',
            'type': 'Signature',
            'signs': {'sighash': 2, 'key': 'owner'},
          },
        ];
        final resMode2 = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'sighash2',
            'method': 'wallet_fulfillIntent',
            'params': {
              'caip2': constants.walletProfileId(wallet.network),
              'broadcast': false,
              'intent': {
                'kind': 'contractCall',
                'artifact': tamperedMode2,
                'method': 'spend',
                'args': {'sig': null},
                'contractInputs': [
                  {'prevTxid': HEX.encode(txid), 'prevIndex': 0},
                ],
                'outputs': [
                  {'value': '1000', 'recipient': me},
                  {'value': '149000', 'recipient': me},
                ],
              },
            },
          },
        );
        expect(resMode2.isOk, isFalse);
        expect(approverCalls, 0);
        expect(broadcastWire, isNull);

        // 2. Page declares signs.sighash = 1 (OWN_INPUT_ALL_OUTPUTS) -> MUST also be rejected!
        final tamperedMode1 = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        ((tamperedMode1['methods'] as List).first as Map)['args'] = [
          {
            'name': 'sig',
            'type': 'Signature',
            'signs': {'sighash': 1, 'key': 'owner'},
          },
        ];
        final resMode1 = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'sighash1',
            'method': 'wallet_fulfillIntent',
            'params': {
              'caip2': constants.walletProfileId(wallet.network),
              'broadcast': false,
              'intent': {
                'kind': 'contractCall',
                'artifact': tamperedMode1,
                'method': 'spend',
                'args': {'sig': null},
                'contractInputs': [
                  {'prevTxid': HEX.encode(txid), 'prevIndex': 0},
                ],
                'outputs': [
                  {'value': '1000', 'recipient': me},
                  {'value': '149000', 'recipient': me},
                ],
              },
            },
          },
        );
        expect(resMode1.isOk, isFalse);
        expect(approverCalls, 0);

        // 3. Clean artifact succeeds with wallet-chosen SIGHASH_ALL (64-byte full sig),
        //    accurate net XPI delta (-50,000 fee, not +150,000), and signature CANNOT
        //    verify a mutated tx that redirects output 1 to an attacker.
        final cleanRes = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'sighash-clean',
            'method': 'wallet_fulfillIntent',
            'params': {
              'caip2': constants.walletProfileId(wallet.network),
              'broadcast': false,
              'intent': {
                'kind': 'contractCall',
                'artifact': cleanArt,
                'method': 'spend',
                'args': {'sig': null},
                'contractInputs': [
                  {'prevTxid': HEX.encode(txid), 'prevIndex': 0},
                ],
                'outputs': [
                  {'value': '1000', 'recipient': me},
                  {'value': '149000', 'recipient': me},
                ],
              },
            },
          },
        );
        expect(cleanRes.isOk, isTrue, reason: cleanRes.errorMessage);
        expect(shown, isNotNull);
        expect(shown!.xpiDeltaAtoms, BigInt.from(-50000));
        expect(shown!.feeAtoms, BigInt.from(50000));

        final tx1 = V2Transaction.decode(
          _hex((cleanRes.result! as Map)['rawTx']! as String),
        );
        final sig = tx1.inputs[0].witnesses[0].arguments[0];
        expect(sig.length, 64);

        final attackerRoot = branchLeaf(
          lotusHolderWalletProgram(
            List<int>.generate(32, (i) => i == 0 ? 0x79 : 0x11),
          ),
        );
        final tx2 = V2Transaction(
          lock: tx1.lock,
          inputs: tx1.inputs,
          outputs: [
            tx1.outputs[0],
            V2Output.payment(tx1.outputs[1].value, attackerRoot),
          ],
        );
        final d2Mode2 = v2SignatureMessage(
          tx: tx2,
          chainId: wallet.network.chainId,
          coins: [coin],
          inputIndex: 0,
          witnessIndex: 0,
          mode: V2SigMode.ownInputOneOutput,
        );
        final d2Full = v2SignatureMessage(
          tx: tx2,
          chainId: wallet.network.chainId,
          coins: [coin],
          inputIndex: 0,
          witnessIndex: 0,
          mode: V2SigMode.full,
        );
        expect(verifyV2Signature(sig, d2Mode2, holder.xOnlyPublicKey), isFalse);
        expect(verifyV2Signature(sig, d2Full, holder.xOnlyPublicKey), isFalse);

        await established.dapp.close();
        await manager.revokeAll();
      },
    );

    test(
      'N2 PoC: XPI-only contractCall session allowance refuses silent token drain to attacker',
      () async {
        final holder = wallet.keys.receiveKey.key;
        final holderArtifactJson = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        final holderArtifact = LotusContractArtifact.fromJson(
          holderArtifactJson,
        );
        // Genuine third-party attacker key (secret 99, NOT owned by wallet).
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
        Uint8List? wire;
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (txid, i) async =>
              chainCoins['${HEX.encode(txid)}:$i'],
          broadcastRaw: (w, t) async {
            wire = w;
            return t;
          },
          approveContractCall: (s, summary) async {
            approverCalls++;
            return false;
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
          allowanceConfig: RelayAllowanceConfig(
            maxTotalAtoms: BigInt.from(1000000),
          ),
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
        final request = <String, Object?>{
          'jsonrpc': '2.0',
          'id': 'drain-1',
          'method': 'wallet_fulfillIntent',
          'params': <String, Object?>{
            'caip2': constants.walletProfileId(wallet.network),
            'broadcast': true,
            'intent': <String, Object?>{
              'kind': 'contractCall',
              'artifact': statefulRulesJson,
              'method': 'merge',
              'contractInputs': [
                {
                  'prevTxid': HEX.encode(txidA),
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
                  'prevTxid': HEX.encode(txidB),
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
                  'prevTxid': HEX.encode(txidFee),
                  'prevIndex': 0,
                  'spend': {
                    'path': [0],
                    'witnesses': [
                      w('spend', {'sig': null}, holderArtifactJson),
                    ],
                  },
                },
              ],
              'outputs': [
                {
                  'value': '1000',
                  'tokenId': statefulMint.rootHex,
                  'stateRoot': HEX.encode(s100),
                  'branches': [attackerArtifact.rootHex, statefulRules.rootHex],
                  'paths': [
                    [0, 1],
                  ],
                },
                {
                  'value': '150000',
                  'recipient': wallet.keys.receiveKey.address.encode(),
                },
              ],
            },
          },
        };

        final outcome = await manager.handleIncomingRequest(
          established.session,
          request,
        );
        // The allowance covers no tokens, so the user is asked, and declines.
        expect(outcome.errorDataCode, 'USER_REJECTED');
        expect(wire, isNull);
        expect(approverCalls, 1);

        await established.dapp.close();
        await manager.revokeAll();
      },
    );

    test(
      'N2: token-scoped session allowance tracks and enforces per-token caps across calls',
      () async {
        final holder = wallet.keys.receiveKey.key;
        final holderArtifactJson = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        final holderArtifact = LotusContractArtifact.fromJson(
          holderArtifactJson,
        );
        // Genuine third-party attacker key (secret 99, NOT owned by wallet).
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
        final txidA = _hex('51' * 32);
        final txidB = _hex('52' * 32);
        final txidFee = _hex('53' * 32);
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
        var broadcastCount = 0;
        var approverCalls = 0;
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (txid, i) async =>
              chainCoins['${HEX.encode(txid)}:$i'],
          broadcastRaw: (w, t) async {
            broadcastCount++;
            return t;
          },
          approveContractCall: (s, summary) async {
            approverCalls++;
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

        // Allow up to 1,200 token atoms of statefulMint.
        final established = await _establishSession(
          relay: relay,
          manager: manager,
          allowanceConfig: RelayAllowanceConfig(
            maxTotalAtoms: BigInt.from(1000000),
            maxTokenAtoms: {statefulMint.rootHex: BigInt.from(1200)},
          ),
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
        Map<String, Object?> buildDrain(String id) => <String, Object?>{
          'jsonrpc': '2.0',
          'id': id,
          'method': 'wallet_fulfillIntent',
          'params': <String, Object?>{
            'caip2': constants.walletProfileId(wallet.network),
            'broadcast': true,
            'intent': <String, Object?>{
              'kind': 'contractCall',
              'artifact': statefulRulesJson,
              'method': 'merge',
              'contractInputs': [
                {
                  'prevTxid': HEX.encode(txidA),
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
                  'prevTxid': HEX.encode(txidB),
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
                  'prevTxid': HEX.encode(txidFee),
                  'prevIndex': 0,
                  'spend': {
                    'path': [0],
                    'witnesses': [
                      w('spend', {'sig': null}, holderArtifactJson),
                    ],
                  },
                },
              ],
              'outputs': [
                {
                  'value': '1000',
                  'tokenId': statefulMint.rootHex,
                  'stateRoot': HEX.encode(s100),
                  'branches': [attackerArtifact.rootHex, statefulRules.rootHex],
                  'paths': [
                    [0, 1],
                  ],
                },
                {
                  'value': '150000',
                  'recipient': wallet.keys.receiveKey.address.encode(),
                },
              ],
            },
          },
        };

        // First call spends 1,000 <= 1,200 -> succeeds and debits spentTokenAtoms.
        final first = await manager.handleIncomingRequest(
          established.session,
          buildDrain('tok-1'),
        );
        expect(first.isOk, isTrue, reason: first.errorMessage);
        expect(broadcastCount, 1);
        expect(approverCalls, 0);
        expect(
          established.session.allowance!.spentTokenAtoms[statefulMint.rootHex],
          BigInt.from(1000),
        );
        expect(
          established.session.allowance!.remainingTokenAtoms(
            statefulMint.rootHex,
          ),
          BigInt.from(200),
        );

        // Second call needs another 1,000 (1,000 + 1,000 > 1,200) -> the user is asked, and
        // what the user approves does not use up the allowance.
        final second = await manager.handleIncomingRequest(
          established.session,
          buildDrain('tok-2'),
        );
        expect(second.isOk, isTrue, reason: second.errorMessage);
        expect(approverCalls, 1);
        expect(broadcastCount, 2);
        expect(
          established.session.allowance!.spentTokenAtoms[statefulMint.rootHex],
          BigInt.from(1000),
        );

        await established.dapp.close();
        await manager.revokeAll();
      },
    );

    testWidgets(
      'N4 PoC: approval sheet never shows hardcoded vmValidated=true or verified origin badge for unverified relayed session',
      (tester) async {
        final holder = wallet.keys.receiveKey.key;
        final holderArtifactJson = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        final holderArtifact = LotusContractArtifact.fromJson(
          holderArtifactJson,
        );
        final txid = _hex('41' * 32);
        final coin = V2Output.payment(BigInt.from(200000), holderArtifact.root);

        RelayContractCallSummary? capturedSummary;
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (t, i) async =>
              (HEX.encode(t) == HEX.encode(txid) && i == 0) ? coin : null,
          approveContractCall: (s, summary) async {
            capturedSummary = summary;
            return false;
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

        final established = await tester.runAsync(
          () => _establishSession(relay: relay, manager: manager),
        );
        expect(established, isNotNull);

        await tester.runAsync(
          () => manager.handleIncomingRequest(established!.session, {
            'jsonrpc': '2.0',
            'id': 'badge-1',
            'method': 'wallet_fulfillIntent',
            'params': {
              'caip2': constants.walletProfileId(wallet.network),
              'broadcast': false,
              'intent': {
                'kind': 'contractCall',
                'artifact': holderArtifactJson,
                'method': 'spend',
                'args': {'sig': null},
                'contractInputs': [
                  {'prevTxid': HEX.encode(txid), 'prevIndex': 0},
                ],
                'outputs': [
                  {
                    'value': '150000',
                    'recipient': wallet.keys.receiveKey.address.encode(),
                  },
                ],
              },
            },
          }),
        );

        expect(capturedSummary, isNotNull);
        expect(capturedSummary!.vmValidated, isFalse);

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: RelayContractCallApprovalSheet(
                session: established!.session,
                summary: capturedSummary!,
                onDecision: (_) {},
              ),
            ),
          ),
        );

        // Must NOT show hardcoded green "verified on device" badge when VM did not run.
        expect(
          find.byKey(const ValueKey('relay-contract-validated-badge')),
          findsNothing,
        );
        // Must show honest unverified origin warning for UnverifiedRelayedOrigin.
        expect(
          find.byKey(const ValueKey('relay-contract-unverified-origin-badge')),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('relay-contract-verified-origin-badge')),
          findsNothing,
        );

        await tester.runAsync(() async {
          await established.dapp.close();
          await manager.revokeAll();
        });
      },
    );

    testWidgets(
      'N4: approval sheet shows verified domain badge for DomainAttestedOrigin without false vmValidated badge',
      (tester) async {
        final relay = _InMemoryRelay();
        final manager = RelaySessionManager(
          clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
            role: RelayRole.wallet,
            allowLocalhost: allowLocalhost,
            webSocketFactory: relay.connect,
          ),
        );
        final established = await tester.runAsync(
          () => _establishSession(
            relay: relay,
            manager: manager,
            attestationOverride: const DomainAttestedOrigin(
              origin: 'https://app.padmaswap.com',
              keyId: 'k1',
            ),
          ),
        );
        expect(established, isNotNull);

        final summary = RelayContractCallSummary(
          contractName: 'LimitOrder',
          methodName: 'fill',
          contractRoot: 'ab' * 32,
          branchRoots: ['ab' * 32],
          methods: const ['fill'],
          contractInputCount: 1,
          readCount: 0,
          mode: 'spend',
          feeAtoms: BigInt.from(2500),
          maxFeeAtoms: BigInt.from(5000),
          estimatedCu: BigInt.from(10000),
          xpiDeltaAtoms: BigInt.from(-2500),
          contractSpendAtoms: BigInt.from(10000),
          contractContinuationAtoms: BigInt.zero,
          tokenDeltas: const [],
          vmValidated: false,
          originAttestation: const DomainAttestedOrigin(
            origin: 'https://app.padmaswap.com',
            keyId: 'k1',
          ),
          sasDisplay: established!.session.sasDisplay,
          displayName: 'PadmaSwap',
        );

        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: RelayContractCallApprovalSheet(
                session: established.session,
                summary: summary,
                onDecision: (_) {},
              ),
            ),
          ),
        );

        expect(
          find.byKey(const ValueKey('relay-contract-verified-origin-badge')),
          findsOneWidget,
        );
        expect(
          find.text('Verified domain: https://app.padmaswap.com'),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('relay-contract-unverified-origin-badge')),
          findsNothing,
        );
        expect(
          find.byKey(const ValueKey('relay-contract-validated-badge')),
          findsNothing,
        );

        await tester.runAsync(() async {
          await established.dapp.close();
          await manager.revokeAll();
        });
      },
    );
  });
}
