import 'dart:convert';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';
import 'package:vase/features/passwords/password_rules.dart';

const String passwordDerivationDomain = 'lotus-deterministic-password/v1';

Uint8List _uint32Be(int value) {
  final out = Uint8List(4);
  ByteData.sublistView(out).setUint32(0, value & 0xffffffff, Endian.big);
  return out;
}

Uint8List _encodeLengthPrefixed(List<Uint8List> parts) {
  var total = 0;
  for (final p in parts) {
    total += 4 + p.length;
  }
  final out = Uint8List(total);
  final bd = ByteData.sublistView(out);
  var offset = 0;
  for (final p in parts) {
    bd.setUint32(offset, p.length, Endian.big);
    offset += 4;
    out.setRange(offset, offset + p.length, p);
    offset += p.length;
  }
  return out;
}

class _DeterministicByteStream {
  _DeterministicByteStream(Uint8List siteKey) : _hmacKey = KeyParameter(siteKey);

  final KeyParameter _hmacKey;
  int _blockIndex = 0;
  Uint8List _buffer = Uint8List(0);
  int _offset = 0;

  void _refill() {
    final hmac = HMac(SHA256Digest(), 64)..init(_hmacKey);
    _buffer = hmac.process(_uint32Be(_blockIndex));
    _blockIndex += 1;
    _offset = 0;
  }

  int nextByte() {
    if (_offset >= _buffer.length) {
      _refill();
    }
    return _buffer[_offset++];
  }

  int nextUint16() {
    final hi = nextByte();
    final lo = nextByte();
    return (hi << 8) | lo;
  }

  /// Unbiased uniform integer in `[0, max)` via rejection sampling.
  int sampleIndex(int max) {
    if (max < 1 || max > 65536) {
      throw ArgumentError.value(max, 'max', 'must be within [1, 65536]');
    }
    if (max == 1) return 0;
    if (max <= 256) {
      final limit = (256 ~/ max) * max;
      while (true) {
        final v = nextByte();
        if (v < limit) return v % max;
      }
    }
    final limit = (65536 ~/ max) * max;
    while (true) {
      final v = nextUint16();
      if (v < limit) return v % max;
    }
  }
}

List<String> _dedupeSortedChars(String chars, Set<String> disallowed) {
  final unique = <String>{};
  for (var i = 0; i < chars.length; i++) {
    final ch = chars[i];
    if (!disallowed.contains(ch)) unique.add(ch);
  }
  final list = unique.toList()..sort();
  return list;
}

bool _violatesMaxConsecutive(List<String> chars, int maxConsecutive) {
  if (maxConsecutive < 1) return true;
  var run = 1;
  for (var i = 1; i < chars.length; i++) {
    if (chars[i] == chars[i - 1]) {
      run += 1;
      if (run > maxConsecutive) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

int _resolveTargetLength(PasswordRules rules) {
  final minLength = rules.minLength ?? 1;
  final maxLength = rules.maxLength ?? 128;
  if (minLength < 1 || maxLength < minLength) {
    throw ArgumentError('Invalid minLength/maxLength bounds');
  }
  if (rules.length != null) {
    if (rules.length! < minLength || rules.length! > maxLength) {
      throw ArgumentError(
        'length (${rules.length}) must be within [$minLength, $maxLength]',
      );
    }
    return rules.length!;
  }
  const preferred = 20;
  if (preferred < minLength) return minLength;
  if (preferred > maxLength) return maxLength;
  return preferred;
}

String _generateCharacterPassword(
  _DeterministicByteStream stream,
  PasswordRules rules,
) {
  final targetLength = _resolveTargetLength(rules);
  final disallowedStr = rules.disallowed ?? '';
  final disallowedSet = <String>{
    for (var i = 0; i < disallowedStr.length; i++) disallowedStr[i],
  };
  final allowedClasses =
      (rules.allowed != null && rules.allowed!.isNotEmpty)
          ? rules.allowed!
          : const <String>['upper', 'lower', 'digit', 'special'];

  final allowedPool = _dedupeSortedChars(
    allowedClasses.map(expandCharClass).join(),
    disallowedSet,
  );
  if (allowedPool.isEmpty) {
    throw StateError('Password rules leave zero allowed characters');
  }
  final allowedSet = allowedPool.toSet();

  final requiredPools = <List<String>>[];
  for (final spec in rules.required ?? const <String>[]) {
    final pool = _dedupeSortedChars(expandCharClass(spec), disallowedSet)
        .where(allowedSet.contains)
        .toList();
    if (pool.isEmpty) {
      throw StateError('Required character class "$spec" has no allowed characters');
    }
    requiredPools.add(pool);
  }
  if (requiredPools.length > targetLength) {
    throw StateError('Password length smaller than required character classes');
  }

  final maxConsecutive = rules.maxConsecutive;
  if (maxConsecutive != null) {
    if (maxConsecutive < 1) {
      throw ArgumentError('maxConsecutive must be >= 1');
    }
    if (allowedPool.length == 1 && targetLength > maxConsecutive) {
      throw StateError('Cannot satisfy maxConsecutive with one allowed char');
    }
  }

  for (var attempt = 0; attempt < 256; attempt++) {
    final chars = <String>[];
    for (final pool in requiredPools) {
      chars.add(pool[stream.sampleIndex(pool.length)]);
    }
    while (chars.length < targetLength) {
      chars.add(allowedPool[stream.sampleIndex(allowedPool.length)]);
    }
    for (var i = chars.length - 1; i > 0; i--) {
      final j = stream.sampleIndex(i + 1);
      final tmp = chars[i];
      chars[i] = chars[j];
      chars[j] = tmp;
    }
    if (maxConsecutive == null ||
        !_violatesMaxConsecutive(chars, maxConsecutive)) {
      return chars.join();
    }
  }
  throw StateError('Failed to satisfy password constraints within retry budget');
}

String _generatePassphrase(
  _DeterministicByteStream stream,
  PasswordRules rules,
) {
  final wordCount = rules.wordCount ?? 5;
  if (wordCount < 1 || wordCount > 32) {
    throw ArgumentError('wordCount must be within [1, 32]');
  }
  final separator = rules.separator ?? '-';
  final capitalize = rules.capitalize == true;
  final includeDigit = rules.includeDigit == true;

  final words = <String>[];
  for (var i = 0; i < wordCount; i++) {
    final raw = passphraseWordlist[stream.sampleIndex(passphraseWordlist.length)];
    words.add(capitalize ? raw[0].toUpperCase() + raw.substring(1) : raw);
  }
  if (includeDigit) {
    final wordIdx = stream.sampleIndex(words.length);
    final digit = stream.sampleIndex(10);
    words[wordIdx] = '${words[wordIdx]}$digit';
  }
  return words.join(separator);
}

/// Derives a deterministic site password from [masterSeed] using domain-separated
/// HKDF-SHA256 (`lotus-deterministic-password/v1`) over `(origin, username, counter)`,
/// byte-for-byte compatible with `@lotus/passwords`.
String deriveSitePassword({
  required Uint8List masterSeed,
  required String origin,
  required String username,
  int counter = 1,
  PasswordRules? rules,
}) {
  if (masterSeed.length < 16) {
    throw ArgumentError('masterSeed must be at least 16 bytes');
  }
  if (counter < 1 || counter > 0xffffffff) {
    throw ArgumentError('counter must be a positive 32-bit integer');
  }
  final canonicalOrigin = normalizeOrigin(origin);
  final trimmedUser = username.trim();

  final salt = Uint8List.fromList(utf8.encode(passwordDerivationDomain));
  final info = _encodeLengthPrefixed(<Uint8List>[
    Uint8List.fromList(utf8.encode(canonicalOrigin)),
    Uint8List.fromList(utf8.encode(trimmedUser)),
    _uint32Be(counter),
  ]);

  final hkdf = HKDFKeyDerivator(SHA256Digest())
    ..init(HkdfParameters(masterSeed, 32, salt, info));
  final siteKey = Uint8List(32);
  hkdf.deriveKey(null, 0, siteKey, 0);

  final stream = _DeterministicByteStream(siteKey);
  final effectiveRules = rules ?? getDefaultSiteRules(canonicalOrigin);
  if (effectiveRules.mode == 'passphrase') {
    return _generatePassphrase(stream, effectiveRules);
  }
  return _generateCharacterPassword(stream, effectiveRules);
}
