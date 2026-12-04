import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/src/v2/blake3.dart';
import 'package:test/test.dart';

void main() {
  final fixture =
      jsonDecode(File('test/fixtures/v2/blake3.json').readAsStringSync())
          as Map<String, dynamic>;

  for (final c in (fixture['cases'] as List).cast<Map<String, dynamic>>()) {
    final length = c['length'] as int;
    test('BLAKE3 of $length pattern bytes matches @noble/hashes', () {
      final input = Uint8List.fromList(List.generate(length, (i) => i % 251));
      expect(HEX.encode(blake3(input)), c['hash']);
    });
  }

  test('BLAKE3 of "abc" matches the published value', () {
    expect(
      HEX.encode(blake3(utf8.encode('abc'))),
      '6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85',
    );
  });
}
