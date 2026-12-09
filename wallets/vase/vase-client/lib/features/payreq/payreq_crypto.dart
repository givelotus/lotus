import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCode, ecdh, signSchnorrBip340, verifySchnorrBip340;
import 'package:pointycastle/export.dart';

import 'cbor.dart';

/// Current version of the extensible E2E encrypted inbox envelope.
const int payreqEnvelopeVersion = 1;

/// Compact CBOR integer kind code for peer-to-peer payment requests.
const int payreqKindCodePaymentRequest = 1;

/// Compact CBOR integer kind code for peer-to-peer E2E payment receipts.
const int payreqKindCodePaymentReceipt = 2;

/// Human-readable kind string for peer-to-peer payment requests.
const String payreqKindPaymentRequest = 'payment_request';

/// Human-readable kind string for peer-to-peer payment receipts.
const String payreqKindPaymentReceipt = 'payment_receipt';

/// Binary ECIES ciphertext format version prefix.
const int payreqCipherVersion = 1;

/// Maximum serialized ciphertext payload accepted by the blind inbox (8 KiB).
const int payreqMaxCiphertextBytes = 8 * 1024;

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

/// Typed body for `kind == "payment_request"` (CBOR kind `1`) envelopes.
class PaymentRequestBody {
  const PaymentRequestBody({
    required this.amountSats,
    required this.replyDestination,
    this.memo = '',
    this.tag = '',
  });

  final int amountSats;
  final String memo;
  final String tag;
  final String replyDestination;

  Map<String, Object?> toJson() => <String, Object?>{
    'amountSats': amountSats,
    if (memo.isNotEmpty) 'memo': memo,
    if (tag.isNotEmpty) 'tag': tag,
    'replyDestination': replyDestination,
  };

  factory PaymentRequestBody.fromMap(Map<String, Object?> map) {
    final amountRaw = map['amountSats'];
    final replyRaw = map['replyDestination'];
    final memoRaw = map['memo'];
    final tagRaw = map['tag'];
    if (amountRaw is! int || amountRaw <= 0) {
      throw const FormatException('amountSats must be a positive integer');
    }
    if (replyRaw is! String || replyRaw.trim().isEmpty) {
      throw const FormatException('replyDestination must be a non-empty string');
    }
    return PaymentRequestBody(
      amountSats: amountRaw,
      memo: memoRaw is String ? memoRaw : '',
      tag: tagRaw is String ? tagRaw : '',
      replyDestination: replyRaw.trim(),
    );
  }
}

/// Typed body for `kind == "payment_receipt"` (CBOR kind `2`) envelopes.
class PaymentReceiptBody {
  const PaymentReceiptBody({
    required this.amountSats,
    required this.txid,
    this.note = '',
    this.tag = '',
    this.replyDestination,
  });

  final int amountSats;
  final String txid;
  final String note;
  final String tag;
  final String? replyDestination;

  Map<String, Object?> toJson() => <String, Object?>{
    'amountSats': amountSats,
    'txid': txid,
    if (note.isNotEmpty) 'memo': note,
    if (tag.isNotEmpty) 'tag': tag,
    if (replyDestination != null && replyDestination!.isNotEmpty)
      'replyDestination': replyDestination,
  };

  factory PaymentReceiptBody.fromMap(Map<String, Object?> map) {
    final amountRaw = map['amountSats'];
    final txidRaw = map['txid'];
    final noteRaw = map['memo'] ?? map['note'];
    final tagRaw = map['tag'];
    final replyRaw = map['replyDestination'];
    if (amountRaw is! int || amountRaw <= 0) {
      throw const FormatException('amountSats must be a positive integer');
    }
    if (txidRaw is! String || txidRaw.trim().isEmpty) {
      throw const FormatException('txid must be a non-empty string');
    }
    return PaymentReceiptBody(
      amountSats: amountRaw,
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
  _ => null,
};

String _kindCodeToString(int code) => switch (code) {
  payreqKindCodePaymentRequest => payreqKindPaymentRequest,
  payreqKindCodePaymentReceipt => payreqKindPaymentReceipt,
  _ => 'kind_$code',
};

/// Versioned, extensible E2E encrypted message envelope encoded as compact
/// RFC 8949 CBOR with integer keys.
///
/// Unknown future `kind` codes and unknown integer keys decode cleanly without
/// throwing so older clients remain forward-compatible.
class PayreqEnvelope {
  const PayreqEnvelope({
    this.v = payreqEnvelopeVersion,
    required this.kind,
    this.kindCode,
    required this.id,
    required this.createdAt,
    required this.expiresAt,
    required this.sender,
    required this.body,
  });

  final int v;
  final String kind;
  final int? kindCode;
  final String id;
  final DateTime createdAt;
  final DateTime expiresAt;
  final PayreqSender sender;
  final Map<String, Object?> body;

  int? get resolvedKindCode => kindCode ?? _kindStringToCode(kind);

  bool get isPaymentRequest =>
      resolvedKindCode == payreqKindCodePaymentRequest ||
      kind == payreqKindPaymentRequest;

  bool get isPaymentReceipt =>
      resolvedKindCode == payreqKindCodePaymentReceipt ||
      kind == payreqKindPaymentReceipt;

  /// Parses [body] as a [PaymentRequestBody] when [isPaymentRequest] is true,
  /// or returns `null` for other/unknown future `kind` values.
  PaymentRequestBody? get paymentRequestBody =>
      isPaymentRequest ? PaymentRequestBody.fromMap(body) : null;

  /// Parses [body] as a [PaymentReceiptBody] when [isPaymentReceipt] is true,
  /// or returns `null` for other/unknown future `kind` values.
  PaymentReceiptBody? get paymentReceiptBody =>
      isPaymentReceipt ? PaymentReceiptBody.fromMap(body) : null;

  bool isExpired({DateTime? now}) =>
      (now ?? DateTime.now().toUtc()).isAfter(expiresAt);

  factory PayreqEnvelope.paymentRequest({
    required String id,
    required int amountSats,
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
      kind: payreqKindPaymentRequest,
      kindCode: payreqKindCodePaymentRequest,
      id: id,
      createdAt: created,
      expiresAt: created.add(ttl),
      sender: sender,
      body: PaymentRequestBody(
        amountSats: amountSats,
        memo: memo,
        tag: tag,
        replyDestination: replyDestination,
      ).toJson(),
    );
  }

  factory PayreqEnvelope.paymentReceipt({
    required String id,
    required int amountSats,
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
      kind: payreqKindPaymentReceipt,
      kindCode: payreqKindCodePaymentReceipt,
      id: id,
      createdAt: created,
      expiresAt: created.add(ttl),
      sender: sender,
      body: PaymentReceiptBody(
        amountSats: amountSats,
        txid: txid,
        note: note,
        tag: tag,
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

  /// Encodes this envelope into compact RFC 8949 CBOR with integer keys:
  /// - `1`: version
  /// - `2`: kind (`1` = payment_request, `2` = payment_receipt, or custom int/string)
  /// - `3`: id (16-byte raw bytes when 32-hex, else UTF-8 string)
  /// - `4`: createdAt (unix seconds int)
  /// - `5`: expiresAt (unix seconds int)
  /// - `6`: senderName (omitted if empty)
  /// - `7`: senderPaymentCode (omitted if empty)
  /// - `8`: body map (`1`: amountSats, `2`: memo/note, `3`: tag, `4`: replyDestination, `5`: 32B raw txid)
  Uint8List toCbor() {
    final cborBody = <Object?, Object?>{};
    body.forEach((key, value) {
      if (value == null) return;
      switch (key) {
        case 'amountSats':
          cborBody[1] = value;
        case 'memo':
        case 'note':
          if (value is String && value.isNotEmpty) cborBody[2] = value;
        case 'tag':
          if (value is String && value.isNotEmpty) cborBody[3] = value;
        case 'replyDestination':
          if (value is String && value.isNotEmpty) cborBody[4] = value;
        case 'txid':
          if (value is String) {
            final lower = value.trim().toLowerCase();
            if (_hex64Pattern.hasMatch(lower)) {
              cborBody[5] = Uint8List.fromList(HEX.decode(lower));
            } else if (lower.isNotEmpty) {
              cborBody[5] = lower;
            }
          }
        default:
          cborBody[key] = value;
      }
    });

    final lowerId = id.trim().toLowerCase();
    final Object encodedId = _hex32Pattern.hasMatch(lowerId)
        ? Uint8List.fromList(HEX.decode(lowerId))
        : id;

    final map = <Object?, Object?>{
      1: v,
      2: resolvedKindCode ?? kind,
      3: encodedId,
      4: createdAt.toUtc().millisecondsSinceEpoch ~/ 1000,
      5: expiresAt.toUtc().millisecondsSinceEpoch ~/ 1000,
      if (sender.name != null && sender.name!.isNotEmpty) 6: sender.name,
      if (sender.paymentCode != null && sender.paymentCode!.isNotEmpty)
        7: sender.paymentCode,
      8: cborBody,
    };
    return cborEncode(map);
  }

  /// Decodes a compact RFC 8949 CBOR envelope. Unknown integer keys in the
  /// outer map or body map are ignored cleanly for forward extensibility.
  factory PayreqEnvelope.fromCbor(Uint8List bytes) {
    final decoded = cborDecode(bytes);
    if (decoded is! Map) {
      throw const FormatException('CBOR envelope must be a map');
    }
    final vRaw = decoded[1];
    final kindRaw = decoded[2];
    final idRaw = decoded[3];
    final createdRaw = decoded[4];
    final expiresRaw = decoded[5];
    final senderNameRaw = decoded[6];
    final senderPayCodeRaw = decoded[7];
    final bodyRaw = decoded[8];

    if (vRaw is! int || vRaw < 1) {
      throw const FormatException('Invalid CBOR envelope version');
    }
    final int? kindCode;
    final String kindStr;
    if (kindRaw is int) {
      kindCode = kindRaw;
      kindStr = _kindCodeToString(kindRaw);
    } else if (kindRaw is String && kindRaw.trim().isNotEmpty) {
      kindStr = kindRaw.trim();
      kindCode = _kindStringToCode(kindStr);
    } else {
      throw const FormatException('Invalid CBOR envelope kind');
    }

    final String idStr;
    if (idRaw is Uint8List && idRaw.isNotEmpty) {
      idStr = HEX.encode(idRaw).toLowerCase();
    } else if (idRaw is String && idRaw.trim().isNotEmpty) {
      idStr = idRaw.trim();
    } else {
      throw const FormatException('Invalid CBOR envelope id');
    }

    final createdAt = _parseTimestamp(createdRaw);
    final expiresAt = _parseTimestamp(expiresRaw);

    final parsedBody = <String, Object?>{};
    if (bodyRaw is Map) {
      bodyRaw.forEach((k, val) {
        if (k is int) {
          switch (k) {
            case 1:
              parsedBody['amountSats'] = val;
            case 2:
              parsedBody['memo'] = val;
            case 3:
              parsedBody['tag'] = val;
            case 4:
              parsedBody['replyDestination'] = val;
            case 5:
              parsedBody['txid'] = val is Uint8List
                  ? HEX.encode(val).toLowerCase()
                  : val;
            default:
              // Unknown integer keys are ignored cleanly for forward compatibility.
              break;
          }
        } else if (k is String) {
          parsedBody[k] = val;
        }
      });
    } else if (bodyRaw != null) {
      throw const FormatException('CBOR envelope body must be a map');
    }

    return PayreqEnvelope(
      v: vRaw,
      kind: kindStr,
      kindCode: kindCode,
      id: idStr,
      createdAt: createdAt,
      expiresAt: expiresAt,
      sender: PayreqSender(
        name: senderNameRaw is String ? senderNameRaw : null,
        paymentCode: senderPayCodeRaw is String ? senderPayCodeRaw : null,
      ),
      body: parsedBody,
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
      kindCode: _kindStringToCode(kind.trim()),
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

/// Encrypts [envelope] as compact CBOR into a raw binary ECIES blob:
/// `[0x01][33-byte compressed ephemeral pubkey][12-byte GCM nonce][ciphertext + 16-byte tag]`.
Uint8List encryptPayreqEnvelopeBytes({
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
  final plaintext = envelope.toCbor();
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
/// RFC 8949 CBOR, returning base64 ciphertext for HTTP transport.
String encryptPayreqEnvelope({
  required PayreqEnvelope envelope,
  required Uint8List recipientXOnlyPubkey,
  Uint8List? ephemeralSecret,
  Uint8List? nonce,
}) => base64Encode(
  encryptPayreqEnvelopeBytes(
    envelope: envelope,
    recipientXOnlyPubkey: recipientXOnlyPubkey,
    ephemeralSecret: ephemeralSecret,
    nonce: nonce,
  ),
);

/// Decrypts a raw binary ECIES blob into a [PayreqEnvelope].
///
/// Decodes compact RFC 8949 CBOR payloads (and falls back cleanly if a legacy
/// UTF-8 JSON object payload starting with `{` is encountered).
PayreqEnvelope decryptPayreqEnvelopeBytes({
  required Uint8List blob,
  required Uint8List recipientSecretKey,
  required Uint8List recipientXOnlyPubkey,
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
  return PayreqEnvelope.fromCbor(plaintext);
}

/// Decrypts a base64 ECIES ciphertext using [recipientSecretKey] and [recipientXOnlyPubkey].
PayreqEnvelope decryptPayreqEnvelope({
  required String ciphertextBase64,
  required Uint8List recipientSecretKey,
  required Uint8List recipientXOnlyPubkey,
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
  );
}

/// Generates a random 16-byte lowercase hex message identifier.
String generatePayreqId() => HEX.encode(_randomBytes(16));
