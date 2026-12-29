/// Lotus V2 `xpi1...` addresses (`docs/lotus/addresses.md`), matching the
/// daemon's `src/lotus_v2/address.cpp`.
///
/// Type 0 carries a 32-byte branch root. Type 1 carries BLAKE3 of a 32-byte
/// x-only BIP340 public key and stands for the fixed keyhash program
/// `DUP BLAKE3 PUSH32(keyhash) EQUALVERIFY CHECKSIG`. Type 1 is still a
/// candidate in the specification; the daemon at `phase6-legacy` accepts it.
library;

import 'dart:typed_data';

import 'blake3.dart';
import 'hash.dart';
import 'network.dart';

const _charset = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const _payloadSymbols = 52;
const _checksumSymbols = 8;
const _bodySymbols = 1 + _payloadSymbols + _checksumSymbols;

// 40-bit generator, split into high 8 and low 32 bits so the arithmetic is
// exact when compiled to JavaScript.
const List<int> _genHi = [0x98, 0x79, 0xf3, 0xae, 0x1e];
const List<int> _genLo = [
  0xf2bc8e61,
  0xb76d99e2,
  0x3e5fb3c4,
  0x2eabe2a8,
  0x4f43e470,
];

/// Returns the 40-bit polymod as `hi * 2^32 + lo`.
int _polymod(List<int> symbols) {
  var hi = 0; // bits 32..39
  var lo = 1; // bits 0..31
  for (final d in symbols) {
    final c0 = hi >> 3; // bits 35..39
    // c = ((c & 0x07ffffffff) << 5) ^ d
    final newHi = (((hi & 0x07) << 5) | (lo >>> 27)) & 0xff;
    final newLo = ((lo << 5) & 0xffffffff) ^ d;
    hi = newHi;
    lo = newLo & 0xffffffff;
    for (var i = 0; i < 5; i++) {
      if ((c0 >> i) & 1 == 1) {
        hi ^= _genHi[i];
        lo = (lo ^ _genLo[i]) & 0xffffffff;
      }
    }
  }
  return hi * 0x100000000 + lo;
}

enum V2AddressType {
  root(0),
  keyHash(1);

  const V2AddressType(this.selector);
  final int selector;
}

/// Decoding failure. [reason] is the daemon's exact error string, or
/// `wrong network` when the caller named the expected network.
class V2AddressException implements Exception {
  final String reason;
  const V2AddressException(this.reason);
  @override
  String toString() => 'V2AddressException: $reason';
}

/// BLAKE3 of the 32-byte x-only public key (type-1 payload).
Uint8List nativeKeyHash(List<int> xOnlyPublicKey) {
  if (xOnlyPublicKey.length != 32) {
    throw ArgumentError('x-only public key must be 32 bytes');
  }
  return blake3(xOnlyPublicKey);
}

/// The 37-byte type-1 program: `7a ba 20 <keyhash> 92 bb`.
Uint8List keyHashProgram(List<int> keyHash) {
  if (keyHash.length != 32) throw ArgumentError('keyhash must be 32 bytes');
  return Uint8List.fromList([0x7a, 0xba, 0x20, ...keyHash, 0x92, 0xbb]);
}

/// The 35-byte script of `HolderWallet<owner: PublicKey>`: `20 <x-only key> bc 4e`
/// (push the key, CHECKSIGVERIFY, 1). Sites pay a user's sign-in key with it.
Uint8List lotusHolderWalletProgram(List<int> xOnlyPublicKey) {
  if (xOnlyPublicKey.length != 32) {
    throw ArgumentError('xOnlyPublicKey must be 32 bytes');
  }
  return Uint8List.fromList([0x20, ...xOnlyPublicKey, 0xbc, 0x4e]);
}

class V2Address {
  final V2Network network;
  final V2AddressType type;

  /// The branch root (type 0) or key hash (type 1).
  final Uint8List payload;

  V2Address._(this.network, this.type, List<int> payload)
    : payload = Uint8List.fromList(payload) {
    if (payload.length != 32) throw ArgumentError('payload must be 32 bytes');
  }

  /// Type 0: an explicit branch root.
  factory V2Address.root(V2Network network, List<int> branchRoot) =>
      V2Address._(network, V2AddressType.root, branchRoot);

  /// Type 1 from an x-only BIP340 public key.
  factory V2Address.keyHash(V2Network network, List<int> xOnlyPublicKey) =>
      V2Address._(
        network,
        V2AddressType.keyHash,
        nativeKeyHash(xOnlyPublicKey),
      );

  /// Type 1 from an existing key hash.
  factory V2Address.fromKeyHash(V2Network network, List<int> keyHash) =>
      V2Address._(network, V2AddressType.keyHash, keyHash);

  /// The single branch root an output paying this address commits to.
  Uint8List get branchRoot => branchRootFor(LotusCommitmentDomain.reset);

  Uint8List branchRootFor(LotusCommitmentDomain commitments) =>
      type == V2AddressType.keyHash
      ? branchLeaf(keyHashProgram(payload), commitments: commitments)
      : Uint8List.fromList(payload);

  String encode() => _encode(network, type.selector, payload);

  /// QR form without parameters: `XPI:` and the uppercase address.
  String toQrString() => 'XPI:${encode().toUpperCase()}';

  @override
  String toString() => encode();

  @override
  bool operator ==(Object other) =>
      other is V2Address && other.encode() == encode();

  @override
  int get hashCode => encode().hashCode;

  /// Decodes in the specification's order. Never corrects errors. Callers
  /// strip whitespace and URI framing first.
  static V2Address decode(String text, {V2Network? network}) {
    final hasLower = text.contains(RegExp('[a-z]'));
    final hasUpper = text.contains(RegExp('[A-Z]'));
    if (hasLower && hasUpper) throw const V2AddressException('mixed case');
    final lower = text.replaceAllMapped(
      RegExp('[A-Z]'),
      (match) => match[0]!.toLowerCase(),
    );
    final sep = lower.lastIndexOf('1');
    final found = sep < 0 ? null : V2Network.fromHrp(lower.substring(0, sep));
    if (found == null) throw const V2AddressException('unknown prefix');
    if (network != null && found != network) {
      throw const V2AddressException('wrong network');
    }
    final bodyChars = lower.substring(sep + 1);
    if (bodyChars.length != _bodySymbols) {
      throw const V2AddressException('bad length');
    }
    final body = <int>[];
    for (final ch in bodyChars.split('')) {
      final v = _charset.indexOf(ch);
      if (v < 0) throw const V2AddressException('bad character');
      body.add(v);
    }
    if (_polymod(body) != found.checksumConstant) {
      throw const V2AddressException('bad checksum');
    }
    if (body[0] > 1) throw const V2AddressException('unknown version');
    if (body[_payloadSymbols] & 0x0f != 0) {
      throw const V2AddressException('nonzero padding');
    }
    final payload = Uint8List(32);
    for (var bit = 0; bit < 256; bit++) {
      final symbol = body[1 + bit ~/ 5];
      final value = (symbol >> (4 - bit % 5)) & 1;
      payload[bit ~/ 8] |= value << (7 - bit % 8);
    }
    return V2Address._(found, V2AddressType.values[body[0]], payload);
  }
}

String _encode(V2Network network, int selector, List<int> payload) {
  final body = List<int>.filled(_bodySymbols, 0);
  body[0] = selector;
  for (var bit = 0; bit < 256; bit++) {
    if ((payload[bit ~/ 8] >> (7 - bit % 8)) & 1 == 1) {
      body[1 + bit ~/ 5] |= 1 << (4 - bit % 5);
    }
  }
  final data = body.sublist(0, 1 + _payloadSymbols);
  final pm = _polymod([...data, ...List.filled(_checksumSymbols, 0)]);
  final kHi = network.checksumConstant ~/ 0x100000000;
  final kLo = network.checksumConstant % 0x100000000;
  final modHi = (pm ~/ 0x100000000) ^ kHi;
  final modLo = (pm % 0x100000000) ^ kLo;
  for (var i = 0; i < _checksumSymbols; i++) {
    final shift = 5 * (7 - i);
    // (mod >> shift) & 31 over the 40-bit value hi:lo.
    int symbol;
    if (shift >= 32) {
      symbol = (modHi >> (shift - 32)) & 31;
    } else if (shift + 5 <= 32) {
      symbol = (modLo >>> shift) & 31;
    } else {
      symbol = ((modLo >>> shift) | (modHi << (32 - shift))) & 31;
    }
    body[1 + _payloadSymbols + i] = symbol;
  }
  return '${network.hrp}1${body.map((s) => _charset[s]).join()}';
}

/// Encodes an arbitrary selector with a valid checksum. Only for negative
/// tests of selectors this SDK does not accept.
String encodeV2AddressBodyForTest(
  V2Network network,
  int selector,
  List<int> payload,
) => _encode(network, selector, payload);
