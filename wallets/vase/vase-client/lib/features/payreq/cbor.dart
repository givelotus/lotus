import 'dart:convert';
import 'dart:typed_data';

final _maxExactInt = BigInt.from(0x1fffffffffffff);
final _maxUint32 = BigInt.from(0xffffffff);
final _maxWideArgument = (BigInt.one << 63) - BigInt.one;
final _byteMask = BigInt.from(0xff);

/// Restricted canonical deterministic RFC 8949 CBOR encoder and decoder aligned
/// with Rapture deterministic CBOR v1 (`common.cddl`).
///
/// Profile rules:
/// - Allowed values (`rapture-value`): unsigned ints (`uint`), negative ints
///   (`nint`), byte strings (`bstr`), UTF-8 text strings (`tstr`), arrays,
///   maps with **unsigned integer keys only** (`uint`), `false`, `true`, `null`.
/// - Map keys are encoded in strictly ascending numeric order (which matches
///   RFC 8949 deterministic bytewise key order for canonical `uint` keys).
/// - Shortest-length integer encoding is enforced on both encode and decode.
///   Integer values outside the exact JavaScript range decode as [BigInt].
/// - Floats, CBOR tags, `undefined`, indefinite-length items, duplicate/unsorted
///   map keys, non-uint map keys, and trailing bytes are rejected.
Uint8List cborEncode(Object? value) {
  final out = BytesBuilder(copy: false);
  _encodeValue(out, value);
  return out.takeBytes();
}

/// Decodes a single restricted canonical deterministic CBOR item from [bytes].
Object? cborDecode(Uint8List bytes) {
  if (bytes.isEmpty) {
    throw const FormatException('Empty CBOR payload');
  }
  final reader = _CborReader(bytes);
  final value = reader.readValue();
  if (reader.offset != bytes.length) {
    throw const FormatException('Trailing bytes after CBOR payload');
  }
  return value;
}

void _encodeValue(BytesBuilder out, Object? value) {
  if (value == null) {
    out.addByte(0xf6);
    return;
  }
  if (value is bool) {
    out.addByte(value ? 0xf5 : 0xf4);
    return;
  }
  if (value is int) {
    if (value >= 0) {
      _writeHead(out, 0, value);
    } else {
      _writeHead(out, 1, -1 - value);
    }
    return;
  }
  if (value is BigInt) {
    final majorType = value.isNegative ? 1 : 0;
    final argument = value.isNegative ? -BigInt.one - value : value;
    if (argument <= _maxUint32) {
      _writeHead(out, majorType, argument.toInt());
    } else {
      _writeWideHead(out, majorType, argument);
    }
    return;
  }
  if (value is Uint8List) {
    _writeHead(out, 2, value.length);
    out.add(value);
    return;
  }
  if (value is String) {
    final encoded = utf8.encode(value);
    _writeHead(out, 3, encoded.length);
    out.add(encoded);
    return;
  }
  if (value is List) {
    _writeHead(out, 4, value.length);
    for (final item in value) {
      _encodeValue(out, item);
    }
    return;
  }
  if (value is Map) {
    final entries = <MapEntry<int, Object?>>[];
    value.forEach((k, v) {
      if (k is! int || k < 0) {
        throw FormatException(
          'Rapture deterministic CBOR maps require unsigned integer keys, got: $k',
        );
      }
      entries.add(MapEntry<int, Object?>(k, v));
    });
    entries.sort((a, b) => a.key.compareTo(b.key));
    _writeHead(out, 5, entries.length);
    for (final entry in entries) {
      _writeHead(out, 0, entry.key);
      _encodeValue(out, entry.value);
    }
    return;
  }
  throw FormatException('Unsupported CBOR type: ${value.runtimeType}');
}

void _writeHead(BytesBuilder out, int majorType, int argument) {
  final prefix = majorType << 5;
  if (argument < 24) {
    out.addByte(prefix | argument);
  } else if (argument <= 0xff) {
    out.addByte(prefix | 24);
    out.addByte(argument);
  } else if (argument <= 0xffff) {
    out.addByte(prefix | 25);
    out.addByte((argument >> 8) & 0xff);
    out.addByte(argument & 0xff);
  } else if (argument <= 0xffffffff) {
    out.addByte(prefix | 26);
    out.addByte((argument >> 24) & 0xff);
    out.addByte((argument >> 16) & 0xff);
    out.addByte((argument >> 8) & 0xff);
    out.addByte(argument & 0xff);
  } else {
    _writeWideHead(out, majorType, BigInt.from(argument));
  }
}

void _writeWideHead(BytesBuilder out, int majorType, BigInt argument) {
  if (argument > _maxWideArgument) {
    throw const FormatException('CBOR uint64 exceeds signed 64-bit range');
  }
  out.addByte((majorType << 5) | 27);
  // Dart compiled to JavaScript does not support ByteData's Uint64 accessors.
  for (var shift = 56; shift >= 0; shift -= 8) {
    out.addByte(((argument >> shift) & _byteMask).toInt());
  }
}

class _CborReader {
  _CborReader(this.bytes);

  final Uint8List bytes;
  int offset = 0;

  int _readByte() {
    if (offset >= bytes.length) {
      throw const FormatException('Unexpected end of CBOR input');
    }
    return bytes[offset++];
  }

  Uint8List _readBytes(int length) {
    if (length < 0 || offset + length > bytes.length) {
      throw const FormatException('Truncated CBOR byte sequence');
    }
    final slice = Uint8List.fromList(bytes.sublist(offset, offset + length));
    offset += length;
    return slice;
  }

  int _readUint(int additional) {
    if (additional < 24) return additional;
    if (additional == 24) {
      final v = _readByte();
      if (v < 24) {
        throw const FormatException('Non-canonical CBOR uint8 encoding');
      }
      return v;
    }
    if (additional == 25) {
      final b = _readBytes(2);
      final v = (b[0] << 8) | b[1];
      if (v <= 0xff) {
        throw const FormatException('Non-canonical CBOR uint16 encoding');
      }
      return v;
    }
    if (additional == 26) {
      final b = _readBytes(4);
      final v = (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
      if (v <= 0xffff) {
        throw const FormatException('Non-canonical CBOR uint32 encoding');
      }
      return v;
    }
    if (additional == 27) {
      final v = _readWideUint();
      if (v > _maxExactInt) {
        throw const FormatException('CBOR collection length is out of range');
      }
      return v.toInt();
    }
    if (additional == 31) {
      throw const FormatException('Indefinite-length CBOR items are forbidden');
    }
    throw FormatException('Unsupported CBOR additional info: $additional');
  }

  BigInt _readWideUint() {
    final bytes = _readBytes(8);
    if ((bytes.first & 0x80) != 0) {
      throw const FormatException('CBOR uint64 exceeds signed 64-bit range');
    }
    final value = bytes.fold(
      BigInt.zero,
      (value, byte) => (value << 8) | BigInt.from(byte),
    );
    if (value <= _maxUint32) {
      throw const FormatException('Non-canonical CBOR uint64 encoding');
    }
    return value;
  }

  Object _readInteger(int additional, {required bool negative}) {
    if (additional != 27) {
      final value = _readUint(additional);
      return negative ? -1 - value : value;
    }
    final argument = _readWideUint();
    final value = negative ? -BigInt.one - argument : argument;
    return value.abs() <= _maxExactInt ? value.toInt() : value;
  }

  Object? readValue({int depth = 0}) {
    if (depth > 32) {
      throw const FormatException('CBOR nesting depth exceeded');
    }
    final initial = _readByte();
    final major = initial >> 5;
    final additional = initial & 0x1f;

    switch (major) {
      case 0:
        return _readInteger(additional, negative: false);
      case 1:
        return _readInteger(additional, negative: true);
      case 2:
        final len = _readUint(additional);
        return _readBytes(len);
      case 3:
        final len = _readUint(additional);
        return utf8.decode(_readBytes(len));
      case 4:
        final len = _readUint(additional);
        return List<Object?>.generate(
          len,
          (_) => readValue(depth: depth + 1),
          growable: false,
        );
      case 5:
        final len = _readUint(additional);
        final map = <int, Object?>{};
        int? previousKey;
        for (var i = 0; i < len; i++) {
          final rawKey = readValue(depth: depth + 1);
          final key = rawKey is BigInt ? rawKey.toInt() : rawKey;
          if (key is! int ||
              key < 0 ||
              (rawKey is BigInt && BigInt.from(key) != rawKey)) {
            throw const FormatException(
              'Rapture deterministic CBOR maps require exact unsigned integer keys',
            );
          }
          if (previousKey != null && key <= previousKey) {
            throw const FormatException(
              'CBOR map keys must be strictly ascending without duplicates',
            );
          }
          previousKey = key;
          map[key] = readValue(depth: depth + 1);
        }
        return map;
      case 6:
        throw const FormatException('CBOR tags are forbidden in Rapture profile');
      case 7:
        if (additional == 20) return false;
        if (additional == 21) return true;
        if (additional == 22) return null;
        throw FormatException(
          'Forbidden CBOR simple/float value in Rapture profile: $additional',
        );
      default:
        throw FormatException('Unsupported CBOR major type: $major');
    }
  }
}
