import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/nakamoto.dart'
    show
        LotusPaymentCode,
        LotusPaymentCodeNetwork,
        decodeLotusPaymentCodeAddress,
        ecdh,
        signSchnorrBip340,
        verifySchnorrBip340;
import 'package:lotus_dart/v2.dart' show maxNativePaymentAtoms;
import 'package:pointycastle/export.dart';
import 'package:vase/config/constants.dart' show activeNetwork;

import 'cbor.dart';

/// Current supported Rapture deterministic CBOR schema version for blind inbox envelopes.
const int payreqEnvelopeVersion = 1;

/// Compact CBOR `type_id` for peer-to-peer payment requests.
const int payreqKindCodePaymentRequest = 1;

/// Compact CBOR `type_id` for peer-to-peer E2E payment receipts.
const int payreqKindCodePaymentReceipt = 2;

/// Compact CBOR `type_id` for bi-directional contact pairing when a GiftClaim is swept.
const int payreqKindCodeGiftClaimed = 3;

/// Human-readable kind string for peer-to-peer payment requests.
const String payreqKindPaymentRequest = 'payment_request';

/// Human-readable kind string for peer-to-peer payment receipts.
const String payreqKindPaymentReceipt = 'payment_receipt';

/// Human-readable kind string for GiftClaim claimed / contact-pairing bounce.
const String payreqKindGiftClaimed = 'gift_claimed';

/// Binary ECIES ciphertext format version prefix.
const int payreqCipherVersion = 1;

/// Maximum serialized ciphertext payload accepted by the blind inbox (8 KiB).
const int payreqMaxCiphertextBytes = 8 * 1024;

const int _maxUint32 = 0xffffffff;
const int _maxTimestampNanos = 999999999;

/// Thrown when an incoming Rapture CBOR envelope declares a `min_reader_version`
/// greater than this reader's supported schema version.
class PayreqUnsupportedVersionException extends FormatException {
  const PayreqUnsupportedVersionException({
    required this.minReaderVersion,
    required this.supportedVersion,
  }) : super(
         'Envelope requires reader version $minReaderVersion '
         '(this wallet supports up to v$supportedVersion)',
       );

  final int minReaderVersion;
  final int supportedVersion;
}

final _secp256k1 = ECDomainParameters('secp256k1');
final _hex32Pattern = RegExp(r'^[0-9a-f]{32}$');
final _hex64Pattern = RegExp(r'^[0-9a-f]{64}$');
final _hex128Pattern = RegExp(r'^[0-9a-f]{128}$');

Uint8List _sha256(List<int> bytes) =>
    SHA256Digest().process(Uint8List.fromList(bytes));

Uint8List _randomBytes(int length) {
  final rng = Random.secure();
  return Uint8List.fromList(List<int>.generate(length, (_) => rng.nextInt(256)));
}

BigInt _bytesToBigInt(List<int> bytes) =>
    bytes.fold(BigInt.zero, (acc, b) => (acc << 8) | BigInt.from(b));

Uint8List _randomSecp256k1Scalar() {
  while (true) {
    final candidate = _randomBytes(32);
    final scalar = _bytesToBigInt(candidate);
    if (scalar > BigInt.zero && scalar < _secp256k1.n) {
      return candidate;
    }
  }
}

Uint8List _compressedPublicKeyFromSecret(Uint8List secret) {
  final scalar = _bytesToBigInt(secret);
  if (scalar <= BigInt.zero || scalar >= _secp256k1.n) {
    throw const FormatException('Invalid secp256k1 secret scalar');
  }
  final point = (_secp256k1.G * scalar)!;
  return point.getEncoded(true);
}

Uint8List _deriveAesKey({
  required Uint8List sharedX,
  required Uint8List ephemeralPubkey33,
  required String recipientXOnlyHex,
}) {
  final info = Uint8List.fromList(
    utf8.encode('lotus/payreq/v1:ecies-aes256gcm:$recipientXOnlyHex'),
  );
  final hkdf = HKDFKeyDerivator(SHA256Digest())
    ..init(HkdfParameters(sharedX, 32, ephemeralPubkey33, info));
  final key = Uint8List(32);
  hkdf.deriveKey(null, 0, key, 0);
  return key;
}

/// Computes `sha256("payreq:" + xOnlyPubkeyHex)` as lowercase 64-hex.
String payreqTopicHashFromPubkeyHex(String xOnlyPubkeyHex) {
  final normalized = xOnlyPubkeyHex.trim().toLowerCase();
  if (!_hex64Pattern.hasMatch(normalized)) {
    throw const FormatException('Expected 64-char hex x-only public key');
  }
  return HEX.encode(_sha256(utf8.encode('payreq:$normalized'))).toLowerCase();
}

/// Computes `sha256("payreq:" + xOnlyPubkeyHex)` from a 32-byte x-only pubkey.
String payreqTopicHashHex(Uint8List xOnlyPubkey32) {
  if (xOnlyPubkey32.length != 32) {
    throw const FormatException('Expected 32-byte x-only public key');
  }
  return payreqTopicHashFromPubkeyHex(HEX.encode(xOnlyPubkey32));
}

/// Computes the blind inbox topic hash for a Lotus Payment Code's scan key.
String payreqTopicHashForPaymentCode(LotusPaymentCode paymentCode) =>
    payreqTopicHashHex(paymentCode.scanPublicKey);

/// Computes `sha256("lotus/vase-msg/v1:" || innerPayloadCborBytes)` for
/// sealed-sender BIP-340 inner envelope authentication.
Uint8List payreqSealedSenderDigest(Uint8List innerPayloadCborBytes) =>
    _sha256([...utf8.encode('lotus/vase-msg/v1:'), ...innerPayloadCborBytes]);

/// Decodes [address] only as the active network's payment code.
LotusPaymentCode? _tryDecodeActivePaymentCode(String address) {
  final trimmed = address.trim();
  if (trimmed.isEmpty) return null;
  try {
    return decodeLotusPaymentCodeAddress(
      LotusPaymentCodeNetwork.forNetwork(activeNetwork),
      trimmed,
    );
  } on FormatException {
    return null;
  }
}

/// Computes `sha256("lotus/payreq/v1:pull:" + topicHash + ":" + timestamp)`.
Uint8List payreqPullAuthDigest(String topicHashHex, String timestamp) {
  final normalizedTopic = topicHashHex.trim().toLowerCase();
  if (!_hex64Pattern.hasMatch(normalizedTopic)) {
    throw const FormatException('Expected 64-char hex topic hash');
  }
  return _sha256(utf8.encode('lotus/payreq/v1:pull:$normalizedTopic:$timestamp'));
}

/// Signs `GET`/`DELETE` blind inbox auth headers using BIP-340 Schnorr.
Map<String, String> signPayreqInboxAuthHeaders({
  required Uint8List secretKey,
  required Uint8List xOnlyPubkey,
  required String topicHashHex,
  required int timestampSeconds,
  Uint8List? auxRand,
}) {
  final expectedTopic = payreqTopicHashHex(xOnlyPubkey);
  final normalizedTopic = topicHashHex.trim().toLowerCase();
  if (normalizedTopic != expectedTopic) {
    throw const FormatException('Topic hash does not match x-only public key');
  }
  final timestamp = timestampSeconds.toString();
  final digest = payreqPullAuthDigest(normalizedTopic, timestamp);
  final signature = signSchnorrBip340(
    digest,
    secretKey,
    auxRand: auxRand ?? _randomBytes(32),
  );
  return <String, String>{
    'X-Lotus-Pubkey': HEX.encode(xOnlyPubkey).toLowerCase(),
    'X-Lotus-Timestamp': timestamp,
    'X-Lotus-Signature': HEX.encode(signature).toLowerCase(),
  };
}

/// Verifies BIP-340 Schnorr blind inbox auth headers for [topicHashHex].
bool verifyPayreqInboxAuthHeaders(
  Map<String, String> headers, {
  required String topicHashHex,
}) {
  final pubkeyHex = headers['X-Lotus-Pubkey']?.trim().toLowerCase();
  final timestamp = headers['X-Lotus-Timestamp']?.trim();
  final sigHex = headers['X-Lotus-Signature']?.trim().toLowerCase();
  if (pubkeyHex == null ||
      timestamp == null ||
      timestamp.isEmpty ||
      sigHex == null ||
      !_hex64Pattern.hasMatch(pubkeyHex) ||
      !_hex128Pattern.hasMatch(sigHex)) {
    return false;
  }
  if (payreqTopicHashFromPubkeyHex(pubkeyHex) !=
      topicHashHex.trim().toLowerCase()) {
    return false;
  }
  final digest = payreqPullAuthDigest(topicHashHex, timestamp);
  return verifySchnorrBip340(
    Uint8List.fromList(HEX.decode(sigHex)),
    digest,
    Uint8List.fromList(HEX.decode(pubkeyHex)),
  );
}

/// Proof-of-possession payload for subscribing a device to a pubkey-bound push topic.
class PushTopicProof {
  const PushTopicProof({
    required this.pubkeyXOnly,
    required this.nonce,
    required this.signature,
  });

  final String pubkeyXOnly;
  final String nonce;
  final String signature;

  Map<String, Object?> toJson() => <String, Object?>{
    'pubkeyXOnly': pubkeyXOnly,
    'nonce': nonce,
    'signature': signature,
  };
}

/// Computes `sha256("lotus/push/v1:subscribe:" + deviceId + ":" + topicHash + ":" + nonce)`.
Uint8List pushSubscribeAuthDigest({
  required String deviceId,
  required String topicHashHex,
  required String nonce,
}) {
  final normalizedTopic = topicHashHex.trim().toLowerCase();
  if (!_hex64Pattern.hasMatch(normalizedTopic)) {
    throw const FormatException('Expected 64-char hex topic hash');
  }
  if (deviceId.trim().isEmpty || nonce.trim().isEmpty) {
    throw const FormatException('deviceId and nonce must be non-empty');
  }
  return _sha256(
    utf8.encode(
      'lotus/push/v1:subscribe:${deviceId.trim()}:$normalizedTopic:${nonce.trim()}',
    ),
  );
}

/// Signs a single-use challenge nonce proving ownership of [xOnlyPubkey] for push topic registration.
PushTopicProof signPushSubscribeProof({
  required Uint8List secretKey,
  required Uint8List xOnlyPubkey,
  required String deviceId,
  required String topicHashHex,
  required String nonce,
  Uint8List? auxRand,
}) {
  final digest = pushSubscribeAuthDigest(
    deviceId: deviceId,
    topicHashHex: topicHashHex,
    nonce: nonce,
  );
  final sig = signSchnorrBip340(
    digest,
    secretKey,
    auxRand: auxRand ?? _randomBytes(32),
  );
  return PushTopicProof(
    pubkeyXOnly: HEX.encode(xOnlyPubkey).toLowerCase(),
    nonce: nonce.trim(),
    signature: HEX.encode(sig).toLowerCase(),
  );
}

/// Verifies a BIP-340 Schnorr push topic proof-of-possession.
bool verifyPushSubscribeProof(
  PushTopicProof proof, {
  required String deviceId,
  required String topicHashHex,
}) {
  final pubkeyHex = proof.pubkeyXOnly.trim().toLowerCase();
  final sigHex = proof.signature.trim().toLowerCase();
  if (!_hex64Pattern.hasMatch(pubkeyHex) || !_hex128Pattern.hasMatch(sigHex)) {
    return false;
  }
  final digest = pushSubscribeAuthDigest(
    deviceId: deviceId,
    topicHashHex: topicHashHex,
    nonce: proof.nonce,
  );
  return verifySchnorrBip340(
    Uint8List.fromList(HEX.decode(sigHex)),
    digest,
    Uint8List.fromList(HEX.decode(pubkeyHex)),
  );
}

/// Optional sender metadata inside an E2E encrypted inbox envelope.
class PayreqSender {
  const PayreqSender({this.name, this.paymentCode});

  final String? name;
  final String? paymentCode;

  Map<String, Object?> toJson() => <String, Object?>{
    if (name != null && name!.isNotEmpty) 'name': name,
    if (paymentCode != null && paymentCode!.isNotEmpty)
      'paymentCode': paymentCode,
  };

  factory PayreqSender.fromJson(Object? raw) {
    if (raw == null) return const PayreqSender();
    if (raw is! Map) {
      throw const FormatException('Invalid sender object in envelope');
    }
    final name = raw['name'];
    final paymentCode = raw['paymentCode'];
    return PayreqSender(
      name: name is String ? name : null,
      paymentCode: paymentCode is String ? paymentCode : null,
    );
  }
}

const _maxPortablePaymentInt = 0x1fffffffffffff;
final _maxPortablePaymentAmount = BigInt.from(_maxPortablePaymentInt);
const _requiresPortablePaymentInt = bool.fromEnvironment(
  'dart.library.js_interop',
);

BigInt _paymentAmount(Object? value) {
  final amount = switch (value) {
    BigInt() => value,
    int()
        when value > 0 &&
            (!_requiresPortablePaymentInt || value <= _maxPortablePaymentInt) =>
      BigInt.from(value),
    _ => throw const FormatException('Invalid or inexact payment amount'),
  };
  if (amount <= BigInt.zero || amount > maxNativePaymentAtoms) {
    throw const FormatException(
      'Payment amount is outside the supported range',
    );
  }
  return amount;
}

Object _paymentAmountValue(BigInt amount) =>
    amount <= _maxPortablePaymentAmount ? amount.toInt() : amount;

/// Typed body for `type_id == 1` (`payment_request`) envelopes.
class PaymentRequestBody {
  const PaymentRequestBody({
    required this.amountSats,
    required this.replyDestination,
    this.memo = '',
    this.tag = '',
  });

  final BigInt amountSats;
  final String memo;
  final String tag;
  final String replyDestination;

  Map<String, Object?> _toMap() => <String, Object?>{
    'amountSats': _paymentAmountValue(amountSats),
    if (memo.isNotEmpty) 'memo': memo,
    if (tag.isNotEmpty) 'tag': tag,
    'replyDestination': replyDestination,
  };

  factory PaymentRequestBody.fromMap(Map<String, Object?> map) {
    final amount = _paymentAmount(map['amountSats']);
    final replyRaw = map['replyDestination'];
    final memoRaw = map['memo'];
    final tagRaw = map['tag'];
    if (replyRaw is! String || replyRaw.trim().isEmpty) {
      throw const FormatException(
        'replyDestination must be a non-empty string',
      );
    }
    return PaymentRequestBody(
      amountSats: amount,
      memo: memoRaw is String ? memoRaw : '',
      tag: tagRaw is String ? tagRaw : '',
      replyDestination: replyRaw.trim(),
    );
  }
}

/// Typed body for `type_id == 2` (`payment_receipt`) envelopes.
class PaymentReceiptBody {
  const PaymentReceiptBody({
    required this.amountSats,
    required this.txid,
    this.note = '',
    this.tag = '',
    this.replyDestination,
  });

  final BigInt amountSats;
  final String txid;
  final String note;
  final String tag;
  final String? replyDestination;

  Map<String, Object?> _toMap() => <String, Object?>{
    'amountSats': _paymentAmountValue(amountSats),
    'txid': txid,
    if (note.isNotEmpty) 'memo': note,
    if (tag.isNotEmpty) 'tag': tag,
    if (replyDestination != null && replyDestination!.isNotEmpty)
      'replyDestination': replyDestination,
  };

  factory PaymentReceiptBody.fromMap(Map<String, Object?> map) {
    final amount = _paymentAmount(map['amountSats']);
    final txidRaw = map['txid'];
    final noteRaw = map['memo'] ?? map['note'];
    final tagRaw = map['tag'];
    final replyRaw = map['replyDestination'];
    if (txidRaw is! String || txidRaw.trim().isEmpty) {
      throw const FormatException('txid must be a non-empty string');
    }
    return PaymentReceiptBody(
      amountSats: amount,
      txid: txidRaw.trim().toLowerCase(),
      note: noteRaw is String ? noteRaw : '',
      tag: tagRaw is String ? tagRaw : '',
      replyDestination: replyRaw is String && replyRaw.trim().isNotEmpty
          ? replyRaw.trim()
          : null,
    );
  }
}

int? _kindStringToCode(String kind) => switch (kind) {
  payreqKindPaymentRequest => payreqKindCodePaymentRequest,
  payreqKindPaymentReceipt => payreqKindCodePaymentReceipt,
  payreqKindGiftClaimed => payreqKindCodeGiftClaimed,
  _ => null,
};

String _kindCodeToString(int code) => switch (code) {
  payreqKindCodePaymentRequest => payreqKindPaymentRequest,
  payreqKindCodePaymentReceipt => payreqKindPaymentReceipt,
  payreqKindCodeGiftClaimed => payreqKindGiftClaimed,
  _ => 'kind_$code',
};

Map<int, Object?> _encodeRaptureTimestamp(DateTime dt) {
  final utc = dt.toUtc();
  final totalMicros = utc.microsecondsSinceEpoch;
  final secs = totalMicros >= 0
      ? totalMicros ~/ 1000000
      : ((totalMicros - 999999) ~/ 1000000);
  final nanos = (totalMicros - secs * 1000000) * 1000;
  return <int, Object?>{0: secs, 1: nanos};
}

DateTime _decodeRaptureTimestamp(Object? value) {
  if (value is Map<int, Object?>) {
    final secs = value[0];
    final nanos = value[1];
    if (secs is! int ||
        nanos is! int ||
        nanos < 0 ||
        nanos > _maxTimestampNanos) {
      throw const FormatException('Invalid Rapture CBOR timestamp');
    }
    return DateTime.fromMicrosecondsSinceEpoch(
      secs * 1000000 + nanos ~/ 1000,
      isUtc: true,
    );
  }
  if (value is String) {
    return DateTime.parse(value).toUtc();
  }
  if (value is int) {
    return DateTime.fromMillisecondsSinceEpoch(value * 1000, isUtc: true);
  }
  throw const FormatException('Invalid envelope timestamp');
}

/// Versioned, extensible E2E encrypted message envelope aligned with Rapture
/// deterministic CBOR v1 (`common.cddl`):
///
/// Outer decrypted CBOR envelope (`rapture-envelope`):
/// ```cddl
/// {
///   0: uint .le 4294967295, ; type_id (1=payment_request, 2=payment_receipt)
///   1: 1..4294967295,       ; schema_version
///   2: 1..4294967295,       ; min_reader_version
///   3: bstr,                ; canonical-CBOR inner payload bytes
/// }
/// ```
///
/// Inner payload (`key 3` `bstr`, 0-indexed unsigned integer keys):
/// - `0`: `id` (`uuid-16` 16-byte `bstr` when 32-hex, else `tstr`)
/// - `1`: `createdAt` (`timestamp = { 0: secs, 1: nanos }`)
/// - `2`: `expiresAt` (`timestamp = { 0: secs, 1: nanos }`)
/// - `3`: `senderName` (`tstr`, optional)
/// - `4`: `senderPaymentCode` (`tstr`, optional)
/// - `5`: `body` (0-indexed `uint` map: `0: amountSats`, `1: memo/note`,
///        `2: tag`, `3: replyDestination`, `4: txid` as `digest-32` 32B `bstr`)
class PayreqEnvelope {
  const PayreqEnvelope({
    this.v = payreqEnvelopeVersion,
    this.minReaderVersion = payreqEnvelopeVersion,
    required this.kind,
    this.kindCode,
    required this.id,
    required this.createdAt,
    required this.expiresAt,
    required this.sender,
    required this.body,
    this.senderVerified = false,
    this.senderSignature,
  });

  final int v;
  final int minReaderVersion;
  final String kind;
  final int? kindCode;
  final String id;
  final DateTime createdAt;
  final DateTime expiresAt;
  final PayreqSender sender;
  final Map<String, Object?> body;

  /// True only when the decrypted Rapture CBOR envelope carried a valid 64-byte
  /// BIP-340 sealed-sender signature matching [sender.paymentCode]'s scan pubkey.
  final bool senderVerified;

  /// Raw 64-byte inner BIP-340 sealed-sender signature, if present.
  final Uint8List? senderSignature;

  int get resolvedKindCode => kindCode ?? _kindStringToCode(kind) ?? 0;

  bool get isPaymentRequest =>
      resolvedKindCode == payreqKindCodePaymentRequest ||
      kind == payreqKindPaymentRequest;

  bool get isPaymentReceipt =>
      resolvedKindCode == payreqKindCodePaymentReceipt ||
      kind == payreqKindPaymentReceipt;

  bool get isGiftClaimed =>
      resolvedKindCode == payreqKindCodeGiftClaimed ||
      kind == payreqKindGiftClaimed;

  /// Parses [body] as a [PaymentRequestBody] when [isPaymentRequest] is true,
  /// or returns `null` for other/unknown future `type_id` values.
  PaymentRequestBody? get paymentRequestBody =>
      isPaymentRequest ? PaymentRequestBody.fromMap(body) : null;

  /// Parses [body] as a [PaymentReceiptBody] when [isPaymentReceipt] is true,
  /// or returns `null` for other/unknown future `type_id` values.
  PaymentReceiptBody? get paymentReceiptBody =>
      isPaymentReceipt ? PaymentReceiptBody.fromMap(body) : null;

  bool isExpired({DateTime? now}) =>
      (now ?? DateTime.now().toUtc()).isAfter(expiresAt);

  factory PayreqEnvelope.paymentRequest({
    required String id,
    required Object amountSats,
    required String replyDestination,
    String memo = '',
    String tag = '',
    PayreqSender sender = const PayreqSender(),
    DateTime? createdAt,
    Duration ttl = const Duration(days: 7),
  }) {
    final created = (createdAt ?? DateTime.now()).toUtc();
    return PayreqEnvelope(
      v: payreqEnvelopeVersion,
      minReaderVersion: payreqEnvelopeVersion,
      kind: payreqKindPaymentRequest,
      kindCode: payreqKindCodePaymentRequest,
      id: id,
      createdAt: created,
      expiresAt: created.add(ttl),
      sender: sender,
      body: PaymentRequestBody(
        amountSats: _paymentAmount(amountSats),
        memo: memo,
        tag: tag,
        replyDestination: replyDestination,
      )._toMap(),
    );
  }

  factory PayreqEnvelope.paymentReceipt({
    required String id,
    required Object amountSats,
    required String txid,
    String note = '',
    String tag = '',
    String? replyDestination,
    PayreqSender sender = const PayreqSender(),
    DateTime? createdAt,
    Duration ttl = const Duration(days: 7),
  }) {
    final created = (createdAt ?? DateTime.now()).toUtc();
    return PayreqEnvelope(
      v: payreqEnvelopeVersion,
      minReaderVersion: payreqEnvelopeVersion,
      kind: payreqKindPaymentReceipt,
      kindCode: payreqKindCodePaymentReceipt,
      id: id,
      createdAt: created,
      expiresAt: created.add(ttl),
      sender: sender,
      body: PaymentReceiptBody(
        amountSats: _paymentAmount(amountSats),
        txid: txid,
        note: note,
        tag: tag,
        replyDestination: replyDestination,
      )._toMap(),
    );
  }

  /// Constructs a `gift_claimed` envelope (`type_id = 3`) for bi-directional
  /// contact pairing when a recipient sweeps a GiftClaim payment link.
  factory PayreqEnvelope.giftClaimed({
    required String id,
    required String claimTxid,
    String fundingTxid = '',
    required String recipientPaymentCode,
    String recipientName = '',
    DateTime? createdAt,
    Duration ttl = const Duration(days: 7),
  }) {
    final cleanClaimTxid = claimTxid.trim().toLowerCase();
    if (!_hex64Pattern.hasMatch(cleanClaimTxid)) {
      throw const FormatException('claimTxid must be a 64-char hex string');
    }
    final cleanCode = recipientPaymentCode.trim();
    if (cleanCode.isEmpty) {
      throw const FormatException('recipientPaymentCode is required');
    }
    final cleanFundingTxid = fundingTxid.trim().toLowerCase();
    final cleanName = recipientName.trim().length > 40
        ? recipientName.trim().substring(0, 40)
        : recipientName.trim();
    final created = (createdAt ?? DateTime.now()).toUtc();
    return PayreqEnvelope(
      v: payreqEnvelopeVersion,
      minReaderVersion: payreqEnvelopeVersion,
      kind: payreqKindGiftClaimed,
      kindCode: payreqKindCodeGiftClaimed,
      id: id,
      createdAt: created,
      expiresAt: created.add(ttl),
      sender: PayreqSender(
        name: cleanName.isNotEmpty ? cleanName : null,
        paymentCode: cleanCode,
      ),
      body: <String, Object?>{
        'txid': cleanClaimTxid,
        'replyDestination': cleanCode,
        if (_hex64Pattern.hasMatch(cleanFundingTxid))
          'fundingTxid': cleanFundingTxid,
        if (cleanName.isNotEmpty) 'recipientName': cleanName,
      },
    );
  }

  Map<String, Object?> toJson() {
    final amount = body['amountSats'];
    if (_requiresPortablePaymentInt &&
        amount is BigInt &&
        amount > _maxPortablePaymentAmount) {
      throw const FormatException('Large payment amounts require CBOR');
    }
    return <String, Object?>{
      'v': v,
      'kind': kind,
      'id': id,
      'createdAt': createdAt.toUtc().toIso8601String(),
      'expiresAt': expiresAt.toUtc().toIso8601String(),
      'sender': sender.toJson(),
      'body': amount is BigInt
          ? {...body, 'amountSats': _paymentAmount(amount).toInt()}
          : body,
    };
  }

  /// Encodes this envelope into Rapture deterministic CBOR v1 framing:
  /// `{ 0: type_id, 1: schema_version, 2: min_reader_version, 3: bstr(innerPayload), 4?: bstr64(sealedSenderSig) }`.
  ///
  /// When [senderSecretKey] is provided, signs
  /// `sha256("lotus/vase-msg/v1:" || innerPayloadCborBytes)` with BIP-340
  /// Schnorr and attaches the 64-byte signature at outer key `4` (inside ECIES).
  Uint8List toCbor({Uint8List? senderSecretKey, Uint8List? sigAuxRand}) {
    final cborBody = <int, Object?>{};
    body.forEach((key, value) {
      if (value == null) return;
      switch (key) {
        case 'amountSats':
          cborBody[0] = _paymentAmountValue(_paymentAmount(value));
        case 'memo':
        case 'note':
          if (value is String && value.isNotEmpty) cborBody[1] = value;
        case 'tag':
          if (value is String && value.isNotEmpty) cborBody[2] = value;
        case 'replyDestination':
          if (value is String && value.isNotEmpty) cborBody[3] = value;
        case 'txid':
          if (value is String) {
            final lower = value.trim().toLowerCase();
            if (_hex64Pattern.hasMatch(lower)) {
              cborBody[4] = Uint8List.fromList(HEX.decode(lower));
            } else if (lower.isNotEmpty) {
              cborBody[4] = lower;
            }
          }
        default:
          // Preserve custom integer keys if encoded as stringified uint, else skip.
          final maybeInt = int.tryParse(key);
          if (maybeInt != null && maybeInt >= 5) {
            cborBody[maybeInt] = value;
          }
      }
    });

    final lowerId = id.trim().toLowerCase();
    final Object encodedId = _hex32Pattern.hasMatch(lowerId)
        ? Uint8List.fromList(HEX.decode(lowerId))
        : id;

    final innerPayload = <int, Object?>{
      0: encodedId,
      1: _encodeRaptureTimestamp(createdAt),
      2: _encodeRaptureTimestamp(expiresAt),
      if (sender.name != null && sender.name!.isNotEmpty) 3: sender.name,
      if (sender.paymentCode != null && sender.paymentCode!.isNotEmpty)
        4: sender.paymentCode,
      5: cborBody,
    };

    final innerBytes = cborEncode(innerPayload);
    Uint8List? sealedSig;
    if (senderSecretKey != null) {
      final digest = payreqSealedSenderDigest(innerBytes);
      sealedSig = signSchnorrBip340(
        digest,
        senderSecretKey,
        auxRand: sigAuxRand ?? _randomBytes(32),
      );
    } else if (senderSignature != null && senderSignature!.length == 64) {
      sealedSig = senderSignature;
    }

    final outerEnvelope = <int, Object?>{
      0: resolvedKindCode,
      1: v,
      2: minReaderVersion,
      3: innerBytes,
      4: ?sealedSig,
    };
    return cborEncode(outerEnvelope);
  }

  /// Decodes a Rapture deterministic CBOR v1 envelope.
  ///
  /// Enforces `min_reader_version <= supportedVersion` (default
  /// [payreqEnvelopeVersion]); throws [PayreqUnsupportedVersionException] when
  /// the envelope requires a newer reader. When `min_reader_version <= supportedVersion`,
  /// unknown additive unsigned-int keys and unknown `type_id` values decode
  /// cleanly without crashing.
  factory PayreqEnvelope.fromCbor(
    Uint8List bytes, {
    int supportedVersion = payreqEnvelopeVersion,
  }) {
    final decoded = cborDecode(bytes);
    if (decoded is! Map<int, Object?>) {
      throw const FormatException('Rapture CBOR envelope must be a uint-keyed map');
    }

    final typeIdRaw = decoded[0];
    final schemaVersionRaw = decoded[1];
    final minReaderVersionRaw = decoded[2];
    final payloadBytesRaw = decoded[3];

    if (typeIdRaw is! int || typeIdRaw < 0 || typeIdRaw > _maxUint32) {
      throw const FormatException('Invalid Rapture CBOR type_id');
    }
    if (schemaVersionRaw is! int ||
        schemaVersionRaw < 1 ||
        schemaVersionRaw > _maxUint32) {
      throw const FormatException('Invalid Rapture CBOR schema_version');
    }
    if (minReaderVersionRaw is! int ||
        minReaderVersionRaw < 1 ||
        minReaderVersionRaw > _maxUint32 ||
        minReaderVersionRaw > schemaVersionRaw) {
      throw const FormatException('Invalid Rapture CBOR min_reader_version');
    }
    if (minReaderVersionRaw > supportedVersion) {
      throw PayreqUnsupportedVersionException(
        minReaderVersion: minReaderVersionRaw,
        supportedVersion: supportedVersion,
      );
    }
    if (payloadBytesRaw is! Uint8List || payloadBytesRaw.isEmpty) {
      throw const FormatException('Rapture CBOR envelope payload must be bstr');
    }

    final innerDecoded = cborDecode(payloadBytesRaw);
    if (innerDecoded is! Map<int, Object?>) {
      throw const FormatException('Rapture CBOR payload must be a uint-keyed map');
    }

    final idRaw = innerDecoded[0];
    final createdRaw = innerDecoded[1];
    final expiresRaw = innerDecoded[2];
    final senderNameRaw = innerDecoded[3];
    final senderPayCodeRaw = innerDecoded[4];
    final bodyRaw = innerDecoded[5];

    final String idStr;
    if (idRaw is Uint8List && idRaw.length == 16) {
      idStr = HEX.encode(idRaw).toLowerCase();
    } else if (idRaw is String && idRaw.trim().isNotEmpty) {
      idStr = idRaw.trim();
    } else {
      throw const FormatException('Invalid Rapture CBOR uuid-16 id');
    }

    final createdAt = _decodeRaptureTimestamp(createdRaw);
    final expiresAt = _decodeRaptureTimestamp(expiresRaw);

    final parsedBody = <String, Object?>{};
    if (bodyRaw is Map<int, Object?>) {
      bodyRaw.forEach((k, val) {
        switch (k) {
          case 0:
            parsedBody['amountSats'] = val;
          case 1:
            parsedBody['memo'] = val;
          case 2:
            parsedBody['tag'] = val;
          case 3:
            parsedBody['replyDestination'] = val;
          case 4:
            if (val is Uint8List) {
              if (val.length != 32) {
                throw const FormatException('txid must be a 32-byte digest-32');
              }
              parsedBody['txid'] = HEX.encode(val).toLowerCase();
            } else {
              parsedBody['txid'] = val;
            }
          default:
            // Additive unknown unsigned-int keys are ignored cleanly.
            break;
        }
      });
    } else if (bodyRaw != null) {
      throw const FormatException('Rapture CBOR payload body must be a map');
    }
    if (typeIdRaw == payreqKindCodePaymentRequest ||
        typeIdRaw == payreqKindCodePaymentReceipt) {
      parsedBody['amountSats'] = _paymentAmountValue(
        _paymentAmount(parsedBody['amountSats']),
      );
    }

    final senderPayCode = senderPayCodeRaw is String ? senderPayCodeRaw : null;
    final sealedSigRaw = decoded[4];
    Uint8List? sealedSig;
    var verified = false;
    if (sealedSigRaw is Uint8List && sealedSigRaw.length == 64) {
      sealedSig = sealedSigRaw;
      if (senderPayCode != null && senderPayCode.trim().isNotEmpty) {
        final decodedSender = _tryDecodeActivePaymentCode(senderPayCode);
        if (decodedSender != null) {
          final digest = payreqSealedSenderDigest(payloadBytesRaw);
          try {
            verified = verifySchnorrBip340(
              sealedSig,
              digest,
              decodedSender.scanPublicKey,
            );
          } catch (_) {
            verified = false;
          }
        }
      }
    }

    return PayreqEnvelope(
      v: schemaVersionRaw,
      minReaderVersion: minReaderVersionRaw,
      kind: _kindCodeToString(typeIdRaw),
      kindCode: typeIdRaw,
      id: idStr,
      createdAt: createdAt,
      expiresAt: expiresAt,
      sender: PayreqSender(
        name: senderNameRaw is String ? senderNameRaw : null,
        paymentCode: senderPayCode,
      ),
      body: parsedBody,
      senderVerified: verified,
      senderSignature: sealedSig,
    );
  }

  factory PayreqEnvelope.fromJson(Object? raw) {
    if (raw is! Map) {
      throw const FormatException('Envelope must be a JSON object');
    }
    final v = raw['v'];
    final kind = raw['kind'];
    final id = raw['id'];
    final createdAtRaw = raw['createdAt'];
    final expiresAtRaw = raw['expiresAt'];
    final bodyRaw = raw['body'];
    if (v is! int || v < 1) {
      throw const FormatException('Invalid envelope version');
    }
    if (kind is! String || kind.trim().isEmpty) {
      throw const FormatException('Invalid envelope kind');
    }
    if (id is! String || id.trim().isEmpty) {
      throw const FormatException('Invalid envelope id');
    }
    final createdAt = _decodeRaptureTimestamp(createdAtRaw);
    final expiresAt = _decodeRaptureTimestamp(expiresAtRaw);
    if (bodyRaw is! Map) {
      throw const FormatException('Envelope body must be a JSON object');
    }
    final body = <String, Object?>{};
    bodyRaw.forEach((key, value) {
      if (key is String) body[key] = value;
    });
    return PayreqEnvelope(
      v: v,
      minReaderVersion: payreqEnvelopeVersion,
      kind: kind.trim(),
      kindCode: _kindStringToCode(kind.trim()),
      id: id.trim(),
      createdAt: createdAt,
      expiresAt: expiresAt,
      sender: PayreqSender.fromJson(raw['sender']),
      body: body,
    );
  }
}

/// Encrypts [envelope] as Rapture deterministic CBOR v1 into a raw binary ECIES blob:
/// `[0x01][33-byte compressed ephemeral pubkey][12-byte GCM nonce][ciphertext + 16-byte tag]`.
///
/// When [senderSecretKey] is supplied, signs the inner CBOR payload with BIP-340
/// Schnorr (sealed-sender authentication, invisible to the blind relay server).
Uint8List encryptPayreqEnvelopeBytes({
  required PayreqEnvelope envelope,
  required Uint8List recipientXOnlyPubkey,
  Uint8List? senderSecretKey,
  Uint8List? sigAuxRand,
  Uint8List? ephemeralSecret,
  Uint8List? nonce,
}) {
  if (recipientXOnlyPubkey.length != 32) {
    throw const FormatException('Expected 32-byte x-only recipient public key');
  }
  final ephSecret = ephemeralSecret ?? _randomSecp256k1Scalar();
  final ephPub33 = _compressedPublicKeyFromSecret(ephSecret);
  final sharedPoint = ecdh(ephSecret, recipientXOnlyPubkey);
  final sharedX = Uint8List.fromList(sharedPoint.sublist(1, 33));
  final recipientHex = HEX.encode(recipientXOnlyPubkey).toLowerCase();
  final aesKey = _deriveAesKey(
    sharedX: sharedX,
    ephemeralPubkey33: ephPub33,
    recipientXOnlyHex: recipientHex,
  );
  final iv = nonce ?? _randomBytes(12);
  if (iv.length != 12) {
    throw const FormatException('AES-GCM nonce must be 12 bytes');
  }
  final aad = Uint8List.fromList([
    payreqCipherVersion,
    ...ephPub33,
    ...recipientXOnlyPubkey,
  ]);
  final plaintext = envelope.toCbor(
    senderSecretKey: senderSecretKey,
    sigAuxRand: sigAuxRand,
  );
  final cipher = GCMBlockCipher(AESEngine())
    ..init(true, AEADParameters(KeyParameter(aesKey), 128, iv, aad));
  final encrypted = cipher.process(plaintext);

  // Zero sensitive ephemeral intermediates.
  sharedX.fillRange(0, sharedX.length, 0);
  aesKey.fillRange(0, aesKey.length, 0);
  if (ephemeralSecret == null) {
    ephSecret.fillRange(0, ephSecret.length, 0);
  }

  final blob = Uint8List.fromList([
    payreqCipherVersion,
    ...ephPub33,
    ...iv,
    ...encrypted,
  ]);
  if (blob.length > payreqMaxCiphertextBytes) {
    throw const FormatException(
      'Encrypted envelope exceeds 8 KiB blind inbox limit',
    );
  }
  return blob;
}

/// Encrypts [envelope] to [recipientXOnlyPubkey] using compact binary ECIES +
/// Rapture deterministic CBOR v1, returning base64 ciphertext for HTTP transport.
String encryptPayreqEnvelope({
  required PayreqEnvelope envelope,
  required Uint8List recipientXOnlyPubkey,
  Uint8List? senderSecretKey,
  Uint8List? sigAuxRand,
  Uint8List? ephemeralSecret,
  Uint8List? nonce,
}) => base64Encode(
  encryptPayreqEnvelopeBytes(
    envelope: envelope,
    recipientXOnlyPubkey: recipientXOnlyPubkey,
    senderSecretKey: senderSecretKey,
    sigAuxRand: sigAuxRand,
    ephemeralSecret: ephemeralSecret,
    nonce: nonce,
  ),
);

/// Decrypts a raw binary ECIES blob into a [PayreqEnvelope].
///
/// Decodes Rapture deterministic CBOR v1 payloads (and falls back cleanly if a
/// legacy UTF-8 JSON object payload starting with `{` is encountered).
PayreqEnvelope decryptPayreqEnvelopeBytes({
  required Uint8List blob,
  required Uint8List recipientSecretKey,
  required Uint8List recipientXOnlyPubkey,
  int supportedVersion = payreqEnvelopeVersion,
}) {
  if (recipientSecretKey.length != 32 || recipientXOnlyPubkey.length != 32) {
    throw const FormatException('Expected 32-byte recipient keypair');
  }
  // Minimum: 1 version + 33 ephemeral pubkey + 12 nonce + 16 GCM tag = 62 bytes.
  if (blob.length < 62 || blob.length > payreqMaxCiphertextBytes) {
    throw const FormatException('Ciphertext length out of bounds');
  }
  if (blob[0] != payreqCipherVersion) {
    throw FormatException('Unsupported ciphertext version: ${blob[0]}');
  }
  final ephPub33 = Uint8List.fromList(blob.sublist(1, 34));
  final iv = Uint8List.fromList(blob.sublist(34, 46));
  final ciphertextWithTag = Uint8List.fromList(blob.sublist(46));

  final sharedPoint = ecdh(recipientSecretKey, ephPub33);
  final sharedX = Uint8List.fromList(sharedPoint.sublist(1, 33));
  final recipientHex = HEX.encode(recipientXOnlyPubkey).toLowerCase();
  final aesKey = _deriveAesKey(
    sharedX: sharedX,
    ephemeralPubkey33: ephPub33,
    recipientXOnlyHex: recipientHex,
  );
  final aad = Uint8List.fromList([
    payreqCipherVersion,
    ...ephPub33,
    ...recipientXOnlyPubkey,
  ]);

  Uint8List plaintext;
  try {
    final cipher = GCMBlockCipher(AESEngine())
      ..init(false, AEADParameters(KeyParameter(aesKey), 128, iv, aad));
    plaintext = cipher.process(ciphertextWithTag);
  } on InvalidCipherTextException {
    throw const FormatException('Failed to authenticate encrypted envelope');
  } finally {
    sharedX.fillRange(0, sharedX.length, 0);
    aesKey.fillRange(0, aesKey.length, 0);
  }

  if (plaintext.isNotEmpty && plaintext[0] == 0x7b) {
    // Graceful fallback if a legacy JSON object payload is received.
    return PayreqEnvelope.fromJson(jsonDecode(utf8.decode(plaintext)));
  }
  return PayreqEnvelope.fromCbor(plaintext, supportedVersion: supportedVersion);
}

/// Decrypts a base64 ECIES ciphertext using [recipientSecretKey] and [recipientXOnlyPubkey].
PayreqEnvelope decryptPayreqEnvelope({
  required String ciphertextBase64,
  required Uint8List recipientSecretKey,
  required Uint8List recipientXOnlyPubkey,
  int supportedVersion = payreqEnvelopeVersion,
}) {
  final Uint8List blob;
  try {
    blob = Uint8List.fromList(base64Decode(ciphertextBase64.trim()));
  } catch (_) {
    throw const FormatException('Invalid base64 ciphertext');
  }
  return decryptPayreqEnvelopeBytes(
    blob: blob,
    recipientSecretKey: recipientSecretKey,
    recipientXOnlyPubkey: recipientXOnlyPubkey,
    supportedVersion: supportedVersion,
  );
}

/// Generates a random 16-byte lowercase hex message identifier.
String generatePayreqId() => HEX.encode(_randomBytes(16));
