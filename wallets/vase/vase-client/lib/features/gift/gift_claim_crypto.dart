import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart' show atomsToXpi;
import 'package:pointycastle/export.dart';

const String giftClaimOrigin = 'https://xpi.cash';
const String giftClaimPath = '/c';
const String giftClaimVersion = '1';
const int giftClaimNoteMaxLength = 160;
const int giftClaimDefaultExpiryBlocks = 7 * 24 * 30; // ~7 days at 2-min blocks
const int giftClaimShortTtlSeconds = 14 * 24 * 60 * 60;
const List<String> giftClaimValidNetworks = ['mainnet', 'testnet', 'regtest'];
const List<String> giftClaimThemes = [
  'lotus',
  'red-envelope',
  'gold-seal',
  'celebration',
];
const String giftClaimDefaultTheme = 'lotus';

final Uint8List _giftPinAad = Uint8List.fromList(
  utf8.encode('lotus/gift-claim/ek/v1'),
);
final Uint8List _claimOuterInfo = Uint8List.fromList(
  utf8.encode('lotus/claim-outer/v1'),
);
final Uint8List _claimInnerInfo = Uint8List.fromList(
  utf8.encode('lotus/claim-inner/v1'),
);

final _secp256k1 = ECDomainParameters('secp256k1');
final _b64UrlRe = RegExp(r'^[A-Za-z0-9_-]+$');
final _hex64Re = RegExp(r'^[0-9a-f]{64}$');
final _pin4Re = RegExp(r'^\d{4}$');
final _outpointRe = RegExp(r'^([0-9a-f]{64}):(\d+)$', caseSensitive: false);
final _shortPathRe = RegExp(r'^/(?:c|claim)/([A-Za-z0-9_-]{6,32})/?$');

String bytesToBase64Url(Uint8List bytes) =>
    base64Url.encode(bytes).replaceAll('=', '');

Uint8List base64UrlToBytes(String text, [int? expectedLength]) {
  if (!_b64UrlRe.hasMatch(text)) {
    throw const FormatException('Malformed base64url field in gift link.');
  }
  final padded = base64Url.normalize(text);
  final out = Uint8List.fromList(base64Url.decode(padded));
  if (expectedLength != null && out.length != expectedLength) {
    throw FormatException(
      'Expected $expectedLength bytes in gift link field, got ${out.length}.',
    );
  }
  return out;
}

Uint8List _secureRandomBytes(int length, [Random? rng]) {
  final r = rng ?? Random.secure();
  return Uint8List.fromList(List<int>.generate(length, (_) => r.nextInt(256)));
}

/// Derives the 32-byte x-only BIP-340 public key for a 32-byte secret scalar.
Uint8List xOnlyPubkeyFromSecret(Uint8List secret) {
  if (secret.length != 32) {
    throw ArgumentError('Secret key must be 32 bytes.');
  }
  final scalar = secret.fold<BigInt>(
    BigInt.zero,
    (acc, b) => (acc << 8) | BigInt.from(b),
  );
  if (scalar <= BigInt.zero || scalar >= _secp256k1.n) {
    throw ArgumentError('Invalid secp256k1 secret scalar.');
  }
  final point = (_secp256k1.G * scalar)!;
  final encoded = point.getEncoded(true);
  return Uint8List.fromList(encoded.sublist(1, 33));
}

/// Redacts `#k`, `#ek`, and `/c/<id>#<secret>` secret material from any string
/// before logging, displaying errors, or attaching to Sentry breadcrumbs.
String redactGiftSecret(String text) {
  return text
      .replaceAllMapped(
        RegExp(r'([#&?](?:e?k)=)[^&\s]+', caseSensitive: false),
        (m) => '${m.group(1)}[REDACTED]',
      )
      .replaceAllMapped(
        RegExp(r'(\/(?:c|claim)\/[A-Za-z0-9_-]{6,32}#)[^\s]+', caseSensitive: false),
        (m) => '${m.group(1)}[REDACTED]',
      );
}

String normalizeGiftTheme(String? theme) {
  final clean = (theme ?? '').trim().toLowerCase();
  return giftClaimThemes.contains(clean) ? clean : giftClaimDefaultTheme;
}

String generateRandomGiftPin([Random? rng]) {
  final r = rng ?? Random.secure();
  return r.nextInt(10000).toString().padLeft(4, '0');
}

String normalizeGiftPin(String pin) {
  final clean = pin.trim();
  if (!_pin4Re.hasMatch(clean)) {
    throw const FormatException('PIN must be exactly 4 digits.');
  }
  return clean;
}

Uint8List _hkdfSha256(
  Uint8List ikm,
  Uint8List salt,
  Uint8List info,
  int length,
) {
  final hkdf = HKDFKeyDerivator(SHA256Digest())
    ..init(HkdfParameters(ikm, length, salt, info));
  final out = Uint8List(length);
  hkdf.deriveKey(null, 0, out, 0);
  return out;
}

Uint8List _pbkdf2Sha256(Uint8List ikm, Uint8List salt, int iterations, int len) {
  final derivator = PBKDF2KeyDerivator(HMac(SHA256Digest(), 64))
    ..init(Pbkdf2Parameters(salt, iterations, len));
  return derivator.process(ikm);
}

Uint8List _aesGcmEncrypt(
  Uint8List key,
  Uint8List iv,
  Uint8List aad,
  Uint8List plaintext,
) {
  final cipher = GCMBlockCipher(AESEngine())
    ..init(true, AEADParameters(KeyParameter(key), 128, iv, aad));
  return cipher.process(plaintext);
}

Uint8List _aesGcmDecrypt(
  Uint8List key,
  Uint8List iv,
  Uint8List aad,
  Uint8List ciphertext,
) {
  final cipher = GCMBlockCipher(AESEngine())
    ..init(false, AEADParameters(KeyParameter(key), 128, iv, aad));
  return cipher.process(ciphertext);
}

/// Encrypts a 32-byte claim secret key with a 4-digit PIN (PBKDF2-SHA256
/// 100k iterations + AES-256-GCM, AAD `lotus/gift-claim/ek/v1`), returning
/// `base64url(salt16 || iv12 || ct+tag)`.
String encryptClaimSecretWithPin(
  Uint8List claimSecretBytes,
  String pin, {
  Uint8List Function(int length)? randomBytes,
}) {
  if (claimSecretBytes.length != 32) {
    throw ArgumentError('claimSecretBytes must be 32 bytes.');
  }
  final cleanPin = normalizeGiftPin(pin);
  final rand = randomBytes ?? (n) => _secureRandomBytes(n);
  final salt = rand(16);
  final iv = rand(12);
  final key = _pbkdf2Sha256(
    Uint8List.fromList(utf8.encode(cleanPin)),
    salt,
    100000,
    32,
  );
  try {
    final ct = _aesGcmEncrypt(key, iv, _giftPinAad, claimSecretBytes);
    return bytesToBase64Url(Uint8List.fromList([...salt, ...iv, ...ct]));
  } finally {
    key.fillRange(0, key.length, 0);
  }
}

/// Decrypts `&ek=` (`salt16 || iv12 || ct+tag`) using the 4-digit PIN.
Uint8List decryptClaimSecretWithPin(String encryptedB64Url, String pin) {
  final cleanPin = normalizeGiftPin(pin);
  final blob = base64UrlToBytes(encryptedB64Url);
  if (blob.length < 16 + 12 + 32 + 16) {
    throw const FormatException('Malformed PIN-encrypted gift payload.');
  }
  final salt = Uint8List.sublistView(blob, 0, 16);
  final iv = Uint8List.sublistView(blob, 16, 28);
  final ct = Uint8List.sublistView(blob, 28);
  final key = _pbkdf2Sha256(
    Uint8List.fromList(utf8.encode(cleanPin)),
    salt,
    100000,
    32,
  );
  try {
    final secret = _aesGcmDecrypt(key, iv, _giftPinAad, ct);
    if (secret.length != 32) {
      throw const FormatException('Decrypted claim key has invalid length.');
    }
    return secret;
  } on InvalidCipherTextException {
    throw const FormatException('Incorrect 4-digit PIN.');
  } finally {
    key.fillRange(0, key.length, 0);
  }
}

// ---------------------------------------------------------------------------
// Two-Layer Blind Envelope (/api/v1/claims + https://xpi.cash/c/<id>#<secret>)
// Byte-for-byte compatible with wallets/vase-web/src/gift-claim.js.

class TwoLayerOuterPayload {
  const TwoLayerOuterPayload({
    required this.theme,
    required this.senderName,
    required this.amountAtoms,
    required this.messagePreview,
    required this.pinRequired,
  });

  final String theme;
  final String senderName;
  final BigInt amountAtoms;
  final String messagePreview;
  final bool pinRequired;
}

class TwoLayerInnerPayload {
  const TwoLayerInnerPayload({
    required this.network,
    required this.claimSecretBytes,
    required this.claimPubkeyHex,
    required this.refundPubkeyBytes,
    required this.refundPubkeyHex,
    required this.refundHeight,
    required this.txid,
    required this.vout,
    required this.senderPaymentCode,
    required this.senderName,
    required this.note,
  });

  final String network;
  final Uint8List claimSecretBytes;
  final String claimPubkeyHex;
  final Uint8List refundPubkeyBytes;
  final String refundPubkeyHex;
  final BigInt refundHeight;
  final String txid;
  final int vout;
  final String senderPaymentCode;
  final String senderName;
  final String note;
}

Uint8List _deriveTwoLayerInnerKey(
  Uint8List urlSecretBytes,
  Uint8List innerSalt,
  String pin,
) {
  if (pin.isEmpty) {
    return _hkdfSha256(urlSecretBytes, innerSalt, _claimInnerInfo, 32);
  }
  final cleanPin = normalizeGiftPin(pin);
  final pinBytes = utf8.encode(cleanPin);
  final ikm = Uint8List.fromList([...urlSecretBytes, ...pinBytes]);
  try {
    return _pbkdf2Sha256(ikm, innerSalt, 100000, 32);
  } finally {
    ikm.fillRange(0, ikm.length, 0);
  }
}

/// Encrypts a two-layer blind envelope for `POST /api/v1/claims` matching
/// `encryptTwoLayerClaimBlob` in `wallets/vase-web/src/gift-claim.js`.
String encryptTwoLayerClaimBlob({
  required Uint8List urlSecretBytes,
  required TwoLayerOuterPayload outerPayload,
  required String network,
  required Uint8List claimSecretBytes,
  required Uint8List refundPubkeyBytes,
  required BigInt refundHeight,
  required String txid,
  int vout = 0,
  String senderPaymentCode = '',
  String senderName = '',
  String note = '',
  String pin = '',
  Uint8List Function(int length)? randomBytes,
}) {
  if (urlSecretBytes.length != 16) {
    throw ArgumentError('urlSecretBytes must be 16 bytes.');
  }
  if (claimSecretBytes.length != 32) {
    throw ArgumentError('claimSecretBytes must be 32 bytes.');
  }
  if (refundPubkeyBytes.length != 32) {
    throw ArgumentError('refundPubkeyBytes must be 32 bytes.');
  }
  final rand = randomBytes ?? (n) => _secureRandomBytes(n);

  final outerSalt = rand(16);
  final outerIv = rand(12);
  final outerKey = _hkdfSha256(urlSecretBytes, outerSalt, _claimOuterInfo, 32);
  final Uint8List outerCt;
  try {
    final trimmedSender = outerPayload.senderName.trim();
    final trimmedMsg = outerPayload.messagePreview.trim();
    final outerPlain = Uint8List.fromList(
      utf8.encode(
        jsonEncode({
          'v': 2,
          'theme': normalizeGiftTheme(outerPayload.theme),
          'senderName': trimmedSender.length > 40
              ? trimmedSender.substring(0, 40)
              : trimmedSender,
          'amountAtoms': outerPayload.amountAtoms.toString(),
          'messagePreview': trimmedMsg.length > giftClaimNoteMaxLength
              ? trimmedMsg.substring(0, giftClaimNoteMaxLength)
              : trimmedMsg,
          'pinRequired': pin.isNotEmpty,
        }),
      ),
    );
    outerCt = _aesGcmEncrypt(outerKey, outerIv, _claimOuterInfo, outerPlain);
  } finally {
    outerKey.fillRange(0, outerKey.length, 0);
  }

  final innerSalt = rand(16);
  final innerIv = rand(12);
  final innerKey = _deriveTwoLayerInnerKey(urlSecretBytes, innerSalt, pin);
  final Uint8List innerCt;
  try {
    final innerPlain = Uint8List.fromList(
      utf8.encode(
        jsonEncode({
          'network': network,
          'claimKey': bytesToBase64Url(claimSecretBytes),
          'refundPubKey': bytesToBase64Url(refundPubkeyBytes),
          'refundHeight': refundHeight.toString(),
          'outpoint': '${txid.trim().toLowerCase()}:$vout',
          'senderPaymentCode': senderPaymentCode.trim(),
          'senderName': senderName.trim(),
          'note': note.trim(),
        }),
      ),
    );
    innerCt = _aesGcmEncrypt(innerKey, innerIv, _claimInnerInfo, innerPlain);
  } finally {
    innerKey.fillRange(0, innerKey.length, 0);
  }

  final container = jsonEncode({
    'v': 2,
    'os': bytesToBase64Url(outerSalt),
    'oi': bytesToBase64Url(outerIv),
    'oc': bytesToBase64Url(outerCt),
    'is': bytesToBase64Url(innerSalt),
    'ii': bytesToBase64Url(innerIv),
    'ic': bytesToBase64Url(innerCt),
  });
  return bytesToBase64Url(Uint8List.fromList(utf8.encode(container)));
}

Map<String, dynamic> _parseBlindContainer(String blob) {
  final rawBytes = base64UrlToBytes(blob);
  final decoded = jsonDecode(utf8.decode(rawBytes));
  if (decoded is! Map<String, dynamic> ||
      decoded['v'] != 2 ||
      decoded['os'] is! String ||
      decoded['oi'] is! String ||
      decoded['oc'] is! String ||
      decoded['is'] is! String ||
      decoded['ii'] is! String ||
      decoded['ic'] is! String) {
    throw const FormatException('Malformed two-layer claim envelope.');
  }
  return decoded;
}

/// Decrypts only the outer layer using `#<url-secret>` to reveal the themed
/// envelope and amount before PIN entry.
TwoLayerOuterPayload decryptTwoLayerClaimOuter({
  required String blob,
  required Uint8List urlSecretBytes,
}) {
  if (urlSecretBytes.length != 16) {
    throw const FormatException('Invalid claim URL secret.');
  }
  final c = _parseBlindContainer(blob);
  final outerSalt = base64UrlToBytes(c['os'] as String, 16);
  final outerIv = base64UrlToBytes(c['oi'] as String, 12);
  final outerCt = base64UrlToBytes(c['oc'] as String);
  final outerKey = _hkdfSha256(urlSecretBytes, outerSalt, _claimOuterInfo, 32);
  final Uint8List plainBytes;
  try {
    plainBytes = _aesGcmDecrypt(outerKey, outerIv, _claimOuterInfo, outerCt);
  } on InvalidCipherTextException {
    throw const FormatException('Invalid or corrupted claim link secret.');
  } finally {
    outerKey.fillRange(0, outerKey.length, 0);
  }
  final outer = jsonDecode(utf8.decode(plainBytes)) as Map<String, dynamic>;
  return TwoLayerOuterPayload(
    theme: normalizeGiftTheme(outer['theme'] as String?),
    senderName: (outer['senderName'] as String?) ?? '',
    amountAtoms: BigInt.parse('${outer['amountAtoms']}'),
    messagePreview: (outer['messagePreview'] as String?) ?? '',
    pinRequired: outer['pinRequired'] == true,
  );
}

/// Decrypts the inner layer using `#<url-secret>` + optional 4-digit PIN.
TwoLayerInnerPayload decryptTwoLayerClaimInner({
  required String blob,
  required Uint8List urlSecretBytes,
  String pin = '',
}) {
  if (urlSecretBytes.length != 16) {
    throw const FormatException('Invalid claim URL secret.');
  }
  final c = _parseBlindContainer(blob);
  final innerSalt = base64UrlToBytes(c['is'] as String, 16);
  final innerIv = base64UrlToBytes(c['ii'] as String, 12);
  final innerCt = base64UrlToBytes(c['ic'] as String);
  final innerKey = _deriveTwoLayerInnerKey(urlSecretBytes, innerSalt, pin);
  final Uint8List plainBytes;
  try {
    plainBytes = _aesGcmDecrypt(innerKey, innerIv, _claimInnerInfo, innerCt);
  } on InvalidCipherTextException {
    throw FormatException(
      pin.isNotEmpty
          ? 'Incorrect 4-digit PIN.'
          : 'Failed to decrypt claim payload.',
    );
  } finally {
    innerKey.fillRange(0, innerKey.length, 0);
  }
  final inner = jsonDecode(utf8.decode(plainBytes)) as Map<String, dynamic>;
  final claimSecretBytes = base64UrlToBytes(inner['claimKey'] as String, 32);
  final refundPubkeyBytes = base64UrlToBytes(
    inner['refundPubKey'] as String,
    32,
  );
  final outpointMatch = _outpointRe.firstMatch('${inner['outpoint'] ?? ''}');
  if (outpointMatch == null) {
    claimSecretBytes.fillRange(0, claimSecretBytes.length, 0);
    throw const FormatException('Invalid outpoint in claim envelope.');
  }
  final claimPub = xOnlyPubkeyFromSecret(claimSecretBytes);
  return TwoLayerInnerPayload(
    network: '${inner['network'] ?? ''}',
    claimSecretBytes: claimSecretBytes,
    claimPubkeyHex: HEX.encode(claimPub).toLowerCase(),
    refundPubkeyBytes: refundPubkeyBytes,
    refundPubkeyHex: HEX.encode(refundPubkeyBytes).toLowerCase(),
    refundHeight: BigInt.parse('${inner['refundHeight']}'),
    txid: outpointMatch.group(1)!.toLowerCase(),
    vout: int.parse(outpointMatch.group(2)!),
    senderPaymentCode: (inner['senderPaymentCode'] as String?) ?? '',
    senderName: (inner['senderName'] as String?) ?? '',
    note: (inner['note'] as String?) ?? '',
  );
}

// ---------------------------------------------------------------------------
// Universal Link builders & parsers (short /c/<id>#<secret> + serverless #v=1)

String buildShortGiftClaimUrl({
  required String id,
  required Uint8List urlSecretBytes,
  String origin = giftClaimOrigin,
}) {
  final cleanId = id.trim();
  if (cleanId.isEmpty) throw ArgumentError('Short claim id is required.');
  if (urlSecretBytes.length != 16) {
    throw ArgumentError('urlSecretBytes must be 16 bytes.');
  }
  final baseOrigin = origin.replaceAll(RegExp(r'/+$'), '');
  return '$baseOrigin$giftClaimPath/${Uri.encodeComponent(cleanId)}#${bytesToBase64Url(urlSecretBytes)}';
}

String buildServerlessGiftClaimUrl({
  required String network,
  Uint8List? claimSecretBytes,
  String encryptedClaimSecret = '',
  Uint8List? claimPubkeyBytes,
  required Uint8List refundPubkeyBytes,
  required BigInt refundHeight,
  required String txid,
  int vout = 0,
  String note = '',
  String theme = giftClaimDefaultTheme,
  String senderPaymentCode = '',
  String senderName = '',
  String origin = giftClaimOrigin,
}) {
  if (!giftClaimValidNetworks.contains(network)) {
    throw ArgumentError('Invalid gift network: $network');
  }
  if (encryptedClaimSecret.isEmpty) {
    if (claimSecretBytes == null || claimSecretBytes.length != 32) {
      throw ArgumentError('claimSecretBytes must be 32 bytes.');
    }
  } else if (claimPubkeyBytes != null && claimPubkeyBytes.length != 32) {
    throw ArgumentError('claimPubkeyBytes must be 32 bytes.');
  }
  if (refundPubkeyBytes.length != 32) {
    throw ArgumentError('refundPubkeyBytes must be 32 bytes.');
  }
  final cleanTxid = txid.trim().toLowerCase();
  if (!_hex64Re.hasMatch(cleanTxid)) {
    throw ArgumentError('txid must be a 64-char lowercase hex string.');
  }
  if (vout < 0) throw RangeError('vout must be non-negative.');
  if (refundHeight <= BigInt.zero) {
    throw RangeError('refundHeight must be positive.');
  }

  final params = <String, String>{
    'v': giftClaimVersion,
    'n': network,
    if (encryptedClaimSecret.isNotEmpty) ...{
      'ek': encryptedClaimSecret,
      if (claimPubkeyBytes != null) 'c': bytesToBase64Url(claimPubkeyBytes),
    } else
      'k': bytesToBase64Url(claimSecretBytes!),
    'r': bytesToBase64Url(refundPubkeyBytes),
    'h': refundHeight.toString(),
    'o': '$cleanTxid:$vout',
  };
  final cleanTheme = normalizeGiftTheme(theme);
  if (cleanTheme != giftClaimDefaultTheme) params['t'] = cleanTheme;
  final cleanNote = note.trim();
  if (cleanNote.isNotEmpty) {
    params['m'] = cleanNote.length > giftClaimNoteMaxLength
        ? cleanNote.substring(0, giftClaimNoteMaxLength)
        : cleanNote;
  }
  final cleanCode = senderPaymentCode.trim();
  if (cleanCode.isNotEmpty) params['p'] = cleanCode;
  final cleanName = senderName.trim();
  if (cleanName.isNotEmpty) {
    params['fn'] = cleanName.length > 40 ? cleanName.substring(0, 40) : cleanName;
  }
  final query = Uri(queryParameters: params).query;
  final baseOrigin = origin.replaceAll(RegExp(r'/+$'), '');
  return '$baseOrigin$giftClaimPath#$query';
}

/// Formats the native share message with the 4-digit PIN outside the URL.
String formatGiftShareMessage({
  required BigInt amountAtoms,
  required String shareUrl,
  String pin = '',
  bool includePinInShare = true,
}) {
  final amountText = atomsToXpi(amountAtoms);
  final base = 'I sent you $amountText XPI on Lotus — tap to open: $shareUrl';
  if (pin.isNotEmpty && includePinInShare) {
    return '$base\nPIN: $pin';
  }
  return base;
}

/// Parsed Gift / Claim Universal Link (either short blind-envelope or serverless).
sealed class ParsedGiftClaimLink {
  const ParsedGiftClaimLink();
}

final class ParsedShortGiftClaimLink extends ParsedGiftClaimLink {
  const ParsedShortGiftClaimLink({
    required this.claimId,
    required this.urlSecretBytes,
  });

  final String claimId;
  final Uint8List urlSecretBytes;
}

final class ParsedServerlessGiftClaimLink extends ParsedGiftClaimLink {
  const ParsedServerlessGiftClaimLink({
    required this.version,
    required this.network,
    required this.pinProtected,
    required this.encryptedClaimSecret,
    required this.claimSecretBytes,
    required this.claimPubkeyHex,
    required this.refundPubkeyBytes,
    required this.refundPubkeyHex,
    required this.refundHeight,
    required this.txid,
    required this.vout,
    required this.note,
    required this.theme,
    required this.senderPaymentCode,
    required this.senderName,
  });

  final String version;
  final String network;
  final bool pinProtected;
  final String encryptedClaimSecret;
  final Uint8List? claimSecretBytes;
  final String claimPubkeyHex;
  final Uint8List refundPubkeyBytes;
  final String refundPubkeyHex;
  final BigInt refundHeight;
  final String txid;
  final int vout;
  final String note;
  final String theme;
  final String senderPaymentCode;
  final String senderName;
}

/// Returns true if [rawLink] looks like a Gift / Claim Universal Link
/// (`https://xpi.cash/c#...`, `https://xpi.cash/c/<id>#...`, or `/claim...#...`).
bool isGiftClaimLink(String rawLink) {
  final trimmed = rawLink.trim();
  if (trimmed.isEmpty) return false;
  final uri = Uri.tryParse(trimmed);
  if (uri == null || uri.fragment.isEmpty) return false;
  final path = uri.path;
  return path == '/c' ||
      path == '/claim' ||
      _shortPathRe.hasMatch(path);
}

/// Parses either a short blind-envelope link (`https://xpi.cash/c/<id>#<secret>`)
/// or a serverless `#v=1&...` link. Strictly rejects `?` query strings and
/// scheme URLs lacking `#fragment`.
ParsedGiftClaimLink parseGiftClaimLink(String rawInput) {
  final trimmed = rawInput.trim();
  if (trimmed.isEmpty) {
    throw const FormatException('Missing gift claim link.');
  }
  if (trimmed.startsWith('?')) {
    throw const FormatException(
      'Gift claim payload must be in #fragment, not query parameters.',
    );
  }
  final hashIdx = trimmed.indexOf('#');
  final hasScheme = RegExp(r'^[a-z][a-z0-9+.-]*://', caseSensitive: false)
      .hasMatch(trimmed);
  if (hasScheme && hashIdx < 0) {
    throw const FormatException(
      'Gift claim link must carry its payload in the #fragment.',
    );
  }

  if (hashIdx >= 0) {
    final beforeHash = trimmed.substring(0, hashIdx);
    final uri = Uri.tryParse(beforeHash);
    if (uri != null) {
      final shortMatch = _shortPathRe.firstMatch(uri.path);
      if (shortMatch != null) {
        final secretB64 = trimmed.substring(hashIdx + 1);
        final urlSecretBytes = base64UrlToBytes(secretB64, 16);
        return ParsedShortGiftClaimLink(
          claimId: shortMatch.group(1)!,
          urlSecretBytes: urlSecretBytes,
        );
      }
    }
  }

  final fragment = hashIdx >= 0 ? trimmed.substring(hashIdx + 1) : trimmed;
  if (fragment.isEmpty) {
    throw const FormatException('Gift claim link is missing its #fragment.');
  }
  final params = Uri.splitQueryString(fragment);
  final version = params['v'] ?? '';
  if (version != giftClaimVersion) {
    throw FormatException(
      'Unsupported gift claim version: ${version.isEmpty ? "missing" : version}',
    );
  }
  final network = params['n'] ?? '';
  if (!giftClaimValidNetworks.contains(network)) {
    throw FormatException(
      'Invalid gift network: ${network.isEmpty ? "missing" : network}',
    );
  }
  final kParam = params['k'] ?? '';
  final ekParam = params['ek'] ?? '';
  final cParam = params['c'] ?? '';
  final rParam = params['r'] ?? '';
  if (kParam.isEmpty && ekParam.isEmpty) {
    throw const FormatException('Gift claim link is missing claim key material.');
  }

  Uint8List? claimSecretBytes;
  var claimPubkeyHex = '';
  if (kParam.isNotEmpty) {
    claimSecretBytes = base64UrlToBytes(kParam, 32);
    claimPubkeyHex = HEX.encode(xOnlyPubkeyFromSecret(claimSecretBytes)).toLowerCase();
  } else if (cParam.isNotEmpty) {
    claimPubkeyHex = HEX.encode(base64UrlToBytes(cParam, 32)).toLowerCase();
  }
  final refundPubkeyBytes = base64UrlToBytes(rParam, 32);

  final hParam = params['h'] ?? '';
  if (!RegExp(r'^\d+$').hasMatch(hParam)) {
    throw const FormatException('Invalid refund_height in gift link.');
  }
  final refundHeight = BigInt.parse(hParam);
  if (refundHeight <= BigInt.zero) {
    throw const FormatException('refund_height must be positive.');
  }

  final oParam = params['o'] ?? '';
  final outpointMatch = _outpointRe.firstMatch(oParam);
  if (outpointMatch == null) {
    throw const FormatException('Invalid outpoint in gift link.');
  }
  final txid = outpointMatch.group(1)!.toLowerCase();
  final vout = int.parse(outpointMatch.group(2)!);

  final rawNote = (params['m'] ?? '').trim();
  final note = rawNote.length > giftClaimNoteMaxLength
      ? rawNote.substring(0, giftClaimNoteMaxLength)
      : rawNote;
  final theme = normalizeGiftTheme(params['t']);
  final senderPaymentCode = (params['p'] ?? '').trim();
  final rawName = (params['fn'] ?? '').trim();
  final senderName = rawName.length > 40 ? rawName.substring(0, 40) : rawName;

  return ParsedServerlessGiftClaimLink(
    version: version,
    network: network,
    pinProtected: ekParam.isNotEmpty && kParam.isEmpty,
    encryptedClaimSecret: ekParam,
    claimSecretBytes: claimSecretBytes,
    claimPubkeyHex: claimPubkeyHex,
    refundPubkeyBytes: refundPubkeyBytes,
    refundPubkeyHex: HEX.encode(refundPubkeyBytes).toLowerCase(),
    refundHeight: refundHeight,
    txid: txid,
    vout: vout,
    note: note,
    theme: theme,
    senderPaymentCode: senderPaymentCode,
    senderName: senderName,
  );
}
