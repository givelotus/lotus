@TestOn('browser')
library;

import 'package:lotus_dart/opaque_client.dart';
import 'package:test/test.dart';

void main() {
  test('native OPAQUE remains unavailable without native FFI', () {
    expect(NativeOpaqueClientBridge.tryOpen(), isNull);
    expect(
      () => NativeOpaqueClientBridge.open(),
      throwsA(isA<OpaqueNativeUnavailableException>()),
    );
  });
}
