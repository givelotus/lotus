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
  final keyFixture =
      jsonDecode(
            File(
              '../../wallets/node-pwa/test/fixtures/xpiaddr_type1_vectors.json',
            ).readAsStringSync(),
          )
          as Map<String, dynamic>;
  final keyVectors = (keyFixture['vectors'] as List)
      .cast<Map<String, dynamic>>();
  // The node's roots; the fixture's `branch_roots` are of the retired tags.
  final branchRoots = keyFixture['reset_branch_roots'] as Map<String, dynamic>;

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

  test('shared key-hash addresses round trip and match node branch roots', () {
    expect(keyVectors, hasLength(9));
    for (final v in keyVectors) {
      final address = v['address'] as String;
      final decoded = V2Address.decode(address.toUpperCase());
      expect(decoded.network.hrp, v['hrp']);
      expect(decoded.type, V2AddressType.keyHash);
      expect(HEX.encode(decoded.payload), v['payload']);
      expect(HEX.encode(decoded.branchRoot), branchRoots[v['payload']]);
      expect(decoded.encode(), address);
    }
  });

  test('x-only public key expands to the scalar-one address policy', () {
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
    const keyHash =
        'f9f2a0b353f482f415281da3a00929d08a7d9a6498054f5ef6623b5580e607f7';
    final vector = keyVectors.singleWhere(
      (v) => v['hrp'] == 'rxpi' && v['payload'] == keyHash,
    );
    expect(HEX.encode(address.branchRoot), branchRoots[keyHash]);
    final text = vector['address'] as String;
    expect(address.encode(), text);
    final decoded = V2Address.decode(text);
    expect(decoded.type, V2AddressType.keyHash);
    expect(decoded.branchRoot, address.branchRoot);
    final uppercase = text.toUpperCase();
    final kelvin = uppercase.replaceFirst('K', '\u212a');
    expect(kelvin, isNot(uppercase));
    expect(
      () => V2Address.decode(kelvin),
      throwsA(
        isA<V2AddressException>().having(
          (e) => e.reason,
          'reason',
          'bad character',
        ),
      ),
    );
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
