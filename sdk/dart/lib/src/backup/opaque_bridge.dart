import 'dart:typed_data';

/// Expected RFC 9807 suite identifier returned by `lotus_opaque_config_id`.
const String lotusOpaqueSuiteId =
    'RFC9807-Ristretto255-SHA512-Argon2id-m65536-t3-p4';

/// Zeroes [bytes] in place.
void zeroBytes(Uint8List? bytes) {
  if (bytes == null) return;
  for (var i = 0; i < bytes.length; i++) {
    bytes[i] = 0;
  }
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
