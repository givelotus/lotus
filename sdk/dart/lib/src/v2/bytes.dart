/// Canonical byte codec for the Lotus V2 wire grammar (P01): fixed-width
/// little-endian integers and shortest CompactSize.
library;

import 'dart:typed_data';

/// Malformed or noncanonical V2 bytes.
class V2FormatException implements Exception {
  final String reason;
  const V2FormatException(this.reason);
  @override
  String toString() => 'V2FormatException: $reason';
}

final BigInt _u64Max = (BigInt.one << 64) - BigInt.one;

class V2Writer {
  final BytesBuilder _b = BytesBuilder(copy: false);

  int get length => _b.length;

  void u8(int v) => _uint(v, 1);
  void u16(int v) => _uint(v, 2);
  void u32(int v) => _uint(v, 4);

  void _uint(int v, int width) {
    // Literal bounds: `1 << 32` is 1 under dart2js's 32-bit shifts.
    final limit = switch (width) {
      1 => 0x100,
      2 => 0x10000,
      _ => 0x100000000,
    };
    if (v < 0 || v >= limit) {
      throw ArgumentError.value(v, 'value', 'u${8 * width} range');
    }
    final out = Uint8List(width);
    var x = v;
    for (var i = 0; i < width; i++) {
      out[i] = x % 256;
      x ~/= 256;
    }
    _b.add(out);
  }

  /// Unsigned 64-bit, exact on the web as well.
  void u64(BigInt v) => uintBig(v, 8);

  void uintBig(BigInt v, int width) {
    if (v.isNegative || v.bitLength > 8 * width) {
      throw ArgumentError.value(v, 'value', 'u${8 * width} range');
    }
    final out = Uint8List(width);
    var x = v;
    final mask = BigInt.from(255);
    for (var i = 0; i < width; i++) {
      out[i] = (x & mask).toInt();
      x >>= 8;
    }
    _b.add(out);
  }

  void compactSize(int n) {
    if (n < 0) throw ArgumentError.value(n, 'n', 'CompactSize range');
    if (n < 253) {
      u8(n);
    } else if (n <= 0xffff) {
      u8(253);
      u16(n);
    } else if (n <= 0xffffffff) {
      u8(254);
      u32(n);
    } else {
      u8(255);
      u64(BigInt.from(n));
    }
  }

  void raw(List<int> bytes) => _b.add(Uint8List.fromList(bytes));

  /// `Bytes(x)`: CompactSize length then the bytes.
  void bytes(List<int> bytes) {
    compactSize(bytes.length);
    raw(bytes);
  }

  void hash32(List<int> h) {
    if (h.length != 32) throw ArgumentError('h32 must be 32 bytes');
    raw(h);
  }

  Uint8List toBytes() => _b.toBytes();
}

class V2Reader {
  final Uint8List _data;
  int _offset = 0;
  V2Reader(this._data);

  int get offset => _offset;
  int get remaining => _data.length - _offset;
  bool get isDone => _offset == _data.length;

  Uint8List take(int n, [String what = 'bytes']) {
    if (n < 0 || n > remaining) throw V2FormatException('truncated $what');
    final out = Uint8List.sublistView(_data, _offset, _offset + n);
    _offset += n;
    return Uint8List.fromList(out);
  }

  int _uint(int width) {
    final b = take(width, 'u${8 * width}');
    var v = 0;
    for (var i = width - 1; i >= 0; i--) {
      v = v * 256 + b[i];
    }
    return v;
  }

  int u8() => _uint(1);
  int u16() => _uint(2);
  int u32() => _uint(4);

  BigInt u64() => uintBig(8);

  BigInt uintBig(int width) {
    final b = take(width, 'u${8 * width}');
    var v = BigInt.zero;
    for (var i = width - 1; i >= 0; i--) {
      v = (v << 8) | BigInt.from(b[i]);
    }
    return v;
  }

  /// Shortest CompactSize no larger than [max].
  int compactSize([int max = 0xffffffff]) {
    final first = u8();
    int value;
    if (first < 253) {
      value = first;
    } else if (first == 253) {
      value = u16();
      if (value < 253) {
        throw const V2FormatException('noncanonical CompactSize');
      }
    } else if (first == 254) {
      value = u32();
      if (value <= 0xffff) {
        throw const V2FormatException('noncanonical CompactSize');
      }
    } else {
      final big = u64();
      if (big <= BigInt.from(0xffffffff) || big > _u64Max) {
        throw const V2FormatException('noncanonical CompactSize');
      }
      throw const V2FormatException('CompactSize too large');
    }
    if (value > max) throw const V2FormatException('CompactSize above limit');
    return value;
  }

  Uint8List bytes([int max = 0xffffffff]) => take(compactSize(max));

  Uint8List hash32() => take(32, 'h32');
}
