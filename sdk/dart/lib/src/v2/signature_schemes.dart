/// Signature scheme registry and deterministic raw low-S ECDSA sign/verify
/// helpers for Lotus `CHECKDATASIG` / `CHECKDATAMULTISIG` contract artifacts.
///
/// Supported native local signers (backed by PointyCastle):
/// - `bip340-signature` (profile 0, 32-byte x-only key, 64-byte Schnorr sig)
/// - `p256-signature` (profile 1, 33-byte SEC1 key, 64-byte raw low-S r||s)
/// - `secp256k1-ecdsa-signature` (profile 3, 33-byte SEC1 key, 64-byte raw low-S r||s)
///
/// Recognized for planning, fee placeholder sizing, and external finalization
/// (fail closed for local signing because no Dart signer dependency is bundled):
/// - `ed25519-signature` (profile 2, 64 bytes)
/// - `ml-dsa-44-signature` (profile 4, 2420 bytes)
/// - `ml-dsa-65-signature` (profile 5, 3309 bytes)
/// - `ml-dsa-87-signature` (profile 6, 4627 bytes)
///
/// Always fail closed:
/// - `shrincs-signature` (explicitly unsupported in Vase)
/// - any unknown signature encoding
library;

import 'dart:typed_data';

import 'package:pointycastle/api.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:pointycastle/ecc/api.dart';
import 'package:pointycastle/ecc/curves/secp256k1.dart';
import 'package:pointycastle/ecc/curves/secp256r1.dart';
import 'package:pointycastle/macs/hmac.dart';

import '../multichain/curve.dart'
    show signSchnorrBip340, verifySchnorrBip340, CurveException;

const String bip340SignatureEncoding = 'bip340-signature';
const String p256SignatureEncoding = 'p256-signature';
const String ed25519SignatureEncoding = 'ed25519-signature';
const String secp256k1EcdsaSignatureEncoding = 'secp256k1-ecdsa-signature';
const String mlDsa44SignatureEncoding = 'ml-dsa-44-signature';
const String mlDsa65SignatureEncoding = 'ml-dsa-65-signature';
const String mlDsa87SignatureEncoding = 'ml-dsa-87-signature';
const String shrincsSignatureEncoding = 'shrincs-signature';

/// Exact raw wire signature lengths for every `CHECKDATASIG` /
/// `CHECKDATAMULTISIG` scheme declared in `lotus/contract-artifact/2`.
const Map<String, int> lotusSignatureEncodingLengths = {
  bip340SignatureEncoding: 64,
  p256SignatureEncoding: 64,
  ed25519SignatureEncoding: 64,
  secp256k1EcdsaSignatureEncoding: 64,
  mlDsa44SignatureEncoding: 2420,
  mlDsa65SignatureEncoding: 3309,
  mlDsa87SignatureEncoding: 4627,
};

/// Signature encodings that have a native local Dart signer backed by existing
/// dependencies (`pointycastle`).
const Set<String> lotusNativeSignatureEncodings = {
  bip340SignatureEncoding,
  p256SignatureEncoding,
  secp256k1EcdsaSignatureEncoding,
};

/// Thrown when a contract call requests planning or local signing for a
/// signature scheme that is unsupported or lacks a local Dart signer.
class UnsupportedSignatureSchemeException implements Exception {
  final String? encoding;
  final String message;

  const UnsupportedSignatureSchemeException(this.encoding, this.message);

  @override
  String toString() =>
      'UnsupportedSignatureSchemeException(${encoding ?? "unknown"}): $message';
}

/// Returns the exact raw signature byte length for a supported
/// `CHECKDATASIG` / `CHECKDATAMULTISIG` [encoding], failing closed on
/// `shrincs-signature` and any unknown encoding.
int signatureEncodingByteLength(String encoding) {
  if (encoding == shrincsSignatureEncoding) {
    throw const UnsupportedSignatureSchemeException(
      shrincsSignatureEncoding,
      'SHRINCS signatures are not supported.',
    );
  }
  final length = lotusSignatureEncodingLengths[encoding];
  if (length == null) {
    throw UnsupportedSignatureSchemeException(
      encoding,
      'Unsupported signature scheme encoding "$encoding".',
    );
  }
  return length;
}

class _EcdsaCurveParams {
  final ECDomainParameters domain;
  final BigInt fieldP;
  final BigInt a;
  final BigInt b;
  final BigInt n;
  final BigInt halfN;

  _EcdsaCurveParams({
    required this.domain,
    required this.fieldP,
    required this.a,
    required this.b,
  }) : n = domain.n,
       halfN = domain.n >> 1;
}

final _secp256k1Params = _EcdsaCurveParams(
  domain: ECCurve_secp256k1(),
  fieldP: BigInt.parse(
    'fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f',
    radix: 16,
  ),
  a: BigInt.zero,
  b: BigInt.from(7),
);

final _p256Params = _EcdsaCurveParams(
  domain: ECCurve_secp256r1(),
  fieldP: BigInt.parse(
    'ffffffff00000001000000000000000000000000ffffffffffffffffffffffff',
    radix: 16,
  ),
  a: BigInt.parse(
    'ffffffff00000001000000000000000000000000fffffffffffffffffffffffc',
    radix: 16,
  ),
  b: BigInt.parse(
    '5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b',
    radix: 16,
  ),
);

BigInt _bytesToBigInt(List<int> bytes) {
  var result = BigInt.zero;
  for (final byte in bytes) {
    result = (result << 8) | BigInt.from(byte & 0xff);
  }
  return result;
}

Uint8List _bigIntToBytes32(BigInt value) {
  final out = Uint8List(32);
  var v = value;
  final mask = BigInt.from(0xff);
  for (var i = 31; i >= 0; i--) {
    out[i] = (v & mask).toInt();
    v >>= 8;
  }
  return out;
}

Uint8List _hmacSha256(Uint8List key, List<int> data) {
  final mac = HMac(SHA256Digest(), 64)..init(KeyParameter(key));
  return mac.process(Uint8List.fromList(data));
}

Uint8List _encodeCompressedPoint(ECPoint point) {
  if (point.isInfinity) {
    throw ArgumentError('cannot encode point at infinity');
  }
  final x = point.x!.toBigInteger()!;
  final y = point.y!.toBigInteger()!;
  final out = Uint8List(33);
  out[0] = y.isOdd ? 0x03 : 0x02;
  out.setRange(1, 33, _bigIntToBytes32(x));
  return out;
}

ECPoint? _decodeCompressedPoint(_EcdsaCurveParams curve, List<int> publicKey) {
  if (publicKey.length != 33) return null;
  final prefix = publicKey[0];
  if (prefix != 0x02 && prefix != 0x03) return null;
  final x = _bytesToBigInt(publicKey.sublist(1, 33));
  if (x >= curve.fieldP) return null;
  try {
    final point = curve.domain.curve.decodePoint(Uint8List.fromList(publicKey));
    if (point == null || point.isInfinity) return null;
    final px = point.x?.toBigInteger();
    final py = point.y?.toBigInteger();
    if (px == null || py == null || px != x) return null;
    if (py >= curve.fieldP || py.isOdd != (prefix == 0x03)) return null;
    final lhs = (py * py) % curve.fieldP;
    final rhs = (px * px * px + curve.a * px + curve.b) % curve.fieldP;
    if (lhs != rhs) return null;
    return point;
  } catch (_) {
    return null;
  }
}

BigInt _parseSecretScalar(_EcdsaCurveParams curve, List<int> secret) {
  if (secret.length != 32) {
    throw ArgumentError('secret must be 32 bytes');
  }
  final d = _bytesToBigInt(secret);
  if (d <= BigInt.zero || d >= curve.n) {
    throw ArgumentError('secret scalar out of range');
  }
  return d;
}

Uint8List _compressedPublicKey(_EcdsaCurveParams curve, List<int> secret) {
  final d = _parseSecretScalar(curve, secret);
  return _encodeCompressedPoint((curve.domain.G * d)!);
}

/// Deterministic RFC 6979 (HMAC-SHA256) raw 64-byte low-S ECDSA (`r || s`) over
/// an already-computed 32-byte [digest] (no extra hashing, no DER, no suffix).
Uint8List _signEcdsaRaw(
  _EcdsaCurveParams curve,
  Uint8List digest,
  List<int> secret,
) {
  if (digest.length != 32) {
    throw ArgumentError('digest must be 32 bytes');
  }
  final d = _parseSecretScalar(curve, secret);
  final n = curve.n;
  final zRaw = _bytesToBigInt(digest);
  final zMod = zRaw >= n ? zRaw - n : zRaw;
  final xOctets = _bigIntToBytes32(d);
  final h1Octets = _bigIntToBytes32(zMod);

  var v = Uint8List(32)..fillRange(0, 32, 0x01);
  var k = Uint8List(32);

  k = _hmacSha256(k, [...v, 0x00, ...xOctets, ...h1Octets]);
  v = _hmacSha256(k, v);
  k = _hmacSha256(k, [...v, 0x01, ...xOctets, ...h1Octets]);
  v = _hmacSha256(k, v);

  try {
    while (true) {
      v = _hmacSha256(k, v);
      final nonce = _bytesToBigInt(v);
      if (nonce > BigInt.zero && nonce < n) {
        final rPoint = (curve.domain.G * nonce)!;
        if (!rPoint.isInfinity) {
          final r = rPoint.x!.toBigInteger()! % n;
          if (r != BigInt.zero) {
            var s = (nonce.modInverse(n) * (zMod + r * d)) % n;
            if (s != BigInt.zero) {
              if (s > curve.halfN) {
                s = n - s;
              }
              final sig = Uint8List(64);
              sig.setRange(0, 32, _bigIntToBytes32(r));
              sig.setRange(32, 64, _bigIntToBytes32(s));
              final pub = _encodeCompressedPoint((curve.domain.G * d)!);
              if (!_verifyEcdsaRaw(curve, sig, digest, pub)) {
                throw StateError('ECDSA signature self-check failed');
              }
              return sig;
            }
          }
        }
      }
      k = _hmacSha256(k, [...v, 0x00]);
      v = _hmacSha256(k, v);
    }
  } finally {
    xOctets.fillRange(0, xOctets.length, 0);
    v.fillRange(0, v.length, 0);
    k.fillRange(0, k.length, 0);
  }
}

bool _verifyEcdsaRaw(
  _EcdsaCurveParams curve,
  List<int> signature,
  Uint8List digest,
  List<int> compressedPublicKey,
) {
  if (signature.length != 64 || digest.length != 32) return false;
  final q = _decodeCompressedPoint(curve, compressedPublicKey);
  if (q == null) return false;
  final n = curve.n;
  final r = _bytesToBigInt(signature.sublist(0, 32));
  final s = _bytesToBigInt(signature.sublist(32, 64));
  if (r <= BigInt.zero || r >= n || s <= BigInt.zero || s > curve.halfN) {
    return false;
  }
  final e = _bytesToBigInt(digest) % n;
  final w = s.modInverse(n);
  final u1 = (e * w) % n;
  final u2 = (r * w) % n;
  final p1 = u1 == BigInt.zero
      ? curve.domain.curve.infinity!
      : (curve.domain.G * u1)!;
  final p2 = (q * u2)!;
  final point = (p1 + p2)!;
  if (point.isInfinity) return false;
  return point.x!.toBigInteger()! % n == r;
}

/// Derives the 33-byte SEC1 compressed NIST P-256 public key for [secret].
Uint8List p256CompressedPublicKey(List<int> secret) =>
    _compressedPublicKey(_p256Params, secret);

/// Deterministic RFC 6979 low-S P-256 ECDSA (`CHECKDATASIG` profile 1):
/// signs [digest] (32 bytes) directly without re-hashing and returns 64 bytes
/// (`r || s`, big-endian, low-S).
Uint8List signP256EcdsaRaw(Uint8List digest, List<int> secret) =>
    _signEcdsaRaw(_p256Params, digest, secret);

/// Verifies a 64-byte raw low-S P-256 ECDSA signature (`CHECKDATASIG` profile 1)
/// over 32-byte [digest] against a 33-byte SEC1 [compressedPublicKey].
bool verifyP256EcdsaRaw(
  List<int> signature,
  Uint8List digest,
  List<int> compressedPublicKey,
) => _verifyEcdsaRaw(_p256Params, signature, digest, compressedPublicKey);

/// Derives the 33-byte SEC1 compressed secp256k1 public key for [secret].
Uint8List secp256k1CompressedPublicKey(List<int> secret) =>
    _compressedPublicKey(_secp256k1Params, secret);

/// Deterministic RFC 6979 low-S secp256k1 ECDSA (`CHECKDATASIG` profile 3):
/// signs [digest] (32 bytes) directly without re-hashing and returns 64 bytes
/// (`r || s`, big-endian, low-S).
Uint8List signSecp256k1EcdsaRaw(Uint8List digest, List<int> secret) =>
    _signEcdsaRaw(_secp256k1Params, digest, secret);

/// Verifies a 64-byte raw low-S secp256k1 ECDSA signature (`CHECKDATASIG`
/// profile 3) over 32-byte [digest] against a 33-byte SEC1
/// [compressedPublicKey].
bool verifySecp256k1EcdsaRaw(
  List<int> signature,
  Uint8List digest,
  List<int> compressedPublicKey,
) => _verifyEcdsaRaw(_secp256k1Params, signature, digest, compressedPublicKey);

/// Verifies a raw 32-byte-digest signature under a native local scheme
/// (`bip340-signature`, `p256-signature`, or `secp256k1-ecdsa-signature`).
bool verifySchemeDigestSignature({
  required String encoding,
  required List<int> signature,
  required Uint8List digest,
  required List<int> publicKey,
}) {
  switch (encoding) {
    case bip340SignatureEncoding:
      if (signature.length != 64 ||
          digest.length != 32 ||
          publicKey.length != 32) {
        return false;
      }
      try {
        return verifySchnorrBip340(
          Uint8List.fromList(signature),
          digest,
          Uint8List.fromList(publicKey),
        );
      } on CurveException {
        return false;
      }
    case p256SignatureEncoding:
      return verifyP256EcdsaRaw(signature, digest, publicKey);
    case secp256k1EcdsaSignatureEncoding:
      return verifySecp256k1EcdsaRaw(signature, digest, publicKey);
    default:
      throw UnsupportedSignatureSchemeException(
        encoding,
        'No local verifier is available for signature scheme "$encoding".',
      );
  }
}

/// A secret signing key bound to a specific native Lotus `CHECKDATASIG`
/// signature encoding (`bip340-signature`, `p256-signature`, or
/// `secp256k1-ecdsa-signature`). Treat instances as secret and call [destroy]
/// when done.
class LotusSchemeKeyPair {
  final String encoding;
  final Uint8List _secret;
  final Uint8List publicKey;

  LotusSchemeKeyPair._(this.encoding, this._secret, this.publicKey);

  /// Creates a `bip340-signature` keypair (32-byte x-only secp256k1 key).
  factory LotusSchemeKeyPair.bip340(List<int> secret) {
    final d = _parseSecretScalar(_secp256k1Params, secret);
    final point = (_secp256k1Params.domain.G * d)!;
    final xOnly = _bigIntToBytes32(point.x!.toBigInteger()!);
    return LotusSchemeKeyPair._(
      bip340SignatureEncoding,
      Uint8List.fromList(secret),
      xOnly,
    );
  }

  /// Creates a `p256-signature` keypair (33-byte SEC1 compressed P-256 key).
  factory LotusSchemeKeyPair.p256(List<int> secret) {
    final pub = p256CompressedPublicKey(secret);
    return LotusSchemeKeyPair._(
      p256SignatureEncoding,
      Uint8List.fromList(secret),
      pub,
    );
  }

  /// Creates a `secp256k1-ecdsa-signature` keypair (33-byte SEC1 compressed
  /// secp256k1 key).
  factory LotusSchemeKeyPair.secp256k1Ecdsa(List<int> secret) {
    final pub = secp256k1CompressedPublicKey(secret);
    return LotusSchemeKeyPair._(
      secp256k1EcdsaSignatureEncoding,
      Uint8List.fromList(secret),
      pub,
    );
  }

  /// Signs a 32-byte [digest] directly (no mode suffix byte) under [encoding].
  /// [auxRand] (32 bytes) is required only for `bip340-signature`.
  Uint8List signDigest(Uint8List digest, {Uint8List? auxRand}) {
    if (digest.length != 32) {
      throw ArgumentError('digest must be 32 bytes');
    }
    switch (encoding) {
      case bip340SignatureEncoding:
        final rand = auxRand ?? Uint8List(32);
        if (rand.length != 32) {
          throw ArgumentError('auxRand must be 32 bytes');
        }
        return signSchnorrBip340(digest, _secret, auxRand: rand);
      case p256SignatureEncoding:
        return signP256EcdsaRaw(digest, _secret);
      case secp256k1EcdsaSignatureEncoding:
        return signSecp256k1EcdsaRaw(digest, _secret);
      default:
        throw UnsupportedSignatureSchemeException(
          encoding,
          'Unsupported signature scheme "$encoding".',
        );
    }
  }

  /// Verifies a raw signature over 32-byte [digest] against [publicKey].
  bool verifyDigest(List<int> signature, Uint8List digest) =>
      verifySchemeDigestSignature(
        encoding: encoding,
        signature: signature,
        digest: digest,
        publicKey: publicKey,
      );

  /// Overwrites this object's copy of the secret key bytes.
  void destroy() => _secret.fillRange(0, _secret.length, 0);
}
