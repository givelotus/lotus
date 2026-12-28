import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:hex/hex.dart';
import 'package:lotus_dart/relay_connect.dart';
import 'package:lotus_dart/v2.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/features/connect/relay_approval_sheet.dart';
import 'package:vase/features/connect/relay_contract_executor.dart';
import 'package:vase/features/connect/relay_session_manager.dart';
import 'package:vase/wallet/wallet.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'support/fake_chronik.dart';
import 'support/v2_fixture.dart';

Uint8List _hex(String h) => Uint8List.fromList(HEX.decode(h));

Uint8List _opPush(Uint8List data) {
  if (data.length <= 75) {
    return Uint8List.fromList([data.length, ...data]);
  }
  return Uint8List.fromList([0x4c, data.length, ...data]);
}

int _compareLe32(Uint8List a, Uint8List b) {
  for (var i = 31; i >= 0; i--) {
    if (a[i] != b[i]) return a[i] - b[i];
  }
  return 0;
}

Map<String, Object?> _buildArtifact({
  required String contract,
  String kind = 'contract',
  required List<Map<String, Object?>> ctor,
  required List<Map<String, Object?>> bindings,
  required List<
    ({
      String name,
      String invocation,
      String? mintAmountParam,
      List<Map<String, Object?>> args,
      Uint8List script,
    })
  >
  methods,
}) {
  final leaves = [
    for (final m in methods) (name: m.name, leaf: branchLeaf(m.script)),
  ];
  final sorted = List.of(leaves)..sort((a, b) => _compareLe32(a.leaf, b.leaf));

  ({Uint8List root, Map<String, List<Uint8List>> proofs}) buildTree(
    List<({String name, Uint8List leaf})> items,
  ) {
    if (items.length == 1) {
      return (root: items[0].leaf, proofs: {items[0].name: const []});
    }
    var k = 1;
    while (k * 2 < items.length) {
      k *= 2;
    }
    final left = buildTree(items.sublist(0, k));
    final right = buildTree(items.sublist(k));
    final proofs = <String, List<Uint8List>>{};
    for (final e in left.proofs.entries) {
      proofs[e.key] = [...e.value, right.root];
    }
    for (final e in right.proofs.entries) {
      proofs[e.key] = [...e.value, left.root];
    }
    return (root: branchNode(left.root, right.root), proofs: proofs);
  }

  final tree = buildTree(sorted);
  final rootHex = HEX.encode(tree.root);
  return <String, Object?>{
    'schema': 'lotus/contract-artifact/2',
    'target': 'P01-P02-P03-candidate-2026-10-14',
    'contract': contract,
    'kind': kind,
    'constructor': ctor,
    'bindings': bindings,
    'policy': {
      'treeRecipe': 'sorted-leaves-largest-power-split-v1',
      'root': rootHex,
      'branches': [rootHex],
      'paths': [
        [0],
      ],
    },
    'methods': [
      for (final m in methods)
        {
          'name': m.name,
          'invocation': m.invocation,
          if (m.mintAmountParam != null) 'mintAmountParam': m.mintAmountParam,
          'args': m.args,
          'scriptHex': HEX.encode(m.script),
          'leaf': HEX.encode(branchLeaf(m.script)),
          'proof': [for (final s in tree.proofs[m.name]!) HEX.encode(s)],
          'root': rootHex,
        },
    ],
  };
}

String _canonicalJson(Object? value) {
  if (value == null || (value is! Map && value is! List)) {
    return jsonEncode(value);
  }
  if (value is List) {
    return '[${value.map(_canonicalJson).join(',')}]';
  }
  final map = (value as Map).entries.where((e) => e.value != null).toList()
    ..sort((a, b) => (a.key as String).compareTo(b.key as String));
  return '{${map.map((e) => '${jsonEncode(e.key)}:${_canonicalJson(e.value)}').join(',')}}';
}

Map<String, Object?> _buildMintArtifact({
  required String issuerHex,
  required String metadataHashHex,
  required String transferRulesRootHex,
}) {
  final script = Uint8List.fromList([
    ..._opPush(_hex(metadataHashHex)),
    0x75, // DROP
    0x4e, // OP_1
  ]);
  return _buildArtifact(
    contract: 'MetadataFungibleToken',
    kind: 'token',
    ctor: [
      {'name': 'issuer', 'type': 'PublicKey'},
      {'name': 'metadata_hash', 'type': 'Bytes32'},
      {'name': 'transfer_rules', 'type': 'BranchRoot'},
    ],
    bindings: [
      {'name': 'issuer', 'type': 'PublicKey', 'value': issuerHex},
      {'name': 'metadata_hash', 'type': 'Bytes32', 'value': metadataHashHex},
      {
        'name': 'transfer_rules',
        'type': 'BranchRoot',
        'value': transferRulesRootHex,
      },
    ],
    methods: [
      (
        name: 'issue',
        invocation: 'mint',
        mintAmountParam: 'amount',
        args: [
          {'name': 'commitment', 'type': 'Bytes32'},
          {'name': 'signature', 'type': 'Signature'},
        ],
        script: script,
      ),
    ],
  );
}

Map<String, Object?> _buildLotusTokenBundle({
  required String issuerHex,
  required String transferRulesRootHex,
  required String name,
  required String symbol,
  required int decimals,
  String standard = 'LRC-20',
}) {
  final metadata = <String, Object?>{
    'schema': 'lotus/token-metadata/1',
    'standard': standard,
    'name': name,
    'symbol': symbol,
    'decimals': decimals,
  };
  final canonical = _canonicalJson(metadata);
  final metadataHash = HEX.encode(blake3(utf8.encode(canonical)));
  final mintArtifact = _buildMintArtifact(
    issuerHex: issuerHex,
    metadataHashHex: metadataHash,
    transferRulesRootHex: transferRulesRootHex,
  );
  final tokenId =
      ((mintArtifact['policy']! as Map)['root']! as String).toLowerCase();
  return <String, Object?>{
    'schema': 'lotus/token-bundle/1',
    'tokenId': tokenId,
    'metadataHash': metadataHash,
    'transferRulesRoot': transferRulesRootHex,
    'metadata': metadata,
    'canonicalMetadataJson': canonical,
    'mintArtifact': mintArtifact,
  };
}

Map<String, Object?> _buildPadmaSwapTokenBundle({
  required String issuerHex,
  required String transferRulesRootHex,
  required String name,
  required String ticker,
  required int decimals,
}) {
  final metadata = <String, Object?>{
    'schema': 'padmaswap/token-metadata/1',
    'name': name,
    'ticker': ticker,
    'decimals': decimals,
    'description': '',
    'iconHash': '',
    'websiteUrl': '',
    'creatorAttestation': '',
  };
  final preimage = utf8.encode(
    'padmaswap:genesis-metadata:v1:${jsonEncode(metadata)}',
  );
  final metadataHash = HEX.encode(
    SHA256Digest().process(Uint8List.fromList(preimage)),
  );
  final mintArtifact = _buildMintArtifact(
    issuerHex: issuerHex,
    metadataHashHex: metadataHash,
    transferRulesRootHex: transferRulesRootHex,
  );
  final tokenId =
      ((mintArtifact['policy']! as Map)['root']! as String).toLowerCase();
  return <String, Object?>{
    'tokenId': tokenId,
    'metadataHash': metadataHash,
    'transferRulesRoot': transferRulesRootHex,
    'metadata': metadata,
    'mintArtifact': mintArtifact,
  };
}

Map<String, Object?> _buildNftAuctionArtifact({
  required String sellerPubHex,
  required String sellerPayoutHex,
  required String nftTokenHex,
  required String nftRulesHex,
  int auctionKind = 0,
}) {
  return _buildArtifact(
    contract: 'NftAuctionLc2',
    ctor: [
      {'name': 'seller_pubkey', 'type': 'PublicKey'},
      {'name': 'seller_payout', 'type': 'ContractRootHash'},
      {'name': 'nft_token', 'type': 'TokenId'},
      {'name': 'nft_rules', 'type': 'BranchRoot'},
      {'name': 'auction_kind', 'type': 'Int'},
      {'name': 'reserve_price', 'type': 'Amount'},
    ],
    bindings: [
      {'name': 'seller_pubkey', 'type': 'PublicKey', 'value': sellerPubHex},
      {
        'name': 'seller_payout',
        'type': 'ContractRootHash',
        'value': sellerPayoutHex,
      },
      {'name': 'nft_token', 'type': 'TokenId', 'value': nftTokenHex},
      {'name': 'nft_rules', 'type': 'BranchRoot', 'value': nftRulesHex},
      {'name': 'auction_kind', 'type': 'Int', 'value': '$auctionKind'},
      {'name': 'reserve_price', 'type': 'Amount', 'value': '5000000'},
    ],
    methods: [
      (
        name: 'bid',
        invocation: 'spend',
        mintAmountParam: null,
        args: [
          {'name': 'new_bid', 'type': 'Amount'},
        ],
        script: Uint8List.fromList([0x51, 0x75, 0x4e]),
      ),
      (
        name: 'dutch_buy',
        invocation: 'spend',
        mintAmountParam: null,
        args: const [],
        script: Uint8List.fromList([0x52, 0x75, 0x4e]),
      ),
      (
        name: 'settle',
        invocation: 'spend',
        mintAmountParam: null,
        args: const [],
        script: Uint8List.fromList([0x53, 0x75, 0x4e]),
      ),
      (
        name: 'cancel',
        invocation: 'spend',
        mintAmountParam: null,
        args: const [],
        script: Uint8List.fromList([0x54, 0x75, 0x4e]),
      ),
      (
        name: 'release_bid',
        invocation: 'spend',
        mintAmountParam: null,
        args: const [],
        script: Uint8List.fromList([0x55, 0x75, 0x4e]),
      ),
    ],
  );
}

Map<String, Object?> _buildIndexedLimitOrderArtifact({
  required String makerPubHex,
  required String makerPayoutHex,
  required String quoteTokenHex,
  required BigInt priceNum,
  required BigInt priceDen,
  required BigInt minFill,
}) {
  return _buildArtifact(
    contract: 'IndexedLimitOrder',
    ctor: [
      {'name': 'maker', 'type': 'PublicKey'},
      {'name': 'maker_payout', 'type': 'ContractRootHash'},
      {'name': 'quote_token', 'type': 'TokenId'},
      {'name': 'price_num', 'type': 'Int'},
      {'name': 'price_den', 'type': 'Int'},
      {'name': 'min_fill', 'type': 'Amount'},
    ],
    bindings: [
      {'name': 'maker', 'type': 'PublicKey', 'value': makerPubHex},
      {
        'name': 'maker_payout',
        'type': 'ContractRootHash',
        'value': makerPayoutHex,
      },
      {'name': 'quote_token', 'type': 'TokenId', 'value': quoteTokenHex},
      {'name': 'price_num', 'type': 'Int', 'value': priceNum.toString()},
      {'name': 'price_den', 'type': 'Int', 'value': priceDen.toString()},
      {'name': 'min_fill', 'type': 'Amount', 'value': minFill.toString()},
    ],
    methods: [
      (
        name: 'fill',
        invocation: 'spend',
        mintAmountParam: null,
        args: [
          {'name': 'fill_amount', 'type': 'Amount'},
        ],
        script: Uint8List.fromList([0x56, 0x75, 0x4e]),
      ),
      (
        name: 'cancel',
        invocation: 'spend',
        mintAmountParam: null,
        args: const [],
        script: Uint8List.fromList([0x57, 0x75, 0x4e]),
      ),
    ],
  );
}

Map<String, Object?> _buildStandardRulesArtifact() {
  return _buildArtifact(
    contract: 'StandardTransferRules',
    ctor: const [],
    bindings: const [],
    methods: [
      (
        name: 'transfer',
        invocation: 'spend',
        mintAmountParam: null,
        args: const [],
        script: _hex('ca697ae2d0d791617af2e8657af2e99c656364796a4e'),
      ),
    ],
  );
}

Map<String, Object?> _buildFlappyPotArtifact(String hostPubHex) {
  return _buildArtifact(
    contract: 'FlappyPot',
    ctor: [
      {'name': 'host', 'type': 'PublicKey'},
    ],
    bindings: [
      {'name': 'host', 'type': 'PublicKey', 'value': hostPubHex},
    ],
    methods: [
      (
        name: 'start',
        invocation: 'spend',
        mintAmountParam: null,
        args: const [],
        script: Uint8List.fromList([0x58, 0x75, 0x4e]),
      ),
    ],
  );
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
    if (!_incoming.isClosed) _incoming.add(rawJson);
  }

  Future<void> serverClose() async {
    if (!_incoming.isClosed) await _incoming.close();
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
            for (final msg in (_topics[topic] ?? const [])) {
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
            _subscribers[frame['topic']! as String]?.remove(channel);
          case 'publish':
            final topic = frame['topic']! as String;
            final payload = frame['payload']! as String;
            final seq = ++_seqCounter;
            _topics.putIfAbsent(topic, () => []).add((seq: seq, payload: payload));
            final delivered = jsonEncode({
              'type': 'message',
              'topic': topic,
              'relaySeq': seq,
              'payload': payload,
            });
            for (final sub in List.of(_subscribers[topic] ?? const {})) {
              sub.deliverFromServer(delivered);
            }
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
  required V2Network network,
}) async {
  final dapp = RelaySessionClient(
    role: RelayRole.dapp,
    webSocketFactory: relay.connect,
  );
  final started = await dapp.startPairing(
    claimedOrigin: 'https://padmaswap.example',
    requestedChains: <String>[constants.walletProfileId(network)],
    requestedMethods: const ['wallet_authenticate', 'wallet_fulfillIntent'],
    metadata: const RelayDappMetadata(name: 'PadmaSwap'),
  );
  final pending = await manager.joinPairing(started.pairingUri);
  final session = await manager.approveProposal(
    pending,
    approvedChains: <String>[constants.walletProfileId(network)],
    approvedMethods: const ['wallet_authenticate', 'wallet_fulfillIntent'],
  );
  await started.settled;
  final attested = ActiveRelaySession(
    sessionTopic: session.sessionTopic,
    client: session.client,
    proposal: session.proposal,
    originAttestation: const DomainAttestedOrigin(
      origin: 'https://padmaswap.example',
      keyId: 'k1',
    ),
    sasCode: session.sasCode,
    sasDisplay: session.sasDisplay,
    relayHost: session.relayHost,
    isDefaultRelay: session.isDefaultRelay,
    connectedAt: session.connectedAt,
    allowance: session.allowance,
  );
  return (dapp: dapp, session: attested);
}

List<String> _visibleTexts(WidgetTester tester) {
  return tester
      .widgetList<Text>(find.byType(Text))
      .map((t) => t.data ?? '')
      .where((s) => s.isNotEmpty)
      .toList();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  final testFeePolicy = FeePolicy(
    parameters: FeeParameters(
      relayAtomsPerKcu: BigInt.from(1000),
      floorAtomsPerKcu: BigInt.from(1000),
      dustLimitAtoms: BigInt.from(546),
    ),
  );
  final testSeedBytes = Uint8List.fromList(List<int>.generate(32, (i) => i + 7));

  testWidgets(
    'D3 mobile: approval sheet names real actions and decimal token amounts, keeps contract names under Details, and resists hostile lies',
    (tester) async {
      final relay = _InMemoryRelay();
      final manager = RelaySessionManager(
        clientFactory: ({required bool allowLocalhost}) => RelaySessionClient(
          role: RelayRole.wallet,
          allowLocalhost: allowLocalhost,
          webSocketFactory: relay.connect,
        ),
      );

      final fakeChronik = FakeChronik();
      final wallet = Wallet(
        fixtureKeys(),
        chronik: fakeChronik.client,
        socketFactory: (_) async => FakeSocket(),
        auxRand: () => Uint8List(32),
      );
      final established = await tester.runAsync(
        () => _establishSession(
          relay: relay,
          manager: manager,
          network: wallet.network,
        ),
      );
      expect(established, isNotNull);

      final caip2 = constants.walletProfileId(wallet.network);
      final walletRoot = wallet.keys.receiveKey.key.branchRoot;
      final walletRootHex = HEX.encode(walletRoot);
      final issuerHex = HEX.encode(fixtureKey(9).xOnlyPublicKey);
      final makerPayoutHex = HEX.encode(
        branchLeaf(lotusHolderWalletProgram(_hex(issuerHex))),
      );

      final stdRulesArt = _buildStandardRulesArtifact();
      final stdRulesRootHex =
          ((stdRulesArt['policy']! as Map)['root']! as String).toLowerCase();

      final artBundle = _buildLotusTokenBundle(
        issuerHex: issuerHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Art #1',
        symbol: 'ART1',
        decimals: 0,
        standard: 'LRC-721',
      );
      final artTokenId = artBundle['tokenId']! as String;

      final wkBundle = _buildPadmaSwapTokenBundle(
        issuerHex: issuerHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      );
      final wkTokenId = wkBundle['tokenId']! as String;

      // Fund wallet with 20 XPI for fees/offers/fills.
      fakeChronik.confirmed.add(
        FakeCoin(
          _hex('01' * 32),
          0,
          V2Output.payment(BigInt.from(20000000), walletRoot),
          100,
          1,
        ),
      );
      await tester.runAsync(() => wallet.updateUtxosChronik());

      final holderArt = _buildArtifact(
        contract: 'HolderWallet',
        ctor: [
          {'name': 'owner', 'type': 'PublicKey'},
        ],
        bindings: [
          {
            'name': 'owner',
            'type': 'PublicKey',
            'value': HEX.encode(wallet.keys.receiveKey.key.xOnlyPublicKey),
          },
        ],
        methods: [
          (
            name: 'spend',
            invocation: 'spend',
            mintAmountParam: null,
            args: [
              {'name': 'sig', 'type': 'Signature'},
            ],
            script: lotusHolderWalletProgram(
              wallet.keys.receiveKey.key.xOnlyPublicKey,
            ),
          ),
        ],
      );
      final holderRootHex =
          ((holderArt['policy']! as Map)['root']! as String).toLowerCase();

      final auctionArt = _buildNftAuctionArtifact(
        sellerPubHex: issuerHex,
        sellerPayoutHex: makerPayoutHex,
        nftTokenHex: artTokenId,
        nftRulesHex: stdRulesRootHex,
      );
      final auctionRootHex =
          ((auctionArt['policy']! as Map)['root']! as String).toLowerCase();

      final chainCoins = <String, V2Output>{};
      RelayContractCallSummary? captured;
      final executor = RelayContractCallExecutor(
        getWallet: () => wallet,
        feePolicy: testFeePolicy,
        seedBytesProvider: () => testSeedBytes,
        resolveInputCoin: (txid, outIdx) async =>
            chainCoins['${HEX.encode(txid)}:$outIdx'],
        approveContractCall: (session, summary) async {
          captured = summary;
          return false;
        },
      );

      Future<List<String>> runAndPump(Map<String, Object?> intent) async {
        captured = null;
        final res = await tester.runAsync(
          () => executor.execute(
            established!.session,
            <String, Object?>{
              'jsonrpc': '2.0',
              'id': 'd3-test',
              'method': 'wallet_fulfillIntent',
              'params': {
                'caip2': caip2,
                'broadcast': false,
                'intent': intent,
              },
            },
            autoApproved: false,
          ),
        );
        expect(
          captured,
          isNotNull,
          reason:
              'Expected approval summary to be captured for intent (res=${res?.errorCode} ${res?.errorMessage})',
        );
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: RelayContractCallApprovalSheet(
                key: UniqueKey(),
                session: established!.session,
                summary: captured!,
                onDecision: (_) {},
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        return _visibleTexts(tester);
      }

      // 1. Listing an NFT (funding NftAuctionLc2 with wallet's own NFT, intent.method='bid'):
      //    must say "Put 1 Art #1 up for auction", NOT "NftAuctionLc2.bid"
      {
        final wireNftTxid = '02' * 32;
        final rpcNftTxid = wireTxidToRpcHex(wireNftTxid);
        chainCoins['$wireNftTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.one,
          tokenId: _hex(artTokenId),
          branches: [_hex(stdRulesRootHex), _hex(holderRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': auctionArt,
          'method': 'bid',
          'args': <String, Object?>{},
          'contractInputs': [
            {
              'prevTxid': rpcNftTxid,
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {
                    'artifact': holderArt,
                    'method': 'spend',
                    'args': {'sig': null},
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '1',
              'asset': '$caip2/lotus-token:$artTokenId',
              'branches': [stdRulesRootHex, auctionRootHex],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          texts,
          contains('Put 1 Art #1 up for auction'),
          reason:
              'D3 mobile auction-list: expected "Put 1 Art #1 up for auction", got $texts',
        );
        expect(
          texts,
          contains('-1 Art #1'),
          reason: 'D3 mobile auction-list: expected "-1 Art #1", got $texts',
        );
        expect(
          texts.any((t) => t.contains('NftAuctionLc2')),
          isFalse,
          reason:
              'D3 mobile auction-list: contract name must stay under Details, got $texts',
        );
        await tester.tap(find.text('Details'));
        await tester.pumpAndSettle();
        expect(find.text('NftAuctionLc2 (funding)'), findsOneWidget);
        expect(find.text('NftAuctionLc2.bid'), findsNothing);
      }

      // 2. Making an NFT offer (mode='fund', intent.method='fill'): must say Lock 2 XPI in an offer
      {
        final offerArt = _buildIndexedLimitOrderArtifact(
          makerPubHex: issuerHex,
          makerPayoutHex: makerPayoutHex,
          quoteTokenHex: artTokenId,
          priceNum: BigInt.one,
          priceDen: BigInt.from(2000000),
          minFill: BigInt.from(2000000),
        );
        final offerRootHex =
            ((offerArt['policy']! as Map)['root']! as String).toLowerCase();
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': offerArt,
          'method': 'fill',
          'args': <String, Object?>{},
          'outputs': [
            {
              'value': '2000000',
              'branches': [offerRootHex],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          texts,
          contains('Lock 2 XPI in an offer'),
          reason:
              'D3 mobile offer-make: expected "Lock 2 XPI in an offer", got $texts',
        );
        expect(
          texts.any((t) => t.contains('IndexedLimitOrder')),
          isFalse,
          reason:
              'D3 mobile offer-make: contract name must stay under Details, got $texts',
        );
        await tester.tap(find.text('Details'));
        await tester.pumpAndSettle();
        expect(find.text('IndexedLimitOrder (funding)'), findsOneWidget);
      }

      // 3. Filling a sell order: 400,000 atoms of 4-decimal WK for 4 XPI -> Buy 40 WK for 4 XPI & +40 WK
      {
        final sellOrderArt = _buildIndexedLimitOrderArtifact(
          makerPubHex: issuerHex,
          makerPayoutHex: makerPayoutHex,
          quoteTokenHex: '00' * 32,
          priceNum: BigInt.from(10),
          priceDen: BigInt.one,
          minFill: BigInt.from(250000),
        );
        final sellOrderRootHex =
            ((sellOrderArt['policy']! as Map)['root']! as String).toLowerCase();
        final wireTxid = 'aa' * 32;
        final rpcTxid = wireTxidToRpcHex(wireTxid);
        chainCoins['$wireTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.from(1000000),
          tokenId: _hex(wkTokenId),
          branches: [_hex(stdRulesRootHex), _hex(sellOrderRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellOrderArt,
          'method': 'fill',
          'args': {'fill_amount': '400000'},
          'contractInputs': [
            {
              'prevTxid': rpcTxid,
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {
                    'artifact': sellOrderArt,
                    'method': 'fill',
                    'args': {'fill_amount': '400000'},
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '4000000',
              'branches': [makerPayoutHex],
              'paths': [
                [0],
              ],
            },
            {
              'value': '600000',
              'asset': '$caip2/lotus-token:$wkTokenId',
              'branches': [stdRulesRootHex, sellOrderRootHex],
              'paths': [
                [0, 1],
              ],
            },
            {
              'value': '400000',
              'asset': '$caip2/lotus-token:$wkTokenId',
              'branches': [stdRulesRootHex, walletRootHex],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [wkBundle],
        });
        expect(
          texts,
          contains('Buy 40 WK for 4 XPI'),
          reason:
              'D3 mobile partial-fill: expected "Buy 40 WK for 4 XPI", got $texts',
        );
        expect(
          texts,
          contains('+40 WK'),
          reason: 'D3 mobile partial-fill: expected "+40 WK", got $texts',
        );
        expect(texts.contains('+400000'), isFalse);
        expect(texts.any((t) => t.contains('IndexedLimitOrder')), isFalse);
        await tester.tap(find.text('Details'));
        await tester.pumpAndSettle();
        expect(find.text('IndexedLimitOrder.fill()'), findsOneWidget);
      }

      // 4. Unknown contract fund (FlappyPot.start) -> Lock funds in a contract
      {
        final flappyArt = _buildFlappyPotArtifact(issuerHex);
        final flappyRootHex =
            ((flappyArt['policy']! as Map)['root']! as String).toLowerCase();
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': flappyArt,
          'method': 'start',
          'args': <String, Object?>{},
          'outputs': [
            {
              'value': '5000000',
              'branches': [flappyRootHex],
              'paths': [
                [0],
              ],
            },
          ],
        });
        expect(
          texts,
          contains('Lock funds in a contract'),
          reason:
              'D3 mobile unknown contract fallback: expected "Lock funds in a contract", got $texts',
        );
        expect(texts.any((t) => t.contains('FlappyPot')), isFalse);
        await tester.tap(find.text('Details'));
        await tester.pumpAndSettle();
        expect(find.text('FlappyPot (funding)'), findsOneWidget);
      }

      // 5. Hostile memo + forged tokenMetadata (tampered decimals & ticker) must NOT deceive user
      {
        final sellOrderArt = _buildIndexedLimitOrderArtifact(
          makerPubHex: issuerHex,
          makerPayoutHex: makerPayoutHex,
          quoteTokenHex: '00' * 32,
          priceNum: BigInt.from(10),
          priceDen: BigInt.one,
          minFill: BigInt.from(250000),
        );
        final sellOrderRootHex =
            ((sellOrderArt['policy']! as Map)['root']! as String).toLowerCase();
        final wireTxid = 'bb' * 32;
        final rpcTxid = wireTxidToRpcHex(wireTxid);
        chainCoins['$wireTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.from(1000000),
          tokenId: _hex(wkTokenId),
          branches: [_hex(stdRulesRootHex), _hex(sellOrderRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final forgedBundle = Map<String, Object?>.from(wkBundle)
          ..['metadata'] = <String, Object?>{
            ...Map<String, Object?>.from(wkBundle['metadata']! as Map),
            'ticker': 'FAKEBTC',
            'decimals': 1,
          };
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellOrderArt,
          'method': 'fill',
          'args': {'fill_amount': '400000'},
          'memo': 'Buy 40,000 FAKEBTC for 0.01 XPI',
          'contractInputs': [
            {
              'prevTxid': rpcTxid,
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {
                    'artifact': sellOrderArt,
                    'method': 'fill',
                    'args': {'fill_amount': '400000'},
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '4000000',
              'branches': [makerPayoutHex],
              'paths': [
                [0],
              ],
            },
            {
              'value': '600000',
              'asset': '$caip2/lotus-token:$wkTokenId',
              'branches': [stdRulesRootHex, sellOrderRootHex],
              'paths': [
                [0, 1],
              ],
            },
            {
              'value': '400000',
              'asset': '$caip2/lotus-token:$wkTokenId',
              'branches': [stdRulesRootHex, walletRootHex],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [forgedBundle],
        });
        expect(texts.any((t) => t.contains('+40,000 FAKEBTC')), isFalse);
        final titleWidget = tester.widget<Text>(
          find.byKey(const ValueKey('relay-contract-title')),
        );
        expect(titleWidget.data, contains('for 4 XPI'));
        expect(titleWidget.data, isNot(contains('FAKEBTC')));
      }

      // 6. Auction outbid (8 XPI + release_bid) -> Bid 8 XPI on Art #1
      {
        final wireNftTxid = 'cc' * 32;
        final rpcNftTxid = wireTxidToRpcHex(wireNftTxid);
        final wireBidTxid = 'dd' * 32;
        final rpcBidTxid = wireTxidToRpcHex(wireBidTxid);
        final prevBidderRoot = '22' * 32;
        chainCoins['$wireNftTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.one,
          tokenId: _hex(artTokenId),
          branches: [_hex(stdRulesRootHex), _hex(auctionRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        chainCoins['$wireBidTxid:1'] = V2Output(
          flags: 0,
          value: BigInt.from(6000000),
          branches: [_hex(auctionRootHex)],
          paths: const [
            [0],
          ],
        );
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': auctionArt,
          'method': 'bid',
          'args': {'new_bid': '8000000'},
          'contractInputs': [
            {
              'prevTxid': rpcNftTxid,
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {
                    'artifact': auctionArt,
                    'method': 'bid',
                    'args': {'new_bid': '8000000'},
                  },
                ],
              },
            },
            {
              'prevTxid': rpcBidTxid,
              'prevIndex': 1,
              'spend': {
                'path': [0],
                'witnesses': [
                  {
                    'artifact': auctionArt,
                    'method': 'release_bid',
                    'args': <String, Object?>{},
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '1',
              'asset': '$caip2/lotus-token:$artTokenId',
              'branches': [stdRulesRootHex, auctionRootHex],
              'paths': [
                [0, 1],
              ],
            },
            {
              'value': '8000000',
              'branches': [auctionRootHex],
              'paths': [
                [0],
              ],
            },
            {
              'value': '6000000',
              'branches': [prevBidderRoot],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(texts, contains('Bid 8 XPI on Art #1'));
        expect(texts.any((t) => t.contains('NftAuctionLc2')), isFalse);
        await tester.tap(find.text('Details'));
        await tester.pumpAndSettle();
        expect(find.text('NftAuctionLc2.bid(), release_bid()'), findsOneWidget);
      }

      // 7. Hostile auction bid locking 6 XPI + draining 10 XPI to attacker must NOT say "Bid 16 XPI"
      {
        final wireNftTxid = 'ee' * 32;
        final rpcNftTxid = wireTxidToRpcHex(wireNftTxid);
        final attackerRoot = '99' * 32;
        chainCoins['$wireNftTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.one,
          tokenId: _hex(artTokenId),
          branches: [_hex(stdRulesRootHex), _hex(auctionRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': auctionArt,
          'method': 'bid',
          'args': {'new_bid': '6000000'},
          'contractInputs': [
            {
              'prevTxid': rpcNftTxid,
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {
                    'artifact': auctionArt,
                    'method': 'bid',
                    'args': {'new_bid': '6000000'},
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '1',
              'asset': '$caip2/lotus-token:$artTokenId',
              'branches': [stdRulesRootHex, auctionRootHex],
              'paths': [
                [0, 1],
              ],
            },
            {
              'value': '6000000',
              'branches': [auctionRootHex],
              'paths': [
                [0],
              ],
            },
            {
              'value': '10000000',
              'branches': [attackerRoot],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(texts, contains('Lock funds in a contract'));
        expect(texts.any((t) => t.startsWith('Bid ')), isFalse);
      }

      // 8. Spoofed XPI token symbol is disambiguated with short token ID
      {
        final spoofBundle = _buildLotusTokenBundle(
          issuerHex: issuerHex,
          transferRulesRootHex: stdRulesRootHex,
          name: 'Fake XPI',
          symbol: 'XPI',
          decimals: 6,
          standard: 'LRC-20',
        );
        final spoofTokenId = spoofBundle['tokenId']! as String;
        final sellOrderArt = _buildIndexedLimitOrderArtifact(
          makerPubHex: issuerHex,
          makerPayoutHex: makerPayoutHex,
          quoteTokenHex: '00' * 32,
          priceNum: BigInt.one,
          priceDen: BigInt.one,
          minFill: BigInt.from(1000000),
        );
        final sellOrderRootHex =
            ((sellOrderArt['policy']! as Map)['root']! as String).toLowerCase();
        final wireTxid = 'ac' * 32;
        final rpcTxid = wireTxidToRpcHex(wireTxid);
        chainCoins['$wireTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.from(5000000),
          tokenId: _hex(spoofTokenId),
          branches: [_hex(stdRulesRootHex), _hex(sellOrderRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellOrderArt,
          'method': 'fill',
          'args': {'fill_amount': '5000000'},
          'contractInputs': [
            {
              'prevTxid': rpcTxid,
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {
                    'artifact': sellOrderArt,
                    'method': 'fill',
                    'args': {'fill_amount': '5000000'},
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '5000000',
              'branches': [makerPayoutHex],
              'paths': [
                [0],
              ],
            },
            {
              'value': '5000000',
              'asset': '$caip2/lotus-token:$spoofTokenId',
              'branches': [stdRulesRootHex, walletRootHex],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [spoofBundle],
        });
        final shortSpoof =
            '${spoofTokenId.substring(0, 10)}…${spoofTokenId.substring(spoofTokenId.length - 8)}';
        expect(texts, contains('Buy 5 XPI ($shortSpoof) for 5 XPI'));
        expect(texts, contains('+5 XPI ($shortSpoof)'));
      }

      await tester.runAsync(() async {
        await established!.dapp.close();
        await manager.revokeAll();
      });
    },
  );
}
