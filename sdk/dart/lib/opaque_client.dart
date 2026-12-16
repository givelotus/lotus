/// RFC 9807 OPAQUE-3DH client bridge and Lotus Account HTTP client.
///
/// Cryptographic operations are delegated exclusively to the audited
/// `github.com/bytemare/opaque` C-ABI library (`sdk/dart/native/opaque_ffi`)
/// using the exact suite configured in
/// `web/lotus-net/hosting/members/go/opaque_authority.go`:
///   - OPRF & AKE: Ristretto255-SHA512
///   - KDF / MAC / Hash: HKDF-SHA512 / HMAC-SHA512 / SHA-512
///   - KSF: Argon2id (t=3, m=65536 KiB, p=4) — matches `@serenity-kit/opaque`
///     `keyStretching: "memory-constrained"`
///   - Context: empty
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'src/backup/opaque_bridge.dart';

export 'src/backup/opaque_bridge.dart';
export 'src/backup/opaque_native_unavailable.dart'
    if (dart.library.ffi) 'src/backup/opaque_native.dart';

final _uuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
);
final _base64UrlNoPadPattern = RegExp(r'^[A-Za-z0-9_-]+$');
final _assertionTokenPattern = RegExp(r'^[A-Za-z0-9_-]{43}$');

/// Encodes [bytes] as unpadded RFC 4648 base64url.
String encodeBase64UrlNoPad(Uint8List bytes) =>
    base64Url.encode(bytes).replaceAll('=', '');

/// Strictly decodes canonical unpadded RFC 4648 base64url.
Uint8List decodeBase64UrlNoPad(
  String value, {
  int? exactLength,
  int? maxLength,
}) {
  if (value.isEmpty ||
      !_base64UrlNoPadPattern.hasMatch(value) ||
      value.length % 4 == 1) {
    throw const FormatException('Invalid base64url data.');
  }
  final padLen = (4 - value.length % 4) % 4;
  final padded = '$value${'=' * padLen}';
  final bytes = Uint8List.fromList(base64Url.decode(padded));
  if (encodeBase64UrlNoPad(bytes) != value) {
    throw const FormatException('Noncanonical base64url data.');
  }
  if (exactLength != null && bytes.length != exactLength) {
    throw FormatException('Expected $exactLength bytes, got ${bytes.length}.');
  }
  if (maxLength != null && bytes.length > maxLength) {
    throw FormatException(
      'Payload exceeds maximum length of $maxLength bytes.',
    );
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Lotus Account HTTP client (mirrors sdk/typescript/lotus-account/index.mjs)
// ---------------------------------------------------------------------------

/// Error returned by the Lotus Account authority (`/api/auth/*`).
class LotusAccountException implements Exception {
  LotusAccountException(this.statusCode, {this.code, String? detail})
    : message = _sanitizeDetail(detail) ?? 'Account request failed';

  final int statusCode;
  final String? code;
  final String message;

  static String? _sanitizeDetail(String? value) {
    if (value == null) return null;
    final trimmed = value.trim().replaceAll(RegExp(r'[\r\n\t]+'), ' ');
    if (trimmed.isEmpty || trimmed.length > 240) return null;
    return trimmed;
  }

  @override
  String toString() =>
      'LotusAccountException($statusCode${code != null ? ', $code' : ''}): $message';
}

/// Authenticated credential identity returned by OPAQUE login / registration.
class OpaqueAuthIdentity {
  OpaqueAuthIdentity({
    required this.accountId,
    required this.credentialId,
    required this.credentialEpoch,
    required this.keyEpoch,
    required this.exportKey,
    this.sessionId,
  });

  final String accountId;
  final String credentialId;
  final int credentialEpoch;
  final int keyEpoch;
  final Uint8List exportKey;
  final String? sessionId;

  void clearSecrets() {
    zeroBytes(exportKey);
  }
}

/// Session summary returned by `GET /api/auth/account`.
class LotusAccountSession {
  const LotusAccountSession({
    required this.accountId,
    required this.email,
    required this.credentialEpoch,
    required this.sessionId,
    required this.authenticatedAt,
    required this.authMethod,
    required this.hasLegacyPassword,
    this.opaqueCredentialId,
  });

  final String accountId;
  final String email;
  final int credentialEpoch;
  final String sessionId;
  final DateTime authenticatedAt;
  final String authMethod;
  final bool hasLegacyPassword;
  final String? opaqueCredentialId;
}

/// Short-lived bearer assertion returned by `POST /api/auth/vase-assertion`.
class VaseBackupAssertion {
  const VaseBackupAssertion({
    required this.accountId,
    required this.sessionId,
    required this.credentialEpoch,
    required this.token,
    required this.expiresAt,
  });

  final String accountId;
  final String sessionId;
  final int credentialEpoch;
  final String token;
  final DateTime expiresAt;
}

/// Authority interface consumed by `AccountBackupClient`.
abstract interface class BackupAuthority {
  Future<LotusAccountSession> account();
  Future<VaseBackupAssertion> assertion(List<String> scopes);
}

/// Shared Lotus Account HTTP client using [OpaqueClientBridge] for RFC 9807
/// OPAQUE password authentication.
class LotusAccountClient implements BackupAuthority {
  LotusAccountClient({
    required String baseOrigin,
    OpaqueClientBridge? opaqueBridge,
    http.Client? httpClient,
    String? expectedServerPublicKeyBase64Url,
    Duration timeout = const Duration(seconds: 20),
  }) : _baseOrigin = baseOrigin.endsWith('/')
           ? baseOrigin.substring(0, baseOrigin.length - 1)
           : baseOrigin,
       _bridge = opaqueBridge,
       _http = httpClient ?? http.Client(),
       _ownsHttp = httpClient == null,
       _expectedServerKey =
           expectedServerPublicKeyBase64Url != null &&
               expectedServerPublicKeyBase64Url.isNotEmpty
           ? decodeBase64UrlNoPad(
               expectedServerPublicKeyBase64Url,
               exactLength: 32,
             )
           : null,
       _timeout = timeout;

  final String _baseOrigin;
  final OpaqueClientBridge? _bridge;

  OpaqueClientBridge _requireOpaqueBridge() {
    final bridge = _bridge;
    if (bridge == null) {
      throw OpaqueNativeUnavailableException(
        'Native RFC 9807 OPAQUE crypto library is required for this operation.',
      );
    }
    return bridge;
  }

  final http.Client _http;
  final bool _ownsHttp;
  final Uint8List? _expectedServerKey;
  final Duration _timeout;

  /// Session cookie captured from `Set-Cookie` on `/api/auth/*` responses.
  String? _sessionCookie;

  void close() {
    _sessionCookie = null;
    if (_ownsHttp) _http.close();
  }

  void _captureCookies(Map<String, String> headers) {
    final setCookie = headers['set-cookie'];
    if (setCookie == null || setCookie.isEmpty) return;
    // Extract `name=value` pairs for Lotus session cookies.
    final match = RegExp(
      r'(lotus\.citizens_session=[^;\r\n]+)',
    ).firstMatch(setCookie);
    if (match != null) {
      final pair = match.group(1)!;
      if (pair.endsWith('=')) {
        _sessionCookie = null;
      } else {
        _sessionCookie = pair;
      }
    }
  }

  Future<Map<String, dynamic>> _request(
    String path, {
    Map<String, dynamic>? body,
  }) async {
    final uri = Uri.parse('$_baseOrigin/api/auth/$path');
    final headers = <String, String>{
      'Origin': _baseOrigin,
      'Cache-Control': 'no-store',
      'Cookie': ?_sessionCookie,
      if (body != null) 'Content-Type': 'application/json',
    };

    http.Response response;
    try {
      if (body == null) {
        response = await _http.get(uri, headers: headers).timeout(_timeout);
      } else {
        response = await _http
            .post(uri, headers: headers, body: jsonEncode(body))
            .timeout(_timeout);
      }
    } catch (_) {
      throw LotusAccountException(503, code: 'ACCOUNT_UNAVAILABLE');
    }

    _captureCookies(response.headers);

    Map<String, dynamic>? parsed;
    try {
      final decoded = jsonDecode(response.body);
      if (decoded is Map<String, dynamic>) parsed = decoded;
    } catch (_) {
      // Handled below based on status code.
    }

    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw LotusAccountException(
        response.statusCode,
        code: parsed?['code'] is String ? parsed!['code'] as String : null,
        detail: parsed?['error'] is String
            ? parsed!['error'] as String
            : (parsed?['message'] is String
                  ? parsed!['message'] as String
                  : null),
      );
    }
    if (parsed == null) {
      throw LotusAccountException(502, code: 'ACCOUNT_UNAVAILABLE');
    }
    return parsed;
  }

  static bool _isValidUuid(Object? v) =>
      v is String && _uuidPattern.hasMatch(v);

  static bool _isPositiveInt(Object? v) => v is int && v > 0;

  static ({
    String accountId,
    String credentialId,
    int credentialEpoch,
    int keyEpoch,
  })
  _parseIdentity(Map<String, dynamic> map) {
    final accountId = map['accountId'];
    final credentialId = map['credentialId'];
    final credentialEpoch = map['credentialEpoch'];
    final keyEpoch = map['keyEpoch'];
    if (!_isValidUuid(accountId) ||
        !_isValidUuid(credentialId) ||
        !_isPositiveInt(credentialEpoch) ||
        !_isPositiveInt(keyEpoch)) {
      throw const FormatException('Invalid account identity response.');
    }
    return (
      accountId: accountId as String,
      credentialId: credentialId as String,
      credentialEpoch: credentialEpoch as int,
      keyEpoch: keyEpoch as int,
    );
  }

  /// Authenticates with email + password via RFC 9807 OPAQUE-3DH.
  ///
  /// The caller owns the returned [OpaqueAuthIdentity.exportKey] (64 bytes)
  /// and must call [OpaqueAuthIdentity.clearSecrets] when finished.
  Future<OpaqueAuthIdentity> loginOpaque(String email, String password) async {
    final bridge = _requireOpaqueBridge();
    final pwBytes = Uint8List.fromList(utf8.encode(password));
    OpaqueLoginStart? start;
    OpaqueLoginFinish? finish;
    try {
      start = bridge.startLogin(pwBytes);
    } finally {
      zeroBytes(pwBytes);
    }

    try {
      final challenge = await _request(
        'opaque/login/start',
        body: {
          'email': email.trim(),
          'request': encodeBase64UrlNoPad(start.ke1),
        },
      );
      final flowId = challenge['flowId'];
      final responseB64 = challenge['response'];
      if (flowId is! String ||
          flowId.isEmpty ||
          responseB64 is! String ||
          responseB64.isEmpty) {
        throw const FormatException(
          'Invalid authentication protocol response.',
        );
      }
      final ke2Bytes = decodeBase64UrlNoPad(responseB64, maxLength: 320);

      final currentStart = start;
      start = null; // Consumed by finishLogin (which frees the native handle).
      finish = bridge.finishLogin(
        currentStart,
        ke2Bytes,
        expectedServerPublicKey: _expectedServerKey,
      );

      final completed = await _request(
        'opaque/login/finish',
        body: {'flowId': flowId, 'request': encodeBase64UrlNoPad(finish.ke3)},
      );
      final id = _parseIdentity(completed);
      return OpaqueAuthIdentity(
        accountId: id.accountId,
        credentialId: id.credentialId,
        credentialEpoch: id.credentialEpoch,
        keyEpoch: id.keyEpoch,
        exportKey: finish.exportKey,
      );
    } catch (_) {
      if (start != null) bridge.disposeSession(start.handle);
      finish?.clearSecrets();
      rethrow;
    }
  }

  /// Registers an OPAQUE password credential (`purpose`: `enroll`, `reset`, or
  /// `migrate`).
  Future<OpaqueAuthIdentity> registerOpaque(
    String password, {
    required String purpose,
    String? token,
    bool? lotusUpdates,
    bool recoveryAcknowledged = false,
  }) async {
    if (purpose != 'enroll' && purpose != 'reset' && purpose != 'migrate') {
      throw ArgumentError.value(
        purpose,
        'purpose',
        'Expected enroll, reset, or migrate.',
      );
    }
    final bridge = _requireOpaqueBridge();
    final pwBytes = Uint8List.fromList(utf8.encode(password));
    OpaqueRegistrationStart? start;
    OpaqueRegistrationFinish? finish;
    try {
      start = bridge.startRegistration(pwBytes);
    } finally {
      zeroBytes(pwBytes);
    }

    try {
      final challenge = await _request(
        'opaque/register/start',
        body: {
          'purpose': purpose,
          'request': encodeBase64UrlNoPad(start.registrationRequest),
          'token': ?token,
          'lotusUpdates': ?lotusUpdates,
        },
      );
      final flowId = challenge['flowId'];
      final responseB64 = challenge['response'];
      if (flowId is! String ||
          flowId.isEmpty ||
          responseB64 is! String ||
          responseB64.isEmpty) {
        throw const FormatException('Invalid registration protocol response.');
      }
      final proposed = _parseIdentity(challenge);
      final respBytes = decodeBase64UrlNoPad(responseB64, maxLength: 64);

      final currentStart = start;
      start = null;
      finish = bridge.finishRegistration(
        currentStart,
        respBytes,
        expectedServerPublicKey: _expectedServerKey,
      );

      final result = await _request(
        'opaque/register/finish',
        body: {
          'flowId': flowId,
          'record': encodeBase64UrlNoPad(finish.registrationRecord),
          if (recoveryAcknowledged) 'recoveryAcknowledged': true,
        },
      );
      final confirmed = _parseIdentity(result);
      if (confirmed.accountId != proposed.accountId ||
          confirmed.credentialId != proposed.credentialId ||
          confirmed.credentialEpoch != proposed.credentialEpoch ||
          confirmed.keyEpoch != proposed.keyEpoch) {
        throw LotusAccountException(401, code: 'ACCOUNT_UNTRUSTED');
      }
      return OpaqueAuthIdentity(
        accountId: confirmed.accountId,
        credentialId: confirmed.credentialId,
        credentialEpoch: confirmed.credentialEpoch,
        keyEpoch: confirmed.keyEpoch,
        exportKey: finish.exportKey,
      );
    } catch (_) {
      if (start != null) bridge.disposeSession(start.handle);
      finish?.clearSecrets();
      rethrow;
    }
  }

  @override
  Future<LotusAccountSession> account() async {
    final map = await _request('account');
    final accountId = map['accountId'];
    final email = map['email'];
    final credentialEpoch = map['credentialEpoch'];
    final sessionId = map['sessionId'];
    final authMethod = map['authMethod'];
    final hasLegacyPassword = map['hasLegacyPassword'];
    final authenticatedAtRaw = map['authenticatedAt'];
    final opaqueCredentialId = map['opaqueCredentialId'];

    final authenticatedAt = authenticatedAtRaw is String
        ? DateTime.tryParse(authenticatedAtRaw)
        : null;
    if (!_isValidUuid(accountId) ||
        email is! String ||
        !_isPositiveInt(credentialEpoch) ||
        !_isValidUuid(sessionId) ||
        (authMethod != 'strong' && authMethod != 'legacy') ||
        hasLegacyPassword is! bool ||
        authenticatedAt == null ||
        (opaqueCredentialId != null && !_isValidUuid(opaqueCredentialId))) {
      throw const FormatException('Invalid account session response.');
    }

    return LotusAccountSession(
      accountId: accountId as String,
      email: email,
      credentialEpoch: credentialEpoch as int,
      sessionId: sessionId as String,
      authenticatedAt: authenticatedAt,
      authMethod: authMethod as String,
      hasLegacyPassword: hasLegacyPassword,
      opaqueCredentialId: opaqueCredentialId as String?,
    );
  }

  @override
  Future<VaseBackupAssertion> assertion(List<String> scopes) async {
    final map = await _request('vase-assertion', body: {'scopes': scopes});
    final accountId = map['accountId'];
    final sessionId = map['sessionId'];
    final credentialEpoch = map['credentialEpoch'];
    final token = map['token'];
    final expiresAtRaw = map['expiresAt'];
    final expiresAt = expiresAtRaw is String
        ? DateTime.tryParse(expiresAtRaw)
        : null;

    if (!_isValidUuid(accountId) ||
        !_isValidUuid(sessionId) ||
        !_isPositiveInt(credentialEpoch) ||
        token is! String ||
        !_assertionTokenPattern.hasMatch(token) ||
        expiresAt == null) {
      throw const FormatException('Invalid wallet assertion response.');
    }
    return VaseBackupAssertion(
      accountId: accountId as String,
      sessionId: sessionId as String,
      credentialEpoch: credentialEpoch as int,
      token: token,
      expiresAt: expiresAt,
    );
  }

  /// Starts email-verified Lotus Account enrollment via
  /// `POST /api/auth/start-enrollment`. Always returns cleanly without leaking
  /// whether the address already has an account.
  Future<void> startEnrollment(String email) async {
    final trimmed = email.trim();
    if (trimmed.isEmpty) {
      throw ArgumentError.value(email, 'email', 'Email address is required.');
    }
    await _request('start-enrollment', body: {'email': trimmed});
  }

  /// Resolves the verified email address bound to an enrollment token via
  /// `POST /api/auth/enrollment-details` without consuming the token.
  Future<String> enrollmentDetails(String token) async {
    final trimmed = token.trim();
    if (trimmed.isEmpty) {
      throw ArgumentError.value(
        token,
        'token',
        'Enrollment token is required.',
      );
    }
    final map = await _request('enrollment-details', body: {'token': trimmed});
    final email = map['email'];
    if (email is! String || email.trim().isEmpty) {
      throw const FormatException('Invalid enrollment details response.');
    }
    return email.trim();
  }

  /// Requests a password reset link via `POST /api/auth/request-password-reset`.
  Future<void> requestPasswordReset(String email) async {
    final trimmed = email.trim();
    if (trimmed.isEmpty) {
      throw ArgumentError.value(email, 'email', 'Email address is required.');
    }
    await _request('request-password-reset', body: {'email': trimmed});
  }

  Future<void> logout() async {
    await _request('sign-out', body: {});
    _sessionCookie = null;
  }
}
