import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:collection/collection.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/chronik_v2.dart' as proto;
// The SDK has no public export for its generated profile metadata.
// ignore: implementation_imports
import 'package:lotus_dart/src/v2/regtest.g.dart' as profile;
import 'package:lotus_dart/v2.dart';

const profileId = profile.regtestProfileId;
const caip2 = profile.regtestCaip2;
const genesisRpc = profile.regtestGenesisRpc;
const genesisChronik = profile.regtestGenesisChronik;
const signingDomain = profile.regtestSigningDomain;
const addressHrp = profile.regtestHrp;

// Additional fields from docs/lotus-v2/network-profiles/v1.json.
const sourceCommit = '0464de78596d78db30c769b09f7241ad15a99eb5';
const sourceTree = 'a304ef76fb0082c41de5e3339a88879aa14f823e';
const indexProfile =
    '79cfff930f7bf113d3f301ea962e090aa4da1c2ed04c54ecb91096a33fae3d96';

class WatchProfile {
  const WatchProfile._({
    required this.network,
    required this.label,
    required this.id,
    required this.reference,
    required this.rpcGenesis,
    required this.chronikGenesis,
    required this.domain,
    required this.index,
    required this.commit,
    required this.tree,
  });

  final V2Network network;
  final String label;
  final String id;
  final String reference;
  final String rpcGenesis;
  final String chronikGenesis;
  final String domain;
  final String index;
  final String commit;
  final String tree;
}

const regtestWatchProfile = WatchProfile._(
  network: V2Network.regtest,
  label: 'Isolated regtest',
  id: profileId,
  reference: caip2,
  rpcGenesis: genesisRpc,
  chronikGenesis: genesisChronik,
  domain: signingDomain,
  index: indexProfile,
  commit: sourceCommit,
  tree: sourceTree,
);

// Pinned to the provisional collaborator-testnet/profiles-testnet-2-v1.json
// row. This describes a watch source and grants no signing authority.
const _collaboratorProfileId =
    'lotus-v2-testnet-placeholder-a6d79759-stake-trial';
const collaboratorWatchProfile = WatchProfile._(
  network: V2Network.testnet,
  label: 'Provisional collaborator testnet',
  id: _collaboratorProfileId,
  reference: 'bip122:00000000847b57404820e16c3f539f35',
  rpcGenesis:
      '00000000847b57404820e16c3f539f35b56a75b8312d7d0f0bafa3f971563873',
  chronikGenesis:
      '73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000',
  domain: '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
  index: '7cd89c95aec29cd3bbcf9beda31c959a5442e1f7a52c5457fd608a8ec0e592f4',
  commit: '3249a74ce93f5e5635b96e83fe430ad173a7f6bc',
  tree: '2e6f2f1d5d88a336f164ce6ed893676286b30edf',
);

final _hash = RegExp(r'^[0-9a-f]{64}$');
final _decimal = RegExp(r'^(0|[1-9][0-9]{0,19})$');
final _maxU64 = (BigInt.one << 64) - BigInt.one;
const _nativeAsset =
    '0000000000000000000000000000000000000000000000000000000000000000';

enum FailureKind { invalid, transient, changed, lookup }

class PreviewFailure implements Exception {
  const PreviewFailure(this.message, [this.kind = FailureKind.invalid]);

  final String message;
  final FailureKind kind;
}

void _require(
  bool valid,
  String message, [
  FailureKind kind = FailureKind.invalid,
]) {
  if (!valid) throw PreviewFailure(message, kind);
}

bool _isHash(Object? value) =>
    value is String && value.length == 64 && _hash.hasMatch(value);

V2Address parseReceiveAddress(
  String input, {
  V2Network network = V2Network.regtest,
}) {
  try {
    return V2Address.decode(input.trim(), network: network);
  } on V2AddressException {
    throw PreviewFailure(
      'Enter a valid Lotus V2 ${network.name} receive address.',
    );
  }
}

class NativeTxId {
  NativeTxId.parse(String value) {
    final hex = value.trim().toLowerCase();
    _require(
      _isHash(hex),
      'Enter a 64-character hexadecimal transaction ID.',
      FailureKind.lookup,
    );
    _wire = Uint8List.fromList(HEX.decode(hex));
  }

  late final Uint8List _wire;

  String get hex => HEX.encode(_wire);
}

class WatchConfig {
  WatchConfig({
    required String network,
    required String endpoint,
    required this.checkpoint,
    String selectedProfile = '',
    String address = '',
  }) {
    profile = switch ((network, selectedProfile)) {
      ('regtest', '' || profileId) => regtestWatchProfile,
      ('testnet', _collaboratorProfileId) => collaboratorWatchProfile,
      _ => throw const PreviewFailure(
        'Select isolated regtest or the exact provisional collaborator testnet profile.',
      ),
    };
    _require(
      _isHash(checkpoint),
      'Configure the independently enrolled block-one hash.',
    );
    final uri = Uri.tryParse(endpoint);
    _require(
      uri != null &&
          uri.scheme == 'http' &&
          uri.host == '127.0.0.1' &&
          uri.hasPort &&
          uri.port > 0 &&
          uri.port <= 65535 &&
          uri.userInfo.isEmpty &&
          !uri.hasQuery &&
          !uri.hasFragment &&
          (uri.path.isEmpty || uri.path == '/'),
      'Configure a private http://127.0.0.1:PORT Chronik source.',
    );
    this.endpoint = uri!.replace(path: '/');
    this.address = address.isEmpty
        ? null
        : parseReceiveAddress(address, network: profile.network);
  }

  final String checkpoint;
  late final WatchProfile profile;
  late final Uri endpoint;
  late final V2Address? address;
}

typedef ChainAnchor = ({
  int height,
  String tip,
  String generation,
  String epoch,
});
typedef WatchBalance = ({
  ChainAnchor anchor,
  BigInt atoms,
  int outputCount,
  int stateCount,
});
typedef WatchTransaction = ({NativeTxId id, int? height, int outputs});
typedef FixtureFeePolicy = ({
  int rpcAdmission,
  int p2pRelay,
  int minRelay,
  int mempoolMin,
});

class _ReadBudget {
  static const limit = Duration(seconds: 12);
  static const requestLimit = 48;
  static const pageLimit = 12;
  static const responseLimit = 1024 * 1024;

  final _elapsed = Stopwatch()..start();
  int requests = 0;
  int pages = 0;

  Duration nextRequest() {
    final remaining = limit - _elapsed.elapsed;
    _require(
      ++requests <= requestLimit && remaining > Duration.zero,
      'Chronik exceeded the read budget. Refresh to try again.',
      FailureKind.transient,
    );
    const requestTimeout = Duration(seconds: 3);
    return remaining < requestTimeout ? remaining : requestTimeout;
  }
}

class WatchReader {
  WatchReader(this.config, this._client);

  final WatchConfig config;
  final http.Client _client;

  Future<http.Response> _request(
    _ReadBudget budget,
    String path, {
    Map<String, Object?>? body,
  }) async {
    final timeout = budget.nextRequest();
    final abort = Completer<void>();
    final request = http.AbortableRequest(
      body == null ? 'GET' : 'POST',
      config.endpoint.resolve(path),
      abortTrigger: abort.future,
    )..followRedirects = false;
    request.headers['cache-control'] = 'no-store';
    if (body != null) {
      request.headers['content-type'] = 'application/json';
      request.body = jsonEncode(body);
    }

    Future<http.Response> send() async {
      final response = await _client.send(request);
      final bytes = BytesBuilder(copy: false);
      await for (final chunk in response.stream) {
        _require(
          bytes.length + chunk.length <= _ReadBudget.responseLimit,
          'Chronik returned an oversized response.',
          FailureKind.transient,
        );
        bytes.add(chunk);
      }
      return http.Response.bytes(bytes.takeBytes(), response.statusCode);
    }

    try {
      return await send().timeout(timeout);
    } on TimeoutException {
      throw const PreviewFailure(
        'Chronik did not respond within the read budget.',
        FailureKind.transient,
      );
    } on http.ClientException {
      throw const PreviewFailure(
        'The private Chronik source is unavailable.',
        FailureKind.transient,
      );
    } finally {
      abort.complete();
    }
  }

  Future<Map<String, dynamic>> _json(
    _ReadBudget budget,
    String path, {
    Map<String, Object?>? body,
  }) async {
    final response = await _request(budget, path, body: body);
    _require(
      response.statusCode != 409,
      'Chronik changed during the read. Refresh to verify again.',
      FailureKind.changed,
    );
    _require(
      response.statusCode == 200,
      'Chronik is unavailable or unready.',
      response.statusCode >= 500 || response.statusCode == 429
          ? FailureKind.transient
          : FailureKind.invalid,
    );
    return jsonDecode(utf8.decode(response.bodyBytes)) as Map<String, dynamic>;
  }

  Future<String> _blockHash(_ReadBudget budget, int height) async {
    final response = await _request(budget, 'block/$height');
    _require(
      response.statusCode == 200,
      'Chronik could not confirm the block at height $height.',
      response.statusCode == 404 ? FailureKind.invalid : FailureKind.transient,
    );
    final block = proto.Block.fromBuffer(response.bodyBytes);
    _require(
      block.hasBlockInfo() &&
          block.blockInfo.height == height &&
          block.blockInfo.hash.length == 32,
      'Chronik returned the wrong block.',
    );
    return HEX.encode(block.blockInfo.hash);
  }

  bool _matchesSnapshot(Object? snapshot, ChainAnchor anchor) =>
      snapshot is Map &&
      snapshot['chain_id'] == config.profile.domain &&
      snapshot['profile_id'] == config.profile.index &&
      snapshot['height'] == '${anchor.height}' &&
      snapshot['tip'] == anchor.tip;

  Future<ChainAnchor> verify() => _verify(_ReadBudget());

  Future<ChainAnchor> _verify(_ReadBudget budget) async {
    final status = await _json(budget, 'v2/explorer/v1/status');
    final binding = status['binding'];
    _require(
      status['api_version'] == '1' &&
          binding is Map &&
          binding['chain_id'] == config.profile.domain &&
          binding['genesis'] == config.profile.chronikGenesis &&
          binding['profile_id'] == config.profile.index,
      'Chronik identity does not match the admitted ${config.profile.network.name} profile.',
    );

    _require(
      status['ready'] == true,
      'Chronik is unavailable or unready.',
      FailureKind.transient,
    );
    final indexed = status['indexed_anchor'];
    final authority = status['authoritative_anchor'];
    final epoch = status['service_epoch'];
    final generation = status['generation'];
    _require(
      indexed is Map &&
          authority is Map &&
          indexed['height'] == authority['height'] &&
          indexed['block_id'] == authority['block_id'] &&
          epoch is String &&
          epoch.isNotEmpty &&
          generation is String &&
          _decimal.hasMatch(generation),
      'Chronik has no coherent ready chain tip.',
      FailureKind.changed,
    );
    final height = int.tryParse(indexed['height'] as String);
    final tip = indexed['block_id'] as String;
    _require(
      height != null && height >= 1 && _isHash(tip),
      'Chronik has no valid tip at or beyond the block-one checkpoint.',
    );
    final anchor = (
      height: height!,
      tip: tip,
      generation: generation as String,
      epoch: epoch as String,
    );

    final native = await _json(budget, 'v2/status');
    _require(
      native['ready'] == true,
      'Chronik is unavailable or unready.',
      FailureKind.transient,
    );
    final snapshot = native['snapshot'];
    _require(
      native['version'] == 2 &&
          snapshot is Map &&
          snapshot['chain_id'] == config.profile.domain &&
          snapshot['profile_id'] == config.profile.index,
      'Native Chronik identity does not match the admitted ${config.profile.network.name} profile.',
    );
    _require(
      native['confirmed_only'] == true &&
          native['pool_indexed'] == false &&
          native['generation'] == anchor.generation &&
          _matchesSnapshot(native['snapshot'], anchor),
      'The native and explorer Chronik snapshots disagree.',
      FailureKind.changed,
    );
    final response = await _request(budget, 'blockchain-info');
    _require(
      response.statusCode == 200,
      'Chronik could not confirm the indexed tip.',
      FailureKind.transient,
    );
    final chain = proto.BlockchainInfo.fromBuffer(response.bodyBytes);
    _require(
      chain.tipHeight == anchor.height &&
          HEX.encode(chain.tipHash) == anchor.tip,
      'The indexed chain tip changed during verification.',
      FailureKind.changed,
    );
    _require(
      await _blockHash(budget, 0) == config.profile.chronikGenesis,
      'Chronik genesis does not match the profile.',
    );
    final blockOne = await _blockHash(budget, 1);
    _require(
      txidToRpcHex(HEX.decode(blockOne)) == config.checkpoint,
      'Block-one checkpoint mismatch. Verify the private source.',
    );
    return anchor;
  }

  Future<WatchBalance> balance(V2Address address) async {
    _require(
      address.network == config.profile.network,
      'Enter a valid Lotus V2 ${config.profile.network.name} receive address.',
    );
    final budget = _ReadBudget();
    try {
      return await _balance(budget, address);
    } on PreviewFailure catch (error) {
      if (error.kind != FailureKind.changed) rethrow;
    }
    return _balance(budget, address);
  }

  Future<WatchBalance> _balance(_ReadBudget budget, V2Address address) async {
    final anchor = await _verify(budget);
    final root = HEX.encode(address.branchRoot);
    final seenOutpoints = <(String, int), Map>{};
    final seenCursors = <String>{};
    String? cursor;
    var atoms = BigInt.zero;
    var outputCount = 0;
    var stateCount = 0;

    do {
      _require(
        ++budget.pages <= _ReadBudget.pageLimit,
        'The address has more outputs than the preview can verify.',
        FailureKind.transient,
      );
      final page = await _json(
        budget,
        'v2/branches/utxos',
        body: {
          'any_branch': [root],
          'page_size': 100,
          'cursor': cursor,
        },
      );
      _require(
        page['version'] == 2 &&
            page['confirmed_only'] == true &&
            page['generation'] == anchor.generation &&
            _matchesSnapshot(page['snapshot'], anchor),
        'Chronik changed during the balance read. Refresh to verify again.',
        FailureKind.changed,
      );
      final outputs = page['outputs'] as List;
      _require(
        outputs.length <= 100,
        'Chronik returned an oversized balance page.',
      );
      for (final item in outputs) {
        final record = (item as Map)['record'] as Map;
        final txid = record['txid'] as String;
        final index = record['out_idx'] as int;
        final creation = record['creation'] as Map;
        final height = int.tryParse(creation['height'] as String);
        final value = record['value'] as String;
        _require(
          record.containsKey('spend') &&
              record['spend'] == null &&
              _isHash(txid) &&
              index >= 0 &&
              index < maxV2Outputs &&
              creation['txid'] == txid &&
              _isHash(creation['block_id']) &&
              height != null &&
              height > 0 &&
              height <= anchor.height &&
              _decimal.hasMatch(value),
          'Chronik returned an invalid confirmed output.',
        );
        final key = (txid, index);
        final earlier = seenOutpoints[key];
        if (earlier != null) {
          _require(
            const DeepCollectionEquality().equals(earlier, record),
            'Chronik returned conflicting records for a confirmed outpoint.',
          );
          continue;
        }
        seenOutpoints[key] = record;
        final branches = record['branches'] as List;
        final paths = record['paths'] as List;
        final flags = record['flags'] as int;
        if (flags & V2OutputFlags.hasState != 0 ||
            record['state_root'] != null) {
          if (branches.contains(root)) stateCount++;
          continue;
        }
        if (flags != 0 ||
            record['token_id'] != _nativeAsset ||
            branches.length != 1 ||
            branches.single != root ||
            paths.length != 1 ||
            paths.single is! List ||
            (paths.single as List).length != 1 ||
            (paths.single as List).single != 0) {
          continue;
        }

        final amount = BigInt.parse(value);
        _require(
          amount <= _maxU64,
          'Chronik returned an invalid native amount.',
        );
        atoms += amount;
        outputCount++;
      }
      cursor = page['cursor'] as String?;
      _require(
        cursor == null ||
            (cursor.isNotEmpty &&
                cursor.length <= 4096 &&
                seenCursors.add(cursor)),
        'Chronik returned an invalid or repeated balance cursor.',
      );
    } while (cursor != null);

    await _verifyUnchanged(budget, anchor);
    return (
      anchor: anchor,
      atoms: atoms,
      outputCount: outputCount,
      stateCount: stateCount,
    );
  }

  void _requireRegtestFixture() => _require(
    config.profile.network == V2Network.regtest,
    'The payment rehearsal requires isolated regtest.',
  );

  /// Reads the one block-one coinbase output commissioned for the native
  /// send fixture. The confirmed branch row and protobuf transaction must
  /// describe the same unspent output at a single admitted anchor.
  Future<({ChainAnchor anchor, V2PaymentCoin coin})> readFixtureCoin({
    required NativeTxId funding,
    required List<int> xOnlyPublicKey,
  }) async {
    _requireRegtestFixture();
    final budget = _ReadBudget();
    final anchor = await _verify(budget);
    _require(
      anchor.height >= v2CoinbaseMaturity,
      'The private fixture coinbase has not matured.',
    );
    final branch = branchLeaf(keyHashProgram(nativeKeyHash(xOnlyPublicKey)));
    final root = HEX.encode(branch);
    final page = await _json(
      budget,
      'v2/branches/utxos',
      body: {
        'any_branch': [root],
        'page_size': 2,
      },
    );
    _require(
      page['version'] == 2 &&
          page['confirmed_only'] == true &&
          page['generation'] == anchor.generation &&
          _matchesSnapshot(page['snapshot'], anchor),
      'Chronik changed during the funding read.',
      FailureKind.changed,
    );
    final items = page['outputs'] as List;
    _require(
      items.length == 1 && page['cursor'] == null,
      'The private fixture requires exactly one unspent funding output.',
    );
    final record = (items.single as Map)['record'] as Map;
    final creation = record['creation'] as Map;
    final value = record['value'];
    final blockOne = txidToRpcHex(HEX.decode(config.checkpoint));
    const same = DeepCollectionEquality();
    _require(
      record['txid'] == funding.hex &&
          record['out_idx'] == 0 &&
          record.containsKey('spend') &&
          record['spend'] == null &&
          record['flags'] == 0 &&
          record['token_id'] == _nativeAsset &&
          record['state_root'] == null &&
          same.equals(record['branches'], [root]) &&
          same.equals(record['paths'], [
            [0],
          ]) &&
          creation['txid'] == funding.hex &&
          creation['height'] == '1' &&
          creation['tx_index'] == 0 &&
          creation['block_id'] == blockOne &&
          value is String &&
          _decimal.hasMatch(value),
      'Chronik returned different funding output facts.',
    );
    final response = await _request(
      budget,
      'tx/${txidToRpcHex(funding._wire)}',
    );
    _require(
      response.statusCode == 200,
      'Could not verify the funding transaction.',
    );
    final tx = proto.Tx.fromBuffer(response.bodyBytes);
    _require(
      HEX.encode(tx.txid) == funding.hex &&
          tx.version == v2TxVersion &&
          tx.isCoinbase &&
          tx.hasBlock() &&
          tx.block.height == 1 &&
          HEX.encode(tx.block.hash) == blockOne &&
          tx.outputs.isNotEmpty,
      'Chronik returned a different funding transaction.',
    );
    final output = tx.outputs.first;
    final amount = BigInt.parse(value as String);
    final canonical = V2Output.payment(amount, branch);
    _require(
      output.hasSats() &&
          BigInt.parse(output.sats.toString()) == amount &&
          !output.hasSpentBy() &&
          !output.hasToken() &&
          same.equals(output.outputScript, canonical.encode()),
      'The confirmed and protobuf funding outputs disagree.',
    );
    await _verifyUnchanged(budget, anchor);
    return (
      anchor: anchor,
      coin: V2PaymentCoin(
        network: V2Network.regtest,
        txid: funding._wire,
        outIndex: 0,
        output: V2Output.decode(Uint8List.fromList(output.outputScript)),
        xOnlyPublicKey: xOnlyPublicKey,
        height: 1,
        isCoinbase: true,
      ),
    );
  }

  /// Observes the trusted local rehearsal relay's live fee policy.
  Future<FixtureFeePolicy> readFixtureFeePolicy(ChainAnchor anchor) async {
    _requireRegtestFixture();
    final observed = await _json(_ReadBudget(), '__fixture/fee-policy');
    final rpc = observed['rpc_admission_feerate_sats_per_kb'];
    final p2p = observed['p2p_relay_feerate_sats_per_kb'];
    final relay = observed['min_relay_atoms_per_kb'];
    final rolling = observed['mempool_min_atoms_per_kb'];
    _require(
      observed['loaded'] == true &&
          rpc is int &&
          p2p is int &&
          relay is int &&
          rolling is int,
      'The private fixture could not verify loaded fee policy.',
    );
    _require(
      observed['tip_rpc'] == txidToRpcHex(HEX.decode(anchor.tip)),
      'The fee policy does not match the verified tip.',
      FailureKind.changed,
    );
    return (
      rpcAdmission: rpc as int,
      p2pRelay: p2p as int,
      minRelay: relay as int,
      mempoolMin: rolling as int,
    );
  }

  Future<void> verifyUnchanged(ChainAnchor anchor) =>
      _verifyUnchanged(_ReadBudget(), anchor);

  Future<void> _verifyUnchanged(_ReadBudget budget, ChainAnchor anchor) async {
    _require(
      await _verify(budget) == anchor,
      'Chronik changed. Refresh to verify again.',
      FailureKind.changed,
    );
  }

  Future<WatchTransaction?> lookup(NativeTxId id, ChainAnchor anchor) async {
    final budget = _ReadBudget();
    await _verifyUnchanged(budget, anchor);
    WatchTransaction? result;
    PreviewFailure? failure;
    try {
      result = await _readTransaction(budget, id, anchor);
    } on PreviewFailure catch (error) {
      failure = PreviewFailure(error.message, FailureKind.lookup);
    } on Exception {
      failure = const PreviewFailure(
        'Chronik returned an invalid transaction response.',
        FailureKind.lookup,
      );
    }
    await _verifyUnchanged(budget, anchor);
    if (failure != null) throw failure;
    return result;
  }

  Future<WatchTransaction?> _readTransaction(
    _ReadBudget budget,
    NativeTxId id,
    ChainAnchor anchor,
  ) async {
    // Chronik's protobuf route uses legacy RPC byte order. The input and
    // protobuf transaction ID use the V2 native byte order.
    final response = await _request(budget, 'tx/${txidToRpcHex(id._wire)}');
    if (response.statusCode == 404) return null;
    _require(
      response.statusCode == 200,
      'Chronik could not look up the transaction.',
    );
    final tx = proto.Tx.fromBuffer(response.bodyBytes);
    _require(
      tx.txid.length == 32 &&
          HEX.encode(tx.txid) == id.hex &&
          tx.version == v2TxVersion,
      'Chronik returned a different transaction or a non-V2 record.',
    );
    final height = tx.hasBlock() ? tx.block.height : null;
    if (height != null) {
      _require(
        height > 0 &&
            height <= anchor.height &&
            tx.block.hash.length == 32 &&
            await _blockHash(budget, height) == HEX.encode(tx.block.hash),
        'Chronik could not confirm the transaction at the verified tip.',
      );
    }
    return (id: id, height: height, outputs: tx.outputs.length);
  }
}
