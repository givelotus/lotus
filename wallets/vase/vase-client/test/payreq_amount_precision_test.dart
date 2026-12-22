import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart' show maxNativePaymentAtoms;
import 'package:test/test.dart';
import 'package:vase/features/payreq/cbor.dart';
import 'package:vase/features/payreq/payreq_crypto.dart';

const _id = '00112233445566778899aabbccddeeff';

PayreqEnvelope _request(Object amount) => PayreqEnvelope.paymentRequest(
  id: _id,
  amountSats: amount,
  replyDestination: 'target',
  createdAt: DateTime.utc(2026, 1, 1),
);

PayreqEnvelope _details(Object amount) => PayreqEnvelope.paymentReceipt(
  id: _id,
  amountSats: amount,
  txid: List.filled(32, 'ab').join(),
  createdAt: DateTime.utc(2026, 1, 1),
);

void main() {
  final wideAmount = BigInt.parse('9007199254740993');
  // The same bytes emitted by the earlier native constructor for this amount.
  const wideRequestWire =
      'a400010101020103583ba4005000112233445566778899aabb'
      'ccddeeff01a2001a6955b900010002a2001a695ef380010005a200'
      '1b00200000000000010366746172676574';

  test(
    'payment requests and details preserve amounts across the web int limit',
    () {
      final request = _request(wideAmount);
      expect(HEX.encode(request.toCbor()), wideRequestWire);
      expect(
        PayreqEnvelope.fromCbor(
          request.toCbor(),
        ).paymentRequestBody!.amountSats,
        wideAmount,
      );
      final details = _details(wideAmount);
      expect(HEX.encode(details.toCbor()), contains('001b0020000000000001'));
      expect(
        PayreqEnvelope.fromCbor(
          details.toCbor(),
        ).paymentReceiptBody!.amountSats,
        wideAmount,
      );
    },
  );

  test(
    'prior exact int callers still produce the same small wire and JSON',
    () {
      final request = _request(12500000);
      final fromBigInt = _request(BigInt.from(12500000));
      expect(request.toCbor(), fromBigInt.toCbor());
      expect(request.toJson()['body'], {
        'amountSats': 12500000,
        'replyDestination': 'target',
      });
      expect(
        PayreqEnvelope.fromJson(
          request.toJson(),
        ).paymentRequestBody!.amountSats,
        BigInt.from(12500000),
      );
      final details = _details(0x100000001);
      expect(HEX.encode(details.toCbor()), contains('001b0000000100000001'));
      expect(
        PayreqEnvelope.fromCbor(
          details.toCbor(),
        ).paymentReceiptBody!.amountSats,
        BigInt.from(0x100000001),
      );
    },
  );

  test(
    'payment amounts enforce the native limit and reject unsafe int input',
    () {
      final request = _request(maxNativePaymentAtoms);
      expect(
        PayreqEnvelope.fromCbor(
          request.toCbor(),
        ).paymentRequestBody!.amountSats,
        maxNativePaymentAtoms,
      );
      expect(
        () => _request(maxNativePaymentAtoms + BigInt.one),
        throwsFormatException,
      );
      expect(
        () => _details(maxNativePaymentAtoms + BigInt.one),
        throwsFormatException,
      );
      expect(() => _details(BigInt.zero), throwsFormatException);
      if (const bool.fromEnvironment('dart.library.js_interop')) {
        expect(() => _request(9007199254740992), throwsFormatException);
        expect(() => _request(wideAmount).toJson(), throwsFormatException);
      } else {
        final legacy = _request(wideAmount.toInt());
        expect(HEX.encode(legacy.toCbor()), wideRequestWire);
        expect(
          PayreqEnvelope.fromJson(
            legacy.toJson(),
          ).paymentRequestBody!.amountSats,
          wideAmount,
        );
      }
      final excessiveWire = wideRequestWire.replaceFirst(
        '1b0020000000000001',
        '1b4000000000000001',
      );
      expect(
        () => PayreqEnvelope.fromCbor(
          Uint8List.fromList(HEX.decode(excessiveWire)),
        ),
        throwsFormatException,
      );
    },
  );

  test('wide CBOR integers preserve sign and shortest-length checks', () {
    final negative = -wideAmount;
    expect(HEX.encode(cborEncode(negative)), '3b0020000000000000');
    expect(cborDecode(cborEncode(negative)), negative);
    expect(
      () => cborDecode(Uint8List.fromList(HEX.decode('1b00000000ffffffff'))),
      throwsFormatException,
    );
    final wideKeyMap = Uint8List.fromList(HEX.decode('a11b002000000000000101'));
    if (const bool.fromEnvironment('dart.library.js_interop')) {
      expect(() => cborDecode(wideKeyMap), throwsFormatException);
    } else {
      expect(cborDecode(wideKeyMap), {wideAmount.toInt(): 1});
    }
  });
}
