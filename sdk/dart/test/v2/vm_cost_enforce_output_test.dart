import 'dart:typed_data';

import 'package:lotus_dart/contract_runtime.dart' show staticInvocationCu;
import 'package:test/test.dart';

Uint8List _hex(String h) => Uint8List.fromList([
  for (var i = 0; i < h.length; i += 2)
    int.parse(h.substring(i, i + 2), radix: 16),
]);

String _b(int n) => n.toRadixString(16).padLeft(2, '0');
String _u16(int n) => _b(n & 0xff) + _b(n >> 8);

/// A push of an ENFORCEOUTPUT template with the given modes and fields.
String _template({
  int flags = 0,
  String pre = '',
  int count = 0,
  int mask = 0,
  int smask = 0,
  int state = 0,
  int output = 0,
  String post = '',
}) {
  final t =
      _b(flags) +
      pre +
      _b(count) +
      _u16(mask) +
      _u16(smask) +
      _b(state) +
      _b(output) +
      post;
  return _b(t.length ~/ 2) + t;
}

BigInt _cu(String hex, List<int> sizes) =>
    staticInvocationCu(_hex(hex), sizes, 1, 2);

void main() {
  // Expected charges from tools/lotus-v2-reference
  // (approved_cost.static_invocation_charges), which follows the node's size
  // pass (vm_cost.inc, ENFORCEOUTPUT): one input, two outputs.
  // `<template> ZERO ENFORCEOUTPUT SHA256` over a 32-byte argument is 12 bytes
  // + PUSH 2 + ZERO 2 + ENFORCEOUTPUT (2 + 1 per output) 4 + SHA256 of 32
  // bytes 4 = 24 cu.
  const tail = '00ebb8';
  test(
    'ENFORCEOUTPUT with a template push keeps the stack sizes it leaves',
    () {
      expect(_cu(_template() + tail, [32]), BigInt.from(24));
      expect(_cu('${_template()}51eb7ab8', [32]), BigInt.from(27));
      expect(
        _cu(_template(flags: 3, smask: 1) + tail, [7, 32, 16]),
        BigInt.from(24),
      );
      expect(
        _cu(_template(state: 2, output: 2) + tail, [7, 32, 16]),
        BigInt.from(24),
      );
      expect(
        _cu(_template(flags: 1, pre: '0100000000000000') + tail, [32]),
        BigInt.from(32),
      );
      expect(
        _cu(_template(flags: 8, pre: '22' * 32) + tail, [32]),
        BigInt.from(56),
      );
      expect(
        _cu(_template(state: 1, post: '11' * 32) + tail, [32]),
        BigInt.from(56),
      );
      expect(
        _cu(_template(output: 1, post: '0500') + tail, [32]),
        BigInt.from(26),
      );
      expect(
        _cu(_template(count: 2, mask: 2, post: '33' * 32) + tail, [32]),
        BigInt.from(56),
      );
      expect(
        _cu(_template(flags: 0x10, post: '010103') + tail, [32]),
        BigInt.from(27),
      );
    },
  );

  test('templates the node rejects charge the rest at the element limit', () {
    expect(_cu('09${'00' * 9}$tail', [32]), BigInt.from(264)); // trailing byte
    expect(_cu(_template(count: 1, mask: 2) + tail, [32]), BigInt.from(263));
    expect(
      _cu(_template(state: 1, post: '00' * 32) + tail, [32]),
      BigInt.from(295),
    );
    expect(
      _cu(_template(flags: 0x10, post: '010104') + tail, [32]),
      BigInt.from(266),
    );
    expect(
      _cu(_template(flags: 0x10, post: 'fd01000103') + tail, [32]),
      BigInt.from(268),
    );
    expect(_cu(_template(flags: 0x60) + tail, [32]), BigInt.from(263));
    // A claim that is not a push.
    expect(_cu('${_template()}007aebb8', [32]), BigInt.from(266));
  });
}
