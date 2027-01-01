import 'dart:async';
import 'dart:typed_data';

import 'package:fixnum/fixnum.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart' show LotusPaymentCodeNetwork;
import 'package:lotus_dart/src/v2/regtest.g.dart'
    show regtestChronikIndexProfile;
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/wallet.dart';

class FakeCoin {
  FakeCoin(
    this.txid,
    this.outIndex,
    this.output,
    this.height,
    this.txIndex, {
    this.expiryHeight,
    this.status = TxStatus.TX_STATUS_CONFIRMED,
    this.unconfirmedSpend,
  });
  final Uint8List txid;
  final int outIndex;
  final V2Output output;
  final int height;
  final int txIndex;
  final int? expiryHeight;
  final TxStatus status;
  final LotusUnconfirmedSpend? unconfirmedSpend;
}

/// The transaction that minted a token: the mint script and the coins it made.
class FakeAssetMint {
  final Uint8List txid;
  final Uint8List script;
  final List<V2Output> outputs;
  FakeAssetMint(this.txid, this.script, this.outputs);
}

/// An in-memory Chronik with the bare-root `/status`, `/branches/outputs`,
/// `/branches/utxos`, `/tx/:txid`, and `/broadcast-tx` binary Protobuf routes
/// the wallet uses. Broadcast decodes the wire with the SDK, so a malformed
/// transaction fails here as it would on a node.
class FakeChronik {
  final confirmed = <FakeCoin>[];
  final unconfirmed = <FakeCoin>[];
  final mempool = <String, Tx>{};
  final broadcasts = <Uint8List>[];
  final requestedRoots = <Set<String>>[];
  final requestedPaths = <String>[];
  final explorerHistory = <String, List<Map<String, Object?>>>{};

  /// Coins that `/branches/outputs` lists, and transactions by transaction ID.
  final outputHistory = <FakeCoin>[];
  final rawTransactions = <String, Uint8List>{};

  /// The mints of a token in their order, by token ID.
  final assetMints = <String, List<FakeAssetMint>>{};

  /// How many blocks arrive while the mints of a token are read. Each one ends
  /// the view that the pages belong to.
  int blocksWhileReadingMints = 0;
  FakeChronik({V2Network? network})
    : network = network ?? constants.activeNetwork;
  final V2Network network;
  int tipHeight = 200;
  String tipHash = 'dd' * 32;
  String? feeTipHash;
  int feeRelayAtomsPerKcu = 14800;
  int feeFloorAtomsPerKcu = 3701;
  int feeDustAtoms = 10000;
  bool failUtxos = false;
  bool omitFeeQuote = false;
  String? rejectBroadcast;
  bool loseBroadcastResponse = false;

  /// How many of the next broadcasts never arrive.
  int loseBroadcastRequests = 0;
  bool reverseBroadcastTxid = false;

  late final client = ChronikV2Client(
    'http://chronik.invalid',
    client: MockClient(_handle),
    nodeHashOrder: network.nodeHashOrder,
  );
  String formatRpcHash(List<int> txid) => client.formatRpcHash(txid);
  http.Client get paymentCodeHttpClient => MockClient(_handle);

  Future<http.Response> _handle(http.Request req) async {
    final path = req.url.path;
    requestedPaths.add(path);
    final descriptor = LotusPaymentCodeNetwork.forNetwork(network);

    if (path == '/status') {
      final resp = LotusStatusResponse(
        ready: true,
        reason: 'ready',
        binding: LotusBinding(
          chainId: HEX.decode(descriptor.chainId),
          genesis: HEX.decode(descriptor.genesisHash),
          profileId: HEX.decode(regtestChronikIndexProfile),
        ),
        capabilities: LotusCapabilities(branches: true, outputs: true),
        authoritativeAnchor: LotusAnchor(
          blockId: HEX.decode(feeTipHash ?? tipHash),
          height: Int64(tipHeight),
        ),
        feeRate: omitFeeQuote
            ? null
            : LotusFeeRate(
                atomsPerKcu: Int64(feeRelayAtomsPerKcu),
                floorAtomsPerKcu: Int64(feeFloorAtomsPerKcu),
                height: Int64(tipHeight),
              ),
        dustLimitAtoms: omitFeeQuote ? null : Int64(feeDustAtoms),
      );
      return http.Response.bytes(resp.writeToBuffer(), 200);
    }

    if (path == '/branches/outputs') {
      final body = BranchQueryRequest.fromBuffer(req.bodyBytes);
      final roots = [for (final r in body.anyBranch) HEX.encode(r)];
      final items = <BranchMatch>[
        for (final root in roots)
          for (final entry in explorerHistory[root] ?? const [])
            _historyMapToMatch(entry),
        for (final coin in outputHistory)
          if (coin.output.branches.any((b) => roots.contains(HEX.encode(b))))
            BranchMatch(record: _record(coin)),
      ];
      final resp = BranchQueryResponse(
        snapshotToken: 'aabb',
        items: items,
        exhausted: true,
      );
      return http.Response.bytes(resp.writeToBuffer(), 200);
    }

    if (path == '/branches/utxos') {
      final snapshotToken = req.url.queryParameters['snapshot_token'];
      if (snapshotToken != null) {
        if (snapshotToken != 'aabb') {
          return http.Response.bytes(
            LotusError(
              code: 'stale_snapshot',
              message: 'snapshot expired',
            ).writeToBuffer(),
            409,
          );
        }
        final body = BranchQueryRequest.fromBuffer(req.bodyBytes);
        final roots = {for (final r in body.anyBranch) HEX.encode(r)};
        requestedRoots.add(roots);
        final resp = BranchQueryResponse(
          snapshotToken: 'aabb',
          snapshot: LotusSnapshot(
            chainId: HEX.decode(descriptor.chainId),
            genesis: HEX.decode(descriptor.genesisHash),
            profileId: HEX.decode(regtestChronikIndexProfile),
            tip: HEX.decode(tipHash),
            height: Int64(tipHeight),
            generation: Int64(1),
          ),
          coverage: LotusCoverage(
            complete: true,
            scope: 'canonical_confirmed',
            fromHeight: Int64(0),
            throughHeight: Int64(tipHeight),
          ),
          items: [
            for (final coin in confirmed)
              if (coin.output.branches.any(
                (branch) => roots.contains(HEX.encode(branch)),
              ))
                BranchMatch(record: _record(coin), matchingPositions: [0]),
          ],
          unconfirmedItems: _unconfirmedItems(roots),
          exhausted: true,
        );
        return http.Response.bytes(resp.writeToBuffer(), 200);
      }

      if (failUtxos) {
        return http.Response.bytes(
          LotusError(
            code: 'unavailable',
            message: 'indexer unavailable',
          ).writeToBuffer(),
          503,
        );
      }
      final body = BranchQueryRequest.fromBuffer(req.bodyBytes);
      final roots = {for (final r in body.anyBranch) HEX.encode(r)};
      requestedRoots.add(roots);
      final resp = BranchQueryResponse(
        snapshotToken: 'aabb',
        snapshot: LotusSnapshot(
          chainId: HEX.decode('00' * 32),
          genesis: HEX.decode(descriptor.genesisHash),
          profileId: HEX.decode('11' * 32),
          tip: HEX.decode(tipHash),
          height: Int64(tipHeight),
          generation: Int64(1),
        ),
        items: [
          for (final c in confirmed)
            if (roots.contains(HEX.encode(c.output.branches.single)))
              BranchMatch(record: _record(c), matchingPositions: [0]),
        ],
        unconfirmedItems: _unconfirmedItems(roots),
        exhausted: true,
      );
      return http.Response.bytes(resp.writeToBuffer(), 200);
    }

    for (final MapEntry(key: id, value: mints) in assetMints.entries) {
      if (path == '/explorer/assets/${formatRpcHash(HEX.decode(id))}/events') {
        LotusAssetEvent event(List<int> txid, String units) => LotusAssetEvent(
          tokenId: HEX.decode(id),
          location: LotusTxLocation(txid: txid),
          mintedUnits: units,
          hasMintInput: units != '0',
        );
        // The first page holds a copy with value 0, made before the first mint.
        // Every mint has a page of its own.
        final page = int.parse(req.url.queryParameters['cursor'] ?? '0');
        final last = page == mints.length;
        if (page > 0 && blocksWhileReadingMints > 0) {
          blocksWhileReadingMints -= 1;
          return http.Response.bytes(
            LotusError(
              code: 'stale_snapshot',
              message: 'The requested observation is no longer current',
            ).writeToBuffer(),
            409,
          );
        }
        return http.Response.bytes(
          LotusAssetEventsResponse(
            snapshotToken: 'aabb',
            items: [
              page == 0
                  ? event(List.filled(32, 1), '0')
                  : event(mints[page - 1].txid, '8000'),
            ],
            nextCursor: last ? '' : '${page + 1}',
            exhausted: last,
          ).writeToBuffer(),
          200,
        );
      }
      for (final mint in mints) {
        if (path != '/tx/${formatRpcHash(mint.txid)}') continue;
        final tx = pbTx(mint.txid, mint.outputs, const [], height: 10);
        tx.inputs.add(
          TxInput(
            prevOut: OutPoint(txid: HEX.decode(id)),
            inputScript: mint.script,
            isMint: true,
          ),
        );
        return http.Response.bytes(tx.writeToBuffer(), 200);
      }
    }

    for (final MapEntry(key: txid, value: wire) in rawTransactions.entries) {
      if (path == '/raw-tx/${formatRpcHash(HEX.decode(txid))}') {
        return http.Response.bytes(RawTx(rawTx: wire).writeToBuffer(), 200);
      }
    }

    if (path.startsWith('/tx/')) {
      final tx = mempool[path.substring(4)];
      if (tx == null) {
        return http.Response.bytes(
          Error(msg: 'Tx not found').writeToBuffer(),
          404,
        );
      }
      return http.Response.bytes(tx.writeToBuffer(), 200);
    }

    if (path == '/broadcast-tx') {
      if (loseBroadcastRequests > 0) {
        loseBroadcastRequests--;
        throw http.ClientException('Connection reset by peer', req.url);
      }
      final wire = Uint8List.fromList(
        BroadcastTxRequest.fromBuffer(req.bodyBytes).rawTx,
      );
      broadcasts.add(wire);
      if (rejectBroadcast != null) {
        return http.Response.bytes(
          Error(msg: rejectBroadcast!).writeToBuffer(),
          400,
        );
      }
      final tx = V2Transaction.decode(wire);
      final txid = tx.identities(network.chainId).txid;
      mempool[formatRpcHash(txid)] = pbTx(txid, tx.outputs, [
        for (final i in tx.inputs) V2Outpoint(i.prevTxid, i.prevIndex),
      ]);
      if (loseBroadcastResponse) {
        return http.Response('Unavailable after accepting', 503);
      }
      return http.Response.bytes(
        BroadcastTxResponse(
          txid: reverseBroadcastTxid ? txid.reversed.toList() : txid,
        ).writeToBuffer(),
        200,
      );
    }
    return http.Response('not found', 404);
  }

  static BranchMatch _historyMapToMatch(Map<String, Object?> entry) {
    final rec = (entry['record'] as Map?) ?? const {};
    final txidHex = rec['txid'] as String?;
    final outIdxRaw = rec['out_idx'];
    final outIdx = outIdxRaw is int
        ? outIdxRaw
        : outIdxRaw is String
        ? int.tryParse(outIdxRaw) ?? 0
        : 0;
    final branches = (rec['branches'] as List? ?? const [])
        .cast<String>()
        .map(HEX.decode)
        .toList();
    return BranchMatch(
      record: LotusOutputRecord(
        txid: txidHex == null ? const [] : HEX.decode(txidHex),
        outIdx: outIdx,
        isBurn: rec['is_burn'] == true,
        branches: branches,
      ),
    );
  }

  List<BranchMatch> _unconfirmedItems(Set<String> roots) => [
    for (final coin in unconfirmed)
      if (coin.output.branches.any(
        (branch) => roots.contains(HEX.encode(branch)),
      ))
        BranchMatch(record: _record(coin), matchingPositions: [0]),
  ];

  static LotusOutputRecord _record(FakeCoin c) => LotusOutputRecord(
    txid: c.txid,
    outIdx: c.outIndex,
    flags: c.output.flags,
    hasToken: c.output.hasToken,
    hasState: c.output.hasState,
    stateRoot: c.output.stateRoot,
    isBurn: c.output.isBurn,
    value: Int64.parseInt('${c.output.value}'),
    tokenId: c.output.tokenId ?? List.filled(32, 0),
    branches: [for (final branch in c.output.branches) branch],
    paths: [for (final path in c.output.paths) LotusBranchPath(indices: path)],
    expiryHeight: c.expiryHeight == null ? null : Int64(c.expiryHeight!),
    creation: c.status == TxStatus.TX_STATUS_CONFIRMED
        ? LotusTxLocation(
            blockId: HEX.decode('bb' * 32),
            height: Int64(c.height),
            txIndex: c.txIndex,
            txid: c.txid,
            txhash: HEX.decode('cc' * 32),
          )
        : null,
    txStatus: c.status,
    unconfirmedSpend: c.unconfirmedSpend,
  );

  static Tx pbTx(
    List<int> txid,
    List<V2Output> outputs,
    List<V2Outpoint> spent, {
    int? height,
  }) => Tx(
    txid: txid,
    version: 7,
    inputs: [
      for (final s in spent)
        TxInput(
          prevOut: OutPoint(txid: s.txid, outIdx: s.outIndex),
        ),
    ],
    outputs: [
      for (final o in outputs)
        TxOutput(sats: Int64.parseInt('${o.value}'), outputScript: o.encode()),
    ],
    block: height == null ? null : BlockMetadata(height: height),
    txStatus: height == null
        ? TxStatus.TX_STATUS_UNCONFIRMED
        : TxStatus.TX_STATUS_CONFIRMED,
  );

  /// Mines every mempool transaction: spent coins leave the confirmed set
  /// and the outputs paying [roots] join it.
  void mineMempool() {
    tipHeight++;
    for (final tx in mempool.values) {
      for (final i in tx.inputs) {
        confirmed.removeWhere(
          (c) =>
              HEX.encode(c.txid) == HEX.encode(i.prevOut.txid) &&
              c.outIndex == i.prevOut.outIdx,
        );
      }
      for (var n = 0; n < tx.outputs.length; n++) {
        confirmed.add(
          FakeCoin(
            Uint8List.fromList(tx.txid),
            n,
            V2Output.decode(Uint8List.fromList(tx.outputs[n].outputScript)),
            tipHeight,
            1,
          ),
        );
      }
      tx.block = BlockMetadata(height: tipHeight);
      tx.txStatus = TxStatus.TX_STATUS_CONFIRMED;
    }
  }
}

/// A WebSocket transport that records subscriptions.
class FakeSocket implements WalletSocket {
  final sent = <List<int>>[];
  final _controller = StreamController<List<int>>();
  @override
  Stream<List<int>> get messages => _controller.stream;
  @override
  void send(List<int> message) => sent.add(message);
  @override
  Future<void> close() => _controller.close();
}

List<int> txMsg(TxMsgType type, List<int> txid, {TxStatus? status}) => WsMsg(
  tx: MsgTx(msgType: type, txid: txid, txStatus: status),
).writeToBuffer();
