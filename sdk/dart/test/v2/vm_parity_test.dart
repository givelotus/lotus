import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/contract_runtime.dart' show staticInvocationCu;
import 'package:test/test.dart';

void main() {
  test('static costs and framing errors match the shared VM cases', () {
    final file = File(
      '../../tools/lotus-compiler/test/fixtures/vm-parity.json',
    );
    final fixture = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
    final cases = fixture['static'] as List<dynamic>;
    for (final v
        in (fixture['execution'] as List).cast<Map<String, dynamic>>()) {
      if (v['args'] != 0) continue;
      cases.add(<String, dynamic>{
        'script': (v['op'] as String) * (v['repeat'] as int) + '4e',
        'sizes': <int>[],
        'inputs': 1,
        'outputs': 1,
        'cu': v['valid'] == true ? 17001 : null,
      });
    }
    expect(cases, isNotEmpty);
    for (final v in cases.cast<Map<String, dynamic>>()) {
      final script = Uint8List.fromList(HEX.decode(v['script'] as String));
      final fields = v['fields'] as Map<String, dynamic>? ?? const {};
      BigInt charge() => staticInvocationCu(
        script,
        (v['sizes'] as List).cast<int>(),
        v['inputs'] as int,
        v['outputs'] as int,
        {
          for (final e in fields.entries)
            int.parse(e.key): (e.value as List).cast<int>(),
        },
      );

      final cu = v['cu'] as int?;
      final reason = v['name'] as String? ?? v['script'] as String;
      if (cu == null) {
        expect(charge, throwsArgumentError, reason: reason);
      } else {
        expect(charge(), BigInt.from(cu), reason: reason);
      }
    }
  });
}
