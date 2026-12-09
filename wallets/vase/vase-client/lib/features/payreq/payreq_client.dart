import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:lotus_dart/nakamoto.dart'
    show LotusPaymentCode, LotusPaymentCodeKeys;
import 'package:lotus_dart/v2.dart' show atomsToXpi;
import 'package:vase/config/constants.dart';
import 'package:vase/config/vase_server_config.dart';

import 'payreq_crypto.dart';

/// Default 7-day TTL for blind inbox envelopes.
const int payreqDefaultTtlSeconds = 7 * 24 * 60 * 60;

/// Exception thrown when the blind inbox or push registration API rejects a request.
class PayreqApiException implements Exception {
  const PayreqApiException(this.statusCode, this.message);

  final int statusCode;
  final String message;

  @override
  String toString() => 'PayreqApiException($statusCode): $message';
}

/// Metadata returned when an encrypted envelope is accepted by the blind inbox.
class PayreqSendResult {
  const PayreqSendResult({required this.id, this.expiresAt});

  final String id;
  final DateTime? expiresAt;
}

/// A decrypted inbox item paired with its server-assigned inbox [id].
class DecryptedInboxItem {
  const DecryptedInboxItem({required this.id, required this.envelope});

  final String id;
  final PayreqEnvelope envelope;
}

/// Builds a shareable fallback payment request link (`https://xpi.cash/s?to=...`)
/// for contacts that only have a plain one-time `xpi1...` address (no Payment Code
/// pubkey for E2E encryption).
String buildShareablePaymentRequestUrl({
  required String to,
  required BigInt amountAtoms,
  String? memo,
  String walletOrigin = shortUniversalLinkOrigin,
}) {
  final cleanOrigin = walletOrigin.endsWith('/')
      ? walletOrigin.substring(0, walletOrigin.length - 1)
      : walletOrigin;
  final cleanTo = to.trim();
  if (cleanTo.isEmpty) {
    throw const FormatException('Destination address must not be empty');
  }
  final path = cleanOrigin == shortUniversalLinkOrigin ? '/s' : '/send';
  final query = <String, String>{
    'to': cleanTo,
    if (amountAtoms > BigInt.zero) 'amount': atomsToXpi(amountAtoms),
    if (memo != null && memo.trim().isNotEmpty) 'memo': memo.trim(),
  };
  return Uri.parse('$cleanOrigin$path').replace(queryParameters: query).toString();
}

/// HTTP client for the blind E2E-encrypted Payment Request Inbox and
/// BIP-340 proof-of-possession push topic registration.
class PayreqClient {
  PayreqClient({
    http.Client? httpClient,
    UnifiedBackendEndpoints? endpoints,
    VaseServerConfig? serverConfig,
    DateTime Function()? clock,
  }) : _httpClient = httpClient ?? http.Client(),
       _ownsClient = httpClient == null,
       _explicitEndpoints = endpoints,
       _serverConfig = serverConfig ?? vaseServerConfig,
       _clock = clock ?? DateTime.now;

  final http.Client _httpClient;
  final bool _ownsClient;
  final UnifiedBackendEndpoints? _explicitEndpoints;
  final VaseServerConfig _serverConfig;
  final DateTime Function() _clock;

  UnifiedBackendEndpoints get endpoints =>
      _explicitEndpoints ?? _serverConfig.endpoints;

  void close() {
    if (_ownsClient) _httpClient.close();
  }

  /// Encrypts [envelope] to [recipientPaymentCode] (with optional sealed-sender
  /// BIP-340 signature when [senderSecretKey] is supplied) and drops the opaque
  /// ciphertext into `POST /api/v1/payreq/inbox`.
  Future<PayreqSendResult> sendEnvelope({
    required LotusPaymentCode recipientPaymentCode,
    required PayreqEnvelope envelope,
    Uint8List? senderSecretKey,
    int ttlSeconds = payreqDefaultTtlSeconds,
  }) async {
    final topicHash = payreqTopicHashForPaymentCode(recipientPaymentCode);
    final ciphertext = encryptPayreqEnvelope(
      envelope: envelope,
      recipientXOnlyPubkey: recipientPaymentCode.scanPublicKey,
      senderSecretKey: senderSecretKey,
    );
    final response = await _httpClient.post(
      endpoints.payreqInboxUri(),
      headers: const {'Content-Type': 'application/json'},
      body: jsonEncode(<String, Object?>{
        'topicHash': topicHash,
        'ciphertext': ciphertext,
        'ttlSeconds': ttlSeconds,
      }),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw PayreqApiException(
        response.statusCode,
        'Failed to deliver payment request',
      );
    }
    final decoded = jsonDecode(response.body);
    if (decoded is! Map) {
      throw const FormatException('Invalid inbox POST response');
    }
    final id = decoded['id'];
    final expiresAtRaw = decoded['expiresAt'];
    if (id is! String || id.isEmpty) {
      throw const FormatException('Missing inbox item id');
    }
    return PayreqSendResult(
      id: id,
      expiresAt: expiresAtRaw is String
          ? DateTime.tryParse(expiresAtRaw)?.toUtc()
          : null,
    );
  }

  /// Fetches and decrypts pending blind inbox items for [keys] using BIP-340
  /// Schnorr authentication (`GET /api/v1/payreq/inbox/{topicHash}`).
  Future<List<DecryptedInboxItem>> fetchInbox({
    required LotusPaymentCodeKeys keys,
  }) async {
    final topicHash = payreqTopicHashForPaymentCode(keys.code);
    final timestamp = _clock().toUtc().millisecondsSinceEpoch ~/ 1000;
    final authHeaders = signPayreqInboxAuthHeaders(
      secretKey: keys.scanSecret,
      xOnlyPubkey: keys.code.scanPublicKey,
      topicHashHex: topicHash,
      timestampSeconds: timestamp,
    );
    final response = await _httpClient.get(
      endpoints.payreqInboxUri(topicHash),
      headers: authHeaders,
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw PayreqApiException(
        response.statusCode,
        'Failed to fetch payment request inbox',
      );
    }
    final decoded = jsonDecode(response.body);
    final rawItems = decoded is List
        ? decoded
        : (decoded is Map && decoded['items'] is List
              ? decoded['items'] as List
              : const <Object?>[]);
    final results = <DecryptedInboxItem>[];
    for (final raw in rawItems) {
      if (raw is! Map) continue;
      final id = raw['id'];
      final ciphertext = raw['ciphertext'];
      if (id is! String ||
          id.isEmpty ||
          ciphertext is! String ||
          ciphertext.isEmpty) {
        continue;
      }
      try {
        final envelope = decryptPayreqEnvelope(
          ciphertextBase64: ciphertext,
          recipientSecretKey: keys.scanSecret,
          recipientXOnlyPubkey: keys.code.scanPublicKey,
        );
        results.add(DecryptedInboxItem(id: id, envelope: envelope));
      } catch (_) {
        // Ignore malformed or undecryptable items without blocking valid ones.
      }
    }
    return results;
  }

  /// Acknowledges and removes a handled item from the blind inbox
  /// (`DELETE /api/v1/payreq/inbox/{topicHash}/{id}`).
  Future<void> acknowledgeItem({
    required LotusPaymentCodeKeys keys,
    required String id,
  }) async {
    final topicHash = payreqTopicHashForPaymentCode(keys.code);
    final timestamp = _clock().toUtc().millisecondsSinceEpoch ~/ 1000;
    final authHeaders = signPayreqInboxAuthHeaders(
      secretKey: keys.scanSecret,
      xOnlyPubkey: keys.code.scanPublicKey,
      topicHashHex: topicHash,
      timestampSeconds: timestamp,
    );
    final response = await _httpClient.delete(
      endpoints.payreqInboxUri(topicHash, id),
      headers: authHeaders,
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw PayreqApiException(
        response.statusCode,
        'Failed to acknowledge payment request',
      );
    }
  }

  /// Registers a device push subscription for the wallet's Payment Code inbox
  /// topic with BIP-340 Schnorr proof-of-possession over a single-use server nonce
  /// (`POST /api/v1/push/challenge` -> `POST /api/v1/push/subscriptions`).
  Future<PushTopicProof> registerPaymentCodePush({
    required LotusPaymentCodeKeys keys,
    required String deviceId,
    required String platform,
    required String token,
    String? endpoint,
    Map<String, String>? webPushKeys,
  }) async {
    var challengeResp = await _httpClient.post(
      endpoints.pushChallengeUri(),
      headers: const {'Content-Type': 'application/json'},
      body: jsonEncode(<String, Object?>{'deviceId': deviceId}),
    );
    if (challengeResp.statusCode == 405) {
      challengeResp = await _httpClient.get(endpoints.pushChallengeUri());
    }
    if (challengeResp.statusCode < 200 || challengeResp.statusCode >= 300) {
      throw PayreqApiException(
        challengeResp.statusCode,
        'Failed to fetch push challenge nonce',
      );
    }
    final challengeJson = jsonDecode(challengeResp.body);
    if (challengeJson is! Map ||
        challengeJson['nonce'] is! String ||
        (challengeJson['nonce'] as String).trim().isEmpty) {
      throw const FormatException('Invalid push challenge response');
    }
    final nonce = (challengeJson['nonce'] as String).trim();
    final topicHash = payreqTopicHashForPaymentCode(keys.code);
    final proof = signPushSubscribeProof(
      secretKey: keys.scanSecret,
      xOnlyPubkey: keys.code.scanPublicKey,
      deviceId: deviceId,
      topicHashHex: topicHash,
      nonce: nonce,
    );
    final subResp = await _httpClient.post(
      endpoints.pushSubscriptionsUri(),
      headers: const {'Content-Type': 'application/json'},
      body: jsonEncode(<String, Object?>{
        'deviceId': deviceId,
        'platform': platform,
        'token': token,
        if (endpoint != null && endpoint.isNotEmpty) 'endpoint': endpoint,
        if (webPushKeys != null && webPushKeys.isNotEmpty) 'keys': webPushKeys,
        'topicHash': topicHash,
        'topics': <String>[topicHash],
        'proof': proof.toJson(),
      }),
    );
    if (subResp.statusCode < 200 || subResp.statusCode >= 300) {
      throw PayreqApiException(
        subResp.statusCode,
        'Failed to register Payment Code push topic',
      );
    }
    return proof;
  }
}
