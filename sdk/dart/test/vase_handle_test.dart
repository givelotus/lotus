import 'dart:convert';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:lotus_dart/nakamoto.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:test/test.dart';

Uint8List bytes(String value) => Uint8List.fromList(HEX.decode(value));
String hex(List<int> value) => HEX.encode(value).toLowerCase();

void main() {
  final secret = bytes('${'00' * 31}09');
  final code = deriveLotusPaymentCodeKeys(bytes('${'00' * 31}29')).code;
  final paymentCode = encodeLotusPaymentCodeAddress(
    LotusPaymentCodeNetwork.regtest,
    code,
  );
  final publicKey = ChainKey.fromBytes(secret).publicKey;

  Map<String, Object?> record({String handle = 'alice', String? signature}) {
    final canonical = 'vase-handle/1\n$handle\n$paymentCode\n7\n1700000000';
    final digest = SHA256Digest().process(
      Uint8List.fromList(utf8.encode(canonical)),
    );
    final signed = signEcdsa(digest, secret);
    return {
      'handle': handle,
      'payment_code': paymentCode,
      'pubkey_hex': hex(publicKey),
      'seq': 7,
      'timestamp': 1700000000,
      'signature_hex': signature ?? hex(signed),
    };
  }

  test('accepts signed handle and decodes the type-2 payment code', () async {
    final result = await resolveVaseHandle(
      'https://directory.example',
      '@alice',
      LotusPaymentCodeNetwork.regtest,
      client: MockClient((request) async {
        expect(request.url.path, '/v1/handles/alice');
        return http.Response(jsonEncode(record()), 200);
      }),
    );
    expect(result.handle, 'alice');
    expect(result.sequence, '7');
    expect(result.decodedPaymentCode.payload, hasLength(64));
  });

  test('rejects a tampered signature', () async {
    final sig = record()['signature_hex']! as String;
    final tampered = '${sig.substring(0, sig.length - 2)}00';
    await expectLater(
      resolveVaseHandle(
        'https://directory.example',
        'alice',
        LotusPaymentCodeNetwork.regtest,
        client: MockClient(
          (_) async =>
              http.Response(jsonEncode(record(signature: tampered)), 200),
        ),
      ),
      throwsA(isA<FormatException>()),
    );
  });

  test('rejects a record for a different handle', () async {
    await expectLater(
      resolveVaseHandle(
        'https://directory.example',
        'alice',
        LotusPaymentCodeNetwork.regtest,
        client: MockClient(
          (_) async =>
              http.Response(jsonEncode(record(handle: 'mallory')), 200),
        ),
      ),
      throwsA(isA<FormatException>()),
    );
  });

  test('reports directory network failures', () async {
    await expectLater(
      resolveVaseHandle(
        'https://directory.example',
        'alice',
        LotusPaymentCodeNetwork.regtest,
        client: MockClient((_) async => http.Response('{}', 503)),
      ),
      throwsA(isA<StateError>()),
    );
  });

  test('verifies signature before parsing payment_code', () async {
    final baseRecord = record();
    final sig = baseRecord['signature_hex']! as String;
    final tampered = '${sig.substring(0, sig.length - 2)}00';
    final forged = {
      ...baseRecord,
      'payment_code': 'not-a-valid-payment-code',
      'signature_hex': tampered,
    };
    await expectLater(
      resolveVaseHandle(
        'https://directory.example',
        'alice',
        LotusPaymentCodeNetwork.regtest,
        client: MockClient((_) async => http.Response(jsonEncode(forged), 200)),
      ),
      throwsA(
        isA<FormatException>().having(
          (e) => e.message,
          'message',
          contains('signature'),
        ),
      ),
    );
  });

  test('rejects oversized directory records before JSON parsing', () async {
    await expectLater(
      resolveVaseHandle(
        'https://directory.example',
        'alice',
        LotusPaymentCodeNetwork.regtest,
        client: MockClient((_) async => http.Response(' ' * 4097, 200)),
      ),
      throwsA(isA<FormatException>()),
    );
  });
}
