/// Chronik client for Lotus wallets.
///
/// Uses the daemon's unified bare-root binary Protobuf routes (`/status`,
/// `/branches/utxos`, `/branches/outputs`, `/explorer/blocks/by-height/:height`,
/// `/tx/:txid`, `/broadcast-tx`) and protobuf WebSocket subscriptions for
/// change notifications. Browser safe; no `dart:io`.
///
/// Binary Protobuf `bytes` fields stay in raw digest order. Standalone hash
/// URL paths, WebSocket string subscriptions, and RPC text helpers follow the
/// client's [LotusNodeHashOrder] (reversed by default; derived from
/// `rpc_genesis_byte_order` for registered network profiles).
library;

import 'dart:typed_data';

import 'package:fixnum/fixnum.dart' show Int64;
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:meta/meta.dart';

import 'src/chronik/chronik.pb.dart' as pb;
import 'src/chronik/confirmed_coverage.dart';
import 'src/chronik/lotus_index.pb.dart' as li;
import 'src/chronik/output_status.dart';
import 'src/v2/bytes.dart';
import 'src/v2/fees.dart';
import 'src/v2/network.dart';
import 'src/v2/node_hash_order.dart';
import 'src/v2/public_testnet.dart';
import 'src/v2/regtest.g.dart';
import 'src/v2/signing_profiles.g.dart';
import 'src/v2/transaction.dart';
import 'src/v2/transfer_rules.dart';

export 'src/chronik/chronik.pb.dart';
export 'src/chronik/lotus_index.pb.dart';
export 'src/chronik/ws_transaction.dart';
export 'src/v2/node_hash_order.dart'
    show LotusNodeHashOrder, lotusNodeHashOrder;

/// A non-successful Chronik response. [code] is the `LotusError.code`
/// (for example `stale_cursor` or `stale_snapshot`), or null for core Chronik
/// protobuf routes, whose daemon message is in [message].
class ChronikV2Exception implements Exception {
  final int statusCode;
  final String? code;
  final String message;
  ChronikV2Exception(this.statusCode, this.code, this.message);

  /// The node read a broadcast and did not take it. Any other error, or
  /// "already known", does not say what became of the transaction.
  bool get isRefusal =>
      statusCode == 400 &&
      message != 'Invalid error response' &&
      !message.toLowerCase().contains('already');

  @override
  String toString() =>
      'ChronikV2Exception($statusCode${code == null ? '' : ' $code'}): $message';
}

/// The roots that a mint names and that all its coins carry, and those of them
/// that stand beside an owner. A mint that [burned] all its coins says nothing.
typedef _NamedByMint = ({
  Set<String> all,
  Set<String> besideOwner,
  bool burned,
});

/// The broadcast reply did not confirm the locally signed transaction.
class BroadcastConfirmationException implements Exception {
  const BroadcastConfirmationException();

  @override
  String toString() =>
      'The wallet could not confirm that the payment was sent.';
}

/// An output observed through `/branches/utxos`.
class V2ChronikUtxo {
  final Uint8List txid;
  final int outIndex;
  final V2Output output;

  /// Confirmed block height, or -1 while pending.
  final int height;

  /// Confirmed block digest. Empty while pending.
  final Uint8List blockId;
  final pb.TxStatus status;
  bool get isConfirmed => status == pb.TxStatus.TX_STATUS_CONFIRMED;

  /// Position 0 in its block. Chronik reports no explicit coinbase flag.
  final bool isCoinbase;

  /// First block in which anyone may claim this coin, if the node reports it.
  final BigInt? expiryHeight;

  V2ChronikUtxo(
    this.txid,
    this.outIndex,
    this.output,
    this.height,
    this.blockId,
    this.isCoinbase, {
    this.expiryHeight,
    this.status = pb.TxStatus.TX_STATUS_CONFIRMED,
  });
}

class V2UtxoPage {
  final int tipHeight;
  final Uint8List? tip;
  final List<V2ChronikUtxo> utxos;

  /// Confirmed-view records before subtracting pending spends.
  final List<V2ChronikUtxo>? _confirmedUtxos;
  Iterable<V2ChronikUtxo> get confirmedUtxos =>
      _confirmedUtxos ?? utxos.where((coin) => coin.isConfirmed);
  Iterable<V2ChronikUtxo> get unconfirmedUtxos =>
      utxos.where((coin) => !coin.isConfirmed);

  /// Outpoints reserved by a pending or frozen transaction in this scan.
  final Set<String> unconfirmedSpentOutpoints;

  /// Records this client cannot rebuild exactly, such as stateful outputs.
  final int unsupported;
  V2UtxoPage(
    this.tipHeight,
    this.tip,
    this.utxos,
    this.unsupported, {
    List<V2ChronikUtxo>? confirmedUtxos,
    this.unconfirmedSpentOutpoints = const {},
  }) : _confirmedUtxos = confirmedUtxos;
}

class _SpendableBranchScan {
  final coins = <String, V2ChronikUtxo>{};
  final pendingSpends = <String>{};
  int unsupported = 0;

  V2UtxoPage result(int tipHeight, Uint8List? tip) => V2UtxoPage(
    tipHeight,
    tip,
    [
      for (final entry in coins.entries)
        if (!pendingSpends.contains(entry.key)) entry.value,
    ],
    unsupported,
    confirmedUtxos: [
      for (final coin in coins.values)
        if (coin.isConfirmed) coin,
    ],
    unconfirmedSpentOutpoints: Set.unmodifiable(pendingSpends),
  );
}

/// Fee parameters and the authoritative tip reported in the same status response.
final class ChronikFeeQuote extends FeeParameters {
  final ({int height, String blockId}) reportedTip;

  const ChronikFeeQuote({
    required super.relayAtomsPerKcu,
    required super.floorAtomsPerKcu,
    required super.dustLimitAtoms,
    required this.reportedTip,
  });
}

/// An outpoint in wire order.
class V2Outpoint {
  final Uint8List txid;
  final int outIndex;

  /// Whether the transaction spent this outpoint under the expiry rule.
  final bool isExpiredSpend;

  V2Outpoint(this.txid, this.outIndex, {this.isExpiredSpend = false});
  String get key => '${HEX.encode(txid)}:$outIndex';
}

/// A transaction from `/tx/:txid` (mempool or confirmed).
class V2ChronikTx {
  final Uint8List txid;
  final int version;

  /// Native outputs in order; null where the output is not a native frame.
  final List<V2Output?> outputs;

  /// Input records in wire order, including inputs that spend no coin.
  final List<pb.TxInput> inputs;

  /// Outpoints spent by this transaction. A mint's identifier is not a coin.
  final List<V2Outpoint> spent;
  final int? height;
  final pb.TxStatus status;
  V2ChronikTx(
    this.txid,
    this.version,
    this.outputs,
    this.spent,
    this.height, {
    this.inputs = const [],
    pb.TxStatus? status,
  }) : status = status ?? effectiveTxStatus(null, confirmed: height != null);
  bool get isConfirmed => height != null;
}

/// The view identity shared by every page in one wallet inventory scan.
class _UtxoView {
  final int height;
  final String? tip;
  final String chainId;
  final String profileId;
  final String genesis;
  final int generation;
  final String serviceEpoch;

  _UtxoView.fromSnapshot(li.LotusSnapshot snapshot, {required bool requireTip})
    : height = snapshot.height.toInt(),
      tip = snapshot.tip.isEmpty ? null : HEX.encode(snapshot.tip),
      chainId = HEX.encode(snapshot.chainId),
      profileId = HEX.encode(snapshot.profileId),
      genesis = HEX.encode(snapshot.genesis),
      generation = snapshot.generation.toInt(),
      serviceEpoch = HEX.encode(snapshot.serviceEpoch) {
    if (height < 0 ||
        (tip != null && !ChronikV2Client._hexHash.hasMatch(tip!)) ||
        (requireTip && tip == null)) {
      throw StateError('Chronik returned an invalid output view');
    }
  }

  bool matches(_UtxoView other) =>
      height == other.height &&
      tip == other.tip &&
      chainId == other.chainId &&
      profileId == other.profileId &&
      genesis == other.genesis &&
      generation == other.generation &&
      serviceEpoch == other.serviceEpoch;
}

/// Independently supplied pins for a local regtest wallet connection.
final class ChronikRegtestProfile {
  final LotusWalletProfile wallet;
  final String genesis;
  final String indexProfile;
  final String blockOne;
  final LotusNodeHashOrder nodeHashOrder;

  ChronikRegtestProfile({
    required this.wallet,
    required this.genesis,
    required this.indexProfile,
    required this.blockOne,
    LotusNodeHashOrder? nodeHashOrder,
  }) : nodeHashOrder = nodeHashOrder ?? wallet.nodeHashOrder {
    if (wallet.network != V2Network.regtest ||
        ![
          genesis,
          indexProfile,
          blockOne,
        ].every((hash) => ChronikV2Client._hexHash.hasMatch(hash))) {
      throw ArgumentError('Expected regtest and 32-byte digest-order pins');
    }
  }
}

class ChronikV2Client {
  final Uri _base;
  final http.Client _http;
  final bool _ownsHttp;
  final LotusNodeHashOrder nodeHashOrder;
  final Duration timeout;
  final String? regtestCheckpointRpc;
  final ChronikRegtestProfile? regtestProfile;

  /// The network of the hosted wallet gateway, or null for a direct node.
  final V2Network? publicNetwork;

  /// Testnet: block 1. Mainnet: the genesis block. Both in Chronik order.
  final String? _publicCheckpoint;

  /// Testnet pins the registry index profile. Mainnet has none in the
  /// registry, so the first status or snapshot whose chain id and genesis
  /// match supplies it, and every later one must repeat it.
  String? _publicIndexProfile;

  static const publicTestnetGateway = 'https://wallet.lotus.net';
  static const _publicTestnetPath = '/api/v1/chronik/';
  static const _publicMainnetPath = '/mainnet/api/v1/chronik/';
  static final _snapshotHex = RegExp(r'^[0-9a-f]{2,2048}$');
  static final _hexHash = RegExp(r'^[0-9a-f]{64}$');
  static final _blockHeight = RegExp(r'^(?:0|[1-9][0-9]*|[+-][0-9]+)$');
  static final _blockAmount = RegExp(r'^(0|[1-9][0-9]*)$');
  static final _blockAmountLimit = BigInt.one << 128;

  bool get isPublic => publicNetwork != null;

  String? get checkpoint => isPublic ? _publicCheckpoint : regtestCheckpointRpc;

  bool get _isMainnet => publicNetwork == V2Network.mainnet;
  String get _publicChainId =>
      _isMainnet ? mainnetSigningChainId : publicTestnetChainId;
  String get _publicGenesis =>
      _isMainnet ? mainnetGenesisChronik : publicTestnetGenesis;
  String get _publicName =>
      _isMainnet ? mainnetSigningNetworkName : testnetSigningNetworkName;

  String get nativeExplorerBase =>
      _base.toString().replaceFirst(RegExp(r'/$'), '');

  /// Format a 32-byte raw digest for this client's standalone hash text paths.
  String formatRpcHash(List<int> digest) => nodeHashOrder.formatDigest(digest);

  /// Parse a standalone 32-byte hash in this client's text order to digest bytes.
  Uint8List parseRpcHash(String hex) => nodeHashOrder.parseDigest(hex);

  ChronikV2Client(
    String url, {
    http.Client? client,
    String? regtestCheckpointRpc,
    LotusNodeHashOrder nodeHashOrder = lotusNodeHashOrder,
    Duration timeout = const Duration(seconds: 30),
  }) : this._regtest(
         url,
         client: client,
         regtestCheckpointRpc: regtestCheckpointRpc,
         nodeHashOrder: nodeHashOrder,
         timeout: timeout,
       );

  ChronikV2Client._regtest(
    String url, {
    required http.Client? client,
    required this.regtestCheckpointRpc,
    required this.nodeHashOrder,
    required this.timeout,
    this.regtestProfile,
  }) : publicNetwork = null,
       _publicCheckpoint = null,
       _publicIndexProfile = null,
       _base = _regtestBase(url, regtestCheckpointRpc),
       _http = client ?? http.Client(),
       _ownsHttp = client == null;

  static Uri _regtestBase(String url, String? checkpoint) {
    final base = Uri.parse(url.endsWith('/') ? url : '$url/');
    if (!['http', 'https'].contains(base.scheme) ||
        base.host.isEmpty ||
        base.userInfo.isNotEmpty ||
        base.hasQuery ||
        base.hasFragment) {
      throw ArgumentError('Expected an HTTP(S) Chronik base URL');
    }
    if (checkpoint != null &&
        (!_hexHash.hasMatch(checkpoint) ||
            !const {'localhost', '127.0.0.1', '::1'}.contains(base.host))) {
      throw ArgumentError('Pinned Chronik requires loopback and block 1');
    }
    return base;
  }

  /// Opens a loopback connection after verifying its binding and block pins.
  static Future<ChronikV2Client> openPinnedRegtest(
    String url, {
    required ChronikRegtestProfile profile,
    LotusNodeHashOrder? nodeHashOrder,
    http.Client? client,
    Duration timeout = const Duration(seconds: 30),
  }) async {
    final order = nodeHashOrder ?? profile.nodeHashOrder;
    final chronik = ChronikV2Client._regtest(
      url,
      client: client,
      regtestProfile: profile,
      regtestCheckpointRpc: order.formatDigest(HEX.decode(profile.blockOne)),
      nodeHashOrder: order,
      timeout: timeout,
    );
    try {
      await chronik.verifyIdentity();
      return chronik;
    } catch (_) {
      chronik.close();
      rethrow;
    }
  }

  /// The public wallet gateway becomes usable when the reset profile has an
  /// approved index identity and block-one checkpoint.
  ChronikV2Client.publicTestnet({
    http.Client? client,
    Duration timeout = const Duration(seconds: 30),
    LotusNodeHashOrder? nodeHashOrder,
  }) : this._public(
         V2Network.testnet,
         client: client,
         timeout: timeout,
         checkpoint: publicTestnetBlockOne,
         indexProfile: publicTestnetIndexProfile,
         nodeHashOrder:
             nodeHashOrder ??
             LotusNodeHashOrder.fromProfile(publicTestnetRpcGenesisByteOrder),
       );

  @visibleForTesting
  ChronikV2Client.publicTestnetFixture({
    required http.Client client,
    required String blockOne,
    required String indexProfile,
    LotusNodeHashOrder? nodeHashOrder,
  }) : this._public(
         V2Network.testnet,
         client: client,
         timeout: const Duration(seconds: 30),
         checkpoint: blockOne,
         indexProfile: indexProfile,
         nodeHashOrder:
             nodeHashOrder ??
             LotusNodeHashOrder.fromProfile(publicTestnetRpcGenesisByteOrder),
       );

  /// The hosted mainnet gateway, pinned to the genesis block only so it works
  /// while the tip is still height 0.
  ChronikV2Client.publicMainnet({
    http.Client? client,
    Duration timeout = const Duration(seconds: 30),
  }) : this._public(
         V2Network.mainnet,
         client: client,
         timeout: timeout,
         checkpoint: mainnetGenesisChronik,
         indexProfile: null,
         nodeHashOrder: LotusNodeHashOrder.fromProfile(
           mainnetSigningRpcGenesisByteOrder,
         ),
       );

  @visibleForTesting
  ChronikV2Client.publicMainnetFixture({required http.Client client})
    : this.publicMainnet(client: client);

  ChronikV2Client._public(
    V2Network this.publicNetwork, {
    required http.Client? client,
    required this.timeout,
    required String? checkpoint,
    required String? indexProfile,
    required this.nodeHashOrder,
  }) : _publicCheckpoint = checkpoint,
       _publicIndexProfile = indexProfile,
       regtestCheckpointRpc = null,
       regtestProfile = null,
       _base = Uri.parse(
         '$publicTestnetGateway${publicNetwork == V2Network.mainnet ? _publicMainnetPath : _publicTestnetPath}',
       ),
       _http = client ?? http.Client(),
       _ownsHttp = client == null;

  /// `ws(s)://.../ws`, for the caller's WebSocket transport.
  Uri get webSocketUri => _base
      .replace(scheme: _base.scheme == 'https' ? 'wss' : 'ws')
      .resolve('ws');

  /// Subscribe to a branch root.
  Uint8List branchSubscription(
    List<int> branchRoot, {
    bool unsubscribe = false,
  }) => v2BranchSubscription(branchRoot, unsubscribe: unsubscribe);

  /// Subscribe to a transaction ID (formatted with this client's
  /// [nodeHashOrder]).
  Uint8List txSubscription(List<int> txid, {bool unsubscribe = false}) =>
      lotusTxSubscription(txid, order: nodeHashOrder, unsubscribe: unsubscribe);

  /// Validate a local instance before disclosing wallet branch roots or signing.
  /// The active registry pins the network. The operator independently supplies
  /// block 1 in RPC byte order to distinguish two instances of this regtest.
  Future<void> verifyIdentity() async {
    if (isPublic) {
      await _publicSnapshot();
      return;
    }
    final checkpoint = regtestCheckpointRpc;
    if (checkpoint == null) return;
    final state = await status();
    if (!state.ready ||
        !state.hasBinding() ||
        !_matchesRegtestBinding(state.binding)) {
      throw StateError(
        'Connected node does not match the Lotus regtest profile',
      );
    }
    final checkpointHash = HEX.encode(nodeHashOrder.parseDigest(checkpoint));
    for (final (height, hash) in [
      (0, regtestProfile?.genesis ?? regtestGenesisChronik),
      (1, checkpointHash),
    ]) {
      final block = pb.Block.fromBuffer(await _protobuf('block/$height'));
      final info = block.blockInfo;
      if (info.height != height || HEX.encode(info.hash) != hash) {
        throw StateError(
          'Connected node does not match the Lotus regtest checkpoint',
        );
      }
    }
  }

  bool _matchesPublicBinding(li.LotusBinding binding) => _matchesPublicIdentity(
    binding.chainId,
    binding.genesis,
    binding.profileId,
  );

  bool _matchesPublicIdentity(
    List<int> chainId,
    List<int> genesis,
    List<int> indexProfile,
  ) {
    if (HEX.encode(chainId) != _publicChainId ||
        HEX.encode(genesis) != _publicGenesis ||
        indexProfile.length != 32) {
      return false;
    }
    final profile = HEX.encode(indexProfile);
    return profile == (_publicIndexProfile ??= profile);
  }

  bool _matchesRegtestBinding(li.LotusBinding binding) =>
      _matchesRegtestIdentity(
        binding.chainId,
        binding.genesis,
        binding.profileId,
      );

  bool _matchesPublicSnapshot(li.LotusSnapshot snapshot) =>
      _matchesPublicIdentity(
        snapshot.chainId,
        snapshot.genesis,
        snapshot.profileId,
      );

  bool _matchesRegtestSnapshot(li.LotusSnapshot snapshot) =>
      _matchesRegtestIdentity(
        snapshot.chainId,
        snapshot.genesis,
        snapshot.profileId,
      );

  bool _matchesRegtestIdentity(
    List<int> chainId,
    List<int> genesis,
    List<int> indexProfile,
  ) {
    final profile = regtestProfile;
    final expectedChainId = profile == null
        ? regtestSigningDomain
        : HEX.encode(profile.wallet.chainId);
    return HEX.encode(chainId) == expectedChainId &&
        HEX.encode(genesis) == (profile?.genesis ?? regtestGenesisChronik) &&
        HEX.encode(indexProfile) ==
            (profile?.indexProfile ?? regtestChronikIndexProfile);
  }

  /// Validated public gateway status and the token used to verify its checkpoint.
  Future<({String token, li.LotusStatusResponse status})>
  verifiedPublicSnapshot() async {
    if (!isPublic) {
      throw StateError('A public gateway client is required');
    }
    final snapshot = await _publicSnapshot();
    return (token: snapshot.token, status: snapshot.status);
  }

  Future<({String token, _UtxoView view, li.LotusStatusResponse status})>
  _publicSnapshot() async {
    final st = await status();
    if (!st.ready || !st.hasBinding() || !_matchesPublicBinding(st.binding)) {
      throw StateError(
        'Connected node does not match the $_publicName profile',
      );
    }
    String? token;
    _UtxoView? view;
    // Mainnet is pinned to its genesis block alone; testnet also to block 1.
    for (final (height, expected) in [
      (0, _publicGenesis),
      if (!_isMainnet) (1, _publicCheckpoint),
    ]) {
      final path = 'explorer/blocks/by-height/$height';
      final resp = li.LotusBlockResponse.fromBuffer(
        await _protobuf(token == null ? path : '$path?snapshot_token=$token'),
      );
      if (!resp.hasSnapshot() ||
          !_matchesPublicSnapshot(resp.snapshot) ||
          !_snapshotHex.hasMatch(resp.snapshotToken)) {
        throw StateError('The Chronik snapshot does not match $_publicName');
      }
      final nextView = _viewOf(resp.snapshot);
      final summary = resp.block.summary;
      if (!resp.hasBlock() ||
          !resp.block.hasSummary() ||
          summary.height.toInt() != height ||
          HEX.encode(summary.blockId) != expected ||
          summary.status != 'confirmed') {
        throw StateError(
          'Connected node does not match the $_publicName checkpoint',
        );
      }
      if (token != null &&
          (resp.snapshotToken != token || !view!.matches(nextView))) {
        throw ChronikV2Exception(
          409,
          'stale_snapshot',
          'Network advanced during checkpoint verification',
        );
      }
      if (nextView.height < height ||
          (nextView.height == height && nextView.tip != expected)) {
        throw StateError(
          'The Chronik snapshot tip does not match the $_publicName checkpoint',
        );
      }
      token = resp.snapshotToken;
      view = nextView;
    }
    return (token: token!, view: view!, status: st);
  }

  Future<http.Response> _request(
    String path,
    Map<String, String> headers, {
    List<int>? body,
  }) {
    if (publicNetwork == V2Network.testnet &&
        (_publicCheckpoint == null || _publicIndexProfile == null)) {
      throw StateError('Lotus testnet is waiting for its reset checkpoint');
    }
    final request =
        http.Request(body == null ? 'GET' : 'POST', _base.resolve(path))
          ..headers.addAll(headers)
          ..followRedirects = false;
    if (body != null) {
      if (isPublic) request.headers['origin'] = publicTestnetGateway;
      request.bodyBytes = body;
    }
    return _http.send(request).then(http.Response.fromStream).timeout(timeout);
  }

  Future<List<int>> _protobuf(String path, {List<int>? body}) async {
    final headers = {
      'accept': 'application/x-protobuf',
      if (body != null) 'content-type': 'application/x-protobuf',
    };
    final r = await _request(path, headers, body: body);
    if (r.statusCode < 200 || r.statusCode >= 300) {
      String? code;
      String? message;
      try {
        final err = li.LotusError.fromBuffer(r.bodyBytes);
        if (err.code.isNotEmpty || err.message.isNotEmpty) {
          code = err.code.isEmpty ? null : err.code;
          message = err.message.isNotEmpty ? err.message : code;
        }
      } catch (_) {}
      if (message == null) {
        try {
          final err = pb.Error.fromBuffer(r.bodyBytes);
          if (err.msg.isNotEmpty) message = err.msg;
        } catch (_) {}
      }
      throw ChronikV2Exception(
        r.statusCode,
        code,
        message ?? 'Invalid error response',
      );
    }
    return r.bodyBytes;
  }

  /// `GET /status`.
  Future<li.LotusStatusResponse> status() async =>
      li.LotusStatusResponse.fromBuffer(await _protobuf('status'));

  /// `GET /explorer/assets/:token_id` — returns verified on-chain asset
  /// metadata when published by the connected Chronik node, or `null` when
  /// unavailable or marked `unknown`.
  Future<li.LotusAssetMetadata?> fetchAssetMetadata(String tokenIdHex) async {
    final lower = tokenIdHex.trim().toLowerCase();
    if (!_hexHash.hasMatch(lower)) return null;
    try {
      final urlHash = formatRpcHash(HEX.decode(lower));
      final resp = li.LotusAssetResponse.fromBuffer(
        await _protobuf('explorer/assets/$urlHash'),
      );
      if (!resp.hasAsset() || !resp.asset.hasMetadata()) return null;
      final meta = resp.asset.metadata;
      if (meta.availability.isEmpty || meta.availability == 'unknown') {
        return null;
      }
      return meta;
    } catch (_) {
      return null;
    }
  }

  /// The roots that the mint scripts of [tokenIdHex] name and that every minted
  /// coin carries. A script can also name a branch for some coins only, as for
  /// the team's vesting. One mint without it shows that. So every mint counts,
  /// not only the first. Some mints let anybody put a coin under the rules
  /// alone. Such a coin is under them too, but the rules must stand beside an
  /// owner somewhere.
  Future<Set<String>> tokenMintRules(String tokenIdHex) async {
    final id = tokenIdHex.toLowerCase();
    if (!_hexHash.hasMatch(id)) return const {};
    try {
      // The mints read before a new block are kept.
      return await acrossBlocks(() => _readMintRules(id));
    } on ChronikV2Exception catch (error) {
      if (error.statusCode == 404) return const {};
      rethrow;
    }
  }

  /// The view that the last answer belonged to. A new one means a new block.
  _UtxoView? _lastView;

  _UtxoView _viewOf(li.LotusSnapshot snapshot, {bool requireTip = true}) =>
      _lastView = _UtxoView.fromSnapshot(snapshot, requireTip: requireTip);

  /// Runs [read] to its end. A new block ends the view that the pages of an
  /// answer belong to. Strangers can add coins to an address and to a token, so
  /// reading them can take longer than the time to the next block. So [read]
  /// starts again after a block. Only a node that shows no new block uses up
  /// [restarts]. With 0 it never starts again.
  Future<T> acrossBlocks<T>(Future<T> Function() read, {int restarts = 3}) =>
      _acrossBlocks(() => read().asStream(), restarts: restarts).first;

  Stream<T> _acrossBlocks<T>(
    Stream<T> Function() read, {
    int restarts = 3,
  }) async* {
    var left = restarts;
    for (var blocks = 0; ;) {
      final before = _lastView;
      try {
        await for (final item in read()) {
          yield item;
        }
        return;
      } on ChronikV2Exception catch (error) {
        final now = _lastView;
        if (now != null && !(before?.matches(now) ?? false)) {
          left = restarts;
          blocks++;
        }
        if (left == 0 ||
            blocks > 100 ||
            !const {
              'stale_cursor',
              'stale_snapshot',
              'index_unavailable',
            }.contains(error.code)) {
          rethrow;
        }
        left--;
        await Future<void>.delayed(
          Duration(milliseconds: 75 * (restarts - left)),
        );
      }
    }
  }

  Future<Set<String>> _readMintRules(String id) async {
    final path = 'explorer/assets/${formatRpcHash(HEX.decode(id))}/events';
    Set<String>? rules;
    final besideOwner = <String>{};
    li.LotusAssetEventsResponse? page;
    do {
      final query = Uri(
        queryParameters: {
          'page_size': '100',
          if (page != null) 'snapshot_token': page.snapshotToken,
          if (page != null) 'cursor': page.nextCursor,
        },
      ).query;
      page = li.LotusAssetEventsResponse.fromBuffer(
        await _protobuf('$path?$query'),
      );
      if (page.hasSnapshot()) _viewOf(page.snapshot, requireTip: false);
      final mints = [
        for (final event in page.items)
          if (event.hasMintInput && event.mintedUnits != '0')
            event.location.txid,
      ];
      for (var i = 0; i < mints.length; i += 10) {
        for (final named in await Future.wait(
          mints.skip(i).take(10).map((txid) async {
            final key = '$id:${HEX.encode(txid)}';
            final named =
                _namedByMint[key] ?? await _rulesNamedByMint(id, txid);
            // An empty answer can be a failed read. It ends the reading anyway.
            if (named.burned || named.all.isNotEmpty) _namedByMint[key] = named;
            return named;
          }),
        )) {
          if (named.burned) continue;
          besideOwner.addAll(named.besideOwner);
          rules = rules?.intersection(named.all) ?? named.all;
        }
        if (rules?.isEmpty ?? false) return const {};
      }
    } while (page.nextCursor.isNotEmpty);
    return rules?.intersection(besideOwner) ?? const {};
  }

  /// By token and transaction. A transaction never changes, so it is read once.
  final _namedByMint = <String, _NamedByMint>{};

  Future<_NamedByMint> _rulesNamedByMint(String id, List<int> txid) async {
    final minted = await tx(txid);
    final script = minted.inputs
        .where((input) => input.isMint && HEX.encode(input.prevOut.txid) == id)
        .map((input) => HEX.encode(input.inputScript))
        .firstOrNull;
    final coins = [
      for (final output in minted.outputs)
        if (output != null &&
            output.hasToken &&
            !output.isBurn &&
            output.value > BigInt.zero &&
            HEX.encode(output.tokenId!) == id)
          output,
    ];
    if (coins.isEmpty) {
      final unread = minted.outputs.isEmpty || minted.outputs.contains(null);
      return (all: <String>{}, besideOwner: <String>{}, burned: !unread);
    }
    // The minter may put any branch on the coins. Only one that the mint script
    // names can be a rule.
    final all = {
      for (final root in coins.first.branches.map(HEX.encode))
        if ((script?.contains(root) ?? false) &&
            coins.every((coin) => _carries(coin.branches, coin.paths, root)))
          root,
    };
    final shared = coins.any((coin) => coin.paths.any((p) => p.length > 1));
    return (all: all, besideOwner: shared ? all : <String>{}, burned: false);
  }

  /// Whether every way to spend a coin needs [root].
  static bool _carries(
    List<List<int>> branches,
    Iterable<List<int>> paths,
    String root,
  ) => paths.every((path) => path.any((i) => HEX.encode(branches[i]) == root));

  /// Whether all coins of [tokenIdHex] are under the transfer rules
  /// [rulesRoot]. The mints prove it ([tokenMintRules]), and after them a chain
  /// of upgrades that the old rules' own key signed ([rulesReplacedBy]). Rules
  /// of the token that merely let the coins go, as a launch lock does, prove
  /// nothing about the next ones.
  Future<bool> tokenHasTransferRules(
    String tokenIdHex,
    String rulesRoot,
  ) async {
    final id = tokenIdHex.toLowerCase();
    final minted = await tokenMintRules(id);
    if (minted.isEmpty) return false;
    final seen = <String>{};
    Future<bool> prove(String root) async {
      if (minted.contains(root)) return true;
      if (!seen.add(root)) return false;
      await for (final wire in _transactionsUnderRules(id, root)) {
        final before = rulesReplacedBy(wire, id, root);
        if (before != null && await prove(before)) return true;
      }
      return false;
    }

    return prove(rulesRoot.toLowerCase());
  }

  /// The mined transactions that made coins of the token under these rules.
  /// The pages are not in the order of the chain. The oldest transaction so far
  /// goes first: rules start with the oldest one, and later there can be many
  /// thousands.
  Stream<Uint8List> _transactionsUnderRules(String id, String root) async* {
    Future<Uint8List> raw(List<int> txid) async => Uint8List.fromList(
      pb.RawTx.fromBuffer(
        await _protobuf('raw-tx/${formatRpcHash(txid)}'),
      ).rawTx,
    );
    final later = <({List<int> txid, Int64 height})>[];
    final seen = <String>{};
    Int64? oldest;
    Stream<li.BranchQueryResponse> pages() async* {
      li.BranchQueryResponse? page;
      do {
        final query = li.BranchQueryRequest(
          anyBranch: [HEX.decode(root)],
          pageSize: 100,
          cursor: page?.nextCursor ?? '',
        );
        page = li.BranchQueryResponse.fromBuffer(
          await _protobuf(
            page == null
                ? 'branches/outputs'
                : 'branches/outputs?snapshot_token=${page.snapshotToken}',
            body: query.writeToBuffer(),
          ),
        );
        if (page.hasSnapshot()) _viewOf(page.snapshot, requireTip: false);
        yield page;
      } while (page.nextCursor.isNotEmpty);
    }

    await for (final page in _acrossBlocks(pages)) {
      final made = [
        for (final li.BranchMatch(record: coin) in page.items)
          if (coin.hasCreation() &&
              coin.hasToken &&
              HEX.encode(coin.tokenId) == id &&
              !coin.value.isZero &&
              !coin.isBurn &&
              _carries(coin.branches, coin.paths.map((p) => p.indices), root))
            (txid: coin.txid, height: coin.creation.height),
      ]..sort((a, b) => a.height.compareTo(b.height));
      for (final tx in made) {
        if (!seen.add(HEX.encode(tx.txid))) continue;
        if (oldest != null && tx.height > oldest) {
          later.add(tx);
          continue;
        }
        oldest = tx.height;
        yield await raw(tx.txid);
      }
    }
    later.sort((a, b) => a.height.compareTo(b.height));
    for (final tx in later) {
      yield await raw(tx.txid);
    }
  }

  /// Read a [ChronikFeeQuote] from one status response.
  /// The quote must match the reported authoritative tip, including its block
  /// ID when provided by the server.
  /// Pinned connections also check the chain binding.
  Future<FeeParameters> feeParameters() async {
    final reply = await status();
    final rate = reply.feeRate;
    final relay = BigInt.parse(rate.atomsPerKcu.toStringUnsigned());
    final floor = BigInt.parse(rate.floorAtomsPerKcu.toStringUnsigned());
    final dust = BigInt.parse(reply.dustLimitAtoms.toStringUnsigned());
    if (!reply.ready ||
        !reply.hasFeeRate() ||
        !reply.hasDustLimitAtoms() ||
        floor == BigInt.zero ||
        floor > relay ||
        dust == BigInt.zero) {
      throw const FormatException(
        'The payment fee is unavailable. Try again in a moment.',
      );
    }
    if (!reply.hasAuthoritativeAnchor() ||
        reply.authoritativeAnchor.blockId.length != 32 ||
        reply.authoritativeAnchor.height != rate.height ||
        (rate.hasBlockId() &&
            HEX.encode(rate.blockId) !=
                HEX.encode(reply.authoritativeAnchor.blockId))) {
      throw StateError('The payment fee does not match the connected network');
    }
    if (isPublic || regtestCheckpointRpc != null) {
      final matchesBinding = isPublic
          ? _matchesPublicBinding(reply.binding)
          : _matchesRegtestBinding(reply.binding);
      if (!matchesBinding) {
        throw StateError(
          'The payment fee does not match the connected network',
        );
      }
    }
    return ChronikFeeQuote(
      relayAtomsPerKcu: relay,
      floorAtomsPerKcu: floor,
      dustLimitAtoms: dust,
      reportedTip: (
        height: reply.authoritativeAnchor.height.toInt(),
        blockId: HEX.encode(reply.authoritativeAnchor.blockId),
      ),
    );
  }

  /// `GET /blockchain-info`.
  Future<pb.BlockchainInfo> blockchainInfo() async =>
      pb.BlockchainInfo.fromBuffer(await _protobuf('blockchain-info'));

  static BigInt _parseBlockAmount(String text) {
    if (text.length > 39 || !_blockAmount.hasMatch(text)) {
      throw const FormatException('Block total is missing or invalid');
    }
    final value = BigInt.parse(text);
    if (value >= _blockAmountLimit) {
      throw const FormatException('Block total exceeds 128 bits');
    }
    return value;
  }

  bool _matchesBlockSelector(String selector, pb.BlockInfo info) {
    if (info.hash.length != 32 || info.height < 0) return false;
    // Chronik checks for a 32-byte hash before parsing a decimal height.
    final hash = selector.toLowerCase();
    if (_hexHash.hasMatch(hash)) {
      return nodeHashOrder.formatDigest(info.hash) == hash;
    }
    return _blockHeight.hasMatch(selector) &&
        int.tryParse(selector, radix: 10) == info.height;
  }

  /// Exact totals from `GET /block/:hashOrHeight`, including values above 64 bits.
  /// Pass a height or a hash already rendered in the node's RPC text order.
  Future<({BigInt inputs, BigInt coinbase, BigInt outputs, BigInt burned})>
  blockTotals(String hashOrHeight) async {
    final block = pb.Block.fromBuffer(
      await _protobuf('block/${Uri.encodeComponent(hashOrHeight)}'),
    );
    if (!block.hasBlockInfo()) {
      throw const FormatException('Missing block info');
    }
    final info = block.blockInfo;
    if (!_matchesBlockSelector(hashOrHeight, info)) {
      throw const FormatException(
        'Block info does not match the requested block',
      );
    }
    return (
      inputs: _parseBlockAmount(info.sumInputSats),
      coinbase: _parseBlockAmount(info.sumCoinbaseOutputSats),
      outputs: _parseBlockAmount(info.sumNormalOutputSats),
      burned: _parseBlockAmount(info.sumBurnedSats),
    );
  }

  /// Exact block totals for a block hash in digest order.
  Future<({BigInt inputs, BigInt coinbase, BigInt outputs, BigInt burned})>
  blockTotalsByHash(List<int> hash) =>
      blockTotals(nodeHashOrder.formatDigest(hash));

  /// Resolved unspent outputs with any of [branchRoots] at any position.
  /// The confirmed portion pins one view across every page and root batch.
  /// The first page of each batch separately supplies pending creations.
  /// A new block restarts the entire scan. Without one, a stale view restarts it
  /// up to [maxRestarts] times.
  ///
  /// [pageSize] is the number of records per request (1–100).
  /// [maxPagesPerBatch] bounds each query, independently of page size.
  /// Exceeding the limit fails rather than returning a partial balance.
  /// By default there is no limit: anyone can add coins under a branch, so a
  /// wallet that gives up after some number of them can be stopped by a stranger.
  Future<V2UtxoPage> branchUtxos(
    List<List<int>> branchRoots, {
    int maxRestarts = 3,
    int pageSize = 100,
    int? maxPagesPerBatch,
  }) async {
    RangeError.checkValueInInterval(pageSize, 1, 100, 'pageSize');
    RangeError.checkNotNegative(maxRestarts, 'maxRestarts');
    if (maxPagesPerBatch != null) {
      RangeError.checkValueInInterval(
        maxPagesPerBatch,
        1,
        100000,
        'maxPagesPerBatch',
      );
    }
    final roots = <String, List<int>>{};
    for (final r in branchRoots) {
      if (r.length != 32 || r.any((byte) => byte < 0 || byte > 255)) {
        throw ArgumentError('branch roots are 32 bytes');
      }
      roots[HEX.encode(r)] = Uint8List.fromList(r);
    }
    if (roots.isEmpty) return V2UtxoPage(0, null, [], 0);
    final uniqueHex = roots.keys.toList();
    final uniqueBytes = [for (final h in uniqueHex) roots[h]!];
    return acrossBlocks(
      () => _scanUtxos(uniqueHex, uniqueBytes, pageSize, maxPagesPerBatch),
      restarts: maxRestarts,
    );
  }

  /// Reads branch history through a pinned Chronik transport.
  /// Public callers supply the token from [verifiedPublicSnapshot].
  Future<li.BranchQueryResponse> pinnedBranchOutputs(
    li.BranchQueryRequest query, {
    String? snapshotToken,
  }) async {
    if (isPublic && snapshotToken == null) {
      throw ArgumentError('Public branch history requires a snapshot token');
    }
    if (!isPublic && regtestProfile == null) {
      throw StateError('A pinned regtest profile is required');
    }
    if (snapshotToken != null && !_snapshotHex.hasMatch(snapshotToken)) {
      throw ArgumentError('Invalid branch snapshot token');
    }
    if (!isPublic) await verifyIdentity();
    final path = snapshotToken == null
        ? 'branches/outputs'
        : 'branches/outputs?snapshot_token=$snapshotToken';
    final page = li.BranchQueryResponse.fromBuffer(
      await _protobuf(path, body: query.writeToBuffer()),
    );
    final matchesSnapshot =
        page.hasSnapshot() &&
        (isPublic
            ? _matchesPublicSnapshot(page.snapshot)
            : _matchesRegtestSnapshot(page.snapshot));
    if (!matchesSnapshot ||
        !_snapshotHex.hasMatch(page.snapshotToken) ||
        (snapshotToken != null && page.snapshotToken != snapshotToken)) {
      throw StateError('Chronik branch history belongs to another view');
    }
    _viewOf(page.snapshot);
    requireCompleteConfirmedCoverage(page);
    return page;
  }

  /// Queries spendable UTXOs at a caller-selected snapshot. Used when
  /// a multi-step discovery flow must read notifications and destinations from
  /// the same canonical view.
  Future<V2UtxoPage> branchUtxosAtSnapshot(
    List<List<int>> branchRoots, {
    required String snapshotToken,
  }) async {
    if (branchRoots.isEmpty) {
      return V2UtxoPage(0, null, const [], 0);
    }
    if (branchRoots.any((root) => root.length != 32) ||
        !_snapshotHex.hasMatch(snapshotToken)) {
      throw ArgumentError('Invalid branch root or snapshot token');
    }
    if (regtestProfile != null) await verifyIdentity();
    final scan = _SpendableBranchScan();
    _UtxoView? view;
    final uniqueMap = <String, List<int>>{
      for (final r in branchRoots) HEX.encode(r): Uint8List.fromList(r),
    };
    final uniqueHex = uniqueMap.keys.toList();
    // The hosted gateway caps a branch query at 64 roots.
    final batchSize = isPublic ? 64 : 100;
    for (var start = 0; start < uniqueHex.length; start += batchSize) {
      final batchHex = uniqueHex.sublist(
        start,
        (start + batchSize).clamp(0, uniqueHex.length),
      );
      final batchBytes = [for (final h in batchHex) uniqueMap[h]!];
      String? cursor;
      final seenCursors = <String>{};
      while (true) {
        final req = li.BranchQueryRequest(
          anyBranch: batchBytes,
          pageSize: 100,
          includeBurn: false,
          cursor: cursor ?? '',
        );
        final page = li.BranchQueryResponse.fromBuffer(
          await _protobuf(
            'branches/utxos?snapshot_token=$snapshotToken',
            body: req.writeToBuffer(),
          ),
        );
        final snapshotMatches =
            page.hasSnapshot() &&
            (isPublic
                ? _matchesPublicSnapshot(page.snapshot)
                : _matchesRegtestSnapshot(page.snapshot));
        if (page.snapshotToken != snapshotToken || !snapshotMatches) {
          throw StateError('Chronik changed the pinned payment-code snapshot');
        }
        if (isPublic || regtestProfile != null) {
          requireCompleteConfirmedCoverage(page);
        }
        final observed = _viewOf(page.snapshot);
        if (view != null && !view.matches(observed)) {
          throw StateError('Chronik changed the pinned payment-code snapshot');
        }
        view = observed;
        _collectSpendablePage(
          scan,
          page,
          batchHex,
          view.height,
          firstPage: cursor == null,
          nativeOnly: true,
        );
        final next = page.nextCursor;
        if (page.exhausted && next.isEmpty) break;
        if (next.isEmpty || next.length > 2048 || !seenCursors.add(next)) {
          throw const FormatException('Invalid Chronik UTXO page cursor');
        }
        cursor = next;
      }
    }
    final tip = view?.tip;
    return scan.result(
      view?.height ?? 0,
      tip == null ? null : Uint8List.fromList(HEX.decode(tip)),
    );
  }

  Future<V2UtxoPage> _scanUtxos(
    List<String> rootsHex,
    List<List<int>> rootsBytes,
    int pageSize,
    int? maxPagesPerBatch,
  ) async {
    if (regtestProfile != null) await verifyIdentity();
    final snapshot = isPublic ? await _publicSnapshot() : null;
    // Ordinary public scans use one root per request. Direct regtest supports
    // up to 256 roots per filter.
    final batchSize = isPublic ? 1 : 256;
    final scan = _SpendableBranchScan();
    var view = snapshot?.view;
    for (var start = 0; start < rootsHex.length; start += batchSize) {
      final end = start + batchSize > rootsHex.length
          ? rootsHex.length
          : start + batchSize;
      final batchHex = rootsHex.sublist(start, end);
      final batchBytes = rootsBytes.sublist(start, end);
      String? cursor;
      final cursors = <String>{};
      for (var count = 0; ; count++) {
        if (count == maxPagesPerBatch) {
          throw StateError('Chronik returned too many pages');
        }
        final req = li.BranchQueryRequest(
          anyBranch: batchBytes,
          pageSize: pageSize,
          cursor: cursor ?? '',
        );
        final path = isPublic
            ? 'branches/utxos?snapshot_token=${snapshot!.token}'
            : 'branches/utxos';
        final page = li.BranchQueryResponse.fromBuffer(
          await _protobuf(path, body: req.writeToBuffer()),
        );
        if (isPublic) {
          if (!page.hasSnapshot() ||
              !_matchesPublicSnapshot(page.snapshot) ||
              !_snapshotHex.hasMatch(page.snapshotToken) ||
              page.snapshotToken != snapshot!.token) {
            throw StateError(
              'The Chronik snapshot does not match $_publicName',
            );
          }
        } else if (!page.hasSnapshot()) {
          throw StateError('Chronik returned an invalid output view');
        }
        final nextView = _viewOf(
          page.snapshot,
          requireTip: isPublic || regtestCheckpointRpc != null,
        );
        if (regtestCheckpointRpc != null &&
            !_matchesRegtestSnapshot(page.snapshot)) {
          throw StateError(
            'The Chronik output snapshot belongs to another profile',
          );
        }
        if (view != null && !view.matches(nextView)) {
          if (isPublic) {
            throw StateError('Pinned Chronik output metadata changed');
          }
          throw ChronikV2Exception(
            409,
            'stale_snapshot',
            'Network advanced while reading wallet outputs',
          );
        }
        view = nextView;
        if (isPublic || regtestProfile != null) {
          requireCompleteConfirmedCoverage(page);
        }
        if (isPublic && page.exhausted != page.nextCursor.isEmpty) {
          throw StateError('Chronik returned inconsistent page exhaustion');
        }
        _collectSpendablePage(
          scan,
          page,
          batchHex,
          view.height,
          firstPage: cursor == null,
          nativeOnly: isPublic,
        );
        final next = page.nextCursor;
        if (next.isEmpty) break;
        if (next.length > 2048 || !cursors.add(next)) {
          throw StateError('Chronik returned an invalid page cursor');
        }
        cursor = next;
      }
    }
    final tip = view!.tip;
    return scan.result(
      view.height,
      tip == null ? null : Uint8List.fromList(HEX.decode(tip)),
    );
  }

  static void _collectSpendablePage(
    _SpendableBranchScan scan,
    li.BranchQueryResponse page,
    List<String> roots,
    int tipHeight, {
    required bool firstPage,
    required bool nativeOnly,
  }) {
    for (final entry in checkedBranchOutputs(page, firstPage: firstPage)) {
      final record = entry.match.record;
      final matching = record.branches.map(HEX.encode).where(roots.contains);
      final root = matching.firstOrNull;
      if (root == null) {
        if (!nativeOnly && record.branches.isNotEmpty) {
          throw StateError('Chronik returned an output for a different branch');
        }
        scan.unsupported++;
        continue;
      }
      if (record.txid.length != 32 ||
          record.outIdx < 0 ||
          record.outIdx > 0xffffffff) {
        throw StateError('Chronik returned a malformed unspent output');
      }
      final key = '${HEX.encode(record.txid)}:${record.outIdx}';
      if (record.hasUnconfirmedSpend()) {
        final spender = record.unconfirmedSpend;
        if (spender.txid.length != 32) {
          throw StateError('Chronik returned a malformed pending spender');
        }
        effectiveTxStatus(
          spender.hasTxStatus() ? spender.txStatus : null,
          confirmed: false,
        );
        scan.pendingSpends.add(key);
      }
      if (record.isBurn || record.hasSpend()) {
        scan.unsupported++;
        continue;
      }
      final coin = nativeOnly
          ? _nativeCoin(record, root, entry.status, tipHeight)
          : _utxo(record, entry.status);
      if (coin == null) {
        scan.unsupported++;
        continue;
      }
      if (coin.isConfirmed &&
          (coin.height < 0 ||
              coin.height > tipHeight ||
              coin.blockId.length != 32)) {
        throw StateError('Chronik returned a malformed unspent output');
      }
      if (scan.coins[key] case final previous?) {
        // A direct scan can match a multi-branch output in different batches.
        // Its content must agree. A pending transaction's frozen status can
        // change between these reads, so keep the last observed status.
        if (nativeOnly ||
            previous.height != coin.height ||
            previous.expiryHeight != coin.expiryHeight ||
            previous.isCoinbase != coin.isCoinbase ||
            HEX.encode(previous.blockId) != HEX.encode(coin.blockId) ||
            HEX.encode(previous.output.encode()) !=
                HEX.encode(coin.output.encode())) {
          throw StateError('Chronik repeated an inconsistent unspent output');
        }
      }
      scan.coins[key] = coin;
    }
  }

  static V2ChronikUtxo? _nativeCoin(
    li.LotusOutputRecord record,
    String root,
    pb.TxStatus status,
    int tipHeight,
  ) {
    final hasState = record.flags & V2OutputFlags.hasState != 0;
    if ((record.flags != 0 && record.flags != V2OutputFlags.hasState) ||
        record.hasToken ||
        record.hasState != hasState ||
        record.isBurn ||
        record.isLegacy ||
        record.hasSpend()) {
      return null;
    }
    if (hasState &&
        (record.stateRoot.length != 32 ||
            record.stateRoot.every((byte) => byte == 0))) {
      return null;
    }
    if (record.paths.length != 1 ||
        record.paths.single.indices.length != 1 ||
        record.paths.single.indices.single != 0 ||
        record.branches.length != 1 ||
        HEX.encode(record.branches.single) != root ||
        (record.tokenId.isNotEmpty &&
            record.tokenId.any((byte) => byte != 0))) {
      return null;
    }
    final output = V2Output(
      flags: record.flags,
      value: _confirmedOutputValue(record),
      stateRoot: hasState ? Uint8List.fromList(record.stateRoot) : null,
      branches: [HEX.decode(root)],
      paths: const [
        [0],
      ],
    );
    if (status == pb.TxStatus.TX_STATUS_CONFIRMED &&
        (record.creation.height.toInt() > tipHeight ||
            record.creation.txIndex < 0)) {
      throw StateError('Chronik returned a malformed unspent output');
    }
    return _coinRecord(record, output, status);
  }

  static V2ChronikUtxo? _utxo(li.LotusOutputRecord record, pb.TxStatus status) {
    final flags = record.flags;
    final hasToken = flags & V2OutputFlags.hasToken != 0;
    final hasState = flags & V2OutputFlags.hasState != 0;
    if (record.isLegacy ||
        record.hasState != hasState ||
        (hasState &&
            (record.stateRoot.length != 32 ||
                record.stateRoot.every((byte) => byte == 0))) ||
        (!hasToken &&
            (record.hasToken || record.tokenId.any((byte) => byte != 0)))) {
      return null;
    }
    final output = V2Output(
      flags: flags,
      value: _confirmedOutputValue(record),
      tokenId: hasToken ? Uint8List.fromList(record.tokenId) : null,
      stateRoot: hasState ? Uint8List.fromList(record.stateRoot) : null,
      branches: [for (final b in record.branches) Uint8List.fromList(b)],
      paths: [for (final p in record.paths) p.indices.toList()],
    );
    return _coinRecord(record, output, status);
  }

  static V2ChronikUtxo _coinRecord(
    li.LotusOutputRecord record,
    V2Output output,
    pb.TxStatus status,
  ) {
    final confirmed = status == pb.TxStatus.TX_STATUS_CONFIRMED;
    final creation = record.creation;
    return V2ChronikUtxo(
      Uint8List.fromList(record.txid),
      record.outIdx,
      output,
      confirmed ? creation.height.toInt() : -1,
      confirmed ? Uint8List.fromList(creation.blockId) : Uint8List(0),
      confirmed && creation.txIndex == 0,
      expiryHeight: confirmed ? _coinExpiryHeight(record) : null,
      status: status,
    );
  }

  static BigInt _confirmedOutputValue(li.LotusOutputRecord record) {
    final value = BigInt.parse(record.value.toStringUnsigned());
    if (value > maxMoney) {
      throw StateError('Chronik output amount exceeds the consensus limit');
    }
    return value;
  }

  static BigInt? _coinExpiryHeight(li.LotusOutputRecord record) =>
      record.hasExpiryHeight()
      ? BigInt.parse(record.expiryHeight.toStringUnsigned())
      : null;

  /// `GET /tx/:txid` for an internal wire/digest-order 32-byte [txid].
  ///
  /// The HTTP URL path uses [nodeHashOrder] (node JSON-RPC / display byte order)
  /// while the protobuf response `tx.txid` is verified against the raw digest bytes.
  /// Callers holding a canonical node JSON-RPC / `browser-connect/1` hex txid
  /// should use [txByRpcId].
  Future<V2ChronikTx> tx(List<int> txid) async {
    final requested = List<int>.of(txid, growable: false);
    final t = pb.Tx.fromBuffer(
      await _protobuf('tx/${nodeHashOrder.formatDigest(requested)}'),
    );
    if (HEX.encode(t.txid) != HEX.encode(requested)) {
      throw StateError('Chronik returned a different transaction');
    }
    final outputs = <V2Output?>[];
    for (final o in t.outputs) {
      try {
        outputs.add(
          o.isLegacy
              ? null
              : V2Output.decode(Uint8List.fromList(o.outputScript)),
        );
      } on V2FormatException {
        outputs.add(null);
      }
    }
    return V2ChronikTx(
      Uint8List.fromList(t.txid),
      t.version,
      outputs,
      [
        if (!t.isCoinbase)
          for (final i in t.inputs)
            if (!i.isMint && i.hasPrevOut())
              V2Outpoint(
                Uint8List.fromList(i.prevOut.txid),
                i.prevOut.outIdx,
                isExpiredSpend: i.expiredSpend,
              ),
      ],
      t.hasBlock() ? t.block.height : null,
      inputs: List.unmodifiable(t.inputs),
      status: effectiveTxStatus(
        t.hasTxStatus() ? t.txStatus : null,
        confirmed: t.hasBlock(),
      ),
    );
  }

  /// `GET /tx/:txid` for a canonical node JSON-RPC / `browser-connect/1`
  /// hex [rpcTxid] (converted to internal wire/digest bytes via [nodeHashOrder]).
  Future<V2ChronikTx> txByRpcId(String rpcTxid) =>
      tx(nodeHashOrder.parseDigest(rpcTxid));

  /// `POST /broadcast-tx`. Returns the node's unverified digest-order TxID.
  /// Use [VerifiedChronikBroadcast.broadcastVerified] when signing a payment.
  /// Never retried here: a timeout does not prove the transaction was rejected.
  Future<Uint8List> broadcast(Uint8List wire) async {
    final r = pb.BroadcastTxResponse.fromBuffer(
      await _protobuf(
        'broadcast-tx',
        body: pb.BroadcastTxRequest(rawTx: wire).writeToBuffer(),
      ),
    );
    return Uint8List.fromList(r.txid);
  }

  void close() {
    if (_ownsHttp) _http.close();
  }
}

extension VerifiedChronikBroadcast on ChronikV2Client {
  /// Submits once and checks the returned TxID against the ID of [wire].
  /// [expectedTxid] comes from the signed transaction in protobuf digest order.
  /// A mismatched reply leaves acceptance unknown.
  Future<Uint8List> broadcastVerified(
    Uint8List wire,
    List<int> expectedTxid,
  ) async {
    if (expectedTxid.length != 32) {
      throw ArgumentError('Expected a 32-byte transaction ID');
    }
    final expected = HEX.encode(expectedTxid);
    final reported = await broadcast(wire);
    if (HEX.encode(reported) != expected) {
      throw const BroadcastConfirmationException();
    }
    return reported;
  }

  /// Hands [wire] to the node and finds out what became of it. The answer can
  /// be lost on the way, so it asks for the transaction, and sends the same
  /// bytes again if the node does not have it. That never pays twice.
  ///
  /// Throws a [ChronikV2Exception] only if the node refused the transaction and
  /// does not have it. Throws [BroadcastConfirmationException] if there was no
  /// clear answer: the node may have it.
  Future<Uint8List> broadcastUntilKnown(
    Uint8List wire,
    Uint8List expectedTxid, {
    int attempts = 3,
  }) async {
    for (var attempt = 1; ; attempt++) {
      ChronikV2Exception? refusal;
      try {
        return await broadcastVerified(wire, expectedTxid);
      } on ChronikV2Exception catch (error) {
        if (error.isRefusal) refusal = error;
      } catch (_) {
        // No answer, or one that names another transaction.
      }
      try {
        await tx(expectedTxid);
        return expectedTxid;
      } on ChronikV2Exception catch (error) {
        if (error.statusCode == 404 && refusal != null) throw refusal;
      } catch (_) {
        // Still no answer.
      }
      if (attempt >= attempts) throw const BroadcastConfirmationException();
      await Future<void>.delayed(Duration(seconds: attempt));
    }
  }
}

/// The node's WebSocket group for branch roots (lotusd
/// chronik/native/ext/lotus_v2/groups/groups.cpp).
const _branchSubscriptionType = 'branch';

/// WebSocket subscription to a branch root (both receives and spends).
Uint8List v2BranchSubscription(
  List<int> branchRoot, {
  bool unsubscribe = false,
}) => _encodeBranchSubscription(
  branchRoot,
  scriptType: _branchSubscriptionType,
  unsubscribe: unsubscribe,
);

Uint8List _encodeBranchSubscription(
  List<int> branchRoot, {
  required String scriptType,
  required bool unsubscribe,
}) {
  if (branchRoot.length != 32) throw ArgumentError('branch roots are 32 bytes');
  return pb.WsSub(
    isUnsub: unsubscribe,
    script: pb.WsSubScript(scriptType: scriptType, payload: branchRoot),
  ).writeToBuffer();
}

/// WebSocket subscription to a transaction ID (string field follows [order]).
Uint8List lotusTxSubscription(
  List<int> txid, {
  LotusNodeHashOrder order = lotusNodeHashOrder,
  bool unsubscribe = false,
}) => pb.WsSub(
  isUnsub: unsubscribe,
  txid: pb.WsSubTxId(txid: order.formatDigest(txid)),
).writeToBuffer();

/// WebSocket subscription to block events.
Uint8List v2BlocksSubscription({bool unsubscribe = false}) =>
    pb.WsSub(isUnsub: unsubscribe, blocks: pb.WsSubBlocks()).writeToBuffer();
