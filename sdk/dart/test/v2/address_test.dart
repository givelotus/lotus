import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

Uint8List _hex(String s) => Uint8List.fromList(HEX.decode(s));

void main() {
  final fixture =
      jsonDecode(
            File(
              '../fixtures/vase-v2-regtest/lotus_v2_address.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;

  test('checksum constants match the daemon fixture', () {
    final constants = (fixture['constants'] as Map).cast<String, String>();
    for (final network in V2Network.values) {
      expect(
        '0x${network.checksumConstant.toRadixString(16).padLeft(10, '0')}',
        constants[network.hrp],
      );
    }
  });

  group('daemon valid vectors', () {
    for (final v in (fixture['valid'] as List).cast<Map<String, dynamic>>()) {
      final address = v['address'] as String;
      test('${v['note']} ($address)', () {
        final decoded = V2Address.decode(address);
        expect(decoded.network.hrp, v['hrp']);
        expect(decoded.type, V2AddressType.root);
        expect(HEX.encode(decoded.payload), v['root']);
        expect(HEX.encode(decoded.branchRoot), v['root']);
        expect(decoded.encode(), address.toLowerCase());
        final encoded = V2Address.root(
          decoded.network,
          _hex(v['root']),
        ).encode();
        expect(encoded, address.toLowerCase());
      });
    }
  });

  group('daemon invalid vectors', () {
    for (final v in (fixture['invalid'] as List).cast<Map<String, dynamic>>()) {
      final address = v['address'] as String;
      test('${v['reason']}: ${v['note']}', () {
        expect(
          () => V2Address.decode(address),
          throwsA(
            isA<V2AddressException>().having(
              (e) => e.reason,
              'reason',
              v['reason'],
            ),
          ),
        );
      });
    }
  });

  test('type-1 keyhash vector from docs/lotus-v2/addresses.md', () {
    final xonly = _hex(
      '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
    );
    final address = V2Address.keyHash(V2Network.regtest, xonly);
    expect(
      HEX.encode(address.payload),
      'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7',
    );
    expect(
      HEX.encode(keyHashProgram(address.payload)),
      '7aba20f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f792bb',
    );
    expect(
      HEX.encode(address.branchRoot),
      '84f3ac422780d391bc9210fa6e19dc8d0fd2bb1acd390e065c6a0acda9f667bb',
    );
    const text =
        'rxpi1pl8e2pv6n7jp0g9fgrk36qzff6z98mxnynqz57hhkvga4tq8xqlmsq2859j5u';
    expect(address.encode(), text);
    final decoded = V2Address.decode(text);
    expect(decoded.type, V2AddressType.keyHash);
    expect(decoded.branchRoot, address.branchRoot);
  });

  test('a known network mismatch is reported as wrong network', () {
    expect(
      () => V2Address.decode(
        'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx',
        network: V2Network.regtest,
      ),
      throwsA(
        isA<V2AddressException>().having(
          (e) => e.reason,
          'reason',
          'wrong network',
        ),
      ),
    );
  });

  test('selectors 2 to 30 are rejected as unknown version', () {
    final root = Uint8List(32);
    for (var selector = 2; selector < 31; selector++) {
      final text = encodeV2AddressBodyForTest(
        V2Network.mainnet,
        selector,
        root,
      );
      expect(
        () => V2Address.decode(text),
        throwsA(
          isA<V2AddressException>().having(
            (e) => e.reason,
            'reason',
            'unknown version',
          ),
        ),
      );
    }
  });

  test('uppercase QR form decodes and the QR URI is uppercase', () {
    final a = V2Address.decode(
      'xpi1q80z6tf5zlwd794z4dpe28fehp3qdt2lg8q3jz3mzacmrqw20vseq37xlywnx',
    );
    expect(a.toQrString(), 'XPI:${a.encode().toUpperCase()}');
    expect(V2Address.decode(a.encode().toUpperCase()).encode(), a.encode());
  });
}
