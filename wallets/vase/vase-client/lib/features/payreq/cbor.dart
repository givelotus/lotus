import 'dart:convert';
import 'dart:typed_data';

/// Minimal, zero-dependency RFC 8949 CBOR encoder and decoder.
///
/// Supports unsigned/negative integers, byte strings, UTF-8 text strings,
/// arrays, maps (including compact integer keys), booleans, and null.
/// Indefinite-length items and trailing garbage bytes are rejected.
Uint8List cborEncode(Object? value) {
  final out = BytesBuilder(copy: false);
  _encodeValue(out, value);
  return out.takeBytes();
}

/// Decodes a single RFC 8949 CBOR item from [bytes].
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
    _writeHead(out, 5, value.length);
    value.forEach((k, v) {
      _encodeValue(out, k);
      _encodeValue(out, v);
    });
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
    out.addByte(prefix | 27);
    final bd = ByteData(8)..setUint64(0, argument, Endian.big);
    out.add(bd.buffer.asUint8List());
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
    if (additional == 24) return _readByte();
    if (additional == 25) {
      final b = _readBytes(2);
      return (b[0] << 8) | b[1];
    }
    if (additional == 26) {
      final b = _readBytes(4);
      return (b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3];
    }
    if (additional == 27) {
      final b = _readBytes(8);
      final bd = ByteData.sublistView(b);
      final value = bd.getUint64(0, Endian.big);
      if (value < 0) {
        throw const FormatException('CBOR uint64 exceeds signed 64-bit range');
      }
      return value;
    }
    throw FormatException('Unsupported CBOR additional info: $additional');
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
        return _readUint(additional);
      case 1:
        return -1 - _readUint(additional);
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
        final map = <Object?, Object?>{};
        for (var i = 0; i < len; i++) {
          final k = readValue(depth: depth + 1);
          final v = readValue(depth: depth + 1);
          map[k] = v;
        }
        return map;
      case 7:
        if (additional == 20) return false;
        if (additional == 21) return true;
        if (additional == 22 || additional == 23) return null;
        if (additional == 26) {
          final b = _readBytes(4);
          return ByteData.sublistView(b).getFloat32(0, Endian.big);
        }
        if (additional == 27) {
          final b = _readBytes(8);
          return ByteData.sublistView(b).getFloat64(0, Endian.big);
        }
        throw FormatException('Unsupported CBOR simple/float value: $additional');
      default:
        throw FormatException('Unsupported CBOR major type: $major');
    }
  }
}
