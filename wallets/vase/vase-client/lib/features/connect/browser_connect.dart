import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:hex/hex.dart';
import 'package:lotus_dart/v2.dart';
import 'package:pointycastle/digests/sha256.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/utils/payment.dart';

/// Action requested via a `browser-connect/1` deep link or Universal Link.
enum BrowserConnectAction {
  /// Sign in with Vase (`browser-connect-auth/1`).
  auth,

  /// Share a payout address or payment code with the verified requesting site.
  payout,
}

/// Validated `browser-connect/1` deep-link / Universal Link request.
class BrowserConnectRequest {
  const BrowserConnectRequest({
    required this.action,
    required this.origin,
    required this.callbackUri,
    required this.requestedChains,
    this.nonce,
    this.challenge,
    this.state,
    this.appName,
    this.preferPaymentCode = false,
  });

  final BrowserConnectAction action;
  final String origin;
  final Uri callbackUri;
  final List<String> requestedChains;
  final String? nonce;
  final String? challenge;
  final String? state;
  final String? appName;
  final bool preferPaymentCode;

  String get displayHost => callbackUri.host;
}

/// Returns `true` when [raw] looks like a `browser-connect/1` auth or payout
/// link (`lotus-auth://auth/v1?...` or `https://wallet.lotus.net/auth?...`).
bool isBrowserConnectLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.length > 2048) return false;
  final lower = trimmed.toLowerCase();
  if (lower.startsWith('lotus-auth://')) return true;
  if (lower.startsWith('${constants.unifiedWalletOrigin}/auth?') ||
      lower == '${constants.unifiedWalletOrigin}/auth') {
    return true;
  }
  return false;
}

/// Returns `true` when [raw] is a Universal Link for sending a payment
/// (`https://wallet.lotus.net/send?...`).
bool isUniversalSendLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.length > 2048) return false;
  final lower = trimmed.toLowerCase();
  return lower.startsWith('${constants.unifiedWalletOrigin}/send?');
}

String _exactHttpsOrigin(Uri uri) {
  if (uri.scheme != 'https' ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty ||
      uri.hasFragment) {
    throw const FormatException('Callback URL must be a clean HTTPS URL');
  }
  final port = uri.hasPort && uri.port != 443 ? ':${uri.port}' : '';
  return 'https://${uri.host.toLowerCase()}$port';
}

/// Parses and validates a `browser-connect/1` auth or payout deep link:
/// - `lotus-auth://auth/v1?origin=https://...&callback=https://...&nonce=...`
/// - `https://wallet.lotus.net/auth?origin=https://...&callback=https://...`
///
/// Enforces that `callback` is an HTTPS URL whose origin matches `origin`
/// (same-origin HTTPS callback boundary) so a malicious link cannot exfiltrate
/// signed assertions or payout addresses to a third-party domain.
BrowserConnectRequest parseBrowserConnectLink(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty || trimmed.length > 2048) {
    throw const FormatException('Browser Connect link is empty or too long');
  }
  final uri = Uri.tryParse(trimmed);
  if (uri == null) {
    throw const FormatException('Malformed Browser Connect URI');
  }

  final isNativeScheme = uri.scheme.toLowerCase() == 'lotus-auth';
  final isUniversalLink =
      uri.scheme.toLowerCase() == 'https' &&
      uri.host.toLowerCase() == Uri.parse(constants.unifiedWalletOrigin).host &&
      uri.path == '/auth';

  if (!isNativeScheme && !isUniversalLink) {
    throw const FormatException('Unsupported Browser Connect link scheme');
  }
  if (isNativeScheme &&
      uri.host.toLowerCase() != 'auth' &&
      uri.path != '/auth/v1' &&
      uri.path != '/v1') {
    throw const FormatException('Unsupported lotus-auth route');
  }

  final params = uri.queryParameters;
  final rawCallback = (params['callback'] ?? '').trim();
  if (rawCallback.isEmpty || rawCallback.length > 1024) {
    throw const FormatException('Missing or invalid HTTPS callback URL');
  }
  final callbackUri = Uri.tryParse(rawCallback);
  if (callbackUri == null) {
    throw const FormatException('Malformed callback URL');
  }
  final callbackOrigin = _exactHttpsOrigin(callbackUri);

  final rawOrigin = (params['origin'] ?? '').trim();
  if (rawOrigin.isNotEmpty) {
    final parsedOrigin = Uri.tryParse(rawOrigin);
    if (parsedOrigin == null || _exactHttpsOrigin(parsedOrigin) != callbackOrigin) {
      throw const FormatException(
        'Callback URL must match the verified requesting HTTPS origin',
      );
    }
  }

  final rawAction = (params['action'] ?? params['mode'] ?? '').trim().toLowerCase();
  final rawChains = (params['requestedChains'] ?? params['chains'] ?? '').trim();
  final chains = rawChains.isEmpty
      ? const <String>[]
      : rawChains
            .split(',')
            .map((e) => e.trim())
            .where((e) => e.isNotEmpty)
            .toList(growable: false);

  final action = (rawAction == 'payout' ||
          rawAction == 'address' ||
          (rawAction.isEmpty && chains.isNotEmpty && (params['nonce'] ?? '').isEmpty))
      ? BrowserConnectAction.payout
      : BrowserConnectAction.auth;

  final nonce = params['nonce']?.trim();
  final challenge = params['challenge']?.trim();
  if (action == BrowserConnectAction.auth &&
      (nonce == null || nonce.isEmpty) &&
      (challenge == null || challenge.isEmpty)) {
    throw const FormatException('Auth request requires a nonce or challenge');
  }

  final preferPaymentCode =
      (params['preferPaymentCode'] ?? params['paymentCode'] ?? '')
          .trim()
          .toLowerCase() ==
      'true';

  final appName = params['app']?.trim();
  final state = params['state']?.trim();

  return BrowserConnectRequest(
    action: action,
    origin: callbackOrigin,
    callbackUri: callbackUri,
    requestedChains: chains,
    nonce: (nonce != null && nonce.isNotEmpty) ? nonce : null,
    challenge: (challenge != null && challenge.isNotEmpty) ? challenge : null,
    state: (state != null && state.isNotEmpty) ? state : null,
    appName: (appName != null && appName.isNotEmpty) ? appName : null,
    preferPaymentCode: preferPaymentCode,
  );
}

/// Parses an HTTPS Universal Link `https://wallet.lotus.net/send?...` into a
/// [ParsedPayment] using the same strict network rules as `lotus:` URIs.
ParsedPayment parseUniversalSendLink(
  String raw, {
  V2Network network = constants.v2Network,
}) {
  final trimmed = raw.trim();
  if (!isUniversalSendLink(trimmed)) {
    throw const FormatException('Expected a Lotus Universal send link');
  }
  final uri = Uri.tryParse(trimmed);
  if (uri == null) {
    throw const FormatException('Malformed Lotus send link');
  }
  final embeddedUri = uri.queryParameters['uri']?.trim();
  if (embeddedUri != null && embeddedUri.isNotEmpty) {
    return parsePayment(embeddedUri, network: network);
  }
  final address = (uri.queryParameters['address'] ?? uri.queryParameters['to'] ?? '')
      .trim();
  if (address.isEmpty) {
    throw const FormatException('Universal send link is missing an address');
  }
  final amount = uri.queryParameters['amount']?.trim();
  final reconstructed = (amount != null && amount.isNotEmpty)
      ? 'lotus:$address?amount=$amount'
      : address;
  return parsePayment(reconstructed, network: network);
}

/// Signs a domain-separated `browser-connect-auth/1` digest with [key].
String signBrowserConnectChallenge(
  V2KeyPair key, {
  required String origin,
  String? nonce,
  String? challenge,
  Uint8List? auxRand,
}) {
  final material = utf8.encode(
    'browser-connect-auth/1\n$origin\n${nonce ?? ''}\n${challenge ?? ''}',
  );
  final digest = SHA256Digest().process(Uint8List.fromList(material));
  final aux = auxRand ?? _randomBytes32();
  final sig = key.sign(digest, auxRand: aux);
  return HEX.encode(sig);
}

Uint8List _randomBytes32() {
  final random = Random.secure();
  return Uint8List.fromList(List.generate(32, (_) => random.nextInt(256)));
}

/// Builds the verified same-origin HTTPS callback URI carrying the user-approved
/// Sign in with Vase assertion or payout address / payment code.
Uri buildBrowserConnectCallbackUri(
  BrowserConnectRequest request, {
  required String address,
  String? paymentCode,
  String? chainId,
  String? publicKeyHex,
  String? signatureHex,
}) {
  final params = Map<String, String>.from(request.callbackUri.queryParameters);
  params['protocol'] = 'browser-connect/1';
  params['action'] = request.action.name;
  params['address'] = address;
  if (paymentCode != null && paymentCode.isNotEmpty) {
    params['paymentCode'] = paymentCode;
  }
  if (chainId != null && chainId.isNotEmpty) {
    params['chain'] = chainId;
  }
  if (publicKeyHex != null && publicKeyHex.isNotEmpty) {
    params['publicKey'] = publicKeyHex;
  }
  if (signatureHex != null && signatureHex.isNotEmpty) {
    params['signature'] = signatureHex;
  }
  if (request.state != null) {
    params['state'] = request.state!;
  }
  if (request.nonce != null) {
    params['nonce'] = request.nonce!;
  }
  return request.callbackUri.replace(queryParameters: params);
}
