import 'dart:convert';
import 'dart:ffi';
import 'dart:io' show Platform;
import 'dart:typed_data';

import 'opaque_bridge.dart';

/// Status codes returned by the C-ABI library.
const int _statusOK = 0;
const int _statusInvalidHandle = -1;
const int _statusInvalidArgument = -2;
const int _statusProtocolError = -3;
const int _statusServerKeyMismatch = -4;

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

typedef _RegisterStartNative =
    Int32 Function(
      Uint64 handle,
      Pointer<Uint8> password,
      Size passwordLen,
      Pointer<Pointer<Uint8>> outRequest,
      Pointer<Size> outRequestLen,
    );
typedef _RegisterStartDart =
    int Function(
      int handle,
      Pointer<Uint8> password,
      int passwordLen,
      Pointer<Pointer<Uint8>> outRequest,
      Pointer<Size> outRequestLen,
    );

typedef _RegisterFinishNative =
    Int32 Function(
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
typedef _RegisterFinishDart =
    int Function(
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

typedef _LoginStartNative =
    Int32 Function(
      Uint64 handle,
      Pointer<Uint8> password,
      Size passwordLen,
      Pointer<Pointer<Uint8>> outKE1,
      Pointer<Size> outKE1Len,
    );
typedef _LoginStartDart =
    int Function(
      int handle,
      Pointer<Uint8> password,
      int passwordLen,
      Pointer<Pointer<Uint8>> outKE1,
      Pointer<Size> outKE1Len,
    );

typedef _LoginFinishNative =
    Int32 Function(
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
typedef _LoginFinishDart =
    int Function(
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
    : _configIdFn = lib.lookupFunction<_ConfigIdNative, _ConfigIdDart>(
        'lotus_opaque_config_id',
      ),
      _allocBuffer = lib.lookupFunction<_AllocBufferNative, _AllocBufferDart>(
        'lotus_opaque_alloc_buffer',
      ),
      _freeBuffer = lib.lookupFunction<_FreeBufferNative, _FreeBufferDart>(
        'lotus_opaque_free_buffer',
      ),
      _freeString = lib.lookupFunction<_FreeStringNative, _FreeStringDart>(
        'lotus_opaque_free_string',
      ),
      _clientNew = lib.lookupFunction<_ClientNewNative, _ClientNewDart>(
        'lotus_opaque_client_new',
      ),
      _clientFree = lib.lookupFunction<_ClientFreeNative, _ClientFreeDart>(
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
      _loginStart = lib.lookupFunction<_LoginStartNative, _LoginStartDart>(
        'lotus_opaque_login_start',
      ),
      _loginFinish = lib.lookupFunction<_LoginFinishNative, _LoginFinishDart>(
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

  Pointer<Size> _allocSizeOut() => _allocBuffer(sizeOf<Size>()).cast<Size>();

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
      throw ArgumentError.value(
        password,
        'password',
        'Password cannot be empty',
      );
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
      throw ArgumentError.value(
        password,
        'password',
        'Password cannot be empty',
      );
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
