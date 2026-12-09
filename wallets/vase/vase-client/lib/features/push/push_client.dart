import 'dart:convert';
import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/features/location/coarse_location.dart';

/// Unified Lotus push backend origin (`POST /api/push/v1/subscriptions`).
const String defaultPushApiOrigin = 'https://lotus.net';

enum PushTransport {
  vapid('vapid'),
  apns('apns'),
  fcm('fcm'),
  unifiedpush('unifiedpush');

  const PushTransport(this.wireValue);
  final String wireValue;
}

class PushCapabilities {
  const PushCapabilities({
    required this.vapidPublicKey,
    required this.transports,
  });

  final String vapidPublicKey;
  final List<String> transports;

  factory PushCapabilities.fromJson(Map<String, dynamic> json) {
    return PushCapabilities(
      vapidPublicKey: (json['vapidPublicKey'] as String?) ?? '',
      transports: ((json['transports'] as List<dynamic>?) ?? const [])
          .map((e) => e.toString())
          .toList(growable: false),
    );
  }
}

class PushSubscriptionRequest {
  const PushSubscriptionRequest({
    required this.deviceId,
    required this.transport,
    required this.endpoint,
    this.topics = const [],
    this.location,
    this.p256dh,
    this.authSecret,
    this.apnsSandbox = false,
  });

  final String deviceId;
  final PushTransport transport;
  final String endpoint;
  final List<String> topics;
  final CoarseLocation? location;
  final String? p256dh;
  final String? authSecret;
  final bool apnsSandbox;

  Map<String, dynamic> toJson() {
    return <String, dynamic>{
      'deviceId': deviceId,
      'transport': transport.wireValue,
      'endpoint': endpoint,
      if (topics.isNotEmpty) 'topics': topics,
      if (location != null) 'location': location!.toJson(),
      if (p256dh != null && p256dh!.isNotEmpty) 'p256dh': p256dh,
      if (authSecret != null && authSecret!.isNotEmpty)
        'authSecret': authSecret,
      if (apnsSandbox) 'apnsSandbox': true,
    };
  }
}

class PushSubscriptionResponse {
  const PushSubscriptionResponse({
    required this.deviceId,
    required this.topics,
    required this.expiresAt,
  });

  final String deviceId;
  final int topics;
  final String expiresAt;

  factory PushSubscriptionResponse.fromJson(Map<String, dynamic> json) {
    return PushSubscriptionResponse(
      deviceId: (json['deviceId'] as String?) ?? '',
      topics: (json['topics'] as num?)?.toInt() ?? 0,
      expiresAt: (json['expiresAt'] as String?) ?? '',
    );
  }
}

class PushApiException implements Exception {
  PushApiException(this.statusCode, this.message);
  final int statusCode;
  final String message;

  @override
  String toString() => 'PushApiException($statusCode): $message';
}

/// Client for the unified Lotus multi-device push API (`/api/push/v1/*`).
class PushClient {
  PushClient({
    String? baseOrigin,
    VaseServerConfig? serverConfig,
    http.Client? httpClient,
  }) : _explicitBaseOrigin = baseOrigin,
       _serverConfig = serverConfig ?? vaseServerConfig,
       _http = httpClient ?? http.Client();

  final String? _explicitBaseOrigin;
  final VaseServerConfig _serverConfig;
  final http.Client _http;

  String get baseOrigin =>
      _explicitBaseOrigin ?? _serverConfig.endpoints.pushOrigin;

  String get _cleanOrigin => baseOrigin.replaceAll(RegExp(r'/+$'), '');

  Future<PushCapabilities> fetchCapabilities() async {
    final uri = Uri.parse('$_cleanOrigin/api/push/v1/vapid-public-key');
    final resp = await _http.get(uri);
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw PushApiException(resp.statusCode, resp.body);
    }
    return PushCapabilities.fromJson(
      jsonDecode(resp.body) as Map<String, dynamic>,
    );
  }

  /// Registers or updates a device push subscription (optionally including
  /// client-noised [CoarseLocation]).
  Future<PushSubscriptionResponse> registerSubscription(
    PushSubscriptionRequest request,
  ) async {
    final uri = Uri.parse('$_cleanOrigin/api/push/v1/subscriptions');
    final resp = await _http.post(
      uri,
      headers: const <String, String>{'content-type': 'application/json'},
      body: jsonEncode(request.toJson()),
    );
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw PushApiException(resp.statusCode, resp.body);
    }
    return PushSubscriptionResponse.fromJson(
      jsonDecode(resp.body) as Map<String, dynamic>,
    );
  }

  /// Unregisters a device (all topics, or a specific [topicHash]).
  Future<int> unregisterDevice(String deviceId, {String? topicHash}) async {
    final query = topicHash != null && topicHash.isNotEmpty
        ? '?topicHash=${Uri.encodeQueryComponent(topicHash)}'
        : '';
    final uri = Uri.parse(
      '$_cleanOrigin/api/push/v1/subscriptions/${Uri.encodeComponent(deviceId)}$query',
    );
    final resp = await _http.delete(uri);
    if (resp.statusCode < 200 || resp.statusCode >= 300) {
      throw PushApiException(resp.statusCode, resp.body);
    }
    final data = jsonDecode(resp.body) as Map<String, dynamic>;
    return (data['deleted'] as num?)?.toInt() ?? 0;
  }
}

abstract class PushPreferencesStore {
  Future<bool?> getCoarseLocationConsent();
  Future<void> setCoarseLocationConsent(bool enabled);
  Future<DateTime?> getFirstSeenAt();
  Future<void> setFirstSeenAt(DateTime timestamp);
  Future<bool> getConsentPrompted();
  Future<void> setConsentPrompted(bool prompted);
  Future<String> getOrCreateDeviceId();
}

class MemoryPushPreferencesStore implements PushPreferencesStore {
  MemoryPushPreferencesStore({
    bool? initialConsent,
    DateTime? initialFirstSeenAt,
    bool initialConsentPrompted = false,
  })  : _consent = initialConsent,
        _firstSeenAt = initialFirstSeenAt,
        _consentPrompted = initialConsentPrompted;

  bool? _consent;
  DateTime? _firstSeenAt;
  bool _consentPrompted;
  String? _deviceId;

  @override
  Future<bool?> getCoarseLocationConsent() async => _consent;

  @override
  Future<void> setCoarseLocationConsent(bool enabled) async {
    _consent = enabled;
    _consentPrompted = true;
  }

  @override
  Future<DateTime?> getFirstSeenAt() async => _firstSeenAt;

  @override
  Future<void> setFirstSeenAt(DateTime timestamp) async {
    _firstSeenAt = timestamp;
  }

  @override
  Future<bool> getConsentPrompted() async => _consentPrompted;

  @override
  Future<void> setConsentPrompted(bool prompted) async {
    _consentPrompted = prompted;
  }

  @override
  Future<String> getOrCreateDeviceId() async {
    _deviceId ??= _generateDeviceId();
    return _deviceId!;
  }
}

class SecurePushPreferencesStore implements PushPreferencesStore {
  SecurePushPreferencesStore([FlutterSecureStorage? storage])
      : _storage = storage ?? const FlutterSecureStorage();

  static const _consentKey = 'vase.push.coarseLocationConsent';
  static const _firstSeenKey = 'vase.push.firstSeenAt';
  static const _consentPromptedKey = 'vase.push.consentPrompted';
  static const _deviceIdKey = 'vase.push.deviceId';

  final FlutterSecureStorage _storage;

  @override
  Future<bool?> getCoarseLocationConsent() async {
    final raw = await _storage.read(key: _consentKey);
    if (raw == 'true') return true;
    if (raw == 'false') return false;
    return null;
  }

  @override
  Future<void> setCoarseLocationConsent(bool enabled) async {
    await _storage.write(key: _consentKey, value: enabled ? 'true' : 'false');
    await _storage.write(key: _consentPromptedKey, value: 'true');
  }

  @override
  Future<DateTime?> getFirstSeenAt() async {
    final raw = await _storage.read(key: _firstSeenKey);
    if (raw == null || raw.isEmpty) return null;
    return DateTime.tryParse(raw);
  }

  @override
  Future<void> setFirstSeenAt(DateTime timestamp) async {
    await _storage.write(
      key: _firstSeenKey,
      value: timestamp.toUtc().toIso8601String(),
    );
  }

  @override
  Future<bool> getConsentPrompted() async {
    return (await _storage.read(key: _consentPromptedKey)) == 'true';
  }

  @override
  Future<void> setConsentPrompted(bool prompted) async {
    await _storage.write(
      key: _consentPromptedKey,
      value: prompted ? 'true' : 'false',
    );
  }

  @override
  Future<String> getOrCreateDeviceId() async {
    final existing = await _storage.read(key: _deviceIdKey);
    if (existing != null && existing.length >= 8) {
      return existing;
    }
    final generated = _generateDeviceId();
    await _storage.write(key: _deviceIdKey, value: generated);
    return generated;
  }
}

String _generateDeviceId() {
  final rng = Random.secure();
  final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
  final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return 'vase-$hex';
}
