import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:vase/crypto/recovery_code.dart';

void main() {
  final seed32 = Uint8List.fromList(List<int>.generate(32, (i) => i + 1));
  final checkpointHex = 'aa' * 32;
  final payload64 = Uint8List(64)
    ..setRange(0, 32, seed32)
    ..setRange(32, 64, List<int>.filled(32, 0xaa));
  Uint8List detRng(int n) =>
      Uint8List.fromList(List<int>.generate(n, (i) => (i * 7 + 3) & 255));

  group('Lotus Recovery Code (LRC-1) cross-platform parity with sdk/typescript/recovery-code', () {
    test('encodes and decodes 32-byte and 64-byte secrets identically to @lotus/recovery-code', () {
      final code32 = encodeRecoveryCode(
        threshold: 0,
        identifier: 'vase',
        secret: seed32,
      );
      expect(
        code32,
        'ms10vasesqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rusqanymrs6zj3qxv',
      );
      expect(validateRecoveryCodeChecksum(code32), isTrue);
      expect(validateRecoveryCodeChecksum(code32.toUpperCase()), isTrue);

      final decoded32 = decodeRecoveryCode(code32);
      expect(decoded32.threshold, 0);
      expect(decoded32.identifier, 'vase');
      expect(decoded32.index, 's');
      expect(decoded32.seed, seed32);

      final code64 = encodeRecoveryCode(
        threshold: 0,
        identifier: 'vase',
        secret: payload64,
      );
      expect(
        code64,
        'ms10vasesqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rus242424242424242424242424242424242424242424242424242snzv6gjjqaj3wct0',
      );
      expect(validateRecoveryCodeChecksum(code64), isTrue);
      expect(decodeRecoveryCode(code64).seed, payload64);
    });

    test('splits and recovers 32-byte and 64-byte Recovery Shares identically to @lotus/recovery-code', () {
      final shares32 = splitRecoveryShares(
        threshold: 2,
        identifier: 'cash',
        indices: const <String>['a', 'c', 'd'],
        secret: seed32,
        randomBytes: detRng,
      );
      expect(shares32, const <String>[
        'ms12cashahdrusxrhtzal4ecye2tnrtujx4e3ws844afacprtgjn7aucsm6anvppr7fhturm3a',
        'ms12cashccxylgcnp8geavyf35rwjehwxgal3405z6kw7qlnaychuypf9kncj94mwpxj5d82ge',
        'ms12cashdwfftvavl9tq9y46m65m792fqjx739xlsver2y6vrxmwyvs60cyd7jn8qgs8a77eqq',
      ]);
      expect(recoverRecoveryShares(<String>[shares32[0], shares32[1]]), seed32);
      expect(recoverRecoveryShares(<String>[shares32[1], shares32[2]]), seed32);
      expect(recoverRecoveryShares(<String>[shares32[0], shares32[2]]), seed32);

      final shares64 = splitRecoveryShares(
        threshold: 2,
        identifier: 'vase',
        indices: const <String>['q', 'p', 'z'],
        secret: payload64,
        randomBytes: detRng,
      );
      expect(shares64, const <String>[
        'ms12vaseqeqth660dw372pw24zjkduz9akn030jq3mspkja03dpstft2pqzq8ntqcpej27ud0vwlaf36zmrgsyxh4k598ntqcpej27ud0vwlaf3lrsl2ssy4jwl4s0q',
        'ms12vasep62609uze4nh6ks0e3gh9n5ceapk3gu4dc6swdmz9krem740dncp0uaau2tt2ejcn0yw9khhkqppqncje9wy0uaau2tt2ejcn0yw9khjdm6xuf2z69w7ufx',
        'ms12vasezl5qwdk4v34vrxmqdd05az8k4q753pwrqay20934sj9zzw7qe0lzhdwnsh5f2sqw7265y7aqry86ernadef8hdwnsh5f2sqw7265y7a9lx4jgtcjzc5rgrv',
      ]);
      expect(recoverRecoveryShares(<String>[shares64[0], shares64[2]]), payload64);
    });

    test('Vase Recovery Code helpers match wallets/vase-web/src/recovery-code.js', () {
      final code = encodeVaseRecoveryCode(seed32, checkpointHex);
      expect(
        code,
        'ms10vasesqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rus242424242424242424242424242424242424242424242424242snzv6gjjqaj3wct0',
      );
      expect(decodeVaseRecoveryCode(code, checkpointHex), seed32);

      // Wrong network checkpoint must fail
      expect(
        () => decodeVaseRecoveryCode(code, 'bb' * 32),
        throwsA(isA<RecoveryCodeFormatException>()),
      );

      final shares = encodeVaseRecoveryShares(
        seed32,
        checkpointHex,
        threshold: 3,
        count: 5,
        identifier: 'vase',
        randomBytes: detRng,
      );
      expect(shares.length, 5);
      expect(
        decodeVaseRecoveryCode(
          '${shares[0]}\n${shares[2]}\n${shares[4]}',
          checkpointHex,
        ),
        seed32,
      );
    });

    test('rejects tampered checksums, mixed case, wrong share counts, and duplicate shares', () {
      const valid =
          'ms10vasesqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rusqanymrs6zj3qxv';
      final tampered =
          '${valid.substring(0, valid.length - 1)}${valid.endsWith('v') ? 'q' : 'v'}';
      expect(validateRecoveryCodeChecksum(tampered), isFalse);
      expect(() => decodeRecoveryCode(tampered), throwsA(isA<RecoveryCodeFormatException>()));

      // Mixed case rejected
      final mixed = 'MS10${valid.substring(4)}';
      expect(validateRecoveryCodeChecksum(mixed), isFalse);
      expect(() => decodeRecoveryCode(mixed), throwsA(isA<RecoveryCodeFormatException>()));

      // Wrong share count and duplicate shares rejected
      final shares = splitRecoveryShares(
        threshold: 2,
        identifier: 'cash',
        indices: const <String>['a', 'c', 'd'],
        secret: seed32,
        randomBytes: detRng,
      );
      expect(() => recoverRecoveryShares(<String>[shares[0]]), throwsA(isA<RecoveryCodeFormatException>()));
      expect(
        () => recoverRecoveryShares(<String>[shares[0], shares[0]]),
        throwsA(isA<RecoveryCodeFormatException>()),
      );
      expect(
        () => recoverRecoveryShares(shares),
        throwsA(isA<RecoveryCodeFormatException>()),
      );
    });

    test('generates random 4-char Bech32 generation identifiers', () {
      expect(
        generateRecoveryIdentifier(
          randomBytes: (_) => Uint8List.fromList(<int>[0, 1, 31, 255]),
        ),
        'qpll',
      );
      final randomId = generateRecoveryIdentifier();
      expect(randomId.length, 4);
      for (var i = 0; i < 4; i++) {
        expect(recoveryCodeCharset.contains(randomId[i]), isTrue);
      }
      expect(
        () => generateRecoveryIdentifier(randomBytes: (_) => Uint8List(3)),
        throwsA(
          isA<RecoveryCodeFormatException>().having(
            (e) => e.code,
            'code',
            'rng-failed',
          ),
        ),
      );
    });

    test('multi-generation share-pool recovery handles mixed generations, extra shares, legacy vase IDs, and conflicting wallets', () {
      var counter = 1;
      Uint8List nextRng(int length) => Uint8List.fromList(
            List<int>.generate(
              length,
              (_) => (counter = (counter * 53 + 17) & 0xff),
            ),
          );

      // Legacy 'vase' 2-of-3 split + new random-ID 3-of-5 split of the SAME wallet
      final genLegacy = encodeVaseRecoveryShares(
        seed32,
        checkpointHex,
        threshold: 2,
        count: 3,
        identifier: 'vase',
        randomBytes: nextRng,
      );
      final genNew = encodeVaseRecoveryShares(
        seed32,
        checkpointHex,
        threshold: 3,
        count: 5,
        randomBytes: nextRng,
      );
      expect(genNew.first.substring(4, 8), isNot('vase'));

      // Extra shares in same group (3 of 3 for 2-of-3) without validateSecret -> polynomial consistency
      final extraPoly = recoverRecoverySharesFromPool(genLegacy);
      expect(extraPoly.secret, payload64);
      expect(extraPoly.usedCount, 3);
      expect(extraPoly.ignoredCount, 0);

      // Mixed pool: 2 shares of legacy + 1 stray share of new + duplicate + blank line + malformed line
      final badShare = '${genLegacy[2].substring(0, genLegacy[2].length - 1)}q';
      final mixed = recoverRecoverySharesFromPool(
        <String>[
          '',
          genNew[0],
          genLegacy[0],
          badShare,
          genLegacy[0],
          genLegacy[2],
        ],
        validateSecret: (secret) =>
            secret.length == 64 &&
            secret.sublist(32).every((b) => b == 0xaa),
      );
      expect(mixed.secret, payload64);
      expect(mixed.identifier, 'vase');
      expect(mixed.threshold, 2);
      expect(mixed.usedCount, 2);
      expect(mixed.ignoredCount, 3);
      expect(
        mixed.shares.map((s) => (s.inputIndex, s.status)).toList(),
        const <(int, PoolShareStatus)>[
          (1, PoolShareStatus.unused),
          (2, PoolShareStatus.supports),
          (3, PoolShareStatus.invalid),
          (4, PoolShareStatus.duplicate),
          (5, PoolShareStatus.supports),
        ],
      );

      // Both complete generations of the SAME wallet -> succeeds
      expect(
        decodeVaseRecoveryCode(
          <String>[
            genLegacy[0],
            genLegacy[1],
            genNew[0],
            genNew[2],
            genNew[4],
          ].join('\n'),
          checkpointHex,
        ),
        seed32,
      );

      // Forged share from another wallet in the same legacy 'vase' group:
      final otherSeed = Uint8List.fromList(List<int>.generate(32, (i) => 255 - i));
      final otherLegacy = encodeVaseRecoveryShares(
        otherSeed,
        checkpointHex,
        threshold: 2,
        count: 4,
        identifier: 'vase',
        randomBytes: nextRng,
      );
      // 3 real + 1 forged (without validator) -> polynomial confirmation recovers wallet A
      final polyConfirmed = recoverRecoverySharesFromPool(
        <String>[genLegacy[0], genLegacy[1], genLegacy[2], otherLegacy[3]],
      );
      expect(polyConfirmed.secret, payload64);
      expect(polyConfirmed.usedCount, 3);
      expect(polyConfirmed.ignoredCount, 1);

      // 2 real + 1 forged (without validator) -> fails closed
      expect(
        () => recoverRecoverySharesFromPool(
          <String>[genLegacy[0], genLegacy[1], otherLegacy[2]],
        ),
        throwsA(
          isA<RecoveryCodeFormatException>().having(
            (e) => e.code,
            'code',
            'inconsistent-share',
          ),
        ),
      );

      // Two complete generations for DIFFERENT wallets -> fails closed with 'conflicting-wallets'
      final otherNew = encodeVaseRecoveryShares(
        otherSeed,
        checkpointHex,
        threshold: 2,
        count: 3,
        randomBytes: nextRng,
      );
      expect(
        () => decodeVaseRecoveryCode(
          <String>[genLegacy[0], genLegacy[1], otherNew[0], otherNew[1]].join('\n'),
          checkpointHex,
        ),
        throwsA(
          isA<RecoveryCodeFormatException>().having(
            (e) => e.code,
            'code',
            'conflicting-wallets',
          ),
        ),
      );
    });
  });
}
