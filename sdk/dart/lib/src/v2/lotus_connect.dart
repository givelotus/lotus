/// `browser-connect/1` Core primitive 3: `wallet_authenticate`
/// (`browser-connect-auth/1`, `docs/lotus/browser-connect.md`).
///
/// Chain-agnostic, zero-address-disclosure authentication using:
/// - Deterministic SLIP-0013 hardened derivation `m/13'/a'/b'/c'/d'` from
///   `SHA256(uint32_le(index) || UTF8(origin))`
/// - BIP-340 Schnorr signing over the tagged hash `"browser-connect-auth/1"`
/// - `lotus-auth://auth/v1?...` mobile deep-link/QR parsing with strict
///   same-origin HTTPS callback validation and `WalletAuthenticateResponse.result`
///   JSON encoding.
library;

import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:pointycastle/digests/sha256.dart';

import '../multichain/curve.dart' show signSchnorrBip340, verifySchnorrBip340;
import '../multichain/hd.dart';

const String browserConnectProtocol = 'browser-connect/1';
const String browserConnectAuthScheme = 'browser-connect-auth/1';
const String lotusAuthUriScheme = 'lotus-auth';
const String _retiredLotusMainnetCaip2 =
    'bip122:000000000abc0cde58ee7e919d3d4de1';

const Duration authFutureSkew = Duration(seconds: 60);
const Duration authMaxChallengeLifetime = Duration(minutes: 10);
const int authMaxStatementLength = 280;
const int authMinNonceLength = 32;
const int authMaxNonceLength = 128;

/// Canonical allowlist of standard `customerInfo` profile fields.
const Set<String> customerInfoFields = {
  'name',
  'email',
  'phone',
  'shippingAddress',
};

/// Allowed `wallet_authenticate` actions (`docs/lotus/browser-connect.md`).
enum WalletAuthenticateAction {
  login('login'),
  signup('signup'),
  link('link');

  const WalletAuthenticateAction(this.wireValue);
  final String wireValue;

  static WalletAuthenticateAction? tryParse(Object? value) {
    if (value is! String) return null;
    for (final action in values) {
      if (action.wireValue == value) return action;
    }
    return null;
  }
}

/// Error codes for `browser-connect/1` `wallet_authenticate`.
enum BrowserConnectAuthErrorCode {
  invalidRequest('invalid_request', 'Could not read this sign-in request.'),
  originMismatch(
    'origin_mismatch',
    'The callback address does not match the website origin.',
  ),
  expired('expired', 'The sign-in request expired. Please try again.'),
  unsupportedScope(
    'unsupported_scope',
    'This sign-in request asks for extra permissions that are not supported here.',
  ),
  userRejected('user_rejected', 'The sign-in request was declined.'),
  walletUnavailable(
    'wallet_unavailable',
    'Wallet is unavailable on this device.',
  );

  const BrowserConnectAuthErrorCode(this.wireCode, this.defaultMessage);
  final String wireCode;
  final String defaultMessage;
}

class BrowserConnectAuthException implements Exception {
  BrowserConnectAuthException(this.code, [String? message])
    : message = message ?? code.defaultMessage;

  final BrowserConnectAuthErrorCode code;
  final String message;

  Map<String, String> toJson() => {'code': code.wireCode, 'message': message};

  @override
  String toString() =>
      'BrowserConnectAuthException(${code.wireCode}): $message';
}

BrowserConnectAuthException _invalid([String? message]) =>
    BrowserConnectAuthException(
      BrowserConnectAuthErrorCode.invalidRequest,
      message,
    );

const Set<String> _loopbackHosts = {'localhost', '127.0.0.1', '::1'};
final RegExp _asciiOriginChars = RegExp(r'^[\x21-\x7e]+$');
final RegExp _noncePattern = RegExp(r'^[A-Za-z0-9_-]{32,128}$');
final RegExp _caip2Pattern = RegExp(r'^[a-z0-9-]{3,8}:[-a-zA-Z0-9]{1,32}$');
final RegExp _hex64Pattern = RegExp(r'^[0-9a-f]{64}$');
final RegExp _hex128Pattern = RegExp(r'^[0-9a-f]{128}$');
final RegExp _rfc3339UtcPattern = RegExp(
  r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$',
);
// C0/C1 controls, line/paragraph separators and bidirectional overrides.
final RegExp _forbiddenStatementPattern = RegExp(
  r'[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]',
);

String _serializeOriginUri(Uri uri) {
  final host = uri.host.contains(':') ? '[${uri.host}]' : uri.host;
  final defaultPort = uri.scheme == 'https' ? 443 : 80;
  final port = uri.hasPort && uri.port != defaultPort ? ':${uri.port}' : '';
  return '${uri.scheme}://$host$port';
}

/// Validates and returns the canonical ASCII origin (`scheme://host[:port]`).
/// Accepts `https:` everywhere, and `http:` on loopback (`localhost`,
/// `127.0.0.1`, `[::1]`) only when [allowLoopbackHttp] is true.
String normalizeAuthOrigin(Object? input, {bool allowLoopbackHttp = true}) {
  if (input is! String ||
      input.isEmpty ||
      input.length > 255 ||
      !_asciiOriginChars.hasMatch(input)) {
    throw _invalid('Invalid authentication origin.');
  }
  final uri = Uri.tryParse(input);
  if (uri == null ||
      !uri.hasScheme ||
      !uri.hasAuthority ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.path.isNotEmpty ||
      uri.hasQuery ||
      uri.hasFragment) {
    throw _invalid('Invalid authentication origin.');
  }
  if (uri.hasPort && (uri.port < 1 || uri.port > 65535)) {
    throw _invalid('Invalid authentication origin.');
  }
  final isHttps = uri.scheme == 'https';
  final isLoopback =
      allowLoopbackHttp &&
      uri.scheme == 'http' &&
      _loopbackHosts.contains(uri.host);
  if (!isHttps && !isLoopback) {
    throw _invalid('Sign in requires an HTTPS website.');
  }
  final serialized = _serializeOriginUri(uri);
  if (serialized != input) {
    throw _invalid('Invalid authentication origin.');
  }
  return serialized;
}

/// Host (plus non-default port) of a canonical origin.
String authOriginDomain(String origin, {bool allowLoopbackHttp = true}) {
  final canonical = normalizeAuthOrigin(
    origin,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  final uri = Uri.parse(canonical);
  final host = uri.host.contains(':') ? '[${uri.host}]' : uri.host;
  final defaultPort = uri.scheme == 'https' ? 443 : 80;
  final port = uri.hasPort && uri.port != defaultPort ? ':${uri.port}' : '';
  return '$host$port';
}

/// Format [value] as canonical integer-second RFC 3339 UTC (`YYYY-MM-DDTHH:MM:SSZ`).
String formatAuthTimestamp(DateTime value) {
  final utc = value.toUtc();
  return '${utc.year.toString().padLeft(4, '0')}-'
      '${utc.month.toString().padLeft(2, '0')}-'
      '${utc.day.toString().padLeft(2, '0')}T'
      '${utc.hour.toString().padLeft(2, '0')}:'
      '${utc.minute.toString().padLeft(2, '0')}:'
      '${utc.second.toString().padLeft(2, '0')}Z';
}

/// Parse a strict RFC 3339 UTC timestamp with `0..6` fractional digits.
DateTime parseAuthTimestamp(Object? value) {
  if (value is! String || !_rfc3339UtcPattern.hasMatch(value)) {
    throw _invalid('Invalid timestamp.');
  }
  final parsed = DateTime.tryParse(value);
  if (parsed == null) throw _invalid('Invalid timestamp.');
  final utc = parsed.toUtc();
  // Reject calendar rollovers like 2026-02-30.
  final expectedDate =
      '${utc.year.toString().padLeft(4, '0')}-'
      '${utc.month.toString().padLeft(2, '0')}-'
      '${utc.day.toString().padLeft(2, '0')}T'
      '${utc.hour.toString().padLeft(2, '0')}:'
      '${utc.minute.toString().padLeft(2, '0')}:'
      '${utc.second.toString().padLeft(2, '0')}';
  if (!value.startsWith(expectedDate)) {
    throw _invalid('Invalid timestamp.');
  }
  return utc;
}

void _validateCaip2(String chainId) {
  if (chainId == 'bip122:lotus' || chainId == _retiredLotusMainnetCaip2) {
    throw _invalid('This Lotus mainnet chain identifier is retired.');
  }
  if (!_caip2Pattern.hasMatch(chainId)) {
    throw _invalid('Invalid CAIP-2 chain identifier: $chainId');
  }
}

void _validateCustomerInfoFields(
  List<String> requestedFields,
  List<String> requiredFields,
) {
  final requestedSet = <String>{};
  for (final field in requestedFields) {
    if (!customerInfoFields.contains(field)) {
      throw _invalid('Unknown requested customerInfo field: $field');
    }
    requestedSet.add(field);
  }
  for (final field in requiredFields) {
    if (!customerInfoFields.contains(field)) {
      throw _invalid('Unknown required customerInfo field: $field');
    }
    if (!requestedSet.contains(field)) {
      throw _invalid(
        'Required field "$field" must be included in requestedFields.',
      );
    }
  }
}

/// Deterministic SLIP-0013 hardened derivation path components for an origin.
class Slip13Path {
  const Slip13Path({
    required this.origin,
    required this.index,
    required this.indices,
    required this.path,
  });

  final String origin;
  final int index;
  final List<int> indices;
  final String path;
}

/// SLIP-0013 hardened derivation path `m/13'/a'/b'/c'/d'` where `(a, b, c, d)`
/// are the first four 31-bit little-endian uint32 values of
/// `SHA256(uint32_le(index) || UTF8(origin))`.
Slip13Path slip13DerivationPath(
  String origin, {
  int index = 0,
  bool allowLoopbackHttp = true,
}) {
  if (index < 0 || index > 0xffffffff) {
    throw RangeError('SLIP-0013 index must be an unsigned 32-bit integer');
  }
  final canonical = normalizeAuthOrigin(
    origin,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  final originBytes = utf8.encode(canonical);
  final preimage = Uint8List(4 + originBytes.length);
  preimage[0] = index & 0xff;
  preimage[1] = (index >> 8) & 0xff;
  preimage[2] = (index >> 16) & 0xff;
  preimage[3] = (index >> 24) & 0xff;
  preimage.setRange(4, preimage.length, originBytes);

  final hash = SHA256Digest().process(preimage);
  int readU31Le(int offset) {
    final word =
        (hash[offset] & 0xff) |
        ((hash[offset + 1] & 0xff) << 8) |
        ((hash[offset + 2] & 0xff) << 16) |
        ((hash[offset + 3] & 0xff) << 24);
    return word & 0x7fffffff;
  }

  final a = readU31Le(0);
  final b = readU31Le(4);
  final c = readU31Le(8);
  final d = readU31Le(12);
  return Slip13Path(
    origin: canonical,
    index: index,
    indices: List<int>.unmodifiable([13, a, b, c, d]),
    path: "m/13'/$a'/$b'/$c'/$d'",
  );
}

/// Derived SLIP-0013 BIP-340 per-origin authentication keypair.
/// Call [dispose] as soon as signing is done.
class Slip13AuthKey {
  Slip13AuthKey._({
    required this.origin,
    required this.index,
    required this.path,
    required Uint8List secret,
    required Uint8List pubkeyBytes,
  }) : _secret = secret,
       _pubkeyBytes = pubkeyBytes,
       pubkeyHex = HEX.encode(pubkeyBytes);

  final String origin;
  final int index;
  final String path;
  final Uint8List _secret;
  final Uint8List _pubkeyBytes;

  /// 64-character lowercase hex 32-byte BIP-340 x-only public key.
  final String pubkeyHex;

  Uint8List get pubkeyBytes => Uint8List.fromList(_pubkeyBytes);
  Uint8List get secret => _secret;

  /// Overwrites the secret bytes in memory.
  void dispose() => _secret.fillRange(0, _secret.length, 0);
}

/// Derive the SLIP-0013 BIP-340 authentication keypair for [origin] from a
/// BIP-32 master seed (16–64 bytes, including 32-byte Codex32 `root32` or
/// 64-byte historical BIP-39 seeds).
Slip13AuthKey deriveSlip13AuthKey(
  List<int> seed,
  String origin, {
  int index = 0,
  bool allowLoopbackHttp = true,
}) {
  if (seed.length < 16 || seed.length > 64) {
    throw RangeError('Master seed must be 16–64 bytes');
  }
  final derivation = slip13DerivationPath(
    origin,
    index: index,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  final seedCopy = Uint8List.fromList(seed);
  try {
    final master = ChainHDKey.fromSeed(seedCopy);
    final node = master.derivePath(derivation.path);
    final key = node.key;
    if (key == null) {
      throw StateError('Could not derive SLIP-0013 key');
    }
    final secret = Uint8List.fromList(key.secretBytes);
    // Compressed SEC1 public key is 33 bytes (0x02/0x03 || 32-byte X);
    // BIP-340 x-only public key is the 32-byte X coordinate.
    final pubkey = Uint8List.fromList(key.publicKey.sublist(1, 33));
    return Slip13AuthKey._(
      origin: derivation.origin,
      index: index,
      path: derivation.path,
      secret: secret,
      pubkeyBytes: pubkey,
    );
  } finally {
    seedCopy.fillRange(0, seedCopy.length, 0);
  }
}

final RegExp _forbiddenTextPattern = RegExp(
  r'[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]',
);

List<String> _formatChainAddressLines(Map<String, String>? chainAddresses) {
  if (chainAddresses == null) return const <String>[];
  if (chainAddresses.isEmpty || chainAddresses.length > 16) {
    throw _invalid('chainAddresses must contain between 1 and 16 entries.');
  }
  final sortedKeys = chainAddresses.keys.toList()..sort();
  final lines = <String>[];
  for (final chainId in sortedKeys) {
    _validateCaip2(chainId);
    final addr = chainAddresses[chainId]!;
    if (addr.isEmpty ||
        addr.length > 256 ||
        addr.trim() != addr ||
        _forbiddenTextPattern.hasMatch(addr)) {
      throw _invalid('Invalid chainAddresses[$chainId].');
    }
    lines.add('chainAddress:$chainId=$addr');
  }
  return lines;
}

/// Compose the exact UTF-8 canonical challenge string
/// (`browser-connect-auth/1`, LF-delimited, no trailing newline),
/// appending sorted `chainAddress:<caip2>=<address>` lines when
/// [chainAddresses] is provided.
String canonicalAuthChallenge({
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  WalletAuthenticateAction action = WalletAuthenticateAction.login,
  Map<String, String>? chainAddresses,
  bool allowLoopbackHttp = true,
}) {
  final canonicalOrigin = normalizeAuthOrigin(
    origin,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  if (!_noncePattern.hasMatch(nonce)) {
    throw _invalid('Invalid authentication nonce.');
  }
  final issued = parseAuthTimestamp(issuedAt);
  final expires = parseAuthTimestamp(expiresAt);
  if (!expires.isAfter(issued)) {
    throw _invalid('Expiration time must be after issue time.');
  }
  if (expires.difference(issued) > authMaxChallengeLifetime) {
    throw _invalid('Authentication challenge lifetime exceeds 10 minutes.');
  }
  return [
    browserConnectAuthScheme,
    'origin:$canonicalOrigin',
    'nonce:$nonce',
    'issuedAt:$issuedAt',
    'expiresAt:$expiresAt',
    'action:${action.wireValue}',
    ..._formatChainAddressLines(chainAddresses),
  ].join('\n');
}

/// BIP-340 tagged hash `SHA256(SHA256(tag) || SHA256(tag) || payload)`.
Uint8List browserConnectTaggedHash(String tag, List<int> payload) {
  final sha = SHA256Digest();
  final tagHash = sha.process(Uint8List.fromList(utf8.encode(tag)));
  sha.reset();
  return sha.process(Uint8List.fromList([...tagHash, ...tagHash, ...payload]));
}

/// The 32-byte `challenge_digest` for `browser-connect-auth/1`.
Uint8List authChallengeDigest({
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  WalletAuthenticateAction action = WalletAuthenticateAction.login,
  Map<String, String>? chainAddresses,
  bool allowLoopbackHttp = true,
}) {
  final canonical = canonicalAuthChallenge(
    origin: origin,
    nonce: nonce,
    issuedAt: issuedAt,
    expiresAt: expiresAt,
    action: action,
    chainAddresses: chainAddresses,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  return browserConnectTaggedHash(
    browserConnectAuthScheme,
    utf8.encode(canonical),
  );
}

Uint8List _secureAux32() {
  final rng = Random.secure();
  return Uint8List.fromList(List<int>.generate(32, (_) => rng.nextInt(256)));
}

/// `WalletAuthenticateResponse.result` JSON payload
/// (`docs/lotus/browser-connect.md`).
///
/// [chainAddresses] is covered canonically by the BIP-340 challenge signature;
/// [customerInfo] is optional, unauthenticated wallet-supplied metadata.
class WalletAuthenticateResult {
  const WalletAuthenticateResult({
    required this.pubkey,
    required this.signature,
    required this.origin,
    required this.nonce,
    required this.issuedAt,
    required this.expiresAt,
    required this.action,
    this.chainAddresses,
    this.customerInfo,
  });

  final String pubkey;
  final String signature;
  final String origin;
  final String nonce;
  final String issuedAt;
  final String expiresAt;
  final WalletAuthenticateAction action;

  /// Optional wallet-supplied CAIP-2 -> address map covered by the BIP-340 signature.
  final Map<String, String>? chainAddresses;

  /// Optional, unauthenticated wallet-supplied customer profile metadata.
  final Map<String, Object?>? customerInfo;

  Map<String, Object?> toJson() => {
    'scheme': browserConnectAuthScheme,
    'pubkey': pubkey,
    'signature': signature,
    'origin': origin,
    'nonce': nonce,
    'issuedAt': issuedAt,
    'expiresAt': expiresAt,
    'action': action.wireValue,
    if (chainAddresses != null) 'chainAddresses': chainAddresses,
    if (customerInfo != null) 'customerInfo': customerInfo,
  };
}

/// Sign a `browser-connect-auth/1` challenge with the SLIP-0013 BIP-340 key
/// derived from [seed] for [origin]. Pass [auxRand] (32 bytes) only for
/// deterministic test vectors; production callers omit it for CSPRNG aux rand.
WalletAuthenticateResult signAuthChallenge({
  required List<int> seed,
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  WalletAuthenticateAction action = WalletAuthenticateAction.login,
  int index = 0,
  Uint8List? auxRand,
  DateTime? now,
  bool allowLoopbackHttp = true,
  Map<String, String>? chainAddresses,
  Map<String, Object?>? customerInfo,
}) {
  final issued = parseAuthTimestamp(issuedAt);
  final expires = parseAuthTimestamp(expiresAt);
  final current = (now ?? DateTime.now()).toUtc();
  if (!expires.isAfter(issued)) {
    throw _invalid('Expiration time must be after issue time.');
  }
  if (expires.difference(issued) > authMaxChallengeLifetime) {
    throw _invalid('Authentication challenge lifetime exceeds 10 minutes.');
  }
  if (issued.isAfter(current.add(authFutureSkew))) {
    throw _invalid('The sign-in request is dated in the future.');
  }
  if (!expires.isAfter(current)) {
    throw BrowserConnectAuthException(BrowserConnectAuthErrorCode.expired);
  }
  final digest = authChallengeDigest(
    origin: origin,
    nonce: nonce,
    issuedAt: issuedAt,
    expiresAt: expiresAt,
    action: action,
    chainAddresses: chainAddresses,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  final key = deriveSlip13AuthKey(
    seed,
    origin,
    index: index,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  try {
    final sigBytes = signSchnorrBip340(
      digest,
      key.secret,
      auxRand: auxRand ?? _secureAux32(),
    );
    return WalletAuthenticateResult(
      pubkey: key.pubkeyHex,
      signature: HEX.encode(sigBytes),
      origin: key.origin,
      nonce: nonce,
      issuedAt: issuedAt,
      expiresAt: expiresAt,
      action: action,
      chainAddresses: chainAddresses,
      customerInfo: customerInfo,
    );
  } finally {
    key.dispose();
  }
}

/// Verify a `browser-connect-auth/1` BIP-340 Schnorr signature.
bool verifyAuthChallenge({
  required String pubkey,
  required String signature,
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  WalletAuthenticateAction action = WalletAuthenticateAction.login,
  Map<String, String>? chainAddresses,
  bool allowLoopbackHttp = true,
}) {
  if (!_hex64Pattern.hasMatch(pubkey) || !_hex128Pattern.hasMatch(signature)) {
    return false;
  }
  try {
    final digest = authChallengeDigest(
      origin: origin,
      nonce: nonce,
      issuedAt: issuedAt,
      expiresAt: expiresAt,
      action: action,
      chainAddresses: chainAddresses,
      allowLoopbackHttp: allowLoopbackHttp,
    );
    return verifySchnorrBip340(
      Uint8List.fromList(HEX.decode(signature)),
      digest,
      Uint8List.fromList(HEX.decode(pubkey)),
    );
  } catch (_) {
    return false;
  }
}

/// Parsed and validated `lotus-auth://auth/v1?...` mobile deep-link request.
class LotusAuthRequest {
  const LotusAuthRequest({
    required this.origin,
    required this.domain,
    required this.nonce,
    required this.issuedAt,
    required this.expiresAt,
    required this.action,
    required this.callback,
    this.statement,
    this.requestedChains = const [],
    this.requestedFields = const [],
    this.requiredFields = const [],
  });

  final String origin;
  final String domain;
  final String nonce;
  final String issuedAt;
  final String expiresAt;
  final WalletAuthenticateAction action;
  final Uri callback;
  final String? statement;
  final List<String> requestedChains;
  final List<String> requestedFields;
  final List<String> requiredFields;

  bool get hasExpandedScope =>
      requestedChains.isNotEmpty ||
      requestedFields.isNotEmpty ||
      requiredFields.isNotEmpty;
}

/// Returns true if [link] uses the `lotus-auth:` scheme.
bool isLotusAuthLink(String link) =>
    link.toLowerCase().startsWith('$lotusAuthUriScheme:');

/// Validate that [callback] is an `https://` URL (or loopback `http://` when
/// [allowLoopbackHttp] is true) on [expectedOrigin] with no credentials or
/// fragment.
Uri validateAuthCallback(
  Object? callback,
  String expectedOrigin, {
  bool allowLoopbackHttp = false,
}) {
  final canonicalOrigin = normalizeAuthOrigin(
    expectedOrigin,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  if (callback is! String || callback.isEmpty || callback.length > 2048) {
    throw _invalid('Invalid callback URL.');
  }
  final uri = Uri.tryParse(callback);
  if (uri == null ||
      !uri.hasScheme ||
      !uri.hasAuthority ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasFragment) {
    throw _invalid('Invalid callback URL.');
  }
  if (uri.hasPort && (uri.port < 1 || uri.port > 65535)) {
    throw _invalid('Invalid callback URL.');
  }
  final isHttps = uri.scheme == 'https';
  final isLoopback =
      allowLoopbackHttp &&
      uri.scheme == 'http' &&
      _loopbackHosts.contains(uri.host);
  if (!isHttps && !isLoopback) {
    throw _invalid('Callback URL must use HTTPS.');
  }
  if (_serializeOriginUri(uri) != canonicalOrigin) {
    throw BrowserConnectAuthException(
      BrowserConnectAuthErrorCode.originMismatch,
    );
  }
  return uri;
}

List<String> _parseCsvParam(String? raw) {
  if (raw == null || raw.trim().isEmpty) return const [];
  return List<String>.unmodifiable(
    raw.split(',').map((s) => s.trim()).where((s) => s.isNotEmpty),
  );
}

/// Parse and validate a `lotus-auth://auth/v1?origin=...&nonce=...&issuedAt=...&expiresAt=...&action=...&callback=...`
/// URI per `docs/lotus/browser-connect.md`.
///
/// Enforces:
/// - `https://` origins and same-origin `https://` callbacks (or loopback HTTP when [allowLoopbackHttp] is true)
/// - `^[A-Za-z0-9_-]{32,128}$` nonce
/// - RFC 3339 UTC timestamps (`0..6` fractional digits), `expiresAt > issuedAt`, `<= 10m` max lifetime
/// - valid CAIP-2 `requestedChains` (rejecting legacy `bip122:lotus`)
/// - `CUSTOMER_INFO_FIELDS` allowlist and `requiredFields ⊆ requestedFields`
LotusAuthRequest parseLotusAuthUri(
  String link, {
  bool allowLoopbackHttp = false,
  DateTime? now,
}) {
  if (link.isEmpty || link.length > 8192) {
    throw _invalid();
  }
  final uri = Uri.tryParse(link);
  if (uri == null ||
      uri.scheme.toLowerCase() != lotusAuthUriScheme ||
      uri.host.toLowerCase() != 'auth' ||
      uri.path != '/v1') {
    throw _invalid();
  }
  final q = uri.queryParameters;
  final origin = normalizeAuthOrigin(
    q['origin'],
    allowLoopbackHttp: allowLoopbackHttp,
  );
  final callback = validateAuthCallback(
    q['callback'],
    origin,
    allowLoopbackHttp: allowLoopbackHttp,
  );
  final nonce = q['nonce'];
  if (nonce == null || !_noncePattern.hasMatch(nonce)) {
    throw _invalid('Invalid authentication nonce.');
  }
  final issuedAt = q['issuedAt'];
  final expiresAt = q['expiresAt'];
  final issued = parseAuthTimestamp(issuedAt);
  final expires = parseAuthTimestamp(expiresAt);
  final current = (now ?? DateTime.now()).toUtc();
  if (!expires.isAfter(issued)) {
    throw _invalid('Expiration time must be after issue time.');
  }
  if (expires.difference(issued) > authMaxChallengeLifetime) {
    throw _invalid('Authentication challenge lifetime exceeds 10 minutes.');
  }
  if (issued.isAfter(current.add(authFutureSkew))) {
    throw _invalid('The sign-in request is dated in the future.');
  }
  if (!expires.isAfter(current)) {
    throw BrowserConnectAuthException(BrowserConnectAuthErrorCode.expired);
  }
  final actionRaw = q['action'];
  final action = actionRaw == null || actionRaw.isEmpty
      ? WalletAuthenticateAction.login
      : WalletAuthenticateAction.tryParse(actionRaw);
  if (action == null) {
    throw _invalid('Unsupported authentication action.');
  }
  final statement = q['statement'];
  if (statement != null) {
    if (statement.isEmpty ||
        statement.length > authMaxStatementLength ||
        statement.trim() != statement ||
        _forbiddenStatementPattern.hasMatch(statement)) {
      throw _invalid('Invalid statement.');
    }
  }
  final requestedChains = _parseCsvParam(q['requestedChains']);
  for (final chainId in requestedChains) {
    _validateCaip2(chainId);
  }
  final requestedFields = _parseCsvParam(q['requestedFields']);
  final requiredFields = _parseCsvParam(q['requiredFields']);
  _validateCustomerInfoFields(requestedFields, requiredFields);

  return LotusAuthRequest(
    origin: origin,
    domain: authOriginDomain(origin, allowLoopbackHttp: allowLoopbackHttp),
    nonce: nonce,
    issuedAt: issuedAt!,
    expiresAt: expiresAt!,
    action: action,
    callback: callback,
    statement: statement,
    requestedChains: requestedChains,
    requestedFields: requestedFields,
    requiredFields: requiredFields,
  );
}

/// Canonical MAST root of `StandardTransferRules` (edition 2026.2, optimizer v1).
const String universalStandardTransferRulesRootHex =
    '97b42911d2a5144b075b0951058bf238a074296cf00e9123ef1c9921883dfa32';

/// A spent contract input's on-chain branches and chosen executed spend path.
class ExecutedContractSpendInput {
  /// On-chain coin branch roots (32-byte hex strings).
  final List<String> branches;

  /// Chosen spend path indices into [branches] that actually execute in this
  /// transaction.
  final List<int> spendPath;

  const ExecutedContractSpendInput({
    required this.branches,
    required this.spendPath,
  });
}

/// Collect the canonical set of spent contract branch roots whose code ACTUALLY
/// EXECUTES in this transaction.
///
/// Security invariant (F5):
/// - Only roots indexed by each spent input's verified [spendPath] on its
///   on-chain coin are included.
/// - Unexecuted branches on spent coins, top-level intent artifact roots not
///   spent by any input, and roots in [excludedRoots] (token transfer-rules
///   roots and wallet-owned roots) are NEVER included.
Set<String> collectExecutedSpentContractRoots(
  Iterable<ExecutedContractSpendInput> spentInputs, {
  Iterable<String> excludedRoots = const <String>[],
}) {
  final excluded = <String>{
    for (final r in excludedRoots)
      if (r.isNotEmpty) r.toLowerCase(),
  };
  final executed = <String>{};
  for (final input in spentInputs) {
    if (input.branches.isEmpty || input.spendPath.isEmpty) continue;
    for (final branchIdx in input.spendPath) {
      if (branchIdx < 0 || branchIdx >= input.branches.length) continue;
      final root = input.branches[branchIdx];
      if (root.isNotEmpty) {
        final lower = root.toLowerCase();
        if (!excluded.contains(lower)) {
          executed.add(lower);
        }
      }
    }
  }
  return executed;
}

/// Return the set of spent contract roots (excluding [excludedRoots]) that MUST
/// be co-present on a spent contract input for it to back the output as a valid
/// contract continuation:
/// - it is not a burn output,
/// - it has non-empty [branches] and [paths],
/// - EVERY spend path in [paths] is non-empty, has valid branch indices,
///   contains at least one non-excluded spent contract root, and contains NO
///   unknown/third-party branch (every branch on every path must be either in
///   [spentContractRoots] or in [excludedRoots]), and
/// - the intersection of non-excluded spent contract roots across all spend
///   paths is non-empty (closing Variant H `[[0], [1]]`).
///
/// Security invariant (A1-Union — closes Variant H, H-Ransom, and
/// H-Ransom-Disjunction):
/// Returns the **UNION** of non-excluded spent contract roots across ALL spend
/// paths (`⋃_{p ∈ P} nonExcludedRoots(p)`). [drawContinuationBudget] then
/// requires `union ⊆ executedRoots(input)` for any backing input, preventing a
/// 1-atom attacker input (or split-ransom pair `[[0, 1], [0, 2]]`) from adding
/// new attacker branches onto a victim's contract funds.
Set<String> collectContinuationBackingContractRoots({
  required bool burn,
  required List<String> branches,
  required List<List<int>> paths,
  required Iterable<String> spentContractRoots,
  Iterable<String> excludedRoots = const <String>[],
}) {
  if (burn) return <String>{};
  if (branches.isEmpty || paths.isEmpty) return <String>{};

  final excluded = <String>{
    for (final r in excludedRoots)
      if (r.isNotEmpty) r.toLowerCase(),
  };
  final contractRoots = <String>{
    for (final r in spentContractRoots)
      if (r.isNotEmpty && !excluded.contains(r.toLowerCase())) r.toLowerCase(),
  };
  if (contractRoots.isEmpty) return <String>{};

  Set<String>? common;
  final union = <String>{};
  for (final path in paths) {
    if (path.isEmpty) return <String>{};
    final onPath = <String>{};
    for (final branchIdx in path) {
      if (branchIdx < 0 || branchIdx >= branches.length) {
        return <String>{};
      }
      final root = branches[branchIdx];
      if (root.isEmpty) return <String>{};
      final lower = root.toLowerCase();
      if (contractRoots.contains(lower)) {
        onPath.add(lower);
        union.add(lower);
      } else if (!excluded.contains(lower)) {
        // Unknown / third-party branch on spend path (e.g. [attacker, orderRoot] [[0,1]]):
        // either attacker can spend or attacker co-signature is required, locking funds.
        return <String>{};
      }
    }
    if (onPath.isEmpty) return <String>{};
    common = common == null ? onPath : common.intersection(onPath);
    if (common.isEmpty) return <String>{};
  }
  return (common != null && common.isNotEmpty) ? union : <String>{};
}

/// Return true iff an output is a genuine contract continuation backed by at
/// least one spent contract root that executes on EVERY spend path.
bool isContractContinuationOutput({
  required bool burn,
  required List<String> branches,
  required List<List<int>> paths,
  required Iterable<String> spentContractRoots,
  Iterable<String> excludedRoots = const <String>[],
}) {
  return collectContinuationBackingContractRoots(
    burn: burn,
    branches: branches,
    paths: paths,
    spentContractRoots: spentContractRoots,
    excludedRoots: excludedRoots,
  ).isNotEmpty;
}

/// Per-input remaining continuation budget entry for [drawContinuationBudget].
class ContinuationBudgetEntry {
  ContinuationBudgetEntry({
    required this.executedRoots,
    required this.remainingAtoms,
  });

  /// Lowercased non-excluded contract roots executed on this spent input
  /// (from [collectExecutedSpentContractRoots] for that single input).
  final Set<String> executedRoots;

  /// Remaining unallocated value (in atoms) from this spent contract input.
  BigInt remainingAtoms;
}

/// Draw up to [outputValue] atoms of continuation backing budget for an output
/// whose required spent contract roots are [backingRoots] (from
/// [collectContinuationBackingContractRoots]).
///
/// Security invariant (A1 / Variant H-Ransom):
/// A continuation output with required roots `S_out` may draw budget ONLY from
/// spent contract inputs whose own [ContinuationBudgetEntry.executedRoots]
/// ALREADY contain EVERY root in `S_out`. An attacker cannot attach a 1-atom
/// `RansomLock` input and re-lock a victim's `orderRoot` funds under a new
/// conjunction `[orderRoot, ransomRoot]` (`paths: [[0, 1]]`) that was not
/// already co-present on the victim's spent input.
///
/// Eligible inputs are consumed in ascending order of `executedRoots.length`
/// (most-specific match first) and mutated in place so a single input's value
/// can never be double-counted across multiple outputs or multiple roots.
///
/// Returns the unbacked remainder (`BigInt.zero` when fully backed).
BigInt drawContinuationBudget({
  required Iterable<String> backingRoots,
  required BigInt outputValue,
  required List<ContinuationBudgetEntry> budgetEntries,
}) {
  if (outputValue <= BigInt.zero) return BigInt.zero;
  final requiredSet = <String>{
    for (final r in backingRoots)
      if (r.isNotEmpty) r.toLowerCase(),
  };
  if (requiredSet.isEmpty) return outputValue;

  final eligible = <ContinuationBudgetEntry>[];
  for (final entry in budgetEntries) {
    if (entry.remainingAtoms <= BigInt.zero) continue;
    var coversAll = true;
    for (final r in requiredSet) {
      if (!entry.executedRoots.contains(r)) {
        coversAll = false;
        break;
      }
    }
    if (coversAll) eligible.add(entry);
  }
  if (eligible.isEmpty) return outputValue;

  eligible.sort(
    (a, b) => a.executedRoots.length.compareTo(b.executedRoots.length),
  );

  var needed = outputValue;
  for (final entry in eligible) {
    if (entry.remainingAtoms <= BigInt.zero) continue;
    final take = entry.remainingAtoms < needed ? entry.remainingAtoms : needed;
    entry.remainingAtoms -= take;
    needed -= take;
    if (needed == BigInt.zero) break;
  }
  return needed;
}

/// Infer a token's transfer-rules branch root from a 2-branch single-path
/// `[0, 1]` token coin ONLY when the wallet owns the other branch or one
/// branch matches [universalStandardTransferRulesRootHex].
///
/// Security invariant (B9): NEVER blindly trust `branches[0]` of an arbitrary
/// unowned page-supplied input coin as the token's transfer rules.
String? inferTokenTransferRulesRoot({
  required bool hasToken,
  required List<String> branches,
  required List<List<int>> paths,
  required bool Function(String rootHex) ownsRoot,
  required String universalStandardTransferRulesRootHex,
}) {
  if (!hasToken) return null;
  if (branches.length != 2) return null;
  if (paths.length != 1 ||
      paths.single.length != 2 ||
      paths.single[0] != 0 ||
      paths.single[1] != 1) {
    return null;
  }
  final b0 = branches[0].toLowerCase();
  final b1 = branches[1].toLowerCase();
  final universal = universalStandardTransferRulesRootHex.toLowerCase();
  if (ownsRoot(b0) && !ownsRoot(b1)) return b1;
  if (ownsRoot(b1) && !ownsRoot(b0)) return b0;
  if (b0 == universal) return b0;
  if (b1 == universal) return b1;
  return null;
}
