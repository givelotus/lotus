import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/features/pairing/vase_pairing.dart'
    show pairingBouncerStorageKey;
import 'package:vase/wallet/storage/secure_storage.dart';

/// Storage key for the unified Vase server origin setting.
const vaseServerOriginStorageKey = 'vase_server_origin_v1';

bool _isLoopbackHost(String host) {
  final lower = host.toLowerCase();
  return lower == 'localhost' ||
      lower == '127.0.0.1' ||
      lower == '::1' ||
      lower == '[::1]';
}

/// Validates and normalizes a user-supplied server origin.
///
/// Accepts HTTPS origins (any host) or HTTP origins on loopback hosts only
/// (`localhost`, `127.0.0.1`, `::1`) for local development. Returns a clean
/// `scheme://host[:port]` string without trailing slash, or `null` if invalid.
String? sanitizeVaseServerOrigin(String raw) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return null;
  final candidate = trimmed.contains('://') ? trimmed : 'https://$trimmed';
  final uri = Uri.tryParse(candidate);
  if (uri == null || uri.host.isEmpty || uri.userInfo.isNotEmpty) {
    return null;
  }
  if (uri.scheme == 'http' && !_isLoopbackHost(uri.host)) {
    return null;
  }
  if (uri.scheme != 'https' && uri.scheme != 'http') {
    return null;
  }
  if (uri.hasQuery || uri.hasFragment) return null;
  if (uri.path.isNotEmpty && uri.path != '/') return null;

  final host = uri.host.contains(':') ? '[${uri.host}]' : uri.host;
  final isDefaultPort =
      !uri.hasPort ||
      (uri.scheme == 'https' && uri.port == 443) ||
      (uri.scheme == 'http' && uri.port == 80);
  final portSuffix = isDefaultPort ? '' : ':${uri.port}';
  return '${uri.scheme}://$host$portSuffix';
}

/// Shared, persisted Vase server configuration used by Pairing, Blind Inbox
/// (`PayreqClient`), and Push (`PushClient`).
class VaseServerConfig extends ChangeNotifier {
  VaseServerConfig({
    FlutterSecureStorage? storage,
    this.defaultOrigin = UnifiedBackendEndpoints.defaultOrigin,
  }) : _storage = storage ?? walletSecureStorage;

  final FlutterSecureStorage _storage;
  final String defaultOrigin;

  String? _customOrigin;
  bool _loaded = false;

  bool get loaded => _loaded;
  bool get isCustom => _customOrigin != null;
  String get origin => _customOrigin ?? defaultOrigin;

  /// Human-readable host (and non-default port) for Settings display.
  String get displayHost {
    final uri = Uri.tryParse(origin);
    if (uri == null || uri.host.isEmpty) return origin;
    final isDefaultPort =
        !uri.hasPort ||
        (uri.scheme == 'https' && uri.port == 443) ||
        (uri.scheme == 'http' && uri.port == 80);
    return isDefaultPort ? uri.host : '${uri.host}:${uri.port}';
  }

  /// Resolves unified backend endpoints. When the default origin is active,
  /// preserves [unifiedBackendEndpoints] (`wallet.lotus.net` + `lotus.net`);
  /// when a custom server is configured, routes all services through it.
  UnifiedBackendEndpoints get endpoints {
    final custom = _customOrigin;
    if (custom == null) return unifiedBackendEndpoints;
    return UnifiedBackendEndpoints(
      walletOrigin: custom,
      lotusOrigin: custom,
      backupOrigin: custom,
      pushOrigin: custom,
    );
  }

  Future<void> load() async {
    try {
      var raw = await _storage.read(key: vaseServerOriginStorageKey);
      raw ??= await _storage.read(key: pairingBouncerStorageKey);
      final clean = raw == null ? null : sanitizeVaseServerOrigin(raw);
      _customOrigin = (clean == null || clean == defaultOrigin) ? null : clean;
    } catch (_) {
      _customOrigin = null;
    } finally {
      _loaded = true;
      notifyListeners();
    }
  }

  /// Validates and persists [rawOrigin]. Passing [defaultOrigin] resets to the
  /// default configuration. Throws [FormatException] on invalid URLs.
  Future<String> setOrigin(String rawOrigin) async {
    final clean = sanitizeVaseServerOrigin(rawOrigin);
    if (clean == null) {
      throw const FormatException(
        'Enter a valid HTTPS server URL (or http://localhost for development).',
      );
    }
    if (clean == defaultOrigin) {
      await resetToDefault();
      return defaultOrigin;
    }
    _customOrigin = clean;
    try {
      await _storage.write(key: vaseServerOriginStorageKey, value: clean);
    } catch (_) {
      // Non-fatal in ephemeral test environments.
    }
    notifyListeners();
    return clean;
  }

  Future<void> resetToDefault() async {
    _customOrigin = null;
    try {
      await _storage.delete(key: vaseServerOriginStorageKey);
      await _storage.delete(key: pairingBouncerStorageKey);
    } catch (_) {
      // Non-fatal in ephemeral test environments.
    }
    notifyListeners();
  }
}

/// App-wide shared [VaseServerConfig] instance.
final vaseServerConfig = VaseServerConfig();
