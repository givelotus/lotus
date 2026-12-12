/// Lotus application message signing (`lotus-chain-bound-compact-ecdsa-v1`,
/// `docs/lotus/message-signing.md`).
///
///   preimage = CompactSize(22) || "Lotus Signed Message:\n" || 0x01
///              || ChainID[32] || CompactSize(len(message)) || message
///   digest   = SHA256(SHA256(preimage))
///   proof    = header || r || s, header = 27 + recovery_id + 4 (31..34)
///
/// The proof binds a type-1 address: BLAKE3(x-only(recovered key)) equals the
/// address payload. It is not a transaction signature and never authorizes a
/// spend. Nonces follow libsecp256k1's recoverable signer: RFC 6979 with the
/// 16-byte algorithm personalization `"ECDSA+Recovery  "` appended to the key
/// material, so signatures are byte-identical to lotusd's `signmessage`.
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:pointycastle/export.dart';

import 'address.dart';
import 'bytes.dart';
import 'network.dart';

/// The scheme identifier reported by discovery and wallet capability lists.
const String lotusMessageSigningScheme = 'lotus-chain-bound-compact-ecdsa-v1';

final Uint8List _magic = Uint8List.fromList(
  ascii.encode('Lotus Signed Message:\n'),
);
const int _version = 0x01;
final Uint8List _recoveryPersonalization = Uint8List.fromList(
  ascii.encode('ECDSA+Recovery  '),
);

final _domain = ECDomainParameters('secp256k1');
final BigInt _secp256k1N = _domain.n;
final BigInt _secp256k1HalfN = _secp256k1N >> 1;
final BigInt _secp256k1P = BigInt.parse(
  'fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f',
  radix: 16,
);

/// Failure codes returned by [recoverLotusMessageKeyhash] and
/// [verifyLotusMessage].
enum LotusMessageVerifyCode {
  addressInvalid('address-invalid'),
  addressWrongNetwork('address-wrong-network'),
  addressNotKeyhash('address-not-keyhash'),
  signatureMalformed('signature-malformed'),
  signatureHeader('signature-header'),
  signatureHighS('signature-high-s'),
  signatureInvalid('signature-invalid'),
  notSigned('not-signed');

  const LotusMessageVerifyCode(this.wireName);
  final String wireName;
}

/// Result of verifying or recovering a Lotus application message signature.
class LotusMessageVerifyResult {
  const LotusMessageVerifyResult.ok(this.keyhash) : ok = true, code = null;
  const LotusMessageVerifyResult.fail(this.code) : ok = false, keyhash = null;

  final bool ok;
  final Uint8List? keyhash;
  final LotusMessageVerifyCode? code;
}

/// A 65-byte compact recoverable ECDSA proof and its canonical padded Base64.
class LotusMessageSignature {
  LotusMessageSignature({required Uint8List bytes, required this.base64})
    : bytes = Uint8List.fromList(bytes);

  final Uint8List bytes;
  final String base64;
}

/// Exact UTF-8 bytes of a string or raw byte sequence. No trimming, Unicode
/// normalization, or line-ending conversion is permitted. Unpaired UTF-16
/// surrogates in strings are rejected.
Uint8List lotusMessageBytes(Object message) {
  if (message is Uint8List) {
    return Uint8List.fromList(message);
  }
  if (message is List<int>) {
    for (final byte in message) {
      if (byte < 0 || byte > 255) {
        throw RangeError('message bytes must be in 0..255');
      }
    }
    return Uint8List.fromList(message);
  }
  if (message is! String) {
    throw ArgumentError('message must be a String or List<int>');
  }
  final out = <int>[];
  for (var i = 0; i < message.length; i++) {
    var code = message.codeUnitAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= message.length) {
        throw RangeError('message contains an unpaired surrogate');
      }
      final next = message.codeUnitAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) {
        throw RangeError('message contains an unpaired surrogate');
      }
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw RangeError('message contains an unpaired surrogate');
    }
    if (code < 0x80) {
      out.add(code);
    } else if (code < 0x800) {
      out.add(0xc0 | (code >> 6));
      out.add(0x80 | (code & 63));
    } else if (code < 0x10000) {
      out.add(0xe0 | (code >> 12));
      out.add(0x80 | ((code >> 6) & 63));
      out.add(0x80 | (code & 63));
    } else {
      out.add(0xf0 | (code >> 18));
      out.add(0x80 | ((code >> 12) & 63));
      out.add(0x80 | ((code >> 6) & 63));
      out.add(0x80 | (code & 63));
    }
  }
  return Uint8List.fromList(out);
}

/// The chain-bound preimage for an explicit 32-byte raw [chainId].
Uint8List lotusMessagePreimageForChainId(List<int> chainId, Object message) {
  if (chainId.length != 32) {
    throw ArgumentError('chainId must be 32 bytes');
  }
  final bytes = lotusMessageBytes(message);
  final writer = V2Writer()
    ..bytes(_magic)
    ..u8(_version)
    ..hash32(chainId)
    ..bytes(bytes);
  return writer.toBytes();
}

/// The chain-bound preimage defined by `message-signing.md`.
Uint8List lotusMessagePreimage(V2Network network, Object message) =>
    lotusMessagePreimageForChainId(network.chainId, message);

Uint8List _sha256d(Uint8List data) {
  final digest = SHA256Digest();
  final first = digest.process(data);
  digest.reset();
  return digest.process(first);
}

/// SHA256d of the preimage for an explicit 32-byte raw [chainId].
Uint8List lotusMessageDigestForChainId(List<int> chainId, Object message) =>
    _sha256d(lotusMessagePreimageForChainId(chainId, message));

/// SHA256d of the preimage, in raw digest order.
Uint8List lotusMessageDigest(V2Network network, Object message) =>
    lotusMessageDigestForChainId(network.chainId, message);

BigInt _bytesToBigInt(List<int> bytes) {
  var result = BigInt.zero;
  for (final b in bytes) {
    result = (result << 8) | BigInt.from(b & 0xff);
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

final RegExp _canonicalBase64Pattern = RegExp(r'^[A-Za-z0-9+/]*={0,2}$');

/// Strict canonical padded RFC 4648 Base64 decoder; returns null on any
/// whitespace, missing padding, or non-zero trailing pad bits.
Uint8List? _fromCanonicalBase64(String text) {
  if (text.length % 4 != 0 || !_canonicalBase64Pattern.hasMatch(text)) {
    return null;
  }
  try {
    final decoded = base64.decode(text);
    if (base64.encode(decoded) != text) return null;
    return decoded;
  } on FormatException {
    return null;
  }
}

/// The 32-byte big-endian x-only public key of [secret].
Uint8List lotusXOnlyPublicKey(List<int> secret) {
  if (secret.length != 32) {
    throw RangeError('secret must be 32 bytes');
  }
  final d = _bytesToBigInt(secret);
  if (d <= BigInt.zero || d >= _secp256k1N) {
    throw RangeError('secret scalar out of range');
  }
  final point = (_domain.G * d)!;
  return _bigIntToBytes32(point.x!.toBigInteger()!);
}

/// The canonical lowercase type-1 address controlled by [secret] on [network].
String lotusKeyhashAddressOfSecret(V2Network network, List<int> secret) =>
    V2Address.keyHash(network, lotusXOnlyPublicKey(secret)).encode();

/// Sign [digest] (32 bytes) with a 32-byte secp256k1 [secret] using RFC 6979
/// with libsecp256k1's 16-byte `"ECDSA+Recovery  "` personalization, low-S
/// normalization, and native type-1 header byte (31..34).
LotusMessageSignature signLotusMessageDigest(
  List<int> digest,
  List<int> secret,
) {
  if (digest.length != 32) {
    throw RangeError('digest must be 32 bytes');
  }
  if (secret.length != 32) {
    throw RangeError('secret must be 32 bytes');
  }
  final d = _bytesToBigInt(secret);
  if (d <= BigInt.zero || d >= _secp256k1N) {
    throw RangeError('secret scalar out of range');
  }

  final zRaw = _bytesToBigInt(digest);
  final zMod = zRaw % _secp256k1N;
  final xOctets = _bigIntToBytes32(d);
  final h1Octets = _bigIntToBytes32(zMod);

  var v = Uint8List(32)..fillRange(0, 32, 0x01);
  var k = Uint8List(32);

  k = _hmacSha256(k, [
    ...v,
    0x00,
    ...xOctets,
    ...h1Octets,
    ..._recoveryPersonalization,
  ]);
  v = _hmacSha256(k, v);
  k = _hmacSha256(k, [
    ...v,
    0x01,
    ...xOctets,
    ...h1Octets,
    ..._recoveryPersonalization,
  ]);
  v = _hmacSha256(k, v);

  try {
    while (true) {
      v = _hmacSha256(k, v);
      final nonce = _bytesToBigInt(v);
      if (nonce > BigInt.zero && nonce < _secp256k1N) {
        final rPoint = (_domain.G * nonce)!;
        if (!rPoint.isInfinity) {
          final rX = rPoint.x!.toBigInteger()!;
          final rY = rPoint.y!.toBigInteger()!;
          final r = rX % _secp256k1N;
          if (r != BigInt.zero) {
            var s =
                (nonce.modInverse(_secp256k1N) * (zMod + r * d)) % _secp256k1N;
            if (s != BigInt.zero) {
              var recid = (rY.isOdd ? 1 : 0) | (rX >= _secp256k1N ? 2 : 0);
              if (s > _secp256k1HalfN) {
                s = _secp256k1N - s;
                recid ^= 1;
              }
              final out = Uint8List(65);
              out[0] = 31 + recid;
              out.setRange(1, 33, _bigIntToBytes32(r));
              out.setRange(33, 65, _bigIntToBytes32(s));
              return LotusMessageSignature(
                bytes: out,
                base64: base64.encode(out),
              );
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

/// Sign [message] for [network] with a 32-byte secp256k1 [secret].
/// The caller keeps ownership of [secret]; this function does not retain it.
LotusMessageSignature signLotusMessage(
  V2Network network,
  List<int> secret,
  Object message,
) => signLotusMessageDigest(lotusMessageDigest(network, message), secret);

/// Recover the type-1 keyhash committed to by [signature] over [message]
/// using an explicit 32-byte raw [chainId].
LotusMessageVerifyResult recoverLotusMessageKeyhashForChainId(
  List<int> chainId,
  Object signature,
  Object message,
) {
  final Uint8List? bytes;
  if (signature is String) {
    bytes = _fromCanonicalBase64(signature);
  } else if (signature is Uint8List) {
    bytes = signature;
  } else if (signature is List<int>) {
    bytes = Uint8List.fromList(signature);
  } else {
    bytes = null;
  }
  if (bytes == null || bytes.length != 65) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.signatureMalformed,
    );
  }
  final header = bytes[0];
  if (header < 31 || header > 34) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.signatureHeader,
    );
  }
  final r = _bytesToBigInt(bytes.sublist(1, 33));
  final s = _bytesToBigInt(bytes.sublist(33, 65));
  if (r <= BigInt.zero ||
      s <= BigInt.zero ||
      r >= _secp256k1N ||
      s >= _secp256k1N) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.signatureInvalid,
    );
  }
  if (s > _secp256k1HalfN) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.signatureHighS,
    );
  }
  final Uint8List digest;
  try {
    digest = lotusMessageDigestForChainId(chainId, message);
  } catch (_) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.signatureInvalid,
    );
  }
  try {
    final recid = header - 31;
    final x = r + (recid >= 2 ? _secp256k1N : BigInt.zero);
    if (x >= _secp256k1P) {
      return const LotusMessageVerifyResult.fail(
        LotusMessageVerifyCode.signatureInvalid,
      );
    }
    final encodedR = Uint8List(33);
    encodedR[0] = (recid & 1) == 1 ? 0x03 : 0x02;
    encodedR.setRange(1, 33, _bigIntToBytes32(x));
    final rPoint = _domain.curve.decodePoint(encodedR);
    if (rPoint == null || rPoint.isInfinity) {
      return const LotusMessageVerifyResult.fail(
        LotusMessageVerifyCode.signatureInvalid,
      );
    }
    final e = _bytesToBigInt(digest) % _secp256k1N;
    final rInv = r.modInverse(_secp256k1N);
    final u1 = ((_secp256k1N - e) * rInv) % _secp256k1N;
    final u2 = (s * rInv) % _secp256k1N;
    final q = ((_domain.G * u1)! + (rPoint * u2)!)!;
    if (q.isInfinity) {
      return const LotusMessageVerifyResult.fail(
        LotusMessageVerifyCode.signatureInvalid,
      );
    }
    final xOnly = _bigIntToBytes32(q.x!.toBigInteger()!);
    return LotusMessageVerifyResult.ok(nativeKeyHash(xOnly));
  } catch (_) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.signatureInvalid,
    );
  }
}

/// Recover the type-1 keyhash a canonical proof commits to on [network].
LotusMessageVerifyResult recoverLotusMessageKeyhash(
  V2Network network,
  Object signature,
  Object message,
) => recoverLotusMessageKeyhashForChainId(network.chainId, signature, message);

/// Verify a proof for a canonical lowercase type-1 [address] on [network].
/// [signature] is the canonical Base64 text (or 65 raw bytes).
LotusMessageVerifyResult verifyLotusMessage(
  V2Network network,
  String address,
  Object signature,
  Object message,
) {
  if (address != address.toLowerCase()) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.addressInvalid,
    );
  }
  final V2Address decoded;
  try {
    decoded = V2Address.decode(address);
  } on V2AddressException {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.addressInvalid,
    );
  }
  if (decoded.network != network) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.addressWrongNetwork,
    );
  }
  if (decoded.type != V2AddressType.keyHash) {
    return const LotusMessageVerifyResult.fail(
      LotusMessageVerifyCode.addressNotKeyhash,
    );
  }
  final recovered = recoverLotusMessageKeyhash(network, signature, message);
  if (!recovered.ok) return recovered;
  final expected = decoded.payload;
  final actual = recovered.keyhash!;
  var diff = expected.length ^ actual.length;
  for (var i = 0; i < expected.length; i++) {
    diff |= expected[i] ^ actual[i];
  }
  return diff == 0
      ? recovered
      : const LotusMessageVerifyResult.fail(LotusMessageVerifyCode.notSigned);
}
