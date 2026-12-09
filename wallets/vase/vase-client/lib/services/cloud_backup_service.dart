import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:lotus_dart/account_backup_client.dart';
import 'package:lotus_dart/account_wallet_envelope.dart';
import 'package:lotus_dart/opaque_client.dart';
import 'package:vase/config/constants.dart';
import 'package:vase/config/vase_server_config.dart';

/// Canonical chain identity for `lotus-public-testnet-2` from
/// `docs/lotus/network-profiles/v1.json`.
const publicTestnetBackupChain = WalletChainIdentity(
  profileId: publicTestnetProfileId,
  chainId: '5f5e904cc5dfab62a8b62ee22551bca02e47a6d92d0de1f73c150e906bc3851b',
  genesis: '73385671f9a3af0b0f7d2d31b8756ab5359f533f6ce1204840577b8400000000',
  checkpoint: 'a84e97d8699152d7f6e785b81a3b52df5fe7178cdc50ce62002e782bca060000',
);

const _frankRootPrefix = 'vase-frank-root-v1:';
final _hex64Pattern = RegExp(r'^[0-9a-f]{64}$');

/// Result of creating or updating an encrypted cloud backup.
class CloudBackupUploadResult {
  const CloudBackupUploadResult({
    required this.scope,
    required this.revision,
    required this.envelopeDigest,
  });

  final WalletScope scope;
  final int revision;
  final String envelopeDigest;
}

/// Result of unlocking and restoring an encrypted cloud backup.
class CloudBackupRestoreResult {
  CloudBackupRestoreResult({
    required this.scope,
    required this.revision,
    required this.seed,
    required this.walletMaterial,
    this.stateBytes,
  });

  final WalletScope scope;
  final int revision;
  final Uint8List seed;
  final String walletMaterial;
  final Uint8List? stateBytes;

  void clearSecrets() {
    zeroBytes(seed);
    zeroBytes(stateBytes);
  }
}

/// Coordinates RFC 9807 OPAQUE authentication and AES-256-GCM encrypted cloud
/// backup operations against `/api/auth/opaque/*` and `/api/v1/backups*`.
class CloudBackupService {
  CloudBackupService({
    VaseServerConfig? serverConfig,
    WalletChainIdentity? chain,
    OpaqueClientBridge? opaqueBridge,
    bool autoLoadNative = true,
    http.Client? httpClient,
    String? expectedServerPublicKeyBase64Url,
  })  : _serverConfig = serverConfig ?? vaseServerConfig,
        _chain = chain ?? publicTestnetBackupChain,
        _bridge = opaqueBridge ??
            (autoLoadNative ? NativeOpaqueClientBridge.tryOpen() : null),
        _customHttpClient = httpClient,
        _expectedServerKey = expectedServerPublicKeyBase64Url;

  final VaseServerConfig _serverConfig;
  final WalletChainIdentity _chain;
  final OpaqueClientBridge? _bridge;
  final http.Client? _customHttpClient;
  final String? _expectedServerKey;

  /// Whether the native RFC 9807 OPAQUE FFI library (`liblotus_opaque`) is
  /// available in this runtime.
  bool get isNativeOpaqueAvailable => _bridge != null;

  /// Human-readable suite identifier when native OPAQUE is available.
  String? get opaqueSuiteId => _bridge?.configId;

  WalletChainIdentity get chain => _chain;

  String get backupOrigin => _serverConfig.endpoints.backupOrigin;

  String get authorityOrigin => _serverConfig.endpoints.walletOrigin;

  /// Extracts a 32-byte master wallet seed from [walletMaterial] when stored
  /// in `vase-frank-root-v1:<64-hex>` format; returns `null` for legacy BIP39
  /// mnemonic wallets.
  static Uint8List? extractMasterSeed32(String? walletMaterial) {
    if (walletMaterial == null ||
        !walletMaterial.startsWith(_frankRootPrefix)) {
      return null;
    }
    final hex = walletMaterial.substring(_frankRootPrefix.length);
    if (!_hex64Pattern.hasMatch(hex)) return null;
    return Uint8List.fromList([
      for (var i = 0; i < hex.length; i += 2)
        int.parse(hex.substring(i, i + 2), radix: 16),
    ]);
  }

  /// Formats a 32-byte master seed into Vase's `vase-frank-root-v1:` material.
  static String encodeMasterSeed32(Uint8List seed) {
    if (seed.length != 32) {
      throw ArgumentError.value(seed, 'seed', 'Expected 32-byte master seed.');
    }
    final hex = seed.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
    return '$_frankRootPrefix$hex';
  }

  OpaqueClientBridge _requireBridge() {
    final bridge = _bridge;
    if (bridge == null) {
      throw OpaqueNativeUnavailableException(
        'Native RFC 9807 OPAQUE library (liblotus_opaque) is not bundled on '
        'this platform. Build it with sdk/dart/native/opaque_ffi/build.sh.',
      );
    }
    return bridge;
  }

  /// Authenticates via OPAQUE, encrypts [seed] (+ optional serialized
  /// `WalletStateBundle` [stateBytes]) locally, uploads to `/api/v1/backups`,
  /// and verifies readback digest before returning.
  Future<CloudBackupUploadResult> createOrUpdateBackup({
    required String email,
    required String password,
    required Uint8List seed,
    Uint8List? stateBytes,
  }) async {
    final bridge = _requireBridge();
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      opaqueBridge: bridge,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    OpaqueAuthIdentity? auth;
    AccountBackupClient? backupClient;
    try {
      auth = await accountClient.loginOpaque(email, password);
      final walletId = deriveAccountWalletId(
        accountId: auth.accountId,
        chain: _chain,
        seed: seed,
      );
      final scope = WalletScope(
        accountId: auth.accountId,
        walletId: walletId,
        profileId: _chain.profileId,
        chainId: _chain.chainId,
        genesis: _chain.genesis,
        checkpoint: _chain.checkpoint,
      );

      backupClient = AccountBackupClient(
        authority: accountClient,
        accountId: auth.accountId,
        credentialEpoch: auth.credentialEpoch,
        chain: _chain,
        serverOrigin: backupOrigin,
        httpClient: _customHttpClient,
      );
      await backupClient.qualify();

      final existingList = await backupClient.list();
      var expectedRevision = 0;
      for (final item in existingList) {
        if (item.scope == scope) {
          expectedRevision = item.revision;
          break;
        }
      }

      final credential = WalletWrapCredential(
        kind: wrapKindOpaque,
        credentialId: auth.credentialId,
        keyEpoch: auth.keyEpoch,
        secret: auth.exportKey,
      );
      final envelope = createWalletEnvelope(
        scope,
        seed,
        credential,
        stateBytes: stateBytes,
      );
      final written = await backupClient.put(scope, expectedRevision, envelope);
      final readback = await backupClient.get(scope);
      final expectedDigest = walletEnvelopeDigest(envelope);
      if (readback.revision != written.revision ||
          readback.envelope == null ||
          walletEnvelopeDigest(readback.envelope!) != expectedDigest) {
        throw StateError(
          'The uploaded encrypted backup could not be verified on readback.',
        );
      }

      return CloudBackupUploadResult(
        scope: scope,
        revision: readback.revision,
        envelopeDigest: expectedDigest,
      );
    } finally {
      auth?.clearSecrets();
      backupClient?.close();
      accountClient.close();
    }
  }

  /// Authenticates via OPAQUE, fetches the account's active encrypted backup
  /// for this network, and decrypts the 32-byte seed (+ optional
  /// `WalletStateBundle` bytes) locally.
  Future<CloudBackupRestoreResult> unlockAndRestoreBackup({
    required String email,
    required String password,
    String? targetWalletId,
  }) async {
    final bridge = _requireBridge();
    final accountClient = LotusAccountClient(
      baseOrigin: authorityOrigin,
      opaqueBridge: bridge,
      httpClient: _customHttpClient,
      expectedServerPublicKeyBase64Url: _expectedServerKey,
    );
    OpaqueAuthIdentity? auth;
    AccountBackupClient? backupClient;
    try {
      auth = await accountClient.loginOpaque(email, password);
      backupClient = AccountBackupClient(
        authority: accountClient,
        accountId: auth.accountId,
        credentialEpoch: auth.credentialEpoch,
        chain: _chain,
        serverOrigin: backupOrigin,
        httpClient: _customHttpClient,
      );
      await backupClient.qualify();

      final backups = (await backupClient.list())
          .where((record) => !record.deleted)
          .toList(growable: false);
      if (backups.isEmpty) {
        throw BackupServiceException(404);
      }
      final selected = targetWalletId != null
          ? backups.firstWhere(
              (r) => r.scope.walletId == targetWalletId,
              orElse: () => throw BackupServiceException(404),
            )
          : backups.first;

      final remote = await backupClient.get(selected.scope);
      if (remote.deleted || remote.envelope == null) {
        throw BackupServiceException(remote.deleted ? 410 : 404);
      }

      final credential = WalletWrapCredential(
        kind: wrapKindOpaque,
        credentialId: auth.credentialId,
        keyEpoch: auth.keyEpoch,
        secret: auth.exportKey,
      );
      final unlocked = unlockWalletEnvelope(
        remote.scope,
        remote.envelope!,
        credential,
      );
      try {
        final seedCopy = Uint8List.fromList(unlocked.seed);
        final stateCopy = unlocked.stateBytes != null
            ? Uint8List.fromList(unlocked.stateBytes!)
            : null;
        return CloudBackupRestoreResult(
          scope: remote.scope,
          revision: remote.revision,
          seed: seedCopy,
          walletMaterial: encodeMasterSeed32(seedCopy),
          stateBytes: stateCopy,
        );
      } finally {
        unlocked.clearSecrets();
      }
    } finally {
      auth?.clearSecrets();
      backupClient?.close();
      accountClient.close();
    }
  }
}
