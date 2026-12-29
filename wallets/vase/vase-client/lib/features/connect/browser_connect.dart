import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:http/http.dart' as http;
import 'package:lotus_dart/v2.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/utils/payment.dart';
import 'package:vase/wallet/recovery_material.dart';

/// Normative error codes defined in `docs/lotus/browser-connect.md` §4.1.
enum BrowserConnectErrorCode {
  userRejected('USER_REJECTED'),
  invalidRequest('INVALID_REQUEST'),
  unsupportedChain('UNSUPPORTED_CHAIN'),
  originMismatch('ORIGIN_MISMATCH'),
  callbackRejected('CALLBACK_REJECTED'),
  expiredRequest('EXPIRED_REQUEST'),
  walletLocked('WALLET_LOCKED'),
  internalError('INTERNAL_ERROR');

  const BrowserConnectErrorCode(this.wireValue);
  final String wireValue;
}

/// Fail-closed protocol exception carrying a normative [BrowserConnectErrorCode].
/// Implements [FormatException] so existing link-parsing error handlers catch it.
class BrowserConnectException implements FormatException {
  const BrowserConnectException(this.code, this.message);

  final BrowserConnectErrorCode code;

  @override
  final String message;

  @override
  Object? get source => null;

  @override
  int? get offset => null;

  @override
  String toString() => 'BrowserConnectException(${code.wireValue}): $message';
}

/// Normative `/auth` and `lotus-auth://auth/v1` actions.
enum BrowserConnectAction {
  login('login'),
  signup('signup'),
  link('link'),
  payout('payout'),
  loginPayout('login+payout');

  const BrowserConnectAction(this.wireValue);
  final String wireValue;

  bool get requiresSignature =>
      this == BrowserConnectAction.login ||
      this == BrowserConnectAction.signup ||
      this == BrowserConnectAction.link ||
      this == BrowserConnectAction.loginPayout;

  bool get requestsPayout =>
      this == BrowserConnectAction.payout ||
      this == BrowserConnectAction.loginPayout;

  static BrowserConnectAction parse(String raw) {
    switch (raw.trim().toLowerCase()) {
      case 'login':
      case 'auth':
        return BrowserConnectAction.login;
      case 'signup':
        return BrowserConnectAction.signup;
      case 'link':
        return BrowserConnectAction.link;
      case 'payout':
      case 'address':
        return BrowserConnectAction.payout;
      case 'login+payout':
        return BrowserConnectAction.loginPayout;
      default:
        throw BrowserConnectException(
          BrowserConnectErrorCode.invalidRequest,
          'Unsupported Browser Connect action: $raw',
        );
    }
  }
}

/// Response delivery transport (`responseMode`).
enum BrowserConnectResponseMode {
  fragment('fragment'),
  post('post');

  const BrowserConnectResponseMode(this.wireValue);
  final String wireValue;
}

/// Requested payout destination kind (`destinationKind`).
enum BrowserConnectDestinationKind {
  address('address'),
  paymentCode('payment-code');

  const BrowserConnectDestinationKind(this.wireValue);
  final String wireValue;
}

/// Maximum total URI length permitted by the normative spec (2048 bytes).
const int maxBrowserConnectUriBytes = 2048;

/// Maximum TTL between `issuedAt` and `expiresAt` (600 seconds / 10 minutes).
const Duration maxBrowserConnectTtl = Duration(seconds: 600);

/// Validated `browser-connect/1` `/auth` or `lotus-auth://auth/v1` request.
class BrowserConnectRequest {
  const BrowserConnectRequest({
    required this.action,
    required this.origin,
    required this.callbackUri,
    required this.responseMode,
    required this.requestedChains,
    this.version = '1',
    this.chainId,
    this.destinationKind = BrowserConnectDestinationKind.address,
    this.nonce,
    this.issuedAt,
    this.expiresAt,
    this.state,
    this.statement,
    this.requestedFields = const <String>[],
    this.requiredFields = const <String>[],
    this.appName,
  });

  final String version;
  final BrowserConnectAction action;
  final String origin;
  final Uri callbackUri;
  final BrowserConnectResponseMode responseMode;
  final String? chainId;
  final List<String> requestedChains;
  final BrowserConnectDestinationKind destinationKind;
  final String? nonce;
  final String? issuedAt;
  final String? expiresAt;
  final String? state;
  final String? statement;
  final List<String> requestedFields;
  final List<String> requiredFields;
  final String? appName;

  bool get preferPaymentCode =>
      destinationKind == BrowserConnectDestinationKind.paymentCode;

  String get displayHost => callbackUri.host;
}

/// Validated `/pair` Universal Link pointer (never carries PIN or key material).
class UniversalPairRequest {
  const UniversalPairRequest({
    required this.sessionId,
    this.bouncerUrl,
  });

  final String sessionId;
  final String? bouncerUrl;
}

/// Validated `/send` Universal Link payment intent.
class UniversalSendRequest {
  const UniversalSendRequest({
    required this.payment,
    this.chainId,
    this.memo,
    this.origin,
    this.callbackUri,
    this.responseMode = BrowserConnectResponseMode.fragment,
    this.state,
    this.broadcast = true,
    this.intentId,
    this.expiresAt,
    this.requestedCustomerInfo = const <String>[],
  });

  final ParsedPayment payment;
  final String? chainId;
  final String? memo;
  final String? origin;
  final Uri? callbackUri;
  final BrowserConnectResponseMode responseMode;
  final String? state;
  final bool broadcast;
  final String? intentId;
  final String? expiresAt;
  final List<String> requestedCustomerInfo;
}

/// Returns `true` when [raw] is a `browser-connect/1` auth or payout link
/// (`lotus-auth://auth/v1?...`, `https://xpi.cash/a?...`,
/// `https://xpi.cash/auth?...`, or `https://wallet.lotus.net/auth?...`).
bool isBrowserConnectLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || utf8.encode(trimmed).length > maxBrowserConnectUriBytes) {
    return false;
  }
  final lower = trimmed.toLowerCase();
  if (lower.startsWith('lotus-auth://')) return true;
  for (final prefix in const [
    '${constants.unifiedWalletOrigin}/auth',
    '${constants.shortUniversalLinkOrigin}/a',
    '${constants.shortUniversalLinkOrigin}/auth',
  ]) {
    if (lower == prefix ||
        lower.startsWith('$prefix?') ||
        lower.startsWith('$prefix/')) {
      return true;
    }
  }
  return false;
}

/// Returns `true` when [raw] is a Universal Link for sending a payment
/// (`https://xpi.cash/s?...`, `https://xpi.cash/send?...`, or
/// `https://wallet.lotus.net/send?...`).
bool isUniversalSendLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || utf8.encode(trimmed).length > maxBrowserConnectUriBytes) {
    return false;
  }
  final lower = trimmed.toLowerCase();
  return lower.startsWith('${constants.unifiedWalletOrigin}/send?') ||
      lower.startsWith('${constants.shortUniversalLinkOrigin}/s?') ||
      lower.startsWith('${constants.shortUniversalLinkOrigin}/send?');
}

/// Returns `true` when [raw] is a Universal Link for device pairing
/// (`https://xpi.cash/p?...`, `https://xpi.cash/pair?...`, or
/// `https://wallet.lotus.net/pair?...`).
bool isUniversalPairLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || utf8.encode(trimmed).length > maxBrowserConnectUriBytes) {
    return false;
  }
  final lower = trimmed.toLowerCase();
  return lower.startsWith('${constants.unifiedWalletOrigin}/pair?') ||
      lower.startsWith('${constants.shortUniversalLinkOrigin}/p?') ||
      lower.startsWith('${constants.shortUniversalLinkOrigin}/pair?');
}

/// Builds a short Universal Link for sending/receiving (`https://xpi.cash/s?to=...`)
/// that opens Dart Vase directly when installed or falls back to Web Vase.
String buildShortUniversalSendUrl({
  required String to,
  BigInt? amountAtoms,
  String? memo,
  String origin = constants.shortUniversalLinkOrigin,
}) {
  final cleanOrigin = origin.endsWith('/')
      ? origin.substring(0, origin.length - 1)
      : origin;
  final cleanTo = to.trim();
  if (cleanTo.isEmpty) {
    throw const FormatException('Destination address must not be empty');
  }
  final path = cleanOrigin == constants.shortUniversalLinkOrigin ? '/s' : '/send';
  final query = <String, String>{
    'to': cleanTo,
    if (amountAtoms != null && amountAtoms > BigInt.zero)
      'amount': atomsToXpi(amountAtoms),
    if (memo != null && memo.trim().isNotEmpty) 'memo': memo.trim(),
  };
  return Uri.parse('$cleanOrigin$path').replace(queryParameters: query).toString();
}

/// Builds a zero-secret short Universal Link for device pairing (`https://xpi.cash/p?v=1&s=...`).
/// Never embeds the 6-digit pairing PIN or any secret in the URL.
String buildShortUniversalPairUrl({
  required String sessionId,
  String? bouncerUrl,
  String origin = constants.shortUniversalLinkOrigin,
}) {
  final cleanSession = sessionId.trim().toLowerCase();
  if (!RegExp(r'^[0-9a-f]{32}$').hasMatch(cleanSession)) {
    throw const FormatException('Pairing session ID must be 32 lowercase hex characters');
  }
  final cleanOrigin = origin.endsWith('/')
      ? origin.substring(0, origin.length - 1)
      : origin;
  final path = cleanOrigin == constants.shortUniversalLinkOrigin ? '/p' : '/pair';
  final cleanBouncer = bouncerUrl?.trim().replaceFirst(RegExp(r'/+$'), '');
  final query = <String, String>{
    'v': '1',
    's': cleanSession,
    if (cleanBouncer != null &&
        cleanBouncer.isNotEmpty &&
        cleanBouncer != constants.unifiedWalletOrigin)
      'b': cleanBouncer,
  };
  return Uri.parse('$cleanOrigin$path').replace(queryParameters: query).toString();
}

bool _isLoopbackHost(String host) {
  final lower = host.toLowerCase();
  return lower == 'localhost' || lower == '127.0.0.1';
}

String _validateCanonicalOrigin(
  Uri uri, {
  required BrowserConnectErrorCode errorCode,
  bool allowLoopback = false,
  bool allowPath = false,
}) {
  final scheme = uri.scheme.toLowerCase();
  final validScheme =
      scheme == 'https' ||
      (allowLoopback && scheme == 'http' && _isLoopbackHost(uri.host));
  if (!validScheme ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasFragment) {
    throw BrowserConnectException(
      errorCode,
      'URL must be a clean HTTPS URL without credentials or fragments',
    );
  }
  if (!allowPath && (uri.path.isNotEmpty && uri.path != '/' || uri.hasQuery)) {
    throw BrowserConnectException(
      errorCode,
      'Origin must not include a path or query string',
    );
  }
  final defaultPort = scheme == 'https' ? 443 : 80;
  final port = uri.hasPort && uri.port != defaultPort ? ':${uri.port}' : '';
  return '$scheme://${uri.host.toLowerCase()}$port';
}

void _validateExpiry({
  String? issuedAt,
  String? expiresAt,
  DateTime? now,
}) {
  final current = (now ?? DateTime.now().toUtc()).toUtc();
  DateTime? parsedIssued;
  DateTime? parsedExpires;

  if (issuedAt != null && issuedAt.isNotEmpty) {
    parsedIssued = DateTime.tryParse(issuedAt)?.toUtc();
    if (parsedIssued == null) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.invalidRequest,
        'Invalid issuedAt timestamp',
      );
    }
  }
  if (expiresAt != null && expiresAt.isNotEmpty) {
    parsedExpires = DateTime.tryParse(expiresAt)?.toUtc();
    if (parsedExpires == null) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.invalidRequest,
        'Invalid expiresAt timestamp',
      );
    }
    if (parsedIssued != null) {
      if (!parsedExpires.isAfter(parsedIssued)) {
        throw const BrowserConnectException(
          BrowserConnectErrorCode.expiredRequest,
          'expiresAt must be strictly after issuedAt',
        );
      }
      if (parsedExpires.difference(parsedIssued) > maxBrowserConnectTtl) {
        throw const BrowserConnectException(
          BrowserConnectErrorCode.expiredRequest,
          'Request TTL exceeds the 10-minute maximum',
        );
      }
    }
    if (current.isAfter(parsedExpires)) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.expiredRequest,
        'Request has expired',
      );
    }
  }
}

List<String> _splitCsv(String? raw, {int maxItems = 16}) {
  final trimmed = (raw ?? '').trim();
  if (trimmed.isEmpty) return const <String>[];
  final items = trimmed
      .split(',')
      .map((e) => e.trim())
      .where((e) => e.isNotEmpty)
      .toList(growable: false);
  if (items.length > maxItems) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Too many comma-separated items in request parameter',
    );
  }
  return items;
}

/// Parses and validates a `browser-connect/1` `/auth` Universal Link or
/// `lotus-auth://auth/v1` deep link per `docs/lotus/browser-connect.md` §2.1.
BrowserConnectRequest parseBrowserConnectLink(
  String raw, {
  DateTime? now,
  bool allowLoopback = false,
}) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty ||
      utf8.encode(trimmed).length > maxBrowserConnectUriBytes) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Browser Connect link is empty or exceeds 2048 bytes',
    );
  }
  final uri = Uri.tryParse(trimmed);
  if (uri == null) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Malformed Browser Connect URI',
    );
  }

  final isNativeScheme = uri.scheme.toLowerCase() == 'lotus-auth';
  final walletHost = Uri.parse(constants.unifiedWalletOrigin).host.toLowerCase();
  final shortHost = Uri.parse(constants.shortUniversalLinkOrigin).host.toLowerCase();
  final host = uri.host.toLowerCase();
  final isUniversalLink =
      uri.scheme.toLowerCase() == 'https' &&
      ((host == walletHost &&
              (uri.path == '/auth' || uri.path.startsWith('/auth/'))) ||
          (host == shortHost &&
              (uri.path == '/a' ||
                  uri.path.startsWith('/a/') ||
                  uri.path == '/auth' ||
                  uri.path.startsWith('/auth/'))));

  if (!isNativeScheme && !isUniversalLink) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.originMismatch,
      'Unsupported Browser Connect link scheme or host',
    );
  }
  if (isNativeScheme &&
      uri.host.toLowerCase() != 'auth' &&
      uri.path != '/auth/v1' &&
      uri.path != '/v1') {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Unsupported lotus-auth route',
    );
  }

  final params = uri.queryParameters;

  final version = (params['v'] ?? '1').trim();
  if (version != '1') {
    throw BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Unsupported Browser Connect version: $version',
    );
  }

  final rawCallback = (params['callback'] ?? '').trim();
  if (rawCallback.isEmpty || rawCallback.length > 512) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.callbackRejected,
      'Missing or oversized callback URL',
    );
  }
  final callbackUri = Uri.tryParse(rawCallback);
  if (callbackUri == null) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.callbackRejected,
      'Malformed callback URL',
    );
  }
  final callbackOrigin = _validateCanonicalOrigin(
    callbackUri,
    errorCode: BrowserConnectErrorCode.callbackRejected,
    allowLoopback: allowLoopback,
    allowPath: true,
  );

  final rawOrigin = (params['origin'] ?? '').trim();
  if (rawOrigin.isNotEmpty) {
    if (rawOrigin.length > 256) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.originMismatch,
        'Origin exceeds 256 characters',
      );
    }
    final parsedOrigin = Uri.tryParse(rawOrigin);
    if (parsedOrigin == null) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.originMismatch,
        'Malformed requesting origin',
      );
    }
    final canonicalOrigin = _validateCanonicalOrigin(
      parsedOrigin,
      errorCode: BrowserConnectErrorCode.originMismatch,
      allowLoopback: allowLoopback,
    );
    if (canonicalOrigin != callbackOrigin) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.callbackRejected,
        'Callback URL must match the verified requesting HTTPS origin',
      );
    }
  }

  final rawAction = (params['action'] ?? params['mode'] ?? '').trim();
  final requestedChains = _splitCsv(
    params['requestedChains'] ?? params['chains'],
    maxItems: 8,
  );
  final chainId = params['chainId']?.trim();
  final nonce = params['nonce']?.trim();

  final BrowserConnectAction action;
  if (rawAction.isNotEmpty) {
    action = BrowserConnectAction.parse(rawAction);
  } else if ((requestedChains.isNotEmpty ||
          (chainId != null && chainId.isNotEmpty)) &&
      (nonce == null || nonce.isEmpty)) {
    action = BrowserConnectAction.payout;
  } else {
    action = BrowserConnectAction.login;
  }

  final rawResponseMode = (params['responseMode'] ?? '').trim().toLowerCase();
  final BrowserConnectResponseMode responseMode;
  if (rawResponseMode.isEmpty) {
    responseMode = isUniversalLink
        ? BrowserConnectResponseMode.fragment
        : BrowserConnectResponseMode.post;
  } else if (rawResponseMode == 'fragment') {
    responseMode = BrowserConnectResponseMode.fragment;
  } else if (rawResponseMode == 'post') {
    responseMode = BrowserConnectResponseMode.post;
  } else {
    throw BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Unsupported responseMode: $rawResponseMode',
    );
  }

  if (nonce != null && nonce.length > 128) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Nonce exceeds 128 characters',
    );
  }
  final legacyChallenge = params['challenge']?.trim();
  final resolvedNonce = (nonce != null && nonce.isNotEmpty)
      ? nonce
      : (legacyChallenge != null && legacyChallenge.isNotEmpty
            ? legacyChallenge
            : null);

  if (action.requiresSignature && resolvedNonce == null) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Authentication request requires a nonce',
    );
  }

  final issuedAt = params['issuedAt']?.trim();
  final expiresAt = params['expiresAt']?.trim();
  _validateExpiry(issuedAt: issuedAt, expiresAt: expiresAt, now: now);

  final statement = params['statement']?.trim();
  if (statement != null &&
      (statement.length > 280 || RegExp(r'[\r\n\x00-\x1f]').hasMatch(statement))) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Statement must be single-line UTF-8 and at most 280 characters',
    );
  }

  final rawDestKind = (params['destinationKind'] ?? '').trim().toLowerCase();
  final BrowserConnectDestinationKind destinationKind;
  if (rawDestKind == 'payment-code' ||
      (params['preferPaymentCode'] ?? params['paymentCode'] ?? '')
              .trim()
              .toLowerCase() ==
          'true') {
    destinationKind = BrowserConnectDestinationKind.paymentCode;
  } else if (rawDestKind.isEmpty || rawDestKind == 'address') {
    destinationKind = BrowserConnectDestinationKind.address;
  } else {
    throw BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Unsupported destinationKind: $rawDestKind',
    );
  }

  final state = params['state']?.trim();
  if (state != null && state.length > 128) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'State exceeds 128 characters',
    );
  }

  final requestedFields = _splitCsv(params['requestedFields']);
  final requiredFields = _splitCsv(params['requiredFields']);
  final appName = params['app']?.trim();

  return BrowserConnectRequest(
    version: version,
    action: action,
    origin: callbackOrigin,
    callbackUri: callbackUri,
    responseMode: responseMode,
    chainId: (chainId != null && chainId.isNotEmpty) ? chainId : null,
    requestedChains: requestedChains,
    destinationKind: destinationKind,
    nonce: resolvedNonce,
    issuedAt: (issuedAt != null && issuedAt.isNotEmpty) ? issuedAt : null,
    expiresAt: (expiresAt != null && expiresAt.isNotEmpty) ? expiresAt : null,
    state: (state != null && state.isNotEmpty) ? state : null,
    statement: (statement != null && statement.isNotEmpty) ? statement : null,
    requestedFields: requestedFields,
    requiredFields: requiredFields,
    appName: (appName != null && appName.isNotEmpty) ? appName : null,
  );
}

/// Parses a `/pair` Universal Link (`https://wallet.lotus.net/pair?v=1&scheme=vase-pair:v1&session=...`).
/// Enforces the zero-secret URL invariant: rejects any URL containing PIN or key params.
UniversalPairRequest parseUniversalPairLink(
  String raw, {
  bool allowLoopback = false,
}) {
  final trimmed = raw.trim();
  if (!isUniversalPairLink(trimmed)) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Expected a Lotus Universal pair link',
    );
  }
  final uri = Uri.tryParse(trimmed);
  if (uri == null) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Malformed pair URI',
    );
  }
  final params = uri.queryParameters;
  for (final forbidden in const ['pin', 'p', 'seed', 'key', 'secret']) {
    if (params.containsKey(forbidden)) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.invalidRequest,
        'Pairing URL must never embed secrets or PINs',
      );
    }
  }
  final version = (params['v'] ?? '1').trim();
  if (version != '1') {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Unsupported pairing URL version',
    );
  }
  final scheme = (params['scheme'] ?? 'vase-pair:v1').trim();
  if (scheme != 'vase-pair:v1') {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Unsupported pairing scheme',
    );
  }
  final session = (params['session'] ?? params['s'] ?? '').trim().toLowerCase();
  if (!RegExp(r'^[0-9a-f]{32}$').hasMatch(session)) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Pairing session ID must be 32 lowercase hex characters',
    );
  }
  String? bouncer;
  final rawBouncer = (params['bouncer'] ?? params['b'] ?? '').trim();
  if (rawBouncer.isNotEmpty) {
    final parsed = Uri.tryParse(rawBouncer);
    if (parsed == null) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.invalidRequest,
        'Malformed pairing bouncer URL',
      );
    }
    bouncer = _validateCanonicalOrigin(
      parsed,
      errorCode: BrowserConnectErrorCode.invalidRequest,
      allowLoopback: allowLoopback,
    );
  }
  return UniversalPairRequest(sessionId: session, bouncerUrl: bouncer);
}

/// Parses an HTTPS Universal Link `https://wallet.lotus.net/send?...` with full
/// normative metadata (callback, broadcast, intentId, expiresAt, customer info).
UniversalSendRequest parseUniversalSendRequest(
  String raw, {
  V2Network? network,
  DateTime? now,
  bool allowLoopback = false,
}) {
  network ??= constants.activeNetwork;
  final trimmed = raw.trim();
  if (!isUniversalSendLink(trimmed)) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Expected a Lotus Universal send link',
    );
  }
  final uri = Uri.tryParse(trimmed);
  if (uri == null) {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'Malformed Lotus send link',
    );
  }
  final params = uri.queryParameters;

  final expiresAt = params['expiresAt']?.trim();
  _validateExpiry(expiresAt: expiresAt, now: now);

  final ParsedPayment payment;
  final embeddedUri = params['uri']?.trim();
  if (embeddedUri != null && embeddedUri.isNotEmpty) {
    payment = parsePayment(embeddedUri, network: network);
  } else {
    final to = (params['to'] ?? '').trim();
    final addr = (params['address'] ?? '').trim();
    if (to.isNotEmpty && addr.isNotEmpty && to != addr) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.invalidRequest,
        'Conflicting to and address parameters',
      );
    }
    final address = to.isNotEmpty ? to : addr;
    if (address.isEmpty) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.invalidRequest,
        'Universal send link is missing a recipient address',
      );
    }
    final amount = params['amount']?.trim();
    if (amount != null &&
        amount.isNotEmpty &&
        !RegExp(r'^\d+(?:\.\d{1,6})?$').hasMatch(amount)) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.invalidRequest,
        'Invalid XPI amount format',
      );
    }
    final reconstructed = (amount != null && amount.isNotEmpty)
        ? 'lotus:$address?amount=$amount'
        : address;
    payment = parsePayment(reconstructed, network: network);
  }

  Uri? callbackUri;
  String? origin;
  final rawCallback = (params['callback'] ?? '').trim();
  final rawOrigin = (params['origin'] ?? '').trim();
  if (rawCallback.isNotEmpty) {
    final parsedCb = Uri.tryParse(rawCallback);
    if (parsedCb == null) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.callbackRejected,
        'Malformed callback URL',
      );
    }
    final cbOrigin = _validateCanonicalOrigin(
      parsedCb,
      errorCode: BrowserConnectErrorCode.callbackRejected,
      allowLoopback: allowLoopback,
      allowPath: true,
    );
    if (rawOrigin.isNotEmpty) {
      final parsedOrig = Uri.tryParse(rawOrigin);
      if (parsedOrig == null ||
          _validateCanonicalOrigin(
                parsedOrig,
                errorCode: BrowserConnectErrorCode.originMismatch,
                allowLoopback: allowLoopback,
              ) !=
              cbOrigin) {
        throw const BrowserConnectException(
          BrowserConnectErrorCode.callbackRejected,
          'Callback URL must match the requesting origin',
        );
      }
    }
    callbackUri = parsedCb;
    origin = cbOrigin;
  } else if (rawOrigin.isNotEmpty) {
    final parsedOrig = Uri.tryParse(rawOrigin);
    if (parsedOrig == null) {
      throw const BrowserConnectException(
        BrowserConnectErrorCode.originMismatch,
        'Malformed origin',
      );
    }
    origin = _validateCanonicalOrigin(
      parsedOrig,
      errorCode: BrowserConnectErrorCode.originMismatch,
      allowLoopback: allowLoopback,
    );
  }

  final rawMode = (params['responseMode'] ?? 'fragment').trim().toLowerCase();
  final responseMode = rawMode == 'post'
      ? BrowserConnectResponseMode.post
      : BrowserConnectResponseMode.fragment;

  final rawBroadcast = (params['broadcast'] ?? 'true').trim().toLowerCase();
  if (rawBroadcast != 'true' && rawBroadcast != 'false') {
    throw const BrowserConnectException(
      BrowserConnectErrorCode.invalidRequest,
      'broadcast must be true or false',
    );
  }

  return UniversalSendRequest(
    payment: payment,
    chainId: params['chainId']?.trim().isNotEmpty == true
        ? params['chainId']!.trim()
        : null,
    memo: (params['memo'] ?? params['label'])?.trim().isNotEmpty == true
        ? (params['memo'] ?? params['label'])!.trim()
        : null,
    origin: origin,
    callbackUri: callbackUri,
    responseMode: responseMode,
    state: params['state']?.trim().isNotEmpty == true
        ? params['state']!.trim()
        : null,
    broadcast: rawBroadcast == 'true',
    intentId: params['intentId']?.trim().isNotEmpty == true
        ? params['intentId']!.trim()
        : null,
    expiresAt: (expiresAt != null && expiresAt.isNotEmpty) ? expiresAt : null,
    requestedCustomerInfo: _splitCsv(params['requestedCustomerInfo']),
  );
}

/// Parses an HTTPS Universal Link `https://wallet.lotus.net/send?...` into a
/// [ParsedPayment] using the same strict network rules as `lotus:` URIs.
ParsedPayment parseUniversalSendLink(String raw, {V2Network? network}) =>
    parseUniversalSendRequest(raw, network: network).payment;

/// Builds the exact UTF-8 canonical challenge string defined in
/// `docs/lotus/browser-connect.md` (`browser-connect-auth/1`).
String buildBrowserConnectCanonicalChallenge({
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  BrowserConnectAction action = BrowserConnectAction.login,
  Map<String, String>? payoutBindings,
}) {
  final lines = <String>[
    'browser-connect-auth/1',
    'origin:$origin',
    'nonce:$nonce',
    'issuedAt:$issuedAt',
    'expiresAt:$expiresAt',
    'action:${action.wireValue}',
  ];
  if (action == BrowserConnectAction.loginPayout &&
      payoutBindings != null &&
      payoutBindings.isNotEmpty) {
    final sortedKeys = payoutBindings.keys.toList()..sort();
    for (final chain in sortedKeys) {
      lines.add('payout:$chain:${payoutBindings[chain]}');
    }
  }
  return lines.join('\n');
}

Uint8List _sha256(Uint8List data) => SHA256Digest().process(data);

/// Computes the 32-byte BIP-340 tagged hash digest for `browser-connect-auth/1`:
/// `SHA256(SHA256(tag) || SHA256(tag) || UTF8(canonicalChallenge))`.
Uint8List computeBrowserConnectChallengeDigest({
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  BrowserConnectAction action = BrowserConnectAction.login,
  Map<String, String>? payoutBindings,
}) {
  final tagHash = _sha256(Uint8List.fromList(utf8.encode('browser-connect-auth/1')));
  final challengeBytes = utf8.encode(
    buildBrowserConnectCanonicalChallenge(
      origin: origin,
      nonce: nonce,
      issuedAt: issuedAt,
      expiresAt: expiresAt,
      action: action,
      payoutBindings: payoutBindings,
    ),
  );
  final preimage = Uint8List(tagHash.length * 2 + challengeBytes.length)
    ..setRange(0, tagHash.length, tagHash)
    ..setRange(tagHash.length, tagHash.length * 2, tagHash)
    ..setRange(tagHash.length * 2, tagHash.length * 2 + challengeBytes.length, challengeBytes);
  return _sha256(preimage);
}

/// The key this wallet signs in to [origin] with, as in Vase Web. Each site gets
/// its own, so no site learns a payment key or can match the wallet elsewhere.
V2KeyPair browserConnectSiteKey(
  String material,
  String passphrase,
  String origin,
) {
  final seed = walletSeedBytes(material, passphrase);
  final site = deriveSlip13AuthKey(seed, origin);
  seed.fillRange(0, seed.length, 0);
  try {
    return V2KeyPair.fromSecret(site.secret);
  } finally {
    site.dispose();
  }
}

/// Signs the normative BIP-340 tagged hash challenge for `browser-connect-auth/1`.
String signBrowserConnectChallenge(
  V2KeyPair key, {
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  BrowserConnectAction action = BrowserConnectAction.login,
  Map<String, String>? payoutBindings,
  Uint8List? auxRand,
}) {
  final digest = computeBrowserConnectChallengeDigest(
    origin: origin,
    nonce: nonce,
    issuedAt: issuedAt,
    expiresAt: expiresAt,
    action: action,
    payoutBindings: payoutBindings,
  );
  final aux = auxRand ?? _randomBytes32();
  final sig = key.sign(digest, auxRand: aux);
  return HEX.encode(sig);
}

Uint8List _randomBytes32() {
  final random = Random.secure();
  return Uint8List.fromList(List.generate(32, (_) => random.nextInt(256)));
}

/// Encodes a JSON map as unpadded RFC 4648 §5 base64url.
String encodeBase64UrlJson(Map<String, Object?> payload) {
  final bytes = utf8.encode(jsonEncode(payload));
  return base64Url.encode(bytes).replaceAll('=', '');
}

/// Decodes an unpadded RFC 4648 §5 base64url JSON payload.
Map<String, dynamic> decodeBase64UrlJson(String encoded) {
  final padded = base64Url.normalize(encoded);
  final decoded = utf8.decode(base64Url.decode(padded));
  final parsed = jsonDecode(decoded);
  if (parsed is! Map<String, dynamic>) {
    throw const FormatException('Expected a JSON object payload');
  }
  return parsed;
}

/// Builds the normative `WalletAuthenticateResponse.result` JSON map.
Map<String, Object?> buildBrowserConnectAuthResult({
  required String pubkeyHex,
  required String signatureHex,
  required String origin,
  required String nonce,
  required String issuedAt,
  required String expiresAt,
  required BrowserConnectAction action,
  Map<String, String>? chainAddresses,
  String? receiveAddress,
  String? paymentCode,
  BrowserConnectDestinationKind? destinationKind,
}) {
  return <String, Object?>{
    'scheme': 'browser-connect-auth/1',
    'pubkey': pubkeyHex,
    'signature': signatureHex,
    'origin': origin,
    'nonce': nonce,
    'issuedAt': issuedAt,
    'expiresAt': expiresAt,
    'action': action.wireValue,
    if (destinationKind != null) 'destinationKind': destinationKind.wireValue,
    if (receiveAddress != null && receiveAddress.isNotEmpty)
      'receiveAddress': receiveAddress,
    if (paymentCode != null && paymentCode.isNotEmpty)
      'paymentCode': paymentCode,
    if (chainAddresses != null && chainAddresses.isNotEmpty)
      'chainAddresses': chainAddresses,
  };
}

/// Builds the normative `PayoutReturnResult` JSON map for `action=payout`.
Map<String, Object?> buildBrowserConnectPayoutResult({
  required String origin,
  required String chainId,
  required BrowserConnectDestinationKind destinationKind,
  String? receiveAddress,
  String? paymentCode,
  Map<String, String>? chainAddresses,
}) {
  return <String, Object?>{
    'action': BrowserConnectAction.payout.wireValue,
    'origin': origin,
    'chainId': chainId,
    'destinationKind': destinationKind.wireValue,
    if (receiveAddress != null && receiveAddress.isNotEmpty)
      'receiveAddress': receiveAddress,
    if (paymentCode != null && paymentCode.isNotEmpty)
      'paymentCode': paymentCode,
    if (chainAddresses != null && chainAddresses.isNotEmpty)
      'chainAddresses': chainAddresses,
  };
}

/// Builds a canonical `responseMode=fragment` success callback URI:
/// `<callback>#state=<urlenc>&status=ok&result=<base64url-json>`.
/// Never places response payloads in the query string.
Uri buildBrowserConnectFragmentUri(
  Uri callbackUri, {
  required Map<String, Object?> result,
  String? state,
}) {
  final parts = <String>[
    if (state != null && state.isNotEmpty)
      'state=${Uri.encodeQueryComponent(state)}',
    'status=ok',
    'result=${encodeBase64UrlJson(result)}',
  ];
  return callbackUri.replace(fragment: parts.join('&'));
}

/// Builds a canonical `responseMode=fragment` error callback URI:
/// `<callback>#state=<urlenc>&status=error&code=<ERROR_CODE>&message=<urlenc>`.
Uri buildBrowserConnectErrorFragmentUri(
  Uri callbackUri, {
  required BrowserConnectErrorCode code,
  required String message,
  String? state,
}) {
  final parts = <String>[
    if (state != null && state.isNotEmpty)
      'state=${Uri.encodeQueryComponent(state)}',
    'status=error',
    'code=${Uri.encodeQueryComponent(code.wireValue)}',
    'message=${Uri.encodeQueryComponent(message)}',
  ];
  return callbackUri.replace(fragment: parts.join('&'));
}

/// Builds the verified same-origin HTTPS fragment callback URI for a
/// [BrowserConnectRequest] (convenience wrapper around [buildBrowserConnectFragmentUri]).
Uri buildBrowserConnectCallbackUri(
  BrowserConnectRequest request, {
  String? address,
  String? paymentCode,
  String? chainId,
  String? publicKeyHex,
  String? signatureHex,
  String? issuedAt,
  String? expiresAt,
}) {
  final resolvedChain =
      chainId ??
      request.chainId ??
      (request.requestedChains.isNotEmpty
          ? request.requestedChains.first
          : constants.publicTestnetProfileId);
  final Map<String, Object?> result;
  if (request.action.requiresSignature) {
    final includePayout = request.action == BrowserConnectAction.loginPayout;
    result = buildBrowserConnectAuthResult(
      pubkeyHex: publicKeyHex ?? '',
      signatureHex: signatureHex ?? '',
      origin: request.origin,
      nonce: request.nonce ?? '',
      issuedAt: issuedAt ?? request.issuedAt ?? '',
      expiresAt: expiresAt ?? request.expiresAt ?? '',
      action: request.action,
      destinationKind: includePayout ? request.destinationKind : null,
      receiveAddress:
          includePayout &&
              request.destinationKind == BrowserConnectDestinationKind.address
          ? address
          : null,
      paymentCode:
          includePayout &&
              request.destinationKind ==
                  BrowserConnectDestinationKind.paymentCode
          ? paymentCode
          : null,
    );
  } else {
    result = buildBrowserConnectPayoutResult(
      origin: request.origin,
      chainId: resolvedChain,
      destinationKind: request.destinationKind,
      receiveAddress:
          request.destinationKind == BrowserConnectDestinationKind.address
          ? address
          : null,
      paymentCode:
          request.destinationKind == BrowserConnectDestinationKind.paymentCode
          ? paymentCode
          : null,
    );
  }
  return buildBrowserConnectFragmentUri(
    request.callbackUri,
    result: result,
    state: request.state,
  );
}

/// Builds the canonical `responseMode=post` JSON envelope.
Map<String, Object?> buildBrowserConnectPostEnvelope({
  String? state,
  Map<String, Object?>? result,
  BrowserConnectErrorCode? errorCode,
  String? errorMessage,
}) {
  if (errorCode != null) {
    return <String, Object?>{
      'protocol': 'browser-connect/1',
      if (state != null && state.isNotEmpty) 'state': state,
      'status': 'error',
      'error': <String, Object?>{
        'code': errorCode.wireValue,
        'message': errorMessage ?? errorCode.wireValue,
      },
    };
  }
  return <String, Object?>{
    'protocol': 'browser-connect/1',
    if (state != null && state.isNotEmpty) 'state': state,
    'status': 'ok',
    'result': result ?? const <String, Object?>{},
  };
}

/// Delivers a `responseMode=post` payload to [callbackUri] with strict headers
/// (`Content-Type: application/json`, `Cache-Control: no-store`,
/// `Referrer-Policy: no-referrer`, zero cookies), 10s timeout, and at most one
/// retry on transient 5xx/network errors (never retrying 4xx).
Future<bool> deliverBrowserConnectPost(
  Uri callbackUri,
  Map<String, Object?> body, {
  http.Client? httpClient,
  Duration timeout = const Duration(seconds: 10),
}) async {
  final client = httpClient ?? http.Client();
  final ownsClient = httpClient == null;
  final encoded = jsonEncode(body);
  try {
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        final response = await client
            .post(
              callbackUri,
              headers: const <String, String>{
                'content-type': 'application/json',
                'accept': 'application/json',
                'cache-control': 'no-store',
                'referrer-policy': 'no-referrer',
              },
              body: encoded,
            )
            .timeout(timeout);
        if (response.statusCode >= 200 && response.statusCode < 300) {
          return true;
        }
        if (response.statusCode >= 400 && response.statusCode < 500) {
          return false;
        }
      } catch (_) {
        if (attempt == 1) return false;
      }
    }
    return false;
  } finally {
    if (ownsClient) client.close();
  }
}
