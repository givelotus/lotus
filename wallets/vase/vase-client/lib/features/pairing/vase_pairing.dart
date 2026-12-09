import 'dart:convert';
import 'dart:math';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:vase/config/constants.dart' as constants;

export 'package:lotus_dart/wallet_state_bundle.dart';
export 'package:vase/features/pairing/wallet_state_sync.dart';

/// Mandatory Vase pairing QR URI scheme (never shared with other apps).
const vasePairingScheme = 'vase-pair:v1';

/// Mandatory Vase pairing cryptographic application domain separator.
const vasePairingAppDomain = 'vase-pair/v1';

/// Storage key for the user's configured pairing bouncer URL.
const pairingBouncerStorageKey = 'vase_pairing_bouncer_url';

final _sessionIdPattern = RegExp(r'^[0-9a-f]{32}$');
final _pinPattern = RegExp(r'^\d{6}$');
final _schemePrefixPattern = RegExp(r'^([a-zA-Z][a-zA-Z0-9+.:/-]{0,127})\?');
final _combinedCodePattern = RegExp(r'^([0-9a-fA-F]{32})[\s:-]+(\d{6})$');

/// Thrown when a scanned pairing QR belongs to a different application domain
/// (for example `frank-pair:v1` scanned in Vase).
class PairingDomainMismatchException implements Exception {
  const PairingDomainMismatchException({
    required this.expectedScheme,
    required this.actualScheme,
  });

  final String expectedScheme;
  final String actualScheme;

  @override
  String toString() =>
      'Pairing QR belongs to "$actualScheme", expected "$expectedScheme".';
}

/// Parsed `vase-pair:v1` QR URI or manual pairing code.
class ParsedVasePairingCode {
  const ParsedVasePairingCode({
    required this.sessionId,
    required this.pin,
    this.hostRole,
    this.bouncerUrl,
  });

  final String sessionId;
  final String pin;
  final String? hostRole;
  final String? bouncerUrl;
}

/// Returns `true` when [raw] begins with a `vase-pair:v1?` QR URI.
bool isVasePairingQr(String raw) {
  final trimmed = raw.trim();
  return trimmed.startsWith('$vasePairingScheme?');
}

/// Validates and normalizes a pairing bouncer base URL. Accepts HTTPS URLs
/// (or loopback HTTP for local development) and strips trailing slashes.
String? sanitizeBouncerBaseUrl(String? raw) {
  if (raw == null) return null;
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.length > 512) return null;
  final uri = Uri.tryParse(trimmed);
  if (uri == null ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasQuery ||
      uri.hasFragment) {
    return null;
  }
  final scheme = uri.scheme.toLowerCase();
  final host = uri.host.toLowerCase();
  final isLoopback = host == 'localhost' || host == '127.0.0.1' || host == '::1';
  if (scheme != 'https' && !(scheme == 'http' && isLoopback)) {
    return null;
  }
  final normalized = uri.toString().replaceFirst(RegExp(r'/+$'), '');
  return normalized;
}

/// Encodes a domain-separated `vase-pair:v1?...` QR URI compatible with
/// `@lotus/sync-pairing` and Web/Desktop Vase.
String encodeVasePairingQrUri({
  required String sessionId,
  required String pin,
  String hostRole = 's',
  String? bouncerUrl,
}) {
  final normalizedSession = sessionId.trim().toLowerCase();
  final normalizedPin = pin.trim();
  if (!_sessionIdPattern.hasMatch(normalizedSession)) {
    throw const FormatException('Pairing sessionId must be 32 lowercase hex chars');
  }
  if (!_pinPattern.hasMatch(normalizedPin)) {
    throw const FormatException('Pairing PIN must be 6 digits');
  }
  final params = <String, String>{
    's': normalizedSession,
    'p': normalizedPin,
    'm': hostRole == 'r' ? 'r' : 's',
  };
  final cleanBouncer = sanitizeBouncerBaseUrl(bouncerUrl);
  if (cleanBouncer != null) {
    params['r'] = cleanBouncer;
  }
  final query = Uri(queryParameters: params).query;
  return '$vasePairingScheme?$query';
}

/// Parses a `vase-pair:v1?...` QR URI, combined `<sessionId>-<pin>`, or
/// separate sessionId + 6-digit PIN. Throws [PairingDomainMismatchException]
/// if a QR URI from another app domain is scanned.
ParsedVasePairingCode parseVasePairingCode(
  String raw, {
  String? separatePin,
}) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.length > 1024) {
    throw const FormatException('Pairing code is empty or too long');
  }

  final schemeMatch = _schemePrefixPattern.firstMatch(trimmed);
  if (schemeMatch != null) {
    final actualScheme = schemeMatch.group(1)!;
    if (actualScheme != vasePairingScheme) {
      throw PairingDomainMismatchException(
        expectedScheme: vasePairingScheme,
        actualScheme: actualScheme,
      );
    }
    final queryStr = trimmed.substring(actualScheme.length + 1);
    final params = Uri.splitQueryString(queryStr);
    final sessionId = (params['s'] ?? '').trim().toLowerCase();
    final pin = (params['p'] ?? separatePin ?? '').replaceAll(RegExp(r'\s+'), '');
    if (!_sessionIdPattern.hasMatch(sessionId) || !_pinPattern.hasMatch(pin)) {
      throw const FormatException('Pairing QR is missing a valid sessionId or 6-digit PIN');
    }
    final host = params['m'] == 's' || params['m'] == 'r' ? params['m'] : null;
    final bouncer = sanitizeBouncerBaseUrl(params['r']);
    return ParsedVasePairingCode(
      sessionId: sessionId,
      pin: pin,
      hostRole: host,
      bouncerUrl: bouncer,
    );
  }

  final combined = _combinedCodePattern.firstMatch(trimmed);
  if (combined != null) {
    return ParsedVasePairingCode(
      sessionId: combined.group(1)!.toLowerCase(),
      pin: combined.group(2)!,
    );
  }

  final lower = trimmed.toLowerCase();
  final cleanPin = (separatePin ?? '').replaceAll(RegExp(r'\s+'), '');
  if (_sessionIdPattern.hasMatch(lower) && _pinPattern.hasMatch(cleanPin)) {
    return ParsedVasePairingCode(sessionId: lower, pin: cleanPin);
  }

  throw const FormatException('Unrecognized Vase pairing code');
}

/// Generates a cryptographically random 32-hex pairing session ID.
String generatePairingSessionId([Random? random]) {
  final rng = random ?? Random.secure();
  final bytes = List<int>.generate(16, (_) => rng.nextInt(256));
  return HEX.encode(bytes);
}

/// Generates a cryptographically random 6-digit pairing PIN.
String generatePairingPin([Random? random]) {
  final rng = random ?? Random.secure();
  return rng.nextInt(1000000).toString().padLeft(6, '0');
}

/// One opaque message envelope stored by the blind pairing bouncer.
class PairingBouncerMessage {
  const PairingBouncerMessage({
    required this.seq,
    required this.role,
    required this.kind,
    required this.envelope,
  });

  final int seq;
  final String role;
  final String kind;
  final Object? envelope;

  factory PairingBouncerMessage.fromJson(Map<String, dynamic> json) =>
      PairingBouncerMessage(
        seq: (json['seq'] as num).toInt(),
        role: json['role'] as String,
        kind: json['kind'] as String,
        envelope: json['envelope'],
      );
}

/// HTTP client for the unified Lotus Blind Ephemeral Pairing Bouncer
/// (`/api/v1/pair/{sessionId}`), defaulting to `https://wallet.lotus.net`.
class VasePairingClient {
  VasePairingClient({
    String bouncerUrl = constants.defaultPairingBouncerUrl,
    http.Client? httpClient,
  }) : bouncerUrl =
           sanitizeBouncerBaseUrl(bouncerUrl) ?? constants.unifiedWalletOrigin,
       _http = httpClient ?? http.Client();

  final String bouncerUrl;
  final http.Client _http;

  Uri _sessionUri(String sessionId, [Map<String, String>? query]) {
    final normalized = sessionId.trim().toLowerCase();
    if (!_sessionIdPattern.hasMatch(normalized)) {
      throw const FormatException('Invalid pairing sessionId');
    }
    final base = Uri.parse('$bouncerUrl/api/v1/pair/$normalized');
    return query == null ? base : base.replace(queryParameters: query);
  }

  Future<int> postEnvelope({
    required String sessionId,
    required String role,
    required String kind,
    required Object envelope,
  }) async {
    final response = await _http.post(
      _sessionUri(sessionId),
      headers: const {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: jsonEncode({
        'role': role,
        'kind': kind,
        'envelope': envelope,
      }),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        'Pairing bouncer rejected envelope (${response.statusCode})',
      );
    }
    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    return (decoded['seq'] as num?)?.toInt() ?? 0;
  }

  Future<List<PairingBouncerMessage>> pollEnvelopes({
    required String sessionId,
    required String role,
    int after = 0,
  }) async {
    final response = await _http.get(
      _sessionUri(sessionId, {'role': role, 'after': '$after'}),
      headers: const {'Accept': 'application/json'},
    );
    if (response.statusCode == 404) {
      return const [];
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError(
        'Pairing bouncer poll failed (${response.statusCode})',
      );
    }
    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    final rawList = decoded['messages'];
    if (rawList is! List) return const [];
    return rawList
        .whereType<Map<String, dynamic>>()
        .map(PairingBouncerMessage.fromJson)
        .toList(growable: false);
  }

  Future<void> deleteSession(String sessionId) async {
    try {
      await _http.delete(_sessionUri(sessionId));
    } catch (_) {
      // Best-effort cleanup; the bouncer enforces a strict 2-minute TTL.
    }
  }
}
