/// Cross-platform Vase E2E interop CLI for Dart (`sdk/dart`).
///
/// Exercises the real Dart implementations of:
///   - `package:lotus_dart/wallet_state_bundle.dart` (`"VSB\x01"` + legacy JSON)
///   - `package:lotus_dart/account_wallet_envelope.dart` (Cloud Backup v1 envelopes)
///   - `package:lotus_dart/codex32.dart` (LRC-1 Recovery Codes & GF(32) shares)
///   - Pure-Dart RFC 9496 Ristretto255 + CPace (`CPACE-RISTR255-SHA512`) over
///     the live Go `/api/v1/pair/{sessionId}` bouncer.
///
/// Reads a JSON request from stdin and writes a JSON response to stdout.
library;

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/codex32.dart';
import 'package:lotus_dart/wallet_state_bundle.dart';
import 'package:pointycastle/api.dart';
import 'package:pointycastle/block/aes.dart';
import 'package:pointycastle/block/modes/gcm.dart';
import 'package:pointycastle/digests/sha512.dart';
import 'package:pointycastle/key_derivators/api.dart';
import 'package:pointycastle/key_derivators/hkdf.dart';
import 'package:pointycastle/macs/hmac.dart';

// ---------------------------------------------------------------------------
// RFC 9496 Ristretto255 (pure Dart BigInt over Edwards25519)
// ---------------------------------------------------------------------------

final BigInt _p = (BigInt.one << 255) - BigInt.from(19);
final BigInt _pMinus2 = _p - BigInt.two;
final BigInt _pMinus5Div8 = (_p - BigInt.from(5)) >> 3;
final BigInt _d = _mod(
  BigInt.from(-121665) * _modPow(BigInt.from(121666), _pMinus2, _p),
);
final BigInt _sqrtM1 = _modPow(BigInt.two, (_p - BigInt.one) >> 2, _p);
final BigInt _oneMinusDSq = _mod(BigInt.one - _mod(_d * _d));
final BigInt _dMinusOneSq = _mod((_d - BigInt.one) * (_d - BigInt.one));
final BigInt _sqrtAdMinusOne = BigInt.parse(
  '25063068953384623474111414158702152701244531502492656460079210482610430750235',
);
final BigInt _invSqrtAMinusD = BigInt.parse(
  '54469307008909316920995813868745141605393597292927456921205312896311721017578',
);

BigInt _mod(BigInt x) {
  final r = x % _p;
  return r.isNegative ? r + _p : r;
}

BigInt _modPow(BigInt base, BigInt exp, BigInt mod) => base.modPow(exp, mod);

bool _isNeg(BigInt x) => (_mod(x) & BigInt.one) == BigInt.one;

class _InvSqrtResult {
  const _InvSqrtResult(this.wasSquare, this.value);
  final bool wasSquare;
  final BigInt value;
}

/// RFC 9496 Section 4.2 SQRT_RATIO_M1(u, v).
_InvSqrtResult _invSqrt(BigInt u, BigInt v) {
  final uMod = _mod(u);
  final vMod = _mod(v);
  final v3 = _mod(_mod(vMod * vMod) * vMod);
  final v7 = _mod(_mod(v3 * v3) * vMod);
  var r = _mod(_mod(uMod * v3) * _modPow(_mod(uMod * v7), _pMinus5Div8, _p));
  final check = _mod(vMod * _mod(r * r));
  final negU = _mod(-uMod);
  final correctSign = check == uMod;
  final flippedSign = check == negU;
  final flippedSignI = check == _mod(negU * _sqrtM1);
  if (flippedSign || flippedSignI) {
    r = _mod(r * _sqrtM1);
  }
  if (_isNeg(r)) {
    r = _mod(-r);
  }
  return _InvSqrtResult(correctSign || flippedSign, r);
}

BigInt _bytesToLeBigInt(Uint8List bytes) {
  var result = BigInt.zero;
  for (var i = bytes.length - 1; i >= 0; i--) {
    result = (result << 8) | BigInt.from(bytes[i]);
  }
  return result;
}

Uint8List _leBigIntToBytes32(BigInt value) {
  var v = _mod(value);
  final out = Uint8List(32);
  for (var i = 0; i < 32; i++) {
    out[i] = (v & BigInt.from(0xff)).toInt();
    v >>= 8;
  }
  return out;
}

/// Extended twisted Edwards25519 coordinates (X, Y, Z, T) where x=X/Z, y=Y/Z, x*y=T/Z.
class _EdPoint {
  const _EdPoint(this.x, this.y, this.z, this.t);
  final BigInt x;
  final BigInt y;
  final BigInt z;
  final BigInt t;

  static final _EdPoint zero = _EdPoint(
    BigInt.zero,
    BigInt.one,
    BigInt.one,
    BigInt.zero,
  );

  _EdPoint doublePoint() {
    final a = _mod(x * x);
    final b = _mod(y * y);
    final c = _mod(BigInt.two * _mod(z * z));
    final h = _mod(a + b);
    final xPlusY = _mod(x + y);
    final e = _mod(h - _mod(xPlusY * xPlusY));
    final g = _mod(a - b);
    final f = _mod(c + g);
    final x3 = _mod(e * f);
    final y3 = _mod(g * h);
    final t3 = _mod(e * h);
    final z3 = _mod(f * g);
    return _EdPoint(x3, y3, z3, t3);
  }

  _EdPoint add(_EdPoint other) {
    final a = _mod(_mod(y - x) * _mod(other.y - other.x));
    final b = _mod(_mod(y + x) * _mod(other.y + other.x));
    final c = _mod(_mod(_mod(BigInt.two * _d) * t) * other.t);
    final d = _mod(BigInt.two * _mod(z * other.z));
    final e = _mod(b - a);
    final f = _mod(d - c);
    final g = _mod(d + c);
    final h = _mod(b + a);
    final x3 = _mod(e * f);
    final y3 = _mod(g * h);
    final t3 = _mod(e * h);
    final z3 = _mod(f * g);
    return _EdPoint(x3, y3, z3, t3);
  }

  _EdPoint scalarMult(BigInt scalar) {
    var result = _EdPoint.zero;
    var addend = this;
    var k = scalar;
    while (k > BigInt.zero) {
      if ((k & BigInt.one) == BigInt.one) {
        result = result.add(addend);
      }
      addend = addend.doublePoint();
      k >>= 1;
    }
    return result;
  }

  /// RFC 9496 Section 4.3.2 Ristretto255 ENCODE.
  Uint8List encodeRistretto() {
    final u1 = _mod(_mod(z + y) * _mod(z - y));
    final u2 = _mod(x * y);
    final inv = _invSqrt(BigInt.one, _mod(u1 * _mod(u2 * u2))).value;
    final den1 = _mod(inv * u1);
    final den2 = _mod(inv * u2);
    final zInv = _mod(_mod(den1 * den2) * t);
    final ix = _mod(x * _sqrtM1);
    final iy = _mod(y * _sqrtM1);
    final enchantedDenominator = _mod(den1 * _invSqrtAMinusD);

    final rotate = _isNeg(_mod(t * zInv));
    var xPrime = rotate ? iy : x;
    var yPrime = rotate ? ix : y;
    final zPrime = z;
    final denInv = rotate ? enchantedDenominator : den2;

    if (_isNeg(_mod(xPrime * zInv))) {
      yPrime = _mod(-yPrime);
    }
    var s = _mod(_mod(zPrime - yPrime) * denInv);
    if (_isNeg(s)) {
      s = _mod(-s);
    }
    return _leBigIntToBytes32(s);
  }

  /// RFC 9496 Section 4.3.3 Ristretto255 equality check.
  bool equalsRistretto(_EdPoint other) {
    final lhs1 = _mod(x * other.y);
    final rhs1 = _mod(y * other.x);
    final lhs2 = _mod(y * other.y);
    final rhs2 = _mod(x * other.x);
    return lhs1 == rhs1 || lhs2 == rhs2;
  }

  /// RFC 9496 Section 4.3.1 Ristretto255 DECODE. Returns null if invalid.
  static _EdPoint? decodeRistretto(Uint8List bytes) {
    if (bytes.length != 32) return null;
    final s = _bytesToLeBigInt(bytes);
    if (s >= _p || _isNeg(s)) return null;
    final ss = _mod(s * s);
    final u1 = _mod(BigInt.one - ss);
    final u2 = _mod(BigInt.one + ss);
    final u2Sq = _mod(u2 * u2);
    final v = _mod(_mod(-_d * _mod(u1 * u1)) - u2Sq);
    final inv = _invSqrt(BigInt.one, _mod(v * u2Sq));
    final denX = _mod(inv.value * u2);
    final denY = _mod(_mod(inv.value * denX) * v);
    var x = _mod(_mod(BigInt.two * s) * denX);
    if (_isNeg(x)) x = _mod(-x);
    final y = _mod(u1 * denY);
    final t = _mod(x * y);
    if (!inv.wasSquare || _isNeg(t) || y == BigInt.zero) {
      return null;
    }
    return _EdPoint(x, y, BigInt.one, t);
  }

  /// RFC 9496 Section 4.3.4 Elligator MAP(t).
  static _EdPoint _mapToPoint(BigInt r0) {
    final r = _mod(_sqrtM1 * _mod(r0 * r0));
    final ns = _mod(_mod(r + BigInt.one) * _oneMinusDSq);
    var c = _mod(-BigInt.one);
    final D = _mod(_mod(c - _mod(_d * r)) * _mod(r + _d));
    final sq = _invSqrt(ns, D);
    var s = sq.value;
    var sPrime = _mod(s * r0);
    if (!_isNeg(sPrime)) {
      sPrime = _mod(-sPrime);
    }
    if (!sq.wasSquare) {
      s = sPrime;
      c = r;
    }
    final nt = _mod(_mod(_mod(c * _mod(r - BigInt.one)) * _dMinusOneSq) - D);
    final sSq = _mod(s * s);
    final w0 = _mod(BigInt.two * _mod(s * D));
    final w1 = _mod(nt * _sqrtAdMinusOne);
    final w2 = _mod(BigInt.one - sSq);
    final w3 = _mod(BigInt.one + sSq);
    return _EdPoint(_mod(w0 * w3), _mod(w2 * w1), _mod(w1 * w3), _mod(w0 * w2));
  }

  /// RFC 9496 Section 4.3.4 FROM_UNIFORM_BYTES (64 bytes).
  static _EdPoint fromUniformBytes(Uint8List bytes64) {
    if (bytes64.length != 64) {
      throw ArgumentError('Expected 64 uniform bytes for Ristretto255');
    }
    final mask255 = (BigInt.one << 255) - BigInt.one;
    final r0 = _mod(_bytesToLeBigInt(bytes64.sublist(0, 32)) & mask255);
    final r1 = _mod(_bytesToLeBigInt(bytes64.sublist(32, 64)) & mask255);
    return _mapToPoint(r0).add(_mapToPoint(r1));
  }
}

// ---------------------------------------------------------------------------
// CPace (CPACE-RISTR255-SHA512, draft-irtf-cfrg-cpace-21) + Sync Pairing
// ---------------------------------------------------------------------------

final Uint8List _cpaceDsi = Uint8List.fromList(utf8.encode('CPaceRistretto255'));
final Uint8List _cpaceDsiIsk =
    Uint8List.fromList(utf8.encode('CPaceRistretto255_ISK'));
final Uint8List _cpaceMacDsi = Uint8List.fromList(utf8.encode('CPaceMac'));
const int _sha512BlockBytes = 128;

Uint8List _concatBytes(List<Uint8List> parts) {
  var total = 0;
  for (final p in parts) {
    total += p.length;
  }
  final out = Uint8List(total);
  var offset = 0;
  for (final p in parts) {
    out.setRange(offset, offset + p.length, p);
    offset += p.length;
  }
  return out;
}

Uint8List _sha512(Uint8List data) => SHA512Digest().process(data);

Uint8List _hmacSha512(Uint8List key, Uint8List data) {
  final mac = HMac(SHA512Digest(), 128)..init(KeyParameter(key));
  return mac.process(data);
}

Uint8List _hkdfSha512(Uint8List ikm, Uint8List salt, Uint8List info, int len) {
  final hkdf = HKDFKeyDerivator(SHA512Digest())
    ..init(HkdfParameters(ikm, len, salt, info));
  final out = Uint8List(len);
  hkdf.deriveKey(null, 0, out, 0);
  return out;
}

Uint8List _aesGcmEncrypt(
  Uint8List key,
  Uint8List nonce,
  Uint8List aad,
  Uint8List plaintext,
) {
  final cipher = GCMBlockCipher(AESEngine())
    ..init(true, AEADParameters(KeyParameter(key), 128, nonce, aad));
  return cipher.process(plaintext);
}

Uint8List _aesGcmDecrypt(
  Uint8List key,
  Uint8List nonce,
  Uint8List aad,
  Uint8List ciphertext,
) {
  final cipher = GCMBlockCipher(AESEngine())
    ..init(false, AEADParameters(KeyParameter(key), 128, nonce, aad));
  return cipher.process(ciphertext);
}

Uint8List _prependLen(Uint8List data) {
  final len = <int>[];
  var n = data.length;
  do {
    var b = n & 0x7f;
    n >>= 7;
    if (n > 0) b |= 0x80;
    len.add(b);
  } while (n > 0);
  return _concatBytes([Uint8List.fromList(len), data]);
}

Uint8List _lvCat(List<Uint8List> parts) =>
    _concatBytes(parts.map(_prependLen).toList());

Uint8List _generatorString(Uint8List prs, Uint8List ci, Uint8List sid) {
  final zpad = max(
    0,
    _sha512BlockBytes - _prependLen(prs).length - _prependLen(_cpaceDsi).length - 1,
  );
  return _lvCat([_cpaceDsi, prs, Uint8List(zpad), ci, sid]);
}

_EdPoint _calculateGenerator(Uint8List prs, Uint8List ci, Uint8List sid) =>
    _EdPoint.fromUniformBytes(_sha512(_generatorString(prs, ci, sid)));

Uint8List _randomBytes(int length) {
  final rng = Random.secure();
  return Uint8List.fromList(List<int>.generate(length, (_) => rng.nextInt(256)));
}

Uint8List _sampleScalar() {
  final s = _randomBytes(32);
  s[31] &= 0x0f;
  return s;
}

Uint8List _scalarMult(Uint8List y, _EdPoint g) =>
    g.scalarMult(_bytesToLeBigInt(y)).encodeRistretto();

Uint8List? _scalarMultVfy(Uint8List y, Uint8List X) {
  final pt = _EdPoint.decodeRistretto(X);
  if (pt == null || pt.equalsRistretto(_EdPoint.zero)) return null;
  final k = pt.scalarMult(_bytesToLeBigInt(y));
  if (k.equalsRistretto(_EdPoint.zero)) return null;
  return k.encodeRistretto();
}

Uint8List _deriveIsk(
  Uint8List sid,
  Uint8List sharedK,
  Uint8List pubA,
  Uint8List adA,
  Uint8List pubB,
  Uint8List adB,
) {
  return _sha512(
    _concatBytes([
      _lvCat([_cpaceDsiIsk, sid, sharedK]),
      _lvCat([pubA, adA]),
      _lvCat([pubB, adB]),
    ]),
  );
}

Uint8List _confirmationTag(
  Uint8List sid,
  Uint8List isk,
  Uint8List pub,
  Uint8List ad,
) {
  final macKey = _sha512(_concatBytes([_cpaceMacDsi, sid, isk]));
  return _hmacSha512(macKey, _lvCat([pub, ad]));
}

bool _bytesEqual(Uint8List a, Uint8List b) {
  if (a.length != b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff == 0;
}

class _DomainCtx {
  _DomainCtx(this.domain)
      : ci = _lvCat([
          Uint8List.fromList(utf8.encode(domain)),
          Uint8List.fromList(utf8.encode('A_sender')),
          Uint8List.fromList(utf8.encode('B_receiver')),
        ]),
        adSender = Uint8List.fromList(utf8.encode('$domain:sender')),
        adReceiver = Uint8List.fromList(utf8.encode('$domain:receiver')),
        saltPrefix = Uint8List.fromList(utf8.encode('$domain|')),
        bundleInfo = Uint8List.fromList(utf8.encode('$domain|bundle'));

  final String domain;
  final Uint8List ci;
  final Uint8List adSender;
  final Uint8List adReceiver;
  final Uint8List saltPrefix;
  final Uint8List bundleInfo;

  Uint8List deriveBundleKey(Uint8List sid, Uint8List isk) =>
      _hkdfSha512(isk, _concatBytes([saltPrefix, sid]), bundleInfo, 32);

  Uint8List buildBundleAad(Uint8List sid, Uint8List pubA, Uint8List pubB) =>
      _concatBytes([saltPrefix, sid, pubA, pubB]);
}

// ---------------------------------------------------------------------------
// JSON <-> WalletStateBundle helpers
// ---------------------------------------------------------------------------

WalletStateBundle _bundleFromJson(Map<String, dynamic> j) {
  final seedHex = j['seedHex'] as String?;
  final seed = (seedHex != null && seedHex.isNotEmpty)
      ? Uint8List.fromList(HEX.decode(seedHex))
      : Uint8List(0);
  final contacts = <ContactRecord>[];
  for (final raw in (j['contacts'] as List<dynamic>? ?? const [])) {
    final c = raw as Map<String, dynamic>;
    contacts.add(
      ContactRecord(
        id: (c['id'] as String?) ?? '',
        name: (c['name'] as String?) ?? '',
        paymentCode: (c['paymentCode'] as String?) ?? '',
        addresses: (c['addresses'] as List<dynamic>? ?? const [])
            .map((e) => e as String)
            .toList(),
        notes: (c['notes'] as String?) ?? '',
        updatedAtUnixMs: (c['updatedAtUnixMs'] as num?)?.toInt() ?? 0,
      ),
    );
  }
  final txNotes = <TxNoteRecord>[];
  for (final raw in (j['txNotes'] as List<dynamic>? ?? const [])) {
    final n = raw as Map<String, dynamic>;
    txNotes.add(
      TxNoteRecord(
        txid: (n['txid'] as String?) ?? '',
        note: (n['note'] as String?) ?? '',
        tags: (n['tags'] as List<dynamic>? ?? const [])
            .map((e) => e as String)
            .toList(),
        updatedAtUnixMs: (n['updatedAtUnixMs'] as num?)?.toInt() ?? 0,
      ),
    );
  }
  CustomerProfile? profile;
  if (j['customerProfile'] is Map<String, dynamic>) {
    final p = j['customerProfile'] as Map<String, dynamic>;
    profile = CustomerProfile(
      name: (p['name'] as String?) ?? '',
      email: (p['email'] as String?) ?? '',
      phone: (p['phone'] as String?) ?? '',
      shippingLine1: (p['shippingLine1'] as String?) ?? '',
      shippingLine2: (p['shippingLine2'] as String?) ?? '',
      shippingCity: (p['shippingCity'] as String?) ?? '',
      shippingRegion: (p['shippingRegion'] as String?) ?? '',
      shippingPostalCode: (p['shippingPostalCode'] as String?) ?? '',
      shippingCountry: (p['shippingCountry'] as String?) ?? '',
    );
  }
  final pendingGifts = <PendingGiftBundleRecord>[];
  for (final raw in (j['pendingGifts'] as List<dynamic>? ?? const [])) {
    final g = raw as Map<String, dynamic>;
    final privHex = (g['refundPrivkeyHex'] as String?) ?? '';
    pendingGifts.add(
      PendingGiftBundleRecord(
        claimId: (g['claimId'] as String?) ?? '',
        txid: (g['txid'] as String?) ?? '',
        vout: (g['vout'] as num?)?.toInt() ?? 0,
        amountAtoms: BigInt.parse((g['amountAtoms'] ?? '0').toString()),
        refundHeight: (g['refundHeight'] as num?)?.toInt() ?? 0,
        refundPrivkey: privHex.isNotEmpty
            ? Uint8List.fromList(HEX.decode(privHex))
            : Uint8List(0),
        theme: (g['theme'] as String?) ?? '',
        note: (g['note'] as String?) ?? '',
        deleteToken: (g['deleteToken'] as String?) ?? '',
        createdAtUnixMs: (g['createdAtUnixMs'] as num?)?.toInt() ?? 0,
      ),
    );
  }
  final blockedSenders = (j['blockedSenders'] as List<dynamic>? ?? const [])
      .map((e) => e as String)
      .toList();
  WalletPreferences? prefs;
  if (j['preferences'] is Map<String, dynamic>) {
    final pr = j['preferences'] as Map<String, dynamic>;
    prefs = WalletPreferences(
      activeNetwork: (pr['activeNetwork'] as String?) ?? '',
      displayUnit: (pr['displayUnit'] as String?) ?? '',
      customServerUrl: (pr['customServerUrl'] as String?) ?? '',
    );
  }
  final recipeHex = (j['encryptedRecipeVaultHex'] as String?) ?? '';
  return WalletStateBundle(
    schemaVersion: (j['schemaVersion'] as num?)?.toInt() ??
        walletStateBundleCurrentVersion,
    minReaderVersion: (j['minReaderVersion'] as num?)?.toInt() ??
        walletStateBundleCurrentVersion,
    seed: seed,
    contacts: contacts,
    txNotes: txNotes,
    customerProfile: profile,
    pendingGifts: pendingGifts,
    blockedSenders: blockedSenders,
    preferences: prefs,
    encryptedRecipeVault: recipeHex.isNotEmpty
        ? Uint8List.fromList(HEX.decode(recipeHex))
        : Uint8List(0),
    exportedAtUnixMs: (j['exportedAtUnixMs'] as num?)?.toInt() ?? 0,
  );
}

Map<String, dynamic> _bundleToJson(WalletStateBundle b) => <String, dynamic>{
      'schemaVersion': b.schemaVersion,
      'minReaderVersion': b.minReaderVersion,
      'seedHex': HEX.encode(b.seed),
      'contacts': b.contacts
          .map(
            (c) => <String, dynamic>{
              'id': c.id,
              'name': c.name,
              'paymentCode': c.paymentCode,
              'addresses': c.addresses,
              'notes': c.notes,
              'updatedAtUnixMs': c.updatedAtUnixMs,
            },
          )
          .toList(),
      'txNotes': b.txNotes
          .map(
            (n) => <String, dynamic>{
              'txid': n.txid,
              'note': n.note,
              'tags': n.tags,
              'updatedAtUnixMs': n.updatedAtUnixMs,
            },
          )
          .toList(),
      'customerProfile': b.customerProfile == null
          ? null
          : <String, dynamic>{
              'name': b.customerProfile!.name,
              'email': b.customerProfile!.email,
              'phone': b.customerProfile!.phone,
              'shippingLine1': b.customerProfile!.shippingLine1,
              'shippingLine2': b.customerProfile!.shippingLine2,
              'shippingCity': b.customerProfile!.shippingCity,
              'shippingRegion': b.customerProfile!.shippingRegion,
              'shippingPostalCode': b.customerProfile!.shippingPostalCode,
              'shippingCountry': b.customerProfile!.shippingCountry,
            },
      'pendingGifts': b.pendingGifts
          .map(
            (g) => <String, dynamic>{
              'claimId': g.claimId,
              'txid': g.txid,
              'vout': g.vout,
              'amountAtoms': g.amountAtoms.toString(),
              'refundHeight': g.refundHeight,
              'refundPrivkeyHex': HEX.encode(g.refundPrivkey),
              'theme': g.theme,
              'note': g.note,
              'deleteToken': g.deleteToken,
              'createdAtUnixMs': g.createdAtUnixMs,
            },
          )
          .toList(),
      'blockedSenders': b.blockedSenders,
      'preferences': b.preferences == null
          ? null
          : <String, dynamic>{
              'activeNetwork': b.preferences!.activeNetwork,
              'displayUnit': b.preferences!.displayUnit,
              'customServerUrl': b.preferences!.customServerUrl,
            },
      'encryptedRecipeVaultHex': HEX.encode(b.encryptedRecipeVault),
      'exportedAtUnixMs': b.exportedAtUnixMs,
    };

// ---------------------------------------------------------------------------
// Live HTTP Pairing Bouncer Client (`/api/v1/pair/{sessionId}`)
// ---------------------------------------------------------------------------

class _BouncerClient {
  _BouncerClient(this.baseUrl) : _client = http.Client();
  final String baseUrl;
  final http.Client _client;

  void close() => _client.close();

  Future<int> postMessage(
    String sessionId,
    String role,
    String kind,
    Object envelope,
  ) async {
    for (var attempt = 0; attempt < 5; attempt++) {
      final res = await _client.post(
        Uri.parse('$baseUrl/api/v1/pair/$sessionId'),
        headers: const {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: jsonEncode({
          'role': role,
          'kind': kind,
          'envelope': envelope,
        }),
      );
      if (res.statusCode != 429) {
        return res.statusCode;
      }
      await Future<void>.delayed(const Duration(milliseconds: 1100));
    }
    return 429;
  }

  Future<({int status, List<Map<String, dynamic>> messages})> pollMessages(
    String sessionId,
    String role,
    int after,
  ) async {
    final res = await _client.get(
      Uri.parse('$baseUrl/api/v1/pair/$sessionId?role=$role&after=$after'),
      headers: const {'Accept': 'application/json'},
    );
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return (status: res.statusCode, messages: const <Map<String, dynamic>>[]);
    }
    final decoded = jsonDecode(res.body) as Map<String, dynamic>;
    final raw = (decoded['messages'] as List<dynamic>? ?? const []);
    final out = <Map<String, dynamic>>[];
    for (final item in raw) {
      if (item is Map<String, dynamic> &&
          item['role'] != role &&
          (item['seq'] as num?) != null &&
          (item['seq'] as num).toInt() > after) {
        out.add(item);
      }
    }
    return (status: res.statusCode, messages: out);
  }

  Future<void> deleteSession(String sessionId) async {
    try {
      await _client.delete(Uri.parse('$baseUrl/api/v1/pair/$sessionId'));
    } catch (_) {}
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

Future<Map<String, dynamic>> _cmdPairSend(Map<String, dynamic> req) async {
  final bouncerUrl = req['bouncerUrl'] as String;
  final sessionId = req['sessionId'] as String;
  var pin = req['pin'] as String;
  final appDomain = (req['appDomain'] as String?) ?? 'vase-pair/v1';
  final timeoutMs = (req['timeoutMs'] as num?)?.toInt() ?? 15000;
  final bundle = _bundleFromJson(req['bundle'] as Map<String, dynamic>);
  final framedPayload = encodeVasePairingPayload(bundle);

  final ctx = _DomainCtx(appDomain);
  final client = _BouncerClient(bouncerUrl);
  final deadline = DateTime.now().add(Duration(milliseconds: timeoutMs));
  var lastSeq = 0;
  Uint8List? attemptSid;
  Uint8List? attemptYaScalar;
  Uint8List? attemptYaPoint;

  try {
    while (DateTime.now().isBefore(deadline)) {
      final poll = await client.pollMessages(sessionId, 'sender', lastSeq);
      if (poll.status == 404 && lastSeq > 0) {
        return {'ok': false, 'reason': 'expired'};
      }
      for (final msg in poll.messages) {
        final seq = (msg['seq'] as num).toInt();
        if (seq > lastSeq) lastSeq = seq;
        final kind = msg['kind'] as String;
        if (kind == 'pair-hello') {
          final sid = _randomBytes(16);
          final ya = _sampleScalar();
          final g = _calculateGenerator(
            Uint8List.fromList(utf8.encode(pin)),
            ctx.ci,
            sid,
          );
          final pubA = _scalarMult(ya, g);
          attemptSid = sid;
          attemptYaScalar = ya;
          attemptYaPoint = pubA;
          await client.postMessage(sessionId, 'sender', 'hello-reply', {
            'ok': true,
            'sid': HEX.encode(sid),
            'Ya': HEX.encode(pubA),
          });
        } else if (kind == 'pair-confirm') {
          final env = msg['envelope'] as Map<String, dynamic>? ?? const {};
          final reqSidHex = env['sid'] as String? ?? '';
          if (attemptSid == null ||
              attemptYaScalar == null ||
              attemptYaPoint == null ||
              reqSidHex != HEX.encode(attemptSid)) {
            await client.postMessage(sessionId, 'sender', 'confirm-reply', {
              'ok': false,
              'reason': 'stale',
            });
            continue;
          }
          final pubB = Uint8List.fromList(HEX.decode(env['Yb'] as String? ?? ''));
          final tagB = Uint8List.fromList(HEX.decode(env['Tb'] as String? ?? ''));
          final sharedK =
              pubB.length == 32 ? _scalarMultVfy(attemptYaScalar, pubB) : null;
          final isk = sharedK != null
              ? _deriveIsk(
                  attemptSid,
                  sharedK,
                  attemptYaPoint,
                  ctx.adSender,
                  pubB,
                  ctx.adReceiver,
                )
              : null;
          final confirmed = isk != null &&
              tagB.length == 64 &&
              _bytesEqual(
                tagB,
                _confirmationTag(attemptSid, isk, pubB, ctx.adReceiver),
              );
          if (!confirmed) {
            await client.postMessage(sessionId, 'sender', 'confirm-reply', {
              'ok': false,
              'reason': 'pin-mismatch',
            });
            return {'ok': false, 'reason': 'pin-mismatch'};
          }
          final nonce = _randomBytes(12);
          final key = ctx.deriveBundleKey(attemptSid, isk);
          final aad = ctx.buildBundleAad(attemptSid, attemptYaPoint, pubB);
          final ct = _aesGcmEncrypt(key, nonce, aad, framedPayload);
          final tagA =
              _confirmationTag(attemptSid, isk, attemptYaPoint, ctx.adSender);
          await client.postMessage(sessionId, 'sender', 'confirm-reply', {
            'ok': true,
            'Ta': HEX.encode(tagA),
            'nonce': HEX.encode(nonce),
            'ciphertext': HEX.encode(ct),
          });
          return {'ok': true, 'outcome': 'sent'};
        }
      }
      await Future<void>.delayed(const Duration(milliseconds: 40));
    }
    return {'ok': false, 'reason': 'expired'};
  } finally {
    client.close();
  }
}

Future<Map<String, dynamic>> _cmdPairReceive(Map<String, dynamic> req) async {
  final bouncerUrl = req['bouncerUrl'] as String;
  final sessionId = req['sessionId'] as String;
  final pin = req['pin'] as String;
  final appDomain = (req['appDomain'] as String?) ?? 'vase-pair/v1';
  final timeoutMs = (req['timeoutMs'] as num?)?.toInt() ?? 15000;

  final ctx = _DomainCtx(appDomain);
  final client = _BouncerClient(bouncerUrl);
  final deadline = DateTime.now().add(Duration(milliseconds: timeoutMs));
  var lastSeq = 0;

  Future<Map<String, dynamic>?> waitFor(String expectedKind) async {
    while (DateTime.now().isBefore(deadline)) {
      final poll = await client.pollMessages(sessionId, 'receiver', lastSeq);
      if (poll.status == 404) return null;
      for (final msg in poll.messages) {
        final seq = (msg['seq'] as num).toInt();
        if (seq > lastSeq) lastSeq = seq;
        if (msg['kind'] == expectedKind) {
          return msg['envelope'] as Map<String, dynamic>?;
        }
      }
      await Future<void>.delayed(const Duration(milliseconds: 40));
    }
    return null;
  }

  try {
    final postHello = await client.postMessage(
      sessionId,
      'receiver',
      'pair-hello',
      const <String, dynamic>{},
    );
    if (postHello >= 400) {
      return {'ok': false, 'reason': 'failed', 'status': postHello};
    }

    final helloReply = await waitFor('hello-reply');
    if (helloReply == null || helloReply['ok'] != true) {
      return {
        'ok': false,
        'reason': helloReply?['reason'] ?? 'expired',
      };
    }

    final sid = Uint8List.fromList(HEX.decode(helloReply['sid'] as String));
    final pubA = Uint8List.fromList(HEX.decode(helloReply['Ya'] as String));
    final yb = _sampleScalar();
    final g = _calculateGenerator(
      Uint8List.fromList(utf8.encode(pin)),
      ctx.ci,
      sid,
    );
    final pubB = _scalarMult(yb, g);
    final sharedK = _scalarMultVfy(yb, pubA);
    if (sharedK == null) {
      return {'ok': false, 'reason': 'failed'};
    }
    final isk = _deriveIsk(sid, sharedK, pubA, ctx.adSender, pubB, ctx.adReceiver);
    final tagB = _confirmationTag(sid, isk, pubB, ctx.adReceiver);

    final postConfirm = await client.postMessage(
      sessionId,
      'receiver',
      'pair-confirm',
      {
        'sid': HEX.encode(sid),
        'Yb': HEX.encode(pubB),
        'Tb': HEX.encode(tagB),
      },
    );
    if (postConfirm >= 400) {
      return {'ok': false, 'reason': 'failed', 'status': postConfirm};
    }

    final confirmReply = await waitFor('confirm-reply');
    if (confirmReply == null || confirmReply['ok'] != true) {
      return {
        'ok': false,
        'reason': confirmReply?['reason'] ?? 'expired',
      };
    }

    final tagA = Uint8List.fromList(HEX.decode(confirmReply['Ta'] as String));
    final expectedTagA = _confirmationTag(sid, isk, pubA, ctx.adSender);
    if (!_bytesEqual(tagA, expectedTagA)) {
      return {'ok': false, 'reason': 'pin-mismatch'};
    }

    final nonce =
        Uint8List.fromList(HEX.decode(confirmReply['nonce'] as String));
    final ciphertext =
        Uint8List.fromList(HEX.decode(confirmReply['ciphertext'] as String));
    final key = ctx.deriveBundleKey(sid, isk);
    final aad = ctx.buildBundleAad(sid, pubA, pubB);
    Uint8List plaintext;
    try {
      plaintext = _aesGcmDecrypt(key, nonce, aad, ciphertext);
    } catch (_) {
      return {'ok': false, 'reason': 'decrypt-failed'};
    }

    await client.deleteSession(sessionId);
    final decoded = decodeVasePairingPayload(plaintext);
    return {
      'ok': true,
      'isLegacyJson': decoded.isLegacyJson,
      'legacyCheckpoint': decoded.legacyCheckpoint,
      'bundle': _bundleToJson(decoded.bundle),
    };
  } finally {
    client.close();
  }
}

Map<String, dynamic> _cmdEnvelopeUnlock(Map<String, dynamic> req) {
  final scope = WalletScope.fromJson(req['scope'] as Map<String, dynamic>);
  final envelope =
      WalletEnvelope.fromJson(req['envelope'] as Map<String, dynamic>);
  final secret = decodeOpaqueExportKey(req['exportKeyB64Url'] as String);
  final credential = WalletWrapCredential(
    kind: wrapKindOpaque,
    credentialId: req['credentialId'] as String,
    keyEpoch: (req['keyEpoch'] as num).toInt(),
    secret: secret,
  );
  try {
    final unlocked = unlockWalletEnvelope(scope, envelope, credential);
    try {
      Map<String, dynamic>? bundleJson;
      if (unlocked.stateBytes != null) {
        final decoded = WalletStateBundle.fromBuffer(unlocked.stateBytes!);
        bundleJson = _bundleToJson(decoded);
      }
      Map<String, dynamic>? updatedEnvelopeJson;
      if (req['updateBundle'] is Map<String, dynamic>) {
        final nextBundle =
            _bundleFromJson(req['updateBundle'] as Map<String, dynamic>);
        final updated = updateWalletEnvelopeState(
          scope,
          envelope,
          unlocked,
          nextBundle.toBuffer(),
        );
        updatedEnvelopeJson = updated.toJson();
      }
      return {
        'ok': true,
        'seedHex': HEX.encode(unlocked.seed),
        'hasState': unlocked.stateBytes != null,
        'bundle': bundleJson,
        'updatedEnvelope': ?updatedEnvelopeJson,
      };
    } finally {
      unlocked.clearSecrets();
    }
  } on WalletEnvelopeUnlockException catch (e) {
    return {'ok': false, 'errorType': 'unlock', 'message': e.message};
  } on InvalidWalletEnvelopeException catch (e) {
    return {'ok': false, 'errorType': 'invalid', 'message': e.message};
  } finally {
    credential.clearSecrets();
  }
}

Map<String, dynamic> _cmdLrc1Encode(Map<String, dynamic> req) {
  try {
    final seed = Uint8List.fromList(HEX.decode(req['seedHex'] as String));
    final code = encodeCodex32(
      threshold: (req['threshold'] as num?)?.toInt() ?? 0,
      identifier: (req['identifier'] as String?) ?? 'vase',
      secret: seed,
    );
    return {'ok': true, 'code': code};
  } on Codex32Exception catch (e) {
    return {'ok': false, 'code': e.code};
  }
}

Map<String, dynamic> _cmdLrc1Decode(Map<String, dynamic> req) {
  try {
    final share = decodeCodex32(req['code'] as String);
    return {
      'ok': true,
      'threshold': share.threshold,
      'identifier': share.identifier,
      'index': share.index,
      'seedHex': share.seed == null ? null : HEX.encode(share.seed!),
    };
  } on Codex32Exception catch (e) {
    return {'ok': false, 'code': e.code};
  }
}

Map<String, dynamic> _cmdLrc1Split(Map<String, dynamic> req) {
  try {
    final seed = Uint8List.fromList(HEX.decode(req['seedHex'] as String));
    final threshold = (req['threshold'] as num).toInt();
    final identifier = (req['identifier'] as String?) ?? 'vase';
    final indices = (req['indices'] as List<dynamic>)
        .map((e) => e as String)
        .toList();
    final shares = splitCodex32(
      secret: seed,
      threshold: threshold,
      identifier: identifier,
      indices: indices,
      randomBytes: _randomBytes,
    );
    return {'ok': true, 'shares': shares};
  } on Codex32Exception catch (e) {
    return {'ok': false, 'code': e.code};
  }
}

Map<String, dynamic> _cmdLrc1Recover(Map<String, dynamic> req) {
  try {
    final shares = (req['shares'] as List<dynamic>)
        .map((e) => e as String)
        .toList();
    final secret = recoverCodex32(shares);
    return {'ok': true, 'seedHex': HEX.encode(secret)};
  } on Codex32Exception catch (e) {
    return {'ok': false, 'code': e.code};
  }
}

Future<void> main(List<String> args) async {
  if (args.isEmpty) {
    stderr.writeln('Usage: dart run tool/vase_interop_cli.dart <command>');
    exit(2);
  }
  final cmd = args.first;
  final rawInput = await stdin.transform(utf8.decoder).join();
  final req = rawInput.trim().isEmpty
      ? <String, dynamic>{}
      : jsonDecode(rawInput) as Map<String, dynamic>;

  Map<String, dynamic> result;
  switch (cmd) {
    case 'pair-send':
      result = await _cmdPairSend(req);
    case 'pair-receive':
      result = await _cmdPairReceive(req);
    case 'envelope-unlock':
      result = _cmdEnvelopeUnlock(req);
    case 'lrc1-encode':
      result = _cmdLrc1Encode(req);
    case 'lrc1-decode':
      result = _cmdLrc1Decode(req);
    case 'lrc1-split':
      result = _cmdLrc1Split(req);
    case 'lrc1-recover':
      result = _cmdLrc1Recover(req);
    default:
      stderr.writeln('Unknown command: $cmd');
      exit(2);
  }
  stdout.writeln(jsonEncode(result));
}
