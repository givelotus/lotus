/// RFC 9807 OPAQUE-3DH client FFI bindings and Lotus Account HTTP client.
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
import 'dart:ffi';
import 'dart:io' show Platform;
import 'dart:typed_data';

import 'package:http/http.dart' as http;

/// Expected RFC 9807 suite identifier returned by `lotus_opaque_config_id`.
const String lotusOpaqueSuiteId =
    'RFC9807-Ristretto255-SHA512-Argon2id-m65536-t3-p4';

/// Status codes returned by the C-ABI library.
const int _statusOK = 0;
const int _statusInvalidHandle = -1;
const int _statusInvalidArgument = -2;
const int _statusProtocolError = -3;
const int _statusServerKeyMismatch = -4;

final _uuidPattern = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
);
final _base64UrlNoPadPattern = RegExp(r'^[A-Za-z0-9_-]+$');
final _assertionTokenPattern = RegExp(r'^[A-Za-z0-9_-]{43}$');

/// Zeroes [bytes] in place.
void zeroBytes(Uint8List? bytes) {
  if (bytes == null) return;
  for (var i = 0; i < bytes.length; i++) {
    bytes[i] = 0;
  }
}

/// Encodes [bytes] as unpadded RFC 4648 base64url.
String encodeBase64UrlNoPad(Uint8List bytes) =>
    base64Url.encode(bytes).replaceAll('=', '');

/// Strictly decodes canonical unpadded RFC 4648 base64url.
Uint8List decodeBase64UrlNoPad(String value, {int? exactLength, int? maxLength}) {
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
    throw FormatException(
      'Expected $exactLength bytes, got ${bytes.length}.',
    );
  }
  if (maxLength != null && bytes.length > maxLength) {
    throw FormatException(
      'Payload exceeds maximum length of $maxLength bytes.',
    );
  }
  return bytes;
}

/// Thrown when the native `liblotus_opaque` shared library is not bundled in
/// the current host environment (e.g. unit-test runner without native build).
class OpaqueNativeUnavailableException implements Exception {
  OpaqueNativeUnavailableException(this.message, [this.cause]);

  final String message;
  final Object? cause;

  @override
  String toString() => 'OpaqueNativeUnavailableException: $message';
}

/// Thrown when an OPAQUE protocol step fails (wrong password, malformed
/// server response, or pinned server public key mismatch).
class OpaqueProtocolException implements Exception {
  OpaqueProtocolException(this.message, {this.code = 'OPAQUE_PROTOCOL_ERROR'});

  final String message;
  final String code;

  @override
  String toString() => 'OpaqueProtocolException($code): $message';
}

/// State returned by [OpaqueClientBridge.startRegistration].
class OpaqueRegistrationStart {
  OpaqueRegistrationStart({
    required this.handle,
    required this.registrationRequest,
  });

  final int handle;
  final Uint8List registrationRequest;
}

/// Output of [OpaqueClientBridge.finishRegistration].
class OpaqueRegistrationFinish {
  OpaqueRegistrationFinish({
    required this.registrationRecord,
    required this.exportKey,
    required this.serverStaticPublicKey,
  });

  final Uint8List registrationRecord;
  final Uint8List exportKey;
  final Uint8List serverStaticPublicKey;

  void clearSecrets() {
    zeroBytes(exportKey);
  }
}

/// State returned by [OpaqueClientBridge.startLogin].
class OpaqueLoginStart {
  OpaqueLoginStart({
    required this.handle,
    required this.ke1,
  });

  final int handle;
  final Uint8List ke1;
}

/// Output of [OpaqueClientBridge.finishLogin].
class OpaqueLoginFinish {
  OpaqueLoginFinish({
    required this.ke3,
    required this.exportKey,
  });

  final Uint8List ke3;
  final Uint8List exportKey;

  void clearSecrets() {
    zeroBytes(exportKey);
  }
}

/// Abstract bridge for RFC 9807 OPAQUE client operations.
abstract interface class OpaqueClientBridge {
  /// Suite identifier (e.g. [lotusOpaqueSuiteId]).
  String get configId;

  OpaqueRegistrationStart startRegistration(Uint8List password);

  OpaqueRegistrationFinish finishRegistration(
    OpaqueRegistrationStart state,
    Uint8List registrationResponse, {
    Uint8List? expectedServerPublicKey,
  });

  OpaqueLoginStart startLogin(Uint8List password);

  OpaqueLoginFinish finishLogin(
    OpaqueLoginStart state,
    Uint8List loginResponse, {
    Uint8List? expectedServerPublicKey,
  });

  void disposeSession(int handle);
}

// ---------------------------------------------------------------------------
// dart:ffi bindings to sdk/dart/native/opaque_ffi
// ---------------------------------------------------------------------------

typedef _ConfigIdNative = Pointer<Utf8Char> Function();
typedef _ConfigIdDart = Pointer<Utf8Char> Function();

typedef _AllocBufferNative = Pointer<Uint8> Function(Size length);
typedef _AllocBufferDart = Pointer<Uint8> Function(int length);

typedef _FreeBufferNative = Void Function(Pointer<Uint8> ptr, Size length);
typedef _FreeBufferDart = void Function(Pointer<Uint8> ptr, int length);

typedef _FreeStringNative = Void Function(Pointer<Utf8Char> ptr);
typedef _FreeStringDart = void Function(Pointer<Utf8Char> ptr);

typedef _ClientNewNative = Uint64 Function();
typedef _ClientNewDart = int Function();

typedef _ClientFreeNative = Void Function(Uint64 handle);
typedef _ClientFreeDart = void Function(int handle);

typedef _RegisterStartNative = Int32 Function(
  Uint64 handle,
  Pointer<Uint8> password,
  Size passwordLen,
  Pointer<Pointer<Uint8>> outRequest,
  Pointer<Size> outRequestLen,
);
typedef _RegisterStartDart = int Function(
  int handle,
  Pointer<Uint8> password,
  int passwordLen,
  Pointer<Pointer<Uint8>> outRequest,
  Pointer<Size> outRequestLen,
);

typedef _RegisterFinishNative = Int32 Function(
  Uint64 handle,
  Pointer<Uint8> response,
  Size responseLen,
  Pointer<Uint8> expectedServerPubKey,
  Size expectedServerPubKeyLen,
  Pointer<Pointer<Uint8>> outRecord,
  Pointer<Size> outRecordLen,
  Pointer<Pointer<Uint8>> outExportKey,
  Pointer<Size> outExportKeyLen,
  Pointer<Pointer<Uint8>> outServerPubKey,
  Pointer<Size> outServerPubKeyLen,
);
typedef _RegisterFinishDart = int Function(
  int handle,
  Pointer<Uint8> response,
  int responseLen,
  Pointer<Uint8> expectedServerPubKey,
  int expectedServerPubKeyLen,
  Pointer<Pointer<Uint8>> outRecord,
  Pointer<Size> outRecordLen,
  Pointer<Pointer<Uint8>> outExportKey,
  Pointer<Size> outExportKeyLen,
  Pointer<Pointer<Uint8>> outServerPubKey,
  Pointer<Size> outServerPubKeyLen,
);

typedef _LoginStartNative = Int32 Function(
  Uint64 handle,
  Pointer<Uint8> password,
  Size passwordLen,
  Pointer<Pointer<Uint8>> outKE1,
  Pointer<Size> outKE1Len,
);
typedef _LoginStartDart = int Function(
  int handle,
  Pointer<Uint8> password,
  int passwordLen,
  Pointer<Pointer<Uint8>> outKE1,
  Pointer<Size> outKE1Len,
);

typedef _LoginFinishNative = Int32 Function(
  Uint64 handle,
  Pointer<Uint8> ke2,
  Size ke2Len,
  Pointer<Uint8> expectedServerPubKey,
  Size expectedServerPubKeyLen,
  Pointer<Pointer<Uint8>> outKE3,
  Pointer<Size> outKE3Len,
  Pointer<Pointer<Uint8>> outExportKey,
  Pointer<Size> outExportKeyLen,
);
typedef _LoginFinishDart = int Function(
  int handle,
  Pointer<Uint8> ke2,
  int ke2Len,
  Pointer<Uint8> expectedServerPubKey,
  int expectedServerPubKeyLen,
  Pointer<Pointer<Uint8>> outKE3,
  Pointer<Size> outKE3Len,
  Pointer<Pointer<Uint8>> outExportKey,
  Pointer<Size> outExportKeyLen,
);

/// Opaque marker for C `char*` without requiring `package:ffi`.
final class Utf8Char extends Opaque {}

/// `dart:ffi` implementation backed by `liblotus_opaque` (`bytemare/opaque`).
class NativeOpaqueClientBridge implements OpaqueClientBridge {
  NativeOpaqueClientBridge._(DynamicLibrary lib)
      : _configIdFn = lib
            .lookupFunction<_ConfigIdNative, _ConfigIdDart>(
              'lotus_opaque_config_id',
            ),
        _allocBuffer = lib
            .lookupFunction<_AllocBufferNative, _AllocBufferDart>(
              'lotus_opaque_alloc_buffer',
            ),
        _freeBuffer = lib
            .lookupFunction<_FreeBufferNative, _FreeBufferDart>(
              'lotus_opaque_free_buffer',
            ),
        _freeString = lib
            .lookupFunction<_FreeStringNative, _FreeStringDart>(
              'lotus_opaque_free_string',
            ),
        _clientNew = lib
            .lookupFunction<_ClientNewNative, _ClientNewDart>(
              'lotus_opaque_client_new',
            ),
        _clientFree = lib
            .lookupFunction<_ClientFreeNative, _ClientFreeDart>(
              'lotus_opaque_client_free',
            ),
        _registerStart = lib
            .lookupFunction<_RegisterStartNative, _RegisterStartDart>(
              'lotus_opaque_register_start',
            ),
        _registerFinish = lib
            .lookupFunction<_RegisterFinishNative, _RegisterFinishDart>(
              'lotus_opaque_register_finish',
            ),
        _loginStart = lib
            .lookupFunction<_LoginStartNative, _LoginStartDart>(
              'lotus_opaque_login_start',
            ),
        _loginFinish = lib
            .lookupFunction<_LoginFinishNative, _LoginFinishDart>(
              'lotus_opaque_login_finish',
            );

  final _ConfigIdDart _configIdFn;
  final _AllocBufferDart _allocBuffer;
  final _FreeBufferDart _freeBuffer;
  final _FreeStringDart _freeString;
  final _ClientNewDart _clientNew;
  final _ClientFreeDart _clientFree;
  final _RegisterStartDart _registerStart;
  final _RegisterFinishDart _registerFinish;
  final _LoginStartDart _loginStart;
  final _LoginFinishDart _loginFinish;

  /// Opens the native `liblotus_opaque` library.
  ///
  /// Searches [libraryPath] if provided, then the `LOTUS_OPAQUE_LIB_PATH`
  /// environment variable, then platform-standard library locations.
  /// Throws [OpaqueNativeUnavailableException] if the library is not present.
  factory NativeOpaqueClientBridge.open({String? libraryPath}) {
    final candidates = <String>[
      if (libraryPath != null && libraryPath.isNotEmpty) libraryPath,
      if (Platform.environment['LOTUS_OPAQUE_LIB_PATH'] case final envPath?
          when envPath.isNotEmpty)
        envPath,
    ];

    Object? lastError;
    for (final path in candidates) {
      try {
        return NativeOpaqueClientBridge._(DynamicLibrary.open(path));
      } catch (e) {
        lastError = e;
      }
    }

    try {
      if (Platform.isIOS) {
        return NativeOpaqueClientBridge._(DynamicLibrary.process());
      }
      if (Platform.isMacOS) {
        return NativeOpaqueClientBridge._(
          DynamicLibrary.open('liblotus_opaque.dylib'),
        );
      }
      if (Platform.isAndroid || Platform.isLinux) {
        return NativeOpaqueClientBridge._(
          DynamicLibrary.open('liblotus_opaque.so'),
        );
      }
    } catch (e) {
      lastError = e;
    }

    throw OpaqueNativeUnavailableException(
      'Native OPAQUE library (liblotus_opaque) is not bundled on this host. '
      'Build it with sdk/dart/native/opaque_ffi/build.sh.',
      lastError,
    );
  }

  /// Returns `null` instead of throwing when the native library is unavailable.
  static NativeOpaqueClientBridge? tryOpen({String? libraryPath}) {
    try {
      return NativeOpaqueClientBridge.open(libraryPath: libraryPath);
    } on OpaqueNativeUnavailableException {
      return null;
    }
  }

  Pointer<Uint8> _copyToNative(Uint8List bytes) {
    if (bytes.isEmpty) return nullptr;
    final ptr = _allocBuffer(bytes.length);
    if (ptr == nullptr) {
      throw StateError('Failed to allocate native buffer');
    }
    ptr.asTypedList(bytes.length).setAll(0, bytes);
    return ptr;
  }

  Pointer<Pointer<Uint8>> _allocPtrOut() =>
      _allocBuffer(sizeOf<Pointer<Uint8>>()).cast<Pointer<Uint8>>();

  Pointer<Size> _allocSizeOut() =>
      _allocBuffer(sizeOf<Size>()).cast<Size>();

  Uint8List _takeNativeBytes(
    Pointer<Pointer<Uint8>> outPtr,
    Pointer<Size> outLen,
  ) {
    final dataPtr = outPtr.value;
    final len = outLen.value;
    if (dataPtr == nullptr || len == 0) {
      return Uint8List(0);
    }
    try {
      return Uint8List.fromList(dataPtr.asTypedList(len));
    } finally {
      _freeBuffer(dataPtr, len);
    }
  }

  void _checkStatus(int status, String operation) {
    if (status == _statusOK) return;
    if (status == _statusServerKeyMismatch) {
      throw OpaqueProtocolException(
        'Server static public key does not match the pinned Lotus account key.',
        code: 'ACCOUNT_UNTRUSTED',
      );
    }
    if (status == _statusInvalidHandle) {
      throw StateError('Invalid OPAQUE session handle during $operation.');
    }
    if (status == _statusInvalidArgument) {
      throw ArgumentError('Invalid argument passed to $operation.');
    }
    throw OpaqueProtocolException(
      'OPAQUE $operation failed (status $status).',
      code: status == _statusProtocolError
          ? 'AUTHENTICATION_FAILED'
          : 'OPAQUE_INTERNAL_ERROR',
    );
  }

  @override
  String get configId {
    final cstr = _configIdFn();
    if (cstr == nullptr) return '';
    try {
      final bytes = <int>[];
      final raw = cstr.cast<Uint8>();
      for (var i = 0; ; i++) {
        final b = raw[i];
        if (b == 0) break;
        bytes.add(b);
      }
      return utf8.decode(bytes);
    } finally {
      _freeString(cstr);
    }
  }

  @override
  OpaqueRegistrationStart startRegistration(Uint8List password) {
    if (password.isEmpty) {
      throw ArgumentError.value(password, 'password', 'Password cannot be empty');
    }
    final handle = _clientNew();
    if (handle == 0) {
      throw StateError('Failed to create native OPAQUE client session.');
    }
    final pwPtr = _copyToNative(password);
    final outReq = _allocPtrOut();
    final outReqLen = _allocSizeOut();
    try {
      final rc = _registerStart(
        handle,
        pwPtr,
        password.length,
        outReq,
        outReqLen,
      );
      if (rc != _statusOK) {
        _clientFree(handle);
        _checkStatus(rc, 'register_start');
      }
      final reqBytes = _takeNativeBytes(outReq, outReqLen);
      return OpaqueRegistrationStart(
        handle: handle,
        registrationRequest: reqBytes,
      );
    } catch (_) {
      _clientFree(handle);
      rethrow;
    } finally {
      _freeBuffer(pwPtr, password.length);
      _freeBuffer(outReq.cast<Uint8>(), sizeOf<Pointer<Uint8>>());
      _freeBuffer(outReqLen.cast<Uint8>(), sizeOf<Size>());
    }
  }

  @override
  OpaqueRegistrationFinish finishRegistration(
    OpaqueRegistrationStart state,
    Uint8List registrationResponse, {
    Uint8List? expectedServerPublicKey,
  }) {
    final respPtr = _copyToNative(registrationResponse);
    final expectedKey = expectedServerPublicKey ?? Uint8List(0);
    final expectedPtr = _copyToNative(expectedKey);
    final outRecord = _allocPtrOut();
    final outRecordLen = _allocSizeOut();
    final outExport = _allocPtrOut();
    final outExportLen = _allocSizeOut();
    final outServerKey = _allocPtrOut();
    final outServerKeyLen = _allocSizeOut();
    try {
      final rc = _registerFinish(
        state.handle,
        respPtr,
        registrationResponse.length,
        expectedPtr,
        expectedKey.length,
        outRecord,
        outRecordLen,
        outExport,
        outExportLen,
        outServerKey,
        outServerKeyLen,
      );
      _checkStatus(rc, 'register_finish');
      return OpaqueRegistrationFinish(
        registrationRecord: _takeNativeBytes(outRecord, outRecordLen),
        exportKey: _takeNativeBytes(outExport, outExportLen),
        serverStaticPublicKey: _takeNativeBytes(outServerKey, outServerKeyLen),
      );
    } finally {
      _clientFree(state.handle);
      _freeBuffer(respPtr, registrationResponse.length);
      _freeBuffer(expectedPtr, expectedKey.length);
      _freeBuffer(outRecord.cast<Uint8>(), sizeOf<Pointer<Uint8>>());
      _freeBuffer(outRecordLen.cast<Uint8>(), sizeOf<Size>());
      _freeBuffer(outExport.cast<Uint8>(), sizeOf<Pointer<Uint8>>());
      _freeBuffer(outExportLen.cast<Uint8>(), sizeOf<Size>());
      _freeBuffer(outServerKey.cast<Uint8>(), sizeOf<Pointer<Uint8>>());
      _freeBuffer(outServerKeyLen.cast<Uint8>(), sizeOf<Size>());
    }
  }

  @override
  OpaqueLoginStart startLogin(Uint8List password) {
    if (password.isEmpty) {
      throw ArgumentError.value(password, 'password', 'Password cannot be empty');
    }
    final handle = _clientNew();
    if (handle == 0) {
      throw StateError('Failed to create native OPAQUE client session.');
    }
    final pwPtr = _copyToNative(password);
    final outKE1 = _allocPtrOut();
    final outKE1Len = _allocSizeOut();
    try {
      final rc = _loginStart(handle, pwPtr, password.length, outKE1, outKE1Len);
      if (rc != _statusOK) {
        _clientFree(handle);
        _checkStatus(rc, 'login_start');
      }
      return OpaqueLoginStart(
        handle: handle,
        ke1: _takeNativeBytes(outKE1, outKE1Len),
      );
    } catch (_) {
      _clientFree(handle);
      rethrow;
    } finally {
      _freeBuffer(pwPtr, password.length);
      _freeBuffer(outKE1.cast<Uint8>(), sizeOf<Pointer<Uint8>>());
      _freeBuffer(outKE1Len.cast<Uint8>(), sizeOf<Size>());
    }
  }

  @override
  OpaqueLoginFinish finishLogin(
    OpaqueLoginStart state,
    Uint8List loginResponse, {
    Uint8List? expectedServerPublicKey,
  }) {
    final ke2Ptr = _copyToNative(loginResponse);
    final expectedKey = expectedServerPublicKey ?? Uint8List(0);
    final expectedPtr = _copyToNative(expectedKey);
    final outKE3 = _allocPtrOut();
    final outKE3Len = _allocSizeOut();
    final outExport = _allocPtrOut();
    final outExportLen = _allocSizeOut();
    try {
      final rc = _loginFinish(
        state.handle,
        ke2Ptr,
        loginResponse.length,
        expectedPtr,
        expectedKey.length,
        outKE3,
        outKE3Len,
        outExport,
        outExportLen,
      );
      _checkStatus(rc, 'login_finish');
      return OpaqueLoginFinish(
        ke3: _takeNativeBytes(outKE3, outKE3Len),
        exportKey: _takeNativeBytes(outExport, outExportLen),
      );
    } finally {
      _clientFree(state.handle);
      _freeBuffer(ke2Ptr, loginResponse.length);
      _freeBuffer(expectedPtr, expectedKey.length);
      _freeBuffer(outKE3.cast<Uint8>(), sizeOf<Pointer<Uint8>>());
      _freeBuffer(outKE3Len.cast<Uint8>(), sizeOf<Size>());
      _freeBuffer(outExport.cast<Uint8>(), sizeOf<Pointer<Uint8>>());
      _freeBuffer(outExportLen.cast<Uint8>(), sizeOf<Size>());
    }
  }

  @override
  void disposeSession(int handle) {
    if (handle != 0) {
      _clientFree(handle);
    }
  }
}

// ---------------------------------------------------------------------------
// Lotus Account HTTP client (mirrors sdk/typescript/lotus-account/index.mjs)
// ---------------------------------------------------------------------------

/// Error returned by the Lotus Account authority (`/api/auth/*`).
class LotusAccountException implements Exception {
  LotusAccountException(
    this.statusCode, {
    this.code,
    String? detail,
  }) : message = _sanitizeDetail(detail) ?? 'Account request failed';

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
    required OpaqueClientBridge opaqueBridge,
    http.Client? httpClient,
    String? expectedServerPublicKeyBase64Url,
    Duration timeout = const Duration(seconds: 20),
  })  : _baseOrigin = baseOrigin.endsWith('/')
            ? baseOrigin.substring(0, baseOrigin.length - 1)
            : baseOrigin,
        _bridge = opaqueBridge,
        _http = httpClient ?? http.Client(),
        _ownsHttp = httpClient == null,
        _expectedServerKey = expectedServerPublicKeyBase64Url != null &&
                expectedServerPublicKeyBase64Url.isNotEmpty
            ? decodeBase64UrlNoPad(
                expectedServerPublicKeyBase64Url,
                exactLength: 32,
              )
            : null,
        _timeout = timeout;

  final String _baseOrigin;
  final OpaqueClientBridge _bridge;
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
    final match = RegExp(r'(lotus\.citizens_session=[^;\r\n]+)')
        .firstMatch(setCookie);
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
  }) _parseIdentity(Map<String, dynamic> map) {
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
    final pwBytes = Uint8List.fromList(utf8.encode(password));
    OpaqueLoginStart? start;
    OpaqueLoginFinish? finish;
    try {
      start = _bridge.startLogin(pwBytes);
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
        throw const FormatException('Invalid authentication protocol response.');
      }
      final ke2Bytes = decodeBase64UrlNoPad(responseB64, maxLength: 320);

      final currentStart = start;
      start = null; // Consumed by finishLogin (which frees the native handle).
      finish = _bridge.finishLogin(
        currentStart,
        ke2Bytes,
        expectedServerPublicKey: _expectedServerKey,
      );

      final completed = await _request(
        'opaque/login/finish',
        body: {
          'flowId': flowId,
          'request': encodeBase64UrlNoPad(finish.ke3),
        },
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
      if (start != null) _bridge.disposeSession(start.handle);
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
    final pwBytes = Uint8List.fromList(utf8.encode(password));
    OpaqueRegistrationStart? start;
    OpaqueRegistrationFinish? finish;
    try {
      start = _bridge.startRegistration(pwBytes);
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
      finish = _bridge.finishRegistration(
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
      if (start != null) _bridge.disposeSession(start.handle);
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
    final expiresAt =
        expiresAtRaw is String ? DateTime.tryParse(expiresAtRaw) : null;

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

  Future<void> logout() async {
    await _request('sign-out', body: {});
    _sessionCookie = null;
  }
}
