import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCode, ecdh, signSchnorrBip340, verifySchnorrBip340;
import 'package:pointycastle/export.dart';

/// Current version of the extensible E2E encrypted inbox envelope.
const int payreqEnvelopeVersion = 1;

/// Envelope `kind` for peer-to-peer payment requests.
const String payreqKindPaymentRequest = 'payment_request';

/// Binary ECIES ciphertext format version prefix.
const int payreqCipherVersion = 1;

/// Maximum serialized ciphertext payload accepted by the blind inbox (8 KiB).
const int payreqMaxCiphertextBytes = 8 * 1024;

final _secp256k1 = ECDomainParameters('secp256k1');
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

/// Typed body for `kind == "payment_request"` envelopes.
class PaymentRequestBody {
  const PaymentRequestBody({
    required this.amountSats,
    required this.replyDestination,
    this.memo = '',
  });

  final int amountSats;
  final String memo;
  final String replyDestination;

  Map<String, Object?> toJson() => <String, Object?>{
    'amountSats': amountSats,
    'memo': memo,
    'replyDestination': replyDestination,
  };

  factory PaymentRequestBody.fromMap(Map<String, Object?> map) {
    final amountRaw = map['amountSats'];
    final replyRaw = map['replyDestination'];
    final memoRaw = map['memo'];
    if (amountRaw is! int || amountRaw <= 0) {
      throw const FormatException('amountSats must be a positive integer');
    }
    if (replyRaw is! String || replyRaw.trim().isEmpty) {
      throw const FormatException('replyDestination must be a non-empty string');
    }
    return PaymentRequestBody(
      amountSats: amountRaw,
      memo: memoRaw is String ? memoRaw : '',
      replyDestination: replyRaw.trim(),
    );
  }
}

/// Versioned, extensible E2E encrypted message envelope.
///
/// Unknown future `kind` values decode cleanly without throwing so older clients
/// can ignore or gracefully surface them.
class PayreqEnvelope {
  const PayreqEnvelope({
    this.v = payreqEnvelopeVersion,
    required this.kind,
    required this.id,
    required this.createdAt,
    required this.expiresAt,
    required this.sender,
    required this.body,
  });

  final int v;
  final String kind;
  final String id;
  final DateTime createdAt;
  final DateTime expiresAt;
  final PayreqSender sender;
  final Map<String, Object?> body;

  bool get isPaymentRequest => kind == payreqKindPaymentRequest;

  /// Parses [body] as a [PaymentRequestBody] when [isPaymentRequest] is true,
  /// or returns `null` for unknown future `kind` values.
  PaymentRequestBody? get paymentRequestBody =>
      isPaymentRequest ? PaymentRequestBody.fromMap(body) : null;

  bool isExpired({DateTime? now}) =>
      (now ?? DateTime.now().toUtc()).isAfter(expiresAt);

  factory PayreqEnvelope.paymentRequest({
    required String id,
    required int amountSats,
    required String replyDestination,
    String memo = '',
    PayreqSender sender = const PayreqSender(),
    DateTime? createdAt,
    Duration ttl = const Duration(days: 7),
  }) {
    final created = (createdAt ?? DateTime.now()).toUtc();
    return PayreqEnvelope(
      v: payreqEnvelopeVersion,
      kind: payreqKindPaymentRequest,
      id: id,
      createdAt: created,
      expiresAt: created.add(ttl),
      sender: sender,
      body: PaymentRequestBody(
        amountSats: amountSats,
        memo: memo,
        replyDestination: replyDestination,
      ).toJson(),
    );
  }

  Map<String, Object?> toJson() => <String, Object?>{
    'v': v,
    'kind': kind,
    'id': id,
    'createdAt': createdAt.toUtc().toIso8601String(),
    'expiresAt': expiresAt.toUtc().toIso8601String(),
    'sender': sender.toJson(),
    'body': body,
  };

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
    final createdAt = _parseTimestamp(createdAtRaw);
    final expiresAt = _parseTimestamp(expiresAtRaw);
    if (bodyRaw is! Map) {
      throw const FormatException('Envelope body must be a JSON object');
    }
    final body = <String, Object?>{};
    bodyRaw.forEach((key, value) {
      if (key is String) body[key] = value;
    });
    return PayreqEnvelope(
      v: v,
      kind: kind.trim(),
      id: id.trim(),
      createdAt: createdAt,
      expiresAt: expiresAt,
      sender: PayreqSender.fromJson(raw['sender']),
      body: body,
    );
  }

  static DateTime _parseTimestamp(Object? value) {
    if (value is String) {
      return DateTime.parse(value).toUtc();
    }
    if (value is int) {
      return DateTime.fromMillisecondsSinceEpoch(value * 1000, isUtc: true);
    }
    throw const FormatException('Invalid envelope timestamp');
  }
}

/// Encrypts [envelope] to [recipientXOnlyPubkey] using ephemeral secp256k1 ECDH +
/// HKDF-SHA256 + AES-256-GCM, returning base64 ciphertext.
String encryptPayreqEnvelope({
  required PayreqEnvelope envelope,
  required Uint8List recipientXOnlyPubkey,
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
  final plaintext = Uint8List.fromList(utf8.encode(jsonEncode(envelope.toJson())));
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
  return base64Encode(blob);
}

/// Decrypts a base64 ECIES ciphertext using [recipientSecretKey] and [recipientXOnlyPubkey].
PayreqEnvelope decryptPayreqEnvelope({
  required String ciphertextBase64,
  required Uint8List recipientSecretKey,
  required Uint8List recipientXOnlyPubkey,
}) {
  if (recipientSecretKey.length != 32 || recipientXOnlyPubkey.length != 32) {
    throw const FormatException('Expected 32-byte recipient keypair');
  }
  final Uint8List blob;
  try {
    blob = Uint8List.fromList(base64Decode(ciphertextBase64.trim()));
  } catch (_) {
    throw const FormatException('Invalid base64 ciphertext');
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

  final decoded = jsonDecode(utf8.decode(plaintext));
  return PayreqEnvelope.fromJson(decoded);
}

/// Generates a random 16-byte lowercase hex message identifier.
String generatePayreqId() => HEX.encode(_randomBytes(16));
