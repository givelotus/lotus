import 'dart:convert';
import 'dart:typed_data';

import 'package:http/testing.dart';
import 'package:lotus_dart/chronik_v2.dart';
import 'package:lotus_dart/utxo_cache.dart';
import 'package:lotus_dart/v2.dart';
import 'package:test/test.dart';

Uint8List bytes(int value) => Uint8List.fromList(List.filled(32, value));

void main() {
  final root = bytes(1);
  final other = bytes(2);
  final client = ChronikV2Client.publicTestnetFixture(
    client: MockClient((_) async => fail('cache tests use local fixtures')),
    blockOne: '21' * 32,
    indexProfile: '48' * 32,
  );
  final scope = UtxoCacheScope.forChronik(client, [root]);
  final page = V2UtxoPage(200, bytes(5), [
    V2ChronikUtxo(
      bytes(3),
      0,
      V2Output.payment(BigInt.parse('9007199254740993'), root),
      10,
      bytes(4),
      false,
    ),
    V2ChronikUtxo(
      bytes(4),
      1,
      V2Output.payment(BigInt.from(100), root),
      102,
      bytes(4),
      true,
    ),
    V2ChronikUtxo(
      bytes(7),
      0,
      V2Output.payment(BigInt.from(200), root),
      101,
      bytes(4),
      true,
    ),
  ], 0);

  tearDownAll(client.close);

  test('cache round trip keeps large amounts and coinbase maturity exact', () {
    final cache = CachedUtxos.fromPage(scope, page);
    final decoded = CachedUtxos.decode(scope, cache.encode());
    expect(decoded.tipHeight, 200);
    expect(decoded.coinCount, 3);
    expect(decoded.displayBalance(), BigInt.parse('9007199254741193'));
    expect(
      decoded.displayBalance(excluded: {V2Outpoint(bytes(7), 0).key}),
      BigInt.parse('9007199254740993'),
    );
  });

  test('scope separates checkpoint, network and exact wallet roots', () {
    expect(
      UtxoCacheScope.forChronik(client, [root, other]).storageKey,
      UtxoCacheScope.forChronik(client, [other, root, root]).storageKey,
    );
    final cache = CachedUtxos.fromPage(scope, page).encode();
    expect(
      () =>
          CachedUtxos.decode(UtxoCacheScope.forChronik(client, [other]), cache),
      throwsFormatException,
    );
    final regtest = ChronikV2Client(
      'http://localhost',
      regtestCheckpointRpc: '01' * 32,
    );
    final differentRegtest = ChronikV2Client(
      'http://localhost',
      regtestCheckpointRpc: '02' * 32,
    );
    expect(
      UtxoCacheScope.forChronik(regtest, [root]).storageKey,
      isNot(UtxoCacheScope.forChronik(differentRegtest, [root]).storageKey),
    );
    expect(
      () =>
          CachedUtxos.decode(UtxoCacheScope.forChronik(regtest, [root]), cache),
      throwsFormatException,
    );
    regtest.close();
    differentRegtest.close();
    final unpinned = ChronikV2Client('http://localhost');
    expect(
      () => UtxoCacheScope.forChronik(unpinned, [root]),
      throwsArgumentError,
    );
    unpinned.close();
  });

  test(
    'cache rejects corrupt amounts, duplicate outpoints and future heights',
    () {
      final text = CachedUtxos.fromPage(scope, page).encode();
      for (final change in <void Function(Map)>[
        (data) => data['coins'][0][3] = '1e6',
        (data) => data['coins'].add(data['coins'][0]),
        (data) => data['coins'][0][4] = '201',
        (data) => data['coins'][0][2] = '02' * 32,
      ]) {
        final data = jsonDecode(text) as Map;
        change(data);
        expect(
          () => CachedUtxos.decode(scope, jsonEncode(data)),
          throwsFormatException,
        );
      }
    },
  );

  test('incomplete or out-of-scope data cannot overwrite a cached view', () {
    expect(
      () => CachedUtxos.fromPage(scope, V2UtxoPage(0, null, [], 0)),
      throwsArgumentError,
    );
    expect(
      () => CachedUtxos.fromPage(
        scope,
        V2UtxoPage(200, bytes(5), [
          V2ChronikUtxo(
            bytes(3),
            0,
            V2Output.payment(BigInt.one, other),
            1,
            bytes(4),
            false,
          ),
        ], 0),
      ),
      throwsArgumentError,
    );
  });
}
