import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

void main() {
  group('Lotus message signing canonical vectors', () {
    test(
      'reproduces all digest vectors from sdk/fixtures/message-signing/digests-v1.json',
      () {
        final fixtureFile = File('../fixtures/message-signing/digests-v1.json');
        expect(fixtureFile.existsSync(), isTrue);
        final fixture =
            jsonDecode(fixtureFile.readAsStringSync()) as Map<String, dynamic>;
        final cases = (fixture['cases'] as List).cast<Map<String, dynamic>>();
        expect(cases, isNotEmpty);

        for (final item in cases) {
          final name = item['name'] as String;
          final chainId = HEX.decode(item['chainId'] as String);
          final message = item['message'] as String;
          final expectedUtf8 = item['utf8'] as String;
          final expectedDigest = item['digest'] as String;

          expect(
            HEX.encode(lotusMessageBytes(message)),
            equals(expectedUtf8),
            reason: 'utf8 mismatch for $name',
          );
          expect(
            HEX.encode(lotusMessageDigestForChainId(chainId, message)),
            equals(expectedDigest),
            reason: 'digest mismatch for $name',
          );
        }
      },
    );

    test(
      'reproduces addresses.md type-1 vector and message-signing.md scalar-1 signature byte-for-byte',
      () {
        final scalar1 = Uint8List(32)..[31] = 1;
        const expectedXOnly =
            '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
        const expectedKeyhash =
            'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7';
        const expectedAddress =
            'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u';
        const message = '  Lotus message\nwith whitespace\t';
        const expectedDigest =
            '7564181309ced3fbd11303d70a957bb62984da700bfd4c6078e16303f66503f7';
        const expectedSignature =
            'IP7/Qe4Hwq9jlGfz3Gm0ADQN7fPip/HUDoSvozREAZ4bP2qZWMaD8HPLXthcQS5SPn9j59HTAEBdSsFTX3186ZM=';

        final xOnly = lotusXOnlyPublicKey(scalar1);
        expect(HEX.encode(xOnly), equals(expectedXOnly));
        expect(HEX.encode(nativeKeyHash(xOnly)), equals(expectedKeyhash));
        expect(
          lotusKeyhashAddressOfSecret(V2Network.regtest, scalar1),
          equals(expectedAddress),
        );
        expect(
          HEX.encode(lotusMessageDigest(V2Network.regtest, message)),
          equals(expectedDigest),
        );

        final sig = signLotusMessage(V2Network.regtest, scalar1, message);
        expect(sig.bytes.length, equals(65));
        expect(sig.base64, equals(expectedSignature));

        final verified = verifyLotusMessage(
          V2Network.regtest,
          expectedAddress,
          expectedSignature,
          message,
        );
        expect(verified.ok, isTrue);
        expect(HEX.encode(verified.keyhash!), equals(expectedKeyhash));
      },
    );

    test('negative verification cases fail with exact codes', () {
      final scalar1 = Uint8List(32)..[31] = 1;
      final scalar2 = Uint8List(32)..[31] = 2;
      final addr1 = lotusKeyhashAddressOfSecret(V2Network.regtest, scalar1);
      final addr2 = lotusKeyhashAddressOfSecret(V2Network.regtest, scalar2);
      final testnetAddr1 = lotusKeyhashAddressOfSecret(
        V2Network.testnet,
        scalar1,
      );
      final type0Addr = V2Address.root(
        V2Network.regtest,
        Uint8List(32)..[0] = 7,
      ).encode();

      const msg = 'Hello Lotus';
      final sig = signLotusMessage(V2Network.regtest, scalar1, msg);

      // Uppercase address rejected
      expect(
        verifyLotusMessage(
          V2Network.regtest,
          addr1.toUpperCase(),
          sig.base64,
          msg,
        ).code,
        equals(LotusMessageVerifyCode.addressInvalid),
      );

      // Wrong network address rejected
      expect(
        verifyLotusMessage(
          V2Network.regtest,
          testnetAddr1,
          sig.base64,
          msg,
        ).code,
        equals(LotusMessageVerifyCode.addressWrongNetwork),
      );

      // Type-0 root address rejected
      expect(
        verifyLotusMessage(V2Network.regtest, type0Addr, sig.base64, msg).code,
        equals(LotusMessageVerifyCode.addressNotKeyhash),
      );

      // Wrong signer address rejected
      expect(
        verifyLotusMessage(V2Network.regtest, addr2, sig.base64, msg).code,
        equals(LotusMessageVerifyCode.notSigned),
      );

      // Wrong message rejected
      expect(
        verifyLotusMessage(
          V2Network.regtest,
          addr1,
          sig.base64,
          'Hello Lotus ',
        ).code,
        equals(LotusMessageVerifyCode.notSigned),
      );

      // Wrong network digest rejected (valid testnet address, regtest sig)
      expect(
        verifyLotusMessage(
          V2Network.testnet,
          testnetAddr1,
          sig.base64,
          msg,
        ).code,
        equals(LotusMessageVerifyCode.notSigned),
      );

      // Whitespace or unpadded or non-canonical base64 rejected
      expect(
        verifyLotusMessage(
          V2Network.regtest,
          addr1,
          ' ${sig.base64}',
          msg,
        ).code,
        equals(LotusMessageVerifyCode.signatureMalformed),
      );
      expect(
        verifyLotusMessage(
          V2Network.regtest,
          addr1,
          sig.base64.replaceAll('=', ''),
          msg,
        ).code,
        equals(LotusMessageVerifyCode.signatureMalformed),
      );

      // Non-native header (27..30, 35) rejected
      for (final badHeader in [27, 28, 30, 35]) {
        final mutated = Uint8List.fromList(sig.bytes)..[0] = badHeader;
        expect(
          verifyLotusMessage(
            V2Network.regtest,
            addr1,
            base64.encode(mutated),
            msg,
          ).code,
          equals(LotusMessageVerifyCode.signatureHeader),
        );
      }

      // High-S malleated signature rejected
      final n = BigInt.parse(
        'fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141',
        radix: 16,
      );
      var s = BigInt.zero;
      for (var i = 33; i < 65; i++) {
        s = (s << 8) | BigInt.from(sig.bytes[i]);
      }
      final highS = n - s;
      final malleated = Uint8List.fromList(sig.bytes);
      malleated[0] = 31 + ((malleated[0] - 31) ^ 1);
      var v = highS;
      for (var i = 64; i >= 33; i--) {
        malleated[i] = (v & BigInt.from(0xff)).toInt();
        v >>= 8;
      }
      expect(
        verifyLotusMessage(
          V2Network.regtest,
          addr1,
          base64.encode(malleated),
          msg,
        ).code,
        equals(LotusMessageVerifyCode.signatureHighS),
      );

      // Unpaired UTF-16 surrogate rejected
      expect(() => lotusMessageBytes('\uD800'), throwsA(isA<RangeError>()));
    });
  });
}
