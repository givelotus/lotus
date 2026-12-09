import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:vase/config/vase_server_config.dart';
import 'package:vase/utils/currency.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

const avuRateCacheStorageKey = 'vase_avu_rate_cache_v2';
const avuRateStaleAfter = Duration(minutes: 15);

/// Active calculator input unit (`1 AVU ≡ 1 kWh`).
enum AmountUnit {
  xpi,
  avu,
  usd;

  AmountUnit get next => switch (this) {
    AmountUnit.xpi => AmountUnit.avu,
    AmountUnit.avu => AmountUnit.usd,
    AmountUnit.usd => AmountUnit.xpi,
  };
}

double? _positiveDouble(Object? raw) {
  if (raw is num) {
    final v = raw.toDouble();
    return (v.isFinite && v > 0) ? v : null;
  }
  if (raw is String) {
    final parsed = double.tryParse(raw.trim());
    return (parsed != null && parsed.isFinite && parsed > 0) ? parsed : null;
  }
  return null;
}

/// A timestamped AVU (`1 AVU ≡ 1 kWh`), XPI, and USD reference rate snapshot
/// fetched from `GET /api/oracle/v1/rates` on the unified Vase server.
class AvuRateSnapshot {
  const AvuRateSnapshot({
    this.avuPerUsd,
    this.avuPerXpi,
    this.usdPerXpi,
    required DateTime fetchedAt,
    this.stale = false,
    this.source = 'wallet.lotus.net',
    this.fromFallback = false,
  }) : observedAt = fetchedAt;

  /// AVU (kWh) per 1 USD.
  final double? avuPerUsd;

  /// AVU (kWh) per 1 XPI.
  final double? avuPerXpi;

  /// Direct or derived USD per 1 XPI.
  final double? usdPerXpi;

  /// Timestamp when the oracle rate was observed/fetched.
  final DateTime observedAt;

  /// Alias for [observedAt] for backwards compatibility.
  DateTime get fetchedAt => observedAt;

  /// Whether the oracle itself reported this snapshot as stale.
  final bool stale;

  final String source;
  final bool fromFallback;

  /// XPI per 1 AVU (`1 / avuPerXpi`).
  double? get xpiPerAvu =>
      hasAvuRate ? 1.0 / avuPerXpi! : null;

  /// Effective USD per 1 XPI, derived via `avuPerXpi / avuPerUsd` when both
  /// AVU rates are present, falling back to [usdPerXpi].
  double? get effectiveUsdPerXpi {
    if (hasAvuRate && hasAvuPerUsd) {
      final derived = avuPerXpi! / avuPerUsd!;
      if (derived.isFinite && derived > 0) return derived;
    }
    return (usdPerXpi != null && usdPerXpi!.isFinite && usdPerXpi! > 0)
        ? usdPerXpi
        : null;
  }

  bool get hasAvuPerUsd =>
      avuPerUsd != null && avuPerUsd!.isFinite && avuPerUsd! > 0;

  bool get hasAvuRate =>
      avuPerXpi != null && avuPerXpi!.isFinite && avuPerXpi! > 0;

  bool get hasUsdRate => effectiveUsdPerXpi != null;

  bool isStale({DateTime? now, Duration maxAge = avuRateStaleAfter}) {
    if (fromFallback || stale) return true;
    final current = (now ?? DateTime.now()).toUtc();
    return current.difference(observedAt.toUtc()) > maxAge;
  }

  /// Converts a non-negative AVU amount into Lotus base units (atoms).
  BigInt? avuToAtoms(double avuAmount) {
    if (!avuAmount.isFinite || avuAmount < 0) return null;
    if (!hasAvuRate) return null;
    if (avuAmount == 0) return BigInt.zero;
    final xpi = avuAmount / avuPerXpi!;
    final atomsDouble = xpi * lotusUnit.toDouble();
    if (!atomsDouble.isFinite || atomsDouble < 0) return null;
    return BigInt.from(atomsDouble.round());
  }

  /// Converts Lotus base units (atoms) into AVU (`1 AVU ≡ 1 kWh`).
  double? atomsToAvu(BigInt atoms) {
    if (!hasAvuRate) return null;
    return (atoms.toDouble() / lotusUnit.toDouble()) * avuPerXpi!;
  }

  /// Converts USD into AVU (`usd * avuPerUsd`).
  double? usdToAvu(double usdAmount) {
    if (!usdAmount.isFinite || !hasAvuPerUsd) return null;
    return usdAmount * avuPerUsd!;
  }

  /// Converts AVU into USD (`avu / avuPerUsd`).
  double? avuToUsd(double avuAmount) {
    if (!avuAmount.isFinite || !hasAvuPerUsd) return null;
    return avuAmount / avuPerUsd!;
  }

  /// Converts a non-negative USD amount into Lotus base units (atoms) via
  /// `USD -> AVU -> XPI` (`avuPerUsd` and `avuPerXpi`) when available, or
  /// via [usdPerXpi].
  BigInt? usdToAtoms(double usdAmount) {
    if (!usdAmount.isFinite || usdAmount < 0) return null;
    if (usdAmount == 0) return BigInt.zero;
    if (hasAvuPerUsd && hasAvuRate) {
      final avu = usdAmount * avuPerUsd!;
      return avuToAtoms(avu);
    }
    final rate = effectiveUsdPerXpi;
    if (rate == null) return null;
    final xpi = usdAmount / rate;
    final atomsDouble = xpi * lotusUnit.toDouble();
    if (!atomsDouble.isFinite || atomsDouble < 0) return null;
    return BigInt.from(atomsDouble.round());
  }

  /// Converts Lotus base units (atoms) into USD using [effectiveUsdPerXpi].
  double? atomsToUsd(BigInt atoms) {
    final rate = effectiveUsdPerXpi;
    if (rate == null) return null;
    return (atoms.toDouble() / lotusUnit.toDouble()) * rate;
  }

  /// Formats an AVU value cleanly for display (e.g. `12.50 AVU`, `0.0042 AVU`).
  static String formatAvu(double avuAmount) {
    if (!avuAmount.isFinite) return '0.00 AVU';
    final negative = avuAmount < 0;
    final absVal = avuAmount.abs();
    final sign = negative ? '-' : '';
    if (absVal > 0 && absVal < 0.01) {
      final raw = absVal.toStringAsFixed(6).replaceFirst(RegExp(r'0+$'), '');
      final trimmed = raw.endsWith('.') ? '${raw}00' : raw;
      return '$sign$trimmed AVU';
    }
    return '$sign${absVal.toStringAsFixed(2)} AVU';
  }

  /// Formats a USD value cleanly for display (e.g. `$12.50`, `-$3.25`, `$0.0042`).
  static String formatUsd(double usdAmount) {
    if (!usdAmount.isFinite) return r'$0.00';
    final negative = usdAmount < 0;
    final absVal = usdAmount.abs();
    final sign = negative ? '-' : '';
    if (absVal > 0 && absVal < 0.01) {
      final raw = absVal.toStringAsFixed(6).replaceFirst(RegExp(r'0+$'), '');
      final trimmed = raw.endsWith('.') ? '${raw}00' : raw;
      return '$sign\$$trimmed';
    }
    return '$sign\$${absVal.toStringAsFixed(2)}';
  }

  AvuRateSnapshot copyWith({
    double? avuPerUsd,
    double? avuPerXpi,
    double? usdPerXpi,
    DateTime? fetchedAt,
    bool? stale,
    String? source,
    bool? fromFallback,
  }) {
    return AvuRateSnapshot(
      avuPerUsd: avuPerUsd ?? this.avuPerUsd,
      avuPerXpi: avuPerXpi ?? this.avuPerXpi,
      usdPerXpi: usdPerXpi ?? this.usdPerXpi,
      fetchedAt: fetchedAt ?? observedAt,
      stale: stale ?? this.stale,
      source: source ?? this.source,
      fromFallback: fromFallback ?? this.fromFallback,
    );
  }

  Map<String, dynamic> toJson() => {
    if (avuPerUsd != null) 'avuPerUsd': avuPerUsd,
    if (avuPerXpi != null) 'avuPerXpi': avuPerXpi,
    if (effectiveUsdPerXpi != null) 'usdPerXpi': effectiveUsdPerXpi,
    'observedAt': observedAt.toUtc().toIso8601String(),
    'stale': stale,
    'source': source,
  };

  static AvuRateSnapshot? fromJson(Map<String, dynamic> json) {
    final avuPerUsd = _positiveDouble(json['avuPerUsd']);
    final directAvuPerXpi = _positiveDouble(json['avuPerXpi']);
    final xpiPerAvu = _positiveDouble(json['xpiPerAvu']);
    final avuPerXpi =
        directAvuPerXpi ?? (xpiPerAvu != null ? 1.0 / xpiPerAvu : null);
    final directUsdPerXpi = _positiveDouble(json['usdPerXpi']);
    final usdPerXpi =
        (avuPerXpi != null && avuPerUsd != null)
            ? avuPerXpi / avuPerUsd
            : directUsdPerXpi;

    if (avuPerUsd == null && avuPerXpi == null && usdPerXpi == null) {
      return null;
    }

    final tsRaw = json['observedAt'] ?? json['fetchedAt'];
    DateTime? observedAt;
    if (tsRaw is String) {
      observedAt = DateTime.tryParse(tsRaw)?.toUtc();
    } else if (tsRaw is int) {
      observedAt = DateTime.fromMillisecondsSinceEpoch(tsRaw * 1000, isUtc: true);
    }
    if (observedAt == null) return null;

    final source = json['source'] is String && (json['source'] as String).isNotEmpty
        ? json['source'] as String
        : 'wallet.lotus.net';
    final stale = json['stale'] == true;

    return AvuRateSnapshot(
      avuPerUsd: avuPerUsd,
      avuPerXpi: avuPerXpi,
      usdPerXpi: usdPerXpi,
      fetchedAt: observedAt,
      stale: stale,
      source: source,
    );
  }
}

abstract class AvuRateCache {
  Future<AvuRateSnapshot?> read();
  Future<void> write(AvuRateSnapshot snapshot);
}

class MemoryAvuRateCache implements AvuRateCache {
  MemoryAvuRateCache({AvuRateSnapshot? initial}) : _snapshot = initial;

  AvuRateSnapshot? _snapshot;

  @override
  Future<AvuRateSnapshot?> read() async => _snapshot;

  @override
  Future<void> write(AvuRateSnapshot snapshot) async {
    _snapshot = snapshot;
  }
}

class SecureAvuRateCache implements AvuRateCache {
  SecureAvuRateCache({FlutterSecureStorage? storage})
    : _storage = storage ?? walletSecureStorage;

  final FlutterSecureStorage _storage;

  @override
  Future<AvuRateSnapshot?> read() async {
    try {
      final raw = await _storage.read(key: avuRateCacheStorageKey);
      if (raw == null || raw.isEmpty) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) return null;
      return AvuRateSnapshot.fromJson(decoded);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> write(AvuRateSnapshot snapshot) async {
    try {
      await _storage.write(
        key: avuRateCacheStorageKey,
        value: jsonEncode(snapshot.toJson()),
      );
    } catch (_) {
      // Cache persistence is best-effort and must never block wallet actions.
    }
  }
}

/// Fetches and caches AVU (`1 AVU ≡ 1 kWh`), XPI, and USD reference rates from
/// `GET /api/oracle/v1/rates` on the unified Vase server ([VaseServerConfig])
/// with graceful offline fallback and explicit staleness tracking.
class AvuRateService extends ChangeNotifier {
  AvuRateService({
    http.Client? client,
    AvuRateCache? cache,
    VaseServerConfig? serverConfig,
    Uri? endpoint,
    DateTime Function()? now,
    this.staleAfter = avuRateStaleAfter,
    this.requestTimeout = const Duration(seconds: 5),
    AvuRateSnapshot? initialRate,
  }) : _client = client ?? http.Client(),
       _ownsClient = client == null,
       _cache = cache ?? SecureAvuRateCache(),
       _serverConfig = serverConfig ?? vaseServerConfig,
       _endpointOverride = endpoint,
       _now = now ?? (() => DateTime.now().toUtc()),
       _current = initialRate;

  final http.Client _client;
  final bool _ownsClient;
  final AvuRateCache _cache;
  final VaseServerConfig _serverConfig;
  final Uri? _endpointOverride;
  final DateTime Function() _now;
  final Duration staleAfter;
  final Duration requestTimeout;

  AvuRateSnapshot? _current;
  bool _loading = false;

  AvuRateSnapshot? get current => _current;
  bool get loading => _loading;

  Uri _ratesUri({int? atUnixSec}) {
    final override = _endpointOverride;
    if (override != null) {
      if (atUnixSec == null) return override;
      return override.replace(
        queryParameters: {...override.queryParameters, 'at': '$atUnixSec'},
      );
    }
    return _serverConfig.endpoints.oracleRatesUri(atUnixSec: atUnixSec);
  }

  bool get isStale =>
      _current == null || _current!.isStale(now: _now(), maxAge: staleAfter);

  /// Parses an oracle rates payload from `GET /api/oracle/v1/rates` (or nested
  /// `data` / legacy `usdPerXpi` shapes). Never fabricates missing prices.
  static AvuRateSnapshot? parseOracleRates(
    dynamic decoded, {
    required DateTime now,
    required String source,
  }) {
    if (decoded is! Map) return null;
    final map = decoded['data'] is Map ? decoded['data'] as Map : decoded;

    final avuPerUsd = _positiveDouble(map['avuPerUsd']);
    final directAvuPerXpi = _positiveDouble(map['avuPerXpi']);
    final xpiPerAvu = _positiveDouble(map['xpiPerAvu']);
    final avuPerXpi =
        directAvuPerXpi ?? (xpiPerAvu != null ? 1.0 / xpiPerAvu : null);
    final directUsdPerXpi =
        _positiveDouble(map['usdPerXpi']) ??
        _positiveDouble(map['priceUsd']) ??
        _positiveDouble(map['usd']);

    final derivedUsdPerXpi = (avuPerXpi != null && avuPerUsd != null)
        ? avuPerXpi / avuPerUsd
        : directUsdPerXpi;

    if (avuPerUsd == null && avuPerXpi == null && derivedUsdPerXpi == null) {
      return null;
    }

    final tsRaw = map['observedAt'] ?? map['fetchedAt'];
    DateTime observedAt = now.toUtc();
    if (tsRaw is String) {
      observedAt = DateTime.tryParse(tsRaw)?.toUtc() ?? observedAt;
    } else if (tsRaw is int && tsRaw > 0) {
      observedAt = DateTime.fromMillisecondsSinceEpoch(
        tsRaw * 1000,
        isUtc: true,
      );
    }

    final stale = map['stale'] == true;
    final src = map['source'] is String && (map['source'] as String).isNotEmpty
        ? map['source'] as String
        : source;

    return AvuRateSnapshot(
      avuPerUsd: avuPerUsd,
      avuPerXpi: avuPerXpi,
      usdPerXpi: derivedUsdPerXpi,
      fetchedAt: observedAt,
      stale: stale,
      source: src,
      fromFallback: false,
    );
  }

  /// Loads any previously cached reference rate from local storage.
  Future<AvuRateSnapshot?> loadCached() async {
    final cached = await _cache.read();
    if (cached != null) {
      _current = cached;
      notifyListeners();
    }
    return _current;
  }

  /// Fetches live (or historical `?at=<unix_sec>`) AVU/XPI/USD rates from
  /// `GET /api/oracle/v1/rates` on the active Vase server.
  ///
  /// Never throws and never blocks sending: on network failure or invalid
  /// response, falls back to the last cached rate marked as stale (for live
  /// refreshes) or returns `null` (for historical lookups).
  Future<AvuRateSnapshot?> refresh({DateTime? at}) async {
    final isHistorical = at != null;
    final uri = _ratesUri(
      atUnixSec: at != null ? at.toUtc().millisecondsSinceEpoch ~/ 1000 : null,
    );
    if (!isHistorical) {
      _loading = true;
      notifyListeners();
    }
    try {
      final response = await _client
          .get(uri, headers: const {'Accept': 'application/json'})
          .timeout(requestTimeout);
      if (response.statusCode == 200) {
        final decoded = jsonDecode(response.body);
        final parsed = parseOracleRates(
          decoded,
          now: _now(),
          source: uri.host.isNotEmpty ? uri.host : 'wallet.lotus.net',
        );
        if (parsed != null) {
          if (isHistorical) return parsed;
          _current = parsed;
          await _cache.write(parsed);
          notifyListeners();
          return _current;
        }
      }
    } catch (_) {
      // Graceful fallback below; never block sending on rate lookup failure.
    } finally {
      if (!isHistorical) {
        _loading = false;
      }
    }

    if (isHistorical) return null;

    final fallback = _current ?? await _cache.read();
    if (fallback != null) {
      _current = fallback.copyWith(fromFallback: true);
    }
    notifyListeners();
    return _current;
  }

  @override
  void dispose() {
    if (_ownsClient) {
      _client.close();
    }
    super.dispose();
  }
}
