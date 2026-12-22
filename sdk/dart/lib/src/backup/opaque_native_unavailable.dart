import 'opaque_bridge.dart';

/// Native OPAQUE cannot load on platforms that lack native FFI.
abstract class NativeOpaqueClientBridge implements OpaqueClientBridge {
  factory NativeOpaqueClientBridge.open({String? libraryPath}) =>
      throw OpaqueNativeUnavailableException(
        'Native OPAQUE is unavailable on this platform.',
      );

  static NativeOpaqueClientBridge? tryOpen({String? libraryPath}) => null;
}
