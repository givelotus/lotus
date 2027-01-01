import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCodeNetwork,
        decodeLotusPaymentCodeAddress,
        signSchnorrBip340;
import 'package:lotus_dart/v2.dart';
import 'package:pointycastle/export.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/contacts/contacts_model.dart';
import 'package:vase/features/contacts/device_contacts.dart';
import 'package:vase/features/gift/gift_claim_crypto.dart';
import 'package:vase/features/gift/gift_claim_template.dart';
import 'package:vase/features/payreq/payreq_client.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';
import 'package:vase/features/wallet/tx_notes_store.dart';
import 'package:vase/wallet/storage/secure_storage.dart';
import 'package:vase/wallet/wallet.dart';

const String pendingGiftsStorageKey = 'vase_pending_gifts_v1';
const String giftLinksUnavailableMessage =
    'Payment links are unavailable for this wallet.';

/// Thrown when a Gift / Claim outpoint has already been claimed or refunded.
class GiftAlreadyClaimedException implements Exception {
  const GiftAlreadyClaimedException([
    this.message = 'This gift has already been claimed.',
  ]);
  final String message;

  @override
  String toString() => message;
}

/// Thrown when the coin that a payment link names is no plain XPI. Anyone can
/// send coins to the address of a link: tokens, and copies with the value 0.
class GiftHoldsNoXpiException extends StateError {
  GiftHoldsNoXpiException() : super('This payment link holds no XPI.');

  @override
  String toString() => message;
}

/// Maps a [V2Network] to the canonical gift link network name (`mainnet`, `testnet`, `regtest`).
String v2NetworkName(V2Network network) {
  if (network == V2Network.mainnet) return 'mainnet';
  if (network == V2Network.testnet) return 'testnet';
  return 'regtest';
}

/// Fails closed when a gift link's `n=<network>` does not match [activeNetwork].
void assertGiftClaimNetwork(String linkNetwork, String activeNetwork) {
  if (!giftClaimValidNetworks.contains(linkNetwork)) {
    throw FormatException('Unsupported gift network: $linkNetwork');
  }
  if (linkNetwork != activeNetwork) {
    throw FormatException(
      'This gift is for $linkNetwork, but your wallet is on $activeNetwork.',
    );
  }
}

/// Instantiates `GiftClaim<claim_key, refund_key, refund_height>` on-device
/// via `instantiateContractArtifact` + `gift-claim-template.json` (zero hardcoded
/// script bytes).
ContractArtifact buildGiftClaimArtifact({
  required String claimKeyHex,
  required String refundKeyHex,
  required BigInt refundHeight,
}) {
  final cleanClaim = claimKeyHex.trim().toLowerCase();
  final cleanRefund = refundKeyHex.trim().toLowerCase();
  if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(cleanClaim)) {
    throw ArgumentError(
      'claim_key must be a 32-byte lowercase hex x-only public key.',
    );
  }
  if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(cleanRefund)) {
    throw ArgumentError(
      'refund_key must be a 32-byte lowercase hex x-only public key.',
    );
  }
  if (refundHeight <= BigInt.zero) {
    throw RangeError('refund_height must be a positive block height.');
  }
  return instantiateContractArtifact(giftClaimTemplateArtifact, {
    'claim_key': cleanClaim,
    'refund_key': cleanRefund,
    'refund_height': refundHeight,
  });
}

/// Estimates the exact fee required to sweep a GiftClaim UTXO via the `claim`
/// branch using `estimateTransactionCuAndFee` from `lotus_dart/contract_runtime.dart`.
BigInt estimateGiftClaimFeeAtoms({
  required String chainIdHex,
  required ContractArtifact artifact,
  required BigInt giftAtoms,
  required FeeParameters feeParameters,
  String? destinationRootHex,
}) => _estimateGiftSweepFeeAtoms(
  chainIdHex: chainIdHex,
  artifact: artifact,
  giftAtoms: giftAtoms,
  feeParameters: feeParameters,
  destinationRootHex: destinationRootHex,
  methodName: 'claim',
  lock: BigInt.zero,
);

BigInt _estimateGiftSweepFeeAtoms({
  required String chainIdHex,
  required ContractArtifact artifact,
  required BigInt giftAtoms,
  required FeeParameters feeParameters,
  String? destinationRootHex,
  required String methodName,
  required BigInt lock,
}) {
  final intent = _giftSweepIntent(
    chainIdHex: chainIdHex,
    artifact: artifact,
    giftAtoms: giftAtoms.isNegative ? BigInt.zero : giftAtoms,
    feeParameters: feeParameters,
    destinationRootHex:
        destinationRootHex != null &&
            RegExp(r'^[0-9a-f]{64}$').hasMatch(destinationRootHex)
        ? destinationRootHex
        : '11' * 32,
    methodName: methodName,
    lock: lock,
    txid: '00' * 32,
    vout: 0,
  );
  return estimateTransactionCuAndFee(intent).requiredFeeAtoms;
}

TransactionIntent _giftSweepIntent({
  required String chainIdHex,
  required ContractArtifact artifact,
  required BigInt giftAtoms,
  required FeeParameters feeParameters,
  required String destinationRootHex,
  required String methodName,
  required BigInt lock,
  required String txid,
  required int vout,
}) => contractSpendIntent(
  artifact,
  methodName,
  ContractSpendContext(
    chainId: chainIdHex,
    prevTxid: txid,
    prevIndex: vout,
    sequence: 0xffffffff,
    coin: AssetOutput(
      flags: 0,
      value: giftAtoms,
      branches: artifact.policy.branches,
      paths: artifact.policy.paths,
    ),
    outputs: const [],
    change: TransactionChange(
      output: AssetOutput(
        flags: 0,
        value: BigInt.zero,
        branches: [destinationRootHex],
        paths: const [
          [0],
        ],
      ),
    ),
    lock: lock,
    fee: FeePolicy(parameters: feeParameters),
  ),
  const {'signature': SigningMode.full},
);

/// Requires the gift to leave at least the current dust limit after the fee.
void assertGiftFundingAmount(
  BigInt giftAtoms,
  BigInt requiredFeeAtoms, {
  required BigInt dustLimitAtoms,
}) {
  final minRequired = dustLimitAtoms + requiredFeeAtoms;
  if (giftAtoms < minRequired) {
    throw ArgumentError(
      'Gift amount must be at least ${atomsToXpi(minRequired)} XPI '
      'to cover the fee to claim or reclaim it.',
    );
  }
}

Uint8List _randomSecp256k1Secret([Random? rng]) {
  final r = rng ?? Random.secure();
  final order = BigInt.parse(
    'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
    radix: 16,
  );
  while (true) {
    final candidate = Uint8List.fromList(
      List<int>.generate(32, (_) => r.nextInt(256)),
    );
    final scalar = candidate.fold<BigInt>(
      BigInt.zero,
      (v, b) => (v << 8) | BigInt.from(b),
    );
    if (scalar > BigInt.zero && scalar < order) return candidate;
  }
}

/// Derives a deterministic refund secret scalar for index [index] from the
/// wallet's receive key material via HMAC-SHA256 (never stored on disk).
({Uint8List secret, Uint8List pubkey, String pubkeyHex}) deriveGiftRefundKey(
  Wallet wallet,
  int index,
) {
  if (index < 0) throw RangeError('Refund key index must be non-negative.');
  final seedKey = wallet.keys.paymentCodeKeys?.spendSecret;
  if (seedKey == null) {
    throw StateError('Wallet payment-code keys are unavailable.');
  }
  final order = BigInt.parse(
    'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
    radix: 16,
  );
  var counter = 0;
  while (true) {
    final hmac = HMac(SHA256Digest(), 64)..init(KeyParameter(seedKey));
    final msg = Uint8List.fromList(
      utf8.encode('lotus/gift-claim/refund/v1:$index:$counter'),
    );
    final out = hmac.process(msg);
    final scalar = out.fold<BigInt>(
      BigInt.zero,
      (v, b) => (v << 8) | BigInt.from(b),
    );
    if (scalar > BigInt.zero && scalar < order) {
      final pub = xOnlyPubkeyFromSecret(out);
      return (
        secret: out,
        pubkey: pub,
        pubkeyHex: HEX.encode(pub).toLowerCase(),
      );
    }
    counter++;
  }
}

// ---------------------------------------------------------------------------
// Blind Claim Blob HTTP API (POST / GET /api/v1/claims)

class ClaimBlobClient {
  ClaimBlobClient({
    http.Client? httpClient,
    UnifiedBackendEndpoints? endpoints,
    VaseServerConfig? serverConfig,
  }) : _httpClient = httpClient ?? http.Client(),
       _ownsClient = httpClient == null,
       _explicitEndpoints = endpoints,
       _serverConfig = serverConfig ?? vaseServerConfig;

  final http.Client _httpClient;
  final bool _ownsClient;
  final UnifiedBackendEndpoints? _explicitEndpoints;
  final VaseServerConfig _serverConfig;

  UnifiedBackendEndpoints get endpoints =>
      _explicitEndpoints ?? _serverConfig.endpoints;

  void close() {
    if (_ownsClient) _httpClient.close();
  }

  Future<({String id, DateTime? expiresAt})> uploadClaimBlob({
    required String blob,
    int ttlSeconds = giftClaimShortTtlSeconds,
  }) async {
    final response = await _httpClient.post(
      endpoints.claimsUri(),
      headers: const {'Content-Type': 'application/json'},
      body: jsonEncode(<String, Object?>{
        'blob': blob,
        'ttlSeconds': ttlSeconds,
      }),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError('Claim upload failed (${response.statusCode}).');
    }
    final decoded = jsonDecode(response.body);
    if (decoded is! Map ||
        decoded['id'] is! String ||
        (decoded['id'] as String).isEmpty) {
      throw const FormatException('Invalid claim upload response.');
    }
    final expRaw = decoded['expiresAt'];
    return (
      id: decoded['id'] as String,
      expiresAt: expRaw is String ? DateTime.tryParse(expRaw)?.toUtc() : null,
    );
  }

  Future<String> fetchClaimBlob(String id) async {
    final response = await _httpClient.get(
      endpoints.claimsUri(id),
      headers: const {'Accept': 'application/json'},
    );
    if (response.statusCode == 404) {
      throw const FormatException(
        'This payment link was not found or has expired.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        'Could not fetch payment link (${response.statusCode}).',
      );
    }
    final decoded = jsonDecode(response.body);
    if (decoded is! Map ||
        decoded['blob'] is! String ||
        (decoded['blob'] as String).isEmpty) {
      throw const FormatException('Claim payload missing.');
    }
    return decoded['blob'] as String;
  }
}

// ---------------------------------------------------------------------------
// Pending Gifts Persistence (persisted BEFORE opening Share Sheet; never stores #k)

class PendingGiftRecord {
  const PendingGiftRecord({
    required this.id,
    required this.network,
    required this.txid,
    required this.vout,
    required this.amountAtoms,
    required this.claimPubkeyHex,
    required this.refundPubkeyHex,
    required this.refundKeyIndex,
    required this.refundHeight,
    required this.policyRootHex,
    required this.theme,
    required this.note,
    required this.shareUrl,
    required this.pin,
    required this.includePinInShare,
    required this.createdAt,
    this.status = 'pending',
    this.shortClaimId,
    this.recipientName,
  });

  final String id;
  final String network;
  final String txid;
  final int vout;
  final BigInt amountAtoms;
  final String claimPubkeyHex;
  final String refundPubkeyHex;
  final int refundKeyIndex;
  final BigInt refundHeight;
  final String policyRootHex;
  final String theme;
  final String note;
  final String shareUrl;
  final String pin;
  final bool includePinInShare;
  final DateTime createdAt;
  final String status; // 'pending' | 'claimed' | 'refunded'
  final String? shortClaimId;
  final String? recipientName;

  PendingGiftRecord copyWith({String? status}) => PendingGiftRecord(
    id: id,
    network: network,
    txid: txid,
    vout: vout,
    amountAtoms: amountAtoms,
    claimPubkeyHex: claimPubkeyHex,
    refundPubkeyHex: refundPubkeyHex,
    refundKeyIndex: refundKeyIndex,
    refundHeight: refundHeight,
    policyRootHex: policyRootHex,
    theme: theme,
    note: note,
    shareUrl: shareUrl,
    pin: pin,
    includePinInShare: includePinInShare,
    createdAt: createdAt,
    status: status ?? this.status,
    shortClaimId: shortClaimId,
    recipientName: recipientName,
  );

  Map<String, Object?> toJson() => {
    'id': id,
    'network': network,
    'txid': txid,
    'vout': vout,
    'amountAtoms': amountAtoms.toString(),
    'claimPubkeyHex': claimPubkeyHex,
    'refundPubkeyHex': refundPubkeyHex,
    'refundKeyIndex': refundKeyIndex,
    'refundHeight': refundHeight.toString(),
    'policyRootHex': policyRootHex,
    'theme': theme,
    'note': note,
    'shareUrl': shareUrl,
    'pin': pin,
    'includePinInShare': includePinInShare,
    'createdAt': createdAt.toUtc().toIso8601String(),
    'status': status,
    if (shortClaimId != null) 'shortClaimId': shortClaimId,
    if (recipientName != null) 'recipientName': recipientName,
  };

  factory PendingGiftRecord.fromJson(Map<String, dynamic> json) =>
      PendingGiftRecord(
        id: json['id'] as String,
        network: json['network'] as String,
        txid: json['txid'] as String,
        vout: (json['vout'] as num).toInt(),
        amountAtoms: BigInt.parse('${json['amountAtoms']}'),
        claimPubkeyHex: json['claimPubkeyHex'] as String,
        refundPubkeyHex: json['refundPubkeyHex'] as String,
        refundKeyIndex: (json['refundKeyIndex'] as num).toInt(),
        refundHeight: BigInt.parse('${json['refundHeight']}'),
        policyRootHex: json['policyRootHex'] as String,
        theme: normalizeGiftTheme(json['theme'] as String?),
        note: (json['note'] as String?) ?? '',
        shareUrl: (json['shareUrl'] as String?) ?? '',
        pin: (json['pin'] as String?) ?? '',
        includePinInShare: json['includePinInShare'] != false,
        createdAt: DateTime.parse(json['createdAt'] as String).toUtc(),
        status: (json['status'] as String?) ?? 'pending',
        shortClaimId: json['shortClaimId'] as String?,
        recipientName: json['recipientName'] as String?,
      );
}

class PendingGiftsStore extends ChangeNotifier {
  PendingGiftsStore({FlutterSecureStorage? storage})
    : _storage = storage ?? walletSecureStorage;

  final FlutterSecureStorage _storage;
  List<PendingGiftRecord> _records = [];
  bool _loaded = false;

  bool get loaded => _loaded;
  List<PendingGiftRecord> get records => List.unmodifiable(_records);

  int nextRefundKeyIndex() {
    if (_records.isEmpty) return 0;
    var maxIdx = -1;
    for (final r in _records) {
      if (r.refundKeyIndex > maxIdx) maxIdx = r.refundKeyIndex;
    }
    return maxIdx + 1;
  }

  Future<void> load() async {
    try {
      final raw = await _storage.read(key: pendingGiftsStorageKey);
      if (raw != null && raw.trim().isNotEmpty) {
        final decoded = jsonDecode(raw);
        if (decoded is Map && decoded['gifts'] is List) {
          _records = [
            for (final item in decoded['gifts'] as List)
              if (item is Map<String, dynamic>)
                PendingGiftRecord.fromJson(item),
          ];
        }
      }
    } catch (_) {
      // Keep existing in-memory list if storage is unavailable.
    } finally {
      _loaded = true;
      notifyListeners();
    }
  }

  Future<void> _persist() async {
    await _storage.write(
      key: pendingGiftsStorageKey,
      value: jsonEncode({
        'version': 1,
        'gifts': [for (final r in _records) r.toJson()],
      }),
    );
  }

  Future<void> add(PendingGiftRecord record) async {
    _records = [record, ..._records.where((r) => r.id != record.id)];
    await _persist();
    notifyListeners();
  }

  Future<void> updateStatus(String id, String status) async {
    _records = [
      for (final r in _records) r.id == id ? r.copyWith(status: status) : r,
    ];
    await _persist();
    notifyListeners();
  }

  /// Merges [incoming] pending gifts by `id` (or `txid:vout`), preserving
  /// existing local records and updating only when the incoming record is newer.
  Future<int> mergeRecords(Iterable<PendingGiftRecord> incoming) async {
    if (!_loaded) await load();
    final byId = <String, PendingGiftRecord>{for (final r in _records) r.id: r};
    final idByOutpoint = <String, String>{
      for (final r in _records) '${r.txid.toLowerCase()}:${r.vout}': r.id,
    };
    var changed = 0;

    for (final candidate in incoming) {
      final outpointKey = '${candidate.txid.toLowerCase()}:${candidate.vout}';
      final existing =
          byId[candidate.id] ??
          (idByOutpoint[outpointKey] != null
              ? byId[idByOutpoint[outpointKey]!]
              : null);
      if (existing != null) {
        if (candidate.createdAt.isAfter(existing.createdAt)) {
          byId[existing.id] = candidate;
          idByOutpoint[outpointKey] = existing.id;
          changed++;
        }
      } else {
        byId[candidate.id] = candidate;
        idByOutpoint[outpointKey] = candidate.id;
        changed++;
      }
    }

    if (changed > 0) {
      _records = byId.values.toList()
        ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
      await _persist();
      notifyListeners();
    }
    return changed;
  }
}

// ---------------------------------------------------------------------------
// End-to-End Gift Creation (Fund -> Blind Upload -> Persist) & Sweep (Claim / Refund)

class CreatedGiftResult {
  const CreatedGiftResult({
    required this.record,
    required this.shareMessage,
    required this.usedShortLink,
    required this.fundingFeeAtoms,
    required this.claimRequiredFeeAtoms,
  });

  final PendingGiftRecord record;
  final String shareMessage;
  final bool usedShortLink;
  final BigInt fundingFeeAtoms;
  final BigInt claimRequiredFeeAtoms;
}

class GiftSweepResult {
  const GiftSweepResult({
    required this.txid,
    required this.receivedAtoms,
    required this.feeAtoms,
    required this.methodName,
    required this.senderPaired,
  });

  final String txid;
  final BigInt receivedAtoms;
  final BigInt feeAtoms;
  final String methodName;
  final bool senderPaired;
}

/// Funds a `GiftClaim` contract output, uploads a two-layer blind envelope to
/// `POST /api/v1/claims` (with graceful offline fallback to serverless `#v=1`),
/// saves a private History note, and persists to [pendingGiftsStore] BEFORE
/// returning so the caller can safely open the native Share Sheet.
Future<CreatedGiftResult> createAndFundGift({
  required Wallet wallet,
  required BigInt giftAtoms,
  required PendingGiftsStore pendingGiftsStore,
  int? refundHeight,
  String note = '',
  String theme = giftClaimDefaultTheme,
  String pin = '',
  bool includePinInShare = true,
  String senderName = '',
  String senderPaymentCode = '',
  String? recipientName,
  ClaimBlobClient? claimBlobClient,
  TxNotesStore? notesStore,
  FeeParameters? feeParameters,
  String origin = giftClaimOrigin,
  Random? random,
}) async {
  if (!wallet.supportsGiftLinks) {
    throw StateError(giftLinksUnavailableMessage);
  }
  if (!pendingGiftsStore.loaded) await pendingGiftsStore.load();
  final chronik = wallet.chronik;
  if (chronik == null) throw StateError('Chronik client is unavailable.');
  await chronik.verifyIdentity();
  final rates = feeParameters ?? await chronik.feeParameters();
  final rng = random ?? Random.secure();
  final network = wallet.network;
  final netName = v2NetworkName(network);
  final chainIdHex = HEX.encode(wallet.signingChainId);

  final tip = wallet.tipHeight;
  final targetRefundHeight = BigInt.from(
    refundHeight ??
        (tip > 0
            ? tip + giftClaimDefaultExpiryBlocks
            : giftClaimDefaultExpiryBlocks),
  );
  final refundIndex = pendingGiftsStore.nextRefundKeyIndex();
  final refundKey = deriveGiftRefundKey(wallet, refundIndex);
  final claimSecret = _randomSecp256k1Secret(rng);

  try {
    final claimPub = xOnlyPubkeyFromSecret(claimSecret);
    final claimPubHex = HEX.encode(claimPub).toLowerCase();
    final artifact = buildGiftClaimArtifact(
      claimKeyHex: claimPubHex,
      refundKeyHex: refundKey.pubkeyHex,
      refundHeight: targetRefundHeight,
    );

    final claimFee = estimateGiftClaimFeeAtoms(
      chainIdHex: chainIdHex,
      artifact: artifact,
      giftAtoms: giftAtoms,
      feeParameters: rates,
    );
    final refundFee = _estimateGiftSweepFeeAtoms(
      chainIdHex: chainIdHex,
      artifact: artifact,
      giftAtoms: giftAtoms,
      feeParameters: rates,
      methodName: 'refund',
      lock: encodeP01HeightLock(targetRefundHeight.toInt()),
    );
    assertGiftFundingAmount(
      giftAtoms,
      claimFee > refundFee ? claimFee : refundFee,
      dustLimitAtoms: rates.dustLimitAtoms,
    );

    final contractAddr = V2Address.root(
      network,
      unhexLower(artifact.policy.root, 32),
    );
    final built = await wallet.sendTransaction(contractAddr, giftAtoms);
    final fundingTxid = HEX.encode(built.txid).toLowerCase();
    final receiptTxid = wallet.receiptTransactionId(built.txid);

    // Find the exact vout matching our GiftClaim policy root.
    var vout = 0;
    for (var i = 0; i < built.tx.outputs.length; i++) {
      final o = built.tx.outputs[i];
      if (!o.isBurn &&
          o.branches.length == 1 &&
          HEX.encode(o.branches.single).toLowerCase() == artifact.policy.root) {
        vout = i;
        break;
      }
    }

    final cleanNote = note.trim();
    if (notesStore != null) {
      try {
        if (!notesStore.loaded) await notesStore.load();
        final historyNote = cleanNote.isNotEmpty
            ? cleanNote
            : (recipientName != null && recipientName.trim().isNotEmpty
                  ? 'Payment link for ${recipientName.trim()}'
                  : 'Payment link');
        await notesStore.setAnnotation(
          receiptTxid,
          note: historyNote,
          tag: 'Gift',
        );
      } catch (_) {
        // Never fail gift creation if local note save fails.
      }
    }

    final cleanPin = pin.trim().isEmpty ? '' : normalizeGiftPin(pin);
    final cleanTheme = normalizeGiftTheme(theme);

    String shareUrl;
    String? shortId;
    var usedShortLink = false;

    final urlSecret = Uint8List.fromList(
      List<int>.generate(16, (_) => rng.nextInt(256)),
    );
    final client = claimBlobClient ?? ClaimBlobClient();
    final ownsClient = claimBlobClient == null;
    try {
      final blob = encryptTwoLayerClaimBlob(
        urlSecretBytes: urlSecret,
        outerPayload: TwoLayerOuterPayload(
          theme: cleanTheme,
          senderName: senderName,
          amountAtoms: giftAtoms,
          messagePreview: cleanNote,
          pinRequired: cleanPin.isNotEmpty,
        ),
        network: netName,
        claimSecretBytes: claimSecret,
        refundPubkeyBytes: refundKey.pubkey,
        refundHeight: targetRefundHeight,
        txid: fundingTxid,
        vout: vout,
        senderPaymentCode: senderPaymentCode,
        senderName: senderName,
        note: cleanNote,
        pin: cleanPin,
      );
      final uploaded = await client.uploadClaimBlob(blob: blob);
      shortId = uploaded.id;
      shareUrl = buildShortGiftClaimUrl(
        id: uploaded.id,
        urlSecretBytes: urlSecret,
        origin: origin,
      );
      usedShortLink = true;
    } catch (_) {
      // Graceful offline fallback to serverless #v=1&... Universal Link.
      final ek = cleanPin.isNotEmpty
          ? encryptClaimSecretWithPin(claimSecret, cleanPin)
          : '';
      shareUrl = buildServerlessGiftClaimUrl(
        network: netName,
        claimSecretBytes: cleanPin.isEmpty ? claimSecret : null,
        encryptedClaimSecret: ek,
        claimPubkeyBytes: cleanPin.isNotEmpty ? claimPub : null,
        refundPubkeyBytes: refundKey.pubkey,
        refundHeight: targetRefundHeight,
        txid: fundingTxid,
        vout: vout,
        note: cleanNote,
        theme: cleanTheme,
        senderPaymentCode: senderPaymentCode,
        senderName: senderName,
        origin: origin,
      );
    } finally {
      urlSecret.fillRange(0, urlSecret.length, 0);
      if (ownsClient) client.close();
    }

    final record = PendingGiftRecord(
      id: '$fundingTxid:$vout',
      network: netName,
      txid: fundingTxid,
      vout: vout,
      amountAtoms: giftAtoms,
      claimPubkeyHex: claimPubHex,
      refundPubkeyHex: refundKey.pubkeyHex,
      refundKeyIndex: refundIndex,
      refundHeight: targetRefundHeight,
      policyRootHex: artifact.policy.root,
      theme: cleanTheme,
      note: cleanNote,
      shareUrl: shareUrl,
      pin: cleanPin,
      includePinInShare: includePinInShare,
      createdAt: DateTime.now().toUtc(),
      shortClaimId: shortId,
      recipientName: recipientName?.trim().isEmpty == true
          ? null
          : recipientName?.trim(),
    );

    // Persist BEFORE returning so the caller can open Share Sheet safely.
    await pendingGiftsStore.add(record);

    final shareMessage = formatGiftShareMessage(
      amountAtoms: giftAtoms,
      shareUrl: shareUrl,
      pin: cleanPin,
      includePinInShare: includePinInShare,
    );
    return CreatedGiftResult(
      record: record,
      shareMessage: shareMessage,
      usedShortLink: usedShortLink,
      fundingFeeAtoms: built.fee,
      claimRequiredFeeAtoms: claimFee,
    );
  } finally {
    claimSecret.fillRange(0, claimSecret.length, 0);
    refundKey.secret.fillRange(0, refundKey.secret.length, 0);
  }
}

/// Finds the coin that a payment link names, and checks that it is plain XPI.
/// The amount in a link is only what its sender typed.
Future<({V2ChronikUtxo coin, ContractArtifact artifact, int tipHeight})>
findGiftCoin({
  required Wallet wallet,
  required String network,
  required String claimPubkeyHex,
  required String refundPubkeyHex,
  required BigInt refundHeight,
  required String txid,
  required int vout,
}) async {
  assertGiftClaimNetwork(network, v2NetworkName(wallet.network));
  final chronik = wallet.chronik;
  if (chronik == null) {
    throw StateError('Chronik client is unavailable.');
  }
  await chronik.verifyIdentity();
  final artifact = buildGiftClaimArtifact(
    claimKeyHex: claimPubkeyHex,
    refundKeyHex: refundPubkeyHex,
    refundHeight: refundHeight,
  );
  final page = await chronik.branchUtxos([
    unhexLower(artifact.policy.root, 32),
  ]);
  final cleanTxid = txid.trim().toLowerCase();
  for (final coin in page.utxos) {
    if (HEX.encode(coin.txid).toLowerCase() != cleanTxid ||
        coin.outIndex != vout) {
      continue;
    }
    if (coin.output.flags != 0 || coin.output.value == BigInt.zero) {
      throw GiftHoldsNoXpiException();
    }
    return (coin: coin, artifact: artifact, tipHeight: page.tipHeight);
  }
  throw const GiftAlreadyClaimedException();
}

/// Sweeps a `GiftClaim` UTXO via either `claim` (recipient) or `refund` (sender
/// at `tipHeight >= refundHeight`) using `lotus_dart/contract_runtime.dart`.
Future<GiftSweepResult> sweepGiftClaim({
  required Wallet wallet,
  required String network,
  required String claimPubkeyHex,
  required String refundPubkeyHex,
  required BigInt refundHeight,
  required String txid,
  required int vout,
  required Uint8List signingSecretKey,
  required String methodName, // 'claim' | 'refund'
  String note = '',
  String senderPaymentCode = '',
  String senderName = '',
  String recipientPaymentCode = '',
  String recipientName = '',
  ContactsModel? contactsModel,
  DeviceContacts? deviceContacts,
  PayreqClient? payreqClient,
  TxNotesStore? notesStore,
  FeeParameters? feeParameters,
  Uint8List? auxRand,
}) async {
  if (!wallet.supportsGiftLinks) {
    throw StateError(giftLinksUnavailableMessage);
  }
  final (coin: matched, :artifact, :tipHeight) = await findGiftCoin(
    wallet: wallet,
    network: network,
    claimPubkeyHex: claimPubkeyHex,
    refundPubkeyHex: refundPubkeyHex,
    refundHeight: refundHeight,
    txid: txid,
    vout: vout,
  );
  final cleanTxid = txid.trim().toLowerCase();
  final chronik = wallet.chronik!;
  final rates = feeParameters ?? await chronik.feeParameters();

  if (methodName == 'refund' && BigInt.from(tipHeight) < refundHeight) {
    throw StateError(
      'This payment link can be reclaimed at block $refundHeight '
      '(current height: $tipHeight).',
    );
  }

  final destBranchRoot = HEX
      .encode(wallet.keys.receiveKey.branchRoot)
      .toLowerCase();
  final chainIdHex = HEX.encode(wallet.signingChainId);
  final lock = methodName == 'refund'
      ? encodeP01HeightLock(refundHeight.toInt())
      : BigInt.zero;

  final intent = _giftSweepIntent(
    chainIdHex: chainIdHex,
    artifact: artifact,
    giftAtoms: matched.output.value,
    feeParameters: rates,
    destinationRootHex: destBranchRoot,
    methodName: methodName,
    lock: lock,
    txid: cleanTxid,
    vout: vout,
  );

  final plan = prepareTransactionCall(intent);
  // The change planner can drop a below-dust payout. A gift sweep must pay out.
  if (plan.intent.outputs.isEmpty) {
    final action = methodName == 'refund' ? 'reclaim' : 'claim';
    throw StateError(
      'This payment link is too small to $action at the current network fee.',
    );
  }
  final receivedAtoms = plan.intent.outputs.single.value;
  final rng = Random.secure();
  final sigs = <String, Uint8List>{};
  for (final req in plan.requests) {
    final rand =
        auxRand ??
        Uint8List.fromList(List<int>.generate(32, (_) => rng.nextInt(256)));
    sigs[req.key] = signSchnorrBip340(
      unhexLower(req.digest, 32),
      signingSecretKey,
      auxRand: rand,
    );
  }
  final finalized = finalizeTransactionCall(plan, sigs);
  final broadcastTxid = await chronik.broadcastVerified(
    finalized.wire,
    unhexLower(finalized.txid, 32),
  );
  final receiptTxid = wallet.receiptTransactionId(broadcastTxid);

  if (notesStore != null) {
    try {
      if (!notesStore.loaded) await notesStore.load();
      final cleanNote = note.trim();
      final text = cleanNote.isNotEmpty
          ? cleanNote
          : (methodName == 'refund'
                ? 'Reclaimed expired payment link'
                : (senderName.trim().isNotEmpty
                      ? 'Gift from ${senderName.trim()}'
                      : 'Claimed payment link'));
      await notesStore.setAnnotation(receiptTxid, note: text, tag: 'Gift');
    } catch (_) {
      // Never fail sweep if local note save fails.
    }
  }

  // Bi-directional contact pairing on claim (save sender + .vcf write-back +
  // bounce sealed-sender E2E Rapture CBOR v1 `gift_claimed` type_id = 3).
  var senderPaired = false;
  if (methodName == 'claim' && senderPaymentCode.trim().isNotEmpty) {
    final cleanSenderCode = senderPaymentCode.trim();
    final cleanSenderName = senderName.trim().isNotEmpty
        ? senderName.trim()
        : 'Lotus Sender';
    if (contactsModel != null) {
      try {
        if (!contactsModel.loaded) await contactsModel.load();
        final alreadySaved = contactsModel.contacts.any(
          (c) => c.address.trim() == cleanSenderCode,
        );
        if (!alreadySaved) {
          await contactsModel.save(
            name: cleanSenderName,
            address: cleanSenderCode,
            note: note.trim().isNotEmpty ? note.trim() : null,
          );
        }
        // Best-effort OS Contacts (.vcf) write-back when a matching OS contact
        // exists and write permission is granted.
        if (deviceContacts != null && deviceContacts.supported) {
          if (await deviceContacts.hasWritePermission()) {
            final snap = await deviceContacts.read();
            final match = snap.contacts
                .where(
                  (c) =>
                      c.name.trim().toLowerCase() ==
                      cleanSenderName.toLowerCase(),
                )
                .firstOrNull;
            if (match != null) {
              await deviceContacts.writeLotusContact(
                match.id,
                cleanSenderCode,
                note: note.trim().isNotEmpty ? note.trim() : null,
              );
            }
          }
        }
        senderPaired = true;
      } catch (_) {
        // Non-fatal: on-chain claim already succeeded.
      }
    }

    if (recipientPaymentCode.trim().isNotEmpty) {
      final pcNet = LotusPaymentCodeNetwork.forNetwork(wallet.network);
      try {
        final senderPc = decodeLotusPaymentCodeAddress(pcNet, cleanSenderCode);
        final envelope = PayreqEnvelope.giftClaimed(
          id: generatePayreqId(),
          claimTxid: HEX.encode(broadcastTxid).toLowerCase(),
          fundingTxid: cleanTxid,
          recipientPaymentCode: recipientPaymentCode.trim(),
          recipientName: recipientName.trim(),
        );
        final client = payreqClient ?? PayreqClient();
        final ownsClient = payreqClient == null;
        try {
          await client.sendEnvelope(
            recipientPaymentCode: senderPc,
            envelope: envelope,
            senderSecretKey: wallet.keys.paymentCodeKeys?.scanSecret,
          );
        } finally {
          if (ownsClient) client.close();
        }
      } catch (_) {
        // Non-fatal: inbox bounce failure never fails an on-chain claim.
      }
    }
  }

  return GiftSweepResult(
    txid: receiptTxid,
    receivedAtoms: receivedAtoms,
    feeAtoms: plan.feeAtoms,
    methodName: methodName,
    senderPaired: senderPaired,
  );
}
