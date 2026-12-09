// Lotus Recovery Code (LRC-1) codec and GF(32) threshold recovery-share engine in Dart,
// matching `sdk/typescript/recovery-code/` and `wallets/vase-web/src/recovery-code.js`.

import 'dart:math';
import 'dart:typed_data';

const String recoveryCodeCharset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const String recoveryCodeSecretIndex = 's';
const String vaseRecoveryIdentifier = 'vase';

const int _regularChecksumLength = 13;
const int _longChecksumLength = 15;
const int _maxStringLength = 127;

const Set<int> _supportedSecretBytes = <int>{16, 20, 24, 28, 32, 64};
const Set<int> _supportedPayloadGroups = <int>{26, 32, 39, 45, 52, 103};
const Set<int> _supportedEncodedLengths = <int>{48, 54, 61, 67, 74, 127};

final BigInt _polymodInitial = BigInt.parse('23181b3', radix: 16);
final BigInt _polymodResidue = BigInt.parse('10ce0795c2fd1e62a', radix: 16);
final BigInt _polymodMask = BigInt.parse('0fffffffffffffff', radix: 16);
final List<BigInt> _generators = <BigInt>[
  BigInt.parse('19dc500ce73fde210', radix: 16),
  BigInt.parse('1bfae00def77fe529', radix: 16),
  BigInt.parse('1fbd920fffe7bee52', radix: 16),
  BigInt.parse('1739640bdeee3fdad', radix: 16),
  BigInt.parse('07729a039cfc75f5a', radix: 16),
];

final BigInt _longPolymodResidue = BigInt.parse('43381e570bf4798ab26', radix: 16);
final BigInt _longPolymodMask = BigInt.parse('3fffffffffffffffff', radix: 16);
final List<BigInt> _longGenerators = <BigInt>[
  BigInt.parse('3d59d273535ea62d897', radix: 16),
  BigInt.parse('7a9becb6361c6c51507', radix: 16),
  BigInt.parse('543f9b7e6c38d8a2a0e', radix: 16),
  BigInt.parse('0c577eaeccf1990d13c', radix: 16),
  BigInt.parse('1887f74f8dc71b10651', radix: 16),
];

final List<String> recoveryCodeShareIndices = <String>[
  for (var i = 0; i < recoveryCodeCharset.length; i++)
    if (recoveryCodeCharset[i] != recoveryCodeSecretIndex) recoveryCodeCharset[i],
];

class RecoveryCodeFormatException extends FormatException {
  const RecoveryCodeFormatException(this.code, super.message);
  final String code;
}

class RecoveryShare {
  const RecoveryShare({
    required this.threshold,
    required this.identifier,
    required this.index,
    required this.payload,
    this.seed,
  });

  final int threshold;
  final String identifier;
  final String index;
  final Uint8List payload;
  final Uint8List? seed;
}

int _valueOf(String ch) => recoveryCodeCharset.indexOf(ch);

bool _validIdentifier(String id) {
  if (id.length != 4) return false;
  for (var i = 0; i < 4; i++) {
    if (_valueOf(id[i]) < 0) return false;
  }
  return true;
}

bool _validIndex(String idx) => idx.length == 1 && _valueOf(idx) >= 0;

int? _parseThreshold(String ch) {
  if (ch == '0') return 0;
  final parsed = int.tryParse(ch);
  if (parsed == null || parsed < 2 || parsed > 9) return null;
  return parsed;
}

BigInt _polymod(List<int> values) {
  var chk = _polymodInitial;
  for (final v in values) {
    final top = chk >> 60;
    chk = ((chk & _polymodMask) << 5) ^ BigInt.from(v);
    for (var i = 0; i < _generators.length; i++) {
      if (((top >> i) & BigInt.one) != BigInt.zero) {
        chk ^= _generators[i];
      }
    }
  }
  return chk;
}

BigInt _longPolymod(List<int> values) {
  var chk = _polymodInitial;
  for (final v in values) {
    final top = chk >> 70;
    chk = ((chk & _longPolymodMask) << 5) ^ BigInt.from(v);
    for (var i = 0; i < _longGenerators.length; i++) {
      if (((top >> i) & BigInt.one) != BigInt.zero) {
        chk ^= _longGenerators[i];
      }
    }
  }
  return chk;
}

List<int> _computeChecksum(List<int> values) {
  final isRegular = values.length + _regularChecksumLength + 5 <= 93;
  if (isRegular) {
    final residue =
        _polymod(<int>[...values, ...List<int>.filled(_regularChecksumLength, 0)]) ^
            _polymodResidue;
    return List<int>.generate(
      _regularChecksumLength,
      (i) => ((residue >> (5 * (_regularChecksumLength - 1 - i))) & BigInt.from(31))
          .toInt(),
    );
  }
  final residue =
      _longPolymod(<int>[...values, ...List<int>.filled(_longChecksumLength, 0)]) ^
          _longPolymodResidue;
  return List<int>.generate(
    _longChecksumLength,
    (i) => ((residue >> (5 * (_longChecksumLength - 1 - i))) & BigInt.from(31))
        .toInt(),
  );
}

int? _checksumLengthForEncodedLength(int length) {
  final expanded = length + 2;
  if (expanded <= 93) return _regularChecksumLength;
  if (expanded >= 96 && expanded <= 1023) return _longChecksumLength;
  return null;
}

bool _validChecksum(List<int> values, int checksumLength) {
  return checksumLength == _regularChecksumLength
      ? _polymod(values) == _polymodResidue
      : _longPolymod(values) == _longPolymodResidue;
}

List<int> _bytesToGroups(Uint8List bytes) {
  final groups = <int>[];
  var acc = 0;
  var bits = 0;
  for (final b in bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      groups.add((acc >> bits) & 31);
      acc &= (1 << bits) - 1;
    }
  }
  if (bits > 0) {
    groups.add((acc << (5 - bits)) & 31);
  }
  return groups;
}

Uint8List _groupsToBytes(List<int> groups) {
  final out = <int>[];
  var acc = 0;
  var bits = 0;
  for (final g in groups) {
    acc = (acc << 5) | g;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      out.add((acc >> bits) & 0xff);
      acc &= (1 << bits) - 1;
    }
  }
  if (!_supportedSecretBytes.contains(out.length)) {
    throw const RecoveryCodeFormatException(
      'unsupported-length',
      'Unsupported Recovery Code secret length',
    );
  }
  return Uint8List.fromList(out);
}

// GF(32) arithmetic reduced by x^5 + x^3 + 1.
int _gfMul(int left, int right) {
  var a = left;
  var b = right;
  var result = 0;
  for (var bit = 0; bit < 5; bit++) {
    if ((b & 1) != 0) result ^= a;
    b >>= 1;
    a <<= 1;
    if ((a & 0x20) != 0) a ^= 0x29;
  }
  return result & 31;
}

int _gfInv(int value) {
  if (value == 0) throw ArgumentError('zero has no inverse in GF(32)');
  var result = 1;
  for (var exp = 0; exp < 30; exp++) {
    result = _gfMul(result, value);
  }
  return result;
}

int _gfEval(List<int> coeffs, int x) {
  var result = 0;
  for (var i = coeffs.length - 1; i >= 0; i--) {
    result = _gfMul(result, x) ^ coeffs[i];
  }
  return result;
}

int _gfInterpolateAt(List<({int x, int y})> points, int target) {
  var out = 0;
  for (var cur = 0; cur < points.length; cur++) {
    var num = 1;
    var den = 1;
    for (var other = 0; other < points.length; other++) {
      if (other == cur) continue;
      num = _gfMul(num, target ^ points[other].x);
      den = _gfMul(den, points[cur].x ^ points[other].x);
    }
    out ^= _gfMul(points[cur].y, _gfMul(num, _gfInv(den)));
  }
  return out;
}

String _encodeGroups(
  int threshold,
  String identifier,
  String index,
  List<int> payload,
) {
  final prefix = '$threshold$identifier$index';
  final values = <int>[
    for (var i = 0; i < prefix.length; i++) _valueOf(prefix[i]),
    ...payload,
  ];
  final check = _computeChecksum(values);
  final sb = StringBuffer('ms1');
  for (final v in values) {
    sb.write(recoveryCodeCharset[v]);
  }
  for (final v in check) {
    sb.write(recoveryCodeCharset[v]);
  }
  final encoded = sb.toString();
  if (encoded.length > _maxStringLength) {
    throw const RecoveryCodeFormatException(
      'unsupported-length',
      'Encoded Recovery Code string exceeds maximum length',
    );
  }
  return encoded;
}

/// Encodes a Lotus Recovery Code (LRC-1) secret (16, 20, 24, 28, 32, or 64 bytes) at index `s`.
String encodeRecoveryCode({
  required int threshold,
  required String identifier,
  String index = recoveryCodeSecretIndex,
  required Uint8List secret,
}) {
  if (!_supportedSecretBytes.contains(secret.length)) {
    throw const RecoveryCodeFormatException(
      'unsupported-length',
      'Secret must be 16, 20, 24, 28, 32, or 64 bytes',
    );
  }
  if (_parseThreshold('$threshold') != threshold) {
    throw const RecoveryCodeFormatException(
      'invalid-threshold',
      'Threshold must be 0 or 2..9',
    );
  }
  if (!_validIdentifier(identifier)) {
    throw const RecoveryCodeFormatException(
      'invalid-identifier',
      'Identifier must be 4 valid Bech32 characters',
    );
  }
  if (index != recoveryCodeSecretIndex) {
    throw const RecoveryCodeFormatException(
      'invalid-index',
      'Raw secret encoding requires share index "s"',
    );
  }
  final groups = _bytesToGroups(secret);
  return _encodeGroups(threshold, identifier, index, groups);
}

/// Validates a Lotus Recovery Code (LRC-1) regular (13-char) or long (15-char) checksum.
bool validateRecoveryCodeChecksum(String text) {
  final checksumLength = _checksumLengthForEncodedLength(text.length);
  if (checksumLength == null) return false;
  if (text != text.toLowerCase() && text != text.toUpperCase()) return false;
  final canonical = text.toLowerCase();
  if (!canonical.startsWith('ms1')) return false;
  final data = canonical.substring(3);
  final values = <int>[];
  for (var i = 0; i < data.length; i++) {
    final v = _valueOf(data[i]);
    if (v < 0) return false;
    values.add(v);
  }
  return values.length >= checksumLength &&
      _validChecksum(values, checksumLength);
}

/// Strictly decodes one uniformly-cased pinned Lotus Recovery Code (LRC-1) string.
RecoveryShare decodeRecoveryCode(String text) {
  final checksumLength = _checksumLengthForEncodedLength(text.length);
  if (checksumLength == null ||
      text.length > _maxStringLength ||
      !_supportedEncodedLengths.contains(text.length)) {
    throw const RecoveryCodeFormatException(
      'unsupported-length',
      'Unsupported Recovery Code string length',
    );
  }
  if (text != text.toLowerCase() && text != text.toUpperCase()) {
    throw const RecoveryCodeFormatException(
      'bad-format',
      'Mixed-case Recovery Code string is invalid',
    );
  }
  final canonical = text.toLowerCase();
  if (!canonical.startsWith('ms1')) {
    throw const RecoveryCodeFormatException(
      'bad-format',
      'Recovery Code string must start with "ms1"',
    );
  }
  final data = canonical.substring(3);
  if (data.length < 6 + checksumLength) {
    throw const RecoveryCodeFormatException('bad-format', 'Recovery Code string too short');
  }
  final values = <int>[];
  for (var i = 0; i < data.length; i++) {
    final v = _valueOf(data[i]);
    if (v < 0) {
      throw const RecoveryCodeFormatException(
        'bad-format',
        'Invalid character in Recovery Code string',
      );
    }
    values.add(v);
  }
  if (!_validChecksum(values, checksumLength)) {
    throw const RecoveryCodeFormatException(
      'bad-checksum',
      'Invalid Lotus Recovery Code (LRC-1) checksum',
    );
  }
  final threshold = _parseThreshold(data[0]);
  if (threshold == null) {
    throw const RecoveryCodeFormatException(
      'invalid-threshold',
      'Invalid threshold digit',
    );
  }
  final identifier = data.substring(1, 5);
  if (!_validIdentifier(identifier)) {
    throw const RecoveryCodeFormatException(
      'invalid-identifier',
      'Invalid identifier',
    );
  }
  final index = data[5];
  if (!_validIndex(index) || (threshold == 0 && index != recoveryCodeSecretIndex)) {
    throw const RecoveryCodeFormatException('invalid-index', 'Invalid share index');
  }
  final payload = values.sublist(6, values.length - checksumLength);
  if (!_supportedPayloadGroups.contains(payload.length)) {
    throw const RecoveryCodeFormatException(
      'unsupported-length',
      'Unsupported payload group count',
    );
  }
  final seed = index == recoveryCodeSecretIndex ? _groupsToBytes(payload) : null;
  return RecoveryShare(
    threshold: threshold,
    identifier: identifier,
    index: index,
    payload: Uint8List.fromList(payload),
    seed: seed,
  );
}

Uint8List _defaultRandomBytes(int length) {
  final rng = Random.secure();
  return Uint8List.fromList(List<int>.generate(length, (_) => rng.nextInt(256)));
}

/// Splits [secret] into Lotus Recovery Shares (LRC-1) (`2 <= threshold <= 9`).
List<String> splitRecoveryShares({
  required int threshold,
  required String identifier,
  required List<String> indices,
  required Uint8List secret,
  Uint8List Function(int length)? randomBytes,
}) {
  if (!_supportedSecretBytes.contains(secret.length)) {
    throw const RecoveryCodeFormatException(
      'unsupported-length',
      'Secret must be 16, 20, 24, 28, 32, or 64 bytes',
    );
  }
  if (threshold < 2 || threshold > 9) {
    throw const RecoveryCodeFormatException(
      'invalid-threshold',
      'Recovery share threshold must be between 2 and 9',
    );
  }
  if (!_validIdentifier(identifier)) {
    throw const RecoveryCodeFormatException(
      'invalid-identifier',
      'Identifier must be 4 valid Bech32 characters',
    );
  }
  if (indices.length < threshold || indices.length > 31) {
    throw const RecoveryCodeFormatException(
      'insufficient-shares',
      'Need at least threshold shares (max 31)',
    );
  }
  final seen = <String>{};
  for (final idx in indices) {
    if (!_validIndex(idx) || idx == recoveryCodeSecretIndex) {
      throw const RecoveryCodeFormatException('invalid-index', 'Invalid share index');
    }
    if (!seen.add(idx)) {
      throw const RecoveryCodeFormatException('duplicate-share', 'Duplicate share index');
    }
  }

  final secretGroups = _bytesToGroups(secret);
  final randomLen = secretGroups.length * (threshold - 1);
  final rng = randomBytes ?? _defaultRandomBytes;
  final random = rng(randomLen);
  if (random.length != randomLen) {
    throw const RecoveryCodeFormatException('rng-failed', 'Unexpected random byte count');
  }

  final secretX = _valueOf(recoveryCodeSecretIndex);
  final shareGroups = List<List<int>>.generate(
    indices.length,
    (_) => List<int>.filled(secretGroups.length, 0),
  );

  for (var col = 0; col < secretGroups.length; col++) {
    final coeffs = <int>[secretGroups[col]];
    for (var deg = 1; deg < threshold; deg++) {
      coeffs.add(random[col * (threshold - 1) + deg - 1] & 31);
    }
    for (var s = 0; s < indices.length; s++) {
      final x = _valueOf(indices[s]) ^ secretX;
      shareGroups[s][col] = _gfEval(coeffs, x);
    }
  }

  return <String>[
    for (var s = 0; s < indices.length; s++)
      _encodeGroups(threshold, identifier, indices[s], shareGroups[s]),
  ];
}

/// Recovers seed bytes from exactly `k` consistent Lotus Recovery Code (LRC-1) Recovery Shares.
({Uint8List secret, Uint8List payloadSymbols}) recoverRecoverySharesExact(
  List<String> encodedShares,
) {
  if (encodedShares.isEmpty || encodedShares.length > 31) {
    throw const RecoveryCodeFormatException(
      'insufficient-shares',
      'Invalid share count',
    );
  }
  final parsed = <RecoveryShare>[
    for (final s in encodedShares) decodeRecoveryCode(s),
  ];
  final first = parsed.first;
  if (first.threshold == 0) {
    throw const RecoveryCodeFormatException(
      'invalid-threshold',
      'Cannot interpolate threshold-0 shares',
    );
  }
  if (parsed.length != first.threshold) {
    throw RecoveryCodeFormatException(
      'wrong-share-count',
      'Expected exactly ${first.threshold} shares, got ${parsed.length}',
    );
  }
  final seen = <String>{};
  for (final share in parsed) {
    if (share.index == recoveryCodeSecretIndex) {
      throw const RecoveryCodeFormatException('invalid-index', 'Unexpected secret index');
    }
    if (!seen.add(share.index)) {
      throw const RecoveryCodeFormatException('duplicate-share', 'Duplicate share index');
    }
    if (share.threshold != first.threshold ||
        share.identifier != first.identifier ||
        share.payload.length != first.payload.length) {
      throw const RecoveryCodeFormatException(
        'inconsistent-share',
        'Shares do not belong to the same backup group',
      );
    }
  }

  final len = first.payload.length;
  final target = _valueOf(recoveryCodeSecretIndex);
  final secretGroups = List<int>.filled(len, 0);
  for (var col = 0; col < len; col++) {
    final pts = <({int x, int y})>[
      for (final share in parsed) (x: _valueOf(share.index), y: share.payload[col]),
    ];
    secretGroups[col] = _gfInterpolateAt(pts, target);
  }
  return (
    secret: _groupsToBytes(secretGroups),
    payloadSymbols: Uint8List.fromList(secretGroups),
  );
}

/// Recovers only the secret bytes from `k` consistent Lotus Recovery Code (LRC-1) shares.
Uint8List recoverRecoveryShares(List<String> encodedShares) =>
    recoverRecoverySharesExact(encodedShares).secret;

Uint8List _hexToBytes32(String hex) {
  if (!RegExp(r'^[0-9a-f]{64}$').hasMatch(hex)) {
    throw const RecoveryCodeFormatException('bad-format', 'Invalid 32-byte hex');
  }
  return Uint8List.fromList(<int>[
    for (var i = 0; i < 64; i += 2) int.parse(hex.substring(i, i + 2), radix: 16),
  ]);
}

String _bytesToHex(Uint8List bytes) =>
    bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();

/// Encodes a network-bound Vase Recovery Code (`ms10vase...`, 64-byte payload =
/// `seed32 || checkpoint32`), matching `wallets/vase-web/src/recovery-code.js`.
String encodeVaseRecoveryCode(Uint8List seed32, String checkpointHex) {
  if (seed32.length != 32) {
    throw const RecoveryCodeFormatException('unsupported-length', 'Seed must be 32 bytes');
  }
  final payload = Uint8List(64)
    ..setRange(0, 32, seed32)
    ..setRange(32, 64, _hexToBytes32(checkpointHex));
  return encodeRecoveryCode(
    threshold: 0,
    identifier: vaseRecoveryIdentifier,
    index: recoveryCodeSecretIndex,
    secret: payload,
  );
}

/// Encodes network-bound Vase Recovery Shares matching `recovery-code.js`.
List<String> encodeVaseRecoveryShares(
  Uint8List seed32,
  String checkpointHex, {
  required int threshold,
  required int count,
  String? identifier,
  Uint8List Function(int length)? randomBytes,
}) {
  if (seed32.length != 32) {
    throw const RecoveryCodeFormatException('unsupported-length', 'Seed must be 32 bytes');
  }
  final payload = Uint8List(64)
    ..setRange(0, 32, seed32)
    ..setRange(32, 64, _hexToBytes32(checkpointHex));
  final rng = randomBytes ?? _defaultRandomBytes;
  final groupId = identifier ??
      String.fromCharCodes(
        rng(4).map((b) => recoveryCodeCharset.codeUnitAt(b & 31)),
      );
  return splitRecoveryShares(
    threshold: threshold,
    identifier: groupId,
    indices: recoveryCodeShareIndices.sublist(0, count),
    secret: payload,
    randomBytes: rng,
  );
}

/// Decodes either a single `ms10vase...` Vase Recovery Code or `k` Recovery Shares,
/// verifying the embedded 32-byte network checkpoint.
Uint8List decodeVaseRecoveryCode(String text, String checkpointHex) {
  final codes = text.trim().split(RegExp(r'\s+')).where((s) => s.isNotEmpty).toList();
  if (codes.isEmpty || codes.length > 9) {
    throw const RecoveryCodeFormatException('bad-format', 'Invalid recovery code input');
  }
  Uint8List payload;
  if (codes.length == 1) {
    final decoded = decodeRecoveryCode(codes.first);
    if (decoded.threshold != 0 ||
        decoded.identifier != vaseRecoveryIdentifier ||
        decoded.index != recoveryCodeSecretIndex ||
        decoded.seed == null) {
      throw const RecoveryCodeFormatException('bad-format', 'Invalid Vase recovery code');
    }
    payload = decoded.seed!;
  } else {
    payload = recoverRecoveryShares(codes);
  }
  if (payload.length != 64) {
    throw const RecoveryCodeFormatException('unsupported-length', 'Invalid payload length');
  }
  if (_bytesToHex(Uint8List.sublistView(payload, 32, 64)) != checkpointHex) {
    throw const RecoveryCodeFormatException(
      'wrong-network',
      'This code belongs to a different Lotus network.',
    );
  }
  return Uint8List.fromList(payload.sublist(0, 32));
}
