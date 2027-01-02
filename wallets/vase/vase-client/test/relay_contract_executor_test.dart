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

  group('RelayContractCallExecutor', () {
    test(
      'unwired RelaySessionManager returns METHOD_NOT_SUPPORTED (baseline)',
      () async {
        final relay = _InMemoryRelay();
        final manager = RelaySessionManager(
          clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
            role: RelayRole.wallet,
            allowLocalhost: allowLocalhost,
            webSocketFactory: relay.connect,
          ),
        );
        final established = await _establishSession(
          relay: relay,
          manager: manager,
        );

        final result = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'baseline-1',
            'method': 'wallet_fulfillIntent',
            'params': {
              'intent': {'kind': 'contractCall'},
            },
          },
        );
        expect(result.isOk, isFalse);
        expect(result.errorCode, -32601);
        expect(result.errorDataCode, 'METHOD_NOT_SUPPORTED');

        await established.dapp.close();
        await manager.revokeAll();
      },
    );

    test(
      'plans, validates, approves, signs, and broadcasts a multi-input per-input contractCall (ignoring dapp coin)',
      () async {
        final holder = wallet.keys.receiveKey.key;
        final holderArtifactJson = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        final holderArtifact = LotusContractArtifact.fromJson(
          holderArtifactJson,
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

        RelayContractCallSummary? shownSummary;
        Uint8List? broadcastWire;
        Uint8List? broadcastTxid;

        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (txid, outIdx) async =>
              chainCoins['${HEX.encode(txid)}:$outIdx'],
          broadcastRaw: (wire, expectedTxid) async {
            broadcastWire = wire;
            broadcastTxid = expectedTxid;
            return expectedTxid;
          },
          approveContractCall: (session, summary) async {
            shownSummary = summary;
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
          attestationOverride: const DomainAttestedOrigin(
            origin: 'https://app.padmaswap.com',
            keyId: 'k1',
          ),
        );

        final request = <String, Object?>{
          'jsonrpc': '2.0',
          'id': 'multi-1',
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
                  // Tampered coin from remote dapp MUST be ignored!
                  'coin': {
                    'value': '999999999',
                    'branches': [HEX.encode(holderArtifact.root)],
                    'paths': [
                      [0],
                    ],
                  },
                  'spend': {
                    'path': [0, 1],
                    'witnesses': [
                      {
                        'artifact': holderArtifactJson,
                        'method': 'spend',
                        'args': {'sig': null},
                      },
                      {
                        'artifact': statefulRulesJson,
                        'method': 'merge',
                        'args': {
                          'weight_a': '60',
                          'lock_a': 10,
                          'weight_b': '40',
                          'lock_b': 10,
                        },
                      },
                    ],
                  },
                },
                {
                  'prevTxid': HEX.encode(txidB),
                  'prevIndex': 0,
                  'spend': {
                    'path': [0, 1],
                    'witnesses': [
                      {
                        'artifact': holderArtifactJson,
                        'method': 'spend',
                        'args': {'sig': null},
                      },
                      {
                        'artifact': statefulRulesJson,
                        'method': 'merge',
                        'args': {
                          'weight_a': 60,
                          'lock_a': 10,
                          'weight_b': 40,
                          'lock_b': 10,
                        },
                      },
                    ],
                  },
                },
                {
                  'prevTxid': HEX.encode(txidFee),
                  'prevIndex': 0,
                  'spend': {
                    'path': [0],
                    'witnesses': [
                      {
                        'artifact': holderArtifactJson,
                        'method': 'spend',
                        'args': {'sig': null},
                      },
                    ],
                  },
                },
              ],
              'outputs': [
                {
                  'value': '1000',
                  'tokenId': statefulMint.rootHex,
                  'stateRoot': HEX.encode(s100),
                  'branches': [holderArtifact.rootHex, statefulRules.rootHex],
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

        expect(outcome.isOk, isTrue, reason: outcome.errorMessage);
        expect(shownSummary, isNotNull);
        expect(shownSummary!.vmValidated, isFalse);
        expect(shownSummary!.contractInputCount, 3);
        expect(shownSummary!.feeAtoms, BigInt.from(50000));
        expect(shownSummary!.estimatedCu, greaterThan(BigInt.zero));
        expect(broadcastWire, isNotNull);
        expect(broadcastTxid, isNotNull);

        final resultMap = outcome.result! as Map<String, Object?>;
        expect(resultMap['txid'], wireTxidBytesToRpcHex(broadcastTxid!));
        expect(resultMap['broadcast'], isTrue);

        // Decode broadcast transaction and verify all 3 BIP-340 signatures!
        final decodedTx = V2Transaction.decode(broadcastWire!);
        expect(decodedTx.inputs.length, 3);
        expect(decodedTx.outputs.length, 2);
        final resolvedCoins = [coinA, coinB, feeCoin];
        for (var i = 0; i < 3; i++) {
          final sig = decodedTx.inputs[i].witnesses[0].arguments[0];
          final digest = v2SignatureMessage(
            tx: decodedTx,
            chainId: wallet.network.chainId,
            coins: resolvedCoins,
            inputIndex: i,
            witnessIndex: 0,
            mode: V2SigMode.full,
          );
          expect(
            verifyV2Signature(sig, digest, holder.xOnlyPublicKey),
            isTrue,
            reason: 'input $i signature must verify',
          );
        }

        await established.dapp.close();
        await manager.revokeAll();
      },
    );

    test(
      'refuses a coin that holds more than the site says, because the difference would be lost',
      () async {
        final holder = _buildHolderWalletArtifactJson(
          HEX.encode(wallet.keys.receiveKey.key.xOnlyPublicKey),
        );
        final holderRoot = LotusContractArtifact.fromJson(holder).root;
        final coin = V2Output.payment(BigInt.from(2500000), holderRoot);
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (_, _) async => coin,
          approveContractCall: (_, _) async => true,
        );
        final relay = _InMemoryRelay();
        final manager = RelaySessionManager(
          clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
            role: RelayRole.wallet,
            allowLocalhost: allowLocalhost,
            webSocketFactory: relay.connect,
          ),
        )..setRequestExecutor(executor.execute);
        final session = await _establishSession(
          relay: relay,
          manager: manager,
          attestationOverride: const DomainAttestedOrigin(
            origin: 'https://app.padmaswap.com',
            keyId: 'k1',
          ),
        );

        Future<RelayRpcExecutionResult> spend(String stated, String refund) =>
            manager.handleIncomingRequest(session.session, {
              'jsonrpc': '2.0',
              'id': 'spend-$stated',
              'method': 'wallet_fulfillIntent',
              'params': {
                'caip2': constants.walletProfileId(wallet.network),
                'broadcast': false,
                'intent': {
                  'kind': 'contractCall',
                  'artifact': holder,
                  'method': 'spend',
                  'args': {'sig': null},
                  'contractInputs': [
                    {
                      'prevTxid': 'ab' * 32,
                      'prevIndex': 0,
                      'coin': {
                        'value': stated,
                        'branches': [HEX.encode(holderRoot)],
                        'paths': [
                          [0],
                        ],
                      },
                    },
                  ],
                  'outputs': [
                    {
                      'value': refund,
                      'branches': [HEX.encode(holderRoot)],
                      'paths': [
                        [0],
                      ],
                    },
                  ],
                  'maxFeeAtoms': '900000',
                },
              },
            });

        final short = await spend('2000000', '2000000');
        expect(
          short.isOk,
          isFalse,
          reason: 'FAIL: the phone signs 500000 atoms away to the miner',
        );
        expect(
          short.errorMessage,
          contains('holds 2500000 units, and the site says 2000000'),
        );
        final full = await spend('2500000', '2400000');
        expect(full.isOk, isTrue, reason: full.errorMessage);

        await session.dapp.close();
        await manager.revokeAll();
      },
    );

    test(
      'enforces per-origin SLIP-13 identity-key signing isolation (matching PR #959)',
      () async {
        const padmaOrigin = 'https://app.padmaswap.com';
        const evilOrigin = 'https://evil.example';
        final padmaIdentity = deriveSlip13AuthKey(testSeedBytes, padmaOrigin);
        final padmaPubHex = padmaIdentity.pubkeyHex;
        final padmaPubBytes = padmaIdentity.pubkeyBytes;
        padmaIdentity.dispose();

        final orderHolderArtifactJson = _buildHolderWalletArtifactJson(
          padmaPubHex,
        );
        final orderHolderArtifact = LotusContractArtifact.fromJson(
          orderHolderArtifactJson,
        );

        final orderTxid = _hex('aa' * 32);
        final orderCoin = V2Output.payment(
          BigInt.from(20000),
          orderHolderArtifact.root,
        );

        Map<String, Object?> buildOrderCancelRequest(String id) =>
            <String, Object?>{
              'jsonrpc': '2.0',
              'id': id,
              'method': 'wallet_fulfillIntent',
              'params': <String, Object?>{
                'caip2': constants.walletProfileId(wallet.network),
                'broadcast': false,
                'intent': <String, Object?>{
                  'kind': 'contractCall',
                  'artifact': orderHolderArtifactJson,
                  'method': 'spend',
                  'args': {'sig': null},
                  'contractInputs': [
                    {'prevTxid': HEX.encode(orderTxid), 'prevIndex': 0},
                  ],
                  'outputs': [
                    {
                      'value': '18000',
                      // Payout back to HolderWallet<padmaOriginIdentity>
                      'branches': [orderHolderArtifact.rootHex],
                      'paths': [
                        [0],
                      ],
                    },
                  ],
                },
              },
            };

        RelayContractCallSummary? padmaSummary;
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          seedBytesProvider: () => testSeedBytes,
          resolveInputCoin: (txid, outIdx) async =>
              (HEX.encode(txid) == HEX.encode(orderTxid) && outIdx == 0)
              ? orderCoin
              : null,
          approveContractCall: (session, summary) async {
            padmaSummary = summary;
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

        // 1. Same verified origin (app.padmaswap.com) SUCCEEDS and recognizes
        //    HolderWallet<originIdentity> as wallet-owned!
        final padmaSession = await _establishSession(
          relay: relay,
          manager: manager,
          origin: padmaOrigin,
          attestationOverride: const DomainAttestedOrigin(
            origin: padmaOrigin,
            keyId: 'k1',
          ),
        );
        final okRes = await manager.handleIncomingRequest(
          padmaSession.session,
          buildOrderCancelRequest('slip13-ok'),
        );
        expect(okRes.isOk, isTrue, reason: okRes.errorMessage);
        expect(padmaSummary, isNotNull);
        // Wallet owns both input (20000) and output (18000) => net XPI delta = -2000 (fee only)
        expect(padmaSummary!.xpiDeltaAtoms, BigInt.from(-2000));

        final signedWire = _hex((okRes.result! as Map)['rawTx']! as String);
        final signedTx = V2Transaction.decode(signedWire);
        final digest = v2SignatureMessage(
          tx: signedTx,
          chainId: wallet.network.chainId,
          coins: [orderCoin],
          inputIndex: 0,
          witnessIndex: 0,
          mode: V2SigMode.full,
        );
        expect(
          verifyV2Signature(
            signedTx.inputs[0].witnesses[0].arguments[0],
            digest,
            padmaPubBytes,
          ),
          isTrue,
        );

        // 2. Different verified origin (evil.example) MUST FAIL CLOSED!
        final evilSession = await _establishSession(
          relay: relay,
          manager: manager,
          origin: evilOrigin,
          attestationOverride: const DomainAttestedOrigin(
            origin: evilOrigin,
            keyId: 'k2',
          ),
        );
        final evilRes = await manager.handleIncomingRequest(
          evilSession.session,
          buildOrderCancelRequest('slip13-evil'),
        );
        expect(evilRes.isOk, isFalse);

        // 3. Unverified relayed origin claiming padmaswap.com MUST FAIL CLOSED!
        final unverifiedSession = await _establishSession(
          relay: relay,
          manager: manager,
          origin: padmaOrigin,
          attestationOverride: const UnverifiedRelayedOrigin(
            sessionId: 'unverified-topic',
            claimedOrigin: padmaOrigin,
          ),
        );
        final unverifiedRes = await manager.handleIncomingRequest(
          unverifiedSession.session,
          buildOrderCancelRequest('slip13-unverified'),
        );
        expect(unverifiedRes.isOk, isFalse);

        await padmaSession.dapp.close();
        await evilSession.dapp.close();
        await unverifiedSession.dapp.close();
        await manager.revokeAll();
      },
    );

    test(
      'returns METHOD_NOT_SUPPORTED for genuinely unsupported methods and intent kinds',
      () async {
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          approveContractCall: (_, _) async => true,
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

        final unknownMethod = await manager.handleIncomingRequest(
          established.session,
          {'jsonrpc': '2.0', 'id': 'u-1', 'method': 'wallet_bogusMethod'},
        );
        expect(unknownMethod.isOk, isFalse);
        expect(unknownMethod.errorCode, -32601);
        expect(unknownMethod.errorDataCode, 'METHOD_NOT_SUPPORTED');

        final unknownIntent = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'u-2',
            'method': 'wallet_fulfillIntent',
            'params': {
              'intent': {'kind': 'unsupportedKind'},
            },
          },
        );
        expect(unknownIntent.isOk, isFalse);
        expect(unknownIntent.errorCode, -32601);
        expect(unknownIntent.errorDataCode, 'METHOD_NOT_SUPPORTED');

        await established.dapp.close();
        await manager.revokeAll();
      },
    );

    test(
      'rejects tradePreview mismatch, maxFeeAtoms breach, and user denial before broadcast',
      () async {
        final holder = wallet.keys.receiveKey.key;
        final holderArtifactJson = _buildHolderWalletArtifactJson(
          HEX.encode(holder.xOnlyPublicKey),
        );
        final holderArtifact = LotusContractArtifact.fromJson(
          holderArtifactJson,
        );
        final coinTxid = _hex('bb' * 32);
        final coin = V2Output.payment(BigInt.from(20000), holderArtifact.root);

        var broadcastCalled = false;
        var allowApproval = true;
        final executor = RelayContractCallExecutor(
          getWallet: () => wallet,
          feePolicy: testFeePolicy,
          resolveInputCoin: (txid, outIdx) async =>
              (HEX.encode(txid) == HEX.encode(coinTxid) && outIdx == 0)
              ? coin
              : null,
          broadcastRaw: (wire, txid) async {
            broadcastCalled = true;
            return txid;
          },
          approveContractCall: (_, _) async => allowApproval,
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

        // 1. maxFeeAtoms breach (fee is 5000, maxFeeAtoms is 1000)
        final overFee = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'rej-fee',
            'method': 'wallet_fulfillIntent',
            'params': {
              'intent': {
                'kind': 'contractCall',
                'artifact': holderArtifactJson,
                'method': 'spend',
                'args': {'sig': null},
                'maxFeeAtoms': '1000',
                'contractInputs': [
                  {'prevTxid': HEX.encode(coinTxid), 'prevIndex': 0},
                ],
                'outputs': [
                  {
                    'value': '15000',
                    'recipient': wallet.keys.receiveKey.address.encode(),
                  },
                ],
              },
            },
          },
        );
        expect(overFee.isOk, isFalse);
        expect(broadcastCalled, isFalse);

        // 2. tradePreview mismatch (expects >= 25000 XPI receive, gets 15000)
        final badPreview = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'rej-preview',
            'method': 'wallet_fulfillIntent',
            'params': {
              'intent': {
                'kind': 'contractCall',
                'artifact': holderArtifactJson,
                'method': 'spend',
                'args': {'sig': null},
                'tradePreview': {
                  'kind': 'swap',
                  'payAsset': 'XPI',
                  'payAmountAtoms': '0',
                  'receiveAsset': 'XPI',
                  'receiveMinAtoms': '25000',
                },
                'contractInputs': [
                  {'prevTxid': HEX.encode(coinTxid), 'prevIndex': 0},
                ],
                'outputs': [
                  {
                    'value': '15000',
                    'recipient': wallet.keys.receiveKey.address.encode(),
                  },
                ],
              },
            },
          },
        );
        expect(badPreview.isOk, isFalse);
        expect(broadcastCalled, isFalse);

        // 3. User denies approval sheet -> USER_REJECTED, no broadcast
        allowApproval = false;
        final denied = await manager.handleIncomingRequest(
          established.session,
          {
            'jsonrpc': '2.0',
            'id': 'rej-user',
            'method': 'wallet_fulfillIntent',
            'params': {
              'intent': {
                'kind': 'contractCall',
                'artifact': holderArtifactJson,
                'method': 'spend',
                'args': {'sig': null},
                'contractInputs': [
                  {'prevTxid': HEX.encode(coinTxid), 'prevIndex': 0},
                ],
                'outputs': [
                  {
                    'value': '15000',
                    'recipient': wallet.keys.receiveKey.address.encode(),
                  },
                ],
              },
            },
          },
        );
        expect(denied.isOk, isFalse);
        expect(denied.errorDataCode, 'USER_REJECTED');
        expect(broadcastCalled, isFalse);

        await established.dapp.close();
        await manager.revokeAll();
      },
    );
  });

  group('RelayContractCallApprovalSheet widget', () {
    testWidgets(
      'renders net XPI delta, token delta, fee, validation badge, and Approve/Deny actions',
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
          () => _establishSession(relay: relay, manager: manager),
        );
        expect(established, isNotNull);

        final summary = RelayContractCallSummary(
          contractName: 'LimitOrder',
          methodName: 'fill',
          contractRoot: 'ab' * 32,
          branchRoots: ['ab' * 32],
          methods: const ['fill'],
          contractInputCount: 2,
          readCount: 0,
          mode: 'cofund',
          feeAtoms: BigInt.from(2500),
          maxFeeAtoms: BigInt.from(5000),
          estimatedCu: BigInt.from(12000),
          xpiDeltaAtoms: BigInt.from(-1002500),
          contractSpendAtoms: BigInt.from(1000000),
          contractContinuationAtoms: BigInt.zero,
          tokenDeltas: [
            RelayTokenDelta(
              tokenId: 'cd' * 32,
              deltaAtoms: BigInt.from(500),
            ),
          ],
          vmValidated: true,
          originAttestation: const DomainAttestedOrigin(
            origin: 'https://app.padmaswap.com',
            keyId: 'k1',
          ),
          sasDisplay: established!.session.sasDisplay,
          displayName: 'PadmaSwap',
          memo: 'Fill order #42',
        );

        bool? decision;
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: RelayContractCallApprovalSheet(
                session: established.session,
                summary: summary,
                onDecision: (approved) => decision = approved,
              ),
            ),
          ),
        );

        expect(
          find.byKey(const ValueKey('relay-contract-validated-badge')),
          findsOneWidget,
        );
        expect(
          find.byKey(const ValueKey('relay-contract-net-xpi')),
          findsOneWidget,
        );
        expect(find.text('-1.0025 XPI'), findsOneWidget);
        expect(find.text('+500 units'), findsOneWidget);
        expect(find.text('Note from the site: Fill order #42'), findsOneWidget);
        expect(find.text('LimitOrder.fill()'), findsNothing);
        await tester.tap(find.text('Details'));
        await tester.pumpAndSettle();
        expect(find.text('LimitOrder.fill()'), findsOneWidget);

        await tester.tap(find.byKey(const ValueKey('relay-contract-approve')));
        await tester.pump();
        expect(decision, isTrue);

        await tester.runAsync(() async {
          await established.dapp.close();
          await manager.revokeAll();
        });
      },
    );
  });
}
