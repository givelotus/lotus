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
import 'blake3.dart';
import 'contract_abi.dart' show LotusContractArtifact;
import 'contract_templates.dart';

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
/// unowned page-supplied input coin as the token's transfer rules. A coin with
/// [value] 0 is ignored too: anybody can make one for any token, with any
/// branches. Pass [value] whenever the coin is known.
///
/// Rules other than the universal ones are only a guess: the holder of any coin
/// without rules can move it under a branch of their own next to the user's.
/// Use them for the user's outputs only if they refuse the call otherwise and all
/// coins of the token are under them (`ChronikV2Client.tokenHasTransferRules`).
String? inferTokenTransferRulesRoot({
  required bool hasToken,
  required List<String> branches,
  required List<List<int>> paths,
  required bool Function(String rootHex) ownsRoot,
  required String universalStandardTransferRulesRootHex,
  BigInt? value,
}) {
  if (!hasToken) return null;
  if (value != null && value <= BigInt.zero) return null;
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

// ============================================================================
// Verified Token Metadata & Plain-English Contract Approval Summary (D3)
// ============================================================================

/// Verified display metadata for a native Lotus token (`LRC-20` or `LRC-721`),
/// obtained strictly from the wallet's own Chronik node or a cryptographically
/// verified mint artifact commitment — never from unverified page text.
class VerifiedTokenMetadata {
  final String? name;
  final String? symbol;
  final int? decimals;
  final String? standard; // 'LRC-20' | 'LRC-721'
  final bool isNft;

  const VerifiedTokenMetadata({
    this.name,
    this.symbol,
    this.decimals,
    this.standard,
    this.isNft = false,
  });
}

/// Structural descriptor of a verified contract artifact for action derivation.
class ContractArtifactDescriptor {
  final String contract;
  final String? root;
  final List<String> methods;
  final Map<String, String> methodScripts;
  final Map<String, Object?> bindings;

  const ContractArtifactDescriptor({
    required this.contract,
    this.root,
    required this.methods,
    this.methodScripts = const <String, String>{},
    required this.bindings,
  });
}

/// Structural descriptor of an actually executed contract spend witness.
class ExecutedContractWitnessDescriptor {
  final String contract;
  final String methodName;
  final String root;
  final List<String> methods;
  final Map<String, String> methodScripts;
  final Map<String, Object?> bindings;
  final Map<String, Object?> args;
  final int? inputIndex;
  final String? prevTxid;
  final int? prevIndex;
  final String? coinTokenId;
  final BigInt? coinValue;
  final String? coinStateRoot;

  /// Every branch of the spent coin, its transfer rules included.
  final List<String> coinBranches;
  final bool hasWalletFilledSig;

  const ExecutedContractWitnessDescriptor({
    required this.contract,
    required this.methodName,
    required this.root,
    this.methods = const <String>[],
    this.methodScripts = const <String, String>{},
    this.bindings = const <String, Object?>{},
    this.args = const <String, Object?>{},
    this.inputIndex,
    this.prevTxid,
    this.prevIndex,
    this.coinTokenId,
    this.coinValue,
    this.coinStateRoot,
    this.coinBranches = const <String>[],
    this.hasWalletFilledSig = false,
  });
}

/// Structural descriptor of a transaction output used during approval wording
/// verification (index, value, tokenId, stateRoot, branches, paths).
class ContractCallOutputSummary {
  final int index;
  final BigInt value;
  final String? tokenId;
  final String? stateRoot;
  final List<String> branches;
  final List<List<int>> paths;
  final bool burn;

  const ContractCallOutputSummary({
    required this.index,
    required this.value,
    this.tokenId,
    this.stateRoot,
    required this.branches,
    required this.paths,
    this.burn = false,
  });
}

/// Structural descriptor of an executed mint input.
class MintInputDescriptor {
  final String contract;
  final String methodName;
  final String tokenId;

  const MintInputDescriptor({
    required this.contract,
    required this.methodName,
    required this.tokenId,
  });
}

/// Derived plain-English approval title and truthful `Details` label.
class ContractCallActionSummary {
  final String actionTitle;
  final String contractDetailLabel;
  final List<String> nftTokenIds;

  const ContractCallActionSummary({
    required this.actionTitle,
    required this.contractDetailLabel,
    this.nftTokenIds = const <String>[],
  });
}

/// One line on the approval screen that says what the user agrees to.
class ContractCallTerm {
  final String label;
  final String value;
  final bool warning;

  const ContractCallTerm(this.label, this.value, {this.warning = false});
}

final RegExp _tokenSymbolPattern = RegExp(r'^[A-Z0-9][A-Z0-9._-]{0,15}$');
final RegExp _forbiddenDisplayTokenPattern = RegExp(
  r'[\u0000-\u001f\u007f-\u009f\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufeff\uffa0]',
);
final RegExp _whitespacePattern = RegExp(r'\s');
final RegExp _decimalIntPattern = RegExp(r'^-?\d+$');
const String _zero32Hex =
    '0000000000000000000000000000000000000000000000000000000000000000';

String _groupDigits(String digits) {
  final buf = StringBuffer();
  final len = digits.length;
  for (var i = 0; i < len; i++) {
    if (i > 0 && (len - i) % 3 == 0) buf.write(',');
    buf.write(digits[i]);
  }
  return buf.toString();
}

String? _sanitizeDisplayTokenString(
  Object? value,
  int minLen,
  int maxLen, {
  bool disallowWhitespace = false,
}) {
  if (value is! String) return null;
  if (_forbiddenDisplayTokenPattern.hasMatch(value)) return null;
  final trimmed = value.trim();
  if (trimmed.isEmpty) return null;
  if (disallowWhitespace && _whitespacePattern.hasMatch(trimmed)) {
    return null;
  }
  final len = trimmed.runes.length;
  if (len < minLen || len > maxLen) return null;
  return trimmed;
}

/// Sanitize token metadata obtained from a trusted source (Chronik or verified
/// bundle). Returns `null` if invalid or empty.
VerifiedTokenMetadata? sanitizeVerifiedTokenMetadata({
  Object? name,
  Object? symbol,
  Object? ticker,
  Object? decimals,
  Object? standard,
  Object? kind,
  bool isNft = false,
}) {
  final cleanName = _sanitizeDisplayTokenString(name, 1, 64);
  final cleanSymbol = _sanitizeDisplayTokenString(
    symbol ?? ticker,
    1,
    16,
    disallowWhitespace: true,
  );
  int? cleanDecimals;
  if (decimals != null) {
    if (decimals is int && decimals >= 0 && decimals <= 18) {
      cleanDecimals = decimals;
    } else {
      return null;
    }
  }
  final String? cleanStandard = standard == 'LRC-721'
      ? 'LRC-721'
      : standard == 'LRC-20'
      ? 'LRC-20'
      : null;
  final kindStr = kind is String ? kind.trim().toLowerCase() : '';
  final resolvedIsNft = isNft || cleanStandard == 'LRC-721' || kindStr == 'nft';
  if (cleanStandard == 'LRC-721' &&
      cleanDecimals != null &&
      cleanDecimals != 0) {
    return null;
  }
  if (cleanName == null &&
      cleanSymbol == null &&
      cleanDecimals == null &&
      !resolvedIsNft) {
    return null;
  }
  return VerifiedTokenMetadata(
    name: cleanName,
    symbol: cleanSymbol,
    decimals: cleanDecimals,
    standard: cleanStandard,
    isNft: resolvedIsNft,
  );
}

String _canonicalMetadataJson(Object? value) {
  if (value == null || (value is! Map && value is! List)) {
    return jsonEncode(value);
  }
  if (value is List) {
    return '[${value.map(_canonicalMetadataJson).join(',')}]';
  }
  final entries = (value as Map).entries.where((e) => e.value != null).toList()
    ..sort((a, b) => (a.key as String).compareTo(b.key as String));
  return '{${entries.map((e) => '${jsonEncode(e.key)}:${_canonicalMetadataJson(e.value)}').join(',')}}';
}

/// The metadata hash that a mint artifact with the root [tokenId] binds, if
/// every check passes.
String? _metadataHashOfMintArtifact(
  Map<String, dynamic>? rawArtObj,
  String tokenId,
) {
  if (rawArtObj == null) return null;

  final LotusContractArtifact mintArtifact;
  try {
    mintArtifact = LotusContractArtifact.fromJson(rawArtObj);
  } catch (_) {
    return null;
  }
  if (mintArtifact.kind != 'token') return null;
  if (mintArtifact.rootHex.toLowerCase() != tokenId) return null;

  String? boundHash;
  for (final b in mintArtifact.bindings) {
    if (b.name == 'metadata_hash' &&
        b.value is String &&
        _hex64Pattern.hasMatch((b.value as String).toLowerCase())) {
      boundHash = (b.value as String).toLowerCase();
      break;
    }
  }
  if (boundHash == null) return null;

  var hashCommittedInScript = false;
  for (final m in mintArtifact.methods) {
    if (HEX.encode(m.root).toLowerCase() != tokenId) return null;
    if (scriptPushes32ByteConstant(m.script, boundHash)) {
      hashCommittedInScript = true;
    }
  }
  if (!hashCommittedInScript) return null;
  return boundHash;
}

/// Cryptographically verify a token metadata bundle against its `tokenId`:
/// - Parses and verifies `mintArtifact` MAST tree and policy root,
/// - Requires `mintArtifact.rootHex == tokenId`,
/// - Requires a `metadata_hash` binding committed in a method script bytecode,
/// - Or, in place of the artifact, takes `mintScript`: the script of the token's
///   own mint, whose branch leaf is `tokenId` and which has the hash in the place
///   of std `MetadataFungibleToken`,
/// - Recomputes `lotus/token-metadata/1` (BLAKE3) or `padmaswap/token-metadata/1`
///   (SHA-256) and requires exact equality with `metadata_hash`.
({String tokenId, VerifiedTokenMetadata metadata})?
verifyCryptographicTokenMetadataBundle(
  Object? rawBundle, {
  String? expectedTokenId,
  Map<String, Object?>? fallbackMintArtifact,
}) {
  if (rawBundle is! Map) return null;
  final rawTid = rawBundle['tokenId'];
  if (rawTid is! String || !_hex64Pattern.hasMatch(rawTid.toLowerCase())) {
    return null;
  }
  final tokenId = rawTid.toLowerCase();
  if (expectedTokenId != null && expectedTokenId.toLowerCase() != tokenId) {
    return null;
  }

  final rawArtObj = rawBundle['mintArtifact'] is Map
      ? Map<String, dynamic>.from(rawBundle['mintArtifact'] as Map)
      : (fallbackMintArtifact != null
            ? Map<String, dynamic>.from(fallbackMintArtifact)
            : null);
  final boundHash = rawBundle['mintScript'] != null
      ? metadataHashOfMintScript(rawBundle['mintScript'], tokenId)
      : _metadataHashOfMintArtifact(rawArtObj, tokenId);
  if (boundHash == null) return null;

  final rawMetaHash = rawBundle['metadataHash'];
  if (rawMetaHash != null) {
    if (rawMetaHash is! String || rawMetaHash.toLowerCase() != boundHash) {
      return null;
    }
  }

  final rawMeta = rawBundle['metadata'];
  if (rawMeta is! Map) return null;

  if (rawMeta['schema'] == 'padmaswap/token-metadata/1') {
    final name = _sanitizeDisplayTokenString(rawMeta['name'], 1, 64);
    final ticker = _sanitizeDisplayTokenString(rawMeta['ticker'], 1, 16);
    final decimals = rawMeta['decimals'];
    if (name == null ||
        ticker == null ||
        _whitespacePattern.hasMatch(ticker) ||
        decimals is! int ||
        decimals < 0 ||
        decimals > 18) {
      return null;
    }
    final description = rawMeta['description'] is String
        ? rawMeta['description'] as String
        : '';
    final iconHash = rawMeta['iconHash'] is String
        ? rawMeta['iconHash'] as String
        : '';
    final websiteUrl = rawMeta['websiteUrl'] is String
        ? rawMeta['websiteUrl'] as String
        : '';
    final creatorAttestation = rawMeta['creatorAttestation'] is String
        ? rawMeta['creatorAttestation'] as String
        : '';
    final ordered = <String, Object?>{
      'schema': 'padmaswap/token-metadata/1',
      'name': name,
      'ticker': ticker,
      'decimals': decimals,
      'description': description,
      'iconHash': iconHash,
      'websiteUrl': websiteUrl,
      'creatorAttestation': creatorAttestation,
    };
    final rawCol = rawMeta['collection'];
    if (rawCol is String && rawCol.trim().isNotEmpty) {
      ordered['collection'] = rawCol.trim();
    }
    var isNft = false;
    final rawKind = rawMeta['kind'];
    if (rawKind is String && rawKind.trim().isNotEmpty) {
      ordered['kind'] = rawKind.trim();
      if (rawKind.trim().toLowerCase() == 'nft') isNft = true;
    }
    final preimage = utf8.encode(
      'padmaswap:genesis-metadata:v1:${jsonEncode(ordered)}',
    );
    final computed = HEX.encode(
      SHA256Digest().process(Uint8List.fromList(preimage)),
    );
    if (computed != boundHash) return null;
    return (
      tokenId: tokenId,
      metadata: VerifiedTokenMetadata(
        name: name,
        symbol: ticker,
        decimals: decimals,
        standard: isNft ? 'LRC-721' : 'LRC-20',
        isNft: isNft,
      ),
    );
  }

  // Standard `lotus/token-metadata/1` (BLAKE3 over sorted canonical JSON).
  if (rawMeta['schema'] != null &&
      rawMeta['schema'] != 'lotus/token-metadata/1') {
    return null;
  }
  final name = _sanitizeDisplayTokenString(rawMeta['name'], 1, 64);
  final symbol = _sanitizeDisplayTokenString(rawMeta['symbol'], 1, 16);
  final decimals = rawMeta['decimals'];
  if (name == null ||
      symbol == null ||
      !_tokenSymbolPattern.hasMatch(symbol) ||
      rawMeta['name'] != name ||
      rawMeta['symbol'] != symbol ||
      decimals is! int ||
      decimals < 0 ||
      decimals > 18) {
    return null;
  }
  final rawStandard = rawMeta['standard'];
  final standard = rawStandard ?? 'LRC-20';
  if (standard != 'LRC-20' && standard != 'LRC-721') return null;
  if (standard == 'LRC-721' && decimals != 0) return null;

  final normalized = <String, Object?>{
    'schema': 'lotus/token-metadata/1',
    'standard': standard,
    'name': name,
    'symbol': symbol,
    'decimals': decimals,
  };
  if (rawMeta['description'] != null) {
    final desc = rawMeta['description'];
    if (desc is! String ||
        desc != desc.trim() ||
        _forbiddenStatementPattern.hasMatch(desc)) {
      return null;
    }
    normalized['description'] = desc;
  }
  if (rawMeta['website'] != null) {
    final website = rawMeta['website'];
    if (website is! String || !website.startsWith('https://')) return null;
    normalized['website'] = website;
  }
  if (rawMeta['iconUri'] != null) {
    final uri = rawMeta['iconUri'];
    if (uri is! String ||
        (!uri.startsWith('https://') && !uri.startsWith('ipfs://'))) {
      return null;
    }
    normalized['iconUri'] = uri;
  }
  if (rawMeta['iconBlake3'] != null) {
    final h = rawMeta['iconBlake3'];
    if (h is! String || !_hex64Pattern.hasMatch(h)) return null;
    normalized['iconBlake3'] = h;
  }
  if (rawMeta['authorityPubkey'] != null) {
    final pk = rawMeta['authorityPubkey'];
    if (pk is! String || !_hex64Pattern.hasMatch(pk)) return null;
    normalized['authorityPubkey'] = pk;
  }

  final canonical = _canonicalMetadataJson(normalized);
  if (rawBundle['canonicalMetadataJson'] != null &&
      rawBundle['canonicalMetadataJson'] != canonical) {
    return null;
  }
  final computed = HEX.encode(blake3(utf8.encode(canonical)));
  if (computed != boundHash) return null;
  return (
    tokenId: tokenId,
    metadata: VerifiedTokenMetadata(
      name: name,
      symbol: symbol,
      decimals: decimals,
      standard: standard as String,
      isNft: standard == 'LRC-721',
    ),
  );
}

/// Exact arbitrary-precision decimal formatter for atomic token/XPI quantities.
String formatDecimalTokenAtoms(BigInt atoms, int decimals) {
  final abs = atoms.abs();
  final d = (decimals >= 0 && decimals <= 18) ? decimals : 0;
  if (d == 0) return _groupDigits(abs.toString());
  final scale = BigInt.from(10).pow(d);
  final whole = abs ~/ scale;
  final fracRaw = (abs % scale).toString().padLeft(d, '0');
  final frac = fracRaw.replaceFirst(RegExp(r'0+$'), '');
  return frac.isEmpty
      ? _groupDigits(whole.toString())
      : '${_groupDigits(whole.toString())}.$frac';
}

/// Exact compact XPI string for plain-English action headlines (e.g. `4 XPI`).
String formatExactXpiCompact(BigInt absAtoms) =>
    '${formatDecimalTokenAtoms(absAtoms.abs(), 6)} XPI';

/// Shortened 64-hex token ID label for fallback display.
String shortTokenIdLabel(String tokenId) {
  if (tokenId.length >= 20) {
    return '${tokenId.substring(0, 10)}…${tokenId.substring(tokenId.length - 8)}';
  }
  return tokenId;
}

// A token's maker chooses its name. `000 WK`, `k WK`, `Art for 900 XPI` or a letter that
// only looks like another one would change what the sentence around the name says.
// No list of words catches every such name: `Bid 6 XPI on hold until you cancel`. So only one word,
// with a number behind it or not, stands without quotes: `WK`, `Art #1`.
final RegExp _plainLabelPattern = RegExp(
  r'^[A-Z][A-Za-z0-9]{0,15}(?:[-_.][A-Za-z0-9]{1,15})?(?: #\d{1,10})?$',
);
final RegExp _xpiLikeLabelPattern = RegExp(
  r'(?:^|[^a-z])[rt]?xp[i1l]s?(?:$|[^a-z])',
  caseSensitive: false,
);
final RegExp _multiplierLabelPattern = RegExp(
  r'^(?:k|m|mm|b|bn|t|mil|mio|dozen|hundred|thousand|million|billion|trillion)\b',
  caseSensitive: false,
);
// Words that carry the sentence on, and the wallet's own.
final RegExp _sentenceLabelPattern = RegExp(
  r'\b(?:for|and|or|plus|with|from|free|refund\w*|verified|nfts?|units?)\b',
  caseSensitive: false,
);
final RegExp _printableAsciiPattern = RegExp(r'^[\x20-\x7e]*$');
final RegExp _endsWithNumberPattern = RegExp(r'#\d+$');

// Two single quotes look like a double one, and so does a mark that stands alone.
final RegExp _quoteLikePattern = RegExp(
  r'(?:[\u0022\u0027\u0060\u00ab\u00b4\u00bb\u02b9-\u02bf\u02c8\u02ca\u02cb\u02dd\u02ee\u02f4-\u02f6\u0374\u0384\u055a\u05f3\u05f4\u07f4\u07f5\u2018-\u201f\u2032-\u2037\u2039\u203a\u2057\u275b-\u275e\u2e42\u3003\u300c-\u300f\u301d-\u301f\ua78b\ua78c\ufe41-\ufe44\uff02\uff07\uff40\uff62\uff63\u{1f676}-\u{1f678}]\p{M}*)+',
  unicode: true,
);
final RegExp _loneMarkPattern = RegExp(r'(^|[\s\u2800])\p{M}+', unicode: true);

String _withoutQuotes(String name) => name
    .replaceAllMapped(_loneMarkPattern, (m) => m[1]!)
    .replaceAll(_quoteLikePattern, "'");

/// Words of a stranger in quotes. A quote inside them would end the wallet's own:
/// `Buy 1 “Art #1” (forged ID) + 900 XPI “gift” (ID)`. So it becomes `'`.
String quoteForeignName(String name) {
  final label = _withoutQuotes(name);
  // The isolates keep right-to-left letters from moving the numbers next to the name.
  return _printableAsciiPattern.hasMatch(label)
      ? '“$label”'
      : '“\u2068$label\u2069”';
}

bool _isNftMetadata(VerifiedTokenMetadata? metadata) =>
    metadata != null && (metadata.isNft || metadata.standard == 'LRC-721');

/// A token name that is safe inside a sentence. One plain word stays as it is. Any other
/// name is put in quotes, with the token ID behind it. Quotes inside the name become `'`.
String disambiguateTokenLabel(String name, String tokenId) {
  final label = _withoutQuotes(name);
  final shortId = shortTokenIdLabel(tokenId);
  if (isNativeCurrencyLookalike(label)) return '$label ($shortId)';
  if (_plainLabelPattern.hasMatch(label) &&
      !_xpiLikeLabelPattern.hasMatch(label) &&
      !_multiplierLabelPattern.hasMatch(label) &&
      !_sentenceLabelPattern.hasMatch(label)) {
    return label;
  }
  return '${quoteForeignName(label)} ($shortId)';
}

/// Plain-English token quantity using verified metadata, never guessing decimals.
String formatTokenAmountPlain(
  BigInt absAtoms,
  String tokenId, {
  VerifiedTokenMetadata? metadata,
  bool isNftContext = false,
}) {
  final abs = absAtoms.abs();
  final d = metadata?.decimals;
  final hasDecimals = d != null && d >= 0 && d <= 18;
  // An auction says "NFT" of any token. Only the token's own proof makes it one.
  final isNft = _isNftMetadata(metadata) || (isNftContext && d == 0);
  if (hasDecimals) {
    final qty = formatDecimalTokenAtoms(abs, d);
    final rawLabel = isNft
        ? (metadata!.name ??
              metadata.symbol ??
              (abs == BigInt.one ? 'NFT' : 'NFTs'))
        : (metadata!.symbol ?? metadata.name ?? shortTokenIdLabel(tokenId));
    final label = disambiguateTokenLabel(rawLabel, tokenId);
    return '$qty $label';
  }
  if (isNft) {
    final rawLabel =
        metadata?.name ??
        metadata?.symbol ??
        (abs == BigInt.one ? 'NFT' : 'NFTs');
    final label = disambiguateTokenLabel(rawLabel, tokenId);
    return '${_groupDigits(abs.toString())} $label';
  }
  final units =
      '${_groupDigits(abs.toString())} ${abs == BigInt.one ? 'unit' : 'units'} of';
  final name = metadata?.symbol ?? metadata?.name;
  return name != null
      ? '$units ${disambiguateTokenLabel(name, tokenId)}'
      : '$units ${shortTokenIdLabel(tokenId)}';
}

/// Plain-English signed token balance delta (e.g. `+40 WK`, `-1 Art #1`).
String formatSignedTokenDeltaPlain(
  BigInt deltaAtoms,
  String tokenId, {
  VerifiedTokenMetadata? metadata,
  bool isNftContext = false,
}) {
  if (deltaAtoms == BigInt.zero) return '0';
  final sign = deltaAtoms.isNegative ? '-' : '+';
  final abs = deltaAtoms.abs();
  final d = metadata?.decimals;
  final hasDecimals = d != null && d >= 0 && d <= 18;
  // An auction says "NFT" of any token. Only the token's own proof makes it one.
  final isNft = _isNftMetadata(metadata) || (isNftContext && d == 0);
  if (hasDecimals) {
    final qty = formatDecimalTokenAtoms(abs, d);
    final rawLabel = isNft
        ? (metadata!.name ??
              metadata.symbol ??
              (abs == BigInt.one ? 'NFT' : 'NFTs'))
        : (metadata!.symbol ?? metadata.name);
    final label = rawLabel == null
        ? 'units'
        : disambiguateTokenLabel(rawLabel, tokenId);
    return '$sign$qty $label';
  }
  if (isNft) {
    final rawLabel =
        metadata?.name ??
        metadata?.symbol ??
        (abs == BigInt.one ? 'NFT' : 'NFTs');
    final label = disambiguateTokenLabel(rawLabel, tokenId);
    return '$sign${_groupDigits(abs.toString())} $label';
  }
  return '$sign${_groupDigits(abs.toString())} ${abs == BigInt.one ? 'unit' : 'units'}';
}

BigInt? _bindingBigInt(Map<String, Object?> bindings, String key) {
  final v = bindings[key];
  if (v is BigInt) return v;
  if (v is int) return BigInt.from(v);
  if (v is String && _decimalIntPattern.hasMatch(v)) return BigInt.tryParse(v);
  return null;
}

String? _bindingHex32(Map<String, Object?> bindings, String key) {
  final v = bindings[key];
  if (v is String && _hex64Pattern.hasMatch(v.toLowerCase())) {
    return v.toLowerCase();
  }
  return null;
}

bool _outputHasExclusiveBranch(ContractCallOutputSummary out, String rootHex) {
  if (out.burn) return false;
  if (out.branches.length != 1 ||
      out.branches.single.toLowerCase() != rootHex) {
    return false;
  }
  return out.paths.length == 1 &&
      out.paths.single.length == 1 &&
      out.paths.single.single == 0;
}

bool _outputHasRequiredPair(
  ContractCallOutputSummary out,
  String rulesHex,
  String contractHex,
) {
  if (out.burn) return false;
  if (out.branches.length != 2 ||
      out.paths.length != 1 ||
      out.paths.single.length != 2) {
    return false;
  }
  final p = out.paths.single;
  if (!((p[0] == 0 && p[1] == 1) || (p[0] == 1 && p[1] == 0))) return false;
  final b0 = out.branches[0].toLowerCase();
  final b1 = out.branches[1].toLowerCase();
  return (b0 == rulesHex && b1 == contractHex) ||
      (b0 == contractHex && b1 == rulesHex);
}

bool _outputMatchesTokenPolicy(
  ContractCallOutputSummary out,
  String contractHex,
  String rulesHex,
) => rulesHex == _zero32Hex
    ? _outputHasExclusiveBranch(out, contractHex)
    : _outputHasRequiredPair(out, rulesHex, contractHex);

bool _isExplicitlyFungibleMetadata(VerifiedTokenMetadata? meta) {
  if (meta == null) return false;
  if (meta.isNft || meta.standard == 'LRC-721') return false;
  return meta.standard == 'LRC-20' ||
      (meta.decimals != null && meta.decimals! > 0);
}

bool _isLimitOrderOffer(
  Map<String, Object?> bindings,
  VerifiedTokenMetadata? quoteMeta, {
  BigInt? lockedXpi,
}) {
  if ((quoteMeta?.isNft ?? false) || quoteMeta?.standard == 'LRC-721') {
    return true;
  }
  if (_isExplicitlyFungibleMetadata(quoteMeta)) return false;
  final quoteToken = _bindingHex32(bindings, 'quote_token');
  final priceNum = _bindingBigInt(bindings, 'price_num');
  final priceDen = _bindingBigInt(bindings, 'price_den');
  final minFill = _bindingBigInt(bindings, 'min_fill');
  if (quoteToken == null || quoteToken == _zero32Hex) return false;
  if (priceNum != BigInt.one ||
      priceDen == null ||
      priceDen <= BigInt.zero ||
      minFill != priceDen) {
    return false;
  }
  if (lockedXpi != null && lockedXpi % priceDen != BigInt.zero) return false;
  return true;
}

/// Derive plain-English approval wording and a truthful `Details` label solely
/// from verified transaction inputs/outputs, exact audited covenant bytecode
/// templates, verified wallet ownership of cancel/payout/bidder keys, exact
/// coin state and output shapes, and verified token metadata — NEVER from page
/// words or unverified contract names.
ContractCallActionSummary deriveContractCallActionSummary({
  required String contractName,
  required String methodName,
  String? contractRoot,
  ContractArtifactDescriptor? artifact,
  List<ExecutedContractWitnessDescriptor> executedWitnesses =
      const <ExecutedContractWitnessDescriptor>[],
  List<MintInputDescriptor> mintInputs = const <MintInputDescriptor>[],
  String mode = 'cofund',
  required BigInt xpiDeltaAtoms,
  required BigInt feeAtoms,
  BigInt? contractContinuationAtoms,
  List<({String tokenId, BigInt deltaAtoms})> tokenDeltas = const [],
  BigInt? lockedInContractXpiAtoms,
  List<({String tokenId, BigInt value})> lockedInContractTokens = const [],
  List<ContractCallOutputSummary> txOutputs =
      const <ContractCallOutputSummary>[],
  List<ContractCallOutputSummary> lockedOutputs =
      const <ContractCallOutputSummary>[],
  Iterable<String> walletOwnedRoots = const <String>[],
  Iterable<String> walletOwnedPubKeys = const <String>[],
  bool Function(String rootHex)? ownsRoot,
  bool Function(String pubkeyHex)? ownsPubKey,
  BigInt? thirdPartyNativeOutAtoms,
  int thirdPartyTokenOutCount = 0,
  Map<String, VerifiedTokenMetadata> tokenMetadataById = const {},
}) {
  VerifiedTokenMetadata? metaFor(String tokenId) =>
      tokenMetadataById[tokenId.toLowerCase()];

  final ownedRootSet = <String>{
    for (final r in walletOwnedRoots) r.toLowerCase(),
  };
  final ownedPubKeySet = <String>{
    for (final k in walletOwnedPubKeys) k.toLowerCase(),
  };
  bool isOwnedRoot(String? rootHex) {
    if (rootHex == null || !_hex64Pattern.hasMatch(rootHex)) return false;
    final lower = rootHex.toLowerCase();
    return ownedRootSet.contains(lower) || (ownsRoot?.call(lower) ?? false);
  }

  bool isOwnedPubKey(String? pubkeyHex) {
    if (pubkeyHex == null || !_hex64Pattern.hasMatch(pubkeyHex)) return false;
    final lower = pubkeyHex.toLowerCase();
    return ownedPubKeySet.contains(lower) || (ownsPubKey?.call(lower) ?? false);
  }

  final lockedXpi = lockedInContractXpiAtoms ?? BigInt.zero;
  final thirdPartyNative = thirdPartyNativeOutAtoms ?? BigInt.zero;
  final continuationAtoms = contractContinuationAtoms ?? BigInt.zero;
  final nftTokenIds = <String>{};

  // 1. Contract detail label (strictly for the collapsed "Details" section).
  final String contractDetailLabel;
  if (mintInputs.isNotEmpty && executedWitnesses.isEmpty) {
    final labels = {
      for (final m in mintInputs) '${m.contract}.${m.methodName}()',
    };
    contractDetailLabel = labels.join(', ');
  } else if (executedWitnesses.isEmpty) {
    contractDetailLabel = '$contractName (funding)';
  } else {
    final uniqueContracts = {for (final w in executedWitnesses) w.contract};
    if (uniqueContracts.length == 1) {
      final orderedMethods =
          {for (final w in executedWitnesses) w.methodName}.toList()
            ..sort((a, b) {
              if (a == 'release_bid' && b != 'release_bid') return 1;
              if (b == 'release_bid' && a != 'release_bid') return -1;
              return 0;
            });
      contractDetailLabel =
          '${uniqueContracts.first}.${orderedMethods.first}()${orderedMethods.length > 1 ? ', ${orderedMethods.skip(1).map((m) => '$m()').join(', ')}' : ''}';
    } else {
      contractDetailLabel = {
        for (final w in executedWitnesses) '${w.contract}.${w.methodName}()',
      }.join(', ');
    }
  }

  final nonFeeXpiOut = xpiDeltaAtoms.isNegative
      ? (-xpiDeltaAtoms > feeAtoms ? -xpiDeltaAtoms - feeAtoms : BigInt.zero)
      : BigInt.zero;
  final xpiReceive = xpiDeltaAtoms > BigInt.zero
      ? (mode == 'spend' ? xpiDeltaAtoms : xpiDeltaAtoms + feeAtoms)
      : (mode == 'cofund' && xpiDeltaAtoms + feeAtoms > BigInt.zero
            ? xpiDeltaAtoms + feeAtoms
            : BigInt.zero);
  final positiveTokens = [
    for (final d in tokenDeltas)
      if (d.deltaAtoms > BigInt.zero) d,
  ];
  final negativeTokens = [
    for (final d in tokenDeltas)
      if (d.deltaAtoms.isNegative) d,
  ];

  final verifiedTopTemplate = artifact == null
      ? null
      : verifyKnownContractTemplate(
          contract: artifact.contract,
          root: artifact.root ?? contractRoot,
          methods: artifact.methods,
          methodScripts: artifact.methodScripts,
          bindings: artifact.bindings,
        );

  final verifiedExecuted = [
    for (final w in executedWitnesses)
      (
        witness: w,
        verified: verifyKnownContractTemplate(
          contract: w.contract,
          root: w.root,
          methods: w.methods,
          methodScripts: w.methodScripts,
          bindings: w.bindings,
        ),
      ),
  ];

  if (verifiedTopTemplate?.kind == KnownContractTemplateKind.nftAuctionLc2 &&
      artifact != null) {
    final tid = _bindingHex32(artifact.bindings, 'nft_token');
    if (tid != null && tid != _zero32Hex) nftTokenIds.add(tid);
  }
  for (final item in verifiedExecuted) {
    if (item.verified?.kind == KnownContractTemplateKind.nftAuctionLc2) {
      final tid = _bindingHex32(item.witness.bindings, 'nft_token');
      if (tid != null && tid != _zero32Hex) nftTokenIds.add(tid);
    }
  }

  // 2. Minting new tokens.
  if (mintInputs.isNotEmpty && executedWitnesses.isEmpty) {
    if (nonFeeXpiOut == BigInt.zero &&
        negativeTokens.isEmpty &&
        thirdPartyNative == BigInt.zero &&
        thirdPartyTokenOutCount == 0) {
      if (positiveTokens.length == 1 &&
          (mintInputs.length != 1 ||
              positiveTokens.single.tokenId.toLowerCase() ==
                  mintInputs.single.tokenId.toLowerCase())) {
        final tok = positiveTokens.single;
        final lockedToo = lockedInContractTokens
            .where((t) => t.tokenId.toLowerCase() == tok.tokenId.toLowerCase())
            .fold(BigInt.zero, (sum, t) => sum + t.value);
        return ContractCallActionSummary(
          actionTitle:
              'Mint ${formatTokenAmountPlain(tok.deltaAtoms + lockedToo, tok.tokenId, metadata: metaFor(tok.tokenId))}',
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
      if (mintInputs.length == 1 &&
          lockedInContractTokens.length == 1 &&
          lockedInContractTokens.single.tokenId.toLowerCase() ==
              mintInputs.single.tokenId.toLowerCase()) {
        final tok = lockedInContractTokens.single;
        return ContractCallActionSummary(
          actionTitle:
              'Mint ${formatTokenAmountPlain(tok.value, tok.tokenId, metadata: metaFor(tok.tokenId))}',
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
      if (positiveTokens.isNotEmpty || lockedInContractTokens.isNotEmpty) {
        return ContractCallActionSummary(
          actionTitle: 'Mint tokens',
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
    }
    return ContractCallActionSummary(
      actionTitle: 'Approve contract transaction',
      contractDetailLabel: contractDetailLabel,
      nftTokenIds: List<String>.unmodifiable(nftTokenIds),
    );
  }

  // 3. Funding a contract (no non-wallet contract witnesses executed).
  if (executedWitnesses.isEmpty) {
    if (thirdPartyNative > BigInt.zero || thirdPartyTokenOutCount > 0) {
      final hasLocked =
          lockedXpi > BigInt.zero || lockedInContractTokens.isNotEmpty;
      return ContractCallActionSummary(
        actionTitle: hasLocked
            ? 'Lock funds in a contract'
            : 'Send funds via contract',
        contractDetailLabel: contractDetailLabel,
        nftTokenIds: List<String>.unmodifiable(nftTokenIds),
      );
    }

    final expectedRoot = contractRoot?.toLowerCase();
    final rootMatches =
        verifiedTopTemplate != null &&
        (expectedRoot == null || verifiedTopTemplate.root == expectedRoot);

    // 3a. Verified NFT auction listing.
    if (rootMatches &&
        verifiedTopTemplate.kind == KnownContractTemplateKind.nftAuctionLc2 &&
        artifact != null) {
      final b = artifact.bindings;
      final sellerPub = _bindingHex32(b, 'seller_pubkey');
      final sellerPayout = _bindingHex32(b, 'seller_payout');
      final nftTokenId = _bindingHex32(b, 'nft_token');
      final nftRules = _bindingHex32(b, 'nft_rules');
      final auctionKind = _bindingBigInt(b, 'auction_kind');
      final startPrice = _bindingBigInt(b, 'start_price');
      final reservePrice = _bindingBigInt(b, 'reserve_price');
      final minIncrement = _bindingBigInt(b, 'min_increment');
      final startTime = _bindingBigInt(b, 'start_time');
      final endTime = _bindingBigInt(b, 'end_time');
      final settleDelay = _bindingBigInt(b, 'settle_delay');

      final validRules =
          nftRules == _zero32Hex ||
          nftRules == universalStandardTransferRulesRootHexConst;
      final validTerms =
          reservePrice != null &&
          reservePrice > BigInt.zero &&
          startTime != null &&
          endTime != null &&
          endTime > startTime &&
          ((auctionKind == BigInt.zero &&
                  minIncrement != null &&
                  minIncrement > BigInt.zero &&
                  settleDelay != null &&
                  settleDelay >= BigInt.one &&
                  settleDelay <= BigInt.from(65535)) ||
              (auctionKind == BigInt.one &&
                  startPrice != null &&
                  startPrice >= reservePrice));

      final out = lockedOutputs.length == 1 ? lockedOutputs.single : null;
      if (nftTokenId != null &&
          nftTokenId != _zero32Hex &&
          validRules &&
          validTerms &&
          isOwnedPubKey(sellerPub) &&
          isOwnedRoot(sellerPayout) &&
          out != null &&
          !out.burn &&
          (out.stateRoot == null ||
              out.stateRoot!.toLowerCase() == _zero32Hex) &&
          out.tokenId?.toLowerCase() == nftTokenId &&
          out.value == BigInt.one &&
          _outputMatchesTokenPolicy(out, verifiedTopTemplate.root, nftRules!) &&
          lockedXpi == BigInt.zero &&
          lockedInContractTokens.length == 1 &&
          lockedInContractTokens.single.tokenId.toLowerCase() == nftTokenId &&
          lockedInContractTokens.single.value == BigInt.one &&
          nonFeeXpiOut == BigInt.zero &&
          negativeTokens.length == 1 &&
          negativeTokens.single.tokenId.toLowerCase() == nftTokenId &&
          negativeTokens.single.deltaAtoms == -BigInt.one &&
          positiveTokens.isEmpty) {
        nftTokenIds.add(nftTokenId);
        final item = formatTokenAmountPlain(
          BigInt.one,
          nftTokenId,
          metadata: metaFor(nftTokenId),
          isNftContext: true,
        );
        return ContractCallActionSummary(
          actionTitle: 'Put $item up for auction',
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
    }

    // 3b. Verified Limit Order / NFT Offer creation.
    if (rootMatches &&
        verifiedTopTemplate.kind ==
            KnownContractTemplateKind.indexedLimitOrder &&
        artifact != null) {
      final b = artifact.bindings;
      final maker = _bindingHex32(b, 'maker');
      final makerPayout = _bindingHex32(b, 'maker_payout');
      final quoteToken = _bindingHex32(b, 'quote_token');
      final quoteRules = _bindingHex32(b, 'quote_rules');
      final priceNum = _bindingBigInt(b, 'price_num');
      final priceDen = _bindingBigInt(b, 'price_den');
      final minFill = _bindingBigInt(b, 'min_fill');

      final validQuoteRules =
          quoteToken != null &&
          quoteRules != null &&
          (quoteToken == _zero32Hex
              ? quoteRules == _zero32Hex
              : (quoteRules == _zero32Hex ||
                    quoteRules == universalStandardTransferRulesRootHexConst));
      final validPricing =
          priceNum != null &&
          priceNum > BigInt.zero &&
          priceDen != null &&
          priceDen > BigInt.zero &&
          minFill != null &&
          minFill > BigInt.zero;

      final out = lockedOutputs.length == 1 ? lockedOutputs.single : null;
      if (validQuoteRules &&
          validPricing &&
          isOwnedPubKey(maker) &&
          isOwnedRoot(makerPayout) &&
          out != null &&
          !out.burn &&
          (out.stateRoot == null ||
              out.stateRoot!.toLowerCase() == _zero32Hex) &&
          out.value > BigInt.zero &&
          out.value >= minFill) {
        if (out.tokenId == null &&
            quoteToken != _zero32Hex &&
            lockedXpi == out.value &&
            lockedInContractTokens.isEmpty &&
            nonFeeXpiOut == lockedXpi &&
            negativeTokens.isEmpty &&
            positiveTokens.isEmpty &&
            _outputHasExclusiveBranch(out, verifiedTopTemplate.root)) {
          final quoteMeta = metaFor(quoteToken);
          final noun = _isLimitOrderOffer(b, quoteMeta, lockedXpi: lockedXpi)
              ? 'an offer'
              : 'a buy order';
          return ContractCallActionSummary(
            actionTitle: 'Lock ${formatExactXpiCompact(lockedXpi)} in $noun',
            contractDetailLabel: contractDetailLabel,
            nftTokenIds: List<String>.unmodifiable(nftTokenIds),
          );
        }
        if (out.tokenId != null &&
            out.tokenId!.toLowerCase() != quoteToken &&
            lockedXpi == BigInt.zero &&
            lockedInContractTokens.length == 1 &&
            lockedInContractTokens.single.tokenId.toLowerCase() ==
                out.tokenId!.toLowerCase() &&
            lockedInContractTokens.single.value == out.value &&
            nonFeeXpiOut == BigInt.zero &&
            negativeTokens.length == 1 &&
            negativeTokens.single.tokenId.toLowerCase() ==
                out.tokenId!.toLowerCase() &&
            negativeTokens.single.deltaAtoms == -out.value &&
            positiveTokens.isEmpty &&
            (_outputHasExclusiveBranch(out, verifiedTopTemplate.root) ||
                _outputHasRequiredPair(
                  out,
                  universalStandardTransferRulesRootHexConst,
                  verifiedTopTemplate.root,
                ))) {
          final tid = out.tokenId!.toLowerCase();
          final item = formatTokenAmountPlain(
            out.value,
            tid,
            metadata: metaFor(tid),
          );
          return ContractCallActionSummary(
            actionTitle: 'Lock $item in a sell order',
            contractDetailLabel: contractDetailLabel,
            nftTokenIds: List<String>.unmodifiable(nftTokenIds),
          );
        }
      }
    }

    return ContractCallActionSummary(
      actionTitle: 'Lock funds in a contract',
      contractDetailLabel: contractDetailLabel,
      nftTokenIds: List<String>.unmodifiable(nftTokenIds),
    );
  }

  // 4. Executing contract witnesses.
  final nonHelperItems = [
    for (final item in verifiedExecuted)
      if (item.witness.methodName != 'release_bid') item,
  ];
  final helperItems = [
    for (final item in verifiedExecuted)
      if (item.witness.methodName == 'release_bid') item,
  ];

  // 4a. Verified NFT Auction execution (bid, dutch_buy, settle, cancel).
  if (nonHelperItems.length == 1 &&
      helperItems.length <= 1 &&
      verifiedExecuted.every(
        (item) =>
            item.verified?.kind == KnownContractTemplateKind.nftAuctionLc2,
      )) {
    final primaryItem = nonHelperItems.single;
    final primary = primaryItem.witness;
    final root = primaryItem.verified!.root;
    final helper = helperItems.isNotEmpty ? helperItems.single.witness : null;
    final sameRoot =
        helper == null || helperItems.single.verified!.root == root;

    final b = primary.bindings;
    final sellerPub = _bindingHex32(b, 'seller_pubkey');
    final nftTokenId = _bindingHex32(b, 'nft_token');
    final nftRules = _bindingHex32(b, 'nft_rules');
    final auctionKind = _bindingBigInt(b, 'auction_kind');
    final reservePrice = _bindingBigInt(b, 'reserve_price');
    final minIncrement = _bindingBigInt(b, 'min_increment');
    final startTime = _bindingBigInt(b, 'start_time');
    final endTime = _bindingBigInt(b, 'end_time');
    final settleDelay = _bindingBigInt(b, 'settle_delay');

    final validNftCoin =
        sameRoot &&
        nftTokenId != null &&
        nftTokenId != _zero32Hex &&
        nftRules != null &&
        primary.inputIndex == 0 &&
        primary.coinTokenId?.toLowerCase() == nftTokenId &&
        primary.coinValue == BigInt.one;
    final validHelperCoin =
        helper == null ||
        (helper.inputIndex == 1 &&
            helper.coinTokenId == null &&
            helper.coinValue != null &&
            helper.coinValue! > BigInt.zero &&
            (primary.prevTxid == null ||
                helper.prevTxid == null ||
                helper.prevTxid!.toLowerCase() ==
                    primary.prevTxid!.toLowerCase()) &&
            (primary.prevIndex == null || primary.prevIndex == 0));

    if (validNftCoin && validHelperCoin) {
      nftTokenIds.add(nftTokenId);
      final nftMeta = metaFor(nftTokenId);
      // The auction sells one atom. Of a token with decimals that is next to nothing: "0.0001 WK".
      // A name without a number reads like a part of the sentence: "Bid 6 XPI on Credit".
      final nftName = nftMeta?.name ?? nftMeta?.symbol;
      final nftLabel =
          _isNftMetadata(nftMeta) &&
              nftName != null &&
              (nftMeta?.decimals ?? 0) == 0 &&
              _endsWithNumberPattern.hasMatch(nftName)
          ? disambiguateTokenLabel(nftName, nftTokenId)
          : formatTokenAmountPlain(
              BigInt.one,
              nftTokenId,
              metadata: nftMeta,
              isNftContext: true,
            );
      ContractCallOutputSummary? outputAt(int idx) {
        for (final o in txOutputs) {
          if (o.index == idx) return o;
        }
        return null;
      }

      if (primary.methodName == 'bid') {
        final prevBid = _bindingBigInt(primary.args, 'prev_bid');
        final prevBidder = _bindingHex32(primary.args, 'prev_bidder');
        final newBid = _bindingBigInt(primary.args, 'new_bid');
        final newBidder = _bindingHex32(primary.args, 'new_bidder');
        final validEnglish =
            auctionKind == BigInt.zero &&
            reservePrice != null &&
            reservePrice > BigInt.zero &&
            minIncrement != null &&
            minIncrement > BigInt.zero &&
            startTime != null &&
            endTime != null &&
            endTime > startTime &&
            settleDelay != null &&
            settleDelay >= BigInt.one &&
            settleDelay <= BigInt.from(65535);
        final nextState = (newBid != null && newBidder != null)
            ? computeNftAuctionStateRoot(newBid, newBidder)
            : null;
        final prevStateOk = prevBid == BigInt.zero
            ? ((primary.coinStateRoot == null ||
                      primary.coinStateRoot!.toLowerCase() == _zero32Hex) &&
                  helper == null)
            : (prevBid != null &&
                  prevBid > BigInt.zero &&
                  prevBidder != null &&
                  helper != null &&
                  helper.coinValue == prevBid &&
                  newBid != null &&
                  minIncrement != null &&
                  newBid >= prevBid + minIncrement &&
                  primary.coinStateRoot?.toLowerCase() ==
                      computeNftAuctionStateRoot(prevBid, prevBidder));
        final out0 = outputAt(0);
        final out1 = outputAt(1);
        final out2 = (prevBid != null && prevBid > BigInt.zero)
            ? outputAt(2)
            : null;
        final refundOutOk =
            prevBid == BigInt.zero ||
            (out2 != null &&
                !out2.burn &&
                out2.tokenId == null &&
                (out2.stateRoot == null ||
                    out2.stateRoot!.toLowerCase() == _zero32Hex) &&
                out2.value == prevBid &&
                prevBidder != null &&
                _outputHasExclusiveBranch(out2, prevBidder));
        final expectedNonFeeXpiOut = newBid == null
            ? -BigInt.one
            : ((prevBid != null &&
                      prevBid > BigInt.zero &&
                      isOwnedRoot(prevBidder))
                  ? newBid - prevBid
                  : newBid);

        if (validEnglish &&
            prevStateOk &&
            refundOutOk &&
            newBid != null &&
            newBid >= reservePrice &&
            newBidder != null &&
            newBidder != _zero32Hex &&
            newBidder != root &&
            newBidder != nftRules &&
            isOwnedRoot(newBidder) &&
            nextState != null &&
            out0 != null &&
            !out0.burn &&
            out0.tokenId?.toLowerCase() == nftTokenId &&
            out0.value == BigInt.one &&
            out0.stateRoot?.toLowerCase() == nextState &&
            _outputMatchesTokenPolicy(out0, root, nftRules) &&
            out1 != null &&
            !out1.burn &&
            out1.tokenId == null &&
            (out1.stateRoot == null ||
                out1.stateRoot!.toLowerCase() == _zero32Hex) &&
            out1.value == newBid &&
            _outputHasExclusiveBranch(out1, root) &&
            continuationAtoms == newBid &&
            nonFeeXpiOut > BigInt.zero &&
            nonFeeXpiOut == expectedNonFeeXpiOut &&
            negativeTokens.isEmpty &&
            positiveTokens.isEmpty) {
          return ContractCallActionSummary(
            actionTitle: 'Bid ${formatExactXpiCompact(newBid)} on $nftLabel',
            contractDetailLabel: contractDetailLabel,
            nftTokenIds: List<String>.unmodifiable(nftTokenIds),
          );
        }
      } else if (primary.methodName == 'dutch_buy') {
        final buyer = _bindingHex32(primary.args, 'buyer');
        final recv = positiveTokens
            .where((t) => t.tokenId.toLowerCase() == nftTokenId)
            .firstOrNull;
        if (auctionKind == BigInt.one &&
            helper == null &&
            (primary.coinStateRoot == null ||
                primary.coinStateRoot!.toLowerCase() == _zero32Hex) &&
            isOwnedRoot(buyer) &&
            recv != null &&
            recv.deltaAtoms == BigInt.one &&
            positiveTokens.length == 1 &&
            negativeTokens.isEmpty &&
            nonFeeXpiOut > BigInt.zero &&
            (reservePrice == null || nonFeeXpiOut >= reservePrice)) {
          final item = formatTokenAmountPlain(
            BigInt.one,
            nftTokenId,
            metadata: nftMeta,
            isNftContext: true,
          );
          return ContractCallActionSummary(
            actionTitle: 'Buy $item for ${formatExactXpiCompact(nonFeeXpiOut)}',
            contractDetailLabel: contractDetailLabel,
            nftTokenIds: List<String>.unmodifiable(nftTokenIds),
          );
        }
      } else if (primary.methodName == 'settle') {
        final highestBid = _bindingBigInt(primary.args, 'highest_bid');
        final highestBidder = _bindingHex32(primary.args, 'highest_bidder');
        final settleStateOk =
            auctionKind == BigInt.zero &&
            helper != null &&
            highestBid != null &&
            highestBid > BigInt.zero &&
            highestBidder != null &&
            helper.coinValue == highestBid &&
            primary.coinStateRoot?.toLowerCase() ==
                computeNftAuctionStateRoot(highestBid, highestBidder);
        if (settleStateOk) {
          final recv = positiveTokens
              .where((t) => t.tokenId.toLowerCase() == nftTokenId)
              .firstOrNull;
          if (recv != null &&
              recv.deltaAtoms == BigInt.one &&
              positiveTokens.length == 1 &&
              negativeTokens.isEmpty &&
              nonFeeXpiOut == BigInt.zero &&
              xpiReceive == BigInt.zero) {
            final item = formatTokenAmountPlain(
              BigInt.one,
              nftTokenId,
              metadata: nftMeta,
              isNftContext: true,
            );
            return ContractCallActionSummary(
              actionTitle: 'Claim $item from auction',
              contractDetailLabel: contractDetailLabel,
              nftTokenIds: List<String>.unmodifiable(nftTokenIds),
            );
          }
          if (xpiReceive > BigInt.zero &&
              positiveTokens.isEmpty &&
              negativeTokens.isEmpty &&
              nonFeeXpiOut == BigInt.zero) {
            return ContractCallActionSummary(
              actionTitle:
                  'Settle auction and receive ${formatExactXpiCompact(xpiReceive)}',
              contractDetailLabel: contractDetailLabel,
              nftTokenIds: List<String>.unmodifiable(nftTokenIds),
            );
          }
          if (nonFeeXpiOut == BigInt.zero &&
              xpiReceive == BigInt.zero &&
              negativeTokens.isEmpty &&
              positiveTokens.isEmpty) {
            return ContractCallActionSummary(
              actionTitle: 'Settle auction for $nftLabel',
              contractDetailLabel: contractDetailLabel,
              nftTokenIds: List<String>.unmodifiable(nftTokenIds),
            );
          }
        }
      } else if (primary.methodName == 'cancel') {
        final recv = positiveTokens
            .where((t) => t.tokenId.toLowerCase() == nftTokenId)
            .firstOrNull;
        if (helper == null &&
            (primary.coinStateRoot == null ||
                primary.coinStateRoot!.toLowerCase() == _zero32Hex) &&
            isOwnedPubKey(sellerPub) &&
            recv != null &&
            recv.deltaAtoms == BigInt.one &&
            positiveTokens.length == 1 &&
            negativeTokens.isEmpty &&
            nonFeeXpiOut == BigInt.zero &&
            xpiReceive == BigInt.zero) {
          final item = formatTokenAmountPlain(
            BigInt.one,
            nftTokenId,
            metadata: nftMeta,
            isNftContext: true,
          );
          return ContractCallActionSummary(
            actionTitle: 'Cancel auction and reclaim $item',
            contractDetailLabel: contractDetailLabel,
            nftTokenIds: List<String>.unmodifiable(nftTokenIds),
          );
        }
      }
    }
  }

  // 4b. Verified Limit Order / Offer execution (fill, cancel).
  if (verifiedExecuted.every(
    (item) =>
        item.verified?.kind == KnownContractTemplateKind.indexedLimitOrder,
  )) {
    final primary = verifiedExecuted.first.witness;
    final quoteToken = _bindingHex32(primary.bindings, 'quote_token');
    final quoteMeta = quoteToken != null && quoteToken != _zero32Hex
        ? metaFor(quoteToken)
        : null;
    final isOfferContract = _isLimitOrderOffer(primary.bindings, quoteMeta);

    if (executedWitnesses.every((w) => w.methodName == 'fill')) {
      if (nonFeeXpiOut > BigInt.zero &&
          positiveTokens.length == 1 &&
          negativeTokens.isEmpty) {
        final tok = positiveTokens.single;
        final item = formatTokenAmountPlain(
          tok.deltaAtoms,
          tok.tokenId,
          metadata: metaFor(tok.tokenId),
        );
        return ContractCallActionSummary(
          actionTitle: 'Buy $item for ${formatExactXpiCompact(nonFeeXpiOut)}',
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
      if (xpiReceive > BigInt.zero &&
          negativeTokens.length == 1 &&
          positiveTokens.isEmpty) {
        final tok = negativeTokens.single;
        final isNftSale = isOfferContract && tok.deltaAtoms == -BigInt.one;
        if (isNftSale) nftTokenIds.add(tok.tokenId.toLowerCase());
        final item = formatTokenAmountPlain(
          -tok.deltaAtoms,
          tok.tokenId,
          metadata: metaFor(tok.tokenId),
          isNftContext: isNftSale,
        );
        return ContractCallActionSummary(
          actionTitle: 'Sell $item for ${formatExactXpiCompact(xpiReceive)}',
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
      if (negativeTokens.length == 1 &&
          positiveTokens.length == 1 &&
          nonFeeXpiOut == BigInt.zero) {
        final payTok = negativeTokens.single;
        final recvTok = positiveTokens.single;
        return ContractCallActionSummary(
          actionTitle:
              'Swap ${formatTokenAmountPlain(-payTok.deltaAtoms, payTok.tokenId, metadata: metaFor(payTok.tokenId))} for ${formatTokenAmountPlain(recvTok.deltaAtoms, recvTok.tokenId, metadata: metaFor(recvTok.tokenId))}',
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
    } else if (executedWitnesses.every(
      (w) =>
          w.methodName == 'cancel' &&
          isOwnedPubKey(_bindingHex32(w.bindings, 'maker')),
    )) {
      final noun = isOfferContract ? 'offer' : 'order';
      final partly = _outputsLeftIn(
        executedWitnesses,
        txOutputs,
        isOwnedRoot,
      ).isNotEmpty;
      String reclaim(String amount) => partly
          ? 'Take $amount out of an $noun'
          : 'Cancel $noun and reclaim $amount';
      if (xpiReceive > BigInt.zero &&
          nonFeeXpiOut == BigInt.zero &&
          negativeTokens.isEmpty &&
          positiveTokens.isEmpty) {
        return ContractCallActionSummary(
          actionTitle: reclaim(formatExactXpiCompact(xpiReceive)),
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
      if (positiveTokens.length == 1 &&
          nonFeeXpiOut == BigInt.zero &&
          negativeTokens.isEmpty &&
          xpiReceive == BigInt.zero) {
        final tok = positiveTokens.single;
        return ContractCallActionSummary(
          actionTitle: reclaim(
            formatTokenAmountPlain(
              tok.deltaAtoms,
              tok.tokenId,
              metadata: metaFor(tok.tokenId),
            ),
          ),
          contractDetailLabel: contractDetailLabel,
          nftTokenIds: List<String>.unmodifiable(nftTokenIds),
        );
      }
    }
  }

  // 4c. Generic asset-flow fallback for other contracts. It names no trade when the user's
  // signature opens an unknown contract: what comes out was the user's own.
  final uniqueExecutedRoots = <String>{
    for (final w in executedWitnesses) w.root.toLowerCase(),
  };
  final blockTradeInference =
      executedWitnesses.any((w) => w.methodName == 'cancel') ||
      verifiedExecuted.any(
        (item) => item.verified == null && item.witness.hasWalletFilledSig,
      ) ||
      (executedWitnesses.any((w) => w.hasWalletFilledSig) &&
          uniqueExecutedRoots.length > 1 &&
          (nonFeeXpiOut > BigInt.zero || negativeTokens.isNotEmpty));

  if (!blockTradeInference) {
    if (nonFeeXpiOut > BigInt.zero &&
        positiveTokens.length == 1 &&
        negativeTokens.isEmpty) {
      final tok = positiveTokens.single;
      return ContractCallActionSummary(
        actionTitle:
            'Buy ${formatTokenAmountPlain(tok.deltaAtoms, tok.tokenId, metadata: metaFor(tok.tokenId))} for ${formatExactXpiCompact(nonFeeXpiOut)}',
        contractDetailLabel: contractDetailLabel,
        nftTokenIds: List<String>.unmodifiable(nftTokenIds),
      );
    }
    if (xpiReceive > BigInt.zero &&
        negativeTokens.length == 1 &&
        positiveTokens.isEmpty) {
      final tok = negativeTokens.single;
      return ContractCallActionSummary(
        actionTitle:
            'Sell ${formatTokenAmountPlain(-tok.deltaAtoms, tok.tokenId, metadata: metaFor(tok.tokenId))} for ${formatExactXpiCompact(xpiReceive)}',
        contractDetailLabel: contractDetailLabel,
        nftTokenIds: List<String>.unmodifiable(nftTokenIds),
      );
    }
    if (negativeTokens.length == 1 &&
        positiveTokens.length == 1 &&
        nonFeeXpiOut == BigInt.zero) {
      final payTok = negativeTokens.single;
      final recvTok = positiveTokens.single;
      return ContractCallActionSummary(
        actionTitle:
            'Swap ${formatTokenAmountPlain(-payTok.deltaAtoms, payTok.tokenId, metadata: metaFor(payTok.tokenId))} for ${formatTokenAmountPlain(recvTok.deltaAtoms, recvTok.tokenId, metadata: metaFor(recvTok.tokenId))}',
        contractDetailLabel: contractDetailLabel,
        nftTokenIds: List<String>.unmodifiable(nftTokenIds),
      );
    }
  }
  if (nonFeeXpiOut == BigInt.zero && negativeTokens.isEmpty) {
    if (xpiReceive > BigInt.zero && positiveTokens.isEmpty) {
      return ContractCallActionSummary(
        actionTitle:
            'Receive ${formatExactXpiCompact(xpiReceive)} from contract',
        contractDetailLabel: contractDetailLabel,
        nftTokenIds: List<String>.unmodifiable(nftTokenIds),
      );
    }
    if (positiveTokens.length == 1 && xpiReceive == BigInt.zero) {
      final tok = positiveTokens.single;
      return ContractCallActionSummary(
        actionTitle:
            'Receive ${formatTokenAmountPlain(tok.deltaAtoms, tok.tokenId, metadata: metaFor(tok.tokenId))} from contract',
        contractDetailLabel: contractDetailLabel,
        nftTokenIds: List<String>.unmodifiable(nftTokenIds),
      );
    }
  }
  if ((nonFeeXpiOut > BigInt.zero || negativeTokens.isNotEmpty) &&
      positiveTokens.isEmpty &&
      xpiReceive == BigInt.zero &&
      (continuationAtoms > BigInt.zero ||
          lockedXpi > BigInt.zero ||
          lockedInContractTokens.isNotEmpty)) {
    return ContractCallActionSummary(
      actionTitle: 'Lock funds in a contract',
      contractDetailLabel: contractDetailLabel,
      nftTokenIds: List<String>.unmodifiable(nftTokenIds),
    );
  }
  return ContractCallActionSummary(
    actionTitle: 'Approve contract transaction',
    contractDetailLabel: contractDetailLabel,
    nftTokenIds: List<String>.unmodifiable(nftTokenIds),
  );
}

/// Titles that do not say what the user pays and gets.
const Set<String> _unnamedActionTitles = <String>{
  'Approve contract transaction',
  'Lock funds in a contract',
  'Send funds via contract',
  'Mint tokens',
};

/// Coins that the call puts back under the contracts it opened, by the rule of the accounting
/// ([collectContinuationBackingContractRoots]): every way to spend them runs such a contract, and a
/// branch beside it is the user's, transfer rules, or was on the spent coin. Anything else goes to
/// someone else. If the branches of a spent coin are not given, no branch beside the contract is
/// called new: a line too many is better than coins without a line.
List<ContractCallOutputSummary> _outputsLeftIn(
  Iterable<ExecutedContractWitnessDescriptor> executed,
  List<ContractCallOutputSummary> outputs,
  bool Function(String root) ownsRoot,
) {
  final roots = <String>{for (final w in executed) w.root.toLowerCase()};
  final beside = <String>{
    universalStandardTransferRulesRootHexConst,
    for (final w in executed)
      for (final b in w.coinBranches) b.toLowerCase(),
  };
  final unknownCoin = executed.any((w) => w.coinBranches.isEmpty);
  return [
    for (final o in outputs)
      if (collectContinuationBackingContractRoots(
        burn: o.burn,
        branches: o.branches,
        paths: o.paths,
        spentContractRoots: roots,
        excludedRoots: [
          for (final b in o.branches.map((b) => b.toLowerCase()))
            if (!roots.contains(b) &&
                (unknownCoin || beside.contains(b) || ownsRoot(b)))
              b,
        ],
      ).isNotEmpty)
        o,
  ];
}

/// `2026-12-31 08:05 UTC`, the same in every wallet, whatever the language of the phone.
String _formatUnixTimeUtc(BigInt seconds) {
  if (seconds.isNegative) return 'before 1970';
  if (seconds > BigInt.from(253402300799)) return 'after the year 9999';
  final iso = DateTime.fromMillisecondsSinceEpoch(
    seconds.toInt() * 1000,
    isUtc: true,
  ).toIso8601String();
  return '${iso.substring(0, 16).replaceFirst('T', ' ')} UTC';
}

String _formatDurationPlain(BigInt seconds) {
  BigInt up(int unit) => (seconds + BigInt.from(unit - 1)) ~/ BigInt.from(unit);
  if (seconds >= BigInt.from(172800)) return '${up(86400)} days';
  if (seconds >= BigInt.from(7200)) return '${up(3600)} hours';
  return '${up(60)} minutes';
}

/// The terms the user agrees to, read from the verified contract and transaction and never
/// from the page: what an own order pays, the prices and times of an auction, which NFT a
/// bid is for, coins that go to someone else or stay for sale, and coins that the
/// transaction destroys. [actionTitle] is the title of the same call. Same rules as
/// `deriveContractCallTerms` in the TypeScript SDK, checked against the same vectors.
List<ContractCallTerm> deriveContractCallTerms({
  String? contractRoot,
  ContractArtifactDescriptor? artifact,
  List<ExecutedContractWitnessDescriptor> executedWitnesses =
      const <ExecutedContractWitnessDescriptor>[],
  List<({String tokenId, BigInt deltaAtoms})> tokenDeltas = const [],
  BigInt? lockedInContractXpiAtoms,
  List<({String tokenId, BigInt value})> lockedInContractTokens = const [],
  List<ContractCallOutputSummary> txOutputs =
      const <ContractCallOutputSummary>[],
  // The tokens of every input, of contracts and of the user.
  List<({String? tokenId, BigInt value})> tokensIn = const [],
  required bool Function(String rootHex) ownsRoot,
  required bool Function(String pubkeyHex) ownsPubKey,
  BigInt? thirdPartyNativeOutAtoms,
  List<({String tokenId, BigInt value})> thirdPartyTokensOut = const [],
  // What the user's own balance changes by, to compare with what others get.
  required BigInt xpiDeltaAtoms,
  required BigInt feeAtoms,
  Map<String, VerifiedTokenMetadata> tokenMetadataById = const {},
  String? actionTitle,
}) {
  final terms = <ContractCallTerm>[];
  bool ownsBoth(String? pubkey, String? root) =>
      pubkey != null && root != null && ownsPubKey(pubkey) && ownsRoot(root);
  void auctionEnd(Map<String, Object?> b) {
    final endTime = _bindingBigInt(b, 'end_time');
    final settleDelay = _bindingBigInt(b, 'settle_delay');
    if (endTime == null || settleDelay == null) return;
    terms
      ..add(ContractCallTerm('Ends', _formatUnixTimeUtc(endTime)))
      ..add(
        ContractCallTerm(
          'Paid out after the last bid stood for',
          _formatDurationPlain(settleDelay * BigInt.from(512)),
        ),
      );
  }

  final b = artifact?.bindings ?? const <String, Object?>{};
  final top = executedWitnesses.isEmpty && artifact != null
      ? verifyKnownContractTemplate(
          contract: artifact.contract,
          root: artifact.root ?? contractRoot,
          methods: artifact.methods,
          methodScripts: artifact.methodScripts,
          bindings: artifact.bindings,
        )
      : null;

  if (top?.kind == KnownContractTemplateKind.indexedLimitOrder &&
      ownsBoth(_bindingHex32(b, 'maker'), _bindingHex32(b, 'maker_payout'))) {
    final quoteToken = _bindingHex32(b, 'quote_token');
    final quoteRules = _bindingHex32(b, 'quote_rules');
    final priceNum = _bindingBigInt(b, 'price_num') ?? BigInt.zero;
    final priceDen = _bindingBigInt(b, 'price_den') ?? BigInt.zero;
    final lockedXpi = lockedInContractXpiAtoms ?? BigInt.zero;
    final locked = lockedInContractTokens.isEmpty
        ? lockedXpi
        : (lockedInContractTokens.length == 1 && lockedXpi == BigInt.zero
              ? lockedInContractTokens.single.value
              : BigInt.zero);
    if (quoteToken != null &&
        (quoteRules == _zero32Hex ||
            quoteRules == universalStandardTransferRulesRootHexConst) &&
        priceNum > BigInt.zero &&
        priceDen > BigInt.zero &&
        locked > BigInt.zero &&
        // Nobody can take less than the smallest part.
        locked >= (_bindingBigInt(b, 'min_fill') ?? BigInt.zero)) {
      final receive = (locked * priceNum + priceDen - BigInt.one) ~/ priceDen;
      const label = 'You get when all of it is taken';
      if (quoteToken == _zero32Hex) {
        terms.add(ContractCallTerm(label, formatExactXpiCompact(receive)));
      } else {
        terms
          ..add(
            ContractCallTerm(
              label,
              formatTokenAmountPlain(
                receive,
                quoteToken,
                metadata: tokenMetadataById[quoteToken],
              ),
            ),
          )
          ..add(
            ContractCallTerm(
              'ID of the token you get',
              shortTokenIdLabel(quoteToken),
            ),
          );
      }
    }
  }

  // The auction can only sell, or give back, exactly one unit of its own NFT.
  if (top?.kind == KnownContractTemplateKind.nftAuctionLc2 &&
      lockedInContractTokens.length == 1 &&
      lockedInContractTokens.single.value == BigInt.one &&
      lockedInContractTokens.single.tokenId.toLowerCase() ==
          _bindingHex32(b, 'nft_token') &&
      ownsBoth(
        _bindingHex32(b, 'seller_pubkey'),
        _bindingHex32(b, 'seller_payout'),
      )) {
    final kind = _bindingBigInt(b, 'auction_kind');
    final startPrice = _bindingBigInt(b, 'start_price');
    final reserve = _bindingBigInt(b, 'reserve_price');
    final startTime = _bindingBigInt(b, 'start_time');
    final endTime = _bindingBigInt(b, 'end_time');
    if (reserve != null && startTime != null && endTime != null) {
      if (kind == BigInt.zero) {
        terms
          ..add(
            ContractCallTerm(
              'Lowest price you may get',
              formatExactXpiCompact(reserve),
            ),
          )
          ..add(
            ContractCallTerm(
              'Each new bid must be higher by at least',
              formatExactXpiCompact(
                _bindingBigInt(b, 'min_increment') ?? BigInt.zero,
              ),
            ),
          )
          ..add(ContractCallTerm('Bids from', _formatUnixTimeUtc(startTime)));
        auctionEnd(b);
      } else if (kind == BigInt.one && startPrice != null) {
        terms
          ..add(
            ContractCallTerm(
              'Price at the start',
              formatExactXpiCompact(startPrice),
            ),
          )
          ..add(
            ContractCallTerm(
              'Lowest price you may get',
              formatExactXpiCompact(reserve),
            ),
          )
          ..add(
            ContractCallTerm('Price falls from', _formatUnixTimeUtc(startTime)),
          )
          ..add(
            ContractCallTerm(
              'Lowest price is reached',
              _formatUnixTimeUtc(endTime),
            ),
          );
      }
    }
  }

  // The NFT of a bid or a settlement stays in the auction, so no balance line names it.
  final auction = executedWitnesses
      .where(
        (w) =>
            w.coinTokenId != null &&
            verifyKnownContractTemplate(
                  contract: w.contract,
                  root: w.root,
                  methods: w.methods,
                  methodScripts: w.methodScripts,
                  bindings: w.bindings,
                )?.kind ==
                KnownContractTemplateKind.nftAuctionLc2,
      )
      .firstOrNull;
  final nft = auction?.coinTokenId?.toLowerCase();
  if (auction != null && nft == _bindingHex32(auction.bindings, 'nft_token')) {
    if (!tokenDeltas.any(
      (d) => d.deltaAtoms != BigInt.zero && d.tokenId.toLowerCase() == nft,
    )) {
      terms.add(
        ContractCallTerm(
          _isNftMetadata(tokenMetadataById[nft]) ? 'NFT ID' : 'ID of the token',
          shortTokenIdLabel(nft!),
        ),
      );
    }
    if (auction.methodName == 'bid') auctionEnd(auction.bindings);
  }

  void addAmounts(
    String label,
    BigInt xpiAtoms,
    Map<String, BigInt> tokens, {
    bool warning = true,
  }) {
    if (xpiAtoms > BigInt.zero) {
      terms.add(
        ContractCallTerm(
          label,
          formatExactXpiCompact(xpiAtoms),
          warning: warning,
        ),
      );
    }
    for (final MapEntry(key: id, value: atoms) in tokens.entries) {
      if (atoms <= BigInt.zero) continue;
      final amount = formatTokenAmountPlain(
        atoms,
        id,
        metadata: tokenMetadataById[id],
        isNftContext: id == nft,
      );
      final shortId = shortTokenIdLabel(id);
      terms.add(
        ContractCallTerm(
          label,
          amount.contains(shortId) ? amount : '$amount ($shortId)',
          warning: warning,
        ),
      );
    }
  }

  Map<String, BigInt> sumTokens(
    Iterable<({String? tokenId, BigInt value})> list,
  ) {
    final sums = <String, BigInt>{};
    for (final (:tokenId, :value) in list) {
      if (tokenId == null) continue;
      sums.update(
        tokenId.toLowerCase(),
        (sum) => sum + value,
        ifAbsent: () => value,
      );
    }
    return sums;
  }

  Map<String, BigInt> tokensOf(Iterable<ContractCallOutputSummary> list) =>
      sumTokens(list.map((o) => (tokenId: o.tokenId, value: o.value)));
  BigInt xpiOf(Iterable<ContractCallOutputSummary> list) => list
      .where((o) => o.tokenId == null)
      .fold(BigInt.zero, (sum, o) => sum + o.value);

  // A named trade already says its whole price.
  final isNamedTrade =
      actionTitle != null &&
      !_unnamedActionTitles.contains(actionTitle) &&
      !actionTitle.startsWith('Receive ');
  KnownContractTemplateKind? kindOf(ExecutedContractWitnessDescriptor w) =>
      verifyKnownContractTemplate(
        contract: w.contract,
        root: w.root,
        methods: w.methods,
        methodScripts: w.methodScripts,
        bindings: w.bindings,
      )?.kind;
  final left = _outputsLeftIn(
    executedWitnesses.where(
      (w) =>
          w.methodName == 'cancel' &&
          kindOf(w) == KnownContractTemplateKind.indexedLimitOrder,
    ),
    txOutputs,
    ownsRoot,
  );
  addAmounts('Not cancelled, can still be bought', xpiOf(left), tokensOf(left));
  // An unknown contract may now obey somebody else: its new state is the page's choice.
  final kept = _outputsLeftIn(
    executedWitnesses.where(
      (w) => (w.hasWalletFilledSig || !isNamedTrade) && kindOf(w) == null,
    ),
    txOutputs,
    ownsRoot,
  );
  addAmounts(
    'Stays in the contract. Vase cannot tell who can take it',
    xpiOf(kept),
    tokensOf(kept),
  );

  // New tokens that are locked at once never show up in the user's balance. The phone takes no
  // mints beside a contract call and signs only the whole transaction, so it has no
  // `mintedNotToUser` and `notFixedBySignature` of the TypeScript SDK.
  if (executedWitnesses.isEmpty) {
    final minted = sumTokens(lockedInContractTokens);
    for (final d in tokenDeltas) {
      final id = d.tokenId.toLowerCase();
      if (d.deltaAtoms.isNegative && minted.containsKey(id)) {
        minted[id] = minted[id]! + d.deltaAtoms;
      }
    }
    addAmounts(
      'New tokens that go into a contract, not to you',
      BigInt.zero,
      minted,
    );
  }

  // To pay someone else is ordinary, so this line is no warning. The title of a named trade says
  // what the user pays, so there it stands only when others get more than that.
  var xpiToOthers = thirdPartyNativeOutAtoms ?? BigInt.zero;
  final tokensToOthers = sumTokens(thirdPartyTokensOut);
  if (executedWitnesses.isNotEmpty && isNamedTrade) {
    if (xpiToOthers <= -xpiDeltaAtoms - feeAtoms) xpiToOthers = BigInt.zero;
    for (final d in tokenDeltas) {
      final id = d.tokenId.toLowerCase();
      if ((tokensToOthers[id] ?? BigInt.zero) <= -d.deltaAtoms) {
        tokensToOthers.remove(id);
      }
    }
  }
  addAmounts(
    'Goes to someone else or to another contract',
    xpiToOthers,
    tokensToOthers,
    warning: false,
  );

  // What is burned, or goes in and does not come out, is gone for ever.
  if (txOutputs.isNotEmpty) {
    final burned = txOutputs.where((o) => o.burn);
    final atomsOut = tokensOf(txOutputs);
    final destroyed = tokensOf(burned);
    for (final MapEntry(key: id, value: atoms) in sumTokens(tokensIn).entries) {
      final missing = atoms - (atomsOut[id] ?? BigInt.zero);
      if (missing > BigInt.zero) {
        destroyed[id] = (destroyed[id] ?? BigInt.zero) + missing;
      }
    }
    addAmounts('Destroyed for ever', xpiOf(burned), destroyed);
  }
  return List<ContractCallTerm>.unmodifiable(terms);
}
