import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:lotus_dart/v2.dart';
import 'package:vase/config/constants.dart' as constants;
import 'package:vase/wallet/storage/secure_storage.dart';

/// Dedicated secure-storage key for Sign in with Vase `(origin, pubkey)`
/// grants. Never reuses or modifies existing wallet seed, balance, or contacts
/// keys.
const signInGrantsStorageKey = 'vase_sign_in_grants_v1';

class SignInGrant {
  const SignInGrant({
    required this.origin,
    required this.pubkey,
    required this.createdAt,
    required this.lastAction,
  });

  final String origin;
  final String pubkey;
  final String createdAt;
  final String lastAction;

  Map<String, String> toJson() => {
    'origin': origin,
    'pubkey': pubkey,
    'createdAt': createdAt,
    'lastAction': lastAction,
  };

  static SignInGrant? tryFromJson(Object? value) {
    if (value is! Map) return null;
    final origin = value['origin'];
    final pubkey = value['pubkey'];
    final createdAt = value['createdAt'];
    final lastAction = value['lastAction'];
    if (origin is! String ||
        pubkey is! String ||
        createdAt is! String ||
        lastAction is! String) {
      return null;
    }
    return SignInGrant(
      origin: origin,
      pubkey: pubkey,
      createdAt: createdAt,
      lastAction: lastAction,
    );
  }
}

/// Persists Sign in with Vase `(origin, pubkey)` grants under a dedicated
/// secure-storage key.
class SignInGrantsStore {
  SignInGrantsStore({
    FlutterSecureStorage? storage,
    this.network = constants.v2Network,
  }) : _storage = storage ?? walletSecureStorage;

  final FlutterSecureStorage _storage;
  final V2Network network;

  String get storageKey => network == V2Network.testnet
      ? '${signInGrantsStorageKey}_public_testnet'
      : signInGrantsStorageKey;

  Future<List<SignInGrant>> listGrants() async {
    final raw = await _storage.read(key: storageKey);
    if (raw == null || raw.isEmpty) return const [];
    final decoded = jsonDecode(raw);
    if (decoded is! Map ||
        decoded['version'] != 1 ||
        decoded['grants'] is! List) {
      throw const FormatException('Invalid sign-in grants record');
    }
    final grants = <SignInGrant>[];
    for (final entry in decoded['grants'] as List) {
      final parsed = SignInGrant.tryFromJson(entry);
      if (parsed != null) grants.add(parsed);
    }
    return List.unmodifiable(grants);
  }

  Future<void> saveGrant(SignInGrant grant) async {
    List<SignInGrant> existing;
    try {
      existing = await listGrants();
    } on FormatException {
      existing = const [];
    }
    final next = [
      for (final g in existing)
        if (g.origin != grant.origin) g,
      grant,
    ];
    await _write(next);
  }

  Future<void> removeGrant(String origin) async {
    final existing = await listGrants();
    final next = [
      for (final g in existing)
        if (g.origin != origin) g,
    ];
    if (next.isEmpty) {
      await _storage.delete(key: storageKey);
    } else {
      await _write(next);
    }
  }

  Future<void> _write(List<SignInGrant> grants) => _storage.write(
    key: storageKey,
    value: jsonEncode({
      'version': 1,
      'grants': [for (final g in grants) g.toJson()],
    }),
  );
}
