import 'dart:convert';
import 'dart:typed_data';

/// Default canonical Lotus relay hostname.
const String defaultRelayHost = 'relay.lotus.net';

/// Default canonical Lotus relay WebSocket path.
const String defaultRelayPath = '/api/v1/relay/ws';

/// Canonical pairing Universal Link base URL.
const String defaultPairingBaseUrl = 'https://xpi.cash/w';

final RegExp _base64Url43Regex = RegExp(r'^[A-Za-z0-9_-]{43}$');
final RegExp _hostnameLabelRegex = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$');
final RegExp _ipv4DottedRegex = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$');
final RegExp _numericOrHexIpv4Regex = RegExp(r'^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+))*$');

/// Error thrown when a pairing URI or relay URL fails validation or SSRF checks.
class RelayUriException implements Exception {
  final String message;

  const RelayUriException(this.message);

  @override
  String toString() => 'RelayUriException: $message';
}

/// Validated relay endpoint derived from a host or WebSocket URL.
class RelayEndpoint {
  /// Normalized host (including `:port` if explicitly specified).
  final String host;

  /// Canonical origin used in transcript hashing (e.g. `wss://relay.lotus.net`).
  final String origin;

  /// Full WebSocket endpoint URL (e.g. `wss://relay.lotus.net/api/v1/relay/ws`).
  final Uri wsUri;

  /// Whether this endpoint is the default pinned `relay.lotus.net`.
  final bool isDefaultRelay;

  const RelayEndpoint({
    required this.host,
    required this.origin,
    required this.wsUri,
    required this.isDefaultRelay,
  });
}

/// Parsed `lotus-relay/v1` fragment pairing URI.
class RelayPairingUri {
  /// Protocol version (must be `1`).
  final int version;

  /// 32-byte pre-shared symmetric key (`symKey`).
  final Uint8List symKey;

  /// Unpadded base64url encoding of [symKey] (43 chars).
  final String symKeyBase64Url;

  /// Validated relay endpoint.
  final RelayEndpoint relay;

  const RelayPairingUri({
    required this.version,
    required this.symKey,
    required this.symKeyBase64Url,
    required this.relay,
  });

  /// Zeroizes [symKey] in place.
  void zeroize() {
    symKey.fillRange(0, symKey.length, 0);
  }
}

/// Returns true if [host] is an explicit loopback host (`localhost`, `127.0.0.1`, `::1`).
bool isLoopbackHost(String host) {
  final lower = host.toLowerCase();
  return lower == 'localhost' || lower == '127.0.0.1' || lower == '::1';
}

/// Returns true if [ip] is a private, loopback, link-local, CGNAT, ULA, or reserved IP literal.
bool isPrivateOrReservedIp(String ip) {
  final trimmed = ip.trim().toLowerCase();
  final unwrapped =
      trimmed.startsWith('[') && trimmed.endsWith(']')
          ? trimmed.substring(1, trimmed.length - 1)
          : trimmed;

  // IPv4 check
  final v4Match = _ipv4DottedRegex.firstMatch(unwrapped);
  if (v4Match != null) {
    final a = int.parse(v4Match.group(1)!);
    final b = int.parse(v4Match.group(2)!);
    final c = int.parse(v4Match.group(3)!);
    final d = int.parse(v4Match.group(4)!);
    if (a > 255 || b > 255 || c > 255 || d > 255) {
      return true;
    }
    // 0.0.0.0/8 (this network)
    if (a == 0) return true;
    // 10.0.0.0/8 (RFC 1918)
    if (a == 10) return true;
    // 100.64.0.0/10 (RFC 6598 CGNAT)
    if (a == 100 && b >= 64 && b <= 127) return true;
    // 127.0.0.0/8 (loopback)
    if (a == 127) return true;
    // 169.254.0.0/16 (link-local)
    if (a == 169 && b == 254) return true;
    // 172.16.0.0/12 (RFC 1918)
    if (a == 172 && b >= 16 && b <= 31) return true;
    // 192.168.0.0/16 (RFC 1918)
    if (a == 192 && b == 168) return true;
    // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved)
    if (a >= 224) return true;
    return false;
  }

  // IPv6 check
  if (unwrapped.contains(':')) {
    if (unwrapped == '::' || unwrapped == '::1') return true;
    // IPv4-mapped IPv6 (e.g. ::ffff:192.168.1.1 or ::ffff:7f00:1)
    if (unwrapped.startsWith('::ffff:')) {
      final tail = unwrapped.substring('::ffff:'.length);
      if (_ipv4DottedRegex.hasMatch(tail)) {
        return isPrivateOrReservedIp(tail);
      }
      return true;
    }
    // Link-local fe80::/10 (fe80..febf)
    if (unwrapped.startsWith('fe8') ||
        unwrapped.startsWith('fe9') ||
        unwrapped.startsWith('fea') ||
        unwrapped.startsWith('feb')) {
      return true;
    }
    // Unique local address fc00::/7 (fc.. or fd..)
    if (unwrapped.startsWith('fc') || unwrapped.startsWith('fd')) {
      return true;
    }
    // Multicast ff00::/8
    if (unwrapped.startsWith('ff')) {
      return true;
    }
    return false;
  }

  return false;
}

bool _isRawIpLiteral(String host) {
  final lower = host.toLowerCase();
  if (lower.contains(':')) return true;
  if (_ipv4DottedRegex.hasMatch(lower)) return true;
  if (_numericOrHexIpv4Regex.hasMatch(lower)) return true;
  return false;
}

void _validateHostname(String host, {required bool allowLocalhost}) {
  if (host.isEmpty) {
    throw const RelayUriException('Relay host must not be empty');
  }
  final lower = host.toLowerCase();
  if (isLoopbackHost(lower)) {
    if (!allowLocalhost) {
      throw RelayUriException(
        'Loopback relay host "$host" is rejected unless allowLocalhost is enabled',
      );
    }
    return;
  }

  if (_isRawIpLiteral(lower) || isPrivateOrReservedIp(lower)) {
    throw RelayUriException(
      'Raw IP or private/reserved relay host "$host" is forbidden',
    );
  }

  if (lower.endsWith('.local') ||
      lower.endsWith('.internal') ||
      lower.endsWith('.localhost')) {
    throw RelayUriException(
      'Local/internal relay hostname "$host" is forbidden',
    );
  }

  if (lower.length > 253) {
    throw const RelayUriException('Relay hostname exceeds 253 characters');
  }

  final labels = lower.split('.');
  if (labels.length < 2) {
    throw RelayUriException('Relay hostname "$host" must be a FQDN');
  }
  for (final label in labels) {
    if (!_hostnameLabelRegex.hasMatch(label)) {
      throw RelayUriException('Invalid hostname label "$label" in "$host"');
    }
  }
}

/// Validates a relay host parameter (e.g. `relay.lotus.net` or `localhost:8080`)
/// and resolves it to a [RelayEndpoint].
RelayEndpoint validateRelayHost(
  String relayHost, {
  bool allowLocalhost = false,
  String path = defaultRelayPath,
}) {
  final trimmed = relayHost.trim();
  if (trimmed.isEmpty) {
    throw const RelayUriException('Relay host must not be empty');
  }
  if (trimmed.contains('://') ||
      trimmed.contains('/') ||
      trimmed.contains('?') ||
      trimmed.contains('#') ||
      trimmed.contains('@') ||
      trimmed.contains(RegExp(r'\s'))) {
    throw RelayUriException('Invalid characters in relay host "$relayHost"');
  }

  // Parse host and optional port via synthetic wss:// URI.
  final Uri probe;
  try {
    probe = Uri.parse('wss://$trimmed');
  } on FormatException catch (e) {
    throw RelayUriException('Malformed relay host "$relayHost": ${e.message}');
  }

  final host = probe.host;
  final hasExplicitPort = probe.hasPort;
  final port = hasExplicitPort ? probe.port : null;
  if (port != null && (port <= 0 || port > 65535)) {
    throw RelayUriException('Invalid port $port in relay host "$relayHost"');
  }

  _validateHostname(host, allowLocalhost: allowLocalhost);

  final loopback = isLoopbackHost(host);
  final scheme = loopback ? 'ws' : 'wss';
  final normalizedHost =
      host.contains(':')
          ? '[$host]${port != null ? ':$port' : ''}'
          : '${host.toLowerCase()}${port != null ? ':$port' : ''}';
  final origin = '$scheme://$normalizedHost';
  final wsUri = Uri(
    scheme: scheme,
    host: host.toLowerCase(),
    port: port,
    path: path,
  );

  return RelayEndpoint(
    host: normalizedHost,
    origin: origin,
    wsUri: wsUri,
    isDefaultRelay:
        scheme == 'wss' &&
        host.toLowerCase() == defaultRelayHost &&
        port == null,
  );
}

/// Validates a full relay WebSocket URL (e.g. `wss://relay.lotus.net/api/v1/relay/ws`)
/// against the `lotus-relay/v1` allowlist and SSRF rules.
RelayEndpoint validateRelayUrl(
  String url, {
  bool allowLocalhost = false,
}) {
  final trimmed = url.trim();
  if (trimmed.isEmpty) {
    throw const RelayUriException('Relay URL must not be empty');
  }
  final Uri uri;
  try {
    uri = Uri.parse(trimmed);
  } on FormatException catch (e) {
    throw RelayUriException('Malformed relay URL "$url": ${e.message}');
  }

  if (uri.userInfo.isNotEmpty) {
    throw const RelayUriException('Relay URL must not contain userInfo');
  }
  if (uri.fragment.isNotEmpty) {
    throw const RelayUriException('Relay URL must not contain a fragment');
  }

  final scheme = uri.scheme.toLowerCase();
  if (scheme != 'wss' && scheme != 'ws') {
    throw RelayUriException(
      'Relay URL scheme must be wss:// (got "$scheme://")',
    );
  }

  final host = uri.host;
  _validateHostname(host, allowLocalhost: allowLocalhost);

  final loopback = isLoopbackHost(host);
  if (scheme == 'ws' && (!allowLocalhost || !loopback)) {
    throw RelayUriException(
      'Insecure ws:// relay URL is forbidden for non-localhost host "$host"',
    );
  }

  final port = uri.hasPort ? uri.port : null;
  final normalizedHost =
      host.contains(':')
          ? '[$host]${port != null ? ':$port' : ''}'
          : '${host.toLowerCase()}${port != null ? ':$port' : ''}';
  final origin = '$scheme://$normalizedHost';
  final normalizedPath = uri.path.isEmpty ? defaultRelayPath : uri.path;
  final wsUri = Uri(
    scheme: scheme,
    host: host.toLowerCase(),
    port: port,
    path: normalizedPath,
    query: uri.hasQuery ? uri.query : null,
  );

  return RelayEndpoint(
    host: normalizedHost,
    origin: origin,
    wsUri: wsUri,
    isDefaultRelay:
        scheme == 'wss' &&
        host.toLowerCase() == defaultRelayHost &&
        port == null,
  );
}

/// Encodes [bytes] as unpadded base64url (RFC 4648 §5).
String encodeBase64UrlNoPad(Uint8List bytes) {
  return base64Url.encode(bytes).replaceAll('=', '');
}

/// Decodes unpadded base64url (RFC 4648 §5) strictly rejecting `=` padding.
Uint8List decodeBase64UrlNoPad(String input) {
  if (input.contains('=')) {
    throw const RelayUriException('Base64url value must be unpadded');
  }
  final normalized = base64Url.normalize(input);
  try {
    return Uint8List.fromList(base64Url.decode(normalized));
  } on FormatException catch (e) {
    throw RelayUriException('Invalid base64url encoding: ${e.message}');
  }
}

/// Formats a canonical `lotus-relay/v1` fragment pairing URI:
/// `https://xpi.cash/w#v=1&k=<base64url-32B-symKey>&r=<relayHost>`.
String formatRelayPairingUri({
  required Uint8List symKey,
  String relayHost = defaultRelayHost,
  bool allowLocalhost = false,
}) {
  if (symKey.length != 32) {
    throw RelayUriException(
      'symKey must be exactly 32 bytes (got ${symKey.length})',
    );
  }
  final endpoint = validateRelayHost(relayHost, allowLocalhost: allowLocalhost);
  final k = encodeBase64UrlNoPad(symKey);
  return '$defaultPairingBaseUrl#v=1&k=$k&r=${endpoint.host}';
}

/// Parses and validates a `lotus-relay/v1` fragment pairing URI.
///
/// Enforces:
/// - `https://xpi.cash/w` (or `https://wallet.lotus.net/connect` post-redirect)
/// - No secrets in query parameters
/// - `v=1`
/// - `k` is 43-char unpadded base64url decoding to 32 bytes
/// - `r` (optional, defaults to `relay.lotus.net`) passes relay allowlist & SSRF checks
RelayPairingUri parseRelayPairingUri(
  String rawUri, {
  bool allowLocalhost = false,
}) {
  final trimmed = rawUri.trim();
  final Uri uri;
  try {
    uri = Uri.parse(trimmed);
  } on FormatException catch (e) {
    throw RelayUriException('Malformed pairing URI: ${e.message}');
  }

  if (uri.scheme.toLowerCase() != 'https') {
    throw RelayUriException(
      'Pairing URI must use https:// scheme (got "${uri.scheme}")',
    );
  }

  final host = uri.host.toLowerCase();
  final validPath =
      (host == 'xpi.cash' && uri.path == '/w') ||
      (host == 'wallet.lotus.net' && uri.path == '/connect');
  if (!validPath) {
    throw RelayUriException(
      'Pairing URI must target https://xpi.cash/w (got ${uri.origin}${uri.path})',
    );
  }

  if (uri.queryParameters.containsKey('k')) {
    throw const RelayUriException(
      'Pairing secret "k" must never appear in the query string',
    );
  }

  if (uri.fragment.isEmpty) {
    throw const RelayUriException('Pairing URI is missing fragment parameters');
  }

  final params = <String, String>{};
  for (final pair in uri.fragment.split('&')) {
    if (pair.isEmpty) continue;
    final eq = pair.indexOf('=');
    if (eq <= 0) {
      throw RelayUriException('Malformed fragment parameter "$pair"');
    }
    final key = pair.substring(0, eq);
    final value = Uri.decodeComponent(pair.substring(eq + 1));
    if (params.containsKey(key)) {
      throw RelayUriException('Duplicate fragment parameter "$key"');
    }
    params[key] = value;
  }

  final versionStr = params['v'];
  if (versionStr != '1') {
    throw RelayUriException(
      'Unsupported pairing protocol version "$versionStr" (expected "1")',
    );
  }

  final kParam = params['k'];
  if (kParam == null || !_base64Url43Regex.hasMatch(kParam)) {
    throw const RelayUriException(
      'Pairing parameter "k" must be a 43-character unpadded base64url string',
    );
  }
  final symKey = decodeBase64UrlNoPad(kParam);
  if (symKey.length != 32) {
    throw RelayUriException(
      'Decoded symKey must be 32 bytes (got ${symKey.length})',
    );
  }

  final relayHost = params['r'] ?? defaultRelayHost;
  final relay = validateRelayHost(relayHost, allowLocalhost: allowLocalhost);

  return RelayPairingUri(
    version: 1,
    symKey: symKey,
    symKeyBase64Url: kParam,
    relay: relay,
  );
}
