/// Pure-Dart BLAKE3 (hash mode, 32-byte output) for Lotus V2 commitments.
///
/// Follows the BLAKE3 reference implementation's tree mode. Every word
/// operation is masked to 32 bits so the result is the same on the Dart VM and
/// when compiled to JavaScript. Inputs are public transaction data; this code
/// makes no constant-time claims and must not be used as a keyed MAC over
/// secrets.
library;

import 'dart:typed_data';

const int _chunkLen = 1024;
const int _blockLen = 64;
const int _chunkStart = 1;
const int _chunkEnd = 2;
const int _parent = 4;
const int _root = 8;

const List<int> _iv = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, //
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

const List<int> _permutation = [
  2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8, //
];

int _rotr(int x, int n) => ((x >>> n) | (x << (32 - n))) & 0xffffffff;

void _g(Uint32List s, int a, int b, int c, int d, int mx, int my) {
  s[a] = (s[a] + s[b] + mx) & 0xffffffff;
  s[d] = _rotr(s[d] ^ s[a], 16);
  s[c] = (s[c] + s[d]) & 0xffffffff;
  s[b] = _rotr(s[b] ^ s[c], 12);
  s[a] = (s[a] + s[b] + my) & 0xffffffff;
  s[d] = _rotr(s[d] ^ s[a], 8);
  s[c] = (s[c] + s[d]) & 0xffffffff;
  s[b] = _rotr(s[b] ^ s[c], 7);
}

/// The 16-word compression output.
Uint32List _compress(
  Uint32List cv,
  Uint32List block,
  int counter,
  int blockLen,
  int flags,
) {
  final s = Uint32List(16);
  for (var i = 0; i < 8; i++) {
    s[i] = cv[i];
  }
  for (var i = 0; i < 4; i++) {
    s[8 + i] = _iv[i];
  }
  // Split without 64-bit shifts so the JavaScript build agrees.
  s[12] = counter % 0x100000000;
  s[13] = counter ~/ 0x100000000;
  s[14] = blockLen;
  s[15] = flags;
  var m = Uint32List.fromList(block);
  for (var round = 0; round < 7; round++) {
    _g(s, 0, 4, 8, 12, m[0], m[1]);
    _g(s, 1, 5, 9, 13, m[2], m[3]);
    _g(s, 2, 6, 10, 14, m[4], m[5]);
    _g(s, 3, 7, 11, 15, m[6], m[7]);
    _g(s, 0, 5, 10, 15, m[8], m[9]);
    _g(s, 1, 6, 11, 12, m[10], m[11]);
    _g(s, 2, 7, 8, 13, m[12], m[13]);
    _g(s, 3, 4, 9, 14, m[14], m[15]);
    if (round < 6) {
      final next = Uint32List(16);
      for (var i = 0; i < 16; i++) {
        next[i] = m[_permutation[i]];
      }
      m = next;
    }
  }
  for (var i = 0; i < 8; i++) {
    s[i] ^= s[i + 8];
    s[i + 8] ^= cv[i];
  }
  return s;
}

Uint32List _blockWords(List<int> input, int offset, int length) {
  final words = Uint32List(16);
  for (var i = 0; i < length; i++) {
    words[i >> 2] |= (input[offset + i] & 0xff) << (8 * (i & 3));
  }
  return words;
}

/// A pending compression whose flags may still gain ROOT.
class _Output {
  final Uint32List cv;
  final Uint32List block;
  final int counter;
  final int blockLen;
  final int flags;
  _Output(this.cv, this.block, this.counter, this.blockLen, this.flags);

  Uint32List chainingValue() => Uint32List.fromList(
    Uint32List.sublistView(
      _compress(cv, block, counter, blockLen, flags),
      0,
      8,
    ),
  );

  Uint8List rootBytes() {
    final words = _compress(cv, block, 0, blockLen, flags | _root);
    final out = Uint8List(32);
    for (var i = 0; i < 32; i++) {
      out[i] = (words[i >> 2] >>> (8 * (i & 3))) & 0xff;
    }
    return out;
  }
}

_Output _chunkOutput(List<int> input, int offset, int length, int counter) {
  var cv = Uint32List.fromList(_iv);
  final blocks = length == 0 ? 1 : (length + _blockLen - 1) ~/ _blockLen;
  for (var b = 0; ; b++) {
    final remaining = length - b * _blockLen;
    final len = remaining < _blockLen ? remaining : _blockLen;
    final flags = b == 0 ? _chunkStart : 0;
    final words = _blockWords(input, offset + b * _blockLen, len);
    if (b == blocks - 1) {
      return _Output(cv, words, counter, len, flags | _chunkEnd);
    }
    cv = Uint32List.fromList(
      Uint32List.sublistView(
        _compress(cv, words, counter, _blockLen, flags),
        0,
        8,
      ),
    );
  }
}

_Output _parentOutput(Uint32List left, Uint32List right) {
  final block = Uint32List(16)
    ..setRange(0, 8, left)
    ..setRange(8, 16, right);
  return _Output(Uint32List.fromList(_iv), block, 0, _blockLen, _parent);
}

/// Unkeyed BLAKE3 of [input] with a 32-byte output.
Uint8List blake3(List<int> input) {
  final chunks = input.isEmpty
      ? 1
      : (input.length + _chunkLen - 1) ~/ _chunkLen;
  final stack = <Uint32List>[];
  for (var c = 0; c < chunks - 1; c++) {
    var cv = _chunkOutput(input, c * _chunkLen, _chunkLen, c).chainingValue();
    var total = c + 1;
    while (total & 1 == 0) {
      cv = _parentOutput(stack.removeLast(), cv).chainingValue();
      total >>= 1;
    }
    stack.add(cv);
  }
  final lastOffset = (chunks - 1) * _chunkLen;
  var output = _chunkOutput(
    input,
    lastOffset,
    input.length - lastOffset,
    chunks - 1,
  );
  while (stack.isNotEmpty) {
    output = _parentOutput(stack.removeLast(), output.chainingValue());
  }
  return output.rootBytes();
}
