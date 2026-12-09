import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:vase/utils/currency.dart';
import 'package:vase/wallet/storage/secure_storage.dart';

const avuRateCacheStorageKey = 'vase_avu_rate_cache_v1';
const avuRateStaleAfter = Duration(minutes: 15);
const avuDefaultEndpointUrl = 'https://explorer.lotus.net/api/v1/market/price';

enum AmountUnit { xpi, usd }

/// A timestamped XPI/USD reference rate snapshot used for display conversion
/// and optional tax-basis recording.
class AvuRateSnapshot {
  const AvuRateSnapshot({
    required this.usdPerXpi,
    required this.fetchedAt,
    this.source = 'explorer.lotus.net',
    this.fromFallback = false,
  });

  final double usdPerXpi;
  final DateTime fetchedAt;
  final String source;
  final bool fromFallback;

  bool isStale({DateTime? now, Duration maxAge = avuRateStaleAfter}) {
    if (fromFallback) return true;
    final current = (now ?? DateTime.now()).toUtc();
    return current.difference(fetchedAt.toUtc()) > maxAge;
  }

  /// Converts a non-negative USD amount into Lotus base units (atoms).
  /// Returns `null` when the rate or input is invalid.
  BigInt? usdToAtoms(double usdAmount) {
    if (!usdAmount.isFinite || usdAmount < 0) return null;
    if (!usdPerXpi.isFinite || usdPerXpi <= 0) return null;
    if (usdAmount == 0) return BigInt.zero;
    final xpi = usdAmount / usdPerXpi;
    final atomsDouble = xpi * lotusUnit.toDouble();
    if (!atomsDouble.isFinite || atomsDouble < 0) return null;
    return BigInt.from(atomsDouble.round());
  }

  /// Converts Lotus base units (atoms) into USD using this reference rate.
  double atomsToUsd(BigInt atoms) {
    if (!usdPerXpi.isFinite || usdPerXpi <= 0) return 0;
    return (atoms.toDouble() / lotusUnit.toDouble()) * usdPerXpi;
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
    double? usdPerXpi,
    DateTime? fetchedAt,
    String? source,
    bool? fromFallback,
  }) {
    return AvuRateSnapshot(
      usdPerXpi: usdPerXpi ?? this.usdPerXpi,
      fetchedAt: fetchedAt ?? this.fetchedAt,
      source: source ?? this.source,
      fromFallback: fromFallback ?? this.fromFallback,
    );
  }

  Map<String, dynamic> toJson() => {
    'usdPerXpi': usdPerXpi,
    'fetchedAt': fetchedAt.toUtc().toIso8601String(),
    'source': source,
  };

  static AvuRateSnapshot? fromJson(Map<String, dynamic> json) {
    final rate = json['usdPerXpi'];
    final fetchedRaw = json['fetchedAt'];
    if (rate is! num || fetchedRaw is! String) return null;
    final usd = rate.toDouble();
    if (!usd.isFinite || usd <= 0) return null;
    final fetchedAt = DateTime.tryParse(fetchedRaw)?.toUtc();
    if (fetchedAt == null) return null;
    final source = json['source'] is String && (json['source'] as String).isNotEmpty
        ? json['source'] as String
        : 'explorer.lotus.net';
    return AvuRateSnapshot(
      usdPerXpi: usd,
      fetchedAt: fetchedAt,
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

/// Fetches and caches the XPI/USD reference rate from `explorer.lotus.net`
/// with graceful offline fallback and explicit staleness tracking.
class AvuRateService extends ChangeNotifier {
  AvuRateService({
    http.Client? client,
    AvuRateCache? cache,
    Uri? endpoint,
    DateTime Function()? now,
    this.staleAfter = avuRateStaleAfter,
    this.requestTimeout = const Duration(seconds: 5),
    AvuRateSnapshot? initialRate,
  }) : _client = client ?? http.Client(),
       _ownsClient = client == null,
       _cache = cache ?? SecureAvuRateCache(),
       _endpoint = endpoint ?? Uri.parse(avuDefaultEndpointUrl),
       _now = now ?? (() => DateTime.now().toUtc()),
       _current = initialRate;

  final http.Client _client;
  final bool _ownsClient;
  final AvuRateCache _cache;
  final Uri _endpoint;
  final DateTime Function() _now;
  final Duration staleAfter;
  final Duration requestTimeout;

  AvuRateSnapshot? _current;
  bool _loading = false;

  AvuRateSnapshot? get current => _current;
  bool get loading => _loading;

  bool get isStale =>
      _current == null || _current!.isStale(now: _now(), maxAge: staleAfter);

  /// Parses an XPI/USD reference rate from common Explorer JSON response shapes.
  static double? parseUsdPerXpi(dynamic decoded) {
    if (decoded is num) {
      final v = decoded.toDouble();
      return (v.isFinite && v > 0) ? v : null;
    }
    if (decoded is! Map) return null;
    for (final key in const ['usdPerXpi', 'priceUsd', 'usd', 'rate', 'price']) {
      final value = decoded[key];
      if (value is num) {
        final v = value.toDouble();
        if (v.isFinite && v > 0) return v;
      } else if (value is String) {
        final parsed = double.tryParse(value.trim());
        if (parsed != null && parsed.isFinite && parsed > 0) return parsed;
      }
    }
    final nested = decoded['data'];
    if (nested is Map) {
      return parseUsdPerXpi(nested);
    }
    return null;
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

  /// Refreshes the XPI/USD reference rate from `explorer.lotus.net`.
  ///
  /// Never throws and never blocks sending: on network failure or invalid
  /// response, falls back to the last cached rate marked as stale.
  Future<AvuRateSnapshot?> refresh() async {
    _loading = true;
    notifyListeners();
    try {
      final response = await _client
          .get(_endpoint, headers: const {'Accept': 'application/json'})
          .timeout(requestTimeout);
      if (response.statusCode == 200) {
        final decoded = jsonDecode(response.body);
        final usdPerXpi = parseUsdPerXpi(decoded);
        if (usdPerXpi != null) {
          final fresh = AvuRateSnapshot(
            usdPerXpi: usdPerXpi,
            fetchedAt: _now().toUtc(),
            source: _endpoint.host.isNotEmpty
                ? _endpoint.host
                : 'explorer.lotus.net',
            fromFallback: false,
          );
          _current = fresh;
          await _cache.write(fresh);
          return _current;
        }
      }
    } catch (_) {
      // Graceful fallback below; never block sending on rate lookup failure.
    } finally {
      _loading = false;
    }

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
