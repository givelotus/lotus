/// Lotus payment-code addresses and deterministic one-time payment derivation.
///
/// A payment code is a receive descriptor, not a spendable output address.
/// The code's scan and spend keys are hardened descendants of the wallet seed.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'hd.dart';
import 'keys.dart';
import 'curve.dart' as curve;

const _alphabet = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
final _n = BigInt.parse(
  'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
  radix: 16,
);
const _blakeIv = <int>[
  0x6a09e667,
  0xbb67ae85,
  0x3c6ef372,
  0xa54ff53a,
  0x510e527f,
  0x9b05688c,
  0x1f83d9ab,
  0x5be0cd19,
];
const _sigma = <List<int>>[
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8],
  [3, 4, 10, 12, 13, 2, 7, 14, 6, 5, 9, 0, 11, 15, 8, 1],
  [10, 7, 12, 9, 14, 3, 13, 15, 4, 0, 11, 2, 5, 8, 1, 6],
  [12, 13, 9, 11, 15, 10, 14, 8, 7, 2, 5, 3, 0, 1, 6, 4],
  [9, 14, 11, 5, 8, 12, 15, 1, 13, 3, 0, 10, 2, 6, 4, 7],
  [11, 15, 5, 0, 1, 9, 8, 6, 14, 10, 2, 12, 3, 4, 7, 13],
];

/// Bind notifications to consensus network identity, not an indexer/profile.
class LotusPaymentCodeNetwork {
  final String protocolId;
  final String chainId;
  final String genesisHash;
  final String hrp;
  final String checksumConstantHex;
  BigInt get checksumConstant => BigInt.parse(checksumConstantHex, radix: 16);
  const LotusPaymentCodeNetwork({
    required this.protocolId,
    required this.chainId,
    required this.genesisHash,
    required this.hrp,
    required this.checksumConstantHex,
  });
  static const regtest = LotusPaymentCodeNetwork(
    protocolId: 'lotus-v2-regtest',
    chainId: '0000000000000000000000000000000000000000000000000000000000000000',
    genesisHash:
        'fe7a9139937396ffbc37b1fdf51b58a37460d23c1dce73dc6f0a1fd031af7419',
    hrp: 'rxpi',
    checksumConstantHex: '8172b45d63',
  );
  static const testnet = LotusPaymentCodeNetwork(
    protocolId: 'lotus-v2-testnet',
    chainId: '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
    genesisHash:
        '73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000',
    hrp: 'txpi',
    checksumConstantHex: 'adda0f1635',
  );
}

class LotusPaymentCodeBinding {
  final String chainId;
  final String genesis;
  const LotusPaymentCodeBinding({required this.chainId, required this.genesis});
  factory LotusPaymentCodeBinding.forNetwork(LotusPaymentCodeNetwork n) =>
      LotusPaymentCodeBinding(chainId: n.chainId, genesis: n.genesisHash);
}

/// Two public x-only secp256k1 keys. This value cannot be used as an output.
class LotusPaymentCode {
  final Uint8List scanPublicKey;
  final Uint8List spendPublicKey;

  LotusPaymentCode({
    required List<int> scanPublicKey,
    required List<int> spendPublicKey,
  }) : scanPublicKey = Uint8List.fromList(scanPublicKey),
       spendPublicKey = Uint8List.fromList(spendPublicKey) {
    if (this.scanPublicKey.length != 32 || this.spendPublicKey.length != 32) {
      throw FormatException('Payment-code public keys must be 32 bytes');
    }
    curve.validatePublicKey(Uint8List.fromList([2, ...this.scanPublicKey]));
    curve.validatePublicKey(Uint8List.fromList([2, ...this.spendPublicKey]));
  }

  Uint8List get payload =>
      Uint8List.fromList([...scanPublicKey, ...spendPublicKey]);
}

class LotusPaymentCodeKeys {
  final LotusPaymentCode code;
  final Uint8List scanSecret;
  final Uint8List spendSecret;
  LotusPaymentCodeKeys(this.code, List<int> scanSecret, List<int> spendSecret)
    : scanSecret = Uint8List.fromList(scanSecret),
      spendSecret = Uint8List.fromList(spendSecret) {
    if (this.scanSecret.length != 32 || this.spendSecret.length != 32) {
      throw FormatException('Payment-code secrets must be 32 bytes');
    }
  }

  void destroy() {
    scanSecret.fillRange(0, scanSecret.length, 0);
    spendSecret.fillRange(0, spendSecret.length, 0);
  }
}

class LotusPaymentCodeTarget {
  final Uint8List notificationMarker;
  final Uint8List ephemeralPublicKey;
  final Uint8List recognitionTag;
  final Uint8List destinationKey;
  final Uint8List destinationRoot;
  final String destinationAddress;

  /// The receiver-only scalar for this one-time destination. Call [destroy]
  /// after transferring it into the wallet's spend-key store.
  final Uint8List? destinationSecret;
  final String? notificationOutpoint;
  LotusPaymentCodeTarget({
    required List<int> notificationMarker,
    required List<int> ephemeralPublicKey,
    required List<int> recognitionTag,
    required List<int> destinationKey,
    required List<int> destinationRoot,
    required this.destinationAddress,
    List<int>? destinationSecret,
    this.notificationOutpoint,
  }) : notificationMarker = Uint8List.fromList(notificationMarker),
       ephemeralPublicKey = Uint8List.fromList(ephemeralPublicKey),
       recognitionTag = Uint8List.fromList(recognitionTag),
       destinationKey = Uint8List.fromList(destinationKey),
       destinationRoot = Uint8List.fromList(destinationRoot),
       destinationSecret = destinationSecret == null
           ? null
           : Uint8List.fromList(destinationSecret) {
    if (this.notificationMarker.length != 32 ||
        this.ephemeralPublicKey.length != 32 ||
        this.recognitionTag.length != 32 ||
        this.destinationKey.length != 32 ||
        this.destinationRoot.length != 32 ||
        (this.destinationSecret != null &&
            this.destinationSecret!.length != 32)) {
      throw FormatException('Payment-code target keys must be 32 bytes');
    }
  }

  void destroy() => destinationSecret?.fillRange(0, 32, 0);

  List<Uint8List> get notificationBranches => [
    Uint8List.fromList(notificationMarker),
    Uint8List.fromList(ephemeralPublicKey),
    Uint8List.fromList(recognitionTag),
  ];
}

class LotusPaymentCodeRecovery {
  final List<LotusPaymentCodeTarget> targets;
  final List<Map<String, Object?>> notifications;
  final List<Map<String, Object?>> outputs;
  final String snapshotToken;
  final List<String> activeNotificationOutpoints;
  LotusPaymentCodeRecovery({
    required List<LotusPaymentCodeTarget> targets,
    required List<Map<String, Object?>> notifications,
    required List<Map<String, Object?>> outputs,
    required this.snapshotToken,
    required List<String> activeNotificationOutpoints,
  }) : targets = List.unmodifiable(targets),
       notifications = List.unmodifiable(notifications),
       outputs = List.unmodifiable(outputs),
       activeNotificationOutpoints = List.unmodifiable(
         activeNotificationOutpoints,
       );
}

/// Derive the scan/spend keys at m/44'/10605'/account'/2'/0' and /1'.
LotusPaymentCodeKeys deriveLotusPaymentCodeKeys(
  Uint8List seed, {
  int account = 0,
}) {
  if (account < 0 || account > 0x7fffffff) throw RangeError('Invalid account');
  final root = ChainHDKey.fromSeed(seed);
  final scanNode = root.derivePath("m/44'/10605'/$account'/2'/0'");
  final spendNode = root.derivePath("m/44'/10605'/$account'/2'/1'");
  final scan = _evenSecret(scanNode.key!.secretBytes);
  final spend = _evenSecret(spendNode.key!.secretBytes);
  return LotusPaymentCodeKeys(
    LotusPaymentCode(
      scanPublicKey: _publicX(scan),
      spendPublicKey: _publicX(spend),
    ),
    scan,
    spend,
  );
}

/// Encode selector 2 (`scan_xonly || spend_xonly`) on a Lotus V2 chain.
/// The generic spendable [Address] API intentionally does not parse this as
/// an output script.
String encodeLotusPaymentCodeAddress(
  LotusPaymentCodeNetwork chain,
  LotusPaymentCode code,
) {
  final hrp = chain.hrp;
  final constant = chain.checksumConstant;
  final payload = code.payload;
  var packed = _integer(payload) << 3;
  final groups = <int>[];
  for (var i = 0; i < 103; i++) {
    groups.insert(0, (packed & BigInt.from(31)).toInt());
    packed >>= 5;
  }
  final data = <int>[2, ...groups];
  final mod = _polymod40([...data, ...List.filled(8, 0)]) ^ constant;
  for (var i = 0; i < 8; i++) {
    data.add(((mod >> (5 * (7 - i))) & BigInt.from(31)).toInt());
  }
  return '${hrp}1${data.map((v) => _alphabet[v]).join()}';
}

/// Decode only selector-2 addresses; other address selectors are not guessed.
LotusPaymentCode decodeLotusPaymentCodeAddress(
  LotusPaymentCodeNetwork chain,
  String address,
) {
  final hrp = chain.hrp;
  final constant = chain.checksumConstant;
  if (address != address.toLowerCase() && address != address.toUpperCase()) {
    throw FormatException('Mixed-case Lotus payment-code address');
  }
  final text = address.toLowerCase();
  final separator = text.lastIndexOf('1');
  if (separator < 0 || text.substring(0, separator) != hrp) {
    throw FormatException('Wrong Lotus payment-code network');
  }
  final body = text.substring(separator + 1);
  if (body.length != 112) {
    throw FormatException('Invalid payment-code address length');
  }
  final values = body.split('').map(_alphabet.indexOf).toList();
  if (values.any((v) => v < 0)) {
    throw FormatException('Invalid address character');
  }
  if (_polymod40(values) != constant) {
    throw FormatException('Invalid address checksum');
  }
  if (values.first != 2) throw FormatException('Address is not a payment code');
  var packed = BigInt.zero;
  for (final value in values.skip(1).take(103)) {
    packed = (packed << 5) | BigInt.from(value);
  }
  if ((packed & BigInt.from(7)) != BigInt.zero) {
    throw FormatException('Nonzero address padding');
  }
  packed >>= 3;
  final payload = _bytes(packed, 64);
  return LotusPaymentCode(
    scanPublicKey: payload.sublist(0, 32),
    spendPublicKey: payload.sublist(32),
  );
}

/// Network-wide indexed prefix. It does not identify a particular payment code.
Uint8List lotusPaymentCodeNotificationMarker(LotusPaymentCodeBinding binding) {
  return blake3Hash(
    _concat([
      _ascii('Lotus/payment-code/notify/1\x00'),
      _networkContext(binding),
    ]),
  );
}

/// A per-notification tag only the intended scan-key holder can recognize.
Uint8List lotusPaymentCodeRecognitionTag(
  LotusPaymentCodeBinding binding,
  Uint8List sharedPoint,
) {
  if (sharedPoint.length != 33) {
    throw FormatException('ECDH point must be compressed SEC1');
  }
  return blake3Hash(
    _concat([
      _ascii('Lotus/payment-code/recognize/1\x00'),
      _networkContext(binding),
      sharedPoint,
    ]),
  );
}

/// Sender-side destination key and the three notification branches.
LotusPaymentCodeTarget createLotusPaymentCodePayment(
  LotusPaymentCodeNetwork chain,
  LotusPaymentCodeBinding binding,
  LotusPaymentCode code,
  Uint8List ephemeralSecret,
) {
  _validateBinding(chain, binding);
  final e = _evenSecret(ephemeralSecret);
  final ephemeral = ChainKey.fromBytes(e).publicKey.sublist(1);
  final shared = curve.ecdh(e, code.scanPublicKey);
  final tag = lotusPaymentCodeRecognitionTag(binding, shared);
  final destination = curve
      .tweakAddPublicKey(code.spendPublicKey, _tweak(binding, shared))
      .sublist(1);
  return LotusPaymentCodeTarget(
    notificationMarker: lotusPaymentCodeNotificationMarker(binding),
    ephemeralPublicKey: ephemeral,
    recognitionTag: tag,
    destinationKey: destination,
    destinationRoot: _branchLeaf(destination),
    destinationAddress: _encodeKeyhashAddress(chain, destination),
  );
}

/// Receiver-side match: returns null when the burn's recognition tag is not ours.
LotusPaymentCodeTarget? recoverLotusPaymentCodeNotification(
  LotusPaymentCodeNetwork chain,
  LotusPaymentCodeBinding binding,
  LotusPaymentCodeKeys keys,
  Uint8List ephemeralXOnly,
  Uint8List recognitionTag,
) {
  _validateBinding(chain, binding);
  if (ephemeralXOnly.length != 32 || recognitionTag.length != 32) {
    throw FormatException(
      'Ephemeral public key and recognition tag must be 32 bytes',
    );
  }
  _validatePaymentCodeKeys(keys);
  final scanScalar = _evenSecret(keys.scanSecret);
  final spendScalar = _evenSecret(keys.spendSecret);
  Uint8List? shared;
  Uint8List? tweakBytes;
  Uint8List? rawDestination;
  try {
    shared = curve.ecdh(scanScalar, ephemeralXOnly);
    final expected = lotusPaymentCodeRecognitionTag(binding, shared);
    if (!_equal(expected, recognitionTag)) return null;
    tweakBytes = _tweak(binding, shared);
    rawDestination = curve.tweakAddPrivateKey(spendScalar, tweakBytes);
    final destination = _evenSecret(rawDestination);
    final publicX = _publicX(destination);
    return LotusPaymentCodeTarget(
      notificationMarker: lotusPaymentCodeNotificationMarker(binding),
      ephemeralPublicKey: ephemeralXOnly,
      recognitionTag: expected,
      destinationKey: publicX,
      destinationRoot: _branchLeaf(publicX),
      destinationAddress: _encodeKeyhashAddress(chain, publicX),
      destinationSecret: destination,
    );
  } finally {
    scanScalar.fillRange(0, scanScalar.length, 0);
    spendScalar.fillRange(0, spendScalar.length, 0);
    shared?.fillRange(0, shared.length, 0);
    tweakBytes?.fillRange(0, tweakBytes.length, 0);
    rawDestination?.fillRange(0, rawDestination.length, 0);
  }
}

/// Fetch the indexed notification prefix, recognize this seed's records, then
/// query only matching one-time output branches under the same snapshot.
/// The returned `notifications` set is a fresh snapshot and should replace the
/// wallet's cached set so reorged-out notifications disappear on refresh.
Future<LotusPaymentCodeRecovery> fetchLotusPaymentCodeRecovery(
  String apiBase,
  LotusPaymentCodeNetwork chain,
  LotusPaymentCodeBinding binding,
  LotusPaymentCodeKeys keys, {
  http.Client? client,
  Duration timeout = const Duration(seconds: 30),
  List<String> knownNotificationOutpoints = const [],
}) async {
  _validateBinding(chain, binding);
  _validatePaymentCodeKeys(keys);
  final ownsClient = client == null;
  final httpClient = client ?? http.Client();
  final base = Uri.parse(apiBase.endsWith('/') ? apiBase : '$apiBase/');
  if (!['http', 'https'].contains(base.scheme) ||
      base.host.isEmpty ||
      base.hasQuery ||
      base.hasFragment) {
    throw ArgumentError.value(apiBase, 'apiBase', 'Expected HTTP(S) base URL');
  }
  try {
    final statusResponse = await httpClient
        .get(base.resolve('/v2/explorer/v1/status'))
        .timeout(timeout);
    if (statusResponse.statusCode < 200 || statusResponse.statusCode >= 300) {
      throw StateError(
        'Chronik status failed: HTTP ${statusResponse.statusCode}',
      );
    }
    final status = _jsonObject(statusResponse.bodyBytes, 'Chronik status');
    final statusBinding = status['binding'];
    final capabilities = status['capabilities'];
    if (status['ready'] != true ||
        statusBinding is! Map ||
        capabilities is! Map ||
        capabilities['branches'] != true ||
        capabilities['outputs'] != true ||
        statusBinding['chain_id'] != binding.chainId ||
        statusBinding['genesis'] != binding.genesis) {
      throw FormatException(
        'Chronik belongs to a different Lotus chain or lacks indexed branch history',
      );
    }

    final outputsUri = base.resolve('/v2/explorer/v1/branches/outputs');
    final marker = _hex(lotusPaymentCodeNotificationMarker(binding));
    final notificationHistory = await _fetchPaymentCodeHistory(
      httpClient,
      outputsUri,
      [marker],
      includeBurn: true,
      timeout: timeout,
    );
    final targets = <LotusPaymentCodeTarget>[];
    final notifications = <Map<String, Object?>>[];
    final seenEphemeral = <String>{};
    final known = knownNotificationOutpoints
        .map((entry) => entry.toLowerCase())
        .toSet();
    final active = <String>{};
    final uncachedTargets = <String>{};
    for (final item in notificationHistory.items) {
      final record = item['record'];
      if (record is! Map || record['is_burn'] != true) continue;
      final branches = record['branches'];
      if (branches is! List ||
          branches.length != 3 ||
          branches[0] != marker ||
          branches[1] is! String ||
          branches[2] is! String) {
        continue;
      }
      final outpoint = _paymentCodeOutpoint(record['txid'], record['out_idx']);
      if (outpoint == null) continue;
      final Uint8List ephemeral;
      final Uint8List recognition;
      try {
        ephemeral = _fromHex(branches[1] as String);
        recognition = _fromHex(branches[2] as String);
      } on FormatException {
        continue;
      }
      if (ephemeral.length != 32 || recognition.length != 32) continue;
      final scanScalar = _evenSecret(keys.scanSecret);
      final Uint8List shared;
      try {
        shared = curve.ecdh(scanScalar, ephemeral);
      } catch (_) {
        // A malformed/unrelated indexed ephemeral point must not block wallet recovery.
        continue;
      } finally {
        scanScalar.fillRange(0, scanScalar.length, 0);
      }
      final recognized = _equal(
        lotusPaymentCodeRecognitionTag(binding, shared),
        recognition,
      );
      shared.fillRange(0, shared.length, 0);
      if (!recognized) continue;
      final target = recoverLotusPaymentCodeNotification(
        chain,
        binding,
        keys,
        ephemeral,
        recognition,
      );
      if (target == null) continue;
      try {
        active.add(outpoint);
        if (!seenEphemeral.add(_hex(ephemeral))) continue;
        final targetWithOutpoint = LotusPaymentCodeTarget(
          notificationMarker: target.notificationMarker,
          ephemeralPublicKey: target.ephemeralPublicKey,
          recognitionTag: target.recognitionTag,
          destinationKey: target.destinationKey,
          destinationRoot: target.destinationRoot,
          destinationAddress: target.destinationAddress,
          destinationSecret: target.destinationSecret,
          notificationOutpoint: outpoint,
        );
        if (!known.contains(outpoint)) {
          uncachedTargets.add(_hex(target.destinationRoot));
        }
        targets.add(targetWithOutpoint);
        notifications.add(item);
      } finally {
        target.destroy();
      }
    }

    final recoveredOutputs = <Map<String, Object?>>[];
    final rootsToFetch = uncachedTargets.toList()..sort();
    for (var start = 0; start < rootsToFetch.length; start += 32) {
      final end = (start + 32).clamp(0, rootsToFetch.length);
      final roots = rootsToFetch.sublist(start, end);
      final history = await _fetchPaymentCodeHistory(
        httpClient,
        outputsUri,
        roots,
        snapshotToken: notificationHistory.snapshotToken,
        includeBurn: false,
        timeout: timeout,
      );
      final rootSet = roots.toSet();
      for (final item in history.items) {
        final record = item['record'];
        if (record is! Map || record['is_burn'] == true) continue;
        final branches = record['branches'];
        if (branches is List && branches.any(rootSet.contains)) {
          recoveredOutputs.add(item);
        }
      }
    }
    return LotusPaymentCodeRecovery(
      targets: targets,
      notifications: notifications,
      outputs: recoveredOutputs,
      snapshotToken: notificationHistory.snapshotToken,
      activeNotificationOutpoints: active.toList()..sort(),
    );
  } finally {
    if (ownsClient) httpClient.close();
  }
}

class _PaymentCodeHistoryPage {
  final List<Map<String, Object?>> items;
  final String snapshotToken;
  _PaymentCodeHistoryPage(this.items, this.snapshotToken);
}

Future<_PaymentCodeHistoryPage> _fetchPaymentCodeHistory(
  http.Client client,
  Uri uri,
  List<String> branches, {
  String? snapshotToken,
  required bool includeBurn,
  required Duration timeout,
}) async {
  if (branches.isEmpty) throw ArgumentError('At least one branch is required');
  String? cursor;
  final seenCursors = <String>{};
  String? pinnedToken = snapshotToken;
  final items = <Map<String, Object?>>[];
  do {
    final requestUri = pinnedToken == null
        ? uri
        : uri.replace(
            queryParameters: {
              ...uri.queryParameters,
              'snapshot_token': pinnedToken,
            },
          );
    final response = await client
        .post(
          requestUri,
          headers: {
            'accept': 'application/json',
            'content-type': 'application/json',
          },
          body: jsonEncode({
            'any_branch': branches,
            'page_size': '100',
            'include_burn': includeBurn,
            'cursor': ?cursor,
          }),
        )
        .timeout(timeout);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        'Chronik payment-code scan failed: HTTP ${response.statusCode}',
      );
    }
    final envelope = _jsonObject(
      response.bodyBytes,
      'Chronik branch-history page',
    );
    final responseToken = envelope['snapshot_token'];
    if (responseToken is! String ||
        responseToken.isEmpty ||
        (pinnedToken != null && responseToken != pinnedToken)) {
      throw FormatException(
        'Chronik changed or omitted the pinned snapshot token',
      );
    }
    pinnedToken ??= responseToken;
    final data = envelope['data'];
    if (data is! Map || data['items'] is! List || data['exhausted'] is! bool) {
      throw FormatException('Chronik returned an invalid branch-history page');
    }
    for (final item in data['items'] as List) {
      if (item is Map) items.add(Map<String, Object?>.from(item));
    }
    final exhausted = data['exhausted'] as bool;
    final nextCursor = data['next_cursor'];
    if (!exhausted && (nextCursor is! String || nextCursor.isEmpty)) {
      throw FormatException('Chronik page omitted its continuation cursor');
    }
    cursor = exhausted ? null : nextCursor as String;
    if (cursor != null && !seenCursors.add(cursor)) {
      throw FormatException('Chronik repeated a payment-code scan cursor');
    }
  } while (cursor != null);
  return _PaymentCodeHistoryPage(items, pinnedToken);
}

Map<String, Object?> _jsonObject(List<int> bytes, String label) {
  final decoded = jsonDecode(utf8.decode(bytes));
  if (decoded is! Map) throw FormatException('$label must be a JSON object');
  return Map<String, Object?>.from(decoded);
}

Uint8List _tweak(LotusPaymentCodeBinding binding, Uint8List shared) {
  for (var counter = 0; counter <= 0xffffffff; counter++) {
    final digest = blake3Hash(
      _concat([
        _ascii('Lotus/payment-code/tweak/1\x00'),
        _networkContext(binding),
        shared,
        Uint8List.fromList([
          counter >> 24,
          counter >> 16,
          counter >> 8,
          counter,
        ]),
      ]),
    );
    final tweak = _integer(digest) % _n;
    if (tweak != BigInt.zero) return _to32(tweak);
  }
  throw StateError('Unable to derive a nonzero payment-code tweak');
}

Uint8List _branchLeaf(Uint8List xOnly) {
  final keyhash = blake3Hash(xOnly);
  final program = Uint8List.fromList([
    0x7a,
    0xba,
    0x20,
    ...keyhash,
    0x92,
    0xbb,
  ]);
  return blake3Hash(
    _concat([
      _ascii('Lotus/v2/branch\x00'),
      Uint8List.fromList([0, program.length]),
      program,
    ]),
  );
}

String _encodeKeyhashAddress(LotusPaymentCodeNetwork chain, Uint8List xOnly) {
  final hash = blake3Hash(xOnly);
  final payload = BigInt.parse(_hex(hash), radix: 16) << 4;
  final hrp = chain.hrp;
  final constant = chain.checksumConstant;
  final symbols = <int>[];
  var value = payload;
  for (var i = 0; i < 52; i++) {
    symbols.insert(0, (value & BigInt.from(31)).toInt());
    value >>= 5;
  }
  final data = <int>[1, ...symbols];
  final checksum = _polymod40([...data, ...List.filled(8, 0)]) ^ constant;
  for (var i = 0; i < 8; i++) {
    data.add(((checksum >> (5 * (7 - i))) & BigInt.from(31)).toInt());
  }
  return '${hrp}1${data.map((v) => _alphabet[v]).join()}';
}

Uint8List _networkContext(LotusPaymentCodeBinding binding) {
  final chainId = _fromHex(binding.chainId);
  final genesis = _fromHex(binding.genesis);
  if (chainId.length != 32 || genesis.length != 32) {
    throw FormatException('Chain ID and genesis must each be 32 bytes');
  }
  return _concat([
    _ascii('Lotus/payment-code/network/1\x00'),
    chainId,
    genesis,
  ]);
}

void _validateBinding(
  LotusPaymentCodeNetwork network,
  LotusPaymentCodeBinding binding,
) {
  if (network.chainId != binding.chainId ||
      network.genesisHash != binding.genesis) {
    throw FormatException(
      'Payment-code binding does not match the chain descriptor',
    );
  }
}

void _validatePaymentCodeKeys(LotusPaymentCodeKeys keys) {
  if (keys.code.scanPublicKey.length != 32 ||
      keys.code.spendPublicKey.length != 32 ||
      keys.scanSecret.length != 32 ||
      keys.spendSecret.length != 32 ||
      !_equal(keys.code.scanPublicKey, _publicX(keys.scanSecret)) ||
      !_equal(keys.code.spendPublicKey, _publicX(keys.spendSecret))) {
    throw FormatException('Payment-code secrets do not match public code');
  }
}

String? _paymentCodeOutpoint(Object? txid, Object? outIdx) {
  if (txid is! String || !RegExp(r'^[0-9a-fA-F]{64}$').hasMatch(txid)) {
    return null;
  }
  final String index;
  if (outIdx is int) {
    if (outIdx < 0 || outIdx > 0xffffffff) return null;
    index = '$outIdx';
  } else if (outIdx is String && RegExp(r'^(0|[1-9][0-9]*)$').hasMatch(outIdx)) {
    if (BigInt.parse(outIdx) > BigInt.from(0xffffffff)) return null;
    index = outIdx;
  } else {
    return null;
  }
  return '${txid.toLowerCase()}:$index';
}

Uint8List _publicX(Uint8List secret) =>
    ChainKey.fromBytes(_evenSecret(secret)).publicKey.sublist(1);
Uint8List _evenSecret(Uint8List secret) {
  if (secret.length != 32) {
    throw FormatException('Secret key must be 32 bytes');
  }
  final key = ChainKey.fromBytes(secret);
  return key.publicKey.first == 2
      ? Uint8List.fromList(secret)
      : _to32(_n - _integer(secret));
}

BigInt _polymod40(List<int> values) {
  const generators = [
    0x98f2bc8e61,
    0x79b76d99e2,
    0xf33e5fb3c4,
    0xae2eabe2a8,
    0x1e4f43e470,
  ];
  var checksum = BigInt.one;
  for (final value in values) {
    final top = checksum >> 35;
    checksum =
        ((checksum & BigInt.parse('07ffffffff', radix: 16)) << 5) ^
        BigInt.from(value);
    for (var i = 0; i < generators.length; i++) {
      if (((top >> i) & BigInt.one) != BigInt.zero) {
        checksum ^= BigInt.from(generators[i]);
      }
    }
  }
  return checksum;
}

Uint8List blake3Hash(Uint8List input) {
  // All protocol messages hashed here are < 1024 bytes (one BLAKE3 chunk).
  if (input.length > 1024) {
    throw RangeError('Payment-code BLAKE3 input exceeds one chunk');
  }
  final chunkCount = input.isEmpty ? 1 : (input.length + 63) ~/ 64;
  var cv = Uint32List.fromList(_blakeIv);
  late List<int> finalBlock;
  late int finalLength;
  late Uint32List finalWords;
  late int finalFlags;
  for (var blockIndex = 0; blockIndex < chunkCount; blockIndex++) {
    final start = blockIndex * 64;
    final end = (start + 64).clamp(0, input.length);
    final bytes = input.sublist(start, end);
    finalBlock = List<int>.filled(64, 0);
    finalBlock.setRange(0, bytes.length, bytes);
    finalLength = bytes.length;
    finalWords = Uint32List.fromList(
      List<int>.generate(16, (i) => _read32(finalBlock, i * 4)),
    );
    finalFlags =
        (blockIndex == 0 ? 1 : 0) | (blockIndex == chunkCount - 1 ? 2 : 0);
    if (blockIndex != chunkCount - 1) {
      cv = Uint32List.fromList(
        _compress(cv, finalWords, 0, finalLength, finalFlags).take(8).toList(),
      );
    }
  }
  final state = _compress(cv, finalWords, 0, finalLength, finalFlags | 8);
  return Uint8List.fromList(state.take(8).expand(_wordBytes).toList());
}

Uint32List _compress(
  Uint32List cv,
  Uint32List block,
  int counter,
  int blockLen,
  int flags,
) {
  final state = Uint32List(16)
    ..setRange(0, 8, cv)
    ..setRange(8, 12, _blakeIv)
    ..[12] = counter & 0xffffffff
    ..[13] = (counter >> 32) & 0xffffffff
    ..[14] = blockLen
    ..[15] = flags;
  for (var round = 0; round < 7; round++) {
    final s = _sigma[round];
    // The schedule has seven rows, one for each compression round.
    final schedule = s;
    _g(state, 0, 4, 8, 12, block[schedule[0]], block[schedule[1]]);
    _g(state, 1, 5, 9, 13, block[schedule[2]], block[schedule[3]]);
    _g(state, 2, 6, 10, 14, block[schedule[4]], block[schedule[5]]);
    _g(state, 3, 7, 11, 15, block[schedule[6]], block[schedule[7]]);
    _g(state, 0, 5, 10, 15, block[schedule[8]], block[schedule[9]]);
    _g(state, 1, 6, 11, 12, block[schedule[10]], block[schedule[11]]);
    _g(state, 2, 7, 8, 13, block[schedule[12]], block[schedule[13]]);
    _g(state, 3, 4, 9, 14, block[schedule[14]], block[schedule[15]]);
  }
  final output = Uint32List(16);
  for (var i = 0; i < 8; i++) {
    output[i] = state[i] ^ state[i + 8];
    output[i + 8] = state[i + 8] ^ cv[i];
  }
  return output;
}

void _g(Uint32List s, int a, int b, int c, int d, int mx, int my) {
  s[a] = (s[a] + s[b] + mx) & 0xffffffff;
  s[d] = _rotr(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) & 0xffffffff;
  s[b] = _rotr(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b] + my) & 0xffffffff;
  s[d] = _rotr(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) & 0xffffffff;
  s[b] = _rotr(s[b] ^ s[c], 7);
}

int _rotr(int x, int n) => ((x >> n) ^ (x << (32 - n))) & 0xffffffff;
int _read32(List<int> b, int i) =>
    b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
Iterable<int> _wordBytes(int w) => [
  w & 255,
  (w >> 8) & 255,
  (w >> 16) & 255,
  (w >> 24) & 255,
];
BigInt _integer(List<int> bytes) =>
    bytes.fold(BigInt.zero, (n, b) => (n << 8) | BigInt.from(b));
Uint8List _to32(BigInt n) => Uint8List.fromList(
  List.generate(32, (i) => ((n >> (8 * (31 - i))) & BigInt.from(255)).toInt()),
);
Uint8List _bytes(BigInt n, int length) => Uint8List.fromList(
  List.generate(
    length,
    (i) => ((n >> (8 * (length - 1 - i))) & BigInt.from(255)).toInt(),
  ),
);
Uint8List _ascii(String value) => Uint8List.fromList(value.codeUnits);
Uint8List _concat(List<List<int>> arrays) =>
    Uint8List.fromList(arrays.expand((a) => a).toList());
Uint8List _fromHex(String value) {
  if (!RegExp(r'^(?:[0-9a-f]{2})+$').hasMatch(value)) {
    throw FormatException('Invalid lowercase hex');
  }
  return Uint8List.fromList(
    List.generate(
      value.length ~/ 2,
      (i) => int.parse(value.substring(i * 2, i * 2 + 2), radix: 16),
    ),
  );
}

String _hex(List<int> bytes) =>
    bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
bool _equal(List<int> a, List<int> b) =>
    a.length == b.length && a.indexed.every((entry) => entry.$2 == b[entry.$1]);
