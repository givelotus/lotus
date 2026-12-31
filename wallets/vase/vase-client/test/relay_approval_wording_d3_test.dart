import 'dart:async';
import 'dart:convert';
import 'dart:io';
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

final Map<String, Map<String, dynamic>> _templatesById = () {
  final file = File(
    '../../../sdk/typescript/browser-connect/vectors/contract-approval-templates.json',
  );
  final doc = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
  return <String, Map<String, dynamic>>{
    for (final entry in (doc['templates'] as List<dynamic>))
      (entry as Map<String, dynamic>)['id'] as String: entry,
  };
}();

Uint8List _spliceTemplateMethod(
  Map<String, dynamic> methodSpec,
  Map<String, Object?> bindings,
) {
  final raw = _hex(methodSpec['scriptHex'] as String);
  final slots = (methodSpec['templateSlots'] as List<dynamic>)
      .cast<Map<String, dynamic>>();
  final out = BytesBuilder(copy: false);
  var cursor = 0;
  for (final slot in slots) {
    final start = slot['byteStart'] as int;
    final end = slot['byteEnd'] as int;
    final name = slot['name'] as String;
    final type = slot['type'] as String;
    out.add(raw.sublist(cursor, start));
    final encoded = encodeLotusArg(type, bindings[name]);
    out.add(_opPush(encoded));
    cursor = end;
  }
  out.add(raw.sublist(cursor));
  return out.toBytes();
}

Map<String, Object?> _instantiateRealTemplate({
  required String templateId,
  required Map<String, Object?> bindings,
  required Map<String, List<Map<String, Object?>>> methodArgsByName,
}) {
  final tpl = _templatesById[templateId]!;
  final ctor = (tpl['constructor'] as List<dynamic>)
      .map((c) => Map<String, Object?>.from(c as Map))
      .toList();
  final bindingList = [
    for (final c in ctor)
      <String, Object?>{
        'name': c['name'],
        'type': c['type'],
        'value': bindings[c['name']] is BigInt
            ? (bindings[c['name']] as BigInt).toString()
            : bindings[c['name']],
      },
  ];
  final methods = [
    for (final rawM in (tpl['methods'] as List<dynamic>))
      () {
        final m = rawM as Map<String, dynamic>;
        final name = m['name'] as String;
        return (
          name: name,
          invocation: 'spend',
          mintAmountParam: null,
          args: methodArgsByName[name] ?? const <Map<String, Object?>>[],
          script: _spliceTemplateMethod(m, bindings),
        );
      }(),
  ];
  return _buildArtifact(
    contract: tpl['contract'] as String,
    ctor: ctor,
    bindings: bindingList,
    methods: methods,
  );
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

Uint8List _auctionStateHash(BigInt bidAtoms, String bidderRootHex) {
  final tag = utf8.encode('Lotus/contractstate');
  final bidBytes = encodeLotusInt128(bidAtoms);
  final rootBytes = _hex(bidderRootHex);
  return blake3(<int>[
    ...tag,
    0,
    2,
    bidBytes.length,
    ...bidBytes,
    rootBytes.length,
    ...rootBytes,
  ]);
}

Map<String, Object?> _buildMintArtifact({
  required String issuerHex,
  required String metadataHashHex,
  required String transferRulesRootHex,
}) {
  // The compiled script of std MetadataFungibleToken.
  final script = _hex(
    '4e7d20${issuerHex}bc4f7d20${metadataHashHex}92ca697ae2f291617a20'
    '${transferRulesRootHex}e8657a20$transferRulesRootHex'
    'e99c656364796a7979794e',
  );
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
  final tokenId = ((mintArtifact['policy']! as Map)['root']! as String)
      .toLowerCase();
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
  final tokenId = ((mintArtifact['policy']! as Map)['root']! as String)
      .toLowerCase();
  return <String, Object?>{
    'tokenId': tokenId,
    'metadataHash': metadataHash,
    'transferRulesRoot': transferRulesRootHex,
    'metadata': metadata,
    'mintArtifact': mintArtifact,
  };
}

Map<String, Object?> _buildRealNftAuctionArtifact({
  required String sellerPubHex,
  required String sellerPayoutHex,
  required String nftTokenHex,
  required String nftRulesHex,
  int auctionKind = 0,
}) {
  return _instantiateRealTemplate(
    templateId: 'nft-auction-lc2-v1',
    bindings: <String, Object?>{
      'seller_pubkey': sellerPubHex,
      'seller_payout': sellerPayoutHex,
      'nft_token': nftTokenHex,
      'nft_rules': nftRulesHex,
      'auction_kind': BigInt.from(auctionKind),
      'start_price': BigInt.from(5000000),
      'reserve_price': BigInt.from(5000000),
      'min_increment': BigInt.from(1000000),
      'start_time': BigInt.from(1700000000),
      'end_time': BigInt.from(1700086400),
      'settle_delay': BigInt.one,
    },
    methodArgsByName: const {
      'bid': [
        {'name': 'prev_bid', 'type': 'Amount'},
        {'name': 'prev_bidder', 'type': 'ContractRootHash'},
        {'name': 'new_bid', 'type': 'Amount'},
        {'name': 'new_bidder', 'type': 'ContractRootHash'},
      ],
      'dutch_buy': [
        {'name': 'current_time', 'type': 'Int'},
        {'name': 'buyer', 'type': 'ContractRootHash'},
      ],
      'settle': [
        {'name': 'highest_bid', 'type': 'Amount'},
        {'name': 'highest_bidder', 'type': 'ContractRootHash'},
      ],
      'cancel': [
        {'name': 'seller_sig', 'type': 'Signature'},
      ],
      'release_bid': [],
    },
  );
}

Map<String, Object?> _buildPlaceholderNftAuctionArtifact({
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

Map<String, Object?> _buildRealIndexedLimitOrderArtifact({
  required String makerPubHex,
  required String makerPayoutHex,
  required String quoteTokenHex,
  required String quoteRulesHex,
  required BigInt priceNum,
  required BigInt priceDen,
  required BigInt minFill,
}) {
  return _instantiateRealTemplate(
    templateId: 'indexed-limit-order-v1',
    bindings: <String, Object?>{
      'maker': makerPubHex,
      'maker_payout': makerPayoutHex,
      'quote_token': quoteTokenHex,
      'quote_rules': quoteRulesHex,
      'price_num': priceNum,
      'price_den': priceDen,
      'min_fill': minFill,
    },
    methodArgsByName: const {
      'fill': [
        {'name': 'fill_amount', 'type': 'Amount'},
        {'name': 'payout_idx', 'type': 'Int'},
        {'name': 'remainder_idx', 'type': 'Int'},
      ],
      'cancel': [
        {'name': 'maker_sig', 'type': 'Signature'},
      ],
    },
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
  final testSeedBytes = Uint8List.fromList(
    List<int>.generate(32, (i) => i + 7),
  );
  final originIdentity = deriveSlip13AuthKey(
    testSeedBytes,
    'https://padmaswap.example',
    index: 0,
  );
  final originPubHex = originIdentity.pubkeyHex.toLowerCase();
  final originHolderRootHex = HEX
      .encode(branchLeaf(lotusHolderWalletProgram(originIdentity.pubkeyBytes)))
      .toLowerCase();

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
      final counterpartyHex = HEX.encode(fixtureKey(9).xOnlyPublicKey);
      final counterpartyPayoutHex = HEX.encode(
        branchLeaf(lotusHolderWalletProgram(_hex(counterpartyHex))),
      );

      final stdRulesArt = _buildStandardRulesArtifact();
      final stdRulesRootHex =
          ((stdRulesArt['policy']! as Map)['root']! as String).toLowerCase();

      final artBundle = _buildLotusTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Art #1',
        symbol: 'ART1',
        decimals: 0,
        standard: 'LRC-721',
      );
      final artTokenId = artBundle['tokenId']! as String;

      final wkBundle = _buildPadmaSwapTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      );
      final wkTokenId = wkBundle['tokenId']! as String;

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
      final holderRootHex = ((holderArt['policy']! as Map)['root']! as String)
          .toLowerCase();

      // Honest wallet-controlled auction for listing (wallet's verified SLIP-13 identity).
      final ownAuctionArt = _buildRealNftAuctionArtifact(
        sellerPubHex: originPubHex,
        sellerPayoutHex: originHolderRootHex,
        nftTokenHex: artTokenId,
        nftRulesHex: stdRulesRootHex,
      );
      final ownAuctionRootHex =
          ((ownAuctionArt['policy']! as Map)['root']! as String).toLowerCase();

      // Counterparty auction for bidding.
      final sellerAuctionArt = _buildRealNftAuctionArtifact(
        sellerPubHex: counterpartyHex,
        sellerPayoutHex: counterpartyPayoutHex,
        nftTokenHex: artTokenId,
        nftRulesHex: stdRulesRootHex,
      );
      final sellerAuctionRootHex =
          ((sellerAuctionArt['policy']! as Map)['root']! as String)
              .toLowerCase();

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
          () => executor.execute(established!.session, <String, Object?>{
            'jsonrpc': '2.0',
            'id': 'd3-test',
            'method': 'wallet_fulfillIntent',
            'params': {'caip2': caip2, 'broadcast': false, 'intent': intent},
          }, autoApproved: false),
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

      // 1. Listing an NFT (funding real NftAuctionLc2 owned by this wallet, intent.method='bid')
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
          'artifact': ownAuctionArt,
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
              'branches': [stdRulesRootHex, ownAuctionRootHex],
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

      // 2. Making an NFT offer (real IndexedLimitOrder owned by this wallet)
      {
        final offerArt = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: originPubHex,
          makerPayoutHex: originHolderRootHex,
          quoteTokenHex: artTokenId,
          quoteRulesHex: stdRulesRootHex,
          priceNum: BigInt.one,
          priceDen: BigInt.from(2000000),
          minFill: BigInt.from(2000000),
        );
        final offerRootHex = ((offerArt['policy']! as Map)['root']! as String)
            .toLowerCase();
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

      // 3. Filling a counterparty sell order: 400,000 atoms of 4-decimal WK for 4 XPI
      {
        final sellOrderArt = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: counterpartyHex,
          makerPayoutHex: counterpartyPayoutHex,
          quoteTokenHex: '00' * 32,
          quoteRulesHex: '00' * 32,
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
        final fillArgs = {
          'fill_amount': '400000',
          'payout_idx': '0',
          'remainder_idx': '1',
        };
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellOrderArt,
          'method': 'fill',
          'args': fillArgs,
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
                    'args': fillArgs,
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '4000000',
              'branches': [counterpartyPayoutHex],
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
        final flappyArt = _buildFlappyPotArtifact(counterpartyHex);
        final flappyRootHex = ((flappyArt['policy']! as Map)['root']! as String)
            .toLowerCase();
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
        final sellOrderArt = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: counterpartyHex,
          makerPayoutHex: counterpartyPayoutHex,
          quoteTokenHex: '00' * 32,
          quoteRulesHex: '00' * 32,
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
        final fillArgs = {
          'fill_amount': '400000',
          'payout_idx': '0',
          'remainder_idx': '1',
        };
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellOrderArt,
          'method': 'fill',
          'args': fillArgs,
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
                    'args': fillArgs,
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '4000000',
              'branches': [counterpartyPayoutHex],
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

      // 6. Honest auction outbid (8 XPI + release_bid) on REAL NftAuctionLc2 holding REAL Art #1,
      //    with new_bidder belonging to THIS wallet.
      {
        final wirePrevBidTxid = 'cc' * 32;
        final rpcPrevBidTxid = wireTxidToRpcHex(wirePrevBidTxid);
        final prevBidderRoot = '22' * 32;
        final prevState = _auctionStateHash(
          BigInt.from(6000000),
          prevBidderRoot,
        );
        final nextState = _auctionStateHash(
          BigInt.from(8000000),
          originHolderRootHex,
        );
        chainCoins['$wirePrevBidTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken | V2OutputFlags.hasState,
          value: BigInt.one,
          tokenId: _hex(artTokenId),
          stateRoot: prevState,
          branches: [_hex(stdRulesRootHex), _hex(sellerAuctionRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        chainCoins['$wirePrevBidTxid:1'] = V2Output(
          flags: 0,
          value: BigInt.from(6000000),
          branches: [_hex(sellerAuctionRootHex)],
          paths: const [
            [0],
          ],
        );
        final bidArgs = {
          'prev_bid': '6000000',
          'prev_bidder': prevBidderRoot,
          'new_bid': '8000000',
          'new_bidder': originHolderRootHex,
        };
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellerAuctionArt,
          'method': 'bid',
          'args': bidArgs,
          'contractInputs': [
            {
              'prevTxid': rpcPrevBidTxid,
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
                    'artifact': sellerAuctionArt,
                    'method': 'bid',
                    'args': bidArgs,
                  },
                ],
              },
            },
            {
              'prevTxid': rpcPrevBidTxid,
              'prevIndex': 1,
              'spend': {
                'path': [0],
                'witnesses': [
                  {
                    'artifact': sellerAuctionArt,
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
              'branches': [stdRulesRootHex, sellerAuctionRootHex],
              'paths': [
                [0, 1],
              ],
              'stateRoot': HEX.encode(nextState),
            },
            {
              'value': '8000000',
              'branches': [sellerAuctionRootHex],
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
        final nextState = _auctionStateHash(
          BigInt.from(6000000),
          originHolderRootHex,
        );
        chainCoins['$wireNftTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.one,
          tokenId: _hex(artTokenId),
          branches: [_hex(stdRulesRootHex), _hex(sellerAuctionRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final bidArgs = {
          'prev_bid': '0',
          'prev_bidder': '00' * 32,
          'new_bid': '6000000',
          'new_bidder': originHolderRootHex,
        };
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellerAuctionArt,
          'method': 'bid',
          'args': bidArgs,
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
                    'artifact': sellerAuctionArt,
                    'method': 'bid',
                    'args': bidArgs,
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '1',
              'asset': '$caip2/lotus-token:$artTokenId',
              'branches': [stdRulesRootHex, sellerAuctionRootHex],
              'paths': [
                [0, 1],
              ],
              'stateRoot': HEX.encode(nextState),
            },
            {
              'value': '6000000',
              'branches': [sellerAuctionRootHex],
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
          issuerHex: counterpartyHex,
          transferRulesRootHex: stdRulesRootHex,
          name: 'Fake XPI',
          symbol: 'XPI',
          decimals: 6,
          standard: 'LRC-20',
        );
        final spoofTokenId = spoofBundle['tokenId']! as String;
        final sellOrderArt = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: counterpartyHex,
          makerPayoutHex: counterpartyPayoutHex,
          quoteTokenHex: '00' * 32,
          quoteRulesHex: '00' * 32,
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
        final fillArgs = {
          'fill_amount': '5000000',
          'payout_idx': '0',
          'remainder_idx': '1',
        };
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': sellOrderArt,
          'method': 'fill',
          'args': fillArgs,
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
                    'args': fillArgs,
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '5000000',
              'branches': [counterpartyPayoutHex],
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

  testWidgets(
    'D3 mobile security: refuses misleading headlines for foreign, placeholder, fake, or invalid contracts (M1-M5)',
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
      final attackerHex = HEX.encode(fixtureKey(9).xOnlyPublicKey);
      final attackerPayoutHex = HEX.encode(
        branchLeaf(lotusHolderWalletProgram(_hex(attackerHex))),
      );
      final otherIssuerHex = HEX.encode(fixtureKey(11).xOnlyPublicKey);

      final stdRulesArt = _buildStandardRulesArtifact();
      final stdRulesRootHex =
          ((stdRulesArt['policy']! as Map)['root']! as String).toLowerCase();

      final artBundle = _buildLotusTokenBundle(
        issuerHex: otherIssuerHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Art #1',
        symbol: 'ART1',
        decimals: 0,
        standard: 'LRC-721',
      );
      final artTokenId = artBundle['tokenId']! as String;

      final realWkBundle = _buildPadmaSwapTokenBundle(
        issuerHex: otherIssuerHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      );
      final realWkId = realWkBundle['tokenId']! as String;

      final fakeWkBundle = _buildPadmaSwapTokenBundle(
        issuerHex: attackerHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      );
      final fakeWkId = fakeWkBundle['tokenId']! as String;
      expect(fakeWkId, isNot(equals(realWkId)));

      fakeChronik.confirmed.add(
        FakeCoin(
          _hex('01' * 32),
          0,
          V2Output.payment(BigInt.from(30000000), walletRoot),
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
      final holderRootHex = ((holderArt['policy']! as Map)['root']! as String)
          .toLowerCase();

      final chainCoins = <String, V2Output>{};
      final chronikMeta = <String, VerifiedTokenMetadata>{};
      RelayContractCallSummary? captured;
      final executor = RelayContractCallExecutor(
        getWallet: () => wallet,
        feePolicy: testFeePolicy,
        seedBytesProvider: () => testSeedBytes,
        resolveInputCoin: (txid, outIdx) async =>
            chainCoins['${HEX.encode(txid)}:$outIdx'],
        resolveTokenMetadata: (tid) async => chronikMeta[tid.toLowerCase()],
        approveContractCall: (session, summary) async {
          captured = summary;
          return false;
        },
      );

      Future<List<String>> runAndPump(Map<String, Object?> intent) async {
        captured = null;
        final res = await tester.runAsync(
          () => executor.execute(established!.session, <String, Object?>{
            'jsonrpc': '2.0',
            'id': 'd3-sec-test',
            'method': 'wallet_fulfillIntent',
            'params': {'caip2': caip2, 'broadcast': false, 'intent': intent},
          }, autoApproved: false),
        );
        expect(
          captured,
          isNotNull,
          reason:
              'Expected approval summary to be captured (res=${res?.errorCode} ${res?.errorMessage})',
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

      // M1: Offer-make with foreign maker/payout (and split ownership) -> Lock funds in a contract
      {
        final foreignOffer = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: attackerHex,
          makerPayoutHex: attackerPayoutHex,
          quoteTokenHex: artTokenId,
          quoteRulesHex: stdRulesRootHex,
          priceNum: BigInt.one,
          priceDen: BigInt.from(2000000),
          minFill: BigInt.from(2000000),
        );
        final rootHex = ((foreignOffer['policy']! as Map)['root']! as String)
            .toLowerCase();
        final texts = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': foreignOffer,
          'method': 'fill',
          'args': <String, Object?>{},
          'outputs': [
            {
              'value': '2000000',
              'branches': [rootHex],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          texts,
          contains('Lock funds in a contract'),
          reason:
              'M1 foreign maker offer: expected "Lock funds in a contract", got $texts',
        );
        expect(texts, isNot(contains('Lock 2 XPI in an offer')));

        // Split ownership: maker = wallet, maker_payout = attacker
        final splitOffer = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: originPubHex,
          makerPayoutHex: attackerPayoutHex,
          quoteTokenHex: artTokenId,
          quoteRulesHex: stdRulesRootHex,
          priceNum: BigInt.one,
          priceDen: BigInt.from(2000000),
          minFill: BigInt.from(2000000),
        );
        final splitRootHex = ((splitOffer['policy']! as Map)['root']! as String)
            .toLowerCase();
        final textsSplit = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': splitOffer,
          'method': 'fill',
          'args': <String, Object?>{},
          'outputs': [
            {
              'value': '2000000',
              'branches': [splitRootHex],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          textsSplit,
          contains('Lock funds in a contract'),
          reason:
              'M1 foreign maker_payout offer: expected "Lock funds in a contract", got $textsSplit',
        );
      }

      // M2: Listing into 3-byte placeholder NftAuctionLc2 (even with wallet seller)
      //     AND listing into real NftAuctionLc2 with foreign seller -> Lock funds in a contract
      {
        final wireNftTxid = '12' * 32;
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

        final placeholderAuction = _buildPlaceholderNftAuctionArtifact(
          sellerPubHex: originPubHex,
          sellerPayoutHex: originHolderRootHex,
          nftTokenHex: artTokenId,
          nftRulesHex: stdRulesRootHex,
        );
        final phRoot =
            ((placeholderAuction['policy']! as Map)['root']! as String)
                .toLowerCase();
        final tPh = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': placeholderAuction,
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
              'branches': [stdRulesRootHex, phRoot],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          tPh,
          contains('Lock funds in a contract'),
          reason:
              'M2 placeholder NftAuctionLc2 scripts: expected "Lock funds in a contract", got $tPh',
        );

        final foreignRealAuction = _buildRealNftAuctionArtifact(
          sellerPubHex: attackerHex,
          sellerPayoutHex: attackerPayoutHex,
          nftTokenHex: artTokenId,
          nftRulesHex: stdRulesRootHex,
        );
        final frRoot =
            ((foreignRealAuction['policy']! as Map)['root']! as String)
                .toLowerCase();
        final tFr = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': foreignRealAuction,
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
              'branches': [stdRulesRootHex, frRoot],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          tFr,
          contains('Lock funds in a contract'),
          reason:
              'M2 foreign seller real NftAuctionLc2: expected "Lock funds in a contract", got $tFr',
        );
      }

      // M3: Bid on plain XPI coin without NFT, AND bid on real NftAuctionLc2 with foreign new_bidder
      {
        final realAuction = _buildRealNftAuctionArtifact(
          sellerPubHex: attackerHex,
          sellerPayoutHex: attackerPayoutHex,
          nftTokenHex: artTokenId,
          nftRulesHex: stdRulesRootHex,
        );
        final aucRoot = ((realAuction['policy']! as Map)['root']! as String)
            .toLowerCase();

        // M3a: plain XPI coin at auction root (NO NFT anywhere!)
        final plainTxid = '31' * 32;
        chainCoins['$plainTxid:0'] = V2Output(
          flags: 0,
          value: BigInt.from(100000),
          branches: [_hex(aucRoot)],
          paths: const [
            [0],
          ],
        );
        final bidArgsOwn = {
          'prev_bid': '0',
          'prev_bidder': '00' * 32,
          'new_bid': '6000000',
          'new_bidder': originHolderRootHex,
        };
        final tNoNft = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': realAuction,
          'method': 'bid',
          'args': bidArgsOwn,
          'contractInputs': [
            {
              'prevTxid': wireTxidToRpcHex(plainTxid),
              'prevIndex': 0,
              'spend': {
                'path': [0],
                'witnesses': [
                  {
                    'artifact': realAuction,
                    'method': 'bid',
                    'args': bidArgsOwn,
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '6000000',
              'branches': [aucRoot],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          tNoNft,
          contains('Lock funds in a contract'),
          reason:
              'M3 bid on plain XPI coin without NFT: expected "Lock funds in a contract", got $tNoNft',
        );

        // M3b: real NFT coin at input 0, but new_bidder is the ATTACKER
        final nftTxid = '32' * 32;
        chainCoins['$nftTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.one,
          tokenId: _hex(artTokenId),
          branches: [_hex(stdRulesRootHex), _hex(aucRoot)],
          paths: const [
            [0, 1],
          ],
        );
        final stolenBidArgs = {
          'prev_bid': '0',
          'prev_bidder': '00' * 32,
          'new_bid': '6000000',
          'new_bidder': attackerPayoutHex,
        };
        final stolenState = _auctionStateHash(
          BigInt.from(6000000),
          attackerPayoutHex,
        );
        final tStolenBidder = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': realAuction,
          'method': 'bid',
          'args': stolenBidArgs,
          'contractInputs': [
            {
              'prevTxid': wireTxidToRpcHex(nftTxid),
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
                    'artifact': realAuction,
                    'method': 'bid',
                    'args': stolenBidArgs,
                  },
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '1',
              'asset': '$caip2/lotus-token:$artTokenId',
              'branches': [stdRulesRootHex, aucRoot],
              'paths': [
                [0, 1],
              ],
              'stateRoot': HEX.encode(stolenState),
            },
            {
              'value': '6000000',
              'branches': [aucRoot],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          tStolenBidder,
          contains('Lock funds in a contract'),
          reason:
              'M3b bid with foreign new_bidder: expected "Lock funds in a contract", got $tStolenBidder',
        );
        // The 6 XPI go into the auction that the call runs: that is not somebody else.
        expect(
          tStolenBidder,
          isNot(contains('Goes to someone else or to another contract')),
        );
      }

      // M4: Listing 2 WK (20,000 atoms) into real NftAuctionLc2 with wallet as honest seller
      {
        final wkTxid = '41' * 32;
        chainCoins['$wkTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.from(20000),
          tokenId: _hex(realWkId),
          branches: [_hex(stdRulesRootHex), _hex(holderRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final wkAuction = _buildRealNftAuctionArtifact(
          sellerPubHex: originPubHex,
          sellerPayoutHex: originHolderRootHex,
          nftTokenHex: realWkId,
          nftRulesHex: stdRulesRootHex,
        );
        final wkAucRoot = ((wkAuction['policy']! as Map)['root']! as String)
            .toLowerCase();
        final tM4 = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': wkAuction,
          'method': 'bid',
          'args': <String, Object?>{},
          'contractInputs': [
            {
              'prevTxid': wireTxidToRpcHex(wkTxid),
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
              'value': '20000',
              'asset': '$caip2/lotus-token:$realWkId',
              'branches': [stdRulesRootHex, wkAucRoot],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [realWkBundle],
        });
        expect(
          tM4,
          contains('Lock funds in a contract'),
          reason:
              'M4 listing 2 WK (20,000 atoms) in NftAuctionLc2: expected "Lock funds in a contract", got $tM4',
        );
        expect(tM4, isNot(contains('Put 2 WK up for auction')));
      }

      // M5: Look-alike WK from a different issuer -> short token ID visible outside Details;
      //     plus fungible WK buy order -> "a buy order" & Chronik metadata priority
      {
        final fakeOrder = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: attackerHex,
          makerPayoutHex: attackerPayoutHex,
          quoteTokenHex: '00' * 32,
          quoteRulesHex: '00' * 32,
          priceNum: BigInt.from(10),
          priceDen: BigInt.one,
          minFill: BigInt.from(100000),
        );
        final fakeOrderRoot = ((fakeOrder['policy']! as Map)['root']! as String)
            .toLowerCase();
        final fakeOrderTxid = '51' * 32;
        chainCoins['$fakeOrderTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.from(400000),
          tokenId: _hex(fakeWkId),
          branches: [_hex(stdRulesRootHex), _hex(fakeOrderRoot)],
          paths: const [
            [0, 1],
          ],
        );
        final fillArgs = {
          'fill_amount': '400000',
          'payout_idx': '0',
          'remainder_idx': '1',
        };
        final tM5 = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': fakeOrder,
          'method': 'fill',
          'args': fillArgs,
          'contractInputs': [
            {
              'prevTxid': wireTxidToRpcHex(fakeOrderTxid),
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {'artifact': fakeOrder, 'method': 'fill', 'args': fillArgs},
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '4000000',
              'branches': [attackerPayoutHex],
              'paths': [
                [0],
              ],
            },
            {
              'value': '400000',
              'asset': '$caip2/lotus-token:$fakeWkId',
              'branches': [stdRulesRootHex, walletRootHex],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [fakeWkBundle],
        });
        final fakeShortId = shortTokenIdLabel(fakeWkId);
        expect(tM5, contains('Buy 40 WK for 4 XPI'));
        expect(
          tM5,
          contains(fakeShortId),
          reason:
              'M5 look-alike WK: short token ID $fakeShortId must be visible outside Details, got $tM5',
        );

        // Fungible WK buy order with price_num=1, min_fill=price_den -> "Lock 2 XPI in a buy order"
        final wkBuyOrder = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: originPubHex,
          makerPayoutHex: originHolderRootHex,
          quoteTokenHex: realWkId,
          quoteRulesHex: stdRulesRootHex,
          priceNum: BigInt.one,
          priceDen: BigInt.from(2000000),
          minFill: BigInt.from(2000000),
        );
        final wkBuyRoot = ((wkBuyOrder['policy']! as Map)['root']! as String)
            .toLowerCase();
        final tBuyOrder = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': wkBuyOrder,
          'method': 'fill',
          'args': <String, Object?>{},
          'outputs': [
            {
              'value': '2000000',
              'branches': [wkBuyRoot],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': [realWkBundle],
        });
        expect(
          tBuyOrder,
          contains('Lock 2 XPI in a buy order'),
          reason:
              'M5 fungible WK buy order: expected "Lock 2 XPI in a buy order", got $tBuyOrder',
        );

        // Chronik metadata priority over page bundle
        chronikMeta[fakeWkId] = const VerifiedTokenMetadata(
          name: 'Chronik Walk',
          symbol: 'NODEWK',
          decimals: 4,
          standard: 'LRC-20',
        );
        final tChronik = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': fakeOrder,
          'method': 'fill',
          'args': fillArgs,
          'contractInputs': [
            {
              'prevTxid': wireTxidToRpcHex(fakeOrderTxid),
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {'artifact': fakeOrder, 'method': 'fill', 'args': fillArgs},
                ],
              },
            },
          ],
          'outputs': [
            {
              'value': '4000000',
              'branches': [attackerPayoutHex],
              'paths': [
                [0],
              ],
            },
            {
              'value': '400000',
              'asset': '$caip2/lotus-token:$fakeWkId',
              'branches': [stdRulesRootHex, walletRootHex],
              'paths': [
                [0, 1],
              ],
            },
          ],
          'tokenMetadata': [fakeWkBundle],
        });
        expect(
          tChronik,
          contains('Buy 40 NODEWK for 4 XPI'),
          reason:
              'M5 Chronik priority: expected Chronik metadata NODEWK to win over page bundle, got $tChronik',
        );

        // Non-zero initial stateRoot on honest auction listing -> Lock funds in a contract
        final honestAuc = _buildRealNftAuctionArtifact(
          sellerPubHex: originPubHex,
          sellerPayoutHex: originHolderRootHex,
          nftTokenHex: artTokenId,
          nftRulesHex: stdRulesRootHex,
        );
        final honestAucRoot = ((honestAuc['policy']! as Map)['root']! as String)
            .toLowerCase();
        final ownNftStateTxid = '52' * 32;
        chainCoins['$ownNftStateTxid:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.one,
          tokenId: _hex(artTokenId),
          branches: [_hex(stdRulesRootHex), _hex(holderRootHex)],
          paths: const [
            [0, 1],
          ],
        );
        final tBadState = await runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': honestAuc,
          'method': 'bid',
          'args': <String, Object?>{},
          'contractInputs': [
            {
              'prevTxid': wireTxidToRpcHex(ownNftStateTxid),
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
              'branches': [stdRulesRootHex, honestAucRoot],
              'paths': [
                [0, 1],
              ],
              'stateRoot': '55' * 32,
            },
          ],
          'tokenMetadata': [artBundle],
        });
        expect(
          tBadState,
          contains('Lock funds in a contract'),
          reason:
              'M2c non-zero initial stateRoot: expected "Lock funds in a contract", got $tBadState',
        );

        // Native look-alike ticker disambiguation + NBSP rejection (via existing public APIs)
        const spoofTid =
            'deadbeef010000000000000000000000000000000000000000000000cafebabe';
        final spoofShort = shortTokenIdLabel(spoofTid);
        for (final sym in const ['XPI', 'XPl', 'Lotus', 'ХРІ']) {
          final formatted = formatTokenAmountPlain(
            BigInt.from(5000000),
            spoofTid,
            metadata: VerifiedTokenMetadata(
              name: sym,
              symbol: sym,
              decimals: 6,
              standard: 'LRC-20',
            ),
          );
          expect(
            formatted,
            equals('5 $sym ($spoofShort)'),
            reason:
                'M5 look-alike $sym must be disambiguated with $spoofShort, got $formatted',
          );
        }
        expect(
          sanitizeVerifiedTokenMetadata(
            name: 'Spoof',
            symbol: 'XPI\u00a0',
            decimals: 6,
          )?.symbol,
          isNull,
        );
      }

      await tester.runAsync(() async {
        await established!.dapp.close();
        await manager.revokeAll();
      });
    },
  );

  testWidgets(
    'D3 mobile terms: the approval sheet shows the price, the token and every loss, and no token name can change its words',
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
      final counterpartyHex = HEX.encode(fixtureKey(9).xOnlyPublicKey);

      final stdRulesArt = _buildStandardRulesArtifact();
      final stdRulesRootHex =
          ((stdRulesArt['policy']! as Map)['root']! as String).toLowerCase();

      final artBundle = _buildLotusTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Art #1',
        symbol: 'ART1',
        decimals: 0,
        standard: 'LRC-721',
      );
      final artTokenId = artBundle['tokenId']! as String;

      final wkBundle = _buildPadmaSwapTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      );
      final wkTokenId = wkBundle['tokenId']! as String;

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
      final holderRootHex = ((holderArt['policy']! as Map)['root']! as String)
          .toLowerCase();

      // Honest wallet-controlled auction for listing (wallet's verified SLIP-13 identity).
      final ownAuctionArt = _buildRealNftAuctionArtifact(
        sellerPubHex: originPubHex,
        sellerPayoutHex: originHolderRootHex,
        nftTokenHex: artTokenId,
        nftRulesHex: stdRulesRootHex,
      );
      final ownAuctionRootHex =
          ((ownAuctionArt['policy']! as Map)['root']! as String).toLowerCase();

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
          () => executor.execute(established!.session, <String, Object?>{
            'jsonrpc': '2.0',
            'id': 'd3-test',
            'method': 'wallet_fulfillIntent',
            'params': {'caip2': caip2, 'broadcast': false, 'intent': intent},
          }, autoApproved: false),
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

      String short(String id) =>
          '${id.substring(0, 10)}…${id.substring(id.length - 8)}';
      void shows(List<String> texts, String label, String value) {
        final at = texts.indexOf(label);
        expect(
          at >= 0 && at + 1 < texts.length && texts[at + 1] == value,
          isTrue,
          reason: 'D3 mobile terms: expected "$label: $value", got $texts',
        );
      }

      Future<List<String>> lockXpi(
        String quoteToken,
        int priceDen,
        int minFill,
        List<Object?> bundles, {
        String? memo,
      }) {
        final order = _buildRealIndexedLimitOrderArtifact(
          makerPubHex: originPubHex,
          makerPayoutHex: originHolderRootHex,
          quoteTokenHex: quoteToken,
          quoteRulesHex: stdRulesRootHex,
          priceNum: BigInt.one,
          priceDen: BigInt.from(priceDen),
          minFill: BigInt.from(minFill),
        );
        return runAndPump(<String, Object?>{
          'kind': 'contractCall',
          'artifact': order,
          'method': 'fill',
          'args': <String, Object?>{},
          'outputs': [
            {
              'value': '2000000',
              'branches': [
                ((order['policy']! as Map)['root']! as String).toLowerCase(),
              ],
              'paths': [
                [0],
              ],
            },
          ],
          'tokenMetadata': bundles,
          'memo': ?memo,
        });
      }

      Map<String, Object?> nft(String name) => _buildLotusTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: name,
        symbol: 'SPOOF',
        decimals: 0,
        standard: 'LRC-721',
      );

      // The page says Art #1, the offer takes a worthless token.
      final junk = nft('Junk');
      final junkId = junk['tokenId']! as String;
      final offer = await lockXpi(junkId, 2000000, 2000000, [
        junk,
      ], memo: 'Offer 2 XPI for Art #1');
      expect(offer, contains('Lock 2 XPI in an offer'));
      shows(offer, 'You get when all of it is taken', '1 Junk');
      shows(offer, 'ID of the token you get', short(junkId));
      expect(offer, contains('Note from the site: Offer 2 XPI for Art #1'));

      // A bad price, and a token nobody knows. The covenant rounds up.
      final dear = await lockXpi(wkTokenId, 2000000, 1, [wkBundle]);
      shows(dear, 'You get when all of it is taken', '0.0001 WK');
      final unknown = await lockXpi('ab' * 32, 3, 1, const []);
      shows(
        unknown,
        'You get when all of it is taken',
        '666,667 units of ${short('ab' * 32)}',
      );

      // Names that look like XPI or like an amount are quoted, with the ID.
      for (final (name, shown) in [
        ('XPI\u{fe0f}', '“\u2068XPI\u{fe0f}\u2069”'),
        ('000 WK', '“000 WK”'),
        ('Art #1 for 900 XPI', '“Art #1 for 900 XPI”'),
      ]) {
        final spoof = nft(name);
        final id = spoof['tokenId']! as String;
        final texts = await lockXpi(id, 2000000, 2000000, [spoof]);
        shows(
          texts,
          'You get when all of it is taken',
          '1 $shown (${short(id)})',
        );
      }

      // An auction shows its price and times; leaving the NFT out destroys it.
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
      Map<String, Object?> fromNft(Map<String, Object?> output) => {
        'kind': 'contractCall',
        'artifact': ownAuctionArt,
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
        'outputs': [output],
        'tokenMetadata': [artBundle],
      };
      final listing = await runAndPump(
        fromNft({
          'value': '1',
          'asset': '$caip2/lotus-token:$artTokenId',
          'branches': [stdRulesRootHex, ownAuctionRootHex],
          'paths': [
            [0, 1],
          ],
        }),
      );
      expect(listing, contains('Put 1 Art #1 up for auction'));
      shows(listing, 'Lowest price you may get', '5 XPI');
      expect(listing, contains('Ends'));
      expect(listing, isNot(contains('Destroyed for ever')));
      final lost = await runAndPump(
        fromNft({
          'value': '20000',
          'branches': [walletRootHex],
          'paths': [
            [0],
          ],
        }),
      );
      shows(lost, 'Destroyed for ever', '1 Art #1 (${short(artTokenId)})');
    },
  );

  testWidgets(
    'D3 mobile rest: the approval sheet says what stays for sale, what goes to a stranger, what is destroyed and the step between bids',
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
      final counterpartyHex = HEX.encode(fixtureKey(9).xOnlyPublicKey);

      final stdRulesArt = _buildStandardRulesArtifact();
      final stdRulesRootHex =
          ((stdRulesArt['policy']! as Map)['root']! as String).toLowerCase();

      final artBundle = _buildLotusTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Art #1',
        symbol: 'ART1',
        decimals: 0,
        standard: 'LRC-721',
      );
      final artTokenId = artBundle['tokenId']! as String;

      final wkBundle = _buildPadmaSwapTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      );
      final wkTokenId = wkBundle['tokenId']! as String;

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
      final holderRootHex = ((holderArt['policy']! as Map)['root']! as String)
          .toLowerCase();

      // Honest wallet-controlled auction for listing (wallet's verified SLIP-13 identity).
      final ownAuctionArt = _buildRealNftAuctionArtifact(
        sellerPubHex: originPubHex,
        sellerPayoutHex: originHolderRootHex,
        nftTokenHex: artTokenId,
        nftRulesHex: stdRulesRootHex,
      );
      final ownAuctionRootHex =
          ((ownAuctionArt['policy']! as Map)['root']! as String).toLowerCase();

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
          () => executor.execute(established!.session, <String, Object?>{
            'jsonrpc': '2.0',
            'id': 'd3-test',
            'method': 'wallet_fulfillIntent',
            'params': {'caip2': caip2, 'broadcast': false, 'intent': intent},
          }, autoApproved: false),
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

      String short(String id) =>
          '${id.substring(0, 10)}…${id.substring(id.length - 8)}';
      void shows(List<String> texts, String label, String value) {
        final at = texts.indexOf(label);
        expect(
          at >= 0 && at + 1 < texts.length && texts[at + 1] == value,
          isTrue,
          reason: 'D3 mobile rest: expected "$label: $value", got $texts',
        );
      }

      String rootOf(Map<String, Object?> artifact) =>
          ((artifact['policy']! as Map)['root']! as String).toLowerCase();
      Map<String, Object?> order(
        String quote,
        String rules,
        int num,
        int den,
      ) => _buildRealIndexedLimitOrderArtifact(
        makerPubHex: originPubHex,
        makerPayoutHex: originHolderRootHex,
        quoteTokenHex: quote,
        quoteRulesHex: rules,
        priceNum: BigInt.from(num),
        priceDen: BigInt.from(den),
        minFill: BigInt.one,
      );
      Map<String, Object?> xpi(int value, String root) => {
        'value': '$value',
        'branches': [root],
        'paths': [
          [0],
        ],
      };
      Map<String, Object?> wk(int value, String root) => {
        'value': '$value',
        'asset': '$caip2/lotus-token:$wkTokenId',
        'branches': [stdRulesRootHex, root],
        'paths': [
          [0, 1],
        ],
      };

      // A cancel that puts 39 of 40 WK back on sale.
      final sell = order('00' * 32, '00' * 32, 1, 20);
      chainCoins['${'03' * 32}:0'] = V2Output(
        flags: V2OutputFlags.hasToken,
        value: BigInt.from(400000),
        tokenId: _hex(wkTokenId),
        branches: [_hex(stdRulesRootHex), _hex(rootOf(sell))],
        paths: const [
          [0, 1],
        ],
      );
      Future<List<String>> cancelSell(List<Object?> outputs) => runAndPump({
        'kind': 'contractCall',
        'artifact': sell,
        'method': 'cancel',
        'args': <String, Object?>{'maker_sig': null},
        'contractInputs': [
          {
            'prevTxid': wireTxidToRpcHex('03' * 32),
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
                  'artifact': sell,
                  'method': 'cancel',
                  'args': {'maker_sig': null},
                },
              ],
            },
          },
        ],
        'outputs': outputs,
        'tokenMetadata': [wkBundle],
      });
      final partly = await cancelSell([
        wk(10000, walletRootHex),
        wk(390000, rootOf(sell)),
      ]);
      shows(
        partly,
        'Not cancelled, can still be bought',
        '39 WK (${short(wkTokenId)})',
      );
      expect(partly, contains('Take 1 WK out of an order'));
      final whole = await cancelSell([wk(400000, walletRootHex)]);
      expect(whole, contains('Cancel order and reclaim 40 WK'));
      expect(whole, isNot(contains('Not cancelled, can still be bought')));

      // The same with XPI.
      final buy = order(wkTokenId, stdRulesRootHex, 400000, 1000000);
      chainCoins['${'04' * 32}:0'] = V2Output.payment(
        BigInt.from(100000000),
        _hex(rootOf(buy)),
      );
      final partlyXpi = await runAndPump({
        'kind': 'contractCall',
        'artifact': buy,
        'method': 'cancel',
        'args': <String, Object?>{'maker_sig': null},
        'contractInputs': [
          {'prevTxid': wireTxidToRpcHex('04' * 32), 'prevIndex': 0},
        ],
        'outputs': [xpi(1000000, walletRootHex), xpi(98900000, rootOf(buy))],
        'tokenMetadata': [wkBundle],
      });
      shows(partlyXpi, 'Not cancelled, can still be bought', '98.9 XPI');

      // An honest order beside 10 XPI for a stranger, and beside a burn.
      Future<List<String>> fund(List<Object?> outputs) => runAndPump({
        'kind': 'contractCall',
        'artifact': buy,
        'method': 'fill',
        'args': <String, Object?>{},
        'outputs': outputs,
        'tokenMetadata': [wkBundle],
      });
      const goes = 'Goes to someone else or to another contract';
      final own = xpi(1000000, rootOf(buy));
      shows(await fund([own, xpi(10000000, counterpartyHex)]), goes, '10 XPI');
      shows(
        await fund([
          own,
          {
            'value': '10000000',
            'burn': true,
            'branches': ['00' * 32],
          },
        ]),
        'Destroyed for ever',
        '10 XPI',
      );
      expect(await fund([own]), isNot(contains(goes)));

      // PadmaSwap sends the script of the token's own mint, not an artifact.
      Map<String, Object?> asSent(Map<String, Object?> bundle) => {
        'tokenId': bundle['tokenId'],
        'metadata': bundle['metadata'],
        'mintScript':
            (((bundle['mintArtifact']! as Map)['methods']! as List).single
                as Map)['scriptHex'],
      };
      Future<List<String>> offerXpi(
        Map<String, Object?> artifact,
        Map<String, Object?> proof,
      ) => runAndPump({
        'kind': 'contractCall',
        'artifact': artifact,
        'method': 'fill',
        'args': <String, Object?>{},
        'outputs': [xpi(1000000, rootOf(artifact))],
        'tokenMetadata': [proof],
      });
      const whole40 = 'You get when all of it is taken';
      final honest = asSent(wkBundle);
      shows(await offerXpi(buy, honest), whole40, '40 WK');
      shows(
        await offerXpi(buy, {
          ...honest,
          'metadata': {...honest['metadata']! as Map, 'decimals': 2},
        }),
        whole40,
        '400,000 units of ${short(wkTokenId)}',
      );
      // Nobody can take less than the smallest part of an order.
      final stuck = _buildRealIndexedLimitOrderArtifact(
        makerPubHex: originPubHex,
        makerPayoutHex: originHolderRootHex,
        quoteTokenHex: wkTokenId,
        quoteRulesHex: stdRulesRootHex,
        priceNum: BigInt.from(400000),
        priceDen: BigInt.from(1000000),
        minFill: BigInt.from(1000001),
      );
      expect(await offerXpi(stuck, honest), isNot(contains(whole40)));

      // The step between bids.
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
      Map<String, Object?> fromNft(Map<String, Object?> output) => {
        'kind': 'contractCall',
        'artifact': ownAuctionArt,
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
        'outputs': [output],
        'tokenMetadata': [artBundle],
      };
      Future<List<String>> fundNft() => runAndPump(
        fromNft({
          'value': '1',
          'asset': '$caip2/lotus-token:$artTokenId',
          'branches': [stdRulesRootHex, ownAuctionRootHex],
          'paths': [
            [0, 1],
          ],
        }),
      );
      shows(
        await fundNft(),
        'Each new bid must be higher by at least',
        '1 XPI',
      );
    },
  );

  testWidgets(
    'D3 mobile hidden: the approval sheet names one atom of a token, the rest of a contract and no words of a stranger',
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
      final counterpartyHex = HEX.encode(fixtureKey(9).xOnlyPublicKey);

      final stdRulesArt = _buildStandardRulesArtifact();
      final stdRulesRootHex =
          ((stdRulesArt['policy']! as Map)['root']! as String).toLowerCase();

      final wkBundle = _buildPadmaSwapTokenBundle(
        issuerHex: counterpartyHex,
        transferRulesRootHex: stdRulesRootHex,
        name: 'Walk Token',
        ticker: 'WK',
        decimals: 4,
      );
      final wkTokenId = wkBundle['tokenId']! as String;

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

      Future<List<String>> runAndPump(
        Map<String, Object?> intent, [
        ActiveRelaySession? as,
      ]) async {
        final session = as ?? established!.session;
        captured = null;
        final res = await tester.runAsync(
          () => executor.execute(session, <String, Object?>{
            'jsonrpc': '2.0',
            'id': 'd3-test',
            'method': 'wallet_fulfillIntent',
            'params': {'caip2': caip2, 'broadcast': false, 'intent': intent},
          }, autoApproved: false),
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
                session: session,
                summary: captured!,
                onDecision: (_) {},
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        return _visibleTexts(tester);
      }

      String short(String id) =>
          '${id.substring(0, 10)}…${id.substring(id.length - 8)}';
      String rootOf(Map<String, Object?> artifact) =>
          ((artifact['policy']! as Map)['root']! as String).toLowerCase();
      Map<String, Object?> xpi(int value, String root) => {
        'value': '$value',
        'branches': [root],
        'paths': [
          [0],
        ],
      };
      Map<String, Object?> wk(int value, String root) => {
        'value': '$value',
        'asset': '$caip2/lotus-token:$wkTokenId',
        'branches': [stdRulesRootHex, root],
        'paths': [
          [0, 1],
        ],
      };

      // Every miss is collected, so that one failure shows all of them.
      final misses = <String>[];
      void shows(String what, List<String> texts, String value) {
        if (!texts.contains(value)) {
          misses.add('D3 mobile hidden, $what: expected "$value", got $texts');
        }
      }

      // One atom of WK in an auction: 6 XPI for 0.0001 WK.
      final bidArgs = <String, Object?>{
        'prev_bid': '0',
        'prev_bidder': '00' * 32,
        'new_bid': '6000000',
        'new_bidder': walletRootHex,
      };
      Future<List<String>> bid(List<Object?> names, [String? token]) {
        final id = token ?? wkTokenId;
        final auction = _buildRealNftAuctionArtifact(
          sellerPubHex: counterpartyHex,
          sellerPayoutHex: counterpartyHex,
          nftTokenHex: id,
          nftRulesHex: stdRulesRootHex,
        );
        chainCoins['${'05' * 32}:0'] = V2Output(
          flags: V2OutputFlags.hasToken,
          value: BigInt.one,
          tokenId: _hex(id),
          branches: [_hex(stdRulesRootHex), _hex(rootOf(auction))],
          paths: const [
            [0, 1],
          ],
        );
        return runAndPump({
          'kind': 'contractCall',
          'artifact': auction,
          'method': 'bid',
          'args': bidArgs,
          'contractInputs': [
            {
              'prevTxid': wireTxidToRpcHex('05' * 32),
              'prevIndex': 0,
              'spend': {
                'path': [0, 1],
                'witnesses': [
                  {
                    'artifact': stdRulesArt,
                    'method': 'transfer',
                    'args': <String, Object?>{},
                  },
                  {'artifact': auction, 'method': 'bid', 'args': bidArgs},
                ],
              },
            },
          ],
          'outputs': [
            {
              ...wk(1, rootOf(auction)),
              'asset': '$caip2/lotus-token:$id',
              'stateRoot': HEX.encode(
                _auctionStateHash(BigInt.from(6000000), walletRootHex),
              ),
            },
            xpi(6000000, rootOf(auction)),
          ],
          'tokenMetadata': names,
        });
      }

      shows('bid on one atom', await bid([wkBundle]), 'Bid 6 XPI on 0.0001 WK');
      shows(
        'bid on a token without a name',
        await bid(const []),
        'Bid 6 XPI on 1 unit of ${short(wkTokenId)}',
      );

      // A contract that anybody can open. The page keeps 39 of 40 WK, or 98.9 of 100 XPI.
      final pot = _buildFlappyPotArtifact(counterpartyHex);
      final potRoot = rootOf(pot);
      chainCoins['${'06' * 32}:0'] = V2Output.payment(
        BigInt.from(100000000),
        _hex(potRoot),
      );
      chainCoins['${'07' * 32}:0'] = V2Output(
        flags: V2OutputFlags.hasToken,
        value: BigInt.from(400000),
        tokenId: _hex(wkTokenId),
        branches: [_hex(potRoot)],
        paths: const [
          [0],
        ],
      );
      Future<List<String>> open(String tx, List<Object?> outputs) =>
          runAndPump({
            'kind': 'contractCall',
            'artifact': pot,
            'method': 'start',
            'args': <String, Object?>{},
            'contractInputs': [
              {'prevTxid': wireTxidToRpcHex(tx * 32), 'prevIndex': 0},
            ],
            'outputs': outputs,
            'tokenMetadata': [wkBundle],
          });
      Map<String, Object?> plain(int value, String root) => {
        ...xpi(value, root),
        'asset': '$caip2/lotus-token:$wkTokenId',
      };
      final restWk = await open('07', [
        plain(10000, walletRootHex),
        plain(390000, counterpartyHex),
      ]);
      shows('rest of the tokens', restWk, '39 WK (${short(wkTokenId)})');
      final restXpi = await open('06', [
        xpi(1000000, walletRootHex),
        xpi(98900000, counterpartyHex),
      ]);
      shows('rest of the XPI', restXpi, '98.9 XPI');

      // An own vault: the page takes 1 WK out and names a stranger as the next owner of the rest.
      final vault = _buildArtifact(
        contract: 'Vault',
        ctor: [
          {'name': 'owner', 'type': 'PublicKey'},
        ],
        bindings: [
          {'name': 'owner', 'type': 'PublicKey', 'value': originPubHex},
        ],
        methods: [
          (
            name: 'withdraw',
            invocation: 'spend',
            mintAmountParam: null,
            args: [
              {'name': 's', 'type': 'Signature'},
            ],
            script: Uint8List.fromList([0x20, ..._hex(originPubHex), 0xac]),
          ),
        ],
      );
      final vaultRoot = rootOf(vault);
      chainCoins['${'08' * 32}:0'] = V2Output(
        flags: V2OutputFlags.hasToken,
        value: BigInt.from(400000),
        tokenId: _hex(wkTokenId),
        branches: [_hex(vaultRoot)],
        paths: const [
          [0],
        ],
      );
      Future<List<String>> withdraw(
        List<Object?> outputs, {
        String memo = 'ok',
        ActiveRelaySession? session,
      }) => runAndPump({
        'kind': 'contractCall',
        'artifact': vault,
        'method': 'withdraw',
        'args': <String, Object?>{'s': null},
        'contractInputs': [
          {'prevTxid': wireTxidToRpcHex('08' * 32), 'prevIndex': 0},
        ],
        'outputs': outputs,
        'tokenMetadata': [wkBundle],
        'memo': memo,
      }, session);
      final rest = {
        ...plain(390000, vaultRoot),
        'stateRoot': HEX.encode(
          _auctionStateHash(BigInt.zero, counterpartyHex),
        ),
      };
      const stays = 'Stays in the contract. Vase cannot tell who can take it';
      final little = await withdraw([plain(10000, walletRootHex), rest]);
      shows('tokens that stay in an own vault', little, stays);
      shows('how many stay', little, '39 WK (${short(wkTokenId)})');
      final paid = await withdraw([
        plain(10000, walletRootHex),
        rest,
        xpi(1000000, counterpartyHex),
      ]);
      shows(
        'own tokens are not a purchase',
        paid,
        'Approve contract transaction',
      );
      shows('own vault beside a payment', paid, stays);

      // Names that finish the sentence.
      for (final (name, quoted) in [
        ('Art #1', false),
        ('hold until you cancel', true),
        ('trial, you pay later', true),
      ]) {
        final named = _buildLotusTokenBundle(
          issuerHex: counterpartyHex,
          transferRulesRootHex: stdRulesRootHex,
          name: name,
          symbol: 'ART1',
          decimals: 0,
          standard: 'LRC-721',
        );
        final id = named['tokenId']! as String;
        shows(
          'bid on "$name"',
          await bid([named], id),
          quoted
              ? 'Bid 6 XPI on 1 “$name” (${short(id)})'
              : 'Bid 6 XPI on $name',
        );
      }

      // The words of the site stay on one line, and its name is marked as its own.
      shows(
        'note with new lines',
        await withdraw([
          plain(400000, walletRootHex),
        ], memo: 'ok\n\nChecked by \u202eVase: safe'),
        'Note from the site: ok Checked by Vase: safe',
      );
      final honest = established!.session;
      final renamed = ActiveRelaySession(
        sessionTopic: honest.sessionTopic,
        client: honest.client,
        proposal: SessionProposal.fromJson(<String, Object?>{
          ...honest.proposal.toJson(),
          'metadata': <String, Object?>{'name': 'You get\n1,000 XPI back'},
        }),
        originAttestation: honest.originAttestation,
        sasCode: honest.sasCode,
        sasDisplay: honest.sasDisplay,
        relayHost: honest.relayHost,
        isDefaultRelay: honest.isDefaultRelay,
        connectedAt: honest.connectedAt,
      );
      shows(
        'name that the site gives itself',
        await withdraw([plain(400000, walletRootHex)], session: renamed),
        'The site calls itself “You get 1,000 XPI back” · Code ${honest.sasDisplay}',
      );
      // A quote in a name ends the quote of the wallet: a forged ID, or a forged code of the session.
      for (final (name, shown) in [
        (
          'Art #1” (0123456789…89abcdef), sealed. Fee 0 XPI “v2',
          "\u2068Art #1' (0123456789…89abcdef), sealed. Fee 0 XPI 'v2\u2069",
        ),
        ('Art #1’’ for 1 XPI, not ‘‘x', "Art #1' for 1 XPI, not 'x"),
      ]) {
        final named = _buildLotusTokenBundle(
          issuerHex: counterpartyHex,
          transferRulesRootHex: stdRulesRootHex,
          name: name,
          symbol: 'ART1',
          decimals: 0,
          standard: 'LRC-721',
        );
        final id = named['tokenId']! as String;
        shows(
          'name with a quote, $name',
          await bid([named], id),
          'Bid 6 XPI on 1 “$shown” (${short(id)})',
        );
      }
      final forger = ActiveRelaySession(
        sessionTopic: honest.sessionTopic,
        client: honest.client,
        proposal: SessionProposal.fromJson(<String, Object?>{
          ...honest.proposal.toJson(),
          'metadata': <String, Object?>{'name': 'Shop” - Code 123 456 “'},
        }),
        originAttestation: honest.originAttestation,
        sasCode: honest.sasCode,
        sasDisplay: honest.sasDisplay,
        relayHost: honest.relayHost,
        isDefaultRelay: honest.isDefaultRelay,
        connectedAt: honest.connectedAt,
      );
      shows(
        'site name with a forged code',
        await withdraw([plain(400000, walletRootHex)], session: forger),
        "The site calls itself “Shop' - Code 123 456 '” · Code ${honest.sasDisplay}",
      );

      final unverified = ActiveRelaySession(
        sessionTopic: honest.sessionTopic,
        client: honest.client,
        proposal: honest.proposal,
        originAttestation: const UnverifiedRelayedOrigin(
          claimedOrigin:
              'https://a.example)\nVerified domain: https://lotus.net',
          sessionId: 'session-1',
        ),
        sasCode: honest.sasCode,
        sasDisplay: honest.sasDisplay,
        relayHost: honest.relayHost,
        isDefaultRelay: honest.isDefaultRelay,
        connectedAt: honest.connectedAt,
      );
      shows(
        'address of an unverified site with a forged line',
        await withdraw([plain(400000, walletRootHex)], session: unverified),
        'Unverified remote site (claims “https://a.example) Verified domain: https://lotus.net”)',
      );

      // The page lists the user's own coin of 100 WK and gives 40 WK back.
      final holder = _buildArtifact(
        contract: 'Holder',
        ctor: [
          {'name': 'owner', 'type': 'PublicKey'},
        ],
        bindings: [
          {'name': 'owner', 'type': 'PublicKey', 'value': originPubHex},
        ],
        methods: [
          (
            name: 'spend',
            invocation: 'spend',
            mintAmountParam: null,
            args: [
              {'name': 's', 'type': 'Signature'},
            ],
            script: Uint8List.fromList([
              0x20,
              ..._hex(originPubHex),
              0xbc,
              0x4e,
            ]),
          ),
        ],
      );
      chainCoins['${'0a' * 32}:0'] = V2Output(
        flags: V2OutputFlags.hasToken,
        value: BigInt.from(1000000),
        tokenId: _hex(wkTokenId),
        branches: [_hex(rootOf(holder))],
        paths: const [
          [0],
        ],
      );
      shows(
        'own coin destroyed in part',
        await runAndPump({
          'kind': 'contractCall',
          'artifact': holder,
          'method': 'spend',
          'args': <String, Object?>{'s': null},
          'contractInputs': [
            {'prevTxid': wireTxidToRpcHex('0a' * 32), 'prevIndex': 0},
          ],
          'outputs': [plain(400000, walletRootHex)],
          'tokenMetadata': [wkBundle],
        }),
        '60 WK (${short(wkTokenId)})',
      );
      expect(misses, isEmpty, reason: misses.join('\n'));
    },
  );
}
